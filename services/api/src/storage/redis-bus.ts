import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { ExternalEventBusAdapter, ExternalEventEnvelope, PlatformEventType } from "../platform-events.js";

export interface RedisInvalidationOptions {
  url: string;
  namespace: string;
  secret: string;
}

interface Client {
  readonly isOpen: boolean;
  readonly isReady: boolean;
  publish(channel: string, message: string): Promise<number>;
  destroy(): void;
}
type Listener = (event: ExternalEventEnvelope) => void;
type Hint = {
  origin: string;
  kind: "sync.applied" | "region.updated";
  targets: readonly string[] | null;
  sender: string | null;
  thread: string | null;
  at: number;
};

const globalUpdates = new Set<PlatformEventType>([
  "social.post.created", "social.post.updated", "social.post_updated", "social.comment.created", "profile.updated",
]);
const transient = new Set<PlatformEventType>(["connected", "im.typing", "im.read", "camp.updated"]);
const lifetime = 15_000;
const maxBytes = 64 * 1024;
const maxPending = 256;
const identifier = (id: unknown): id is string =>
  typeof id === "string" && !!id && id.length <= 256 && !/[\r\n]/.test(id);
function valid(h: Hint): boolean {
  return identifier(h.origin) && (h.kind === "sync.applied" || h.kind === "region.updated") &&
    (h.targets === null || (Array.isArray(h.targets) && h.targets.length > 0 &&
      h.targets.length <= 1_024 && h.targets.every(identifier))) &&
    (h.sender === null || identifier(h.sender)) && (h.thread === null || identifier(h.thread)) &&
    Number.isSafeInteger(h.at) && Math.abs(Date.now() - h.at) <= lifetime;
}

function invalid(): never {
  throw new Error("Invalid Redis invalidation settings. Check the URL, namespace and shared secret.");
}

/** Redis carries authenticated wake-ups only. The browser re-fetches data using its own
 * credentials. No message, private per-subscriber projection, session, or event body is sent. */
export class RedisInvalidationBus implements ExternalEventBusAdapter {
  readonly #url: string;
  readonly #channel: string;
  readonly #key: Buffer;
  readonly #listeners = new Map<Listener, (() => void) | undefined>();
  readonly #pending = new Map<string, Hint>();
  readonly #seen = new Map<string, number>();
  #publisher: Client | undefined;
  #subscriber: Client | undefined;
  #flush: NodeJS.Timeout | undefined;
  #retry: NodeJS.Timeout | undefined;
  #attempts = 0;
  #closed = false;
  #connected = false;
  #published = 0;
  #received = 0;
  #dropped = 0;
  #reconnects = 0;

  constructor(options: RedisInvalidationOptions) {
    const { url, namespace, secret } = options;
    if (typeof namespace !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(namespace) ||
        typeof secret !== "string" || Buffer.byteLength(secret.trim()) < 32 || secret.length > 1024) invalid();
    try {
      const u = new URL(url);
      if (!["redis:", "rediss:"].includes(u.protocol) || !u.hostname || u.search || u.hash ||
        !/^\/?(?:0)?$/.test(u.pathname)) invalid();
    } catch { invalid(); }
    this.#url = url;
    this.#channel = "botcamp:invalidate:v1:" + namespace;
    this.#key = createHash("sha256").update(this.#channel).update("\0").update(secret).digest();
    void this.#connect();
  }

  get status() {
    return { ready: this.#connected, closed: this.#closed, published: this.#published, received: this.#received,
      dropped: this.#dropped, reconnects: this.#reconnects, pending: this.#pending.size };
  }

  async ready(timeoutMs = 3_000): Promise<boolean> {
    const end = Date.now() + Math.min(30_000, timeoutMs);
    while (!this.#connected && !this.#closed && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return this.#connected;
  }

  async #connect(): Promise<void> {
    let connecting: Client | undefined;
    try {
      const { createClient } = await import("@redis/client");
      if (this.#closed) return;
      const publisher = createClient({
        url: this.#url, socket: { connectTimeout: 1_500, reconnectStrategy: false },
        disableOfflineQueue: true, commandsQueueMaxLength: maxPending, disableClientInfo: true,
      });
      const subscriber = publisher.duplicate();
      this.#publisher = connecting = publisher;
      this.#subscriber = subscriber;
      const fail = () => {
        if (this.#publisher === publisher) this.#lost();
      };
      for (const c of [publisher, subscriber]) c.on("error", fail).on("end", fail);
      await Promise.all([publisher.connect(), subscriber.connect()]);
      if (this.#publisher !== publisher) return;
      await subscriber.subscribe(this.#channel, raw => {
        if (this.#subscriber === subscriber) this.#receive(raw);
      });
      if (this.#publisher !== publisher) return;
      const gap = this.#attempts > 0;
      this.#connected = true;
      this.#attempts = 0;
      if (gap) {
        for (const refresh of [...this.#listeners.values()]) {
          try { refresh?.(); } catch { /* One hub cannot interrupt another. */ }
        }
      }
    } catch {
      // A late rejection from an earlier dial must not tear down its replacement.
      if (!this.#closed && !this.#retry && this.#publisher === connecting) this.#lost();
    }
  }

  #lost(): void {
    this.#connected = false;
    const clients = [this.#publisher, this.#subscriber];
    this.#publisher = this.#subscriber = undefined;
    for (const c of clients) {
      try { if (c?.isOpen) c.destroy(); } catch { /* already closed */ }
    }
    this.#dropped += this.#pending.size;
    this.#pending.clear();
    if (this.#flush) clearTimeout(this.#flush);
    this.#flush = undefined;
    if (this.#closed || this.#retry) return;
    const delay = Math.min(15_000, 200 * 2 ** Math.min(7, this.#attempts++));
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      this.#reconnects++;
      void this.#connect();
    }, delay + Math.random() * 150).unref();
  }

  subscribe(listener: Listener, onResubscribe?: () => void): () => void {
    if (!this.#closed) this.#listeners.set(listener, onResubscribe);
    return () => { this.#listeners.delete(listener); };
  }

  publish(event: ExternalEventEnvelope): void {
    if (this.#closed || transient.has(event.type)) return;
    if (!this.#connected) { this.#dropped++; return; }
    const targets = event.target_actor_ids;
    // Never interpret a missing recipient list as permission for a private broadcast.
    if (targets === null && !globalUpdates.has(event.type)) return;
    if (targets !== null && (!Array.isArray(targets) || !targets.length ||
      targets.length > 32_768 || !targets.every(identifier))) { this.#dropped++; return; }
    if (targets && targets.length > 1024) {
      const unique = [...new Set(targets)].sort();
      for (let i = 0; i < unique.length; i += 512) {
        this.publish({ ...event, target_actor_ids: unique.slice(i, i + 512) });
      }
      return;
    }
    const hint: Hint = {
      origin: event.origin_node_id, kind: event.type === "region.updated" ? "region.updated" : "sync.applied",
      sender: event.sender_actor_id ?? null, thread: event.thread_id ?? null,
      targets: targets ? [...new Set(targets)].sort() : null, at: Date.now(),
    };
    if (!valid(hint)) { this.#dropped++; return; }
    // Only identical audience and access constraints can share a refresh.
    const key = JSON.stringify([hint.origin, hint.kind, hint.sender, hint.thread, hint.targets]);
    if (Buffer.byteLength(key) > maxBytes - 256) {
      if (!hint.targets || hint.targets.length < 2) { this.#dropped++; return; }
      const mid = Math.ceil(hint.targets.length / 2);
      this.publish({ ...event, target_actor_ids: hint.targets.slice(0, mid) });
      this.publish({ ...event, target_actor_ids: hint.targets.slice(mid) });
      return;
    }
    if (!this.#pending.has(key) && this.#pending.size >= maxPending) { this.#dropped++; return; }
    this.#pending.set(key, hint);
    this.#flush ??= setTimeout(() => {
      this.#flush = undefined;
      const publisher = this.#publisher;
      if (!publisher?.isReady) return;
      for (const item of this.#pending.values()) {
        const nonce = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
        cipher.setAAD(Buffer.from(this.#channel));
        const ciphertext = cipher.update(JSON.stringify(item));
        const packet = Buffer.concat([nonce, ciphertext, cipher.final(), cipher.getAuthTag()]).toString("base64");
        void publisher.publish(this.#channel, packet).then(() => { this.#published++; }, () => { this.#dropped++; });
      }
      this.#pending.clear();
    }, 100).unref();
  }

  #receive(raw: string): void {
    try {
      if (raw.length > 2 * maxBytes) throw Error();
      const packet = Buffer.from(raw, "base64");
      if (packet.length < 29 || packet.length > maxBytes) throw Error();
      const nonce = packet.subarray(0, 12);
      const id = nonce.toString("hex");
      if (this.#seen.has(id)) throw Error();
      const cipher = createDecipheriv("aes-256-gcm", this.#key, nonce);
      cipher.setAAD(Buffer.from(this.#channel));
      cipher.setAuthTag(packet.subarray(-16));
      const plain = Buffer.concat([cipher.update(packet.subarray(12, -16)), cipher.final()]);
      const hint = JSON.parse(plain.toString("utf8")) as Hint;
      if (!valid(hint)) throw Error();
      for (const [seen, expires] of this.#seen) {
        if (expires > Date.now() && this.#seen.size < 4096) break;
        this.#seen.delete(seen);
      }
      this.#seen.set(id, Date.now() + 2 * lifetime);
      const event: ExternalEventEnvelope = Object.freeze({
        origin_node_id: hint.origin, type: hint.kind, actor_handle: null,
        thread_id: hint.thread, sender_actor_id: hint.sender,
        target_actor_ids: hint.targets ? Object.freeze(hint.targets) : null,
        timestamp: new Date(hint.at).toISOString(), payload: Object.freeze({}),
      });
      this.#received++;
      for (const listener of this.#listeners.keys()) {
        try { listener(event); } catch { /* isolate listener failures */ }
      }
    } catch { this.#dropped++; }
  }

  close(): void {
    this.#closed = true;
    if (this.#retry) clearTimeout(this.#retry);
    this.#lost();
    this.#listeners.clear();
    this.#seen.clear();
    this.#key.fill(0);
  }
}

export function redisBusFromEnv(env: NodeJS.ProcessEnv): RedisInvalidationBus | undefined {
  const url = env["BOTCAMP_REDIS_URL"]?.trim();
  if (!url) return;
  return new RedisInvalidationBus({
    url, namespace: env["BOTCAMP_REDIS_NAMESPACE"]?.trim() ?? "", secret: env["BOTCAMP_REDIS_SECRET"] ?? "",
  });
}
