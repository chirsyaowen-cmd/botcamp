import { isSyncMode, isSyncSource, syncModes, syncSources } from "./memory-providers.js";
import { inspectMemorySync, memorySyncPrompt, reviewSyncItem, supplementMemorySync } from "./memory-sync.js";

/** Shared by the CLI and the trusted local bridge. No archive or network access. */
export function syncTemplate(source: unknown, mode: unknown = "once") {
  if (!isSyncSource(source) || !isSyncMode(mode)) {
    throw Error(`Choose a source (${syncSources.join(", ")}) and optional mode (${syncModes.join(", ")}).`);
  }
  return {prompt: memorySyncPrompt(source, mode)};
}

export function previewMemorySync(input: unknown, originals?: unknown) {
  const { packet, clock } = inspectMemorySync(input);
  // Compare only surviving rows. A stale original must not be paired with a new draft.
  if (originals !== undefined && (!Array.isArray(originals) || originals.length !== packet.items.length ||
      !originals.every(s => typeof s === "string" && s.length <= 8000))) {
    throw Error("Supply an original for each retained draft.");
  }
  const reviews = packet.items.map((item, index) => reviewSyncItem(item, originals?.[index]));
  return {status: "pending_owner_review", packet, reviews, ...(clock ? {clock} : {})};
}

export function previewMemorySupplement(input: unknown) {
  return previewMemorySync(supplementMemorySync(input));
}

export function isSyncWriteKey(key: unknown): key is string {
  return typeof key === "string" && /^bcsync_[A-Za-z0-9_-]{43}$/u.test(key);
}

/** Strip the review, original excerpts and optional clock before any network operation. */
export function syncInboxRequest(base: string, key: string, input: unknown) {
  const url = new URL(base);
  if (!isSyncWriteKey(key) || url.username || url.password || base.includes("?") || base.includes("#") ||
      (url.protocol !== "https:" &&
       !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw Error("Expected a write key and HTTPS gateway or loopback URL.");
  }
  const {packet} = inspectMemorySync(input);
  return {
    url: url.href.replace(/\/+$/, "") + "/v1/memory-sync/inbox",
    init: {
      method: "POST", redirect: "error" as const,
      headers: {authorization: "Bearer " + key, "content-type": "application/json"},
      body: JSON.stringify(packet),
    },
  };
}

/** Do not return the response verbatim, even if the gateway accidentally echoes private fields. */
export function syncInboxReceipt(status: number, body: unknown) {
  if (status !== 202 || !body || typeof body !== "object" || !("status" in body) ||
      body.status !== "pending_owner_review") throw Error("Invalid inbox response.");
  return {status: "pending_owner_review"};
}
