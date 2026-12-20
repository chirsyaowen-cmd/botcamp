import { request } from "./live-api.js";
import { draftReviewIntent } from "../../../packages/contracts/src/draft-activity.ts";
import { readFileAsBase64 } from "../src/client/utils.ts";
import {
  platformApi as api,
  getStoredSessionToken,
  setStoredSession,
  clearStoredSession,
  setStoredApiBaseUrl,
} from "../src/client/api.ts";
import {
  uploadedAttachment,
  validateUploadSizes,
  selectComposerFiles,
} from "../src/client/composer-uploads.ts";
export { selectComposerFiles, validateUploadSizes, getStoredSessionToken };

const marker = "personal-task-v1";
const auth = () => ({ Authorization: "Bearer " + getStoredSessionToken() });
export async function taskCall(path, body = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { ...auth(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw Error(
      (await response.json().catch(() => null))?.error?.message || "操作失败，请检查登录状态后重试。",
    );
  return response.json();
}
export async function session() {
  setStoredApiBaseUrl(null);
  const response = await fetch("/task-mode").catch(() => null);
  if (!response?.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
    throw Error("无法连接 BotCamp 服务，请检查服务是否正在运行。");
  }
  const { offline } = await response.json();
  let actor = null;
  if (getStoredSessionToken()) {
    try {
      actor = (await api.getMe()).actor;
    } catch (e) {
      if (e.status !== 401) throw e;
      clearStoredSession();
    }
  }
  return { actor, offline };
}
export async function signIn(register, handle, password) {
  const r = register
    ? await api.register({ handle, password, display_name: handle })
    : await api.login({ handle, password });
  setStoredSession(r.session_token, r.actor.handle);
  if (getStoredSessionToken() !== r.session_token) throw Error("请允许浏览器保存登录会话");
  return r.actor;
}
export async function logout() {
  await api.logout();
  clearStoredSession();
}

function privateThread(t, actor) {
  if (t.is_agent_task && t.thread_kind === "direct" && !t.is_public) {
    return (
      t.members.length === 2 &&
      t.members.some((m) => m.actor_id === actor.actor_id) &&
      t.members.some(
        (m) =>
          m.kind === "bot" &&
          m.actor_id === t.peer_actor?.actor_id &&
          (m.owner_handle === actor.handle || m.actor_id === "act_bot_doc_writer"),
      )
    );
  }
  // Keep earlier rooms accessible without converting them or inventing credits.
  return (
    t.description === marker &&
    !t.is_public &&
    t.thread_kind === "group" &&
    t.members.length === 2 &&
    t.members.some((m) => m.role === "owner" && m.actor_id === actor.actor_id) &&
    t.members.some(
      (m) => m.kind === "bot" && (m.owner_handle === actor.handle || m.actor_id === "act_bot_doc_writer"),
    )
  );
}
export async function recent(actor) {
  const threads = await api.listThreads();
  return threads.items
    .filter((t) => privateThread(t, actor) && t.last_message && t.last_message.message_kind !== "system")
    .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))
    .map((thread) => ({ thread, task: { status: thread.latest_task_status } }));
}
// 每次切换都重新鉴权。只接受本次选择的两份完整正文。
export async function readComparison(taskId, from, to) {
  const query = new URLSearchParams({ from_artifact_id: from.artifact_id, to_artifact_id: to.artifact_id });
  const pair = await request("workspace/tasks/" + encodeURIComponent(taskId) + "/compare?" + query);
  const matches = (actual, selected) =>
    actual?.artifact_id === selected.artifact_id &&
    actual.revision === selected.revision &&
    typeof actual.content === "string";
  if (pair?.task_id !== taskId || !matches(pair.from, from) || !matches(pair.to, to)) {
    throw Error("稿件已变化，请重新打开对比。");
  }
  return pair;
}

// Upload without a destination. The authenticated turn binds each upload to the
// resolved task, in the same transaction as the original message.
export async function submitTurn(attempt) {
  const { main, text, files, quote, confirm, token } = attempt;
  function checkAccount() {
    if (!token || token !== getStoredSessionToken()) throw Error("账号已切换");
  }
  checkAccount();
  const body = { main_id: main, body: text, client_message_id: attempt.id };
  if (quote) {
    if (files.length || quote.invalid) throw Error("请重新核对引用的原稿。");
    if (quote.start != null && !draftReviewIntent(text)) {
      const { task_id, revision, artifact_id, expected_revision } = quote.source;
      return api.reviseTask(task_id, {
        annotations: [
          {
            artifact_filename: quote.filename,
            anchor_kind: "text_quote",
            excerpt: quote.text,
            instruction: text,
            selection: {
              artifact_id,
              source_revision: revision,
              expected_revision,
              start: quote.start,
              end: quote.start + quote.text.length,
              request_id: attempt.id,
            },
          },
        ],
      });
    }
    body.task_thread_id = quote.thread;
    body.reply_to_message_id = quote.id;
    body.draft_source =
      quote.start == null
        ? quote.source
        : { ...quote.source, selection: { start: quote.start, text: quote.text } };
  } else if (confirm) body.confirm_thread_id = confirm;
  validateUploadSizes(files);
  for (const file of files) {
    if (!attempt.uploads.has(file)) {
      const content_base64 = await readFileAsBase64(file);
      checkAccount();
      const { upload } = await api.uploadFile({
        filename: file.name,
        mime_type: file.type || undefined,
        content_base64,
      });
      attempt.uploads.set(file, uploadedAttachment(upload));
    }
  }
  checkAccount();
  if (files.length) body.attachments = files.map((f) => attempt.uploads.get(f));
  return request("im/main-agent/turn", body);
}

export async function download(file, stillVisible = () => true) {
  const token = getStoredSessionToken();
  const r = await fetch("/v1/platform/uploads/" + encodeURIComponent(file.upload_id) + "/raw", {
    headers: auth(),
    cache: "no-store",
  });
  if (!r.ok) throw Error("附件下载失败，请检查登录状态");
  const a = document.createElement("a");
  const blob = await r.blob();
  if (token !== getStoredSessionToken()) throw Error("账号已切换");
  if (!stillVisible()) return;
  a.href = URL.createObjectURL(blob);
  a.download = file.filename || file.title;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
