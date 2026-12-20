import { useMemo } from "react";
import { platformApi, getStoredSessionToken } from "../../src/client/api.ts";
import { useAuthorizedRead } from "../live-api.js";
import { draftVersions, resolveArtifact } from "../draft-diff.js";

function origin(thread, title) {
  return [...new Set([thread, title].filter(Boolean))].join(" · ");
}

// 搜索只取片段。每个任务的同名文件只列一次，保留匹配到的版本。
export function usePostSearch(keyword) {
  const search = useMemo(
    () =>
      keyword === null
        ? null
        : () =>
            platformApi.searchPlatform({
              scope: "artifacts",
              q: keyword,
              limit: 50,
              recent_artifacts: !keyword,
            }),
    [keyword],
  );
  const result = useAuthorizedRead(search, undefined, 180);
  const seen = new Set();
  const items = [];
  for (const hit of result?.data?.artifacts || []) {
    const key = JSON.stringify([hit.task_id, hit.filename]);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: hit.task_id,
      thread_id: hit.thread_id,
      artifact_id: hit.artifact_id,
      revision: hit.revision,
      filename: hit.filename,
      title: origin(hit.thread_title, hit.task_title),
      content: hit.snippet,
    });
  }
  return { items, loading: !!search && !result, error: result?.error };
}

// 只在选择或复查时读取单个任务，不缓存会话、附件或版本历史。
export function usePostDraft(ref) {
  const result = useAuthorizedRead(ref ? "workspace/tasks/" + encodeURIComponent(ref.id) : null);
  const task = result?.data?.task;
  // A saved square quote has no thread metadata. Recover it only from the
  // currently authorized task, retaining the exact artifact and revision.
  const file =
    ref && resolveArtifact(task, { ...ref, task_id: ref.id, thread_id: ref.thread_id ?? task?.thread_id });
  const versions = file ? draftVersions(task, file) : [];
  const available = versions.some(
    (v) => v.revision === ref.revision && v.artifacts[0].artifact_id === file.artifact_id,
  );
  return {
    loading: !!ref && !result,
    draft: available
      ? {
          task: {
            id: ref.id,
            title: origin(task.thread_title, task.title),
            thread_id: task.thread_id,
            versions,
          },
          artifact_id: file.artifact_id,
          revision: ref.revision,
          filename: file.filename,
          content: file.content,
        }
      : null,
  };
}

export async function submitPost(actorId, preview, quote, attempt) {
  const token = getStoredSessionToken();
  if (!token) throw Error("登录已失效");
  const input = {
    author_actor_id: actorId,
    body: preview.text,
    confirmed: true,
    draft_source: quote
      ? { task_id: quote.id, artifact_id: quote.artifact_id, revision: quote.revision, content: preview.quote }
      : null,
  };
  // 回执丢失时，即使先返回编辑再预览，同一提交也沿用原编号。
  const signature = JSON.stringify(input);
  if (attempt.current?.signature !== signature) attempt.current = { signature, id: crypto.randomUUID() };
  const { post } = await platformApi.createPost({ ...input, client_post_id: attempt.current.id });
  if (token !== getStoredSessionToken() || post?.author.actor_id !== actorId) throw Error("账号已切换");
  return post;
}
