import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { ArtifactAnnotationItem, ArtifactTextSelection } from "./bc-golden-paths.js";
import type { PlatformStore, WorkspaceTaskView } from "./platform-store.js";

export type SelectedQuote = ArtifactAnnotationItem & { readonly selection: ArtifactTextSelection };

export function checkDraftAccess(store: PlatformStore, taskId: string, actorId: string) {
  const task = store.assertCanControlWorkspaceTask(taskId, actorId);
  if (task.thread_id) {
    const thread = store.getThreadSummaryForActor(task.thread_id, actorId);
    if (!thread.is_agent_task || thread.members.length !== 2 || thread.thread_kind !== "direct" ||
        task.requested_by.actor_id !== actorId || thread.peer_actor?.actor_id !== task.assigned_bot.actor_id ||
        store.projectReviews.main(actorId)?.actor_id !== task.assigned_bot.actor_id ||
        store.isBlockedEitherDirection(actorId, task.assigned_bot.actor_id)) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请在本人和当前主 Agent 的私人任务中引用稿件。");
    }
  }
  return task;
}

export function locateDraft(task: WorkspaceTaskView, annotation: SelectedQuote) {
  const {artifact_id, source_revision, expected_revision, start, end} = annotation.selection;
  const snapshots = task.revision_history?.filter(v => v.revision === source_revision) ?? [];
  const artifacts = source_revision === task.revision ? task.artifacts : snapshots[0]?.artifacts ?? [];
  const matches = artifacts.filter(a => a.artifact_id === artifact_id);
  const file = matches[0];
  if (task.status !== "delivered" || task.source_project_dir || task.apply_status !== "not_applicable" ||
      task.revision !== expected_revision || source_revision < 1 || source_revision > task.revision ||
      snapshots.length !== 1 || matches.length !== 1 || !file || file.task_id !== task.task_id ||
      file.revision !== source_revision || file.filename !== annotation.artifact_filename ||
      artifacts.some(a => a.content_base64 != null || a.filename === "workspace.patch") ||
      !/\.(?:txt|md|markdown)$/iu.test(file.filename) ||
      start < 0 || end <= start || end > file.content.length ||
      file.content.slice(start, end) !== annotation.excerpt ||
      [start, end].some(i => /[\uD800-\uDBFF]/u.test(file.content.charAt(i-1)) && /[\uDC00-\uDFFF]/u.test(file.content.charAt(i)))) {
    throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "稿件版本或选区已失效，请重新打开原稿并选中文字。");
  }
  return {file, artifacts, snapshot: snapshots[0]};
}

export function isDraftQuestion({selection, instruction}: SelectedQuote) {
  if (!selection.ask && /^(?:请)?(?:把)?(?:这句(?:话)?|这段|选中部分)?(?:改成|换成|改为|替换为)[：:\s]*(?:「[\s\S]+」|“[\s\S]+”|"[\s\S]+")$/u.test(instruction)) return false;
  return selection.ask || /[?？]$|什么意思|怎么理解|为什么|多少字|字数|谁写|谁改|署名|能否|是否|怎么改|吗$|别改|不要改|不用改|定稿|验收|发群|发布/u.test(instruction);
}

// Resolve the range a second time inside the same transaction as both messages
// and the delivery. No revision is reserved while waiting on a provider.
export function commitDraftReply(store: PlatformStore, taskId: string, actorId: string,
  quote: SelectedQuote, result: {answer: string} | {replacement: string}) {
  return store.runAtomicTransaction(() => {
    const task = checkDraftAccess(store, taskId, actorId);
    const {file, artifacts} = locateDraft(task, quote);
    const {start, end, source_revision} = quote.selection;
    const body = "引用第 " + source_revision + " 版「" + quote.excerpt + "」\n" + quote.instruction;
    const request = task.thread_id ? store.sendMessage({
      threadId: task.thread_id, senderActorId: actorId, body, excerptReceipt: true,
    }) : null;
    let updated = task;
    let attachments;
    let summary: string;
    if ("answer" in result) {
      summary = result.answer;
    } else {
      const content = file.content.slice(0, start) + result.replacement + file.content.slice(end);
      if (isDraftQuestion(quote) || content === file.content || !content.trim()) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "未得到有效的修改，请明确要替换的文字。");
      }
      const revision = store.beginWorkspaceTaskRevision({
        taskId, actorId, feedback: quote.instruction, annotations: [quote], skipInsertingUserMessage: true,
      });
      summary = "基于 V" + source_revision + " 改好了，这是 V" + revision.task.revision + "。";
      const delivery = store.completeWorkspaceTaskDelivery({
        taskId, expectedRevision: revision.task.revision, summary,
        artifacts: artifacts.map(a => ({
          filename: a.filename, language: a.language, summary: a.summary,
          content: a.artifact_id === file.artifact_id ? content : a.content,
        })),
      });
      updated = delivery.task;
      attachments = delivery.attachments;
      if (updated.status !== "delivered" || updated.revision !== task.revision + 1 ||
          updated.artifacts.length !== artifacts.length ||
          !updated.artifacts.some(a => a.filename === file.filename && a.content === content)) {
        throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "稿件已变化，请重选原文。");
      }
    }
    const reply = task.thread_id && request ? store.createBotPlaceholderMessage({
      threadId: task.thread_id, botActorId: task.assigned_bot.actor_id, body: summary,
      replyToMessageId: request.message.message_id, streamingState: "final",
      ...(attachments ? {taskId, attachments} : {}),
    }) : null;
    return {task: updated, request, reply, summary};
  });
}
