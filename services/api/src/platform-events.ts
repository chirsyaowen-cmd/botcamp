import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

export type PlatformEventType =
  | "connected"
  | "im.message.created"
  | "im.message.updated"
  | "im.thread.updated"
  | "im.typing"
  | "im.read"
  | "social.post.created"
  | "social.post.updated"
  | "social.post_updated"
  | "social.comment.created"
  | "workspace.task.updated"
  | "runner.status.updated"
  | "region.updated"
  | "profile.updated"
  | "screening.session.updated"
  | "onboarding.updated"
  | "camp.updated"
  | "sync.applied"
  | "cli.memory.updated";

export interface PlatformRealtimeEvent<T = unknown> {
  readonly id: string;
  readonly seq: number;
  readonly type: PlatformEventType;
  readonly timestamp: string;
  readonly actor_handle: string | null;
  readonly payload: T;
}

export interface PlatformEventAccessChecks {
  readonly canReplayMessage?: (room: string, viewer: string, event: PlatformRealtimeEvent) => boolean;
  readonly quietGroupMessage?: (room: string, viewer: string, sender: string, event: PlatformRealtimeEvent, blocked: boolean) => unknown | null;
  readonly canReadPost?: (postId:string, viewer:string) => boolean;
  readonly projectThreadMessage?: (threadId: string, messageId: string, viewerActorId: string) => unknown | null;
  readonly isBlockedBetween?: (actorA: string, actorB: string) => boolean;
  readonly resolveActorIdByHandle?: (handle: string) => string | null;
  readonly canAccessThread?: (threadId: string, actorId: string, allowPublicChannelRead?: boolean) => boolean;
}

interface StoredRealtimeEvent<T = unknown> {
  readonly event: PlatformRealtimeEvent<T>;
  readonly targetActorIds: ReadonlySet<string> | null;
  readonly senderActorId: string | null;
  readonly threadId: string | null;
  readonly transformForSubscriber?: (actorId: string) => unknown | null;
}

interface PendingDispatchItem {
  readonly stored: StoredRealtimeEvent;
  readonly recipients: IterableIterator<SubscriberEntry>;
  frame?: string;
}

interface Publication<T> {
  readonly type: PlatformEventType;
  readonly actorHandle?: string | null;
  readonly senderActorId?: string | null;
  readonly threadId?: string | null;
  readonly targetActorIds?: readonly string[] | null;
  readonly payload: T;
  readonly timestamp?: string;
  readonly transformForSubscriber?: (actorId: string) => T | null;
  readonly projectedMessageId?: string;
}

export interface ActiveTyperView {
  readonly thread_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly is_typing: boolean;
  readonly expires_at: string;
}

interface TypingEntry {
  readonly threadId: string;
  readonly actorId: string;
  readonly handle: string;
  readonly displayName: string;
  readonly expiresAtMs: number;
  readonly expiresAtIso: string;
  readonly memberActorIds: readonly string[];
  readonly timer: ReturnType<typeof setTimeout>;
}

interface SubscriptionOptions {
  readonly sessionToken?: string | null;
  readonly onEvict?: () => void;
}

interface SubscriberEntry {
  readonly actorId: string;
  readonly sessionToken: string | null;
  readonly joinedAfter: number;
  readonly listener: (event: PlatformRealtimeEvent, frame: string) => void;
  readonly checks?: PlatformEventAccessChecks;
  readonly onEvict?: () => void;
}

type SubscriberIndex = Map<string, Set<SubscriberEntry>>;

function indexSubscriber(index: SubscriberIndex, key: string, sub: SubscriberEntry): void {
  const group = index.get(key);
  if (group) group.add(sub);
  else index.set(key, new Set([sub]));
}

function unindexSubscriber(index: SubscriberIndex, key: string, sub: SubscriberEntry): void {
  const group = index.get(key);
  if (group?.delete(sub) && group.size === 0) index.delete(key);
}

const DEFAULT_TYPING_TTL_MS = 5_000;
const DEFAULT_MAX_HISTORY_SIZE = 2_000;
const DEFAULT_MAX_SUBSCRIBERS_TOTAL = 20_000;
const DEFAULT_MAX_SUBSCRIBERS_PER_ACTOR = 2_000;
const SSE_KEEPALIVE_INTERVAL_MS = 20_000;
const SSE_FANOUT_SYNC_THRESHOLD = 16;
const SSE_FANOUT_BATCH_SIZE = 64;
const SSE_MAX_PENDING_FRAMES = 32;
const SSE_MAX_PENDING_BYTES = 512 * 1024;

// Private event producers must resolve an explicit audience. In particular a
// missing job owner cannot turn a workspace notification into a broadcast.
const PRIVATE_EVENTS = new Set<PlatformEventType>([
  "im.message.created", "im.message.updated", "im.thread.updated", "im.typing", "im.read",
  "workspace.task.updated", "screening.session.updated", "cli.memory.updated",
]);

export class SseSubscriberLimitError extends Error {
  readonly httpStatus = 429;
  readonly retryAfterSeconds: number;
  readonly scope: "global" | "actor";
  readonly limit: number;

  constructor(
    scope: "global" | "actor",
    limit: number,
    retryAfterSeconds = 5,
  ) {
    super(
      scope === "global"
        ? `Active SSE subscriber capacity exceeded (max ${String(limit)} total connections).`
        : `Active SSE subscriber quota exceeded for actor (max ${String(limit)} connections per actor).`,
    );
    this.name = "SseSubscriberLimitError";
    this.scope = scope;
    this.limit = limit;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function parsePositiveIntOption(
  explicit: number | undefined,
  envVarName: string,
  fallback: number,
): number {
  if (explicit !== undefined && Number.isInteger(explicit) && explicit > 0) {
    return explicit;
  }
  const rawEnv = process.env[envVarName]?.trim();
  if (rawEnv && /^\d+$/.test(rawEnv)) {
    const parsed = Number.parseInt(rawEnv, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallback;
}

export function formatSseFrame(
  event: PlatformRealtimeEvent,
  options?: { readonly omitId?: boolean },
): string {
  const idPrefix = options?.omitId ? "" : `id: ${String(event.seq)}\n`;
  return `${idPrefix}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export interface ExternalEventEnvelope<T = unknown> {
  readonly origin_node_id: string;
  readonly type: PlatformEventType;
  readonly actor_handle: string | null;
  readonly sender_actor_id?: string | null;
  readonly thread_id?: string | null;
  readonly target_actor_ids: readonly string[] | null;
  readonly payload: T;
  readonly timestamp: string;
  readonly event_id?: string;
  /** A peer with the same store can hydrate this reference for each viewer. */
  readonly projected_message_id?: string;
}

export interface ExternalEventBusAdapter {
  publish(envelope: ExternalEventEnvelope): void | Promise<void>;
  subscribe(
    onEnvelope: (envelope: ExternalEventEnvelope) => void,
    /** Non-durable transports call this after a gap in their subscription. */
    onResubscribe?: () => void,
  ): () => void;
  close?(): void | Promise<void>;
}

export interface PlatformEventHubOptions extends PlatformEventAccessChecks {
  readonly nodeId?: string;
  readonly externalBus?: ExternalEventBusAdapter;
  readonly maxHistorySize?: number;
  readonly maxSubscribersTotal?: number;
  readonly maxSubscribersPerActor?: number;
}

/**
 * Process-local multi-hub shared event bus for testing, benchmarking, and
 * single-host multi-gateway fan-out via `ExternalEventBusAdapter`.
 */
export class InMemorySharedEventBus implements ExternalEventBusAdapter {
  private readonly listeners = new Set<
    (envelope: ExternalEventEnvelope) => void
  >();

  publish(envelope: ExternalEventEnvelope): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(envelope);
      } catch {
        // Isolate misbehaving subscriber from bus fanout
      }
    }
  }

  subscribe(
    onEnvelope: (envelope: ExternalEventEnvelope) => void,
  ): () => void {
    this.listeners.add(onEnvelope);
    return () => {
      this.listeners.delete(onEnvelope);
    };
  }

  getListenerCount(): number {
    return this.listeners.size;
  }

  close(): void {
    this.listeners.clear();
  }
}

/**
 * In-process millisecond-latency realtime event bus powering `GET /v1/platform/events`
 * SSE streams, `Last-Event-ID` replay, 5-second auto-expiring typing indicators,
 * and optional multi-node fan-out via `ExternalEventBusAdapter`.
 */
export class PlatformEventHub {
  readonly nodeId: string;
  private nextSeq = 1;
  private readonly serverEpoch = `ep_${randomUUID().slice(0, 12)}`;
  private readonly subscribers = new Set<SubscriberEntry>();
  private readonly byActor: SubscriberIndex = new Map();
  private readonly bySession: SubscriberIndex = new Map();
  private readonly history: StoredRealtimeEvent[] = [];
  private readonly maxHistorySize: number;
  private readonly maxSubscribersTotal: number;
  private readonly maxSubscribersPerActor: number;
  private readonly typingEntries = new Map<string, TypingEntry>();
  private readonly sseWriters = new Map<() => void, () => void>();
  private readonly dispatchQueue: PendingDispatchItem[] = [];
  private dispatchScheduled = false;
  private readonly externalBus: ExternalEventBusAdapter | null;
  private externalBusUnsubscribe: (() => void) | null = null;
  private sharedHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private canReplayMessage?: PlatformEventAccessChecks["canReplayMessage"];
  private quietGroupMessage?: PlatformEventAccessChecks["quietGroupMessage"];
  private isBlockedBetween: ((actorA: string, actorB: string) => boolean) | null =
    null;
  private resolveActorIdByHandle: ((handle: string) => string | null) | null =
    null;
  private canAccessThread: PlatformEventAccessChecks["canAccessThread"];
  private canReadPost?: PlatformEventAccessChecks["canReadPost"];
  private projectThreadMessage: PlatformEventAccessChecks["projectThreadMessage"];
  private droppedSlowTotal = 0;
  private closed = false;

  constructor(options?: PlatformEventHubOptions) {
    this.nodeId =
      options?.nodeId && options.nodeId.trim().length > 0
        ? options.nodeId.trim()
        : `node_${randomUUID().slice(0, 12)}`;
    this.maxHistorySize =
      options?.maxHistorySize !== undefined &&
      Number.isInteger(options.maxHistorySize) &&
      options.maxHistorySize > 0
        ? options.maxHistorySize
        : DEFAULT_MAX_HISTORY_SIZE;
    this.maxSubscribersTotal = parsePositiveIntOption(
      options?.maxSubscribersTotal,
      "BOTCAMP_SSE_MAX_SUBSCRIBERS_TOTAL",
      DEFAULT_MAX_SUBSCRIBERS_TOTAL,
    );
    this.maxSubscribersPerActor = parsePositiveIntOption(
      options?.maxSubscribersPerActor,
      "BOTCAMP_SSE_MAX_SUBSCRIBERS_PER_ACTOR",
      DEFAULT_MAX_SUBSCRIBERS_PER_ACTOR,
    );
    if (options) this.configureAccessChecks(options);
    this.externalBus = options?.externalBus ?? null;
    if (this.externalBus) {
      this.externalBusUnsubscribe = this.externalBus.subscribe((envelope) => {
        if (this.closed) {
          return;
        }
        if (envelope.origin_node_id === this.nodeId) {
          return;
        }
        const project = this.projectThreadMessage;
        const { thread_id: threadId, projected_message_id: messageId } = envelope;
        const lookup = envelope.type === "sync.applied" && threadId && messageId &&
          envelope.target_actor_ids && project && this.canAccessThread
          ? (viewer: string) => project(threadId, messageId, viewer)
          : undefined;
        this.publishLocal({
          type: lookup ? "im.message.created" : envelope.type,
          ...(lookup ? { transformForSubscriber: lookup } : {}),
          actorHandle: envelope.actor_handle,
          ...(envelope.sender_actor_id !== undefined
            ? { senderActorId: envelope.sender_actor_id }
            : {}),
          ...(envelope.thread_id !== undefined
            ? { threadId: envelope.thread_id }
            : {}),
          targetActorIds: envelope.target_actor_ids,
          payload: lookup ? { message: { message_id: messageId } } : envelope.payload,
          timestamp: envelope.timestamp,
        });
      }, () => {
        if (this.closed) return;
        // A pub/sub transport cannot replay the disconnected interval. Only
        // local clients re-fetch their authorized views. Never republish this.
        this.publishLocal({ type: "sync.applied", payload: Object.freeze({}) });
        this.publishLocal({ type: "region.updated", payload: Object.freeze({}) });
      });
    }
  }

  configureAccessChecks(checks: PlatformEventAccessChecks): void {
    if (checks.canReplayMessage !== undefined) this.canReplayMessage = checks.canReplayMessage;
    if (checks.quietGroupMessage !== undefined) this.quietGroupMessage=checks.quietGroupMessage;
    if (checks.canReadPost) this.canReadPost = checks.canReadPost;
    if (checks.projectThreadMessage !== undefined) {
      this.projectThreadMessage = checks.projectThreadMessage;
    }
    if (checks.isBlockedBetween !== undefined) {
      this.isBlockedBetween = checks.isBlockedBetween;
    }
    if (checks.resolveActorIdByHandle !== undefined) {
      this.resolveActorIdByHandle = checks.resolveActorIdByHandle;
    }
    if (checks.canAccessThread !== undefined) {
      this.canAccessThread = checks.canAccessThread;
    }
  }

  getDroppedSlowCount(): number {
    return this.droppedSlowTotal;
  }

  getServerEpoch(): string {
    return this.serverEpoch;
  }

  getHistoryFloor(): number {
    const oldest = this.history[0];
    if (oldest) {
      return oldest.event.seq;
    }
    return this.getLatestSeq() + 1;
  }

  computeSseNegotiation(params?: {
    readonly sinceSeq?: number;
    readonly lastEpoch?: string | null;
  }): {
    readonly latestSeq: number;
    readonly historyFloor: number;
    readonly requestedSinceSeq: number | null;
    readonly resetRequired: boolean;
  } {
    const latestSeq = this.getLatestSeq();
    const historyFloor = this.getHistoryFloor();
    const hasExplicitSince = params?.sinceSeq !== undefined;
    const isValidSince =
      hasExplicitSince &&
      Number.isSafeInteger(params.sinceSeq) &&
      (params.sinceSeq as number) >= 0;
    const requestedSinceSeq = isValidSince ? (params.sinceSeq as number) : null;
    const invalidExplicitSince = hasExplicitSince && !isValidSince;
    const trimmedLastEpoch = params?.lastEpoch?.trim() || null;
    const epochMismatch =
      trimmedLastEpoch !== null && trimmedLastEpoch !== this.serverEpoch;
    const seqOutOfWindow =
      requestedSinceSeq !== null &&
      (requestedSinceSeq > latestSeq || requestedSinceSeq < historyFloor - 1);
    return {
      latestSeq,
      historyFloor,
      requestedSinceSeq,
      resetRequired: Boolean(
        invalidExplicitSince || epochMismatch || seqOutOfWindow,
      ),
    };
  }

  formatWelcome(
    handle: string,
    negotiation: ReturnType<PlatformEventHub["computeSseNegotiation"]>,
    replaying: boolean,
    id = `conn_${randomUUID().slice(0, 8)}`,
  ): string {
    const { latestSeq, historyFloor, resetRequired } = negotiation;
    // A reconnect must not advance Last-Event-ID past any missing frames.
    return formatSseFrame({
      id, type: "connected", seq: latestSeq, timestamp: new Date().toISOString(),
      actor_handle: handle,
      payload: {
        handle, seq: latestSeq, latest_seq: latestSeq, server_epoch: this.serverEpoch,
        history_floor: historyFloor, reset_required: resetRequired,
      },
    }, { omitId: replaying });
  }

  private ensureSharedHeartbeatRunning(): void {
    if (this.closed || this.sharedHeartbeatTimer || !this.sseWriters.size) return;
    // Session validity checks can be synchronous SQL. Yield between groups
    // instead of checking every open HTTP connection in a single turn.
    let batch: IterableIterator<() => void> | undefined;
    const pulse = () => {
      if (!batch || this.closed || this.sharedHeartbeatTimer !== timer) return;
      for (let i = 0; i < SSE_FANOUT_BATCH_SIZE; i++) {
        const next = batch.next();
        if (next.done) {
          batch = undefined;
          return;
        }
        try { next.value(); } catch { /* Isolate broken sockets. */ }
      }
      setImmediate(pulse);
    };
    const timer = setInterval(() => {
      if (!batch) {
        batch = this.sseWriters.values();
        pulse();
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);
    this.sharedHeartbeatTimer = timer.unref();
  }

  private stopSharedHeartbeatIfIdle(): void {
    if (!this.sseWriters.size && this.sharedHeartbeatTimer) {
      clearInterval(this.sharedHeartbeatTimer);
      this.sharedHeartbeatTimer = null;
    }
  }

  private inferThreadId(
    type: PlatformEventType,
    payload: unknown,
    explicitThreadId?: string | null,
  ): string | null {
    if (type === "workspace.task.updated") {
      const taskThread = (payload as {task?: {thread_id?: unknown}} | null)?.task?.thread_id;
      if (typeof taskThread === "string" && taskThread.length > 0) return taskThread;
    }
    if (explicitThreadId !== undefined) {
      return explicitThreadId ?? null;
    }
    if (
      (type === "im.message.created" ||
        type === "im.message.updated" ||
        type === "im.thread.updated" ||
        type === "im.typing" ||
        type === "im.read") &&
      payload !== null &&
      typeof payload === "object"
    ) {
      const candidate = (payload as Record<string, unknown>)["thread_id"];
      if (typeof candidate === "string" && candidate.length > 0) {
        return candidate;
      }
    }
    return null;
  }

  private resolveSenderActorId(
    explicitSenderActorId: string | null | undefined,
    actorHandle: string | null | undefined,
    checks?: PlatformEventAccessChecks,
  ): string | null {
    if (explicitSenderActorId) {
      return explicitSenderActorId;
    }
    if (!actorHandle) {
      return null;
    }
    const resolver =
      checks?.resolveActorIdByHandle ?? this.resolveActorIdByHandle;
    if (!resolver) {
      return null;
    }
    try {
      return resolver(actorHandle);
    } catch {
      return null;
    }
  }

  private resolveDeliveryForActor(
    stored: StoredRealtimeEvent,
    actorId: string,
    checks?: PlatformEventAccessChecks,
    delayed = true,
  ): PlatformRealtimeEvent | null {
    if (this.invalidated.has(stored)) return null;
    if (stored.targetActorIds !== null && !stored.targetActorIds.has(actorId)) {
      return null;
    }

    let quietPayload: unknown;
    const blockChecker = checks?.isBlockedBetween ?? this.isBlockedBetween;
    const threadChecker = checks?.canAccessThread ?? this.canAccessThread;
    const { threadId, event } = stored;
    try {
      // Public channels only expose a redacted task to non-members. A cached
      // full task cannot be reused after its original recipient has left.
      const fullTask = event.type === "workspace.task.updated" || (!stored.transformForSubscriber &&
        !!(event.payload as {message?: {task_card?: unknown}} | null)?.message?.task_card);
      if (threadId && threadChecker && !threadChecker(threadId, actorId, !fullTask)) return null;
      const sender = stored.senderActorId ?? this.resolveSenderActorId(undefined, event.actor_handle, checks);
      if (sender && sender !== actorId && blockChecker) {
        const blocked = blockChecker(actorId, sender);
        if (threadId && (blocked || event.type === "im.message.created" || event.type === "im.message.updated")) {
          const project = checks?.quietGroupMessage ?? this.quietGroupMessage;
          quietPayload = project?.(threadId, actorId, sender, event, blocked);
        }
        if (quietPayload === null || (blocked && !quietPayload)) return null;
      }
      // A peer can withdraw a message without this node receiving the event.
      // Projections already read the store. Recheck cached snapshots as well.
      const canReplay = checks?.canReplayMessage ?? this.canReplayMessage;
      if (delayed && threadId && canReplay && !quietPayload && !stored.transformForSubscriber &&
          event.type.startsWith("im.") && !canReplay(threadId, actorId, event)) return null;
      const canReadPost=checks?.canReadPost ?? this.canReadPost;
      if (sender !== actorId && event.type.startsWith("social.") && canReadPost) {
        const data=event.payload as {post?:{post_id?:string};post_id?:string;update_kind?:string}|null;
        const id=data?.post?.post_id ?? data?.post_id;
        if (id && data?.update_kind!=="deleted" && data?.update_kind!=="removed" && !canReadPost(id,actorId)) return null;
      }
    } catch {
      return null;
    }

    if (quietPayload || stored.transformForSubscriber) {
      let transformedPayload: unknown;
      try {
        transformedPayload = quietPayload ?? stored.transformForSubscriber?.(actorId);
      } catch {
        return null;
      }
      if (transformedPayload === null || transformedPayload === undefined) {
        return null;
      }
      return Object.freeze({ ...stored.event, payload: transformedPayload });
    }
    return stored.event;
  }

  // Membership is read lazily. A connection joining while an old frame waits
  // in the FIFO may replay it from history but must never get it live as well.
  private *recipients(stored: StoredRealtimeEvent): IterableIterator<SubscriberEntry> {
    const targets = stored.targetActorIds;
    if (targets && targets.size < this.subscribers.size) {
      for (const actor of targets) {
        const group = this.byActor.get(actor);
        if (!group) continue;
        for (const sub of group) {
          if (sub.joinedAfter >= stored.event.seq) break;
          yield sub;
        }
      }
    } else {
      for (const sub of this.subscribers) {
        if (sub.joinedAfter >= stored.event.seq) break;
        if (!targets || targets.has(sub.actorId)) yield sub;
      }
    }
  }

  private dispatchNext(): void {
    const pending = this.dispatchQueue[0];
    if (!pending) return;
    const next = pending.recipients.next();
    if (next.done) {
      this.dispatchQueue.shift();
      return;
    }
    const sub = next.value;
    if (!this.subscribers.has(sub)) return;
    const event = this.resolveDeliveryForActor(pending.stored, sub.actorId, sub.checks,
      this.externalBus !== null || this.subscribers.size > SSE_FANOUT_SYNC_THRESHOLD);
    if (!event || this.closed || !this.subscribers.has(sub)) return;
    try {
      // Serialized projections are never shared between recipients.
      const frame = event === pending.stored.event
        ? pending.frame ??= formatSseFrame(event)
        : formatSseFrame(event);
      sub.listener(event, frame);
    } catch { /* Isolate a broken subscriber from subsequent deliveries. */ }
  }

  private drainDispatchQueue(): void {
    let remaining = SSE_FANOUT_BATCH_SIZE;
    while (this.dispatchQueue.length && remaining-- > 0) this.dispatchNext();
    if (this.dispatchQueue.length) {
      setImmediate(() => this.drainDispatchQueue());
    } else {
      this.dispatchScheduled = false;
    }
  }

  publish<T>(params: Publication<T>): PlatformRealtimeEvent<T> {
    const { event, senderActorId, threadId, targetActorIds } = this.publishLocal(params);

    if (this.externalBus && !this.closed && targetActorIds?.size !== 0) {
      // Functions cannot cross a bus. Never serialize the sender's privileged
      // view as a substitute. Peers without projection support receive the same
      // refresh signal as the Redis adapter and re-fetch via authenticated APIs.
      const projected = params.transformForSubscriber !== undefined;
      const privateProjection = projected && targetActorIds !== null;
      const envelope: ExternalEventEnvelope = Object.freeze({
        origin_node_id: this.nodeId,
        type: privateProjection ? "sync.applied" : event.type,
        ...(privateProjection && event.type === "im.message.created" && params.projectedMessageId
          ? { projected_message_id: params.projectedMessageId } : {}),
        actor_handle: event.actor_handle,
        ...(senderActorId !== null ? { sender_actor_id: senderActorId } : {}),
        ...(threadId !== null ? { thread_id: threadId } : {}),
        target_actor_ids: targetActorIds ? Object.freeze([...targetActorIds]) : null,
        payload: projected ? Object.freeze({}) : event.payload,
        timestamp: event.timestamp,
        event_id: event.id,
      });
      try {
        const res = this.externalBus.publish(envelope);
        if (
          res !== undefined &&
          res !== null &&
          typeof (res as Promise<void>).catch === "function"
        ) {
          void (res as Promise<void>).catch(() => {
            // Isolate external bus errors from local SSE delivery
          });
        }
      } catch {
        // Isolate synchronous external bus errors from local SSE delivery
      }
    }

    return event;
  }

  // Reconnection must never replay a pre-retraction message, pin or saved
  // excerpt. Invalidate queued deliveries as well as the bounded replay log.
  private readonly invalidated = new WeakSet<StoredRealtimeEvent>();

  forgetMessages(messageIds: readonly string[]): void {
    if (!messageIds.length) return;
    const ids = new Set(messageIds);
    type Reference = { message_id?: string };
    const invalidate = (entry: StoredRealtimeEvent) => {
      if (!entry.event.type.startsWith("im.")) return false;
      const data = entry.event.payload as Reference & {
        message?: Reference & { forwarded_message?: Reference; reply_to?: Reference };
        pinned_message?: Reference;
      } | null;
      const message = data?.message;
      if (![data, message, message?.forwarded_message, message?.reply_to, data?.pinned_message]
        .some(ref => ref?.message_id && ids.has(ref.message_id))) return false;
      this.invalidated.add(entry);
      return true;
    };
    // Replay indexes this bounded array by sequence. Keep invalid slots until eviction.
    for (const entry of this.history) invalidate(entry);
    for (const item of this.dispatchQueue) invalidate(item.stored);
  }

  private publishLocal<T>(params: Publication<T>): StoredRealtimeEvent<T> {
    const seq = this.nextSeq++;
    const event: PlatformRealtimeEvent<T> = Object.freeze({
      id: `evt_${String(seq)}_${randomUUID().slice(0, 8)}`,
      seq,
      type: params.type,
      timestamp: params.timestamp ?? new Date().toISOString(),
      actor_handle: params.actorHandle ?? null,
      payload: params.payload,
    });

    const targetSet = params.targetActorIds == null && !PRIVATE_EVENTS.has(params.type)
      ? null
      : new Set(params.targetActorIds ?? []);
    const senderActorId = this.resolveSenderActorId(
      params.senderActorId,
      params.actorHandle,
    );
    const threadId = this.inferThreadId(
      params.type,
      params.payload,
      params.threadId,
    );

    const stored: StoredRealtimeEvent<T> = {
      event,
      targetActorIds: targetSet,
      senderActorId,
      threadId,
      ...(params.transformForSubscriber
        ? { transformForSubscriber: params.transformForSubscriber }
        : {}),
    };

    if (params.type === "im.message.updated") {
      const update = params.payload as { update_kind?: string; message_id?: string } | null;
      if (update?.message_id && (update.update_kind === "retracted" || update.update_kind === "message_retracted")) {
        this.forgetMessages([update.message_id]);
      }
    }
    this.history.push(stored);
    if (this.history.length > this.maxHistorySize) {
      this.history.shift();
    }

    if (!this.closed && this.subscribers.size && targetSet?.size !== 0) {
      // Keep just an iterator per waiting event, not a copy of every listener.
      // When producers outpace dispatch, complete the oldest deliveries inline
      // to bound queue growth without silently losing a committed event.
      this.dispatchQueue.push({ stored, recipients: this.recipients(stored) });
      while (this.dispatchQueue.length > this.maxHistorySize) this.dispatchNext();
      if (!this.dispatchScheduled) {
        this.dispatchScheduled = true;
        if (this.subscribers.size <= SSE_FANOUT_SYNC_THRESHOLD) this.drainDispatchQueue();
        else setImmediate(() => this.drainDispatchQueue());
      }
    }
    return stored;
  }

  subscribe(
    actorId: string,
    listener: (event: PlatformRealtimeEvent) => void,
    options?: SubscriptionOptions,
  ): () => void {
    return this.subscribeWithFrame(actorId, event => listener(event), options);
  }

  private assertCanAcceptSubscriber(actorId: string): void {
    if (this.closed) throw new Error("Realtime event hub is closed.");
    if (this.subscribers.size >= this.maxSubscribersTotal) {
      throw new SseSubscriberLimitError("global", this.maxSubscribersTotal);
    }
    const actorSubs = this.byActor.get(actorId);
    if (actorSubs && actorSubs.size >= this.maxSubscribersPerActor) {
      throw new SseSubscriberLimitError("actor", this.maxSubscribersPerActor);
    }
  }

  private removeSubscriber(sub: SubscriberEntry): boolean {
    if (!this.subscribers.delete(sub)) return false;
    unindexSubscriber(this.byActor, sub.actorId, sub);
    if (sub.sessionToken) unindexSubscriber(this.bySession, sub.sessionToken, sub);
    return true;
  }

  private subscribeWithFrame(
    actorId: string,
    listener: SubscriberEntry["listener"],
    options?: SubscriptionOptions,
    checks?: PlatformEventAccessChecks,
  ): () => void {
    this.assertCanAcceptSubscriber(actorId);
    const sessionToken = options?.sessionToken?.trim() || null;
    const sub: SubscriberEntry = {
      actorId, sessionToken, listener, joinedAfter: this.getLatestSeq(),
      ...(options?.onEvict ? { onEvict: options.onEvict } : {}),
      ...(checks ? { checks } : {}),
    };
    this.subscribers.add(sub);
    indexSubscriber(this.byActor, actorId, sub);
    if (sessionToken) indexSubscriber(this.bySession, sessionToken, sub);
    return () => { this.removeSubscriber(sub); };
  }

  private evict(group: Set<SubscriberEntry> | undefined, keep?: string): number {
    if (!group) return 0;
    let evicted = 0;
    for (const sub of [...group]) {
      if (sub.sessionToken === keep || !this.removeSubscriber(sub)) continue;
      evicted++;
      try { sub.onEvict?.(); } catch { /* Continue evicting other sessions. */ }
    }
    return evicted;
  }

  evictSubscribersBySessionToken(sessionToken: string): number {
    return this.evict(this.bySession.get(sessionToken.trim()));
  }

  evictSubscribersForActor(actorId: string): number {
    return this.evict(this.byActor.get(actorId));
  }

  evictSubscribersForActorExceptSession(actorId: string, keepSessionToken: string | null): number {
    return this.evict(this.byActor.get(actorId), keepSessionToken?.trim() || undefined);
  }

  getEventsSince(
    sinceSeq: number,
    actorId: string,
    accessChecks?: PlatformEventAccessChecks,
  ): readonly PlatformRealtimeEvent[] {
    const out: PlatformRealtimeEvent[] = [];
    for (const entry of this.history) {
      if (entry.event.seq <= sinceSeq) {
        continue;
      }
      const resolved = this.resolveDeliveryForActor(entry, actorId, accessChecks);
      if (resolved) out.push(resolved);
    }
    return Object.freeze(out);
  }

  getLatestSeq(): number {
    return this.nextSeq - 1;
  }

  getSubscriberCount(): number {
    return this.subscribers.size;
  }

  getActorSubscriberCount(actorId: string): number {
    return this.byActor.get(actorId)?.size ?? 0;
  }

  getSubscriberLimits(): {
    readonly maxSubscribersTotal: number;
    readonly maxSubscribersPerActor: number;
  } {
    return Object.freeze({
      maxSubscribersTotal: this.maxSubscribersTotal,
      maxSubscribersPerActor: this.maxSubscribersPerActor,
    });
  }

  setTyping(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly handle: string;
    readonly displayName: string;
    readonly memberActorIds: readonly string[];
    readonly isTyping: boolean;
    readonly ttlMs?: number;
  }): ActiveTyperView {
    const key = `${params.threadId}::${params.actorId}`;
    const existing = this.typingEntries.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.typingEntries.delete(key);
    }

    const nowMs = Date.now();
    if (!params.isTyping) {
      const stopped: ActiveTyperView = Object.freeze({
        thread_id: params.threadId,
        handle: params.handle,
        display_name: params.displayName,
        is_typing: false,
        expires_at: new Date(nowMs).toISOString(),
      });
      this.publish({
        type: "im.typing",
        actorHandle: params.handle,
        senderActorId: params.actorId,
        threadId: params.threadId,
        targetActorIds: params.memberActorIds,
        payload: stopped,
      });
      return stopped;
    }

    const ttlMs = params.ttlMs ?? DEFAULT_TYPING_TTL_MS;
    const expiresAtMs = nowMs + ttlMs;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const timer = setTimeout(() => {
      const current = this.typingEntries.get(key);
      if (!current || current.expiresAtMs !== expiresAtMs) {
        return;
      }
      this.typingEntries.delete(key);
      if (!this.closed) {
        this.publish({
          type: "im.typing",
          actorHandle: params.handle,
          senderActorId: params.actorId,
          threadId: params.threadId,
          targetActorIds: params.memberActorIds,
          payload: Object.freeze({
            thread_id: params.threadId,
            handle: params.handle,
            display_name: params.displayName,
            is_typing: false,
            expires_at: new Date().toISOString(),
          }),
        });
      }
    }, ttlMs);
    timer.unref();

    this.typingEntries.set(key, {
      threadId: params.threadId,
      actorId: params.actorId,
      handle: params.handle,
      displayName: params.displayName,
      expiresAtMs,
      expiresAtIso,
      memberActorIds: [...params.memberActorIds],
      timer,
    });

    const active: ActiveTyperView = Object.freeze({
      thread_id: params.threadId,
      handle: params.handle,
      display_name: params.displayName,
      is_typing: true,
      expires_at: expiresAtIso,
    });
    this.publish({
      type: "im.typing",
      actorHandle: params.handle,
      senderActorId: params.actorId,
      threadId: params.threadId,
      targetActorIds: params.memberActorIds,
      payload: active,
    });
    return active;
  }

  clearTypingSilently(threadId: string, actorId: string): void {
    const key = `${threadId}::${actorId}`;
    const existing = this.typingEntries.get(key);
    if (!existing) {
      return;
    }
    clearTimeout(existing.timer);
    this.typingEntries.delete(key);
    if (!this.closed) {
      this.publish({
        type: "im.typing",
        actorHandle: existing.handle,
        senderActorId: existing.actorId,
        threadId: existing.threadId,
        targetActorIds: existing.memberActorIds,
        payload: Object.freeze({
          thread_id: existing.threadId,
          handle: existing.handle,
          display_name: existing.displayName,
          is_typing: false,
          expires_at: new Date().toISOString(),
        }),
      });
    }
  }

  getActiveTypers(
    threadId: string,
    viewerActorId?: string | null,
    isBlockedBetween?: (actorA: string, actorB: string) => boolean,
  ): readonly ActiveTyperView[] {
    const nowMs = Date.now();
    const blockChecker = isBlockedBetween ?? this.isBlockedBetween;
    const active: ActiveTyperView[] = [];
    for (const [key, entry] of this.typingEntries.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        clearTimeout(entry.timer);
        this.typingEntries.delete(key);
        continue;
      }
      if (entry.threadId === threadId) {
        if (
          viewerActorId &&
          blockChecker &&
          entry.actorId !== viewerActorId &&
          blockChecker(viewerActorId, entry.actorId)
        ) {
          continue;
        }
        active.push(
          Object.freeze({
            thread_id: entry.threadId,
            handle: entry.handle,
            display_name: entry.displayName,
            is_typing: true,
            expires_at: entry.expiresAtIso,
          }),
        );
      }
    }
    return Object.freeze(active);
  }

  /**
   * Attaches a live Node HTTP `ServerResponse` as a standard `text/event-stream` SSE channel.
   * Returns a cleanup callback invoked automatically on client disconnect or hub close.
   */
  attachSseStream(params: {
    readonly res: ServerResponse;
    readonly actorId: string;
    readonly actorHandle: string;
    readonly sinceSeq?: number;
    readonly lastEpoch?: string | null;
    readonly sessionToken?: string | null;
    readonly isSessionStillValid?: () => boolean;
    readonly isBlockedBetween?: (actorA: string, actorB: string) => boolean;
    readonly resolveActorIdByHandle?: (handle: string) => string | null;
    readonly canAccessThread?: (threadId: string, actorId: string, allowPublicChannelRead?: boolean) => boolean;
  }): () => void {
    const {
      res,
      actorId,
      actorHandle,
      sinceSeq,
      lastEpoch,
      sessionToken,
      isSessionStillValid,
      isBlockedBetween,
      resolveActorIdByHandle,
      canAccessThread,
    } = params;
    const accessChecks: PlatformEventAccessChecks = {
      ...(isBlockedBetween !== undefined ? { isBlockedBetween } : {}),
      ...(resolveActorIdByHandle !== undefined
        ? { resolveActorIdByHandle }
        : {}),
      ...(canAccessThread !== undefined ? { canAccessThread } : {}),
    };
    this.assertCanAcceptSubscriber(actorId);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });

    let cleaned = false;
    let unsubscribe = (): void => {};
    // Keep only a cursor for privileged frames. On drain we must resolve the
    // current permissions and current per-viewer projection, just as in replay.
    const pending: { seq: number; bytes: number }[] = [];
    const negotiation = this.computeSseNegotiation({
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      ...(lastEpoch !== undefined ? { lastEpoch } : {}),
    });
    const { latestSeq, requestedSinceSeq, resetRequired } = negotiation;
    let replayAfter = resetRequired ? latestSeq : requestedSinceSeq ?? latestSeq;
    let welcome: string | undefined;
    let pendingBytes = 0;
    let stalledAt: number | undefined;

    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      pending.length = 0;
      pendingBytes = 0;
      res.off?.("drain", flushPending);
      res.off?.("close", cleanup);
      res.off?.("error", cleanup);
      this.sseWriters.delete(cleanup);
      this.stopSharedHeartbeatIfIdle();
      unsubscribe();
      if (!res.writableEnded && !res.destroyed) {
        try { res.end(); } catch { /* Already disconnected. */ }
      }
    };
    const dropSlow = () => {
      this.droppedSlowTotal++;
      // end() alone can retain an unwritable socket and its buffered frames.
      // An interrupted stream resumes from its last complete event ID.
      try { res.destroy?.(); } finally { cleanup(); }
    };
    const live = (): boolean => {
      try {
        if (!cleaned && !res.writableEnded && !res.destroyed && (!isSessionStillValid || isSessionStillValid())) return true;
      } catch { /* A failed session lookup cannot authorize delivery. */ }
      cleanup();
      return false;
    };
    const write = (chunk: string) => {
      try {
        if (!res.write(chunk) || res.writableNeedDrain) stalledAt ??= Date.now();
      } catch { cleanup(); }
    };
    const resolve = (seq: number) => {
      const stored = this.history[seq - this.getHistoryFloor()];
      if (!stored || stored.event.seq !== seq) {
        dropSlow(); // The next handshake will negotiate a full resync.
        return null;
      }
      return this.resolveDeliveryForActor(stored, actorId, accessChecks);
    };
    const nextReplay = () => {
      while (!cleaned && replayAfter < latestSeq) {
        const event = resolve(++replayAfter);
        if (event) return event;
      }
      return null;
    };
    const flushPending = () => {
      if (!live()) return;
      if (res.writableNeedDrain) {
        stalledAt ??= Date.now();
        return;
      }
      stalledAt = undefined;
      if (welcome) {
        write(welcome);
        welcome = undefined;
      }
      // Replayed frames use only a cursor. A large history must not immediately
      // overflow the small live queue when a socket needs its first drain.
      while (stalledAt === undefined && !cleaned) {
        let event = nextReplay();
        const delayedLive = !event;
        if (delayedLive) {
          const item = pending.shift();
          if (!item) break;
          pendingBytes -= item.bytes;
          event = resolve(item.seq);
        }
        if (!event) continue;
        try {
          const frame = formatSseFrame(event);
          if (delayedLive && Buffer.byteLength(frame) + pendingBytes > SSE_MAX_PENDING_BYTES) return dropSlow();
          write(frame);
        } catch { cleanup(); }
      }
    };

    res.on?.("drain", flushPending);
    res.on?.("close", cleanup);
    res.on?.("error", cleanup);
    const sendLive = (event: PlatformRealtimeEvent, frame: string): void => {
      if (!live()) return;
      if (stalledAt === undefined && !res.writableNeedDrain && !pending.length) return write(frame);
      const bytes = Buffer.byteLength(frame);
      if (pending.length >= SSE_MAX_PENDING_FRAMES || pendingBytes + bytes > SSE_MAX_PENDING_BYTES) {
        return dropSlow();
      }
      pending.push({ seq: event.seq, bytes });
      pendingBytes += bytes;
      stalledAt ??= Date.now();
    };

    if (!live()) return cleanup;
    const first = nextReplay();
    welcome = this.formatWelcome(actorHandle, negotiation, first !== null);
    // Recheck even the first projection after a blocked handshake.
    if (first) replayAfter = first.seq - 1;
    flushPending();
    if (cleaned) {
      return cleanup;
    }

    unsubscribe = this.subscribeWithFrame(
      actorId, sendLive,
      { sessionToken: sessionToken ?? null, onEvict: cleanup }, accessChecks,
    );
    this.sseWriters.set(cleanup, () => {
      if (!live()) return;
      if (stalledAt !== undefined && Date.now() - stalledAt >= 2 * SSE_KEEPALIVE_INTERVAL_MS) return dropSlow();
      if (stalledAt === undefined && !res.writableNeedDrain && !pending.length) write(": keepalive\n\n");
    });
    this.ensureSharedHeartbeatRunning();
    return cleanup;
  }

  close(): void {
    this.closed = true;
    this.dispatchQueue.length = 0;
    this.dispatchScheduled = false;
    if (this.externalBusUnsubscribe !== null) {
      try {
        this.externalBusUnsubscribe();
      } catch {
        // Ignore unsubscribe cleanup failure
      }
      this.externalBusUnsubscribe = null;
    }
    if (this.sharedHeartbeatTimer !== null) {
      clearInterval(this.sharedHeartbeatTimer);
      this.sharedHeartbeatTimer = null;
    }
    for (const entry of this.typingEntries.values()) {
      clearTimeout(entry.timer);
    }
    this.typingEntries.clear();
    for (const cleanup of this.sseWriters.keys()) {
      cleanup();
    }
    this.sseWriters.clear();
    this.history.length = 0;
    this.subscribers.clear();
    this.byActor.clear();
    this.bySession.clear();
  }
}
