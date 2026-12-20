import type { BotOrchestrator } from "./bot-orchestrator.js";
import type { PlatformEventHub } from "./platform-events.js";
import type { PlatformMessageView, PlatformStore } from "./platform-store.js";

/** Only the store may admit a write and choose a thread's recipients. */
interface CommittedMessage {
  readonly message: PlatformMessageView;
  readonly memberActorIds: readonly string[] | null;
  readonly deduplicated?: boolean;
  readonly hasReferences?: boolean;
}

type DeliveryStore = Pick<PlatformStore,
  "filterNonBlockedTargetActorIds" | "getMessageByIdForViewer"
>;

/**
 * Share delivery across human and bot producers without running a second
 * orchestration turn for bot replies. Some workflows publish a different
 * thread update themselves, so only send a summary when given a reason.
 */
export function publishThreadMessage(
  store: DeliveryStore,
  events: Pick<PlatformEventHub, "publish">,
  record: CommittedMessage,
  reason?: string,
): void {
  if (record.deduplicated) return;
  const { message, memberActorIds } = record;
  const { sender, thread_id: threadId, message_id: messageId } = message;
  const audience = {
    actorHandle: sender.handle,
    senderActorId: sender.actor_id,
    threadId,
    // A null target set means broadcast on the event hub. Never widen a
    // private audience if a recipient list is missing.
    targetActorIds: store.filterNonBlockedTargetActorIds(sender.actor_id, memberActorIds, threadId) ?? [],
  };
  const needsProjection = record.hasReferences || message.mentions?.length || message.reply_to || message.forwarded_post ||
    message.forwarded_message || message.task_card || message.message_kind === "forward";
  events.publish({
    ...audience,
    type: "im.message.created",
    payload: Object.freeze({ thread_id: threadId, message }),
    ...(needsProjection
      ? {
          projectedMessageId: messageId,
          transformForSubscriber: (viewerActorId: string) =>
            projectThreadMessage(store, threadId, messageId, viewerActorId),
        }
      : {}),
  });
  if (reason) {
    events.publish({
      ...audience,
      type: "im.thread.updated",
      payload: Object.freeze({
        thread_id: threadId,
        last_message_seq: message.seq,
        last_message_at: message.created_at,
        reason,
      }),
    });
  }
}

export function projectThreadMessage(
  store: Pick<DeliveryStore, "getMessageByIdForViewer">,
  threadId: string,
  messageId: string,
  viewerActorId: string,
) {
  const current = store.getMessageByIdForViewer(messageId, viewerActorId);
  return current && current.thread_id === threadId
    ? Object.freeze({ thread_id: threadId, message: current })
    : null;
}

interface Transport {
  readonly store: DeliveryStore & Pick<PlatformStore, "sendMessage">;
  readonly events: Pick<PlatformEventHub, "publish" | "clearTypingSilently">;
  readonly orchestrator?: Pick<BotOrchestrator, "onHumanThreadMessage">;
}

type DispatchOptions = Omit<Parameters<BotOrchestrator["onHumanThreadMessage"]>[0], "threadId" | "message">;

/** Call only after the domain transaction has returned its committed result. */
export function deliverHumanMessage(
  ctx: Transport,
  record: CommittedMessage,
  dispatch: DispatchOptions = {},
  onPostForwarded?: () => void,
): void {
  if (record.deduplicated) return;
  const { message } = record;
  const reason = dispatch.existingTaskId ? undefined : onPostForwarded ? "post_forwarded" : "new_message";
  publishThreadMessage(ctx.store, ctx.events, record, reason);
  onPostForwarded?.();
  if (message.sender.kind === "human" && message.message_kind !== "system") {
    ctx.orchestrator?.onHumanThreadMessage({
      ...dispatch, threadId: message.thread_id, message,
    });
  }
}

export function sendThreadMessage(
  ctx: Transport,
  params: Parameters<PlatformStore["sendMessage"]>[0],
  dispatch?: DispatchOptions,
): ReturnType<PlatformStore["sendMessage"]> {
  const sent = ctx.store.sendMessage(params);
  ctx.events.clearTypingSilently(params.threadId, params.senderActorId);
  // A sender's preview may be empty even when another viewer has access.
  const hasReferences = params.replyToMessageId || params.forwardedMessageId || params.forwardedPostId;
  deliverHumanMessage(ctx, hasReferences ? { ...sent, hasReferences: true } : sent, dispatch);
  return sent;
}

/** Inquiries and pairing persist their first message within a larger transaction. */
export function deliverInitialMessage(ctx: Transport, result: {
  readonly initialMessageRecord: PlatformMessageView | null;
  readonly initialMessageDeduplicated?: boolean;
  readonly memberActorIds: readonly string[];
}): void {
  if (!result.initialMessageRecord || result.initialMessageDeduplicated) return;
  deliverHumanMessage(ctx, {
    message: result.initialMessageRecord, memberActorIds: result.memberActorIds,
  });
}
