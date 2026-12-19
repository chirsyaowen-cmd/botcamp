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
  readonly quietGroupMessage?: (room: string, viewer: string, sender: string, event: PlatformRealtimeEvent, blocked: boolean) => unknown | null;
  readonly canReadPost?: (postId:string, viewer:string) => boolean;
  readonly isBlockedBetween?: (actorA: string, actorB: string) => boolean;
  readonly resolveActorIdByHandle?: (handle: string) => string | null;
  readonly canAccessThread?: (threadId: string, actorId: string) => boolean;
}

interface StoredRealtimeEvent {
  readonly event: PlatformRealtimeEvent;
  readonly targetActorIds: ReadonlySet<string> | null;
  readonly senderActorId: string | null;
  readonly threadId: string | null;
  readonly transformForSubscriber?: (actorId: string) => unknown | null;
}

interface PendingDispatchItem {
  readonly stored: StoredRealtimeEvent;
  readonly preformattedFrame: string;
  readonly matchedSubscribers: readonly SubscriberEntry[];
  cursor: number;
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

interface SubscriberEntry {
  readonly subscriberId: string;
  readonly actorId: string;
  readonly sessionToken: string | null;
  readonly listener: (
    event: PlatformRealtimeEvent,
    preformattedFrame: string,
  ) => void;
  readonly onEvict?: () => void;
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
}

export interface ExternalEventBusAdapter {
  publish(envelope: ExternalEventEnvelope): void | Promise<void>;
  subscribe(
    onEnvelope: (envelope: ExternalEventEnvelope) => void,
  ): () => void;
  close?(): void | Promise<void>;
}

export interface PlatformEventHubOptions {
  readonly nodeId?: string;
  readonly externalBus?: ExternalEventBusAdapter;
  readonly maxHistorySize?: number;
  readonly maxSubscribersTotal?: number;
  readonly maxSubscribersPerActor?: number;
  readonly isBlockedBetween?: (actorA: string, actorB: string) => boolean;
  readonly resolveActorIdByHandle?: (handle: string) => string | null;
  readonly canAccessThread?: (threadId: string, actorId: string) => boolean;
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
  private readonly subscribers = new Map<string, SubscriberEntry>();
  private readonly subscriberIdsByActor = new Map<string, Set<string>>();
  private readonly history: StoredRealtimeEvent[] = [];
  private readonly maxHistorySize: number;
  private readonly maxSubscribersTotal: number;
  private readonly maxSubscribersPerActor: number;
  private readonly typingEntries = new Map<string, TypingEntry>();
  private readonly activeSseCleanups = new Set<() => void>();
  private readonly sseKeepaliveWriters = new Set<() => void>();
  private readonly dispatchQueue: PendingDispatchItem[] = [];
  private dispatchScheduled = false;
  private readonly externalBus: ExternalEventBusAdapter | null;
  private externalBusUnsubscribe: (() => void) | null = null;
  private sharedHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private quietGroupMessage?: PlatformEventAccessChecks["quietGroupMessage"];
  private isBlockedBetween: ((actorA: string, actorB: string) => boolean) | null =
    null;
  private resolveActorIdByHandle: ((handle: string) => string | null) | null =
    null;
  private canAccessThread: ((threadId: string, actorId: string) => boolean) | null =
    null;
  private canReadPost?: PlatformEventAccessChecks["canReadPost"];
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
    this.isBlockedBetween = options?.isBlockedBetween ?? null;
    this.resolveActorIdByHandle = options?.resolveActorIdByHandle ?? null;
    this.canAccessThread = options?.canAccessThread ?? null;
    this.externalBus = options?.externalBus ?? null;
    if (this.externalBus) {
      this.externalBusUnsubscribe = this.externalBus.subscribe((envelope) => {
        if (this.closed) {
          return;
        }
        if (envelope.origin_node_id === this.nodeId) {
          return;
        }
        this.publishLocal({
          type: envelope.type,
          actorHandle: envelope.actor_handle,
          ...(envelope.sender_actor_id !== undefined
            ? { senderActorId: envelope.sender_actor_id }
            : {}),
          ...(envelope.thread_id !== undefined
            ? { threadId: envelope.thread_id }
            : {}),
          targetActorIds: envelope.target_actor_ids,
          payload: envelope.payload,
          timestamp: envelope.timestamp,
        });
      });
    }
  }

  configureAccessChecks(checks: PlatformEventAccessChecks): void {
    if (checks.quietGroupMessage !== undefined) this.quietGroupMessage=checks.quietGroupMessage;
    if (checks.canReadPost) this.canReadPost = checks.canReadPost;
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

  private ensureSharedHeartbeatRunning(): void {
    if (
      this.closed ||
      this.sharedHeartbeatTimer !== null ||
      this.sseKeepaliveWriters.size === 0
    ) {
      return;
    }
    this.sharedHeartbeatTimer = setInterval(() => {
      for (const writeKeepalive of [...this.sseKeepaliveWriters]) {
        try {
          writeKeepalive();
        } catch {
          // Isolate broken writer from shared heartbeat loop
        }
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);
    this.sharedHeartbeatTimer.unref();
  }

  private stopSharedHeartbeatIfIdle(): void {
    if (
      this.sseKeepaliveWriters.size === 0 &&
      this.sharedHeartbeatTimer !== null
    ) {
      clearInterval(this.sharedHeartbeatTimer);
      this.sharedHeartbeatTimer = null;
    }
  }

  private inferThreadId(
    type: PlatformEventType,
    payload: unknown,
    explicitThreadId?: string | null,
  ): string | null {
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
    defaultFrame: string | null,
    checks?: PlatformEventAccessChecks,
  ): {
    readonly event: PlatformRealtimeEvent;
    readonly frame: string;
  } | null {
    if (this.invalidated.has(stored)) return null;
    if (stored.targetActorIds !== null && !stored.targetActorIds.has(actorId)) {
      return null;
    }

    let quietPayload: unknown;
    const blockChecker = checks?.isBlockedBetween ?? this.isBlockedBetween;
    const threadChecker = checks?.canAccessThread ?? this.canAccessThread;
    const { threadId, event } = stored;
    try {
      if (threadId && threadChecker && !threadChecker(threadId, actorId)) return null;
      const sender = stored.senderActorId ?? this.resolveSenderActorId(undefined, event.actor_handle, checks);
      if (sender && sender !== actorId && blockChecker) {
        const blocked = blockChecker(actorId, sender);
        if (threadId && (blocked || event.type === "im.message.created" || event.type === "im.message.updated")) {
          const project = checks?.quietGroupMessage ?? this.quietGroupMessage;
          quietPayload = project?.(threadId, actorId, sender, event, blocked);
        }
        if (quietPayload === null || (blocked && !quietPayload)) return null;
      }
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
      const customizedEvent: PlatformRealtimeEvent = Object.freeze({
        id: stored.event.id,
        seq: stored.event.seq,
        type: stored.event.type,
        timestamp: stored.event.timestamp,
        actor_handle: stored.event.actor_handle,
        payload: transformedPayload,
      });
      return {
        event: customizedEvent,
        frame: formatSseFrame(customizedEvent),
      };
    }

    return {
      event: stored.event,
      frame: defaultFrame ?? formatSseFrame(stored.event),
    };
  }

  private deliverStoredToSubscriber(
    stored: StoredRealtimeEvent,
    defaultFrame: string,
    sub: SubscriberEntry,
  ): void {
    if (this.closed || !this.subscribers.has(sub.subscriberId)) {
      return;
    }
    const resolved = this.resolveDeliveryForActor(
      stored,
      sub.actorId,
      defaultFrame,
    );
    if (!resolved) {
      return;
    }
    try {
      sub.listener(resolved.event, resolved.frame);
    } catch {
      // Isolate misbehaving listener from the fanout loop
    }
  }

  private drainDispatchQueue(): void {
    this.dispatchScheduled = false;
    if (this.closed) {
      this.dispatchQueue.length = 0;
      return;
    }
    let remainingBudget = SSE_FANOUT_BATCH_SIZE;
    while (
      remainingBudget > 0 &&
      this.dispatchQueue.length > 0 &&
      !this.closed
    ) {
      const current = this.dispatchQueue[0];
      if (!current) {
        this.dispatchQueue.shift();
        continue;
      }
      const end = Math.min(
        current.cursor + remainingBudget,
        current.matchedSubscribers.length,
      );
      const batchCount = end - current.cursor;
      for (; current.cursor < end; current.cursor += 1) {
        const sub = current.matchedSubscribers[current.cursor];
        if (sub) {
          this.deliverStoredToSubscriber(
            current.stored,
            current.preformattedFrame,
            sub,
          );
        }
      }
      remainingBudget -= batchCount;
      if (current.cursor >= current.matchedSubscribers.length) {
        this.dispatchQueue.shift();
      }
    }
    if (this.dispatchQueue.length > 0 && !this.closed) {
      this.dispatchScheduled = true;
      setImmediate(() => {
        this.drainDispatchQueue();
      });
    }
  }

  publish<T>(params: {
    readonly type: PlatformEventType;
    readonly actorHandle?: string | null;
    readonly senderActorId?: string | null;
    readonly threadId?: string | null;
    readonly targetActorIds?: readonly string[] | null;
    readonly payload: T;
    readonly timestamp?: string;
    readonly transformForSubscriber?: (actorId: string) => T | null;
  }): PlatformRealtimeEvent<T> {
    const event = this.publishLocal(params);

    if (this.externalBus && !this.closed) {
      const resolvedSenderId = this.resolveSenderActorId(
        params.senderActorId,
        params.actorHandle,
      );
      const inferredThreadId = this.inferThreadId(
        params.type,
        params.payload,
        params.threadId,
      );
      const envelope: ExternalEventEnvelope<T> = Object.freeze({
        origin_node_id: this.nodeId,
        type: event.type,
        actor_handle: event.actor_handle,
        ...(resolvedSenderId !== null
          ? { sender_actor_id: resolvedSenderId }
          : {}),
        ...(inferredThreadId !== null ? { thread_id: inferredThreadId } : {}),
        target_actor_ids:
          params.targetActorIds !== undefined && params.targetActorIds !== null
            ? Object.freeze([...params.targetActorIds])
            : null,
        payload: event.payload,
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
      const data = entry.event.payload as {
        message?: Reference & { forwarded_message?: Reference; reply_to?: Reference };
        pinned_message?: Reference;
      } | null;
      const message = data?.message;
      if (![message, message?.forwarded_message, message?.reply_to, data?.pinned_message]
        .some(ref => ref?.message_id && ids.has(ref.message_id))) return false;
      this.invalidated.add(entry);
      return true;
    };
    for (let i = this.history.length - 1; i >= 0; i--) {
      const entry = this.history[i];
      if (entry && invalidate(entry)) this.history.splice(i, 1);
    }
    for (const item of this.dispatchQueue) invalidate(item.stored);
  }

  private publishLocal<T>(params: {
    readonly type: PlatformEventType;
    readonly actorHandle?: string | null;
    readonly senderActorId?: string | null;
    readonly threadId?: string | null;
    readonly targetActorIds?: readonly string[] | null;
    readonly payload: T;
    readonly timestamp?: string;
    readonly transformForSubscriber?: (actorId: string) => T | null;
  }): PlatformRealtimeEvent<T> {
    const seq = this.nextSeq++;
    const event: PlatformRealtimeEvent<T> = Object.freeze({
      id: `evt_${String(seq)}_${randomUUID().slice(0, 8)}`,
      seq,
      type: params.type,
      timestamp: params.timestamp ?? new Date().toISOString(),
      actor_handle: params.actorHandle ?? null,
      payload: params.payload,
    });

    const targetSet =
      params.targetActorIds !== undefined && params.targetActorIds !== null
        ? new Set(params.targetActorIds)
        : null;
    const senderActorId = this.resolveSenderActorId(
      params.senderActorId,
      params.actorHandle,
    );
    const threadId = this.inferThreadId(
      params.type,
      params.payload,
      params.threadId,
    );

    const stored: StoredRealtimeEvent = {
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

    // Pre-serialize default SSE frame once when no per-subscriber transform is needed
    const preformattedFrame = stored.transformForSubscriber
      ? ""
      : formatSseFrame(event);
    const matchedSubscribers: SubscriberEntry[] = [];
    for (const sub of this.subscribers.values()) {
      if (targetSet !== null && !targetSet.has(sub.actorId)) {
        continue;
      }
      matchedSubscribers.push(sub);
    }

    if (matchedSubscribers.length === 0) {
      return event;
    }

    // Strict FIFO ordering: deliver synchronously only when queue is empty and subscriber count is small;
    // otherwise enqueue onto the single FIFO dispatch queue so Event N finishes across all subscribers
    // before Event N+1 starts.
    if (
      this.dispatchQueue.length === 0 &&
      this.subscribers.size <= SSE_FANOUT_SYNC_THRESHOLD
    ) {
      for (const sub of matchedSubscribers) {
        this.deliverStoredToSubscriber(stored, preformattedFrame, sub);
      }
      return event;
    }

    this.dispatchQueue.push({
      stored,
      preformattedFrame,
      matchedSubscribers,
      cursor: 0,
    });
    if (!this.dispatchScheduled && !this.closed) {
      this.dispatchScheduled = true;
      setImmediate(() => {
        this.drainDispatchQueue();
      });
    }

    return event;
  }

  subscribe(
    actorId: string,
    listener: (event: PlatformRealtimeEvent) => void,
    options?: {
      readonly sessionToken?: string | null;
      readonly onEvict?: () => void;
    },
  ): () => void {
    return this.subscribeWithFrame(
      actorId,
      (event) => {
        listener(event);
      },
      options,
    );
  }

  private assertCanAcceptSubscriber(actorId: string): void {
    if (this.subscribers.size >= this.maxSubscribersTotal) {
      throw new SseSubscriberLimitError("global", this.maxSubscribersTotal);
    }
    const actorSubs = this.subscriberIdsByActor.get(actorId);
    if (actorSubs && actorSubs.size >= this.maxSubscribersPerActor) {
      throw new SseSubscriberLimitError("actor", this.maxSubscribersPerActor);
    }
  }

  private removeSubscriberById(subscriberId: string): boolean {
    const existing = this.subscribers.get(subscriberId);
    if (!existing) {
      return false;
    }
    this.subscribers.delete(subscriberId);
    const actorSubs = this.subscriberIdsByActor.get(existing.actorId);
    if (actorSubs) {
      actorSubs.delete(subscriberId);
      if (actorSubs.size === 0) {
        this.subscriberIdsByActor.delete(existing.actorId);
      }
    }
    return true;
  }

  private subscribeWithFrame(
    actorId: string,
    listener: (event: PlatformRealtimeEvent, preformattedFrame: string) => void,
    options?: {
      readonly sessionToken?: string | null;
      readonly onEvict?: () => void;
    },
  ): () => void {
    this.assertCanAcceptSubscriber(actorId);
    const subscriberId = `sub_${randomUUID()}`;
    const trimmedSessionToken = options?.sessionToken?.trim() || null;
    this.subscribers.set(subscriberId, {
      subscriberId,
      actorId,
      sessionToken: trimmedSessionToken,
      listener,
      ...(options?.onEvict ? { onEvict: options.onEvict } : {}),
    });
    let actorSubs = this.subscriberIdsByActor.get(actorId);
    if (!actorSubs) {
      actorSubs = new Set<string>();
      this.subscriberIdsByActor.set(actorId, actorSubs);
    }
    actorSubs.add(subscriberId);
    return () => {
      this.removeSubscriberById(subscriberId);
    };
  }

  evictSubscribersBySessionToken(sessionToken: string): number {
    const trimmed = sessionToken.trim();
    if (trimmed.length === 0) {
      return 0;
    }
    let evicted = 0;
    for (const sub of [...this.subscribers.values()]) {
      if (sub.sessionToken === trimmed) {
        this.removeSubscriberById(sub.subscriberId);
        evicted += 1;
        try {
          sub.onEvict?.();
        } catch {
          // Isolate eviction cleanup errors
        }
      }
    }
    return evicted;
  }

  evictSubscribersForActor(actorId: string): number {
    let evicted = 0;
    for (const sub of [...this.subscribers.values()]) {
      if (sub.actorId === actorId) {
        this.removeSubscriberById(sub.subscriberId);
        evicted += 1;
        try {
          sub.onEvict?.();
        } catch {
          // Isolate eviction cleanup errors
        }
      }
    }
    return evicted;
  }

  evictSubscribersForActorExceptSession(
    actorId: string,
    keepSessionToken: string | null,
  ): number {
    const keepTrimmed = keepSessionToken?.trim() || null;
    let evicted = 0;
    for (const sub of [...this.subscribers.values()]) {
      if (
        sub.actorId === actorId &&
        (keepTrimmed === null || sub.sessionToken !== keepTrimmed)
      ) {
        this.removeSubscriberById(sub.subscriberId);
        evicted += 1;
        try {
          sub.onEvict?.();
        } catch {
          // Isolate eviction cleanup errors
        }
      }
    }
    return evicted;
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
      const resolved = this.resolveDeliveryForActor(
        entry,
        actorId,
        null,
        accessChecks,
      );
      if (!resolved) {
        continue;
      }
      out.push(resolved.event);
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
    return this.subscriberIdsByActor.get(actorId)?.size ?? 0;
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
    readonly canAccessThread?: (threadId: string, actorId: string) => boolean;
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
    let writeKeepalive = (): void => {};
    let flushPending = (): void => {};
    const pendingChunks: string[] = [];
    let pendingBytes = 0;
    let waitingForDrain = false;

    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      pendingChunks.length = 0;
      pendingBytes = 0;
      waitingForDrain = false;
      if (typeof res.off === "function") {
        res.off("drain", flushPending);
      }
      this.sseKeepaliveWriters.delete(writeKeepalive);
      this.stopSharedHeartbeatIfIdle();
      unsubscribe();
      this.activeSseCleanups.delete(cleanup);
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // Ignore socket already closed
        }
      }
    };

    const isSessionRevoked = (): boolean => {
      if (!isSessionStillValid) {
        return false;
      }
      try {
        return !isSessionStillValid();
      } catch {
        return true;
      }
    };

    flushPending = (): void => {
      waitingForDrain = false;
      if (cleaned || res.writableEnded || res.destroyed || isSessionRevoked()) {
        cleanup();
        return;
      }
      while (pendingChunks.length > 0) {
        if (res.writableNeedDrain) {
          waitingForDrain = true;
          return;
        }
        const next = pendingChunks.shift();
        if (next === undefined) {
          break;
        }
        pendingBytes -= Buffer.byteLength(next, "utf8");
        try {
          const ok = res.write(next);
          if (!ok || res.writableNeedDrain) {
            waitingForDrain = true;
            return;
          }
        } catch {
          cleanup();
          return;
        }
      }
    };

    if (typeof res.on === "function") {
      res.on("drain", flushPending);
    }

    const writeSafe = (chunk: string, isKeepalive = false): void => {
      if (cleaned || res.writableEnded || res.destroyed || isSessionRevoked()) {
        cleanup();
        return;
      }
      if (waitingForDrain || res.writableNeedDrain || pendingChunks.length > 0) {
        if (isKeepalive) {
          return;
        }
        const chunkBytes = Buffer.byteLength(chunk, "utf8");
        if (
          pendingChunks.length + 1 > SSE_MAX_PENDING_FRAMES ||
          pendingBytes + chunkBytes > SSE_MAX_PENDING_BYTES
        ) {
          this.droppedSlowTotal += 1;
          cleanup();
          return;
        }
        pendingChunks.push(chunk);
        pendingBytes += chunkBytes;
        waitingForDrain = true;
        return;
      }
      try {
        const ok = res.write(chunk);
        if (!ok || res.writableNeedDrain) {
          waitingForDrain = true;
        }
      } catch {
        cleanup();
      }
    };

    const negotiation = this.computeSseNegotiation({
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      ...(lastEpoch !== undefined ? { lastEpoch } : {}),
    });

    const missedEvents =
      negotiation.requestedSinceSeq !== null && !negotiation.resetRequired
        ? this.getEventsSince(
            negotiation.requestedSinceSeq,
            actorId,
            accessChecks,
          )
        : [];

    const welcomeEvent: PlatformRealtimeEvent = Object.freeze({
      id: `conn_${randomUUID().slice(0, 8)}`,
      seq: negotiation.latestSeq,
      type: "connected",
      timestamp: new Date().toISOString(),
      actor_handle: actorHandle,
      payload: Object.freeze({
        handle: actorHandle,
        seq: negotiation.latestSeq,
        latest_seq: negotiation.latestSeq,
        server_epoch: this.serverEpoch,
        history_floor: negotiation.historyFloor,
        reset_required: negotiation.resetRequired,
      }),
    });
    // Omit `id:` on `connected` when replaying missed events so Last-Event-ID advances monotonically per replayed frame
    writeSafe(formatSseFrame(welcomeEvent, { omitId: missedEvents.length > 0 }));

    for (const missed of missedEvents) {
      if (cleaned) {
        break;
      }
      writeSafe(formatSseFrame(missed));
    }

    if (cleaned) {
      return cleanup;
    }

    unsubscribe = this.subscribeWithFrame(
      actorId,
      (_event, preformattedFrame) => {
        writeSafe(preformattedFrame);
      },
      {
        sessionToken: sessionToken ?? null,
        onEvict: cleanup,
      },
    );

    writeKeepalive = (): void => {
      writeSafe(": keepalive\n\n", true);
    };
    this.sseKeepaliveWriters.add(writeKeepalive);
    this.ensureSharedHeartbeatRunning();

    this.activeSseCleanups.add(cleanup);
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
    this.sseKeepaliveWriters.clear();
    for (const entry of this.typingEntries.values()) {
      clearTimeout(entry.timer);
    }
    this.typingEntries.clear();
    for (const cleanup of [...this.activeSseCleanups]) {
      cleanup();
    }
    this.activeSseCleanups.clear();
    this.subscribers.clear();
    this.subscriberIdsByActor.clear();
  }
}
