import { basename } from "node:path";
import {
  API_ERROR_CODES, BotCampApiError, forwardArtifactKind, isForwardArtifact, type ForwardArtifactInput,
} from "@botcamp/contracts";
import { BC_LEDGER_ERROR_CODES, BcLedgerError, computeIntentFingerprint } from "./bc-task-ledger.js";
import type { PlatformStore } from "./platform-store.js";

function denied(message = "请本人核对收件人和内容后发送。"): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, message);
}

function unavailable(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "所选版本或文件已不可用，请重新打开原稿。");
}

function source(store: PlatformStore, owner: string, input: ForwardArtifactInput) {
  const {task_id, revision, artifact_id} = input;
  const task = store.assertCanReadWorkspaceTask(task_id, owner);
  store.assertCanManageWorkspaceTaskLifecycle(task_id, owner, "转发该成果");
  if (store.isBlockedEitherDirection(owner, task.requested_by.actor_id) ||
      store.isBlockedEitherDirection(owner, task.assigned_bot.actor_id) ||
      (task.thread_id && !store.getThreadSummaryForActor(task.thread_id, owner).members.some(m => m.actor_id === owner))) {
    denied("已无权转发此任务。");
  }
  // A historical snapshot can outlive its original file. Both must still
  // describe the same delivery. Never substitute the latest file or a diff.
  const versions = task.revision_history?.filter(v => v.revision === revision);
  const files = versions?.[0]?.artifacts.filter(f => f.artifact_id === artifact_id);
  const file = files?.[0];
  if (revision > task.revision || versions?.length !== 1 || files?.length !== 1 ||
      !file || file.task_id !== task_id || file.revision !== revision) unavailable();
  const stored = store.getDatabaseHandle().prepare(`SELECT filename, content, content_base64, change_kind
    FROM workspace_artifacts WHERE task_id=? AND revision=? AND artifact_id=?`).get(task_id, revision, artifact_id);
  const kind = forwardArtifactKind(file);
  if (!kind || !stored || stored.filename !== file.filename || stored.content !== file.content ||
      stored.content_base64 !== (file.content_base64 ?? null) || stored.change_kind === "deleted") unavailable();
  return {file, kind};
}

function checkRecipient(store: PlatformStore, owner: string, room: string) {
  const thread = store.getThreadSummaryForActor(room, owner);
  const others = thread.members.filter(m => m.kind === "human" && m.actor_id !== owner);
  if (thread.is_public || thread.is_saved_messages || thread.is_screening_thread || thread.is_agent_task ||
      (thread.thread_kind !== "direct" && thread.thread_kind !== "group")) {
    denied("请选择有效的私聊或协作群。");
  }
  const peer = others[0]?.actor_id;
  if (!peer) denied();
  if (thread.is_read_only || (thread.thread_kind === "direct" && store.isBlockedEitherDirection(owner, peer))) {
    denied("目前无法向该会话发送消息。");
  }
  if (thread.thread_kind === "direct") {
    if (thread.members.length !== 2) denied();
    // A forwarded result can neither initiate nor implicitly accept an invitation.
    if (!store.inbox.enabled) denied("无法核对私聊邀请。");
    store.inbox.checkDirect(room, owner, "artifact");
  }
}

/** Send a literal copy under a human session. A scoped assistant can only
 * check an exact prior receipt, never initiate a send or retrieve the draft. */
export function forwardArtifact(store: PlatformStore, owner: string, payload: Record<string, unknown>, assistant: boolean) {
  const {main_id, ...fields} = payload;
  const input = assistant ? fields : payload;
  if (store.getActorById(owner)?.kind !== "human" || input.sender_actor_id !== owner ||
      input.confirmed !== true || (assistant && (typeof main_id !== "string" ||
        store.projectReviews.main(owner)?.actor_id !== main_id))) denied();
  if (!isForwardArtifact(input)) {
    throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请重新选择版本、文件和收件人。");
  }
  return store.runAtomicTransaction(() => {
    const path = "/v1/platform/im/forward-artifact";
    // One stable message ID per actor/request even across destinations and
    // restarts. The private intent is only compared by digest, never attached.
    const messageId = "msg_artifact_" + computeIntentFingerprint({
      method: "POST", path, businessParams: [owner, input.client_message_id],
    });
    const clientMessageId = "artifact:" + computeIntentFingerprint({method: "POST", path, businessParams: input});
    const prior = store.getDatabaseHandle().prepare(
      "SELECT client_message_id FROM im_messages WHERE message_id=? AND sender_actor_id=?",
    ).get(messageId, owner);
    if (assistant && prior?.client_message_id !== clientMessageId) denied();
    if (prior && prior.client_message_id !== clientMessageId) {
      throw new BcLedgerError(BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT, 409, "该请求已发送，请核对版本和收件人。");
    }
    const {file, kind} = source(store, owner, input);
    const threadId = input.thread_id;
    checkRecipient(store, owner, threadId);
    if (prior) {
      const message = store.getMessageByIdForViewer(messageId, owner);
      if (!message || message.is_retracted || message.thread_id !== threadId) unavailable();
      if (assistant) return {message_id: messageId, thread_id: threadId, deduplicated: true};
      return {message, deduplicated: true, memberActorIds: []};
    }
    if (assistant) denied();
    // Stage only after all permission checks. The upload, message, membership
    // checks and binding to the new conversation share one transaction.
    const upload = kind === "file" ? store.createUpload({
      uploaderActorId: owner, filename: basename(file.filename.replaceAll("\\", "/")),
      contentBase64: file.content_base64 ?? Buffer.from(file.content, "utf8").toString("base64"),
    }) : null;
    return store.sendMessage({
      senderActorId: owner, threadId, clientMessageId, artifactMessageId: messageId, messageKind: "forward",
      body: upload ? "" : file.content, attachments: upload ? [{upload_id: upload.upload_id}] : [],
    });
  });
}
