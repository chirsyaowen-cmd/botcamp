import { diffArrays, diffChars } from "diff";

// Never substitute the current artifact for a missing historical hit.
export function resolveArtifact(task, hit) {
  if (!task || task.task_id !== hit.task_id || task.thread_id !== hit.thread_id) return null;
  const version =
    task.revision === hit.revision ? task : task.revision_history?.find((v) => v.revision === hit.revision);
  return version?.artifacts.find(
    (a) => a.artifact_id === hit.artifact_id && a.task_id === hit.task_id && a.revision === hit.revision,
  );
}

// 真实任务只保留版本选择所需的标识。单稿允许改名，多文件交付按同名文件分组。
export function draftVersions(task, selected) {
  const history = task.revision_history ?? [];
  const single = history.every((v) => v.artifacts.length === 1);
  return history.flatMap((v) => {
    const files = v.artifacts.filter(
      (a) =>
        a.task_id === task.task_id &&
        a.revision === v.revision &&
        (single || a.filename === selected.filename) &&
        a.content_base64 == null,
    );
    if (files.length !== 1) return [];
    const { artifact_id, filename, revision } = files[0];
    return [{ revision, from: v.source_revision, artifacts: [{ artifact_id, filename, revision }] }];
  });
}

// The user can open V1 while V2 is still being written. Follow only a
// direct descendant of that exact file until a real pair is available.
export function firstRevisionPair(pair, rooms) {
  if (pair?.versions.length !== 1) return;
  const original = pair.target.artifacts[0];
  for (const room of rooms) {
    for (const { task_card: card } of room.messages) {
      if (card?.task_id !== pair.taskId || card.revision <= original.revision) continue;
      const versions = draftVersions(card, original);
      if (!versions.some((v) => v.artifacts[0].artifact_id === original.artifact_id && v.revision === original.revision)) continue;
      const target = versions.find((v) => v.from === original.revision && v.revision > original.revision);
      if (target) return { taskId: pair.taskId, versions, target };
    }
  }
}

// 只在当前稿件内解析明确记录的来源。旧记录可能没有 from。
export function comparisonSource(versions, target) {
  return versions.find((v) => v.revision === target.from && v.revision < target.revision);
}

// 优先保留完整的首尾，避免重复字把一次整句删减拆成多处。
function inlineChanges(before, after) {
  const a = Array.from(before),
    b = Array.from(after);
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const middle = diffChars(a.slice(start, endA).join(""), b.slice(start, endB).join(""), {
    maxEditLength: 512,
  });
  if (!middle) return;
  if (start) middle.unshift({ value: a.slice(0, start).join("") });
  if (endA < a.length) middle.push({ value: a.slice(endA).join("") });
  return middle;
}

// 先按段落对齐，再标出段内的改字。整段重写时避免把零散的相同字当作上下文。
function paragraph(before, after) {
  if (before === undefined) return { kind: "新增", after };
  if (after === undefined) return { kind: "删除", before };
  const parts = inlineChanges(before, after);
  const shared = parts?.reduce((n, p) => n + (p.added || p.removed ? 0 : p.value.length), 0) ?? 0;
  if (!shared || shared < Math.min(before.length, after.length) / 2) return { kind: "修改", before, after };
  const added = parts.some((p) => p.added);
  const removed = parts.some((p) => p.removed);
  return { kind: added && removed ? "修改" : added ? "新增" : "删除", parts };
}

export function compareDrafts(before, after) {
  const lines = (text) => (text ? text.split(/\r?\n/) : []);
  const left = lines(before),
    right = lines(after);
  // 限制长稿的搜索开销，超限仍完整展示两份正文。
  const changes = diffArrays(left, right, { maxEditLength: 1000 });
  if (!changes) return [{ kind: "修改", before, after }];
  const rows = [];
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (!change.removed && !change.added) {
      rows.push({ text: change.value.join("\n") });
      continue;
    }
    const oldLines = change.removed ? change.value : [];
    const newLines = change.added ? change.value : changes[i + 1]?.added ? changes[++i].value : [];
    for (let j = 0; j < Math.max(oldLines.length, newLines.length); j++) {
      rows.push(paragraph(oldLines[j], newLines[j]));
    }
  }
  return rows;
}
