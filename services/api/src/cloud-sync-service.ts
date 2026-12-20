import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type CircleMemberRole,
  type CircleMineralTone,
  type CircleSummaryView,
  type ConfigureSyncUpstreamRequest,
  type SyncBookmarkedPostItem,
  type SyncBookmarkItem,
  type SyncBotMemoryRuleItem,
  type SyncBotMemoryRuleKind,
  type SyncBotSlashCommandItem,
  type SyncCircleItem,
  type SyncCircleMemberRole,
  type SyncCollabExecutionMode,
  type SyncCustomBotItem,
  type SyncDeletedBotMemoryRuleItem,
  type SyncDeltaBundle,
  type SyncDeploymentMode,
  type SyncEntityCounts,
  type SyncPreferencesItem,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type SyncReadCursorItem,
  type SyncReplicateResult,
  type SyncSavedNoteItem,
  type SyncStatusView,
  type SyncTaskArtifactItem,
  type SyncTaskItem,
  type SyncTaskRevisionSnapshot,
  type SyncTaskVariantCandidateItem,
  type SyncUploadItem,
  type SyncUpstreamState,
  type SyncWorkspaceTaskStatus,
} from "@botcamp/contracts";
import {
  cleanBlacklistKeywords,
  extractBlacklistFromRules,
  mergeBlacklistKeywords,
  resolveCircleCustomBlacklist,
} from "./distribution-service.js";

const VALID_MINERAL_TONES = new Set<CircleMineralTone>([
  "celadon",
  "terracotta",
  "slate",
  "ochre",
  "plum",
  "moss",
]);

const VALID_MEMORY_RULE_KINDS = new Set<SyncBotMemoryRuleKind>([
  "must_ask",
  "pitfall_avoid",
  "faq_answer",
  "praise_pattern",
]);

const VALID_COLLAB_EXECUTION_MODES = new Set<SyncCollabExecutionMode>([
  "single",
  "compare_two",
  "split_roles",
]);

const VALID_TASK_STATUSES = new Set<SyncWorkspaceTaskStatus>([
  "queued",
  "running",
  "waiting_approval",
  "stop_requested",
  "delivered",
  "accepted",
  "failed",
  "stopped",
  "verification_required",
]);

const TASK_STATUS_LABELS: Readonly<Record<SyncWorkspaceTaskStatus, string>> =
  Object.freeze({
    queued: "排队中",
    running: "执行中",
    waiting_approval: "待审批 Diff",
    stop_requested: "已请求停止（待确认）",
    delivered: "已交付",
    accepted: "已验收",
    failed: "执行失败",
    stopped: "已停止",
    verification_required: "待核对",
  });

const SAVED_THREAD_CURSOR_ALIAS = "saved_messages";
const DEFAULT_AUTO_SYNC_INTERVAL_MS = 60_000;
const SYNC_HTTP_TIMEOUT_MS = 15_000;
const MAX_PULL_PAGES = 200;
const MAX_PUSH_ARRAY_ITEMS = 500;
const OUTBOUND_PUSH_CHUNK_SIZE = 200;
const MAX_SYNC_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_OUTBOUND_CHUNK_UTF8_BYTES = 3_200_000;
const MAX_UPSTREAM_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_UPLOAD_TEXT_EXCERPT_BYTES = 4_000;
const MAX_FUTURE_CLOCK_SKEW_MS = 10 * 60_000;
const SELF_LOOP_ERROR_MESSAGE = "不能将当前服务器自身绑定为上游云端服务器";
const REMOTE_AUTH_EXPIRED_ERROR_MESSAGE =
  "远端凭证已失效（可能远端节点已重置），请重新登录绑定";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
export const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

const ISO_8601_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface CloudSyncServiceHost {
  readonly deploymentMode: SyncDeploymentMode;
  readonly resolveActiveDealRoomsCap?: (actorId: string) => number | null;
  readonly ensureSavedMessagesThreadId: (actorId: string) => string;
  readonly createSyncedBot: (params: {
    readonly ownerActorId: string;
    readonly item: SyncCustomBotItem;
  }) => string;
  readonly createSyncedCircle: (params: {
    readonly creatorActorId: string;
    readonly item: SyncCircleItem;
    readonly memberActorId?: string;
    readonly memberRole?: CircleMemberRole;
    readonly memberJoinedAt?: string;
    readonly useStewardAsCreator?: boolean;
  }) => CircleSummaryView;
  readonly joinExistingCircle: (params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
    readonly role?: CircleMemberRole;
    readonly joinedAt?: string;
    readonly preserveCircleUpdatedAt?: boolean;
  }) => { readonly joined: boolean };
  readonly syncStewardBotPromptForCircle: (params: {
    readonly botActorId: string;
    readonly circleTitle: string;
    readonly manifesto: string;
    readonly stewardRulesZh: string;
  }) => void;
}

export interface CloudSyncAppliedSummary {
  readonly pulled: number;
  readonly pushed: number;
}

export interface CloudSyncServiceOptions {
  readonly db: DatabaseSync;
  readonly dbPath?: string;
  readonly runInTransaction: <T>(fn: () => T) => T;
  readonly host: CloudSyncServiceHost;
  readonly fetchImpl?: typeof fetch;
  readonly allowLoopbackSync?: boolean;
  readonly allowPrivateNetSync?: boolean;
  readonly autoSyncIntervalMs?: number;
  readonly onSyncApplied?: (
    actorId: string,
    summary: CloudSyncAppliedSummary,
  ) => void;
}

interface SyncUpstreamRow {
  readonly actor_id: string;
  readonly upstream_url: string;
  readonly remote_handle: string;
  readonly remote_token: string;
  readonly remote_server_instance_id: string | null;
  readonly auto_sync: number;
  readonly last_pulled_seq: number;
  readonly last_pushed_seq: number;
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
  readonly partial_sync_has_more?: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SyncIdempotencyRow {
  readonly actor_id: string;
  readonly idempotency_key: string;
  readonly client_device_id: string;
  readonly bundle_hash: string;
  readonly applied_count: number;
  readonly latest_seq: number;
  readonly created_at: string;
}

interface SyncEntitySeqRow {
  readonly actor_id: string;
  readonly entity_kind: string;
  readonly entity_key: string;
  readonly content_hash: string;
  readonly sync_seq: number;
  readonly updated_at: string;
}

interface SyncTombstoneRow {
  readonly actor_id: string;
  readonly entity_kind: string;
  readonly entity_key: string;
  readonly deleted_at: string;
  readonly sync_seq: number;
  readonly payload_json: string;
}

interface BookmarkSyncRow {
  readonly post_id: string;
  readonly created_at: string;
  readonly author_handle?: string | null;
}

interface DeferredBookmarkSyncRow {
  readonly actor_id: string;
  readonly post_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly post_snapshot_json?: string | null;
  readonly expected_author_handle?: string | null;
}

interface ActorSyncRow {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: "human" | "bot";
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly bio: string;
  readonly role_title: string;
  readonly owner_actor_id: string | null;
  readonly system_prompt: string;
  readonly slash_commands_json: string;
  readonly bot_template_id: string | null;
  readonly bot_ask_questions: string;
  readonly bot_reject_rules: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SavedMessageSyncRow {
  readonly message_id: string;
  readonly thread_id: string;
  readonly seq: number;
  readonly sender_actor_id: string;
  readonly message_kind: string;
  readonly body: string;
  readonly client_message_id: string | null;
  readonly retracted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BotMemorySyncRow {
  readonly memory_id: string;
  readonly bot_actor_id: string;
  readonly rule_kind: string;
  readonly rule_text: string;
  readonly created_at: string;
}

interface RuleTombstoneSyncRow {
  readonly owner_actor_id: string;
  readonly bot_handle: string;
  readonly rule_key: string;
  readonly rule_kind: string;
  readonly rule_text: string;
  readonly deleted_at: string;
}

interface TaskSyncRow {
  readonly task_id: string;
  readonly title: string;
  readonly goal: string;
  readonly requested_by_actor_id: string;
  readonly assigned_bot_actor_id: string;
  readonly status: string;
  readonly revision: number;
  readonly summary: string;
  readonly last_annotations_json?: string;
  readonly deliverable_meta_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TaskArtifactSyncRow {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly summary: string;
  readonly revision: number;
  readonly created_at?: string;
}

interface UploadSyncRow {
  readonly upload_id: string;
  readonly uploader_actor_id: string;
  readonly thread_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly is_image: number;
  readonly text_excerpt: string | null;
  readonly data_base64: string;
  readonly storage_mode: string;
  readonly blob_relpath: string | null;
  readonly created_at: string;
}

interface BookmarkedPostSyncRow {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly circle_id: string | null;
  readonly title: string;
  readonly body: string;
  readonly tags_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CircleSyncRow {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly mineral_tone: string;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly domain_tags_json: string;
  readonly creator_actor_id: string;
  readonly steward_bot_actor_id: string | null;
  readonly steward_rules_zh: string;
  readonly steward_blacklist_json?: string;
  readonly steward_custom_blacklist_json?: string | null;
  readonly synced_founder_handle?: string | null;
  readonly updated_at: string;
  readonly joined_at?: string;
  readonly member_role?: string;
  readonly founder_handle?: string | null;
}

interface ReadCursorSyncRow {
  readonly thread_id: string;
  readonly is_saved_messages: number;
  readonly last_read_seq: number;
  readonly updated_at: string;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const SYNC_HANDLE_REGEX = /^[a-z0-9_]{2,32}$/;
const RESERVED_SYNC_HANDLES: ReadonlySet<string> = new Set([
  "me",
  "admin",
  "system",
  "all",
]);

function normalizeSyncHandle(raw: string): string | null {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!SYNC_HANDLE_REGEX.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function parseIpv4Octets(
  hostname: string,
): readonly [number, number, number, number] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  const [a, b, c, d] = nums;
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    return null;
  }
  return [a, b, c, d];
}

function isAlwaysBlockedIpv4NonLoopback(
  octets: readonly [number, number, number, number],
): boolean {
  const [a, b, c, d] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud metadata
  if (a === 127) return true; // 127.0.0.0/8 (loopback checked explicitly before this)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (AWS/GCP/Azure metadata)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function isPrivateLanOrTailscaleIpv4(
  octets: readonly [number, number, number, number],
): boolean {
  const [a, b, c, d] = octets;
  if (a === 100 && b === 100 && c === 100 && d === 200) return false; // Always blocked as metadata
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (Tailscale / CGNAT)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  return false;
}

function isExplicitLoopbackHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function isAlwaysBlockedMetadataOrReservedHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (
    host.length === 0 ||
    host === "169.254.169.254" ||
    host === "100.100.100.200" ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "metadata" ||
    host === "instance-data" ||
    host.endsWith(".localhost")
  ) {
    return true;
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4 !== null) {
    return isAlwaysBlockedIpv4NonLoopback(ipv4);
  }

  if (host.includes(":")) {
    const cleanV6 = host.split("%")[0] ?? host;
    if (
      cleanV6 === "::" ||
      cleanV6 === "::1" ||
      cleanV6 === "0:0:0:0:0:0:0:0" ||
      cleanV6 === "0:0:0:0:0:0:0:1"
    ) {
      return true;
    }
    if (
      cleanV6.startsWith("::ffff:") ||
      cleanV6.startsWith("0:0:0:0:0:ffff:") ||
      cleanV6.startsWith("0000:0000:0000:0000:0000:ffff:")
    ) {
      return true;
    }
    const firstHextetStr = cleanV6.split(":")[0] ?? "";
    if (/^[0-9a-f]{1,4}$/.test(firstHextetStr)) {
      const firstHextet = Number.parseInt(firstHextetStr, 16);
      if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    }
  }

  return false;
}

function isPrivateLanOrTailscaleHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (host.endsWith(".internal") || host.endsWith(".local")) {
    return true;
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4 !== null) {
    return isPrivateLanOrTailscaleIpv4(ipv4);
  }

  if (host.includes(":")) {
    const cleanV6 = host.split("%")[0] ?? host;
    const firstHextetStr = cleanV6.split(":")[0] ?? "";
    if (/^[0-9a-f]{1,4}$/.test(firstHextetStr)) {
      const firstHextet = Number.parseInt(firstHextetStr, 16);
      if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA (e.g., Tailscale IPv6)
    }
  }

  return false;
}

export function parseSyncPullSinceParam(searchParams: URLSearchParams): number {
  const rawSince =
    searchParams.get("since_seq")?.trim() ||
    searchParams.get("since")?.trim() ||
    "";
  return /^\d+$/.test(rawSince) ? Number.parseInt(rawSince, 10) : 0;
}

function isLocalServerLoopbackDev(): boolean {
  if (process.env["NODE_ENV"] === "production") {
    return false;
  }
  const boundHost = (process.env["HOST"] ?? "127.0.0.1").trim().toLowerCase();
  return (
    boundHost === "" ||
    boundHost === "127.0.0.1" ||
    boundHost === "localhost" ||
    boundHost === "::1"
  );
}

/**
 * Strictly validates a remote BotCamp Cloud Sync upstream URL against SSRF:
 * - Always blocks cloud metadata IPs (169.254.169.254, 100.100.100.200), link-local,
 *   multicast/reserved ranges, IPv6 mapped/link-local addresses, and non-HTTP(S) schemes.
 * - Blocks RFC1918 private networks, Tailscale/CGNAT (`100.64.0.0/10`), and IPv6 ULA
 *   by default, UNLESS `BOTCAMP_SYNC_ALLOW_PRIVATE_NET === "true"` or `options.allowPrivateNet === true`
 *   (for self-hosters syncing over Tailscale/LAN).
 * - Requires `https://` for all public non-loopback hosts.
 * - Permits explicit loopback (`127.0.0.1`, `localhost`, `::1`) ONLY when
 *   `BOTCAMP_ALLOW_LOOPBACK_SYNC === "true"`, `options.allowLoopback === true`,
 *   or the server itself is running in local loopback dev mode.
 */
export function assertSafeSyncUpstreamUrl(
  rawUrl: string,
  options?: {
    readonly allowLoopback?: boolean;
    readonly allowPrivateNet?: boolean;
  },
): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "upstream_url must be a non-empty URL.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid upstream_url "${rawUrl}".`,
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Sync upstream_url protocol "${parsed.protocol}" is forbidden.`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      "Sync upstream_url must not contain embedded userinfo credentials.",
    );
  }

  const isLoopback = isExplicitLoopbackHost(parsed.hostname);
  const loopbackPermitted =
    options?.allowLoopback === true ||
    process.env["BOTCAMP_ALLOW_LOOPBACK_SYNC"] === "true" ||
    isLocalServerLoopbackDev();

  if (isLoopback) {
    if (!loopbackPermitted) {
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        400,
        `Loopback sync upstream "${parsed.hostname}" is blocked in production unless BOTCAMP_ALLOW_LOOPBACK_SYNC=true.`,
      );
    }
    return parsed.origin;
  }

  if (isAlwaysBlockedMetadataOrReservedHost(parsed.hostname)) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Sync upstream_url host "${parsed.hostname}" is blocked by SSRF policy.`,
    );
  }

  const isPrivateNet = isPrivateLanOrTailscaleHost(parsed.hostname);
  const privateNetPermitted =
    options?.allowPrivateNet === true ||
    process.env["BOTCAMP_SYNC_ALLOW_PRIVATE_NET"] === "true";

  if (isPrivateNet) {
    if (!privateNetPermitted) {
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        400,
        `Sync upstream_url host "${parsed.hostname}" is blocked by SSRF policy.`,
      );
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  }

  if (parsed.protocol !== "https:") {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Sync upstream_url must use https:// for non-loopback host "${parsed.hostname}".`,
    );
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function scrubSyncError(raw: string, secretToken?: string | null): string {
  let cleaned = raw;
  if (secretToken && secretToken.trim().length > 0) {
    cleaned = cleaned.split(secretToken.trim()).join("[REDACTED_TOKEN]");
  }
  cleaned = cleaned.replace(/\bbcs_[A-Za-z0-9._-]{6,}/gi, "[REDACTED_TOKEN]");
  return cleaned.slice(0, 320);
}

function isValidIsoTimestamp(raw: string): boolean {
  const match = ISO_8601_TIMESTAMP_RE.exec(raw);
  if (!match) {
    return false;
  }
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  const hour = Number.parseInt(match[4] ?? "", 10);
  const minute = Number.parseInt(match[5] ?? "", 10);
  const second = Number.parseInt(match[6] ?? "", 10);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false;
  }
  const checkUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    checkUtc.getUTCFullYear() !== year ||
    checkUtc.getUTCMonth() !== month - 1 ||
    checkUtc.getUTCDate() !== day
  ) {
    return false;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms);
}

function validateOptionalIsoTimestamp(
  raw: unknown,
  fieldPath: string,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ISO-8601 timestamp at "${fieldPath}": expected string.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !isValidIsoTimestamp(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ISO-8601 timestamp at "${fieldPath}": "${raw.slice(0, 64)}".`,
    );
  }
  const parsedMs = Date.parse(trimmed);
  if (parsedMs > Date.now() + MAX_FUTURE_CLOCK_SKEW_MS) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Future timestamp at "${fieldPath}" exceeds maximum allowed clock skew (10 minutes): "${trimmed}".`,
    );
  }
  return trimmed;
}

function validateNullableIsoTimestamp(
  raw: unknown,
  fieldPath: string,
): string | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  return validateOptionalIsoTimestamp(raw, fieldPath);
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return Number.NEGATIVE_INFINITY;
  }
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function compareTimestamps(
  a: string | null | undefined,
  b: string | null | undefined,
  tieBreakerA?: string,
  tieBreakerB?: string,
): number {
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (aMs !== bMs) {
    return aMs > bMs ? 1 : -1;
  }
  if (
    tieBreakerA !== undefined &&
    tieBreakerB !== undefined &&
    tieBreakerA !== tieBreakerB
  ) {
    return tieBreakerA > tieBreakerB ? 1 : -1;
  }
  return 0;
}

function toCanonicalIso(raw: string): string {
  const ms = parseTimestampMs(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : raw;
}

function assertArrayWithinLimit(
  raw: unknown,
  fieldPath: string,
  maxItems = MAX_PUSH_ARRAY_ITEMS,
): readonly unknown[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Sync bundle "${fieldPath}" must be an array.`,
    );
  }
  if (raw.length > maxItems) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Sync bundle "${fieldPath}" exceeds maximum of ${String(maxItems)} items (got ${String(raw.length)}).`,
    );
  }
  return raw;
}

export interface SyncCommercialRuleItem {
  readonly rule_id: string;
  readonly category:
    | "payment_schedule"
    | "delivery_duration"
    | "revision_cap"
    | "warranty_sla"
    | "tax_invoice"
    | "scope_exclusion"
    | "handover_condition";
  readonly title: string;
  readonly clause_text: string;
  readonly enabled: boolean;
  readonly effect?: Readonly<Record<string, unknown>>;
  readonly updated_at: string;
}

export interface SyncClientAcceptanceSnapshotItem {
  readonly event_id: string;
  readonly task_id: string;
  readonly kind: "accepted" | "revision_requested";
  readonly revision: number;
  readonly content_sha256: string;
  readonly signer_name: string;
  readonly signer_org: string;
  readonly signer_contact_masked: string;
  readonly receipt_code: string | null;
  readonly locked_total_minor: number | null;
  readonly currency: string | null;
  readonly created_at: string;
}

export type ExtendedSyncDeltaBundle = SyncDeltaBundle & {
  readonly commercial_rules?: readonly SyncCommercialRuleItem[];
  readonly client_acceptance_snapshots?: readonly SyncClientAcceptanceSnapshotItem[];
};

const VALID_SYNC_COMMERCIAL_RULE_CATEGORIES = new Set<
  SyncCommercialRuleItem["category"]
>([
  "payment_schedule",
  "delivery_duration",
  "revision_cap",
  "warranty_sla",
  "tax_invoice",
  "scope_exclusion",
  "handover_condition",
]);

function maskSyncedSignerContact(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  const atIdx = trimmed.indexOf("@");
  if (atIdx > 0 && atIdx < trimmed.length - 1) {
    const local = trimmed.slice(0, atIdx);
    const domain = trimmed.slice(atIdx);
    return `${local.slice(0, local.length >= 3 ? 2 : 1)}***${domain}`;
  }
  const cp = Array.from(trimmed);
  if (cp.length <= 2) return `${cp[0] ?? "*"}***`;
  if (cp.length <= 5) return `${cp[0]}***${cp[cp.length - 1]}`;
  return `${cp.slice(0, 3).join("")}***${cp.slice(-2).join("")}`;
}

function emptyBundle(): SyncDeltaBundle {
  return Object.freeze({
    preferences: null,
    saved_notes: Object.freeze([]),
    bookmarks: Object.freeze([]),
    custom_bots: Object.freeze([]),
    tasks: Object.freeze([]),
    circles: Object.freeze([]),
    read_cursors: Object.freeze([]),
    uploads: Object.freeze([]),
    bookmarked_posts: Object.freeze([]),
  });
}

function countBundleItems(bundle: ExtendedSyncDeltaBundle): number {
  return (
    (bundle.preferences ? 1 : 0) +
    bundle.saved_notes.length +
    (bundle.bookmarks?.length ?? 0) +
    bundle.custom_bots.length +
    bundle.tasks.length +
    bundle.circles.length +
    bundle.read_cursors.length +
    (bundle.uploads?.length ?? 0) +
    (bundle.bookmarked_posts?.length ?? 0) +
    (bundle.commercial_rules?.length ?? 0) +
    (bundle.client_acceptance_snapshots?.length ?? 0)
  );
}

export function isSensitiveUploadFilename(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  if (lower.length === 0) {
    return true;
  }
  if (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower.endsWith(".env") ||
    lower === "id_rsa" ||
    lower === "id_dsa" ||
    lower === "id_ed25519" ||
    lower === "id_ecdsa" ||
    lower === ".npmrc" ||
    lower === ".netrc" ||
    lower === ".pypirc" ||
    lower === "credentials.json" ||
    lower === "secrets.json" ||
    lower === "service-account.json" ||
    lower === ".htpasswd"
  ) {
    return true;
  }
  if (
    /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i.test(lower) ||
    /^id_(?:rsa|ed25519|ecdsa|dsa)\./i.test(lower)
  ) {
    return true;
  }
  return false;
}

export function sanitizeUploadFilename(rawFilename: string): string {
  const trimmed = rawFilename.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 160 ||
    trimmed.includes("\0") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed === "."
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid upload filename "${rawFilename}": must be a clean basename without path separators or traversal.`,
    );
  }
  if (isSensitiveUploadFilename(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Uploading sensitive secret or private-key file "${trimmed}" is blocked by security policy.`,
    );
  }
  return trimmed;
}

export function decodeStrictBase64Payload(
  rawBase64: string,
  maxBytes: number,
  fieldLabel: string,
): Buffer {
  const stripped = rawBase64.trim().replace(/\s+/g, "");
  if (stripped.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `${fieldLabel} must be a non-empty valid Base64 payload.`,
    );
  }
  const maxBase64Len = Math.ceil((maxBytes * 4) / 3) + 4;
  if (stripped.length > maxBase64Len) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `${fieldLabel} exceeds maximum ${String(maxBytes)} bytes size limit.`,
    );
  }
  const hasPadding = stripped.includes("=");
  let canonicalPadded: string;
  if (hasPadding) {
    if (
      stripped.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(
        stripped,
      )
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `${fieldLabel} has malformed Base64 padding or length.`,
      );
    }
    canonicalPadded = stripped;
  } else {
    const rem = stripped.length % 4;
    if (rem === 1 || !/^[A-Za-z0-9+/]+$/.test(stripped)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `${fieldLabel} must be a valid Base64 payload.`,
      );
    }
    canonicalPadded =
      rem === 0 ? stripped : `${stripped}${"=".repeat(4 - rem)}`;
  }
  const decoded = Buffer.from(canonicalPadded, "base64");
  if (decoded.byteLength === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `${fieldLabel} cannot be empty (0 bytes).`,
    );
  }
  if (decoded.toString("base64") !== canonicalPadded) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `${fieldLabel} failed canonical Base64 round-trip verification.`,
    );
  }
  return decoded;
}

function normalizeSyncCircleMemberRole(
  raw: unknown,
): SyncCircleMemberRole | undefined {
  if (raw === "founder" || raw === "steward" || raw === "member") {
    return raw;
  }
  if (raw === "moderator") {
    return "steward";
  }
  return undefined;
}

function sanitizeUploadFilenameForSync(raw: string): string {
  const cleaned = raw.trim().replace(/[\r\n\t]+/g, " ");
  return sanitizeUploadFilename(cleaned);
}

function isLikelyBinaryBufferForSync(buf: Buffer): boolean {
  const checkLen = Math.min(buf.byteLength, 4096);
  for (let i = 0; i < checkLen; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

function isTaskTombstoneItem(item: {
  readonly deleted?: boolean;
  readonly deleted_at?: string | null;
}): boolean {
  return (
    item.deleted === true ||
    (typeof item.deleted_at === "string" && item.deleted_at.trim().length > 0)
  );
}

function normalizeTaskArtifactsForSync(
  rawArtifacts: readonly SyncTaskArtifactItem[],
  defaultRevision: number,
  maxRevision?: number,
): readonly SyncTaskArtifactItem[] {
  const byRevAndFile = new Map<string, SyncTaskArtifactItem>();
  for (const art of rawArtifacts) {
    const filename = art.filename.trim().slice(0, 200);
    if (filename.length === 0) continue;
    const rawRev = art.revision;
    const rev =
      typeof rawRev === "number" &&
      Number.isInteger(rawRev) &&
      rawRev >= 1 &&
      (maxRevision === undefined || rawRev <= maxRevision)
        ? rawRev
        : defaultRevision;
    const key = `${String(rev)}::${filename}`;
    byRevAndFile.set(
      key,
      Object.freeze({
        filename,
        language: art.language.trim().slice(0, 40) || "text",
        content: art.content,
        unified_diff: art.unified_diff ?? null,
        summary: art.summary.slice(0, 1000),
        revision: rev,
      }),
    );
  }
  return Object.freeze(Array.from(byRevAndFile.values()));
}

function normalizeArtifactsForCanonicalHash(
  artifacts: readonly SyncTaskArtifactItem[],
  defaultRevision: number,
): readonly SyncTaskArtifactItem[] {
  return normalizeTaskArtifactsForSync(artifacts, defaultRevision)
    .slice()
    .sort((a, b) => {
      const revA = a.revision ?? defaultRevision;
      const revB = b.revision ?? defaultRevision;
      if (revA !== revB) return revA - revB;
      return a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0;
    });
}

function normalizeVariantCandidatesForSync(
  raw: readonly SyncTaskVariantCandidateItem[] | undefined,
): readonly SyncTaskVariantCandidateItem[] {
  if (!raw || raw.length === 0) {
    return Object.freeze([]);
  }
  const out: SyncTaskVariantCandidateItem[] = [];
  for (const v of raw) {
    if (!v || typeof v.variant_id !== "string" || typeof v.label !== "string") {
      continue;
    }
    const variantId = v.variant_id.trim().slice(0, 80);
    const label = v.label.trim().slice(0, 120);
    if (variantId.length === 0 || label.length === 0) continue;
    out.push(
      Object.freeze({
        variant_id: variantId,
        label,
        author_bot_handle:
          typeof v.author_bot_handle === "string"
            ? v.author_bot_handle.trim().slice(0, 64)
            : "assistant",
        author_display_name:
          typeof v.author_display_name === "string"
            ? v.author_display_name.trim().slice(0, 64)
            : "AI 助理",
        summary: typeof v.summary === "string" ? v.summary.slice(0, 500) : "",
        filename:
          typeof v.filename === "string"
            ? v.filename.trim().slice(0, 200)
            : "deliverable.md",
        language:
          typeof v.language === "string"
            ? v.language.trim().slice(0, 40)
            : "markdown",
        content: typeof v.content === "string" ? v.content : "",
      }),
    );
  }
  return Object.freeze(out);
}

function normalizeDeletedMemoryRulesForSync(
  raw: readonly SyncDeletedBotMemoryRuleItem[] | undefined,
): readonly SyncDeletedBotMemoryRuleItem[] {
  if (!raw || raw.length === 0) {
    return Object.freeze([]);
  }
  const byKey = new Map<string, SyncDeletedBotMemoryRuleItem>();
  for (const entry of raw) {
    if (
      !entry ||
      !VALID_MEMORY_RULE_KINDS.has(entry.rule_kind) ||
      typeof entry.rule_text !== "string"
    ) {
      continue;
    }
    const text = entry.rule_text.trim().slice(0, 280);
    if (text.length === 0) continue;
    const key = `${entry.rule_kind}::${text}`;
    const prev = byKey.get(key);
    if (!prev || compareTimestamps(entry.deleted_at, prev.deleted_at) > 0) {
      byKey.set(
        key,
        Object.freeze({
          rule_kind: entry.rule_kind,
          rule_text: text,
          deleted_at: entry.deleted_at,
        }),
      );
    }
  }
  return Object.freeze(
    Array.from(byKey.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, val]) => val),
  );
}

/**
 * Computes a stable, immutable client_sync_id for a Saved Note row in SQLite.
 * NEVER hashes mutable `body` so editing a note via PATCH /im/messages/:id
 * updates the same `client_sync_id` in place without creating duplicates.
 */
function computeNativeSavedNoteSyncId(
  clientMessageId: string | null,
  messageId: string,
): string {
  const trimmed = clientMessageId?.trim();
  if (trimmed && trimmed.length > 0) {
    return trimmed;
  }
  return `sync_note_${messageId}`;
}

/**
 * Fallback deterministic ID ONLY for incoming push items whose caller omitted
 * `client_sync_id` completely.
 */
function computeFallbackIncomingSavedNoteSyncId(
  body: string,
  createdAt: string,
): string {
  return `sync_note_${sha256Hex(`${body.trim()}\n${createdAt}`).slice(0, 24)}`;
}

function computeSavedNoteContentHash(body: string): string {
  return sha256Hex(body.trim());
}

function computePreferencesHash(pref: {
  readonly display_name: string;
  readonly bio: string;
  readonly role_title: string;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
}): string {
  return sha256Hex(
    canonicalJson({
      display_name: pref.display_name,
      bio: pref.bio,
      role_title: pref.role_title,
      avatar_emoji: pref.avatar_emoji,
      avatar_hue: pref.avatar_hue,
    }),
  );
}

function computeSavedNoteEntityHash(item: SyncSavedNoteItem): string {
  if (item.deleted === true) {
    return sha256Hex(
      canonicalJson({
        client_sync_id: item.client_sync_id,
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  return sha256Hex(
    canonicalJson({
      client_sync_id: item.client_sync_id,
      content_hash: item.content_hash,
      body: item.body,
      message_kind: item.message_kind ?? "text",
      created_at: item.created_at,
      deleted: false,
    }),
  );
}

function computeBookmarkEntityHash(item: SyncBookmarkItem): string {
  if (item.deleted === true) {
    return sha256Hex(
      canonicalJson({
        post_id: item.post_id,
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  return sha256Hex(
    canonicalJson({
      post_id: item.post_id,
      deleted: false,
    }),
  );
}

function normalizeDomainTags(
  tags: readonly string[] | undefined,
): readonly string[] {
  if (!tags || tags.length === 0) {
    return Object.freeze([]);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") {
      continue;
    }
    const trimmed = raw.trim().slice(0, 32);
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 10) {
      break;
    }
  }
  return Object.freeze(out);
}

const SYNC_SLASH_COMMAND_NAME_REGEX = /^[a-z0-9_\u4e00-\u9fff-]{1,32}$/i;

function sliceStringByCodePoints(str: string, maxCodePoints: number): string {
  const cps = Array.from(str);
  if (cps.length <= maxCodePoints) {
    return str;
  }
  return cps.slice(0, maxCodePoints).join("");
}

function normalizeSyncRuleTextForDedup(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeSlashCommands(
  raw: readonly SyncBotSlashCommandItem[] | undefined,
): readonly SyncBotSlashCommandItem[] {
  if (!raw || raw.length === 0) {
    return Object.freeze([]);
  }
  const seen = new Set<string>();
  const out: SyncBotSlashCommandItem[] = [];
  for (const entry of raw) {
    const rawCmd = typeof entry.cmd === "string" ? entry.cmd.trim() : "";
    if (rawCmd.length === 0) {
      continue;
    }
    const stripped = rawCmd.startsWith("/") ? rawCmd.slice(1) : rawCmd;
    if (!SYNC_SLASH_COMMAND_NAME_REGEX.test(stripped)) {
      continue;
    }
    const cmd = `/${stripped.toLowerCase()}`;
    if (seen.has(cmd)) {
      continue;
    }
    seen.add(cmd);
    const desc =
      typeof entry.desc === "string"
        ? sliceStringByCodePoints(entry.desc.trim(), 200)
        : "";
    out.push(Object.freeze({ cmd, desc }));
    if (out.length >= 24) {
      break;
    }
  }
  return Object.freeze(out);
}

function parseSlashCommandsJson(
  raw: string | null | undefined,
): readonly SyncBotSlashCommandItem[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) {
    return Object.freeze([]);
  }
  const candidates: SyncBotSlashCommandItem[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj["cmd"] !== "string") {
      continue;
    }
    candidates.push({
      cmd: obj["cmd"],
      desc: typeof obj["desc"] === "string" ? obj["desc"] : "",
    });
  }
  return normalizeSlashCommands(candidates);
}

function parseCollabExecutionModeFromMeta(
  raw: unknown,
): SyncCollabExecutionMode {
  if (raw === "compare_two" || raw === "split_roles") {
    return raw;
  }
  if (raw === "lead_reviewer") {
    return "split_roles";
  }
  return "single";
}

function computeCustomBotEntityHash(item: SyncCustomBotItem): string {
  if (item.deleted === true) {
    return sha256Hex(
      canonicalJson({
        handle: item.handle.toLowerCase(),
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  const normalizedMemoryKeys = item.memory_rules
    .map((m) => `${m.rule_kind}::${m.rule_text.trim()}::${m.created_at}`)
    .sort();
  const normalizedDeletedRuleKeys = normalizeDeletedMemoryRulesForSync(
    item.deleted_memory_rules,
  ).map((d) => `${d.rule_kind}::${d.rule_text.trim()}::${d.deleted_at}`);
  return sha256Hex(
    canonicalJson({
      handle: item.handle.toLowerCase(),
      display_name: item.display_name,
      bio: item.bio,
      role_title: item.role_title,
      avatar_emoji: item.avatar_emoji,
      avatar_hue: item.avatar_hue,
      system_prompt: item.system_prompt,
      ask_questions: item.ask_questions,
      reject_rules: item.reject_rules,
      slash_commands: normalizeSlashCommands(item.slash_commands),
      template_id: item.template_id ?? null,
      memory_rules: normalizedMemoryKeys,
      deleted_memory_rules: normalizedDeletedRuleKeys,
      deleted: false,
    }),
  );
}

function computeTaskTieBreakerHash(proj: {
  readonly title: string;
  readonly goal: string;
  readonly status: SyncWorkspaceTaskStatus;
  readonly revision: number;
  readonly summary: string;
  readonly assigned_bot_handle: string | null;
  readonly collab_execution_mode: SyncCollabExecutionMode;
  readonly selected_variant_id: string | null;
  readonly artifacts: readonly SyncTaskArtifactItem[];
  readonly variant_candidates: readonly SyncTaskVariantCandidateItem[];
}): string {
  return sha256Hex(
    canonicalJson({
      title: proj.title,
      goal: proj.goal,
      status: proj.status,
      revision: proj.revision,
      summary: proj.summary,
      assigned_bot_handle: proj.assigned_bot_handle?.toLowerCase() ?? null,
      collab_execution_mode: proj.collab_execution_mode,
      selected_variant_id: proj.selected_variant_id,
      artifacts: normalizeArtifactsForCanonicalHash(
        proj.artifacts,
        proj.revision,
      ),
      variant_candidates: normalizeVariantCandidatesForSync(
        proj.variant_candidates,
      ),
    }),
  );
}

function computeTaskEntityHash(item: SyncTaskItem): string {
  if (isTaskTombstoneItem(item)) {
    return sha256Hex(
      canonicalJson({
        task_id: item.task_id,
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  const normalizedHistory = (item.revision_history ?? [])
    .slice()
    .sort((a, b) => a.revision - b.revision)
    .map((snap) => ({
      revision: snap.revision,
      ...(snap.source_revision ? { source_revision: snap.source_revision } : {}),
      ...(snap.byline ? { byline: snap.byline } : {}),
      summary: snap.summary,
      artifacts: normalizeArtifactsForCanonicalHash(
        snap.artifacts,
        snap.revision,
      ),
      has_variant_candidates:
        Object.prototype.hasOwnProperty.call(snap, "variant_candidates") &&
        snap.variant_candidates !== undefined,
      variant_candidates: normalizeVariantCandidatesForSync(
        snap.variant_candidates,
      ),
      has_selected_variant_id:
        Object.prototype.hasOwnProperty.call(snap, "selected_variant_id") &&
        snap.selected_variant_id !== undefined,
      selected_variant_id:
        typeof snap.selected_variant_id === "string" &&
        snap.selected_variant_id.trim().length > 0
          ? snap.selected_variant_id.trim()
          : null,
      updated_at: snap.updated_at,
    }));
  return sha256Hex(
    canonicalJson({
      task_id: item.task_id,
      title: item.title,
      goal: item.goal,
      status: item.status,
      revision: item.revision,
      summary: item.summary,
      assigned_bot_handle: item.assigned_bot_handle?.toLowerCase() ?? null,
      collab_execution_mode: item.collab_execution_mode ?? "single",
      artifacts: normalizeArtifactsForCanonicalHash(
        item.artifacts,
        item.revision,
      ),
      variant_candidates: normalizeVariantCandidatesForSync(
        item.variant_candidates,
      ),
      selected_variant_id: item.selected_variant_id ?? null,
      revision_history: normalizedHistory,
      last_annotations: item.last_annotations ?? [],
      deleted: false,
    }),
  );
}

function computeUploadEntityHash(item: {
  readonly upload_id: string;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly created_at: string;
}): string {
  return sha256Hex(
    canonicalJson({
      upload_id: item.upload_id,
      filename: item.filename,
      mime_type: item.mime_type,
      byte_size: item.byte_size,
      sha256: item.sha256.toLowerCase(),
      created_at: item.created_at,
    }),
  );
}

function computeBookmarkedPostEntityHash(item: SyncBookmarkedPostItem): string {
  return sha256Hex(
    canonicalJson({
      post_id: item.post_id,
      author_handle: item.author_handle.toLowerCase(),
      author_display_name: item.author_display_name,
      circle_id: item.circle_id ?? null,
      title: item.title,
      body: item.body,
      tags: normalizeDomainTags(item.tags),
      created_at: item.created_at,
      updated_at: item.updated_at,
    }),
  );
}

function computeCircleEntityHash(item: SyncCircleItem): string {
  if (item.deleted === true || item.joined === false) {
    return sha256Hex(
      canonicalJson({
        slug: item.slug.toLowerCase(),
        joined: false,
        deleted: true,
        deleted_at: item.deleted_at ?? item.member_changed_at ?? item.updated_at,
      }),
    );
  }
  return sha256Hex(
    canonicalJson({
      slug: item.slug.toLowerCase(),
      title: item.title,
      manifesto: item.manifesto,
      steward_rules_zh: item.steward_rules_zh,
      steward_custom_blacklist: cleanBlacklistKeywords(
        item.steward_custom_blacklist ?? [],
      ),
      mineral_tone: item.mineral_tone,
      geo_city: item.geo_city,
      domain_tags: normalizeDomainTags(item.domain_tags),
      joined: true,
      member_changed_at: item.member_changed_at ?? null,
      member_role: item.member_role ?? null,
      founder_handle: item.founder_handle?.toLowerCase() ?? null,
    }),
  );
}

function computeReadCursorEntityHash(
  threadId: string,
  lastReadSeq: number,
): string {
  return sha256Hex(
    canonicalJson({
      thread_id: threadId,
      last_read_seq: lastReadSeq,
    }),
  );
}

function sanitizeIncomingBundleWithDigest(raw: unknown): {
  readonly bundle: ExtendedSyncDeltaBundle;
  readonly requestDigest: string;
} {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Sync push request requires a valid bundle object.",
    );
  }
  const obj = raw as Record<string, unknown>;

  // Stage 1: Validate structure, limits (<= 500), timestamps, and numeric fields
  // WITHOUT injecting `new Date().toISOString()` so `requestDigest` is 100%
  // deterministic across idempotent retries that omit timestamps.

  interface NormalizedPreferencesRaw {
    readonly display_name: string;
    readonly bio: string;
    readonly role_title: string;
    readonly avatar_hue?: number;
    readonly avatar_emoji?: string;
    readonly updated_at?: string;
  }

  let normalizedPref: NormalizedPreferencesRaw | null = null;
  if (
    obj["preferences"] !== null &&
    obj["preferences"] !== undefined &&
    typeof obj["preferences"] === "object" &&
    !Array.isArray(obj["preferences"])
  ) {
    const p = obj["preferences"] as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      p["updated_at"],
      "bundle.preferences.updated_at",
    );
    const rawDisplayName =
      typeof p["display_name"] === "string" ? p["display_name"].trim() : "";
    if (rawDisplayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "bundle.preferences.display_name must be between 1 and 64 characters.",
      );
    }
    const displayName = rawDisplayName;
    if (displayName.length > 0) {
      normalizedPref = Object.freeze({
        display_name: displayName,
        bio:
          typeof p["bio"] === "string" ? p["bio"].trim().slice(0, 280) : "",
        role_title:
          typeof p["role_title"] === "string"
            ? p["role_title"].trim().slice(0, 80)
            : "",
        ...(typeof p["avatar_hue"] === "number" &&
        Number.isFinite(p["avatar_hue"])
          ? { avatar_hue: Math.abs(Math.round(p["avatar_hue"])) % 360 }
          : {}),
        ...(typeof p["avatar_emoji"] === "string" &&
        p["avatar_emoji"].trim().length > 0
          ? { avatar_emoji: p["avatar_emoji"].trim().slice(0, 8) }
          : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      });
    }
  } else if (
    obj["preferences"] !== null &&
    obj["preferences"] !== undefined
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Sync bundle "preferences" must be an object or null.',
    );
  }

  interface NormalizedSavedNoteRaw {
    readonly client_sync_id?: string;
    readonly content_hash?: string;
    readonly body: string;
    readonly message_kind: "text" | "forward";
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
  }

  const rawSavedNotes = assertArrayWithinLimit(
    obj["saved_notes"],
    "saved_notes",
  );
  const normalizedSavedNotes: NormalizedSavedNoteRaw[] = [];
  for (let i = 0; i < rawSavedNotes.length; i += 1) {
    const rawNote = rawSavedNotes[i];
    if (!rawNote || typeof rawNote !== "object" || Array.isArray(rawNote)) {
      continue;
    }
    const n = rawNote as Record<string, unknown>;
    const createdAt = validateOptionalIsoTimestamp(
      n["created_at"],
      `bundle.saved_notes[${String(i)}].created_at`,
    );
    const updatedAt = validateOptionalIsoTimestamp(
      n["updated_at"],
      `bundle.saved_notes[${String(i)}].updated_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      n["deleted_at"],
      `bundle.saved_notes[${String(i)}].deleted_at`,
    );
    const deleted = n["deleted"] === true;
    const body = typeof n["body"] === "string" ? n["body"].trim() : "";
    const explicitSyncId =
      typeof n["client_sync_id"] === "string" &&
      n["client_sync_id"].trim().length > 0
        ? n["client_sync_id"].trim().slice(0, 128)
        : undefined;

    if (deleted) {
      if (!explicitSyncId) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `bundle.saved_notes[${String(i)}] with deleted=true requires client_sync_id.`,
        );
      }
    } else if (body.length === 0) {
      continue;
    }

    const explicitContentHash =
      typeof n["content_hash"] === "string" &&
      n["content_hash"].trim().length > 0
        ? n["content_hash"].trim().slice(0, 128)
        : undefined;
    const messageKind: "text" | "forward" =
      n["message_kind"] === "forward" ? "forward" : "text";

    normalizedSavedNotes.push(
      Object.freeze({
        ...(explicitSyncId !== undefined
          ? { client_sync_id: explicitSyncId }
          : {}),
        ...(explicitContentHash !== undefined
          ? { content_hash: explicitContentHash }
          : {}),
        body: body.slice(0, 16_000),
        message_kind: messageKind,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
        ...(deleted ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
      }),
    );
  }

  interface NormalizedBookmarkRaw {
    readonly post_id: string;
    readonly author_handle?: string;
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
  }

  const rawBookmarks = assertArrayWithinLimit(obj["bookmarks"], "bookmarks");
  const normalizedBookmarks: NormalizedBookmarkRaw[] = [];
  for (let i = 0; i < rawBookmarks.length; i += 1) {
    const rawBm = rawBookmarks[i];
    if (!rawBm || typeof rawBm !== "object" || Array.isArray(rawBm)) {
      continue;
    }
    const bm = rawBm as Record<string, unknown>;
    const createdAt = validateOptionalIsoTimestamp(
      bm["created_at"],
      `bundle.bookmarks[${String(i)}].created_at`,
    );
    const updatedAt = validateOptionalIsoTimestamp(
      bm["updated_at"],
      `bundle.bookmarks[${String(i)}].updated_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      bm["deleted_at"],
      `bundle.bookmarks[${String(i)}].deleted_at`,
    );
    const postId =
      typeof bm["post_id"] === "string"
        ? bm["post_id"].trim().slice(0, 128)
        : "";
    if (postId.length === 0) {
      continue;
    }
    const authorHandle =
      typeof bm["author_handle"] === "string"
        ? (normalizeSyncHandle(bm["author_handle"]) ?? undefined)
        : undefined;
    const deleted = bm["deleted"] === true;
    normalizedBookmarks.push(
      Object.freeze({
        post_id: postId,
        ...(authorHandle !== undefined ? { author_handle: authorHandle } : {}),
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
        ...(deleted ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
      }),
    );
  }

  interface NormalizedMemoryRuleRaw {
    readonly rule_kind: SyncBotMemoryRuleKind;
    readonly rule_text: string;
    readonly created_at?: string;
  }

  interface NormalizedDeletedMemoryRuleRaw {
    readonly rule_kind: SyncBotMemoryRuleKind;
    readonly rule_text: string;
    readonly deleted_at?: string;
  }

  interface NormalizedCustomBotRaw {
    readonly handle: string;
    readonly display_name: string;
    readonly bio: string;
    readonly role_title: string;
    readonly avatar_emoji: string;
    readonly avatar_hue: number;
    readonly system_prompt: string;
    readonly ask_questions: string;
    readonly reject_rules: string;
    readonly slash_commands?: readonly SyncBotSlashCommandItem[];
    readonly template_id?: string | null;
    readonly memory_rules: readonly NormalizedMemoryRuleRaw[];
    readonly deleted_memory_rules?: readonly NormalizedDeletedMemoryRuleRaw[];
    readonly updated_at?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
  }

  const rawCustomBots = assertArrayWithinLimit(
    obj["custom_bots"],
    "custom_bots",
  );
  const normalizedCustomBots: NormalizedCustomBotRaw[] = [];
  for (let i = 0; i < rawCustomBots.length; i += 1) {
    const rawBot = rawCustomBots[i];
    if (!rawBot || typeof rawBot !== "object" || Array.isArray(rawBot)) {
      continue;
    }
    const b = rawBot as Record<string, unknown>;
    const botUpdatedAt = validateOptionalIsoTimestamp(
      b["updated_at"],
      `bundle.custom_bots[${String(i)}].updated_at`,
    );
    const botDeletedAt = validateNullableIsoTimestamp(
      b["deleted_at"],
      `bundle.custom_bots[${String(i)}].deleted_at`,
    );
    const deleted = b["deleted"] === true;
    const rawBotHandle = typeof b["handle"] === "string" ? b["handle"] : "";
    const handle = normalizeSyncHandle(rawBotHandle);
    if (rawBotHandle.trim().length > 0 && (!handle || RESERVED_SYNC_HANDLES.has(handle))) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid or reserved custom_bots[${String(i)}].handle "${rawBotHandle}": must be 2-32 lowercase letters, digits, or underscores and not reserved.`,
      );
    }
    const rawDisplayName =
      typeof b["display_name"] === "string" ? b["display_name"].trim() : "";
    if (!deleted && rawDisplayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `bundle.custom_bots[${String(i)}].display_name must be between 1 and 64 characters.`,
      );
    }
    const rawRules = assertArrayWithinLimit(
      b["memory_rules"],
      `custom_bots[${String(i)}].memory_rules`,
    );
    const memoryRules: NormalizedMemoryRuleRaw[] = [];
    for (let j = 0; j < rawRules.length; j += 1) {
      const rawRule = rawRules[j];
      if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) {
        continue;
      }
      const r = rawRule as Record<string, unknown>;
      const ruleCreatedAt = validateOptionalIsoTimestamp(
        r["created_at"],
        `bundle.custom_bots[${String(i)}].memory_rules[${String(j)}].created_at`,
      );
      const kind = r["rule_kind"];
      const text =
        typeof r["rule_text"] === "string"
          ? r["rule_text"].trim().slice(0, 280)
          : "";
      if (
        typeof kind !== "string" ||
        !VALID_MEMORY_RULE_KINDS.has(kind as SyncBotMemoryRuleKind) ||
        text.length === 0
      ) {
        continue;
      }
      memoryRules.push(
        Object.freeze({
          rule_kind: kind as SyncBotMemoryRuleKind,
          rule_text: text,
          ...(ruleCreatedAt !== undefined
            ? { created_at: ruleCreatedAt }
            : {}),
        }),
      );
    }
    const hasDeletedMemoryRules =
      Object.prototype.hasOwnProperty.call(b, "deleted_memory_rules") &&
      b["deleted_memory_rules"] !== undefined;
    let deletedMemoryRules:
      | readonly NormalizedDeletedMemoryRuleRaw[]
      | undefined;
    if (hasDeletedMemoryRules) {
      const rawDelRules = assertArrayWithinLimit(
        b["deleted_memory_rules"],
        `custom_bots[${String(i)}].deleted_memory_rules`,
      );
      const parsedDelRules: NormalizedDeletedMemoryRuleRaw[] = [];
      for (let j = 0; j < rawDelRules.length; j += 1) {
        const rawRule = rawDelRules[j];
        if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) {
          continue;
        }
        const r = rawRule as Record<string, unknown>;
        const ruleDeletedAt = validateOptionalIsoTimestamp(
          r["deleted_at"],
          `bundle.custom_bots[${String(i)}].deleted_memory_rules[${String(j)}].deleted_at`,
        );
        const kind = r["rule_kind"];
        const text =
          typeof r["rule_text"] === "string"
            ? r["rule_text"].trim().slice(0, 280)
            : "";
        if (
          typeof kind !== "string" ||
          !VALID_MEMORY_RULE_KINDS.has(kind as SyncBotMemoryRuleKind) ||
          text.length === 0
        ) {
          continue;
        }
        parsedDelRules.push(
          Object.freeze({
            rule_kind: kind as SyncBotMemoryRuleKind,
            rule_text: text,
            ...(ruleDeletedAt !== undefined
              ? { deleted_at: ruleDeletedAt }
              : {}),
          }),
        );
      }
      deletedMemoryRules = Object.freeze(parsedDelRules);
    }
    const hasSlashCommands =
      Object.prototype.hasOwnProperty.call(b, "slash_commands") &&
      b["slash_commands"] !== undefined;
    let slashCommands: readonly SyncBotSlashCommandItem[] | undefined;
    if (hasSlashCommands) {
      const rawSlash = assertArrayWithinLimit(
        b["slash_commands"],
        `custom_bots[${String(i)}].slash_commands`,
      );
      const parsedSlash: SyncBotSlashCommandItem[] = [];
      for (const entry of rawSlash) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          continue;
        }
        const s = entry as Record<string, unknown>;
        if (typeof s["cmd"] !== "string" || s["cmd"].trim().length === 0) {
          continue;
        }
        parsedSlash.push({
          cmd: s["cmd"],
          desc: typeof s["desc"] === "string" ? s["desc"] : "",
        });
      }
      slashCommands = normalizeSlashCommands(parsedSlash);
    }
    const hasTemplateId =
      Object.prototype.hasOwnProperty.call(b, "template_id") &&
      b["template_id"] !== undefined;
    const templateId: string | null | undefined = hasTemplateId
      ? typeof b["template_id"] === "string" &&
        b["template_id"].trim().length > 0
        ? b["template_id"].trim().slice(0, 64)
        : null
      : undefined;

    if (!handle) {
      continue;
    }
    if (!deleted && rawDisplayName.length === 0) {
      continue;
    }
    const displayName = rawDisplayName.length > 0 ? rawDisplayName : handle;
    normalizedCustomBots.push(
      Object.freeze({
        handle,
        display_name: displayName,
        bio:
          typeof b["bio"] === "string" ? b["bio"].trim().slice(0, 280) : "",
        role_title:
          typeof b["role_title"] === "string"
            ? b["role_title"].trim().slice(0, 80)
            : "",
        avatar_emoji:
          typeof b["avatar_emoji"] === "string" &&
          b["avatar_emoji"].trim().length > 0
            ? b["avatar_emoji"].trim().slice(0, 8)
            : "🤖",
        avatar_hue:
          typeof b["avatar_hue"] === "number" &&
          Number.isFinite(b["avatar_hue"])
            ? Math.abs(Math.round(b["avatar_hue"])) % 360
            : 210,
        system_prompt:
          typeof b["system_prompt"] === "string"
            ? b["system_prompt"].trim().slice(0, 8000)
            : "",
        ask_questions:
          typeof b["ask_questions"] === "string"
            ? b["ask_questions"].trim().slice(0, 1000)
            : "",
        reject_rules:
          typeof b["reject_rules"] === "string"
            ? b["reject_rules"].trim().slice(0, 1000)
            : "",
        ...(slashCommands !== undefined
          ? { slash_commands: slashCommands }
          : {}),
        ...(templateId !== undefined ? { template_id: templateId } : {}),
        memory_rules: Object.freeze(memoryRules),
        ...(deletedMemoryRules !== undefined
          ? { deleted_memory_rules: deletedMemoryRules }
          : {}),
        ...(deleted ? { deleted: true } : {}),
        ...(botDeletedAt !== undefined ? { deleted_at: botDeletedAt } : {}),
        ...(botUpdatedAt !== undefined ? { updated_at: botUpdatedAt } : {}),
      }),
    );
  }

  interface NormalizedTaskRevisionSnapshotRaw {
    readonly byline?: string;
    readonly source_revision?: number;
    readonly revision: number;
    readonly summary: string;
    readonly artifacts: readonly SyncTaskArtifactItem[];
    readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
    readonly selected_variant_id?: string | null;
    readonly updated_at?: string;
  }

  interface NormalizedTaskRaw {
    readonly task_id: string;
    readonly title: string;
    readonly goal: string;
    readonly status: SyncWorkspaceTaskStatus;
    readonly revision: number;
    readonly summary: string;
    readonly assigned_bot_handle?: string | null;
    readonly collab_execution_mode?: SyncCollabExecutionMode;
    readonly artifacts: readonly SyncTaskArtifactItem[];
    readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
    readonly selected_variant_id?: string | null;
    readonly revision_history?: readonly NormalizedTaskRevisionSnapshotRaw[];
    readonly last_annotations?: readonly unknown[];
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
  }

  const parseRawArtifactList = (
    rawList: readonly unknown[],
    defaultRevision: number,
    maxRevision?: number,
  ): readonly SyncTaskArtifactItem[] => {
    const parsed: SyncTaskArtifactItem[] = [];
    for (const rawArt of rawList) {
      if (!rawArt || typeof rawArt !== "object" || Array.isArray(rawArt)) {
        continue;
      }
      const a = rawArt as Record<string, unknown>;
      const filename =
        typeof a["filename"] === "string"
          ? a["filename"].trim().slice(0, 200)
          : "";
      if (filename.length === 0) continue;
      const artRev =
        typeof a["revision"] === "number" &&
        Number.isInteger(a["revision"]) &&
        a["revision"] >= 1 &&
        (maxRevision === undefined || a["revision"] <= maxRevision)
          ? a["revision"]
          : defaultRevision;
      parsed.push(
        Object.freeze({
          filename,
          language:
            typeof a["language"] === "string" &&
            a["language"].trim().length > 0
              ? a["language"].trim().slice(0, 40)
              : "text",
          content: typeof a["content"] === "string" ? a["content"] : "",
          unified_diff:
            typeof a["unified_diff"] === "string" ? a["unified_diff"] : null,
          summary:
            typeof a["summary"] === "string"
              ? a["summary"].slice(0, 1000)
              : "",
          revision: artRev,
        }),
      );
    }
    return normalizeTaskArtifactsForSync(parsed, defaultRevision, maxRevision);
  };

  const parseRawVariantList = (
    rawList: readonly unknown[],
  ): readonly SyncTaskVariantCandidateItem[] => {
    const variants: SyncTaskVariantCandidateItem[] = [];
    for (const rawVar of rawList) {
      if (!rawVar || typeof rawVar !== "object" || Array.isArray(rawVar)) {
        continue;
      }
      const v = rawVar as Record<string, unknown>;
      const variantId =
        typeof v["variant_id"] === "string"
          ? v["variant_id"].trim().slice(0, 80)
          : "";
      const label =
        typeof v["label"] === "string" ? v["label"].trim().slice(0, 120) : "";
      if (variantId.length === 0 || label.length === 0) continue;
      variants.push(
        Object.freeze({
          variant_id: variantId,
          label,
          author_bot_handle:
            typeof v["author_bot_handle"] === "string"
              ? v["author_bot_handle"].trim().slice(0, 64)
              : "assistant",
          author_display_name:
            typeof v["author_display_name"] === "string"
              ? v["author_display_name"].trim().slice(0, 64)
              : "AI 助理",
          summary:
            typeof v["summary"] === "string" ? v["summary"].slice(0, 500) : "",
          filename:
            typeof v["filename"] === "string"
              ? v["filename"].trim().slice(0, 200)
              : "deliverable.md",
          language:
            typeof v["language"] === "string"
              ? v["language"].trim().slice(0, 40)
              : "markdown",
          content: typeof v["content"] === "string" ? v["content"] : "",
        }),
      );
    }
    return Object.freeze(variants);
  };

  const rawTasks = assertArrayWithinLimit(obj["tasks"], "tasks");
  const normalizedTasks: NormalizedTaskRaw[] = [];
  for (let i = 0; i < rawTasks.length; i += 1) {
    const rawTask = rawTasks[i];
    if (!rawTask || typeof rawTask !== "object" || Array.isArray(rawTask)) {
      continue;
    }
    const t = rawTask as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      t["updated_at"],
      `bundle.tasks[${String(i)}].updated_at`,
    );
    const createdAt = validateOptionalIsoTimestamp(
      t["created_at"],
      `bundle.tasks[${String(i)}].created_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      t["deleted_at"],
      `bundle.tasks[${String(i)}].deleted_at`,
    );
    const deleted =
      t["deleted"] === true ||
      (typeof deletedAt === "string" && deletedAt.length > 0);
    const taskId =
      typeof t["task_id"] === "string"
        ? t["task_id"].trim().slice(0, 128)
        : "";
    const rawTitle =
      typeof t["title"] === "string" ? t["title"].trim().slice(0, 200) : "";
    const goal =
      typeof t["goal"] === "string" ? t["goal"].trim().slice(0, 4000) : "";
    if (taskId.length === 0) {
      continue;
    }
    if (!deleted && rawTitle.length === 0) {
      continue;
    }
    const title = rawTitle.length > 0 ? rawTitle : taskId;
    const rawStatus =
      typeof t["status"] === "string" ? t["status"] : "delivered";
    const status: SyncWorkspaceTaskStatus = VALID_TASK_STATUSES.has(
      rawStatus as SyncWorkspaceTaskStatus,
    )
      ? (rawStatus as SyncWorkspaceTaskStatus)
      : "delivered";
    const revision =
      typeof t["revision"] === "number" &&
      Number.isInteger(t["revision"]) &&
      t["revision"] >= 1
        ? t["revision"]
        : 1;
    let collabExecutionMode: SyncCollabExecutionMode | undefined;
    if (
      Object.prototype.hasOwnProperty.call(t, "collab_execution_mode") &&
      t["collab_execution_mode"] !== undefined &&
      t["collab_execution_mode"] !== null
    ) {
      if (typeof t["collab_execution_mode"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid bundle.tasks[${String(i)}].collab_execution_mode: expected string.`,
        );
      }
      const modeTrimmed = t["collab_execution_mode"].trim();
      if (modeTrimmed.length > 0) {
        if (modeTrimmed === "lead_reviewer") {
          collabExecutionMode = "split_roles";
        } else if (
          VALID_COLLAB_EXECUTION_MODES.has(
            modeTrimmed as SyncCollabExecutionMode,
          )
        ) {
          collabExecutionMode = modeTrimmed as SyncCollabExecutionMode;
        } else {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid bundle.tasks[${String(i)}].collab_execution_mode: "${modeTrimmed}".`,
          );
        }
      }
    }
    const hasAssignedBotHandle =
      Object.prototype.hasOwnProperty.call(t, "assigned_bot_handle") &&
      t["assigned_bot_handle"] !== undefined;
    const assignedBotHandle: string | null | undefined = hasAssignedBotHandle
      ? typeof t["assigned_bot_handle"] === "string" &&
        t["assigned_bot_handle"].trim().length > 0
        ? t["assigned_bot_handle"].trim().slice(0, 64)
        : null
      : undefined;
    const rawArtifacts = assertArrayWithinLimit(
      t["artifacts"],
      `tasks[${String(i)}].artifacts`,
    );
    const artifacts = parseRawArtifactList(rawArtifacts, revision, revision);
    const hasVariantCandidates =
      Object.prototype.hasOwnProperty.call(t, "variant_candidates") &&
      t["variant_candidates"] !== undefined;
    let variantCandidates: readonly SyncTaskVariantCandidateItem[] | undefined;
    if (hasVariantCandidates) {
      const rawVariants = assertArrayWithinLimit(
        t["variant_candidates"],
        `tasks[${String(i)}].variant_candidates`,
      );
      variantCandidates = parseRawVariantList(rawVariants);
    }
    const hasSelectedVariantId =
      Object.prototype.hasOwnProperty.call(t, "selected_variant_id") &&
      t["selected_variant_id"] !== undefined;
    const selectedVariantId: string | null | undefined = hasSelectedVariantId
      ? typeof t["selected_variant_id"] === "string" &&
        t["selected_variant_id"].trim().length > 0
        ? t["selected_variant_id"].trim().slice(0, 80)
        : null
      : undefined;
    const hasRevisionHistory =
      Object.prototype.hasOwnProperty.call(t, "revision_history") &&
      t["revision_history"] !== undefined;
    let revisionHistory:
      | readonly NormalizedTaskRevisionSnapshotRaw[]
      | undefined;
    if (hasRevisionHistory) {
      const rawHistory = assertArrayWithinLimit(
        t["revision_history"],
        `tasks[${String(i)}].revision_history`,
      );
      const byRev = new Map<number, NormalizedTaskRevisionSnapshotRaw>();
      for (let h = 0; h < rawHistory.length; h += 1) {
        const rawSnap = rawHistory[h];
        if (!rawSnap || typeof rawSnap !== "object" || Array.isArray(rawSnap)) {
          continue;
        }
        const s = rawSnap as Record<string, unknown>;
        const snapRev = s["revision"];
        if (
          typeof snapRev !== "number" ||
          !Number.isInteger(snapRev) ||
          snapRev < 1
        ) {
          continue;
        }
        const snapUpdatedAt = validateOptionalIsoTimestamp(
          s["updated_at"],
          `bundle.tasks[${String(i)}].revision_history[${String(h)}].updated_at`,
        );
        const snapRawArts = assertArrayWithinLimit(
          s["artifacts"],
          `tasks[${String(i)}].revision_history[${String(h)}].artifacts`,
        );
        // Normalize snapshot artifacts strictly to snapRev and deduplicate by filename
        const snapArtifacts = parseRawArtifactList(
          snapRawArts.map((a) =>
            a && typeof a === "object" && !Array.isArray(a)
              ? { ...(a as Record<string, unknown>), revision: snapRev }
              : a,
          ),
          snapRev,
          snapRev,
        );
        let snapVariants: readonly SyncTaskVariantCandidateItem[] | undefined;
        if (
          Object.prototype.hasOwnProperty.call(s, "variant_candidates") &&
          s["variant_candidates"] !== undefined
        ) {
          const rawSnapVars = assertArrayWithinLimit(
            s["variant_candidates"],
            `tasks[${String(i)}].revision_history[${String(h)}].variant_candidates`,
          );
          snapVariants = parseRawVariantList(rawSnapVars);
        }
        let snapSelectedVariantId: string | null | undefined;
        if (
          Object.prototype.hasOwnProperty.call(s, "selected_variant_id") &&
          s["selected_variant_id"] !== undefined
        ) {
          if (s["selected_variant_id"] === null) {
            snapSelectedVariantId = null;
          } else if (typeof s["selected_variant_id"] === "string") {
            const trimmedSel = s["selected_variant_id"].trim().slice(0, 64);
            snapSelectedVariantId = trimmedSel.length > 0 ? trimmedSel : null;
          }
        }
        byRev.set(
          snapRev,
          Object.freeze({
            revision: snapRev,
            ...(typeof s["source_revision"] === "number" && Number.isSafeInteger(s["source_revision"]) &&
              s["source_revision"] > 0 && s["source_revision"] < snapRev ? {source_revision: s["source_revision"]} : {}),
            ...(typeof s["byline"] === "string" ? { byline: s["byline"].slice(0, 1024) } : {}),
            summary:
              typeof s["summary"] === "string"
                ? s["summary"].slice(0, 4000)
                : "",
            artifacts: snapArtifacts,
            ...(snapVariants !== undefined
              ? { variant_candidates: snapVariants }
              : {}),
            ...(snapSelectedVariantId !== undefined
              ? { selected_variant_id: snapSelectedVariantId }
              : {}),
            ...(snapUpdatedAt !== undefined
              ? { updated_at: snapUpdatedAt }
              : {}),
          }),
        );
      }
      revisionHistory = Object.freeze(
        Array.from(byRev.values()).sort((a, b) => a.revision - b.revision),
      );
    }
    const hasLastAnnotations =
      Object.prototype.hasOwnProperty.call(t, "last_annotations") &&
      t["last_annotations"] !== undefined;
    let lastAnnotations: readonly unknown[] | undefined;
    if (hasLastAnnotations) {
      const rawAnns = assertArrayWithinLimit(
        t["last_annotations"],
        `tasks[${String(i)}].last_annotations`,
      );
      lastAnnotations = Object.freeze(
        rawAnns.filter((entry) => entry !== undefined),
      );
    }
    normalizedTasks.push(
      Object.freeze({
        task_id: taskId,
        title,
        goal: goal || title,
        status,
        revision,
        summary:
          typeof t["summary"] === "string" ? t["summary"].slice(0, 4000) : "",
        ...(assignedBotHandle !== undefined
          ? { assigned_bot_handle: assignedBotHandle }
          : {}),
        ...(collabExecutionMode !== undefined
          ? { collab_execution_mode: collabExecutionMode }
          : {}),
        artifacts,
        ...(variantCandidates !== undefined
          ? { variant_candidates: variantCandidates }
          : {}),
        ...(selectedVariantId !== undefined
          ? { selected_variant_id: selectedVariantId }
          : {}),
        ...(revisionHistory !== undefined
          ? { revision_history: revisionHistory }
          : {}),
        ...(lastAnnotations !== undefined
          ? { last_annotations: lastAnnotations }
          : {}),
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
        ...(deleted ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
      }),
    );
  }

  interface NormalizedCircleRaw {
    readonly slug: string;
    readonly title: string;
    readonly manifesto: string;
    readonly steward_rules_zh: string;
    readonly steward_custom_blacklist?: readonly string[];
    readonly mineral_tone: CircleMineralTone;
    readonly geo_city: string | null;
    readonly domain_tags?: readonly string[];
    readonly joined: boolean;
    readonly member_changed_at?: string;
    readonly member_role?: SyncCircleMemberRole;
    readonly founder_handle?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
    readonly updated_at?: string;
  }

  const rawCircles = assertArrayWithinLimit(obj["circles"], "circles");
  const normalizedCircles: NormalizedCircleRaw[] = [];
  for (let i = 0; i < rawCircles.length; i += 1) {
    const rawCircle = rawCircles[i];
    if (
      !rawCircle ||
      typeof rawCircle !== "object" ||
      Array.isArray(rawCircle)
    ) {
      continue;
    }
    const c = rawCircle as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      c["updated_at"],
      `bundle.circles[${String(i)}].updated_at`,
    );
    const memberChangedAt = validateOptionalIsoTimestamp(
      c["member_changed_at"],
      `bundle.circles[${String(i)}].member_changed_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      c["deleted_at"],
      `bundle.circles[${String(i)}].deleted_at`,
    );
    const slug =
      typeof c["slug"] === "string"
        ? c["slug"].trim().toLowerCase().slice(0, 64)
        : "";
    if (slug.length === 0) {
      continue;
    }
    const isLeaveOrDelete = c["joined"] === false || c["deleted"] === true;
    const rawTitle =
      typeof c["title"] === "string" ? c["title"].trim().slice(0, 48) : "";
    if (!isLeaveOrDelete && rawTitle.length < 2) {
      continue;
    }
    const title = rawTitle.length >= 2 ? rawTitle : slug;
    const manifesto =
      typeof c["manifesto"] === "string" && c["manifesto"].trim().length >= 2
        ? c["manifesto"].trim().slice(0, 300)
        : isLeaveOrDelete
          ? ""
          : `${title} 真实同好交流圈`;
    const stewardRules =
      typeof c["steward_rules_zh"] === "string" &&
      c["steward_rules_zh"].trim().length >= 2
        ? c["steward_rules_zh"].trim().slice(0, 600)
        : isLeaveOrDelete
          ? ""
          : "守住圈子真实交流氛围，静默过滤纯水帖与硬广。";
    const rawTone = c["mineral_tone"];
    const mineralTone: CircleMineralTone =
      typeof rawTone === "string" &&
      VALID_MINERAL_TONES.has(rawTone as CircleMineralTone)
        ? (rawTone as CircleMineralTone)
        : "slate";
    const rawTagField =
      c["domain_tags"] !== undefined ? c["domain_tags"] : c["tags"];
    const rawDomainTags =
      rawTagField !== undefined
        ? assertArrayWithinLimit(
            rawTagField,
            `circles[${String(i)}].domain_tags`,
          )
        : undefined;
    const domainTags =
      rawDomainTags !== undefined
        ? normalizeDomainTags(
            rawDomainTags.filter((x): x is string => typeof x === "string"),
          )
        : undefined;
    const rawCustomBlacklist =
      c["steward_custom_blacklist"] !== undefined
        ? assertArrayWithinLimit(
            c["steward_custom_blacklist"],
            `circles[${String(i)}].steward_custom_blacklist`,
            64,
          )
        : undefined;
    const stewardCustomBlacklist =
      rawCustomBlacklist !== undefined
        ? cleanBlacklistKeywords(
            rawCustomBlacklist.filter((x): x is string => typeof x === "string"),
          )
        : undefined;
    const memberRole = normalizeSyncCircleMemberRole(c["member_role"]);
    const founderHandle =
      typeof c["founder_handle"] === "string"
        ? (normalizeSyncHandle(c["founder_handle"]) ?? undefined)
        : undefined;

    normalizedCircles.push(
      Object.freeze({
        slug,
        title,
        manifesto,
        steward_rules_zh: stewardRules,
        ...(stewardCustomBlacklist !== undefined
          ? { steward_custom_blacklist: stewardCustomBlacklist }
          : {}),
        mineral_tone: mineralTone,
        geo_city:
          typeof c["geo_city"] === "string" && c["geo_city"].trim().length > 0
            ? c["geo_city"].trim().slice(0, 32)
            : null,
        ...(domainTags !== undefined ? { domain_tags: domainTags } : {}),
        joined: !isLeaveOrDelete,
        ...(memberChangedAt !== undefined
          ? { member_changed_at: memberChangedAt }
          : {}),
        ...(memberRole !== undefined ? { member_role: memberRole } : {}),
        ...(founderHandle !== undefined
          ? { founder_handle: founderHandle }
          : {}),
        ...(isLeaveOrDelete ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      }),
    );
  }

  const rawReadCursors = assertArrayWithinLimit(
    obj["read_cursors"],
    "read_cursors",
  );
  const readCursors: SyncReadCursorItem[] = [];
  for (let i = 0; i < rawReadCursors.length; i += 1) {
    const rawCur = rawReadCursors[i];
    if (!rawCur || typeof rawCur !== "object" || Array.isArray(rawCur)) {
      continue;
    }
    const rc = rawCur as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      rc["updated_at"],
      `bundle.read_cursors[${String(i)}].updated_at`,
    );
    const threadId =
      typeof rc["thread_id"] === "string"
        ? rc["thread_id"].trim().slice(0, 128)
        : "";
    const lastReadSeq = rc["last_read_seq"];
    if (
      typeof lastReadSeq !== "number" ||
      !Number.isFinite(lastReadSeq) ||
      !Number.isInteger(lastReadSeq) ||
      lastReadSeq < 0
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid read_cursors[${String(i)}].last_read_seq: must be a non-negative integer.`,
      );
    }
    if (threadId.length === 0) {
      continue;
    }
    readCursors.push(
      Object.freeze({
        thread_id: threadId,
        last_read_seq: lastReadSeq,
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      }),
    );
  }

  interface NormalizedUploadRaw {
    readonly upload_id: string;
    readonly filename: string;
    readonly mime_type: string;
    readonly byte_size: number;
    readonly sha256: string;
    readonly content_base64: string;
    readonly thread_id?: string | null;
    readonly created_at?: string;
  }

  const rawUploads = assertArrayWithinLimit(obj["uploads"], "uploads");
  const normalizedUploads: NormalizedUploadRaw[] = [];
  for (let i = 0; i < rawUploads.length; i += 1) {
    const rawUpload = rawUploads[i];
    if (!rawUpload || typeof rawUpload !== "object" || Array.isArray(rawUpload)) {
      continue;
    }
    const u = rawUpload as Record<string, unknown>;
    const createdAt = validateOptionalIsoTimestamp(
      u["created_at"],
      `bundle.uploads[${String(i)}].created_at`,
    );
    const uploadId =
      typeof u["upload_id"] === "string" ? u["upload_id"].trim() : "";
    if (!UPLOAD_ID_RE.test(uploadId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid bundle.uploads[${String(i)}].upload_id "${uploadId}": must match ^[a-zA-Z0-9_-]{3,80}$.`,
      );
    }
    const rawFilename = typeof u["filename"] === "string" ? u["filename"] : "";
    const filename = sanitizeUploadFilenameForSync(rawFilename);
    const rawMime =
      typeof u["mime_type"] === "string" && u["mime_type"].trim().length > 0
        ? u["mime_type"].trim().toLowerCase().slice(0, 128)
        : "application/octet-stream";
    const mimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(rawMime)
      ? rawMime
      : "application/octet-stream";
    const declaredSha =
      typeof u["sha256"] === "string" ? u["sha256"].trim().toLowerCase() : "";
    if (!SHA256_HEX_RE.test(declaredSha)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid bundle.uploads[${String(i)}].sha256: expected 64-char hex SHA-256.`,
      );
    }
    const rawByteSize = u["byte_size"];
    if (
      typeof rawByteSize !== "number" ||
      !Number.isInteger(rawByteSize) ||
      rawByteSize <= 0 ||
      rawByteSize > MAX_SYNC_UPLOAD_BYTES
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid bundle.uploads[${String(i)}].byte_size: must be between 1 and ${String(MAX_SYNC_UPLOAD_BYTES)} bytes.`,
      );
    }
    const rawBase64 =
      typeof u["content_base64"] === "string" ? u["content_base64"] : "";
    const decoded = decodeStrictBase64Payload(
      rawBase64,
      MAX_SYNC_UPLOAD_BYTES,
      `bundle.uploads[${String(i)}].content_base64`,
    );
    if (
      decoded.byteLength <= 0 ||
      decoded.byteLength > MAX_SYNC_UPLOAD_BYTES ||
      decoded.byteLength !== rawByteSize
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Sync upload "${uploadId}" decoded byte length (${String(decoded.byteLength)}) does not match byte_size (${String(rawByteSize)}) or exceeds 2 MiB.`,
      );
    }
    const computedSha = createHash("sha256").update(decoded).digest("hex");
    if (computedSha !== declaredSha) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Sync upload "${uploadId}" SHA-256 verification failed.`,
      );
    }
    const threadId =
      typeof u["thread_id"] === "string" && u["thread_id"].trim().length > 0
        ? u["thread_id"].trim().slice(0, 128)
        : null;
    normalizedUploads.push(
      Object.freeze({
        upload_id: uploadId,
        filename,
        mime_type: mimeType,
        byte_size: decoded.byteLength,
        sha256: declaredSha,
        content_base64: decoded.toString("base64"),
        thread_id: threadId,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
      }),
    );
  }

  interface NormalizedBookmarkedPostRaw {
    readonly post_id: string;
    readonly author_handle: string;
    readonly author_display_name: string;
    readonly circle_id?: string | null;
    readonly title: string;
    readonly body: string;
    readonly tags: readonly string[];
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly is_own_post?: boolean;
  }

  const rawBookmarkedPosts = assertArrayWithinLimit(
    obj["bookmarked_posts"],
    "bookmarked_posts",
  );
  const normalizedBookmarkedPosts: NormalizedBookmarkedPostRaw[] = [];
  for (let i = 0; i < rawBookmarkedPosts.length; i += 1) {
    const rawPost = rawBookmarkedPosts[i];
    if (!rawPost || typeof rawPost !== "object" || Array.isArray(rawPost)) {
      continue;
    }
    const p = rawPost as Record<string, unknown>;
    const createdAt = validateOptionalIsoTimestamp(
      p["created_at"],
      `bundle.bookmarked_posts[${String(i)}].created_at`,
    );
    const updatedAt = validateOptionalIsoTimestamp(
      p["updated_at"],
      `bundle.bookmarked_posts[${String(i)}].updated_at`,
    );
    const postId =
      typeof p["post_id"] === "string"
        ? p["post_id"].trim().slice(0, 128)
        : "";
    const authorHandle =
      typeof p["author_handle"] === "string"
        ? normalizeSyncHandle(p["author_handle"])
        : null;
    const body =
      typeof p["body"] === "string" ? p["body"].trim().slice(0, 16_000) : "";
    if (postId.length === 0 || !authorHandle || body.length === 0) {
      continue;
    }
    const rawTags = assertArrayWithinLimit(
      p["tags"],
      `bookmarked_posts[${String(i)}].tags`,
      32,
    );
    const tags = normalizeDomainTags(
      rawTags.filter((x): x is string => typeof x === "string"),
    );
    const circleId =
      typeof p["circle_id"] === "string" && p["circle_id"].trim().length > 0
        ? p["circle_id"].trim().slice(0, 128)
        : null;
    normalizedBookmarkedPosts.push(
      Object.freeze({
        post_id: postId,
        author_handle: authorHandle,
        author_display_name:
          typeof p["author_display_name"] === "string" &&
          p["author_display_name"].trim().length > 0
            ? p["author_display_name"].trim().slice(0, 64)
            : authorHandle,
        circle_id: circleId,
        title:
          typeof p["title"] === "string" ? p["title"].trim().slice(0, 200) : "",
        body,
        tags,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
        ...(p["is_own_post"] === true ? { is_own_post: true } : {}),
      }),
    );
  }

  interface NormalizedCommercialRuleRaw {
    readonly rule_id: string;
    readonly category: SyncCommercialRuleItem["category"];
    readonly title: string;
    readonly clause_text: string;
    readonly enabled: boolean;
    readonly effect?: Readonly<Record<string, unknown>>;
    readonly updated_at?: string;
  }
  const rawCommercialRules = assertArrayWithinLimit(
    obj["commercial_rules"],
    "commercial_rules",
  );
  const normalizedCommercialRules: NormalizedCommercialRuleRaw[] = [];
  for (let i = 0; i < rawCommercialRules.length; i += 1) {
    const rawRule = rawCommercialRules[i];
    if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) {
      continue;
    }
    const r = rawRule as Record<string, unknown>;
    const ruleId =
      typeof r["rule_id"] === "string" ? r["rule_id"].trim().slice(0, 96) : "";
    const rawCat =
      typeof r["category"] === "string" ? r["category"].trim() : "";
    // Strictly reject/skip internal min_price_floor rules in cross-node cloud sync bundles
    if (
      ruleId.length === 0 ||
      !VALID_SYNC_COMMERCIAL_RULE_CATEGORIES.has(
        rawCat as SyncCommercialRuleItem["category"],
      )
    ) {
      continue;
    }
    const title =
      typeof r["title"] === "string" ? r["title"].trim().slice(0, 120) : "";
    const clauseText =
      typeof r["clause_text"] === "string"
        ? r["clause_text"].trim().slice(0, 600)
        : "";
    if (title.length === 0 || clauseText.length === 0) {
      continue;
    }
    const updatedAt = validateOptionalIsoTimestamp(
      r["updated_at"],
      `bundle.commercial_rules[${String(i)}].updated_at`,
    );
    const effect =
      r["effect"] &&
      typeof r["effect"] === "object" &&
      !Array.isArray(r["effect"])
        ? Object.freeze({ ...(r["effect"] as Record<string, unknown>) })
        : undefined;
    normalizedCommercialRules.push(
      Object.freeze({
        rule_id: ruleId,
        category: rawCat as SyncCommercialRuleItem["category"],
        title,
        clause_text: clauseText,
        enabled: r["enabled"] !== false,
        ...(effect !== undefined ? { effect } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      }),
    );
  }

  interface NormalizedClientAcceptanceSnapshotRaw {
    readonly event_id: string;
    readonly task_id: string;
    readonly kind: "accepted" | "revision_requested";
    readonly revision: number;
    readonly content_sha256: string;
    readonly signer_name: string;
    readonly signer_org: string;
    readonly signer_contact_masked: string;
    readonly receipt_code: string | null;
    readonly locked_total_minor: number | null;
    readonly currency: string | null;
    readonly created_at?: string;
  }
  const rawAcceptanceSnapshots = assertArrayWithinLimit(
    obj["client_acceptance_snapshots"],
    "client_acceptance_snapshots",
  );
  const normalizedAcceptanceSnapshots: NormalizedClientAcceptanceSnapshotRaw[] =
    [];
  for (let i = 0; i < rawAcceptanceSnapshots.length; i += 1) {
    const rawSnap = rawAcceptanceSnapshots[i];
    if (!rawSnap || typeof rawSnap !== "object" || Array.isArray(rawSnap)) {
      continue;
    }
    const s = rawSnap as Record<string, unknown>;
    const eventId =
      typeof s["event_id"] === "string"
        ? s["event_id"].trim().slice(0, 96)
        : "";
    const taskId =
      typeof s["task_id"] === "string" ? s["task_id"].trim().slice(0, 96) : "";
    const kind =
      s["kind"] === "accepted" || s["kind"] === "revision_requested"
        ? s["kind"]
        : null;
    const rev =
      typeof s["revision"] === "number" &&
      Number.isSafeInteger(s["revision"]) &&
      s["revision"] >= 1
        ? s["revision"]
        : 0;
    const contentSha =
      typeof s["content_sha256"] === "string" &&
      SHA256_HEX_RE.test(s["content_sha256"].trim().toLowerCase())
        ? s["content_sha256"].trim().toLowerCase()
        : "";
    if (!eventId || !taskId || !kind || rev < 1 || !contentSha) {
      continue;
    }
    const createdAt = validateOptionalIsoTimestamp(
      s["created_at"],
      `bundle.client_acceptance_snapshots[${String(i)}].created_at`,
    );
    const rawContact =
      typeof s["signer_contact_masked"] === "string"
        ? s["signer_contact_masked"]
        : "";
    normalizedAcceptanceSnapshots.push(
      Object.freeze({
        event_id: eventId,
        task_id: taskId,
        kind,
        revision: rev,
        content_sha256: contentSha,
        signer_name:
          typeof s["signer_name"] === "string"
            ? s["signer_name"].trim().slice(0, 80)
            : "",
        signer_org:
          typeof s["signer_org"] === "string"
            ? s["signer_org"].trim().slice(0, 120)
            : "",
        signer_contact_masked: maskSyncedSignerContact(rawContact),
        receipt_code:
          typeof s["receipt_code"] === "string" &&
          s["receipt_code"].trim().length > 0
            ? s["receipt_code"].trim().slice(0, 64)
            : null,
        locked_total_minor:
          typeof s["locked_total_minor"] === "number" &&
          Number.isSafeInteger(s["locked_total_minor"]) &&
          s["locked_total_minor"] >= 0
            ? s["locked_total_minor"]
            : null,
        currency:
          typeof s["currency"] === "string" && s["currency"].trim().length > 0
            ? s["currency"].trim().toUpperCase().slice(0, 8)
            : null,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
      }),
    );
  }

  // Compute deterministic request digest BEFORE injecting `new Date().toISOString()` fallbacks
  const requestDigest = sha256Hex(
    canonicalJson({
      preferences: normalizedPref,
      saved_notes: normalizedSavedNotes,
      bookmarks: normalizedBookmarks,
      custom_bots: normalizedCustomBots,
      tasks: normalizedTasks,
      circles: normalizedCircles,
      read_cursors: readCursors,
      uploads: normalizedUploads.map((u) => ({
        upload_id: u.upload_id,
        filename: u.filename,
        mime_type: u.mime_type,
        byte_size: u.byte_size,
        sha256: u.sha256,
        thread_id: u.thread_id ?? null,
        created_at: u.created_at,
      })),
      bookmarked_posts: normalizedBookmarkedPosts,
      ...(normalizedCommercialRules.length > 0
        ? { commercial_rules: normalizedCommercialRules }
        : {}),
      ...(normalizedAcceptanceSnapshots.length > 0
        ? { client_acceptance_snapshots: normalizedAcceptanceSnapshots }
        : {}),
    }),
  );

  // Stage 2: Materialize fallback ISO timestamps for omitted timestamp fields
  const fallbackNowIso = new Date().toISOString();

  const preferences: SyncPreferencesItem | null = normalizedPref
    ? Object.freeze({
        display_name: normalizedPref.display_name,
        bio: normalizedPref.bio,
        role_title: normalizedPref.role_title,
        ...(normalizedPref.avatar_hue !== undefined
          ? { avatar_hue: normalizedPref.avatar_hue }
          : {}),
        ...(normalizedPref.avatar_emoji !== undefined
          ? { avatar_emoji: normalizedPref.avatar_emoji }
          : {}),
        updated_at: normalizedPref.updated_at ?? fallbackNowIso,
      })
    : null;

  const savedNotes: SyncSavedNoteItem[] = normalizedSavedNotes.map((n) => {
    const isDeleted = n.deleted === true;
    const effectiveDeletedAt = isDeleted
      ? (n.deleted_at ?? n.updated_at ?? fallbackNowIso)
      : n.deleted_at;
    const createdAt =
      n.created_at ??
      (isDeleted ? effectiveDeletedAt ?? fallbackNowIso : fallbackNowIso);
    const updatedAt =
      n.updated_at ??
      (isDeleted ? effectiveDeletedAt ?? createdAt : createdAt);
    const clientSyncId =
      n.client_sync_id ??
      computeFallbackIncomingSavedNoteSyncId(n.body, createdAt);
    const contentHash = n.content_hash ?? computeSavedNoteContentHash(n.body);
    return Object.freeze({
      client_sync_id: clientSyncId,
      content_hash: contentHash,
      body: n.body,
      message_kind: n.message_kind,
      created_at: createdAt,
      updated_at: updatedAt,
      ...(isDeleted ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt } : {}),
    });
  });

  const bookmarks: SyncBookmarkItem[] = normalizedBookmarks.map((bm) => {
    const isDeleted = bm.deleted === true;
    const effectiveDeletedAt = isDeleted
      ? (bm.deleted_at ?? bm.updated_at ?? fallbackNowIso)
      : bm.deleted_at;
    const updatedAt =
      bm.updated_at ??
      (isDeleted
        ? effectiveDeletedAt ?? fallbackNowIso
        : bm.created_at ?? fallbackNowIso);
    const createdAt = bm.created_at ?? updatedAt;
    return Object.freeze({
      post_id: bm.post_id,
      ...(bm.author_handle !== undefined
        ? { author_handle: bm.author_handle }
        : {}),
      created_at: createdAt,
      updated_at: updatedAt,
      ...(isDeleted
        ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt }
        : {}),
    });
  });

  const customBots: SyncCustomBotItem[] = normalizedCustomBots.map((b) => {
    const isDeleted = b.deleted === true;
    const effectiveDeletedAt = isDeleted
      ? (b.deleted_at ?? b.updated_at ?? fallbackNowIso)
      : b.deleted_at;
    const updatedAt =
      b.updated_at ??
      (isDeleted ? (effectiveDeletedAt ?? fallbackNowIso) : fallbackNowIso);
    const deletedMemoryRules =
      b.deleted_memory_rules !== undefined
        ? normalizeDeletedMemoryRulesForSync(
            b.deleted_memory_rules.map((r) =>
              Object.freeze({
                rule_kind: r.rule_kind,
                rule_text: r.rule_text,
                deleted_at: r.deleted_at ?? updatedAt,
              }),
            ),
          )
        : undefined;
    return Object.freeze({
      handle: b.handle,
      display_name: b.display_name,
      bio: b.bio,
      role_title: b.role_title,
      avatar_emoji: b.avatar_emoji,
      avatar_hue: b.avatar_hue,
      system_prompt: b.system_prompt,
      ask_questions: b.ask_questions,
      reject_rules: b.reject_rules,
      ...(b.slash_commands !== undefined
        ? { slash_commands: b.slash_commands }
        : {}),
      ...(b.template_id !== undefined ? { template_id: b.template_id } : {}),
      memory_rules: Object.freeze(
        b.memory_rules.map((r) =>
          Object.freeze({
            rule_kind: r.rule_kind,
            rule_text: r.rule_text,
            created_at: r.created_at ?? fallbackNowIso,
          }),
        ),
      ),
      ...(deletedMemoryRules !== undefined
        ? { deleted_memory_rules: deletedMemoryRules }
        : {}),
      updated_at: updatedAt,
      ...(isDeleted
        ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt }
        : {}),
    });
  });

  const tasks: SyncTaskItem[] = normalizedTasks.map((t) => {
    const isDeleted =
      t.deleted === true ||
      (typeof t.deleted_at === "string" && t.deleted_at.length > 0);
    const effectiveDeletedAt = isDeleted
      ? (t.deleted_at ?? t.updated_at ?? fallbackNowIso)
      : t.deleted_at;
    const updatedAt =
      t.updated_at ??
      (isDeleted ? (effectiveDeletedAt ?? fallbackNowIso) : fallbackNowIso);
    const createdAt = t.created_at ?? updatedAt;
    const materializedHistory: readonly SyncTaskRevisionSnapshot[] | undefined =
      t.revision_history !== undefined
        ? Object.freeze(
            t.revision_history.map((snap) =>
              Object.freeze({
                revision: snap.revision,
                ...(snap.source_revision ? { source_revision: snap.source_revision } : {}),
                ...(snap.byline ? { byline: snap.byline } : {}),
                summary: snap.summary,
                artifacts: snap.artifacts,
                ...(snap.variant_candidates !== undefined
                  ? { variant_candidates: snap.variant_candidates }
                  : {}),
                ...(snap.selected_variant_id !== undefined
                  ? { selected_variant_id: snap.selected_variant_id }
                  : {}),
                updated_at: snap.updated_at ?? updatedAt,
              }),
            ),
          )
        : undefined;
    return Object.freeze({
      task_id: t.task_id,
      title: t.title,
      goal: t.goal,
      status: t.status,
      revision: t.revision,
      summary: t.summary,
      ...(t.assigned_bot_handle !== undefined
        ? { assigned_bot_handle: t.assigned_bot_handle }
        : {}),
      ...(t.collab_execution_mode !== undefined
        ? { collab_execution_mode: t.collab_execution_mode }
        : {}),
      artifacts: t.artifacts,
      ...(t.variant_candidates !== undefined
        ? { variant_candidates: t.variant_candidates }
        : {}),
      ...(t.selected_variant_id !== undefined
        ? { selected_variant_id: t.selected_variant_id }
        : {}),
      ...(materializedHistory !== undefined
        ? { revision_history: materializedHistory }
        : {}),
      ...(t.last_annotations !== undefined
        ? { last_annotations: t.last_annotations }
        : {}),
      created_at: createdAt,
      updated_at: updatedAt,
      ...(isDeleted
        ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt }
        : {}),
    });
  });

  const circles: SyncCircleItem[] = normalizedCircles.map((c) => {
    const isDeleted = c.deleted === true || c.joined === false;
    const effectiveDeletedAt = isDeleted
      ? (c.deleted_at ?? c.member_changed_at ?? c.updated_at ?? fallbackNowIso)
      : c.deleted_at;
    const updatedAt =
      c.updated_at ?? (isDeleted ? effectiveDeletedAt ?? fallbackNowIso : fallbackNowIso);
    const memberChangedAt =
      c.member_changed_at ?? (isDeleted ? effectiveDeletedAt ?? updatedAt : undefined);
    return Object.freeze({
      slug: c.slug,
      title: c.title,
      manifesto: c.manifesto,
      steward_rules_zh: c.steward_rules_zh,
      ...(c.steward_custom_blacklist !== undefined
        ? { steward_custom_blacklist: c.steward_custom_blacklist }
        : {}),
      mineral_tone: c.mineral_tone,
      geo_city: c.geo_city,
      ...(c.domain_tags !== undefined ? { domain_tags: c.domain_tags } : {}),
      joined: !isDeleted,
      ...(memberChangedAt !== undefined
        ? { member_changed_at: memberChangedAt }
        : {}),
      ...(c.member_role !== undefined ? { member_role: c.member_role } : {}),
      ...(c.founder_handle !== undefined
        ? { founder_handle: c.founder_handle }
        : {}),
      updated_at: updatedAt,
      ...(isDeleted
        ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt }
        : {}),
    });
  });

  const uploads: SyncUploadItem[] = normalizedUploads.map((u) =>
    Object.freeze({
      upload_id: u.upload_id,
      filename: u.filename,
      mime_type: u.mime_type,
      byte_size: u.byte_size,
      sha256: u.sha256,
      content_base64: u.content_base64,
      thread_id: u.thread_id ?? null,
      created_at: u.created_at ?? fallbackNowIso,
    }),
  );

  const bookmarkedPosts: SyncBookmarkedPostItem[] =
    normalizedBookmarkedPosts.map((p) => {
      const createdAt = p.created_at ?? p.updated_at ?? fallbackNowIso;
      const updatedAt = p.updated_at ?? createdAt;
      return Object.freeze({
        post_id: p.post_id,
        author_handle: p.author_handle,
        author_display_name: p.author_display_name,
        circle_id: p.circle_id ?? null,
        title: p.title,
        body: p.body,
        tags: p.tags,
        created_at: createdAt,
        updated_at: updatedAt,
        ...(p.is_own_post === true ? { is_own_post: true } : {}),
      });
    });

  const commercialRules: SyncCommercialRuleItem[] =
    normalizedCommercialRules.map((r) =>
      Object.freeze({
        rule_id: r.rule_id,
        category: r.category,
        title: r.title,
        clause_text: r.clause_text,
        enabled: r.enabled,
        ...(r.effect !== undefined ? { effect: r.effect } : {}),
        updated_at: r.updated_at ?? fallbackNowIso,
      }),
    );

  const clientAcceptanceSnapshots: SyncClientAcceptanceSnapshotItem[] =
    normalizedAcceptanceSnapshots.map((s) =>
      Object.freeze({
        event_id: s.event_id,
        task_id: s.task_id,
        kind: s.kind,
        revision: s.revision,
        content_sha256: s.content_sha256,
        signer_name: s.signer_name,
        signer_org: s.signer_org,
        signer_contact_masked: s.signer_contact_masked,
        receipt_code: s.receipt_code,
        locked_total_minor: s.locked_total_minor,
        currency: s.currency,
        created_at: s.created_at ?? fallbackNowIso,
      }),
    );

  const bundle: ExtendedSyncDeltaBundle = Object.freeze({
    preferences,
    saved_notes: Object.freeze(savedNotes),
    bookmarks: Object.freeze(bookmarks),
    custom_bots: Object.freeze(customBots),
    tasks: Object.freeze(tasks),
    circles: Object.freeze(circles),
    read_cursors: Object.freeze(readCursors),
    uploads: Object.freeze(uploads),
    bookmarked_posts: Object.freeze(bookmarkedPosts),
    ...(commercialRules.length > 0
      ? { commercial_rules: Object.freeze(commercialRules) }
      : {}),
    ...(clientAcceptanceSnapshots.length > 0
      ? {
          client_acceptance_snapshots: Object.freeze(clientAcceptanceSnapshots),
        }
      : {}),
  });

  return { bundle, requestDigest };
}

export class CloudSyncService {
  private readonly db: DatabaseSync;
  private readonly blobStoreDir: string | null;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: CloudSyncServiceHost;
  private readonly fetchImpl: typeof fetch;
  private readonly allowLoopbackSync: boolean;
  private readonly allowPrivateNetSync: boolean;
  private readonly autoSyncIntervalMs: number;
  private onSyncApplied:
    | ((actorId: string, summary: CloudSyncAppliedSummary) => void)
    | null;
  private readonly serverInstanceId: string;
  private readonly inFlightReplications = new Set<string>();
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: CloudSyncServiceOptions) {
    this.db = options.db;
    this.blobStoreDir = this.resolveBlobStoreDir(options.dbPath);
    this.runInTransaction = options.runInTransaction;
    this.host = options.host;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.allowLoopbackSync = options.allowLoopbackSync === true;
    this.allowPrivateNetSync = options.allowPrivateNetSync === true;
    this.autoSyncIntervalMs =
      options.autoSyncIntervalMs ??
      parsePositiveInt(
        process.env["BOTCAMP_CLOUD_SYNC_INTERVAL_MS"],
        DEFAULT_AUTO_SYNC_INTERVAL_MS,
      );
    this.onSyncApplied = options.onSyncApplied ?? null;

    this.initSchema();
    this.serverInstanceId = this.ensureServerInstanceId();
    this.ensureAutoSyncTimerState();
  }

  private resolveBlobStoreDir(explicitDbPath?: string): string | null {
    const trimmed = explicitDbPath?.trim();
    if (trimmed && trimmed.length > 0) {
      if (trimmed === ":memory:") {
        return null;
      }
      return `${path.resolve(trimmed)}.blobs`;
    }
    try {
      const rows = this.db.prepare("PRAGMA database_list").all() as {
        readonly name?: string;
        readonly file?: string;
      }[];
      const main = rows.find((r) => r.name === "main");
      const file = typeof main?.file === "string" ? main.file.trim() : "";
      if (file.length > 0 && file !== ":memory:") {
        return `${file}.blobs`;
      }
    } catch {
      // Fallback to inline storage when database_list cannot be inspected
    }
    return null;
  }

  private resolveSafeBlobAbsolutePath(blobRelpath: string): string | null {
    if (!this.blobStoreDir || !blobRelpath || blobRelpath.trim().length === 0) {
      return null;
    }
    const baseDir = path.resolve(this.blobStoreDir);
    const resolved = path.resolve(baseDir, blobRelpath);
    if (!resolved.startsWith(`${baseDir}${path.sep}`)) {
      return null;
    }
    return resolved;
  }

  private writeUploadBlobAtomically(sha256: string, decoded: Buffer): string {
    if (!this.blobStoreDir) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        500,
        "Filesystem blob store is not configured.",
      );
    }
    const cleanSha = sha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(cleanSha)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Invalid sha256 for blob storage.",
      );
    }
    const relPath = path.posix.join(
      "sha256",
      cleanSha.slice(0, 2),
      cleanSha.slice(2, 4),
      `${cleanSha}.blob`,
    );
    const absPath = path.join(
      this.blobStoreDir,
      "sha256",
      cleanSha.slice(0, 2),
      cleanSha.slice(2, 4),
      `${cleanSha}.blob`,
    );
    if (fs.existsSync(absPath)) {
      return relPath;
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const tmpPath = `${absPath}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmpPath, decoded);
      if (fs.existsSync(absPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore temp cleanup failure
        }
      } else {
        fs.renameSync(tmpPath, absPath);
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore temp cleanup failure
      }
      throw err;
    }
    return relPath;
  }

  private resolveUploadBlobPathForRead(row: UploadSyncRow): string | null {
    if (!this.blobStoreDir) {
      return null;
    }
    if (row.blob_relpath && row.blob_relpath.trim().length > 0) {
      const candidate = this.resolveSafeBlobAbsolutePath(row.blob_relpath);
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const cleanSha = row.sha256.trim().toLowerCase();
    if (SHA256_HEX_RE.test(cleanSha)) {
      const canonicalRel = path.posix.join(
        "sha256",
        cleanSha.slice(0, 2),
        cleanSha.slice(2, 4),
        `${cleanSha}.blob`,
      );
      const canonicalAbs = this.resolveSafeBlobAbsolutePath(canonicalRel);
      if (canonicalAbs && fs.existsSync(canonicalAbs)) {
        return canonicalAbs;
      }
    }
    return null;
  }

  private hasReadableUploadPayload(row: UploadSyncRow): boolean {
    const cleanSha = row.sha256.trim().toLowerCase();
    if (
      !SHA256_HEX_RE.test(cleanSha) ||
      row.byte_length <= 0 ||
      row.byte_length > MAX_SYNC_UPLOAD_BYTES
    ) {
      return false;
    }
    if (row.storage_mode === "fs_sha256") {
      const absPath = this.resolveUploadBlobPathForRead(row);
      if (absPath) {
        try {
          const stat = fs.statSync(absPath);
          return stat.isFile() && stat.size > 0 && stat.size <= MAX_SYNC_UPLOAD_BYTES;
        } catch {
          return false;
        }
      }
    }
    return typeof row.data_base64 === "string" && row.data_base64.trim().length > 0;
  }

  private readUploadBytesIfPresent(row: UploadSyncRow): Buffer | null {
    const cleanSha = row.sha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(cleanSha)) {
      return null;
    }
    let buf: Buffer | null = null;
    if (row.storage_mode === "fs_sha256") {
      const absPath = this.resolveUploadBlobPathForRead(row);
      if (absPath) {
        try {
          buf = fs.readFileSync(absPath);
        } catch {
          buf = null;
        }
      }
    }
    if (buf === null && typeof row.data_base64 === "string" && row.data_base64.trim().length > 0) {
      try {
        buf = Buffer.from(row.data_base64.trim(), "base64");
      } catch {
        buf = null;
      }
    }
    if (
      buf === null ||
      buf.byteLength <= 0 ||
      buf.byteLength > MAX_SYNC_UPLOAD_BYTES
    ) {
      return null;
    }
    const actualSha = createHash("sha256").update(buf).digest("hex");
    if (actualSha !== cleanSha) {
      return null;
    }
    return buf;
  }

  setOnSyncApplied(
    callback:
      | ((actorId: string, summary: CloudSyncAppliedSummary) => void)
      | null,
  ): void {
    this.onSyncApplied = callback;
  }

  private notifySyncApplied(
    actorId: string,
    summary: CloudSyncAppliedSummary,
  ): void {
    if (!this.onSyncApplied) {
      return;
    }
    try {
      this.onSyncApplied(actorId, Object.freeze({ ...summary }));
    } catch {
      // Never let notification listener failures break cloud sync persistence
    }
  }

  close(): void {
    this.closed = true;
    if (this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
    this.inFlightReplications.clear();
  }

  getServerInstanceId(): string {
    return this.serverInstanceId;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS platform_sync_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_sync_upstreams (
        actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        upstream_url TEXT NOT NULL,
        remote_handle TEXT NOT NULL,
        remote_token TEXT NOT NULL,
        remote_server_instance_id TEXT DEFAULT NULL,
        auto_sync INTEGER NOT NULL DEFAULT 0,
        last_pulled_seq INTEGER NOT NULL DEFAULT 0,
        last_pushed_seq INTEGER NOT NULL DEFAULT 0,
        last_synced_at TEXT DEFAULT NULL,
        last_error TEXT DEFAULT NULL,
        partial_sync_has_more INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_sync_upstream_watermarks (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        entity_key TEXT NOT NULL,
        version_token TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, entity_key)
      );

      CREATE TABLE IF NOT EXISTS platform_sync_deferred_bookmarks (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        post_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        post_snapshot_json TEXT DEFAULT NULL,
        expected_author_handle TEXT DEFAULT NULL,
        PRIMARY KEY (actor_id, post_id)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sync_deferred_bookmarks_post
        ON platform_sync_deferred_bookmarks(post_id);

      CREATE TABLE IF NOT EXISTS platform_sync_idempotency (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        client_device_id TEXT NOT NULL,
        bundle_hash TEXT NOT NULL,
        applied_count INTEGER NOT NULL DEFAULT 0,
        latest_seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS platform_sync_entity_seq (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        entity_kind TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        sync_seq INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, entity_kind, entity_key)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sync_entity_seq_actor
        ON platform_sync_entity_seq(actor_id, sync_seq ASC);

      CREATE TABLE IF NOT EXISTS platform_sync_tombstones (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        entity_kind TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        sync_seq INTEGER NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (actor_id, entity_kind, entity_key)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sync_tombstones_actor
        ON platform_sync_tombstones(actor_id, sync_seq ASC);

      CREATE INDEX IF NOT EXISTS idx_im_messages_thread_client_msg
        ON im_messages(thread_id, client_message_id);
      CREATE INDEX IF NOT EXISTS idx_im_messages_thread_created
        ON im_messages(thread_id, created_at);

      CREATE TRIGGER IF NOT EXISTS trg_sync_saved_note_retracted
      AFTER UPDATE OF retracted_at ON im_messages
      WHEN NEW.retracted_at IS NOT NULL
        AND OLD.retracted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM im_threads t
          WHERE t.thread_id = NEW.thread_id AND t.is_saved_messages = 1
        )
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        )
        SELECT
          t.created_by_actor_id,
          'saved_note',
          CASE
            WHEN NEW.client_message_id IS NOT NULL AND TRIM(NEW.client_message_id) != ''
            THEN TRIM(NEW.client_message_id)
            ELSE 'sync_note_' || NEW.message_id
          END,
          NEW.retracted_at,
          0,
          json_object(
            'created_at', NEW.created_at,
            'message_kind', CASE WHEN NEW.message_kind = 'forward' THEN 'forward' ELSE 'text' END
          )
        FROM im_threads t
        WHERE t.thread_id = NEW.thread_id
          AND t.is_saved_messages = 1
          AND EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = t.created_by_actor_id)
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bookmark_deleted
      AFTER DELETE ON social_bookmarks
      WHEN EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.actor_id)
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        ) VALUES (
          OLD.actor_id,
          'bookmark',
          OLD.post_id,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          0,
          json_object('created_at', OLD.created_at)
        )
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bookmark_inserted
      AFTER INSERT ON social_bookmarks
      BEGIN
        DELETE FROM platform_sync_tombstones
        WHERE actor_id = NEW.actor_id
          AND entity_kind = 'bookmark'
          AND entity_key = NEW.post_id;
      END;

      DROP TRIGGER IF EXISTS trg_sync_circle_left;
      CREATE TRIGGER trg_sync_circle_left
      AFTER DELETE ON dist_circle_members
      WHEN EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.actor_id)
        AND EXISTS (SELECT 1 FROM dist_public_circles WHERE circle_id = OLD.circle_id)
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        )
        SELECT
          OLD.actor_id,
          'circle',
          LOWER(c.slug),
          CASE
            WHEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') > strftime('%Y-%m-%dT%H:%M:%fZ', OLD.joined_at)
            THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ELSE COALESCE(
              strftime('%Y-%m-%dT%H:%M:%fZ', OLD.joined_at, '+0.001 seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            )
          END,
          0,
          json_object(
            'slug', c.slug,
            'title', c.title,
            'manifesto', c.manifesto,
            'steward_rules_zh', c.steward_rules_zh,
            'mineral_tone', c.mineral_tone,
            'geo_city', c.geo_city
          )
        FROM dist_circles c
        WHERE c.circle_id = OLD.circle_id
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      DROP TRIGGER IF EXISTS trg_sync_circle_joined;
      CREATE TRIGGER trg_sync_circle_joined
      AFTER INSERT ON dist_circle_members
      WHEN EXISTS (SELECT 1 FROM dist_public_circles WHERE circle_id = NEW.circle_id)
      BEGIN
        UPDATE dist_circle_members
        SET joined_at = COALESCE(
          strftime('%Y-%m-%dT%H:%M:%fZ', (
            SELECT MAX(t.deleted_at)
            FROM platform_sync_tombstones t
            JOIN dist_circles c ON LOWER(c.slug) = t.entity_key
            WHERE t.actor_id = NEW.actor_id
              AND t.entity_kind = 'circle'
              AND c.circle_id = NEW.circle_id
          ), '+0.001 seconds'),
          joined_at
        )
        WHERE circle_id = NEW.circle_id
          AND actor_id = NEW.actor_id
          AND EXISTS (
            SELECT 1
            FROM platform_sync_tombstones t
            JOIN dist_circles c ON LOWER(c.slug) = t.entity_key
            WHERE t.actor_id = NEW.actor_id
              AND t.entity_kind = 'circle'
              AND c.circle_id = NEW.circle_id
              AND strftime('%Y-%m-%dT%H:%M:%fZ', t.deleted_at) >= strftime('%Y-%m-%dT%H:%M:%fZ', NEW.joined_at)
          );

        DELETE FROM platform_sync_tombstones
        WHERE actor_id = NEW.actor_id
          AND entity_kind = 'circle'
          AND entity_key = (
            SELECT LOWER(c.slug) FROM dist_circles c WHERE c.circle_id = NEW.circle_id
          );

        DELETE FROM platform_sync_entity_seq
        WHERE actor_id = NEW.actor_id
          AND entity_kind = 'circle'
          AND entity_key = (
            SELECT LOWER(c.slug) FROM dist_circles c WHERE c.circle_id = NEW.circle_id
          );
      END;

      DROP TRIGGER IF EXISTS trg_sync_bot_memory_inserted;
      CREATE TRIGGER trg_sync_bot_memory_inserted
      AFTER INSERT ON platform_bot_memories
      BEGIN
        UPDATE platform_bot_memories
        SET created_at = COALESCE(
          strftime('%Y-%m-%dT%H:%M:%fZ', (
            SELECT MAX(rt.deleted_at)
            FROM platform_sync_rule_tombstones rt
            JOIN platform_actors b ON LOWER(b.handle) = rt.bot_handle
            WHERE rt.owner_actor_id = NEW.owner_actor_id
              AND b.actor_id = NEW.bot_actor_id
              AND rt.rule_key = NEW.rule_kind || '::' || TRIM(NEW.rule_text)
          ), '+0.001 seconds'),
          created_at
        )
        WHERE memory_id = NEW.memory_id
          AND EXISTS (
            SELECT 1
            FROM platform_sync_rule_tombstones rt
            JOIN platform_actors b ON LOWER(b.handle) = rt.bot_handle
            WHERE rt.owner_actor_id = NEW.owner_actor_id
              AND b.actor_id = NEW.bot_actor_id
              AND rt.rule_key = NEW.rule_kind || '::' || TRIM(NEW.rule_text)
              AND strftime('%Y-%m-%dT%H:%M:%fZ', rt.deleted_at) >= strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at)
          );

        UPDATE platform_actors
        SET updated_at = CASE
          WHEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') > updated_at
          THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          ELSE COALESCE(
            strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          )
        END
        WHERE actor_id = NEW.bot_actor_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bot_memory_updated
      AFTER UPDATE ON platform_bot_memories
      BEGIN
        UPDATE platform_actors
        SET updated_at = CASE
          WHEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') > updated_at
          THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          ELSE COALESCE(
            strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          )
        END
        WHERE actor_id = NEW.bot_actor_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bot_memory_deleted
      AFTER DELETE ON platform_bot_memories
      BEGIN
        UPDATE platform_actors
        SET updated_at = CASE
          WHEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') > updated_at
          THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          ELSE COALESCE(
            strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          )
        END
        WHERE actor_id = OLD.bot_actor_id;
      END;

      DROP TRIGGER IF EXISTS trg_sync_custom_bot_before_delete_rules;
      CREATE TRIGGER trg_sync_custom_bot_before_delete_rules
      BEFORE DELETE ON platform_actors
      WHEN OLD.kind = 'bot'
        AND OLD.owner_actor_id IS NOT NULL
        AND OLD.actor_id != 'act_bot_guide'
        AND COALESCE(OLD.connector_id, '') != 'builtin-guide'
        AND COALESCE(OLD.bot_template_id, '') != 'tpl_circle_steward'
        AND EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.owner_actor_id)
      BEGIN
        INSERT INTO platform_sync_rule_tombstones (
          owner_actor_id, bot_handle, rule_key, rule_kind, rule_text, deleted_at
        )
        SELECT
          OLD.owner_actor_id,
          LOWER(OLD.handle),
          m.rule_kind || '::' || TRIM(m.rule_text),
          m.rule_kind,
          TRIM(m.rule_text),
          MAX(
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            COALESCE(
              strftime('%Y-%m-%dT%H:%M:%fZ', m.created_at, '+0.001 seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ),
            COALESCE(
              strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            )
          )
        FROM platform_bot_memories m
        WHERE m.bot_actor_id = OLD.actor_id
        ON CONFLICT(owner_actor_id, bot_handle, rule_key) DO UPDATE SET
          rule_kind = excluded.rule_kind,
          rule_text = excluded.rule_text,
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_rule_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_rule_tombstones.deleted_at
          END;
      END;

      DROP TRIGGER IF EXISTS trg_sync_custom_bot_deleted;
      CREATE TRIGGER trg_sync_custom_bot_deleted
      AFTER DELETE ON platform_actors
      WHEN OLD.kind = 'bot'
        AND OLD.owner_actor_id IS NOT NULL
        AND OLD.actor_id != 'act_bot_guide'
        AND COALESCE(OLD.connector_id, '') != 'builtin-guide'
        AND COALESCE(OLD.bot_template_id, '') != 'tpl_circle_steward'
        AND EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.owner_actor_id)
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        ) VALUES (
          OLD.owner_actor_id,
          'custom_bot',
          LOWER(OLD.handle),
          MAX(
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            COALESCE(
              strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ),
            COALESCE((
              SELECT MAX(rt.deleted_at)
              FROM platform_sync_rule_tombstones rt
              WHERE rt.owner_actor_id = OLD.owner_actor_id
                AND rt.bot_handle = LOWER(OLD.handle)
            ), '')
          ),
          0,
          json_object(
            'handle', OLD.handle,
            'display_name', OLD.display_name
          )
        )
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      DROP TRIGGER IF EXISTS trg_sync_custom_bot_inserted;
      CREATE TRIGGER trg_sync_custom_bot_inserted
      AFTER INSERT ON platform_actors
      WHEN NEW.kind = 'bot'
        AND NEW.owner_actor_id IS NOT NULL
        AND NEW.actor_id != 'act_bot_guide'
        AND COALESCE(NEW.connector_id, '') != 'builtin-guide'
        AND COALESCE(NEW.bot_template_id, '') != 'tpl_circle_steward'
      BEGIN
        UPDATE platform_actors
        SET updated_at = COALESCE(
          strftime('%Y-%m-%dT%H:%M:%fZ', (
            SELECT MAX(t.deleted_at)
            FROM platform_sync_tombstones t
            WHERE t.actor_id = NEW.owner_actor_id
              AND t.entity_kind = 'custom_bot'
              AND t.entity_key = LOWER(NEW.handle)
          ), '+0.001 seconds'),
          updated_at
        )
        WHERE actor_id = NEW.actor_id
          AND EXISTS (
            SELECT 1 FROM platform_sync_tombstones t
            WHERE t.actor_id = NEW.owner_actor_id
              AND t.entity_kind = 'custom_bot'
              AND t.entity_key = LOWER(NEW.handle)
              AND strftime('%Y-%m-%dT%H:%M:%fZ', t.deleted_at) >= strftime('%Y-%m-%dT%H:%M:%fZ', NEW.updated_at)
          );

        DELETE FROM platform_sync_tombstones
        WHERE actor_id = NEW.owner_actor_id
          AND entity_kind = 'custom_bot'
          AND entity_key = LOWER(NEW.handle);

        DELETE FROM platform_sync_entity_seq
        WHERE actor_id = NEW.owner_actor_id
          AND entity_kind = 'custom_bot'
          AND entity_key = LOWER(NEW.handle);
      END;

      DROP TRIGGER IF EXISTS trg_sync_materialize_deferred_bookmarks;
      CREATE TRIGGER trg_sync_materialize_deferred_bookmarks
      AFTER INSERT ON social_posts
      BEGIN
        INSERT OR IGNORE INTO social_bookmarks (post_id, actor_id, created_at)
        SELECT NEW.post_id, d.actor_id, d.created_at
        FROM platform_sync_deferred_bookmarks d
        JOIN platform_actors pa ON pa.actor_id = NEW.author_actor_id
        WHERE d.post_id = NEW.post_id
          AND EXISTS (SELECT 1 FROM platform_actors a WHERE a.actor_id = d.actor_id)
          AND (
            d.expected_author_handle IS NULL
            OR TRIM(d.expected_author_handle) = ''
            OR LOWER(pa.handle) = LOWER(TRIM(d.expected_author_handle))
          )
          AND NOT EXISTS (
            SELECT 1 FROM platform_sync_tombstones t
            WHERE t.actor_id = d.actor_id
              AND t.entity_kind = 'bookmark'
              AND t.entity_key = d.post_id
              AND t.deleted_at >= d.updated_at
          );

        DELETE FROM platform_sync_deferred_bookmarks
        WHERE post_id = NEW.post_id
          AND (
            expected_author_handle IS NULL
            OR TRIM(expected_author_handle) = ''
            OR EXISTS (
              SELECT 1 FROM platform_actors pa
              WHERE pa.actor_id = NEW.author_actor_id
                AND LOWER(pa.handle) = LOWER(TRIM(expected_author_handle))
            )
          );
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bookmark_clear_deferred
      AFTER INSERT ON social_bookmarks
      BEGIN
        DELETE FROM platform_sync_deferred_bookmarks
        WHERE actor_id = NEW.actor_id
          AND post_id = NEW.post_id;
      END;

      CREATE TABLE IF NOT EXISTS platform_sync_rule_tombstones (
        owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        bot_handle TEXT NOT NULL,
        rule_key TEXT NOT NULL,
        rule_kind TEXT NOT NULL,
        rule_text TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        PRIMARY KEY (owner_actor_id, bot_handle, rule_key)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sync_rule_tombstones_owner_bot
        ON platform_sync_rule_tombstones(owner_actor_id, bot_handle);

      CREATE TRIGGER IF NOT EXISTS trg_sync_bot_memory_rule_tombstone_deleted
      AFTER DELETE ON platform_bot_memories
      WHEN EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.owner_actor_id)
        AND EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.bot_actor_id)
      BEGIN
        INSERT INTO platform_sync_rule_tombstones (
          owner_actor_id, bot_handle, rule_key, rule_kind, rule_text, deleted_at
        )
        SELECT
          OLD.owner_actor_id,
          LOWER(b.handle),
          OLD.rule_kind || '::' || TRIM(OLD.rule_text),
          OLD.rule_kind,
          TRIM(OLD.rule_text),
          CASE
            WHEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') > OLD.created_at
            THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ELSE COALESCE(
              strftime('%Y-%m-%dT%H:%M:%fZ', OLD.created_at, '+0.001 seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            )
          END
        FROM platform_actors b
        WHERE b.actor_id = OLD.bot_actor_id
          AND b.kind = 'bot'
          AND b.owner_actor_id = OLD.owner_actor_id
        ON CONFLICT(owner_actor_id, bot_handle, rule_key) DO UPDATE SET
          rule_kind = excluded.rule_kind,
          rule_text = excluded.rule_text,
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_rule_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_rule_tombstones.deleted_at
          END;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_workspace_task_deleted
      AFTER DELETE ON workspace_tasks
      WHEN EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.requested_by_actor_id)
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        ) VALUES (
          OLD.requested_by_actor_id,
          'workspace_task',
          OLD.task_id,
          CASE
            WHEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') > OLD.updated_at
            THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ELSE COALESCE(
              strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            )
          END,
          0,
          json_object(
            'title', OLD.title,
            'goal', OLD.goal,
            'revision', OLD.revision,
            'created_at', OLD.created_at
          )
        )
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_workspace_task_inserted
      AFTER INSERT ON workspace_tasks
      BEGIN
        DELETE FROM platform_sync_tombstones
        WHERE actor_id = NEW.requested_by_actor_id
          AND entity_kind IN ('workspace_task', 'task')
          AND entity_key = NEW.task_id;
      END;
    `);

    const upstreamCols = this.db
      .prepare("PRAGMA table_info(platform_sync_upstreams)")
      .all() as { readonly name: string }[];
    if (!upstreamCols.some((c) => c.name === "remote_server_instance_id")) {
      this.db.exec(
        "ALTER TABLE platform_sync_upstreams ADD COLUMN remote_server_instance_id TEXT DEFAULT NULL;",
      );
    }
    if (!upstreamCols.some((c) => c.name === "partial_sync_has_more")) {
      this.db.exec(
        "ALTER TABLE platform_sync_upstreams ADD COLUMN partial_sync_has_more INTEGER NOT NULL DEFAULT 0;",
      );
    }

    const deferredBmCols = this.db
      .prepare("PRAGMA table_info(platform_sync_deferred_bookmarks)")
      .all() as { readonly name: string }[];
    if (deferredBmCols.length > 0) {
      if (!deferredBmCols.some((c) => c.name === "post_snapshot_json")) {
        this.db.exec(
          "ALTER TABLE platform_sync_deferred_bookmarks ADD COLUMN post_snapshot_json TEXT DEFAULT NULL;",
        );
      }
      if (!deferredBmCols.some((c) => c.name === "expected_author_handle")) {
        this.db.exec(
          "ALTER TABLE platform_sync_deferred_bookmarks ADD COLUMN expected_author_handle TEXT DEFAULT NULL;",
        );
      }
    }

    const circleCols = this.db
      .prepare("PRAGMA table_info(dist_circles)")
      .all() as { readonly name: string }[];
    if (
      circleCols.length > 0 &&
      !circleCols.some((c) => c.name === "synced_founder_handle")
    ) {
      this.db.exec(
        "ALTER TABLE dist_circles ADD COLUMN synced_founder_handle TEXT DEFAULT NULL;",
      );
    }

    const taskCols = this.db
      .prepare("PRAGMA table_info(workspace_tasks)")
      .all() as { readonly name: string }[];
    if (
      taskCols.length > 0 &&
      !taskCols.some((c) => c.name === "last_annotations_json")
    ) {
      this.db.exec(
        "ALTER TABLE workspace_tasks ADD COLUMN last_annotations_json TEXT NOT NULL DEFAULT '[]';",
      );
    }

    const uploadCols = this.db
      .prepare("PRAGMA table_info(platform_uploads)")
      .all() as { readonly name: string }[];
    if (uploadCols.length > 0) {
      if (!uploadCols.some((c) => c.name === "storage_mode")) {
        this.db.exec(
          "ALTER TABLE platform_uploads ADD COLUMN storage_mode TEXT NOT NULL DEFAULT 'inline_base64';",
        );
      }
      if (!uploadCols.some((c) => c.name === "blob_relpath")) {
        this.db.exec(
          "ALTER TABLE platform_uploads ADD COLUMN blob_relpath TEXT DEFAULT NULL;",
        );
      }
    }
  }

  private ensureServerInstanceId(): string {
    const existing = this.db
      .prepare(
        "SELECT meta_value FROM platform_sync_meta WHERE meta_key = 'server_instance_id'",
      )
      .get() as { readonly meta_value: string } | undefined;
    if (existing && existing.meta_value.trim().length > 0) {
      return existing.meta_value.trim();
    }
    const id = `srv_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_sync_meta (meta_key, meta_value, updated_at)
         VALUES ('server_instance_id', ?, ?)`,
      )
      .run(id, nowIso);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_sync_meta (meta_key, meta_value, updated_at)
         VALUES ('sync_seq', '0', ?)`,
      )
      .run(nowIso);
    const reloaded = this.db
      .prepare(
        "SELECT meta_value FROM platform_sync_meta WHERE meta_key = 'server_instance_id'",
      )
      .get() as { readonly meta_value: string };
    return reloaded.meta_value;
  }

  private getCurrentGlobalSeq(): number {
    const row = this.db
      .prepare(
        "SELECT meta_value FROM platform_sync_meta WHERE meta_key = 'sync_seq'",
      )
      .get() as { readonly meta_value: string } | undefined;
    const parsed = row ? Number.parseInt(row.meta_value, 10) : 0;
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  private nextGlobalSeq(): number {
    const next = this.getCurrentGlobalSeq() + 1;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO platform_sync_meta (meta_key, meta_value, updated_at)
         VALUES ('sync_seq', ?, ?)
         ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at`,
      )
      .run(String(next), nowIso);
    return next;
  }

  private ensureAutoSyncTimerState(): void {
    if (this.closed) {
      return;
    }
    let autoCount: number;
    try {
      const row = this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM platform_sync_upstreams WHERE auto_sync = 1",
        )
        .get() as { readonly cnt: number } | undefined;
      autoCount = row?.cnt ?? 0;
    } catch {
      return;
    }

    if (autoCount > 0 && this.autoSyncTimer === null) {
      this.autoSyncTimer = setInterval(() => {
        if (this.closed) {
          return;
        }
        let actorRows: { readonly actor_id: string }[];
        try {
          actorRows = this.db
            .prepare(
              "SELECT actor_id FROM platform_sync_upstreams WHERE auto_sync = 1",
            )
            .all() as { readonly actor_id: string }[];
        } catch {
          return;
        }
        for (const row of actorRows) {
          if (this.inFlightReplications.has(row.actor_id)) {
            continue;
          }
          void this.replicateWithUpstream(row.actor_id).catch(() => {
            // Errors are persisted into platform_sync_upstreams.last_error
          });
        }
      }, this.autoSyncIntervalMs);
      this.autoSyncTimer.unref();
    } else if (autoCount === 0 && this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
  }

  private requireActorRow(actorId: string): ActorSyncRow {
    const row = this.db
      .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
      .get(actorId) as unknown as ActorSyncRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Actor "${actorId}" not found.`,
      );
    }
    return row;
  }

  private computeActorCounts(actorId: string): SyncEntityCounts {
    const savedRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM im_messages m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE t.direct_pair_key = ? AND m.retracted_at IS NULL`,
      )
      .get(`saved::${actorId}`) as { readonly cnt: number } | undefined;

    const bookmarkRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM social_bookmarks WHERE actor_id = ?")
      .get(actorId) as { readonly cnt: number } | undefined;

    const botRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM platform_actors
         WHERE kind = 'bot'
           AND owner_actor_id = ?
           AND actor_id != 'act_bot_guide'
           AND COALESCE(connector_id, '') != 'builtin-guide'
           AND COALESCE(bot_template_id, '') != 'tpl_circle_steward'`,
      )
      .get(actorId) as { readonly cnt: number } | undefined;

    const taskRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM workspace_tasks WHERE requested_by_actor_id = ?",
      )
      .get(actorId) as { readonly cnt: number } | undefined;

    const circleRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM dist_circle_members JOIN dist_public_circles USING (circle_id) WHERE actor_id = ?",
      )
      .get(actorId) as { readonly cnt: number } | undefined;

    return Object.freeze({
      saved_messages: savedRow?.cnt ?? 0,
      bookmarks: bookmarkRow?.cnt ?? 0,
      custom_bots: botRow?.cnt ?? 0,
      tasks: taskRow?.cnt ?? 0,
      circles_joined: circleRow?.cnt ?? 0,
    });
  }

  private readUpstreamState(actorId: string): SyncUpstreamState {
    const row = this.db
      .prepare("SELECT * FROM platform_sync_upstreams WHERE actor_id = ?")
      .get(actorId) as unknown as SyncUpstreamRow | undefined;
    if (!row) {
      return Object.freeze({
        configured: false,
        upstream_url: null,
        remote_handle: null,
        remote_server_instance_id: null,
        auto_sync: false,
        last_pulled_seq: 0,
        last_pushed_seq: 0,
        last_synced_at: null,
        last_error: null,
        partial_sync_has_more: false,
      });
    }
    return Object.freeze({
      configured: true,
      upstream_url: row.upstream_url,
      remote_handle: row.remote_handle,
      remote_server_instance_id: row.remote_server_instance_id ?? null,
      auto_sync: row.auto_sync === 1,
      last_pulled_seq: row.last_pulled_seq,
      last_pushed_seq: row.last_pushed_seq,
      last_synced_at: row.last_synced_at,
      last_error: row.last_error,
      partial_sync_has_more: row.partial_sync_has_more === 1,
    });
  }

  private getActorMaxSeq(actorId: string): number {
    const seqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(sync_seq), 0) AS max_seq FROM platform_sync_entity_seq WHERE actor_id = ?",
      )
      .get(actorId) as { readonly max_seq: number } | undefined;
    const tombRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(sync_seq), 0) AS max_seq FROM platform_sync_tombstones WHERE actor_id = ?",
      )
      .get(actorId) as { readonly max_seq: number } | undefined;
    return Math.max(seqRow?.max_seq ?? 0, tombRow?.max_seq ?? 0);
  }

  private buildSavedNoteTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncSavedNoteItem {
    const payload = safeJsonParse<{
      readonly created_at?: string;
      readonly message_kind?: string;
    }>(tombstone.payload_json, {});
    const createdAt =
      typeof payload.created_at === "string" &&
      isValidIsoTimestamp(payload.created_at)
        ? payload.created_at
        : tombstone.deleted_at;
    return Object.freeze({
      client_sync_id: tombstone.entity_key,
      content_hash: computeSavedNoteContentHash(""),
      body: "",
      message_kind: payload.message_kind === "forward" ? "forward" : "text",
      created_at: createdAt,
      updated_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
    });
  }

  private buildBookmarkTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncBookmarkItem {
    const payload = safeJsonParse<{ readonly created_at?: string }>(
      tombstone.payload_json,
      {},
    );
    const createdAt =
      typeof payload.created_at === "string" &&
      isValidIsoTimestamp(payload.created_at)
        ? payload.created_at
        : undefined;
    return Object.freeze({
      post_id: tombstone.entity_key,
      ...(createdAt !== undefined ? { created_at: createdAt } : {}),
      updated_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
    });
  }

  private managedCircleLookup(): ReturnType<DatabaseSync["prepare"]> {
    return this.db.prepare(`SELECT 1 FROM circle_policies
      JOIN dist_circles c USING (circle_id) WHERE c.circle_id = ? OR LOWER(c.slug) = LOWER(?)`);
  }

  private buildCircleTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncCircleItem {
    const payload = safeJsonParse<{
      readonly slug?: string;
      readonly title?: string;
      readonly manifesto?: string;
      readonly steward_rules_zh?: string;
      readonly mineral_tone?: string;
      readonly geo_city?: string | null;
    }>(tombstone.payload_json, {});
    const circleRow = this.db
      .prepare("SELECT * FROM dist_public_circles WHERE LOWER(slug) = LOWER(?)")
      .get(tombstone.entity_key) as unknown as CircleSyncRow | undefined;
    const slug = circleRow?.slug ?? payload.slug ?? tombstone.entity_key;
    const title = circleRow?.title ?? payload.title ?? slug;
    const manifesto = circleRow?.manifesto ?? payload.manifesto ?? "";
    const stewardRules =
      circleRow?.steward_rules_zh ?? payload.steward_rules_zh ?? "";
    const rawTone = circleRow?.mineral_tone ?? payload.mineral_tone;
    const mineralTone: CircleMineralTone =
      typeof rawTone === "string" &&
      VALID_MINERAL_TONES.has(rawTone as CircleMineralTone)
        ? (rawTone as CircleMineralTone)
        : "slate";
    const geoCity = circleRow?.geo_city ?? payload.geo_city ?? null;
    return Object.freeze({
      slug,
      title,
      manifesto,
      steward_rules_zh: stewardRules,
      mineral_tone: mineralTone,
      geo_city: geoCity,
      joined: false,
      member_changed_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
      updated_at: tombstone.deleted_at,
    });
  }

  private buildCustomBotTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncCustomBotItem {
    const payload = safeJsonParse<{
      readonly handle?: string;
      readonly display_name?: string;
    }>(tombstone.payload_json, {});
    const handle = payload.handle?.trim().toLowerCase() || tombstone.entity_key;
    const displayName = payload.display_name?.trim() || handle;
    return Object.freeze({
      handle,
      display_name: displayName,
      bio: "",
      role_title: "",
      avatar_emoji: "🤖",
      avatar_hue: 210,
      system_prompt: "",
      ask_questions: "",
      reject_rules: "",
      slash_commands: Object.freeze([]),
      template_id: null,
      memory_rules: Object.freeze([]),
      deleted_memory_rules: Object.freeze([]),
      updated_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
    });
  }

  private buildTaskTombstoneItem(tombstone: SyncTombstoneRow): SyncTaskItem {
    const payload = safeJsonParse<{
      readonly title?: string;
      readonly goal?: string;
      readonly revision?: number;
      readonly created_at?: string;
    }>(tombstone.payload_json, {});
    const title =
      typeof payload.title === "string" && payload.title.trim().length > 0
        ? payload.title.trim()
        : tombstone.entity_key;
    const goal =
      typeof payload.goal === "string" && payload.goal.trim().length > 0
        ? payload.goal.trim()
        : title;
    const revision =
      typeof payload.revision === "number" &&
      Number.isInteger(payload.revision) &&
      payload.revision >= 1
        ? payload.revision
        : 1;
    const createdAt =
      typeof payload.created_at === "string" &&
      isValidIsoTimestamp(payload.created_at)
        ? payload.created_at
        : tombstone.deleted_at;
    return Object.freeze({
      task_id: tombstone.entity_key,
      title,
      goal,
      status: "stopped",
      revision,
      summary: "",
      assigned_bot_handle: null,
      artifacts: Object.freeze([]),
      created_at: createdAt,
      updated_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
    });
  }

  private readTaskExportState(row: TaskSyncRow): {
    readonly item: SyncTaskItem;
    readonly assignedBotHandle: string | null;
    readonly collabExecutionMode: SyncCollabExecutionMode;
    readonly variantCandidates: readonly SyncTaskVariantCandidateItem[];
    readonly selectedVariantId: string | null;
    readonly artifacts: readonly SyncTaskArtifactItem[];
    readonly revisionHistory: readonly SyncTaskRevisionSnapshot[];
    readonly lastAnnotations: readonly unknown[];
  } {
    const revision =
      typeof row.revision === "number" && row.revision >= 1 ? row.revision : 1;
    const meta = safeJsonParse<{
      readonly collab_execution_mode?: unknown;
      readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
      readonly selected_variant_id?: string | null;
      readonly revision_history?: readonly unknown[];
      readonly last_annotations?: readonly unknown[];
      readonly sync_empty_artifacts_revisions?: readonly unknown[];
      readonly _sync_last_annotations_rev?: unknown;
    }>(row.deliverable_meta_json, {});

    const emptyArtifactRevs = new Set<number>(
      Array.isArray(meta.sync_empty_artifacts_revisions)
        ? meta.sync_empty_artifacts_revisions.filter(
            (r): r is number =>
              typeof r === "number" && Number.isInteger(r) && r >= 1,
          )
        : [],
    );

    const parsedStoredHistory: SyncTaskRevisionSnapshot[] = [];
    if (Array.isArray(meta.revision_history)) {
      const byRev = new Map<number, SyncTaskRevisionSnapshot>();
      for (const rawSnap of meta.revision_history) {
        if (!rawSnap || typeof rawSnap !== "object" || Array.isArray(rawSnap)) {
          continue;
        }
        const s = rawSnap as Record<string, unknown>;
        const snapRev = s["revision"];
        if (
          typeof snapRev !== "number" ||
          !Number.isInteger(snapRev) ||
          snapRev < 1 ||
          !Array.isArray(s["artifacts"])
        ) {
          continue;
        }
        const snapArts: SyncTaskArtifactItem[] = [];
        for (const rawArt of s["artifacts"]) {
          if (!rawArt || typeof rawArt !== "object" || Array.isArray(rawArt)) {
            continue;
          }
          const a = rawArt as Record<string, unknown>;
          const filename =
            typeof a["filename"] === "string" ? a["filename"].trim() : "";
          if (filename.length === 0) continue;
          snapArts.push(
            Object.freeze({
              filename,
              language:
                typeof a["language"] === "string" &&
                a["language"].trim().length > 0
                  ? a["language"].trim()
                  : "text",
              content: typeof a["content"] === "string" ? a["content"] : "",
              unified_diff:
                typeof a["unified_diff"] === "string"
                  ? a["unified_diff"]
                  : null,
              summary: typeof a["summary"] === "string" ? a["summary"] : "",
              revision: snapRev,
            }),
          );
        }
        const dedupedSnapArts = normalizeTaskArtifactsForSync(
          snapArts,
          snapRev,
          snapRev,
        );
        const hasSnapVars = Array.isArray(s["variant_candidates"]);
        const snapVars = hasSnapVars
          ? normalizeVariantCandidatesForSync(
              s["variant_candidates"] as readonly SyncTaskVariantCandidateItem[],
            )
          : undefined;
        const hasSnapSelectedVariant =
          Object.prototype.hasOwnProperty.call(s, "selected_variant_id") &&
          s["selected_variant_id"] !== undefined;
        const snapSelectedVariantId: string | null | undefined =
          hasSnapSelectedVariant
            ? typeof s["selected_variant_id"] === "string" &&
              s["selected_variant_id"].trim().length > 0
              ? s["selected_variant_id"].trim()
              : null
            : undefined;
        byRev.set(
          snapRev,
          Object.freeze({
            revision: snapRev,
            ...(typeof s["source_revision"] === "number" && Number.isSafeInteger(s["source_revision"]) &&
              s["source_revision"] > 0 && s["source_revision"] < snapRev ? {source_revision: s["source_revision"]} : {}),
            ...(typeof s["byline"] === "string" ? { byline: s["byline"].slice(0, 1024) } : {}),
            summary: typeof s["summary"] === "string" ? s["summary"] : "",
            artifacts: dedupedSnapArts,
            ...(snapVars !== undefined ? { variant_candidates: snapVars } : {}),
            ...(snapSelectedVariantId !== undefined
              ? { selected_variant_id: snapSelectedVariantId }
              : {}),
            updated_at:
              typeof s["updated_at"] === "string" &&
              isValidIsoTimestamp(s["updated_at"])
                ? s["updated_at"]
                : row.updated_at,
          }),
        );
      }
      for (const snap of Array.from(byRev.values()).sort(
        (a, b) => a.revision - b.revision,
      )) {
        parsedStoredHistory.push(snap);
      }
    }

    const hasStoredRevisionHistory = parsedStoredHistory.length > 0;

    // Current revision artifacts: strictly `WHERE task_id = ? AND revision = ?`.
    // Only fall back to legacy `MAX(revision)` when `revision_history` was absent
    // AND the current revision has NOT been explicitly cleared to `artifacts: []`.
    let artRows = this.db
      .prepare(
        `SELECT filename, language, content, unified_diff, summary, revision, created_at
         FROM workspace_artifacts
         WHERE task_id = ? AND revision = ?
         ORDER BY created_at ASC`,
      )
      .all(row.task_id, revision) as unknown as TaskArtifactSyncRow[];
    if (
      artRows.length === 0 &&
      !emptyArtifactRevs.has(revision) &&
      !hasStoredRevisionHistory
    ) {
      const latest = this.db
        .prepare(
          "SELECT MAX(revision) AS max_rev FROM workspace_artifacts WHERE task_id = ?",
        )
        .get(row.task_id) as { readonly max_rev: number | null } | undefined;
      if (latest?.max_rev !== null && latest?.max_rev !== undefined) {
        artRows = this.db
          .prepare(
            `SELECT filename, language, content, unified_diff, summary, revision, created_at
             FROM workspace_artifacts
             WHERE task_id = ? AND revision = ?
             ORDER BY created_at ASC`,
          )
          .all(row.task_id, latest.max_rev) as unknown as TaskArtifactSyncRow[];
      }
    }
    const artifacts = normalizeTaskArtifactsForSync(
      artRows.map((a) =>
        Object.freeze({
          filename: a.filename,
          language: a.language,
          content: a.content,
          unified_diff: a.unified_diff,
          summary: a.summary,
          revision: a.revision,
        }),
      ),
      revision,
    );

    const collabExecutionMode = parseCollabExecutionModeFromMeta(
      meta.collab_execution_mode,
    );
    const variantCandidates = normalizeVariantCandidatesForSync(
      Array.isArray(meta.variant_candidates)
        ? meta.variant_candidates
        : undefined,
    );
    const selectedVariantId =
      typeof meta.selected_variant_id === "string" &&
      meta.selected_variant_id.trim().length > 0
        ? meta.selected_variant_id.trim()
        : null;

    // Full revision_history (NO 30-item truncation): prefer stored deliverable_meta_json.revision_history,
    // falling back to grouping all workspace_artifacts rows by revision when absent.
    let revisionHistory: readonly SyncTaskRevisionSnapshot[];
    if (hasStoredRevisionHistory) {
      revisionHistory = Object.freeze(parsedStoredHistory);
    } else {
      const allArtRows = this.db
        .prepare(
          `SELECT filename, language, content, unified_diff, summary, revision, created_at
           FROM workspace_artifacts
           WHERE task_id = ?
           ORDER BY revision ASC, created_at ASC`,
        )
        .all(row.task_id) as unknown as TaskArtifactSyncRow[];
      const grouped = new Map<number, TaskArtifactSyncRow[]>();
      for (const a of allArtRows) {
        const rev =
          typeof a.revision === "number" && a.revision >= 1 ? a.revision : 1;
        let list = grouped.get(rev);
        if (!list) {
          list = [];
          grouped.set(rev, list);
        }
        list.push(a);
      }
      revisionHistory = Object.freeze(
        Array.from(grouped.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([rev, revRows]) =>
            Object.freeze({
              revision: rev,
              summary:
                rev === revision
                  ? row.summary
                  : (revRows[0]?.summary ?? `v${String(rev)} 版本快照`),
              artifacts: normalizeTaskArtifactsForSync(
                revRows.map((a) =>
                  Object.freeze({
                    filename: a.filename,
                    language: a.language,
                    content: a.content,
                    unified_diff: a.unified_diff,
                    summary: a.summary,
                    revision: rev,
                  }),
                ),
                rev,
                rev,
              ),
              ...(rev === revision && variantCandidates.length > 0
                ? { variant_candidates: variantCandidates }
                : {}),
              updated_at:
                rev === revision
                  ? row.updated_at
                  : (revRows[0]?.created_at ?? row.updated_at),
            }),
          ),
      );
    }

    // Export last_annotations from workspace_tasks.last_annotations_json or deliverable_meta_json.last_annotations
    const colAnnotations = safeJsonParse<unknown>(row.last_annotations_json, []);
    const parsedColAnnotations = Array.isArray(colAnnotations)
      ? colAnnotations.filter((entry) => entry !== undefined)
      : [];
    const parsedMetaAnnotations = Array.isArray(meta.last_annotations)
      ? meta.last_annotations.filter((entry) => entry !== undefined)
      : [];
    const syncedAnnRev =
      typeof meta._sync_last_annotations_rev === "number"
        ? meta._sync_last_annotations_rev
        : undefined;
    const lastAnnotations: readonly unknown[] = Object.freeze(
      parsedColAnnotations.length > 0
        ? parsedColAnnotations
        : parsedMetaAnnotations.length > 0 &&
            (syncedAnnRev === undefined || syncedAnnRev === revision)
          ? parsedMetaAnnotations
          : [],
    );

    const botHandleRow = this.db
      .prepare("SELECT handle FROM platform_actors WHERE actor_id = ?")
      .get(row.assigned_bot_actor_id) as { readonly handle: string } | undefined;
    const assignedBotHandle = botHandleRow?.handle ?? null;
    const status: SyncWorkspaceTaskStatus = VALID_TASK_STATUSES.has(
      row.status as SyncWorkspaceTaskStatus,
    )
      ? (row.status as SyncWorkspaceTaskStatus)
      : "delivered";

    const item: SyncTaskItem = Object.freeze({
      task_id: row.task_id,
      title: row.title,
      goal: row.goal,
      status,
      revision,
      summary: row.summary,
      assigned_bot_handle: assignedBotHandle,
      collab_execution_mode: collabExecutionMode,
      artifacts,
      variant_candidates: variantCandidates,
      selected_variant_id: selectedVariantId,
      revision_history: revisionHistory,
      last_annotations: lastAnnotations,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });

    return {
      item,
      assignedBotHandle,
      collabExecutionMode,
      variantCandidates,
      selectedVariantId,
      artifacts,
      revisionHistory,
      lastAnnotations,
    };
  }

  private collectCurrentActorEntities(actorId: string): {
    readonly preferences: {
      readonly item: SyncPreferencesItem;
      readonly hash: string;
    };
    readonly savedNotes: readonly {
      readonly key: string;
      readonly item: SyncSavedNoteItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly retractedSavedNotes: readonly {
      readonly key: string;
      readonly deletedAt: string;
      readonly payloadJson: string;
    }[];
    readonly bookmarks: readonly {
      readonly key: string;
      readonly item: SyncBookmarkItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly customBots: readonly {
      readonly key: string;
      readonly item: SyncCustomBotItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly tasks: readonly {
      readonly key: string;
      readonly item: SyncTaskItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly circles: readonly {
      readonly key: string;
      readonly item: SyncCircleItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly readCursors: readonly {
      readonly key: string;
      readonly item: SyncReadCursorItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly uploads: readonly {
      readonly key: string;
      readonly row: UploadSyncRow;
      readonly hash: string;
      readonly updatedAt: string;
      readonly materialize: () => SyncUploadItem | null;
    }[];
    readonly unreadableUploads: readonly {
      readonly key: string;
      readonly row: UploadSyncRow;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly oversizedUploadIds: readonly string[];
    readonly bookmarkedPosts: readonly {
      readonly key: string;
      readonly item: SyncBookmarkedPostItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly commercialRules: readonly {
      readonly key: string;
      readonly item: SyncCommercialRuleItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly clientAcceptanceSnapshots: readonly {
      readonly key: string;
      readonly item: SyncClientAcceptanceSnapshotItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
  } {
    const actor = this.requireActorRow(actorId);

    // 1. Preferences (hash includes avatar_emoji & avatar_hue; ignores online_state)
    const existingPrefSeq = this.db
      .prepare(
        `SELECT content_hash, updated_at FROM platform_sync_entity_seq
         WHERE actor_id = ? AND entity_kind = 'preferences' AND entity_key = 'self'`,
      )
      .get(actorId) as
      | { readonly content_hash: string; readonly updated_at: string }
      | undefined;
    const prefHash = computePreferencesHash({
      display_name: actor.display_name,
      bio: actor.bio,
      role_title: actor.role_title,
      avatar_emoji: actor.avatar_emoji,
      avatar_hue: actor.avatar_hue,
    });
    const prefUpdatedAt =
      existingPrefSeq && existingPrefSeq.content_hash === prefHash
        ? existingPrefSeq.updated_at
        : actor.updated_at;
    const preferences: SyncPreferencesItem = Object.freeze({
      display_name: actor.display_name,
      bio: actor.bio,
      role_title: actor.role_title,
      avatar_hue: actor.avatar_hue,
      avatar_emoji: actor.avatar_emoji,
      updated_at: prefUpdatedAt,
    });

    // 2. Saved Messages notes (live + retracted for tombstone propagation)
    const allSavedRows = this.db
      .prepare(
        `SELECT m.message_id, m.thread_id, m.seq, m.sender_actor_id,
                m.message_kind, m.body, m.client_message_id, m.retracted_at,
                m.created_at, m.updated_at
         FROM im_messages m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE t.direct_pair_key = ?
         ORDER BY m.seq ASC`,
      )
      .all(`saved::${actorId}`) as unknown as SavedMessageSyncRow[];
    const savedNotes: {
      readonly key: string;
      readonly item: SyncSavedNoteItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    const retractedSavedNotes: {
      readonly key: string;
      readonly deletedAt: string;
      readonly payloadJson: string;
    }[] = [];
    for (const row of allSavedRows) {
      const syncId = computeNativeSavedNoteSyncId(
        row.client_message_id,
        row.message_id,
      );
      if (row.retracted_at !== null) {
        retractedSavedNotes.push({
          key: syncId,
          deletedAt: row.retracted_at,
          payloadJson: JSON.stringify({
            created_at: row.created_at,
            message_kind: row.message_kind === "forward" ? "forward" : "text",
          }),
        });
        continue;
      }
      const contentHash = computeSavedNoteContentHash(row.body);
      const item: SyncSavedNoteItem = Object.freeze({
        client_sync_id: syncId,
        content_hash: contentHash,
        body: row.body,
        message_kind: row.message_kind === "forward" ? "forward" : "text",
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
      savedNotes.push({
        key: syncId,
        item,
        hash: computeSavedNoteEntityHash(item),
        updatedAt: row.updated_at,
      });
    }

    // 2b. Social Bookmarks (materialized + deferred pending-post bookmarks)
    const bookmarkRows = this.db
      .prepare(
        `SELECT b.post_id, b.created_at, a.handle AS author_handle
         FROM social_bookmarks b
         LEFT JOIN social_posts p ON p.post_id = b.post_id
         LEFT JOIN platform_actors a ON a.actor_id = p.author_actor_id
         WHERE b.actor_id = ?
         ORDER BY b.created_at ASC`,
      )
      .all(actorId) as unknown as BookmarkSyncRow[];
    const deferredBookmarkRows = this.db
      .prepare(
        `SELECT actor_id, post_id, created_at, updated_at,
                post_snapshot_json, expected_author_handle
         FROM platform_sync_deferred_bookmarks
         WHERE actor_id = ?
         ORDER BY created_at ASC`,
      )
      .all(actorId) as unknown as DeferredBookmarkSyncRow[];
    const seenBookmarkPostIds = new Set<string>();
    const bookmarks: {
      readonly key: string;
      readonly item: SyncBookmarkItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    for (const row of bookmarkRows) {
      seenBookmarkPostIds.add(row.post_id);
      const authorHandle =
        typeof row.author_handle === "string" &&
        row.author_handle.trim().length > 0
          ? row.author_handle.trim().toLowerCase()
          : undefined;
      const item: SyncBookmarkItem = Object.freeze({
        post_id: row.post_id,
        ...(authorHandle !== undefined ? { author_handle: authorHandle } : {}),
        created_at: row.created_at,
        updated_at: row.created_at,
      });
      bookmarks.push({
        key: row.post_id,
        item,
        hash: computeBookmarkEntityHash(item),
        updatedAt: row.created_at,
      });
    }
    for (const row of deferredBookmarkRows) {
      if (seenBookmarkPostIds.has(row.post_id)) {
        continue;
      }
      seenBookmarkPostIds.add(row.post_id);
      const authorHandle =
        typeof row.expected_author_handle === "string" &&
        row.expected_author_handle.trim().length > 0
          ? row.expected_author_handle.trim().toLowerCase()
          : undefined;
      const item: SyncBookmarkItem = Object.freeze({
        post_id: row.post_id,
        ...(authorHandle !== undefined ? { author_handle: authorHandle } : {}),
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
      bookmarks.push({
        key: row.post_id,
        item,
        hash: computeBookmarkEntityHash(item),
        updatedAt: row.updated_at,
      });
    }

    // 3. Custom Bots + Memory Rules (excluding auto-generated circle stewards & system @guide)
    const botRows = this.db
      .prepare(
        `SELECT * FROM platform_actors
         WHERE kind = 'bot'
           AND owner_actor_id = ?
           AND actor_id != 'act_bot_guide'
           AND COALESCE(connector_id, '') != 'builtin-guide'
           AND COALESCE(bot_template_id, '') != 'tpl_circle_steward'
         ORDER BY created_at ASC`,
      )
      .all(actorId) as unknown as ActorSyncRow[];
    const memStmt = this.db.prepare(
      `SELECT memory_id, bot_actor_id, rule_kind, rule_text, created_at
       FROM platform_bot_memories
       WHERE bot_actor_id = ?
       ORDER BY created_at ASC`,
    );
    const ruleTombStmt = this.db.prepare(
      `SELECT owner_actor_id, bot_handle, rule_key, rule_kind, rule_text, deleted_at
       FROM platform_sync_rule_tombstones
       WHERE owner_actor_id = ? AND bot_handle = ?
       ORDER BY rule_key ASC`,
    );
    const customBots = botRows.map((bot) => {
      const memRows = memStmt.all(bot.actor_id) as unknown as BotMemorySyncRow[];
      const memoryRules: SyncBotMemoryRuleItem[] = memRows
        .filter((m) =>
          VALID_MEMORY_RULE_KINDS.has(m.rule_kind as SyncBotMemoryRuleKind),
        )
        .map((m) =>
          Object.freeze({
            rule_kind: m.rule_kind as SyncBotMemoryRuleKind,
            rule_text: m.rule_text,
            created_at: m.created_at,
          }),
        );
      const ruleTombRows = ruleTombStmt.all(
        actorId,
        bot.handle.toLowerCase(),
      ) as unknown as RuleTombstoneSyncRow[];
      const deletedMemoryRules = normalizeDeletedMemoryRulesForSync(
        ruleTombRows
          .filter((r) =>
            VALID_MEMORY_RULE_KINDS.has(r.rule_kind as SyncBotMemoryRuleKind),
          )
          .map((r) =>
            Object.freeze({
              rule_kind: r.rule_kind as SyncBotMemoryRuleKind,
              rule_text: r.rule_text,
              deleted_at: r.deleted_at,
            }),
          ),
      );
      let effectiveUpdatedAt = bot.updated_at;
      for (const r of memoryRules) {
        if (compareTimestamps(r.created_at, effectiveUpdatedAt) > 0) {
          effectiveUpdatedAt = r.created_at;
        }
      }
      const slashCommands = parseSlashCommandsJson(bot.slash_commands_json);
      const item: SyncCustomBotItem = Object.freeze({
        handle: bot.handle,
        display_name: bot.display_name,
        bio: bot.bio,
        role_title: bot.role_title,
        avatar_emoji: bot.avatar_emoji,
        avatar_hue: bot.avatar_hue,
        system_prompt: bot.system_prompt,
        ask_questions: bot.bot_ask_questions,
        reject_rules: bot.bot_reject_rules,
        slash_commands: slashCommands,
        template_id: bot.bot_template_id ?? null,
        memory_rules: Object.freeze(memoryRules),
        deleted_memory_rules: deletedMemoryRules,
        updated_at: effectiveUpdatedAt,
      });
      return {
        key: bot.handle.toLowerCase(),
        item,
        hash: computeCustomBotEntityHash(item),
        updatedAt: effectiveUpdatedAt,
      };
    });

    // 4. Deliverable Workspace Tasks
    const taskRows = this.db
      .prepare(
        `SELECT task_id, title, goal, requested_by_actor_id, assigned_bot_actor_id,
                status, revision, summary, last_annotations_json,
                deliverable_meta_json, created_at, updated_at
         FROM workspace_tasks
         WHERE requested_by_actor_id = ?
         ORDER BY updated_at ASC`,
      )
      .all(actorId) as unknown as TaskSyncRow[];

    const tasks = taskRows.map((row) => {
      const exported = this.readTaskExportState(row);
      return {
        key: row.task_id,
        item: exported.item,
        hash: computeTaskEntityHash(exported.item),
        updatedAt: row.updated_at,
      };
    });

    // 5. Joined Circles (independent metadata updated_at vs membership member_changed_at,
    //    role/founder identity, and custom steward blacklist)
    const circleRows = this.db
      .prepare(
        `SELECT c.circle_id, c.slug, c.title, c.mineral_tone, c.manifesto,
                c.geo_city, c.domain_tags_json, c.creator_actor_id,
                c.steward_bot_actor_id, c.steward_rules_zh,
                c.steward_blacklist_json, c.steward_custom_blacklist_json,
                c.synced_founder_handle, c.updated_at,
                m.joined_at, m.role AS member_role,
                fa.handle AS founder_handle
         FROM dist_public_circles c
         JOIN dist_circle_members m ON m.circle_id = c.circle_id
         LEFT JOIN platform_actors fa ON fa.actor_id = c.creator_actor_id
         WHERE m.actor_id = ?
         ORDER BY c.updated_at ASC`,
      )
      .all(actorId) as unknown as CircleSyncRow[];
    const circles = circleRows.map((c) => {
      const mineralTone: CircleMineralTone = VALID_MINERAL_TONES.has(
        c.mineral_tone as CircleMineralTone,
      )
        ? (c.mineral_tone as CircleMineralTone)
        : "slate";
      const domainTags = normalizeDomainTags(
        safeJsonParse<string[]>(c.domain_tags_json, []),
      );
      const customBlacklist = resolveCircleCustomBlacklist({
        steward_blacklist_json: c.steward_blacklist_json ?? "[]",
        steward_custom_blacklist_json: c.steward_custom_blacklist_json ?? null,
        steward_rules_zh: c.steward_rules_zh,
      });
      const memberChangedAt = c.joined_at ?? c.updated_at;
      const memberRole: SyncCircleMemberRole =
        c.member_role === "founder" || c.creator_actor_id === actorId
          ? "founder"
          : c.member_role === "steward" || c.member_role === "moderator"
            ? "steward"
            : "member";
      const rawFounderHandle =
        (typeof c.synced_founder_handle === "string" &&
        c.synced_founder_handle.trim().length > 0
          ? c.synced_founder_handle.trim().toLowerCase()
          : null) ??
        (typeof c.founder_handle === "string" &&
        c.founder_handle.trim().length > 0
          ? c.founder_handle.trim().toLowerCase()
          : null);
      const effectiveUpdatedAt =
        compareTimestamps(memberChangedAt, c.updated_at) > 0
          ? memberChangedAt
          : c.updated_at;
      const item: SyncCircleItem = Object.freeze({
        slug: c.slug,
        title: c.title,
        manifesto: c.manifesto,
        steward_rules_zh: c.steward_rules_zh,
        steward_custom_blacklist: customBlacklist,
        mineral_tone: mineralTone,
        geo_city: c.geo_city,
        domain_tags: domainTags,
        joined: true,
        member_changed_at: memberChangedAt,
        member_role: memberRole,
        ...(rawFounderHandle !== null
          ? { founder_handle: rawFounderHandle }
          : {}),
        updated_at: c.updated_at,
      });
      return {
        key: c.slug.toLowerCase(),
        item,
        hash: computeCircleEntityHash(item),
        updatedAt: effectiveUpdatedAt,
      };
    });

    // 6. Read Cursors
    const cursorRows = this.db
      .prepare(
        `SELECT m.thread_id, t.is_saved_messages, m.last_read_seq, t.updated_at
         FROM im_members m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE m.actor_id = ? AND m.last_read_seq > 0
         ORDER BY m.thread_id ASC`,
      )
      .all(actorId) as unknown as ReadCursorSyncRow[];
    const readCursors = cursorRows.map((rc) => {
      const portableThreadId =
        rc.is_saved_messages === 1 ? SAVED_THREAD_CURSOR_ALIAS : rc.thread_id;
      const item: SyncReadCursorItem = Object.freeze({
        thread_id: portableThreadId,
        last_read_seq: rc.last_read_seq,
        updated_at: rc.updated_at,
      });
      return {
        key: portableThreadId,
        item,
        hash: computeReadCursorEntityHash(item.thread_id, item.last_read_seq),
        updatedAt: rc.updated_at,
      };
    });

    // 7. Actor's Own Binary Uploads (content-addressed, <= 2 MiB; track unreadable & oversized explicitly)
    const uploadRows = this.db
      .prepare(
        `SELECT upload_id, uploader_actor_id, thread_id, filename, mime_type,
                byte_length, sha256, is_image, text_excerpt, data_base64,
                storage_mode, blob_relpath, created_at
         FROM platform_uploads
         WHERE uploader_actor_id = ?
           AND byte_length > 0
           AND byte_length <= ?
         ORDER BY created_at ASC`,
      )
      .all(actorId, MAX_SYNC_UPLOAD_BYTES) as unknown as UploadSyncRow[];
    const oversizedUploadRows = this.db
      .prepare(
        `SELECT upload_id
         FROM platform_uploads
         WHERE uploader_actor_id = ?
           AND byte_length > ?
         ORDER BY created_at ASC`,
      )
      .all(actorId, MAX_SYNC_UPLOAD_BYTES) as { readonly upload_id: string }[];
    const oversizedUploadIds = oversizedUploadRows.map((r) => r.upload_id);
    const uploads: {
      readonly key: string;
      readonly row: UploadSyncRow;
      readonly hash: string;
      readonly updatedAt: string;
      readonly materialize: () => SyncUploadItem | null;
    }[] = [];
    const unreadableUploads: {
      readonly key: string;
      readonly row: UploadSyncRow;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    for (const row of uploadRows) {
      const cleanSha = row.sha256.trim().toLowerCase();
      const hash = computeUploadEntityHash({
        upload_id: row.upload_id,
        filename: row.filename,
        mime_type: row.mime_type,
        byte_size: row.byte_length,
        sha256: cleanSha,
        created_at: row.created_at,
      });
      if (!this.hasReadableUploadPayload(row)) {
        unreadableUploads.push({
          key: row.upload_id,
          row,
          hash,
          updatedAt: row.created_at,
        });
        continue;
      }
      uploads.push({
        key: row.upload_id,
        row,
        hash,
        updatedAt: row.created_at,
        materialize: () => {
          const bytes = this.readUploadBytesIfPresent(row);
          if (!bytes) {
            return null;
          }
          return Object.freeze({
            upload_id: row.upload_id,
            filename: row.filename,
            mime_type: row.mime_type,
            byte_size: bytes.byteLength,
            sha256: cleanSha,
            content_base64: bytes.toString("base64"),
            thread_id: row.thread_id ?? null,
            created_at: row.created_at,
          });
        },
      });
    }

    // 8. Existing social_posts referenced by actor's bookmarks (for immediate peer hydration)
    //    plus preserved post snapshots from deferred bookmarks for cross-peer propagation
    const bookmarkedPostRows = this.db
      .prepare(
        `SELECT p.post_id, p.author_actor_id, a.handle AS author_handle,
                a.display_name AS author_display_name,
                e.primary_circle_id AS circle_id,
                p.title, p.body, p.tags_json, p.created_at, p.updated_at
         FROM social_bookmarks b
         JOIN social_posts p ON p.post_id = b.post_id
         JOIN platform_actors a ON a.actor_id = p.author_actor_id
         LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
         WHERE b.actor_id = ?
         ORDER BY b.created_at ASC`,
      )
      .all(actorId) as unknown as BookmarkedPostSyncRow[];
    const seenBookmarkedPostIds = new Set<string>();
    const bookmarkedPosts: {
      readonly key: string;
      readonly item: SyncBookmarkedPostItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    for (const row of bookmarkedPostRows) {
      if (seenBookmarkedPostIds.has(row.post_id)) {
        continue;
      }
      seenBookmarkedPostIds.add(row.post_id);
      const tags = normalizeDomainTags(
        safeJsonParse<string[]>(row.tags_json, []),
      );
      const isOwnPost = row.author_actor_id === actorId;
      const item: SyncBookmarkedPostItem = Object.freeze({
        post_id: row.post_id,
        author_handle: row.author_handle,
        author_display_name: row.author_display_name,
        circle_id: row.circle_id ?? null,
        title: row.title,
        body: row.body,
        tags,
        created_at: row.created_at,
        updated_at: row.updated_at,
        ...(isOwnPost ? { is_own_post: true } : {}),
      });
      bookmarkedPosts.push({
        key: row.post_id,
        item,
        hash: computeBookmarkedPostEntityHash(item),
        updatedAt: row.updated_at,
      });
    }
    for (const defRow of deferredBookmarkRows) {
      if (
        seenBookmarkedPostIds.has(defRow.post_id) ||
        !defRow.post_snapshot_json
      ) {
        continue;
      }
      const parsed = safeJsonParse<Record<string, unknown> | null>(
        defRow.post_snapshot_json,
        null,
      );
      if (
        !parsed ||
        typeof parsed["author_handle"] !== "string" ||
        typeof parsed["body"] !== "string" ||
        parsed["body"].trim().length === 0
      ) {
        continue;
      }
      const authorHandle = normalizeSyncHandle(parsed["author_handle"]);
      if (!authorHandle) {
        continue;
      }
      seenBookmarkedPostIds.add(defRow.post_id);
      const tags = normalizeDomainTags(
        Array.isArray(parsed["tags"])
          ? (parsed["tags"] as unknown[]).filter(
              (t): t is string => typeof t === "string",
            )
          : [],
      );
      const createdAt =
        typeof parsed["created_at"] === "string" &&
        isValidIsoTimestamp(parsed["created_at"])
          ? parsed["created_at"]
          : defRow.created_at;
      const updatedAt =
        typeof parsed["updated_at"] === "string" &&
        isValidIsoTimestamp(parsed["updated_at"])
          ? parsed["updated_at"]
          : defRow.updated_at;
      const item: SyncBookmarkedPostItem = Object.freeze({
        post_id: defRow.post_id,
        author_handle: authorHandle,
        author_display_name:
          typeof parsed["author_display_name"] === "string" &&
          parsed["author_display_name"].trim().length > 0
            ? parsed["author_display_name"].trim().slice(0, 64)
            : authorHandle,
        circle_id:
          typeof parsed["circle_id"] === "string" &&
          parsed["circle_id"].trim().length > 0
            ? parsed["circle_id"].trim()
            : null,
        title:
          typeof parsed["title"] === "string"
            ? parsed["title"].trim().slice(0, 200)
            : "",
        body: parsed["body"].trim().slice(0, 16_000),
        tags,
        created_at: createdAt,
        updated_at: updatedAt,
      });
      bookmarkedPosts.push({
        key: defRow.post_id,
        item,
        hash: computeBookmarkedPostEntityHash(item),
        updatedAt,
      });
    }

    // 9. Sanitized Commercial Contract Rules (strictly `client_contract_clause`, NEVER `internal_guardrail_only` / `min_price_floor`!)
    const commercialRules: {
      readonly key: string;
      readonly item: SyncCommercialRuleItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    const hasCommercialRulesTable =
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'commercial_pricing_rules'",
        )
        .get() !== undefined;
    if (hasCommercialRulesTable) {
      const ruleRows = this.db
        .prepare(
          `SELECT rule_id, category, title, clause_text, enabled, effect_json, updated_at
           FROM commercial_pricing_rules
           WHERE owner_actor_id = ?
             AND visibility = 'client_contract_clause'
             AND category != 'min_price_floor'
           ORDER BY updated_at ASC, rule_id ASC`,
        )
        .all(actorId) as {
        readonly rule_id: string;
        readonly category: string;
        readonly title: string;
        readonly clause_text: string;
        readonly enabled: number;
        readonly effect_json: string;
        readonly updated_at: string;
      }[];
      for (const r of ruleRows) {
        if (
          !VALID_SYNC_COMMERCIAL_RULE_CATEGORIES.has(
            r.category as SyncCommercialRuleItem["category"],
          )
        ) {
          continue;
        }
        const eff = safeJsonParse<Record<string, unknown>>(r.effect_json, {});
        const item: SyncCommercialRuleItem = Object.freeze({
          rule_id: r.rule_id,
          category: r.category as SyncCommercialRuleItem["category"],
          title: r.title,
          clause_text: r.clause_text,
          enabled: r.enabled === 1,
          effect: Object.freeze(eff),
          updated_at: r.updated_at,
        });
        commercialRules.push({
          key: r.rule_id,
          item,
          hash: sha256Hex(canonicalJson(item)),
          updatedAt: r.updated_at,
        });
      }
    }

    // 10. Sanitized Client Acceptance Snapshots (masked signer_contact_masked, zero raw PII)
    const clientAcceptanceSnapshots: {
      readonly key: string;
      readonly item: SyncClientAcceptanceSnapshotItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    const hasClientAcceptanceTable =
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'client_acceptance_events'",
        )
        .get() !== undefined;
    if (hasClientAcceptanceTable) {
      const evCols = new Set(
        (
          this.db
            .prepare("PRAGMA table_info(client_acceptance_events)")
            .all() as { readonly name: string }[]
        ).map((c) => c.name),
      );
      const hasEventLockedMinorCol = evCols.has("locked_total_minor");
      const hasEventLockedCurrencyCol = evCols.has("locked_currency");
      const hasCompRevTable =
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_commercial_compilation_revisions'",
          )
          .get() !== undefined;
      const hasCompTable =
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_commercial_compilations'",
          )
          .get() !== undefined;
      const hasDealLedgerTable =
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'commercial_deal_ledger'",
          )
          .get() !== undefined;

      const evLockedExpr = hasEventLockedMinorCol
        ? "e.locked_total_minor"
        : "NULL";
      const revJoinSql = hasCompRevTable
        ? "LEFT JOIN task_commercial_compilation_revisions r ON r.task_id = e.task_id AND r.revision = e.revision"
        : "";
      const compJoinSql = hasCompTable
        ? "LEFT JOIN task_commercial_compilations c ON c.task_id = e.task_id"
        : "";
      const dealJoinSql = hasDealLedgerTable
        ? "LEFT JOIN commercial_deal_ledger d ON d.proposal_task_id = e.task_id"
        : "";
      const minorSelectSql = [
        evLockedExpr,
        ...(hasCompRevTable ? ["r.quoted_total_minor"] : []),
        ...(hasDealLedgerTable
          ? [
              "CASE WHEN d.locked_accepted_revision = e.revision THEN d.locked_accepted_minor ELSE NULL END",
            ]
          : []),
      ].join(", ");
      const currencySelectSql = [
        ...(hasEventLockedCurrencyCol ? ["e.locked_currency"] : []),
        ...(hasCompRevTable ? ["r.quoted_currency"] : []),
        ...(hasDealLedgerTable
          ? [
              "CASE WHEN d.locked_accepted_revision = e.revision THEN d.locked_accepted_currency ELSE d.quoted_currency END",
            ]
          : []),
        ...(hasCompTable ? ["c.quoted_currency"] : []),
      ];
      const currencyExpr =
        currencySelectSql.length > 0
          ? `COALESCE(${currencySelectSql.join(", ")})`
          : "NULL";

      const evRows = this.db
        .prepare(
          `SELECT e.event_id, e.task_id, e.kind, e.revision, e.content_sha256,
                  e.signer_name, e.signer_org, e.signer_contact, e.receipt_code, e.created_at,
                  COALESCE(${minorSelectSql}) AS snapshot_locked_minor,
                  ${currencyExpr} AS snapshot_currency
           FROM client_acceptance_events e
           ${revJoinSql}
           ${compJoinSql}
           ${dealJoinSql}
           WHERE e.host_actor_id = ?
           ORDER BY e.created_at ASC, e.event_id ASC`,
        )
        .all(actorId) as {
        readonly event_id: string;
        readonly task_id: string;
        readonly kind: "accepted" | "revision_requested";
        readonly revision: number;
        readonly content_sha256: string;
        readonly signer_name: string;
        readonly signer_org: string;
        readonly signer_contact: string;
        readonly receipt_code: string | null;
        readonly created_at: string;
        readonly snapshot_locked_minor: number | null;
        readonly snapshot_currency: string | null;
      }[];
      for (const ev of evRows) {
        const item: SyncClientAcceptanceSnapshotItem = Object.freeze({
          event_id: ev.event_id,
          task_id: ev.task_id,
          kind: ev.kind,
          revision: ev.revision,
          content_sha256: ev.content_sha256,
          signer_name: ev.signer_name,
          signer_org: ev.signer_org,
          signer_contact_masked: maskSyncedSignerContact(ev.signer_contact),
          receipt_code: ev.receipt_code,
          locked_total_minor:
            ev.kind === "accepted" ? (ev.snapshot_locked_minor ?? null) : null,
          currency:
            ev.kind === "accepted"
              ? (ev.snapshot_currency ?? "CNY")
              : null,
          created_at: ev.created_at,
        });
        clientAcceptanceSnapshots.push({
          key: ev.event_id,
          item,
          hash: sha256Hex(canonicalJson(item)),
          updatedAt: ev.created_at,
        });
      }
    }

    return {
      preferences: { item: preferences, hash: prefHash },
      savedNotes,
      retractedSavedNotes,
      bookmarks,
      customBots,
      tasks,
      circles,
      readCursors,
      uploads,
      unreadableUploads,
      oversizedUploadIds,
      bookmarkedPosts,
      commercialRules,
      clientAcceptanceSnapshots,
    };
  }

  /**
   * Computes current entity hashes and tombstones using read-only queries first.
   * Only acquires a `BEGIN IMMEDIATE` write transaction when the actor's baseline
   * is not yet initialized OR one or more entities/tombstones actually changed,
   * keeping `GET /sync/status` and `GET /sync/pull` non-blocking for readers.
   */
  private refreshActorEntitySeqs(actorId: string): {
    readonly entities: ReturnType<
      CloudSyncService["collectCurrentActorEntities"]
    >;
    readonly seqMap: Map<string, SyncEntitySeqRow>;
    readonly tombstoneMap: Map<string, SyncTombstoneRow>;
    readonly actorMaxSeq: number;
  } {
    const entities = this.collectCurrentActorEntities(actorId);
    // A cached legacy tombstone or sequence must not expose a Hub membership
    // even if an old client had used the same slug.
    const managedCircle = this.managedCircleLookup();
    const existingRows = this.db
      .prepare("SELECT * FROM platform_sync_entity_seq WHERE actor_id = ?")
      .all(actorId) as unknown as SyncEntitySeqRow[];
    const seqMap = new Map<string, SyncEntitySeqRow>();
    for (const row of existingRows) {
      if (row.entity_kind === "circle" && managedCircle.get(row.entity_key, row.entity_key)) continue;
      seqMap.set(`${row.entity_kind}::${row.entity_key}`, row);
    }

    const existingTombstones = this.db
      .prepare("SELECT * FROM platform_sync_tombstones WHERE actor_id = ?")
      .all(actorId) as unknown as SyncTombstoneRow[];
    const tombstoneMap = new Map<string, SyncTombstoneRow>();
    for (const row of existingTombstones) {
      if (row.entity_kind === "circle" && managedCircle.get(row.entity_key, row.entity_key)) continue;
      tombstoneMap.set(`${row.entity_kind}::${row.entity_key}`, row);
    }

    const liveKeys = new Set<string>();

    interface PendingSeqUpsert {
      readonly entityKind: string;
      readonly entityKey: string;
      readonly contentHash: string;
      readonly updatedAt: string;
      readonly tombstone?: {
        readonly entityKind: string;
        readonly deletedAt: string;
        readonly payloadJson: string;
      };
    }

    const pendingUpserts: PendingSeqUpsert[] = [];
    const pendingTombstoneDeletes: {
      readonly entityKind: string;
      readonly entityKey: string;
    }[] = [];

    const checkLive = (
      entityKind: string,
      entityKey: string,
      contentHash: string,
      updatedAt: string,
      tombstoneEntityKind?: string,
      bumpOnNewerTimestamp = false,
    ): void => {
      const mapKey = `${entityKind}::${entityKey}`;
      liveKeys.add(mapKey);
      const tombKind = tombstoneEntityKind ?? entityKind;
      const tombMapKey = `${tombKind}::${entityKey}`;
      const hadTombstone =
        tombstoneMap.has(tombMapKey) ||
        (tombKind !== entityKind && tombstoneMap.has(mapKey));
      if (tombstoneMap.has(tombMapKey)) {
        pendingTombstoneDeletes.push({ entityKind: tombKind, entityKey });
      }
      if (tombKind !== entityKind && tombstoneMap.has(mapKey)) {
        pendingTombstoneDeletes.push({ entityKind, entityKey });
      }
      const existing = seqMap.get(mapKey);
      const timestampAdvanced =
        bumpOnNewerTimestamp &&
        existing !== undefined &&
        compareTimestamps(updatedAt, existing.updated_at) > 0;
      if (
        !existing ||
        existing.content_hash !== contentHash ||
        hadTombstone ||
        timestampAdvanced
      ) {
        pendingUpserts.push({
          entityKind,
          entityKey,
          contentHash,
          updatedAt,
        });
      }
    };

    checkLive(
      "preferences",
      "self",
      entities.preferences.hash,
      entities.preferences.item.updated_at,
    );
    for (const n of entities.savedNotes) {
      checkLive("saved_note", n.key, n.hash, n.updatedAt);
    }
    for (const bp of entities.bookmarkedPosts) {
      checkLive("bookmarked_post", bp.key, bp.hash, bp.updatedAt);
    }
    for (const bm of entities.bookmarks) {
      checkLive("bookmark", bm.key, bm.hash, bm.updatedAt);
    }
    for (const b of entities.customBots) {
      checkLive("custom_bot", b.key, b.hash, b.updatedAt, undefined, true);
    }
    for (const t of entities.tasks) {
      checkLive("task", t.key, t.hash, t.updatedAt, "workspace_task");
    }
    for (const c of entities.circles) {
      checkLive("circle", c.key, c.hash, c.updatedAt);
    }
    for (const r of entities.readCursors) {
      checkLive("read_cursor", r.key, r.hash, r.updatedAt);
    }
    for (const u of entities.uploads) {
      checkLive("upload", u.key, u.hash, u.updatedAt);
    }
    for (const u of entities.unreadableUploads) {
      checkLive("upload", u.key, u.hash, u.updatedAt);
    }
    for (const cr of entities.commercialRules) {
      checkLive("commercial_rule", cr.key, cr.hash, cr.updatedAt);
    }
    for (const cas of entities.clientAcceptanceSnapshots) {
      checkLive("client_acceptance", cas.key, cas.hash, cas.updatedAt);
    }

    // Track locally retracted saved notes & deleted entities into persistent tombstones
    const scheduledTombstoneKeys = new Set<string>();
    const scheduleTombstone = (
      entityKind:
        | "saved_note"
        | "bookmark"
        | "circle"
        | "custom_bot"
        | "workspace_task",
      entityKey: string,
      deletedAt: string,
      payloadJson: string,
    ): void => {
      const seqEntityKind =
        entityKind === "workspace_task" ? "task" : entityKind;
      const liveMapKey = `${seqEntityKind}::${entityKey}`;
      const tombMapKey = `${entityKind}::${entityKey}`;
      if (liveKeys.has(liveMapKey) || scheduledTombstoneKeys.has(tombMapKey)) {
        return;
      }
      const existingTomb = tombstoneMap.get(tombMapKey);
      const effectiveDeletedAt =
        existingTomb &&
        compareTimestamps(existingTomb.deleted_at, deletedAt) > 0
          ? existingTomb.deleted_at
          : deletedAt;
      const stubTombstone: SyncTombstoneRow = {
        actor_id: actorId,
        entity_kind: entityKind,
        entity_key: entityKey,
        deleted_at: effectiveDeletedAt,
        sync_seq: existingTomb?.sync_seq ?? 0,
        payload_json: payloadJson || existingTomb?.payload_json || "{}",
      };
      const tombHash =
        entityKind === "saved_note"
          ? computeSavedNoteEntityHash(
              this.buildSavedNoteTombstoneItem(stubTombstone),
            )
          : entityKind === "bookmark"
            ? computeBookmarkEntityHash(
                this.buildBookmarkTombstoneItem(stubTombstone),
              )
            : entityKind === "custom_bot"
              ? computeCustomBotEntityHash(
                  this.buildCustomBotTombstoneItem(stubTombstone),
                )
              : entityKind === "workspace_task"
                ? computeTaskEntityHash(
                    this.buildTaskTombstoneItem(stubTombstone),
                  )
                : computeCircleEntityHash(
                    this.buildCircleTombstoneItem(stubTombstone),
                  );
      const existingSeq = seqMap.get(liveMapKey);
      const needsTombstoneWrite =
        !existingTomb ||
        existingTomb.sync_seq <= 0 ||
        compareTimestamps(effectiveDeletedAt, existingTomb.deleted_at) > 0;
      const needsSeqWrite =
        !existingSeq || existingSeq.content_hash !== tombHash;

      if (needsTombstoneWrite || needsSeqWrite) {
        scheduledTombstoneKeys.add(tombMapKey);
        pendingUpserts.push({
          entityKind: seqEntityKind,
          entityKey,
          contentHash: tombHash,
          updatedAt: effectiveDeletedAt,
          tombstone: {
            entityKind,
            deletedAt: effectiveDeletedAt,
            payloadJson: stubTombstone.payload_json,
          },
        });
      }
    };

    for (const ret of entities.retractedSavedNotes) {
      scheduleTombstone(
        "saved_note",
        ret.key,
        ret.deletedAt,
        ret.payloadJson,
      );
    }

    for (const tomb of tombstoneMap.values()) {
      if (
        tomb.entity_kind === "saved_note" ||
        tomb.entity_kind === "bookmark" ||
        tomb.entity_kind === "circle" ||
        tomb.entity_kind === "custom_bot" ||
        tomb.entity_kind === "workspace_task"
      ) {
        scheduleTombstone(
          tomb.entity_kind,
          tomb.entity_key,
          tomb.deleted_at,
          tomb.payload_json,
        );
      }
    }

    // Fallback detection if any previously synced deletable entity vanished without trigger
    const fallbackNowIso = new Date().toISOString();
    for (const row of seqMap.values()) {
      if (
        row.entity_kind !== "saved_note" &&
        row.entity_kind !== "bookmark" &&
        row.entity_kind !== "circle" &&
        row.entity_kind !== "custom_bot" &&
        row.entity_kind !== "task"
      ) {
        continue;
      }
      const mapKey = `${row.entity_kind}::${row.entity_key}`;
      const tombKind =
        row.entity_kind === "task" ? "workspace_task" : row.entity_kind;
      if (
        liveKeys.has(mapKey) ||
        tombstoneMap.has(`${tombKind}::${row.entity_key}`)
      ) {
        continue;
      }
      scheduleTombstone(
        tombKind,
        row.entity_key,
        fallbackNowIso,
        "{}",
      );
    }

    if (pendingUpserts.length > 0 || pendingTombstoneDeletes.length > 0) {
      this.runInTransaction(() => {
        const deleteTombStmt = this.db.prepare(
          `DELETE FROM platform_sync_tombstones
           WHERE actor_id = ? AND entity_kind = ? AND entity_key = ?`,
        );
        for (const del of pendingTombstoneDeletes) {
          deleteTombStmt.run(actorId, del.entityKind, del.entityKey);
          tombstoneMap.delete(`${del.entityKind}::${del.entityKey}`);
        }

        const upsertSeqStmt = this.db.prepare(
          `INSERT INTO platform_sync_entity_seq (
             actor_id, entity_kind, entity_key, content_hash, sync_seq, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
             content_hash = excluded.content_hash,
             sync_seq = excluded.sync_seq,
             updated_at = excluded.updated_at`,
        );
        const upsertTombStmt = this.db.prepare(
          `INSERT INTO platform_sync_tombstones (
             actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
             deleted_at = excluded.deleted_at,
             sync_seq = excluded.sync_seq,
             payload_json = excluded.payload_json`,
        );

        for (const item of pendingUpserts) {
          const mapKey = `${item.entityKind}::${item.entityKey}`;
          const seq = this.nextGlobalSeq();
          upsertSeqStmt.run(
            actorId,
            item.entityKind,
            item.entityKey,
            item.contentHash,
            seq,
            item.updatedAt,
          );
          seqMap.set(mapKey, {
            actor_id: actorId,
            entity_kind: item.entityKind,
            entity_key: item.entityKey,
            content_hash: item.contentHash,
            sync_seq: seq,
            updated_at: item.updatedAt,
          });
          if (item.tombstone) {
            const tombKind = item.tombstone.entityKind;
            const tombMapKey = `${tombKind}::${item.entityKey}`;
            upsertTombStmt.run(
              actorId,
              tombKind,
              item.entityKey,
              item.tombstone.deletedAt,
              seq,
              item.tombstone.payloadJson,
            );
            tombstoneMap.set(tombMapKey, {
              actor_id: actorId,
              entity_kind: tombKind,
              entity_key: item.entityKey,
              deleted_at: item.tombstone.deletedAt,
              sync_seq: seq,
              payload_json: item.tombstone.payloadJson,
            });
          }
        }
      });
    }

    let actorMaxSeq = 0;
    for (const row of seqMap.values()) {
      if (row.sync_seq > actorMaxSeq) {
        actorMaxSeq = row.sync_seq;
      }
    }
    for (const row of tombstoneMap.values()) {
      if (row.sync_seq > actorMaxSeq) {
        actorMaxSeq = row.sync_seq;
      }
    }
    return { entities, seqMap, tombstoneMap, actorMaxSeq };
  }

  getStatus(actorId: string): SyncStatusView {
    const actor = this.requireActorRow(actorId);
    const { entities, actorMaxSeq } = this.refreshActorEntitySeqs(actorId);
    const oversizedIds = entities.oversizedUploadIds;
    return Object.freeze({
      deployment_mode: this.host.deploymentMode,
      server_instance_id: this.serverInstanceId,
      latest_sync_seq: actorMaxSeq,
      actor_handle: actor.handle,
      upstream: this.readUpstreamState(actorId),
      counts: this.computeActorCounts(actorId),
      skipped_oversized_uploads_count: oversizedIds.length,
      ...(oversizedIds.length > 0
        ? { skipped_oversized_upload_ids: Object.freeze([...oversizedIds]) }
        : {}),
    });
  }

  pullDelta(
    actorId: string,
    sinceSeqRaw = 0,
    limitRaw = 200,
  ): SyncPullResponse {
    this.requireActorRow(actorId);
    const fromSeq =
      Number.isInteger(sinceSeqRaw) && sinceSeqRaw >= 0 ? sinceSeqRaw : 0;
    const limit = Math.min(
      Math.max(Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : 200, 1),
      500,
    );

    const { entities, seqMap, tombstoneMap, actorMaxSeq } =
      this.refreshActorEntitySeqs(actorId);

    type TaggedDelta =
      | {
          readonly kind: "preferences";
          readonly seq: number;
          readonly item: SyncPreferencesItem;
        }
      | {
          readonly kind: "saved_note";
          readonly seq: number;
          readonly item: SyncSavedNoteItem;
        }
      | {
          readonly kind: "bookmark";
          readonly seq: number;
          readonly item: SyncBookmarkItem;
        }
      | {
          readonly kind: "custom_bot";
          readonly seq: number;
          readonly item: SyncCustomBotItem;
        }
      | {
          readonly kind: "task";
          readonly seq: number;
          readonly item: SyncTaskItem;
        }
      | {
          readonly kind: "circle";
          readonly seq: number;
          readonly item: SyncCircleItem;
        }
      | {
          readonly kind: "read_cursor";
          readonly seq: number;
          readonly item: SyncReadCursorItem;
        }
      | {
          readonly kind: "upload";
          readonly seq: number;
          readonly item: SyncUploadItem;
        }
      | {
          readonly kind: "bookmarked_post";
          readonly seq: number;
          readonly item: SyncBookmarkedPostItem;
        }
      | {
          readonly kind: "commercial_rule";
          readonly seq: number;
          readonly item: SyncCommercialRuleItem;
        }
      | {
          readonly kind: "client_acceptance";
          readonly seq: number;
          readonly item: SyncClientAcceptanceSnapshotItem;
        };

    const deltas: TaggedDelta[] = [];
    const liveSavedKeys = new Set<string>();
    const liveBookmarkKeys = new Set<string>();
    const liveCustomBotKeys = new Set<string>();
    const liveTaskKeys = new Set<string>();
    const liveCircleKeys = new Set<string>();

    const prefSeq = seqMap.get("preferences::self")?.sync_seq ?? 0;
    if (prefSeq > fromSeq) {
      deltas.push({
        kind: "preferences",
        seq: prefSeq,
        item: entities.preferences.item,
      });
    }
    for (const n of entities.savedNotes) {
      liveSavedKeys.add(n.key);
      const seq = seqMap.get(`saved_note::${n.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "saved_note", seq, item: n.item });
      }
    }
    for (const bp of entities.bookmarkedPosts) {
      const seq = seqMap.get(`bookmarked_post::${bp.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "bookmarked_post", seq, item: bp.item });
      }
    }
    for (const cr of entities.commercialRules) {
      const seq = seqMap.get(`commercial_rule::${cr.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "commercial_rule", seq, item: cr.item });
      }
    }
    for (const cas of entities.clientAcceptanceSnapshots) {
      const seq = seqMap.get(`client_acceptance::${cas.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "client_acceptance", seq, item: cas.item });
      }
    }
    for (const bm of entities.bookmarks) {
      liveBookmarkKeys.add(bm.key);
      const seq = seqMap.get(`bookmark::${bm.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "bookmark", seq, item: bm.item });
      }
    }
    for (const b of entities.customBots) {
      liveCustomBotKeys.add(b.key);
      const seq = seqMap.get(`custom_bot::${b.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "custom_bot", seq, item: b.item });
      }
    }
    for (const t of entities.tasks) {
      liveTaskKeys.add(t.key);
      const seq = seqMap.get(`task::${t.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "task", seq, item: t.item });
      }
    }
    for (const c of entities.circles) {
      liveCircleKeys.add(c.key);
      const seq = seqMap.get(`circle::${c.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "circle", seq, item: c.item });
      }
    }
    for (const r of entities.readCursors) {
      const seq = seqMap.get(`read_cursor::${r.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "read_cursor", seq, item: r.item });
      }
    }
    let minUnreadableSeq: number | null = null;
    const unreadableUploadIds: string[] = [];
    for (const u of entities.unreadableUploads) {
      const seq = seqMap.get(`upload::${u.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        unreadableUploadIds.push(u.key);
        if (minUnreadableSeq === null || seq < minUnreadableSeq) {
          minUnreadableSeq = seq;
        }
      }
    }
    for (const u of entities.uploads) {
      const seq = seqMap.get(`upload::${u.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        const materialized = u.materialize();
        if (materialized) {
          deltas.push({ kind: "upload", seq, item: materialized });
        } else {
          unreadableUploadIds.push(u.key);
          if (minUnreadableSeq === null || seq < minUnreadableSeq) {
            minUnreadableSeq = seq;
          }
        }
      }
    }

    // Expose tombstones / deletions (deleted: true or joined: false)
    for (const tomb of tombstoneMap.values()) {
      const seqEntityKind =
        tomb.entity_kind === "workspace_task" ? "task" : tomb.entity_kind;
      const seq = Math.max(
        tomb.sync_seq,
        seqMap.get(`${seqEntityKind}::${tomb.entity_key}`)?.sync_seq ?? 0,
      );
      if (seq <= fromSeq) {
        continue;
      }
      if (tomb.entity_kind === "saved_note" && !liveSavedKeys.has(tomb.entity_key)) {
        deltas.push({
          kind: "saved_note",
          seq,
          item: this.buildSavedNoteTombstoneItem(tomb),
        });
      } else if (
        tomb.entity_kind === "bookmark" &&
        !liveBookmarkKeys.has(tomb.entity_key)
      ) {
        deltas.push({
          kind: "bookmark",
          seq,
          item: this.buildBookmarkTombstoneItem(tomb),
        });
      } else if (
        tomb.entity_kind === "custom_bot" &&
        !liveCustomBotKeys.has(tomb.entity_key)
      ) {
        deltas.push({
          kind: "custom_bot",
          seq,
          item: this.buildCustomBotTombstoneItem(tomb),
        });
      } else if (
        tomb.entity_kind === "workspace_task" &&
        !liveTaskKeys.has(tomb.entity_key)
      ) {
        deltas.push({
          kind: "task",
          seq,
          item: this.buildTaskTombstoneItem(tomb),
        });
      } else if (
        tomb.entity_kind === "circle" &&
        !liveCircleKeys.has(tomb.entity_key)
      ) {
        deltas.push({
          kind: "circle",
          seq,
          item: this.buildCircleTombstoneItem(tomb),
        });
      }
    }

    const deliverableDeltas =
      minUnreadableSeq !== null
        ? deltas.filter((d) => d.seq < minUnreadableSeq)
        : deltas;
    deliverableDeltas.sort((a, b) => a.seq - b.seq);
    const hasMore = deliverableDeltas.length > limit;
    const page = hasMore
      ? deliverableDeltas.slice(0, limit)
      : deliverableDeltas;

    let preferences: SyncPreferencesItem | null = null;
    const savedNotes: SyncSavedNoteItem[] = [];
    const bookmarks: SyncBookmarkItem[] = [];
    const customBots: SyncCustomBotItem[] = [];
    const tasks: SyncTaskItem[] = [];
    const circles: SyncCircleItem[] = [];
    const readCursors: SyncReadCursorItem[] = [];
    const uploads: SyncUploadItem[] = [];
    const bookmarkedPosts: SyncBookmarkedPostItem[] = [];
    const commercialRules: SyncCommercialRuleItem[] = [];
    const clientAcceptanceSnapshots: SyncClientAcceptanceSnapshotItem[] = [];

    for (const entry of page) {
      switch (entry.kind) {
        case "preferences":
          preferences = entry.item;
          break;
        case "saved_note":
          savedNotes.push(entry.item);
          break;
        case "bookmark":
          bookmarks.push(entry.item);
          break;
        case "custom_bot":
          customBots.push(entry.item);
          break;
        case "task":
          tasks.push(entry.item);
          break;
        case "circle":
          circles.push(entry.item);
          break;
        case "read_cursor":
          readCursors.push(entry.item);
          break;
        case "upload":
          uploads.push(entry.item);
          break;
        case "bookmarked_post":
          bookmarkedPosts.push(entry.item);
          break;
        case "commercial_rule":
          commercialRules.push(entry.item);
          break;
        case "client_acceptance":
          clientAcceptanceSnapshots.push(entry.item);
          break;
      }
    }

    const pageMaxSeq =
      page.length > 0 ? (page[page.length - 1]?.seq ?? fromSeq) : fromSeq;
    const latestSeq =
      minUnreadableSeq !== null
        ? Math.max(fromSeq, Math.min(pageMaxSeq, minUnreadableSeq - 1))
        : hasMore
          ? pageMaxSeq
          : Math.max(fromSeq, actorMaxSeq);
    const oversizedIds = entities.oversizedUploadIds;

    return Object.freeze({
      server_instance_id: this.serverInstanceId,
      from_seq: fromSeq,
      latest_seq: latestSeq,
      has_more: hasMore,
      skipped_oversized_uploads_count: oversizedIds.length,
      ...(oversizedIds.length > 0
        ? { skipped_oversized_upload_ids: Object.freeze([...oversizedIds]) }
        : {}),
      unreadable_uploads_count: unreadableUploadIds.length,
      ...(unreadableUploadIds.length > 0
        ? { unreadable_upload_ids: Object.freeze([...unreadableUploadIds]) }
        : {}),
      bundle: Object.freeze({
        preferences,
        saved_notes: Object.freeze(savedNotes),
        bookmarks: Object.freeze(bookmarks),
        custom_bots: Object.freeze(customBots),
        tasks: Object.freeze(tasks),
        circles: Object.freeze(circles),
        read_cursors: Object.freeze(readCursors),
        uploads: Object.freeze(uploads),
        bookmarked_posts: Object.freeze(bookmarkedPosts),
        ...(commercialRules.length > 0
          ? { commercial_rules: Object.freeze(commercialRules) }
          : {}),
        ...(clientAcceptanceSnapshots.length > 0
          ? {
              client_acceptance_snapshots: Object.freeze(
                clientAcceptanceSnapshots,
              ),
            }
          : {}),
      }) as SyncDeltaBundle,
    });
  }

  private resolveOptionalNamedTaskBotActorId(
    actorId: string,
    assignedBotHandle: string | null | undefined,
  ): string | null {
    const normalized = assignedBotHandle
      ? normalizeSyncHandle(assignedBotHandle)
      : null;
    if (!normalized) {
      return null;
    }
    const ownBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE LOWER(handle) = LOWER(?) AND kind = 'bot' AND owner_actor_id = ?`,
      )
      .get(normalized, actorId) as { readonly actor_id: string } | undefined;
    if (ownBot) return ownBot.actor_id;

    // Never assign a synced task to another user's private Bot!
    const sharedOrOwnNamedBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE LOWER(handle) = LOWER(?)
           AND kind = 'bot'
           AND (owner_actor_id IS NULL OR owner_actor_id = ?)`,
      )
      .get(normalized, actorId) as { readonly actor_id: string } | undefined;
    return sharedOrOwnNamedBot?.actor_id ?? null;
  }

  private resolveTaskBotActorId(
    actorId: string,
    assignedBotHandle: string | null | undefined,
  ): string {
    const namedMatch = this.resolveOptionalNamedTaskBotActorId(
      actorId,
      assignedBotHandle,
    );
    if (namedMatch !== null) {
      return namedMatch;
    }

    const firstOwnBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE kind = 'bot' AND owner_actor_id = ?
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(actorId) as { readonly actor_id: string } | undefined;
    if (firstOwnBot) return firstOwnBot.actor_id;

    // Fallback only to system/shared bots (owner_actor_id IS NULL), never another user's private Bot
    const sharedBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE kind = 'bot' AND (owner_actor_id IS NULL OR owner_actor_id = ?)
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(actorId) as { readonly actor_id: string } | undefined;
    if (sharedBot) return sharedBot.actor_id;

    return actorId;
  }

  private deleteCustomBotActorSafely(
    botActorId: string,
    ownerActorId: string,
    effectiveDeletedAt?: string,
  ): void {
    const nowIso = new Date().toISOString();
    const botRow = this.db
      .prepare(
        `SELECT actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
                bio, role_title, is_demo_account, bot_engine, oar_runtime_family,
                connector_id, cloud_provider_id, cloud_model, default_permission_profile,
                slash_commands_json, bot_template_id, bot_ask_questions, bot_reject_rules,
                created_at
         FROM platform_actors
         WHERE actor_id = ?`,
      )
      .get(botActorId) as
      | {
          readonly actor_id: string;
          readonly handle: string;
          readonly display_name: string;
          readonly kind: "bot" | "human";
          readonly avatar_hue: number;
          readonly avatar_emoji: string;
          readonly bio: string;
          readonly role_title: string;
          readonly is_demo_account: number;
          readonly bot_engine: string | null;
          readonly oar_runtime_family: string | null;
          readonly connector_id: string | null;
          readonly cloud_provider_id: string | null;
          readonly cloud_model: string | null;
          readonly default_permission_profile: string | null;
          readonly slash_commands_json: string;
          readonly bot_template_id: string | null;
          readonly bot_ask_questions: string;
          readonly bot_reject_rules: string;
          readonly created_at: string;
        }
      | undefined;
    const ownerRow = this.db
      .prepare("SELECT handle FROM platform_actors WHERE actor_id = ?")
      .get(ownerActorId) as { readonly handle: string } | undefined;
    const deletedBotSnapshotJson = botRow
      ? JSON.stringify({
          actor_id: botRow.actor_id,
          handle: botRow.handle,
          display_name: botRow.display_name,
          kind: "bot",
          avatar_hue: botRow.avatar_hue,
          avatar_emoji: botRow.avatar_emoji,
          bio: botRow.bio,
          role_title: botRow.role_title,
          online_state: "offline",
          is_demo_account: botRow.is_demo_account === 1,
          owner_handle: ownerRow?.handle ?? null,
          bot_engine: botRow.bot_engine ?? "builtin",
          oar_runtime_family: botRow.oar_runtime_family,
          connector_id: botRow.connector_id,
          cloud_provider_id: botRow.cloud_provider_id,
          cloud_model: botRow.cloud_model,
          default_permission_profile:
            botRow.default_permission_profile ?? "read_only_probe",
          slash_commands: parseSlashCommandsJson(botRow.slash_commands_json),
          bot_template_id: botRow.bot_template_id,
          bot_ask_questions: botRow.bot_ask_questions,
          bot_reject_rules: botRow.bot_reject_rules,
          gatekeeper: {
            enabled: false,
            bot_handle: null,
            welcome_tip: "",
            rules: "",
          },
          followers_count: 0,
          following_count: 0,
          posts_count: 0,
          created_at: botRow.created_at,
        })
      : null;

    const systemBotRow = this.db
      .prepare(
        "SELECT actor_id FROM platform_actors WHERE handle = 'screening_helper' AND kind = 'bot' LIMIT 1",
      )
      .get() as { readonly actor_id: string } | undefined;
    const fallbackMessageSenderId =
      systemBotRow && systemBotRow.actor_id !== botActorId
        ? systemBotRow.actor_id
        : ownerActorId;

    this.db
      .prepare(
        "UPDATE platform_actors SET gatekeeper_bot_actor_id = NULL, gatekeeper_enabled = 0, updated_at = ? WHERE gatekeeper_bot_actor_id = ?",
      )
      .run(nowIso, botActorId);
    this.db
      .prepare(
        "UPDATE platform_actors SET owner_actor_id = NULL WHERE owner_actor_id = ?",
      )
      .run(botActorId);
    this.db
      .prepare(
        "UPDATE social_posts SET screening_bot_actor_id = NULL WHERE screening_bot_actor_id = ?",
      )
      .run(botActorId);
    this.db
      .prepare(
        `DELETE FROM workspace_artifacts
         WHERE task_id IN (
           SELECT task_id FROM workspace_tasks
           WHERE assigned_bot_actor_id = ? OR requested_by_actor_id = ?
         )`,
      )
      .run(botActorId, botActorId);
    this.db
      .prepare(
        `UPDATE workspace_task_reviews
         SET reviewer_snapshot_json = COALESCE(reviewer_snapshot_json, ?),
             reviewer_bot_actor_id = NULL
         WHERE reviewer_bot_actor_id = ?
           AND task_id NOT IN (
             SELECT task_id FROM workspace_tasks
             WHERE assigned_bot_actor_id = ? OR requested_by_actor_id = ?
           )`,
      )
      .run(deletedBotSnapshotJson, botActorId, botActorId, botActorId);
    this.db
      .prepare(
        `DELETE FROM workspace_task_reviews
         WHERE task_id IN (
           SELECT task_id FROM workspace_tasks
           WHERE assigned_bot_actor_id = ? OR requested_by_actor_id = ?
         )`,
      )
      .run(botActorId, botActorId);
    this.db
      .prepare(
        "DELETE FROM workspace_tasks WHERE assigned_bot_actor_id = ? OR requested_by_actor_id = ?",
      )
      .run(botActorId, botActorId);
    this.db
      .prepare("DELETE FROM runner_bot_jobs WHERE bot_actor_id = ?")
      .run(botActorId);
    // Preserve historical screening sessions & stop auto-screening on unfinished ones (`r05_b` #3)
    this.db
      .prepare(
        `UPDATE im_threads
         SET bot_mode = 'mention_only', updated_at = ?
         WHERE thread_id IN (
           SELECT thread_id FROM screening_sessions WHERE assistant_bot_actor_id = ?
         )`,
      )
      .run(nowIso, botActorId);
    this.db
      .prepare(
        `UPDATE screening_sessions
         SET assistant_bot_snapshot_json = COALESCE(assistant_bot_snapshot_json, ?),
             assistant_bot_actor_id = NULL,
             auto_screening_active = 0,
             status_label_zh = CASE
               WHEN status = 'collecting' THEN '助理已停用（初筛已停止）'
               ELSE status_label_zh
             END,
             updated_at = ?
         WHERE assistant_bot_actor_id = ?`,
      )
      .run(deletedBotSnapshotJson, nowIso, botActorId);
    this.db
      .prepare("DELETE FROM platform_camp_harvests WHERE bot_actor_id = ?")
      .run(botActorId);
    this.db
      .prepare(
        `UPDATE im_messages
         SET sender_snapshot_json = COALESCE(sender_snapshot_json, ?),
             sender_actor_id = ?,
             client_message_id = NULL
         WHERE sender_actor_id = ?`,
      )
      .run(deletedBotSnapshotJson, fallbackMessageSenderId, botActorId);
    this.db
      .prepare(
        "UPDATE im_threads SET created_by_actor_id = ? WHERE created_by_actor_id = ?",
      )
      .run(ownerActorId, botActorId);
    this.db
      .prepare(
        "UPDATE social_posts SET author_actor_id = ? WHERE author_actor_id = ?",
      )
      .run(ownerActorId, botActorId);
    this.db
      .prepare(
        "UPDATE social_comments SET author_actor_id = ? WHERE author_actor_id = ?",
      )
      .run(ownerActorId, botActorId);
    this.db
      .prepare(
        "UPDATE platform_uploads SET uploader_actor_id = ? WHERE uploader_actor_id = ?",
      )
      .run(ownerActorId, botActorId);
    this.db
      .prepare(
        "UPDATE dist_circles SET steward_bot_actor_id = NULL WHERE steward_bot_actor_id = ?",
      )
      .run(botActorId);
    const existingBotMemories = this.db
      .prepare(
        `SELECT rule_kind, rule_text, created_at
         FROM platform_bot_memories
         WHERE bot_actor_id = ?`,
      )
      .all(botActorId) as {
      readonly rule_kind: string;
      readonly rule_text: string;
      readonly created_at: string;
    }[];
    const botHandleLower = botRow?.handle.trim().toLowerCase() ?? null;
    const prevRuleTombDeletedAt = new Map<string, string>();
    if (botHandleLower !== null && existingBotMemories.length > 0) {
      const prevRows = this.db
        .prepare(
          `SELECT rule_key, deleted_at
           FROM platform_sync_rule_tombstones
           WHERE owner_actor_id = ? AND bot_handle = ?`,
        )
        .all(ownerActorId, botHandleLower) as {
        readonly rule_key: string;
        readonly deleted_at: string;
      }[];
      for (const r of prevRows) {
        prevRuleTombDeletedAt.set(r.rule_key, r.deleted_at);
      }
    }

    this.db
      .prepare("DELETE FROM platform_actors WHERE actor_id = ?")
      .run(botActorId);

    // If deleting due to a synced tombstone with explicit deleted_at, preserve exact
    // tombstone timestamp on rule tombstones so late arrival does not inflate them past newer rules!
    if (
      effectiveDeletedAt !== undefined &&
      botHandleLower !== null &&
      existingBotMemories.length > 0
    ) {
      const canonicalDelete = toCanonicalIso(effectiveDeletedAt);
      const setRuleTombStmt = this.db.prepare(
        `INSERT INTO platform_sync_rule_tombstones (
           owner_actor_id, bot_handle, rule_key, rule_kind, rule_text, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_actor_id, bot_handle, rule_key) DO UPDATE SET
           rule_kind = excluded.rule_kind,
           rule_text = excluded.rule_text,
           deleted_at = excluded.deleted_at`,
      );
      for (const mem of existingBotMemories) {
        const trimmedText = mem.rule_text.trim();
        const ruleKey = `${mem.rule_kind}::${trimmedText}`;
        const prevTs = prevRuleTombDeletedAt.get(ruleKey);
        let targetTs = canonicalDelete;
        if (prevTs && compareTimestamps(prevTs, targetTs) > 0) {
          targetTs = prevTs;
        }
        if (compareTimestamps(mem.created_at, targetTs) >= 0) {
          const createdMs = parseTimestampMs(mem.created_at);
          targetTs = new Date(createdMs + 1).toISOString();
        }
        setRuleTombStmt.run(
          ownerActorId,
          botHandleLower,
          ruleKey,
          mem.rule_kind,
          trimmedText,
          targetTs,
        );
      }
    }
  }

  private applyBundleInCurrentTransaction(
    actorId: string,
    bundle: ExtendedSyncDeltaBundle,
  ): {
    readonly appliedCount: number;
    readonly appliedEntityVersions: Map<string, string>;
  } {
    let appliedCount = 0;
    const appliedEntityVersions = new Map<string, string>();
    {
      const upsertSeqStmt = this.db.prepare(
        `INSERT INTO platform_sync_entity_seq (
           actor_id, entity_kind, entity_key, content_hash, sync_seq, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
           content_hash = excluded.content_hash,
           sync_seq = excluded.sync_seq,
           updated_at = excluded.updated_at`,
      );
      const upsertTombstoneStmt = this.db.prepare(
        `INSERT INTO platform_sync_tombstones (
           actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
           deleted_at = excluded.deleted_at,
           sync_seq = excluded.sync_seq,
           payload_json = excluded.payload_json`,
      );
      const deleteTombstoneStmt = this.db.prepare(
        `DELETE FROM platform_sync_tombstones
         WHERE actor_id = ? AND entity_kind = ? AND entity_key = ?`,
      );
      const findTombstoneStmt = this.db.prepare(
        `SELECT actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
         FROM platform_sync_tombstones
         WHERE actor_id = ? AND entity_kind = ? AND entity_key = ?`,
      );

      const recordAppliedEntity = (
        entityKind: string,
        entityKey: string,
        contentHash: string,
        updatedAt: string,
        suppressEcho = true,
      ): number => {
        const seq = this.nextGlobalSeq();
        upsertSeqStmt.run(
          actorId,
          entityKind,
          entityKey,
          contentHash,
          seq,
          updatedAt,
        );
        if (suppressEcho) {
          appliedEntityVersions.set(
            `${entityKind}::${entityKey}`,
            `${contentHash}::${updatedAt}`,
          );
        }
        return seq;
      };

      const recordAppliedTombstone = (
        entityKind: string,
        entityKey: string,
        deletedAt: string,
        payloadJson: string,
        tombstoneHash: string,
        seqEntityKind?: string,
      ): number => {
        const seq = this.nextGlobalSeq();
        const seqKind = seqEntityKind ?? entityKind;
        upsertTombstoneStmt.run(
          actorId,
          entityKind,
          entityKey,
          deletedAt,
          seq,
          payloadJson,
        );
        upsertSeqStmt.run(
          actorId,
          seqKind,
          entityKey,
          tombstoneHash,
          seq,
          deletedAt,
        );
        appliedEntityVersions.set(
          `${seqKind}::${entityKey}`,
          `${tombstoneHash}::${deletedAt}`,
        );
        return seq;
      };

      // 1. Preferences (LWW on numeric epoch-ms updated_at; includes avatar_emoji & avatar_hue)
      if (bundle.preferences !== null) {
        const pref = bundle.preferences;
        const localActor = this.requireActorRow(actorId);
        const prefSeqRow = this.db
          .prepare(
            `SELECT content_hash, updated_at FROM platform_sync_entity_seq
             WHERE actor_id = ? AND entity_kind = 'preferences' AND entity_key = 'self'`,
          )
          .get(actorId) as
          | { readonly content_hash: string; readonly updated_at: string }
          | undefined;
        const localPrefHash = computePreferencesHash({
          display_name: localActor.display_name,
          bio: localActor.bio,
          role_title: localActor.role_title,
          avatar_emoji: localActor.avatar_emoji,
          avatar_hue: localActor.avatar_hue,
        });
        const localPrefUpdatedAt =
          prefSeqRow && prefSeqRow.content_hash === localPrefHash
            ? prefSeqRow.updated_at
            : localActor.updated_at;

        const nextAvatarEmoji =
          pref.avatar_emoji !== undefined && pref.avatar_emoji.length > 0
            ? pref.avatar_emoji
            : localActor.avatar_emoji;
        const nextAvatarHue =
          pref.avatar_hue !== undefined ? pref.avatar_hue : localActor.avatar_hue;
        const incomingPrefHash = computePreferencesHash({
          display_name: pref.display_name,
          bio: pref.bio,
          role_title: pref.role_title,
          avatar_emoji: nextAvatarEmoji,
          avatar_hue: nextAvatarHue,
        });

        const differs =
          localActor.display_name !== pref.display_name ||
          localActor.bio !== pref.bio ||
          localActor.role_title !== pref.role_title ||
          localActor.avatar_emoji !== nextAvatarEmoji ||
          localActor.avatar_hue !== nextAvatarHue;

        if (
          differs &&
          compareTimestamps(
            pref.updated_at,
            localPrefUpdatedAt,
            incomingPrefHash,
            localPrefHash,
          ) > 0
        ) {
          this.db
            .prepare(
              `UPDATE platform_actors
               SET display_name = ?, bio = ?, role_title = ?,
                   avatar_emoji = ?, avatar_hue = ?, updated_at = ?
               WHERE actor_id = ?`,
            )
            .run(
              pref.display_name,
              pref.bio,
              pref.role_title,
              nextAvatarEmoji,
              nextAvatarHue,
              pref.updated_at,
              actorId,
            );
          recordAppliedEntity(
            "preferences",
            "self",
            incomingPrefHash,
            pref.updated_at,
          );
          appliedCount += 1;
        }
      }

      // 2. Custom Bots (applied BEFORE tasks so synced tasks can bind to synced bots!)
      //    Supports bot deletion tombstones, slash_commands/template_id sync, and per-rule
      //    tombstone CRDT (`deleted_memory_rules` + Observed-Remove / LWW-Element-Set) so
      //    editing `bio` offline at T3 > T2 wins `bio` WITHOUT resurrecting a rule deleted at
      //    T2 > T1, while re-adding the rule at T4 > T2 succeeds!
      const selectRuleTombsStmt = this.db.prepare(
        `SELECT owner_actor_id, bot_handle, rule_key, rule_kind, rule_text, deleted_at
         FROM platform_sync_rule_tombstones
         WHERE owner_actor_id = ? AND bot_handle = ?`,
      );
      const upsertRuleTombStmt = this.db.prepare(
        `INSERT INTO platform_sync_rule_tombstones (
           owner_actor_id, bot_handle, rule_key, rule_kind, rule_text, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_actor_id, bot_handle, rule_key) DO UPDATE SET
           rule_kind = excluded.rule_kind,
           rule_text = excluded.rule_text,
           deleted_at = excluded.deleted_at`,
      );
      const insertMemStmt = this.db.prepare(
        `INSERT OR IGNORE INTO platform_bot_memories (
           memory_id, bot_actor_id, owner_actor_id, rule_kind, rule_text, normalized_rule_text, source_session_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      );

      for (const bot of bundle.custom_bots) {
        const handleKey = bot.handle.toLowerCase();
        const existingTombstone = findTombstoneStmt.get(
          actorId,
          "custom_bot",
          handleKey,
        ) as unknown as SyncTombstoneRow | undefined;
        const existing = this.db
          .prepare("SELECT * FROM platform_actors WHERE LOWER(handle) = LOWER(?)")
          .get(bot.handle) as unknown as ActorSyncRow | undefined;

        if (bot.deleted === true) {
          const incomingDeletedAt = bot.deleted_at ?? bot.updated_at;
          const payloadJson = JSON.stringify({
            handle: existing?.handle ?? bot.handle,
            display_name: existing?.display_name ?? bot.display_name,
          });
          const tombstoneItem: SyncCustomBotItem = Object.freeze({
            handle: existing?.handle ?? bot.handle,
            display_name: existing?.display_name ?? bot.display_name,
            bio: "",
            role_title: "",
            avatar_emoji: "🤖",
            avatar_hue: 210,
            system_prompt: "",
            ask_questions: "",
            reject_rules: "",
            slash_commands: Object.freeze([]),
            template_id: null,
            memory_rules: Object.freeze([]),
            deleted_memory_rules: Object.freeze([]),
            updated_at: incomingDeletedAt,
            deleted: true,
            deleted_at: incomingDeletedAt,
          });
          const tombstoneHash = computeCustomBotEntityHash(tombstoneItem);

          if (
            existing &&
            existing.kind === "bot" &&
            existing.owner_actor_id === actorId &&
            existing.actor_id !== "act_bot_guide" &&
            existing.bot_template_id !== "tpl_circle_steward"
          ) {
            const existingMemMax = this.db
              .prepare(
                "SELECT MAX(created_at) AS max_ts FROM platform_bot_memories WHERE bot_actor_id = ?",
              )
              .get(existing.actor_id) as
              | { readonly max_ts: string | null }
              | undefined;
            const existingEffectiveUpdatedAt =
              existingMemMax?.max_ts &&
              compareTimestamps(existingMemMax.max_ts, existing.updated_at) > 0
                ? existingMemMax.max_ts
                : existing.updated_at;
            if (
              compareTimestamps(incomingDeletedAt, existingEffectiveUpdatedAt) <
              0
            ) {
              continue;
            }
            this.deleteCustomBotActorSafely(
              existing.actor_id,
              actorId,
              incomingDeletedAt,
            );
            recordAppliedTombstone(
              "custom_bot",
              handleKey,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          } else if (
            !existingTombstone ||
            compareTimestamps(incomingDeletedAt, existingTombstone.deleted_at) >
              0
          ) {
            recordAppliedTombstone(
              "custom_bot",
              handleKey,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          }
          continue;
        }

        // Prevent pre-delete cached bundles from resurrecting deleted bots
        if (
          existingTombstone &&
          compareTimestamps(bot.updated_at, existingTombstone.deleted_at) <= 0
        ) {
          continue;
        }

        if (existingTombstone) {
          deleteTombstoneStmt.run(actorId, "custom_bot", handleKey);
        }

        let targetBotActorId: string | null = null;
        let botMutated = false;

        if (!existing) {
          targetBotActorId = this.host.createSyncedBot({
            ownerActorId: actorId,
            item: bot,
          });
          if (bot.slash_commands !== undefined || bot.template_id !== undefined) {
            const currentRow = this.db
              .prepare(
                "SELECT slash_commands_json, bot_template_id FROM platform_actors WHERE actor_id = ?",
              )
              .get(targetBotActorId) as
              | {
                  readonly slash_commands_json: string;
                  readonly bot_template_id: string | null;
                }
              | undefined;
            const nextSlashJson =
              bot.slash_commands !== undefined
                ? JSON.stringify(normalizeSlashCommands(bot.slash_commands))
                : (currentRow?.slash_commands_json ?? "[]");
            const nextTemplateId =
              bot.template_id !== undefined
                ? bot.template_id
                : (currentRow?.bot_template_id ?? null);
            this.db
              .prepare(
                "UPDATE platform_actors SET slash_commands_json = ?, bot_template_id = ? WHERE actor_id = ?",
              )
              .run(nextSlashJson, nextTemplateId, targetBotActorId);
          }

          // Merge any existing + incoming per-rule tombstones (LWW on deleted_at)
          const existingRuleTombRows = selectRuleTombsStmt.all(
            actorId,
            handleKey,
          ) as unknown as RuleTombstoneSyncRow[];
          const mergedTombs = new Map<string, SyncDeletedBotMemoryRuleItem>();
          for (const row of existingRuleTombRows) {
            if (
              VALID_MEMORY_RULE_KINDS.has(row.rule_kind as SyncBotMemoryRuleKind)
            ) {
              mergedTombs.set(row.rule_key, {
                rule_kind: row.rule_kind as SyncBotMemoryRuleKind,
                rule_text: row.rule_text.trim(),
                deleted_at: row.deleted_at,
              });
            }
          }
          for (const delRule of normalizeDeletedMemoryRulesForSync(
            bot.deleted_memory_rules,
          )) {
            const key = `${delRule.rule_kind}::${delRule.rule_text.trim()}`;
            const prev = mergedTombs.get(key);
            if (
              !prev ||
              compareTimestamps(delRule.deleted_at, prev.deleted_at) > 0
            ) {
              mergedTombs.set(key, delRule);
            }
          }
          for (const [key, tomb] of mergedTombs.entries()) {
            upsertRuleTombStmt.run(
              actorId,
              handleKey,
              key,
              tomb.rule_kind,
              tomb.rule_text,
              tomb.deleted_at,
            );
          }

          // Deduplicate and filter incoming memory_rules against merged per-rule tombstones
          const candidateRules = new Map<string, SyncBotMemoryRuleItem>();
          for (const rule of bot.memory_rules) {
            const text = rule.rule_text.trim();
            const key = `${rule.rule_kind}::${text}`;
            const prev = candidateRules.get(key);
            if (!prev || compareTimestamps(rule.created_at, prev.created_at) > 0) {
              candidateRules.set(key, {
                rule_kind: rule.rule_kind,
                rule_text: text,
                created_at: rule.created_at,
              });
            }
          }
          for (const [key, rule] of candidateRules.entries()) {
            const tomb = mergedTombs.get(key);
            if (tomb && compareTimestamps(tomb.deleted_at, rule.created_at) >= 0) {
              continue;
            }
            insertMemStmt.run(
              `mem_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
              targetBotActorId,
              actorId,
              rule.rule_kind,
              rule.rule_text,
              normalizeSyncRuleTextForDedup(rule.rule_text),
              rule.created_at,
            );
          }
          // Preserve exact incoming updated_at (so memory insert trigger doesn't inflate timestamp)
          this.db
            .prepare("UPDATE platform_actors SET updated_at = ? WHERE actor_id = ?")
            .run(bot.updated_at, targetBotActorId);
          botMutated = true;
        } else if (
          existing.kind === "bot" &&
          existing.owner_actor_id === actorId
        ) {
          targetBotActorId = existing.actor_id;
          const existingRuleRows = this.db
            .prepare(
              `SELECT memory_id, bot_actor_id, rule_kind, rule_text, created_at
               FROM platform_bot_memories
               WHERE bot_actor_id = ?
               ORDER BY created_at ASC`,
            )
            .all(existing.actor_id) as unknown as BotMemorySyncRow[];
          const existingRuleTombRows = selectRuleTombsStmt.all(
            actorId,
            handleKey,
          ) as unknown as RuleTombstoneSyncRow[];

          // Step A: Merge per-rule tombstones FIRST (LWW on deleted_at), regardless of scalar updated_at
          const localTombMap = new Map<string, SyncDeletedBotMemoryRuleItem>();
          const mergedTombs = new Map<string, SyncDeletedBotMemoryRuleItem>();
          for (const row of existingRuleTombRows) {
            if (
              VALID_MEMORY_RULE_KINDS.has(row.rule_kind as SyncBotMemoryRuleKind)
            ) {
              const entry: SyncDeletedBotMemoryRuleItem = {
                rule_kind: row.rule_kind as SyncBotMemoryRuleKind,
                rule_text: row.rule_text.trim(),
                deleted_at: row.deleted_at,
              };
              localTombMap.set(row.rule_key, entry);
              mergedTombs.set(row.rule_key, entry);
            }
          }
          let tombstonesChanged = false;
          for (const delRule of normalizeDeletedMemoryRulesForSync(
            bot.deleted_memory_rules,
          )) {
            const key = `${delRule.rule_kind}::${delRule.rule_text.trim()}`;
            const prev = mergedTombs.get(key);
            if (
              !prev ||
              compareTimestamps(delRule.deleted_at, prev.deleted_at) > 0
            ) {
              mergedTombs.set(key, delRule);
              tombstonesChanged = true;
            }
          }

          // Step B: Union local + incoming memory_rules (keeping max created_at per rule_key)
          // and filter out any rule whose merged tombstone has deleted_at >= rule.created_at!
          const localRulesByKey = new Map<string, BotMemorySyncRow[]>();
          const candidateRules = new Map<string, SyncBotMemoryRuleItem>();
          for (const row of existingRuleRows) {
            if (
              !VALID_MEMORY_RULE_KINDS.has(row.rule_kind as SyncBotMemoryRuleKind)
            ) {
              continue;
            }
            const text = row.rule_text.trim();
            const key = `${row.rule_kind}::${text}`;
            let list = localRulesByKey.get(key);
            if (!list) {
              list = [];
              localRulesByKey.set(key, list);
            }
            list.push(row);
            const prev = candidateRules.get(key);
            if (!prev || compareTimestamps(row.created_at, prev.created_at) > 0) {
              candidateRules.set(key, {
                rule_kind: row.rule_kind as SyncBotMemoryRuleKind,
                rule_text: text,
                created_at: row.created_at,
              });
            }
          }
          for (const rule of bot.memory_rules) {
            const text = rule.rule_text.trim();
            const key = `${rule.rule_kind}::${text}`;
            const prev = candidateRules.get(key);
            if (!prev || compareTimestamps(rule.created_at, prev.created_at) > 0) {
              candidateRules.set(key, {
                rule_kind: rule.rule_kind,
                rule_text: text,
                created_at: rule.created_at,
              });
            }
          }

          const finalRules = new Map<string, SyncBotMemoryRuleItem>();
          for (const [key, rule] of candidateRules.entries()) {
            const tomb = mergedTombs.get(key);
            if (tomb && compareTimestamps(tomb.deleted_at, rule.created_at) >= 0) {
              continue;
            }
            finalRules.set(key, rule);
          }

          let rulesChanged = false;
          for (const [key, rows] of localRulesByKey.entries()) {
            const desired = finalRules.get(key);
            const firstRow = rows[0];
            if (!desired || !firstRow || rows.length > 1) {
              rulesChanged = true;
              break;
            }
            if (compareTimestamps(desired.created_at, firstRow.created_at) > 0) {
              rulesChanged = true;
              break;
            }
          }
          if (!rulesChanged) {
            for (const key of finalRules.keys()) {
              if (!localRulesByKey.has(key)) {
                rulesChanged = true;
                break;
              }
            }
          }

          // Step C: Scalar bot metadata LWW (bio, display_name, prompt, slash_commands, etc.)
          const existingSlash = parseSlashCommandsJson(
            existing.slash_commands_json,
          );
          const nextSlash =
            bot.slash_commands !== undefined
              ? normalizeSlashCommands(bot.slash_commands)
              : existingSlash;
          const nextTemplateId =
            bot.template_id !== undefined
              ? bot.template_id
              : (existing.bot_template_id ?? null);

          const slashDiffers =
            canonicalJson(existingSlash) !== canonicalJson(nextSlash);
          const fieldsDiffer =
            existing.display_name !== bot.display_name ||
            existing.bio !== bot.bio ||
            existing.role_title !== bot.role_title ||
            existing.avatar_emoji !== bot.avatar_emoji ||
            existing.avatar_hue !== bot.avatar_hue ||
            existing.system_prompt !== bot.system_prompt ||
            existing.bot_ask_questions !== bot.ask_questions ||
            existing.bot_reject_rules !== bot.reject_rules ||
            slashDiffers ||
            (existing.bot_template_id ?? null) !== nextTemplateId;

          const existingScalarHash = sha256Hex(
            canonicalJson({
              display_name: existing.display_name,
              bio: existing.bio,
              role_title: existing.role_title,
              avatar_emoji: existing.avatar_emoji,
              avatar_hue: existing.avatar_hue,
              system_prompt: existing.system_prompt,
              ask_questions: existing.bot_ask_questions,
              reject_rules: existing.bot_reject_rules,
              slash_commands: existingSlash,
              template_id: existing.bot_template_id ?? null,
            }),
          );
          const incomingScalarHash = sha256Hex(
            canonicalJson({
              display_name: bot.display_name,
              bio: bot.bio,
              role_title: bot.role_title,
              avatar_emoji: bot.avatar_emoji,
              avatar_hue: bot.avatar_hue,
              system_prompt: bot.system_prompt,
              ask_questions: bot.ask_questions,
              reject_rules: bot.reject_rules,
              slash_commands: nextSlash,
              template_id: nextTemplateId,
            }),
          );

          let scalarMutated = false;
          let nextScalarUpdatedAt = existing.updated_at;
          if (
            fieldsDiffer &&
            compareTimestamps(
              bot.updated_at,
              existing.updated_at,
              incomingScalarHash,
              existingScalarHash,
            ) > 0
          ) {
            this.db
              .prepare(
                `UPDATE platform_actors
                 SET display_name = ?, bio = ?, role_title = ?,
                     avatar_emoji = ?, avatar_hue = ?, system_prompt = ?,
                     bot_ask_questions = ?, bot_reject_rules = ?,
                     slash_commands_json = ?, bot_template_id = ?, updated_at = ?
                 WHERE actor_id = ?`,
              )
              .run(
                bot.display_name,
                bot.bio,
                bot.role_title,
                bot.avatar_emoji,
                bot.avatar_hue,
                bot.system_prompt,
                bot.ask_questions,
                bot.reject_rules,
                JSON.stringify(nextSlash),
                nextTemplateId,
                bot.updated_at,
                existing.actor_id,
              );
            nextScalarUpdatedAt = bot.updated_at;
            scalarMutated = true;
          } else if (
            !fieldsDiffer &&
            compareTimestamps(bot.updated_at, existing.updated_at) > 0
          ) {
            // Recreated bot with identical scalar fields: persist strictly newer updated_at
            // so a late-arriving older tombstone cannot delete the recreated bot!
            this.db
              .prepare(
                "UPDATE platform_actors SET updated_at = ? WHERE actor_id = ?",
              )
              .run(bot.updated_at, existing.actor_id);
            nextScalarUpdatedAt = bot.updated_at;
            scalarMutated = true;
          }

          // Step D: Apply per-rule diffs WITHOUT deleting live rules (so DELETE trigger
          // never invents bogus tombstones for surviving rules!), then write exact merged
          // tombstone timestamps and restore exact scalar updated_at!
          if (rulesChanged) {
            const deleteMemByIdStmt = this.db.prepare(
              "DELETE FROM platform_bot_memories WHERE memory_id = ?",
            );
            const updateMemCreatedAtStmt = this.db.prepare(
              "UPDATE platform_bot_memories SET created_at = ? WHERE memory_id = ?",
            );
            for (const [key, rows] of localRulesByKey.entries()) {
              const desired = finalRules.get(key);
              const keepRow = rows[0];
              if (!desired || !keepRow) {
                for (const row of rows) {
                  deleteMemByIdStmt.run(row.memory_id);
                }
              } else {
                for (let idx = 1; idx < rows.length; idx += 1) {
                  const extraRow = rows[idx];
                  if (extraRow) {
                    deleteMemByIdStmt.run(extraRow.memory_id);
                  }
                }
                if (
                  compareTimestamps(desired.created_at, keepRow.created_at) > 0
                ) {
                  updateMemCreatedAtStmt.run(desired.created_at, keepRow.memory_id);
                }
              }
            }
            for (const [key, desired] of finalRules.entries()) {
              if (!localRulesByKey.has(key)) {
                insertMemStmt.run(
                  `mem_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
                  existing.actor_id,
                  actorId,
                  desired.rule_kind,
                  desired.rule_text,
                  normalizeSyncRuleTextForDedup(desired.rule_text),
                  desired.created_at,
                );
              }
            }
          }

          if (tombstonesChanged || rulesChanged) {
            for (const [key, tomb] of mergedTombs.entries()) {
              upsertRuleTombStmt.run(
                actorId,
                handleKey,
                key,
                tomb.rule_kind,
                tomb.rule_text,
                tomb.deleted_at,
              );
            }
            // Restore exact winning scalar updated_at after memory triggers ran
            this.db
              .prepare(
                "UPDATE platform_actors SET updated_at = ? WHERE actor_id = ?",
              )
              .run(nextScalarUpdatedAt, existing.actor_id);
          }

          if (scalarMutated || rulesChanged || tombstonesChanged) {
            botMutated = true;
          }
        }

        if (botMutated && targetBotActorId !== null) {
          const persistedBot = this.db
            .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
            .get(targetBotActorId) as unknown as ActorSyncRow | undefined;
          if (persistedBot) {
            const memRows = this.db
              .prepare(
                `SELECT memory_id, bot_actor_id, rule_kind, rule_text, created_at
                 FROM platform_bot_memories
                 WHERE bot_actor_id = ?
                 ORDER BY created_at ASC`,
              )
              .all(persistedBot.actor_id) as unknown as BotMemorySyncRow[];
            const memItems: SyncBotMemoryRuleItem[] = memRows
              .filter((m) =>
                VALID_MEMORY_RULE_KINDS.has(
                  m.rule_kind as SyncBotMemoryRuleKind,
                ),
              )
              .map((m) =>
                Object.freeze({
                  rule_kind: m.rule_kind as SyncBotMemoryRuleKind,
                  rule_text: m.rule_text,
                  created_at: m.created_at,
                }),
              );
            const tombRows = selectRuleTombsStmt.all(
              actorId,
              persistedBot.handle.toLowerCase(),
            ) as unknown as RuleTombstoneSyncRow[];
            const deletedMemItems = normalizeDeletedMemoryRulesForSync(
              tombRows
                .filter((r) =>
                  VALID_MEMORY_RULE_KINDS.has(
                    r.rule_kind as SyncBotMemoryRuleKind,
                  ),
                )
                .map((r) =>
                  Object.freeze({
                    rule_kind: r.rule_kind as SyncBotMemoryRuleKind,
                    rule_text: r.rule_text,
                    deleted_at: r.deleted_at,
                  }),
                ),
            );
            let effectiveUpdatedAt = persistedBot.updated_at;
            for (const r of memItems) {
              if (compareTimestamps(r.created_at, effectiveUpdatedAt) > 0) {
                effectiveUpdatedAt = r.created_at;
              }
            }
            const persistedItem: SyncCustomBotItem = Object.freeze({
              handle: persistedBot.handle,
              display_name: persistedBot.display_name,
              bio: persistedBot.bio,
              role_title: persistedBot.role_title,
              avatar_emoji: persistedBot.avatar_emoji,
              avatar_hue: persistedBot.avatar_hue,
              system_prompt: persistedBot.system_prompt,
              ask_questions: persistedBot.bot_ask_questions,
              reject_rules: persistedBot.bot_reject_rules,
              slash_commands: parseSlashCommandsJson(
                persistedBot.slash_commands_json,
              ),
              template_id: persistedBot.bot_template_id ?? null,
              memory_rules: Object.freeze(memItems),
              deleted_memory_rules: deletedMemItems,
              updated_at: effectiveUpdatedAt,
            });
            const persistedHash = computeCustomBotEntityHash(persistedItem);
            const incomingHash = computeCustomBotEntityHash(bot);
            const matchesIncomingExactly =
              persistedHash === incomingHash &&
              effectiveUpdatedAt === bot.updated_at;
            recordAppliedEntity(
              "custom_bot",
              persistedBot.handle.toLowerCase(),
              persistedHash,
              effectiveUpdatedAt,
              matchesIncomingExactly,
            );
          }
          appliedCount += 1;
        }
      }

      // 3. Autonomous Circles (order-independent membership timestamps, role/founder
      //    preservation, LWW metadata & steward custom blacklist + derived merge)
      const localActorForCircles = this.requireActorRow(actorId);
      const buildPersistedCircleSyncItem = (
        row: CircleSyncRow,
      ): { readonly item: SyncCircleItem; readonly effectiveUpdatedAt: string } => {
        const mineralTone: CircleMineralTone = VALID_MINERAL_TONES.has(
          row.mineral_tone as CircleMineralTone,
        )
          ? (row.mineral_tone as CircleMineralTone)
          : "slate";
        const customBlacklist = resolveCircleCustomBlacklist({
          steward_blacklist_json: row.steward_blacklist_json ?? "[]",
          steward_custom_blacklist_json:
            row.steward_custom_blacklist_json ?? null,
          steward_rules_zh: row.steward_rules_zh,
        });
        const memberChangedAt = row.joined_at ?? row.updated_at;
        const memberRole: SyncCircleMemberRole =
          row.member_role === "founder" || row.creator_actor_id === actorId
            ? "founder"
            : row.member_role === "steward" || row.member_role === "moderator"
              ? "steward"
              : "member";
        const founderHandle =
          (typeof row.synced_founder_handle === "string" &&
          row.synced_founder_handle.trim().length > 0
            ? row.synced_founder_handle.trim().toLowerCase()
            : null) ??
          (typeof row.founder_handle === "string" &&
          row.founder_handle.trim().length > 0
            ? row.founder_handle.trim().toLowerCase()
            : null);
        const effectiveUpdatedAt =
          compareTimestamps(memberChangedAt, row.updated_at) > 0
            ? memberChangedAt
            : row.updated_at;
        const item: SyncCircleItem = Object.freeze({
          slug: row.slug,
          title: row.title,
          manifesto: row.manifesto,
          steward_rules_zh: row.steward_rules_zh,
          steward_custom_blacklist: customBlacklist,
          mineral_tone: mineralTone,
          geo_city: row.geo_city,
          domain_tags: normalizeDomainTags(
            safeJsonParse<string[]>(row.domain_tags_json, []),
          ),
          joined: true,
          member_changed_at: memberChangedAt,
          member_role: memberRole,
          ...(founderHandle !== null ? { founder_handle: founderHandle } : {}),
          updated_at: row.updated_at,
        });
        return { item, effectiveUpdatedAt };
      };

      // Hub membership is server-authoritative. Imported legacy metadata,
      // roles, tombstones and snapshots must not modify or expose it.
      const managedCircle = this.managedCircleLookup();
      for (const circle of bundle.circles) {
        if (managedCircle.get(circle.slug, circle.slug)) continue;
        const slugKey = circle.slug.toLowerCase();
        const existingTombstone = findTombstoneStmt.get(
          actorId,
          "circle",
          slugKey,
        ) as unknown as SyncTombstoneRow | undefined;
        const existing = this.db
          .prepare("SELECT * FROM dist_circles WHERE LOWER(slug) = LOWER(?)")
          .get(circle.slug) as unknown as CircleSyncRow | undefined;

        const isLeaveOrDelete =
          circle.joined === false || circle.deleted === true;

        if (isLeaveOrDelete) {
          const effectiveDeletedAt = toCanonicalIso(
            circle.deleted_at ?? circle.member_changed_at ?? circle.updated_at,
          );
          const payloadJson = JSON.stringify({
            slug: existing?.slug ?? circle.slug,
            title: existing?.title ?? circle.title,
            manifesto: existing?.manifesto ?? circle.manifesto,
            steward_rules_zh:
              existing?.steward_rules_zh ?? circle.steward_rules_zh,
            mineral_tone: existing?.mineral_tone ?? circle.mineral_tone,
            geo_city: existing?.geo_city ?? circle.geo_city,
          });
          const tombstoneItem: SyncCircleItem = Object.freeze({
            slug: existing?.slug ?? circle.slug,
            title: existing?.title ?? circle.title,
            manifesto: existing?.manifesto ?? circle.manifesto,
            steward_rules_zh:
              existing?.steward_rules_zh ?? circle.steward_rules_zh,
            mineral_tone: circle.mineral_tone,
            geo_city: existing?.geo_city ?? circle.geo_city,
            joined: false,
            member_changed_at: effectiveDeletedAt,
            deleted: true,
            deleted_at: effectiveDeletedAt,
            updated_at: effectiveDeletedAt,
          });
          const tombstoneHash = computeCircleEntityHash(tombstoneItem);

          const memberRow = existing
            ? (this.db
                .prepare(
                  "SELECT role, joined_at FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
                )
                .get(existing.circle_id, actorId) as
                | { readonly role: string; readonly joined_at: string }
                | undefined)
            : undefined;

          if (existing && memberRow) {
            if (compareTimestamps(effectiveDeletedAt, memberRow.joined_at) < 0) {
              continue;
            }
            this.db
              .prepare(
                "DELETE FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
              )
              .run(existing.circle_id, actorId);
            const cntRow = this.db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM dist_circle_members WHERE circle_id = ?",
              )
              .get(existing.circle_id) as { readonly cnt: number };
            // Do NOT overwrite dist_circles.updated_at on member leave — metadata
            // LWW and membership LWW are strictly independent!
            this.db
              .prepare(
                "UPDATE dist_circles SET member_count = ? WHERE circle_id = ?",
              )
              .run(Math.max(1, cntRow.cnt), existing.circle_id);
            recordAppliedTombstone(
              "circle",
              slugKey,
              effectiveDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          } else if (
            !existingTombstone ||
            compareTimestamps(effectiveDeletedAt, existingTombstone.deleted_at) >
              0
          ) {
            recordAppliedTombstone(
              "circle",
              slugKey,
              effectiveDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          }
          continue;
        }

        // Adjudicate joined vs left strictly by membership timestamp (`member_changed_at`),
        // independently of circle metadata `updated_at`!
        const incomingMemberChangedAt = toCanonicalIso(
          circle.member_changed_at ?? circle.updated_at,
        );
        const incomingMetadataUpdatedAt = toCanonicalIso(circle.updated_at);

        if (
          existingTombstone &&
          compareTimestamps(
            incomingMemberChangedAt,
            existingTombstone.deleted_at,
          ) <= 0
        ) {
          continue;
        }

        if (existingTombstone) {
          deleteTombstoneStmt.run(actorId, "circle", slugKey);
        }

        if (!existing) {
          const isSyncingActorFounder =
            circle.member_role === "founder"
              ? true
              : circle.member_role === "member" ||
                  circle.member_role === "steward"
                ? false
                : circle.founder_handle !== undefined
                  ? circle.founder_handle.toLowerCase() ===
                    localActorForCircles.handle.toLowerCase()
                  : true;
          const desiredMemberRole: CircleMemberRole = isSyncingActorFounder
            ? "founder"
            : circle.member_role === "steward"
              ? "steward"
              : "member";

          let targetCreatorActorId = actorId;
          let useStewardAsCreator = false;
          if (!isSyncingActorFounder) {
            const matchedFounder = circle.founder_handle
              ? (this.db
                  .prepare(
                    "SELECT actor_id FROM platform_actors WHERE LOWER(handle) = LOWER(?) AND actor_id != ? LIMIT 1",
                  )
                  .get(circle.founder_handle, actorId) as
                  | { readonly actor_id: string }
                  | undefined)
              : undefined;
            if (matchedFounder) {
              targetCreatorActorId = matchedFounder.actor_id;
            } else {
              useStewardAsCreator = true;
            }
          }

          this.host.createSyncedCircle({
            creatorActorId: targetCreatorActorId,
            item: {
              ...circle,
              updated_at: incomingMetadataUpdatedAt,
            },
            memberActorId: actorId,
            memberRole: desiredMemberRole,
            memberJoinedAt: incomingMemberChangedAt,
            useStewardAsCreator,
          });

          if (useStewardAsCreator && circle.founder_handle) {
            this.db
              .prepare(
                "UPDATE dist_circles SET synced_founder_handle = ? WHERE LOWER(slug) = LOWER(?)",
              )
              .run(circle.founder_handle.toLowerCase(), circle.slug);
          }

          const createdRow = this.db
            .prepare(
              `SELECT c.*, m.joined_at, m.role AS member_role, fa.handle AS founder_handle
               FROM dist_circles c
               JOIN dist_circle_members m ON m.circle_id = c.circle_id
               LEFT JOIN platform_actors fa ON fa.actor_id = c.creator_actor_id
               WHERE LOWER(c.slug) = LOWER(?) AND m.actor_id = ?`,
            )
            .get(circle.slug, actorId) as unknown as CircleSyncRow | undefined;
          if (createdRow) {
            const persisted = buildPersistedCircleSyncItem(createdRow);
            recordAppliedEntity(
              "circle",
              slugKey,
              computeCircleEntityHash(persisted.item),
              persisted.effectiveUpdatedAt,
            );
          }
          appliedCount += 1;
          continue;
        }

        let circleMutated = false;
        const memberRow = this.db
          .prepare(
            "SELECT role, joined_at FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
          )
          .get(existing.circle_id, actorId) as
          | { readonly role: string; readonly joined_at: string }
          | undefined;
        if (!memberRow) {
          const desiredRole: CircleMemberRole =
            existing.creator_actor_id === actorId
              ? "founder"
              : circle.member_role === "steward"
                ? "steward"
                : "member";
          this.host.joinExistingCircle({
            circleIdOrSlug: existing.circle_id,
            actorId,
            role: desiredRole,
            joinedAt: incomingMemberChangedAt,
            preserveCircleUpdatedAt: true,
          });
          circleMutated = true;
        } else if (
          compareTimestamps(incomingMemberChangedAt, memberRow.joined_at) > 0
        ) {
          // Persist strictly newer rejoin timestamp even when already a member
          // so a late-arriving older leave tombstone cannot evict the member!
          this.db
            .prepare(
              "UPDATE dist_circle_members SET joined_at = ?, last_visited_at = ? WHERE circle_id = ? AND actor_id = ?",
            )
            .run(
              incomingMemberChangedAt,
              incomingMemberChangedAt,
              existing.circle_id,
              actorId,
            );
          circleMutated = true;
        }

        const canUpdateMetadata =
          existing.creator_actor_id === actorId ||
          (existing.steward_bot_actor_id !== null &&
            existing.creator_actor_id === existing.steward_bot_actor_id);
        if (canUpdateMetadata) {
          const existingTags = normalizeDomainTags(
            safeJsonParse<string[]>(existing.domain_tags_json, []),
          );
          const nextTags =
            circle.domain_tags !== undefined
              ? normalizeDomainTags(circle.domain_tags)
              : existingTags;
          const tagsDiffer =
            existingTags.length !== nextTags.length ||
            existingTags.some((tag, idx) => tag !== nextTags[idx]);
          const existingCustomBlacklist = resolveCircleCustomBlacklist({
            steward_blacklist_json: existing.steward_blacklist_json ?? "[]",
            steward_custom_blacklist_json:
              existing.steward_custom_blacklist_json ?? null,
            steward_rules_zh: existing.steward_rules_zh,
          });
          const nextCustomBlacklist =
            circle.steward_custom_blacklist !== undefined
              ? cleanBlacklistKeywords(circle.steward_custom_blacklist)
              : existingCustomBlacklist;
          const nextDerivedBlacklist = extractBlacklistFromRules(
            circle.steward_rules_zh,
          );
          const nextEffectiveBlacklist = mergeBlacklistKeywords(
            nextCustomBlacklist,
            nextDerivedBlacklist,
          );
          const existingEffectiveBlacklist = cleanBlacklistKeywords(
            safeJsonParse<string[]>(existing.steward_blacklist_json, []),
          );
          const customBlacklistDiffers =
            canonicalJson(existingCustomBlacklist) !==
            canonicalJson(nextCustomBlacklist);
          const effectiveBlacklistDiffers =
            canonicalJson(existingEffectiveBlacklist) !==
            canonicalJson(nextEffectiveBlacklist);
          const differs =
            existing.title !== circle.title ||
            existing.manifesto !== circle.manifesto ||
            existing.steward_rules_zh !== circle.steward_rules_zh ||
            existing.mineral_tone !== circle.mineral_tone ||
            (existing.geo_city ?? null) !== (circle.geo_city ?? null) ||
            tagsDiffer ||
            customBlacklistDiffers ||
            effectiveBlacklistDiffers;
          const existingCircleHash = sha256Hex(
            canonicalJson({
              title: existing.title,
              manifesto: existing.manifesto,
              steward_rules_zh: existing.steward_rules_zh,
              steward_custom_blacklist: existingCustomBlacklist,
              steward_blacklist: existingEffectiveBlacklist,
              mineral_tone: existing.mineral_tone,
              geo_city: existing.geo_city ?? null,
              domain_tags: existingTags,
            }),
          );
          const incomingCircleHash = sha256Hex(
            canonicalJson({
              title: circle.title,
              manifesto: circle.manifesto,
              steward_rules_zh: circle.steward_rules_zh,
              steward_custom_blacklist: nextCustomBlacklist,
              steward_blacklist: nextEffectiveBlacklist,
              mineral_tone: circle.mineral_tone,
              geo_city: circle.geo_city ?? null,
              domain_tags: nextTags,
            }),
          );
          if (
            differs &&
            compareTimestamps(
              incomingMetadataUpdatedAt,
              existing.updated_at,
              incomingCircleHash,
              existingCircleHash,
            ) > 0
          ) {
            this.db
              .prepare(
                `UPDATE dist_circles
                 SET title = ?, manifesto = ?, steward_rules_zh = ?,
                     steward_blacklist_json = ?, steward_custom_blacklist_json = ?,
                     mineral_tone = ?, geo_city = ?, domain_tags_json = ?, updated_at = ?
                 WHERE circle_id = ?`,
              )
              .run(
                circle.title,
                circle.manifesto,
                circle.steward_rules_zh,
                JSON.stringify(nextEffectiveBlacklist),
                JSON.stringify(nextCustomBlacklist),
                circle.mineral_tone,
                circle.geo_city,
                JSON.stringify(nextTags),
                incomingMetadataUpdatedAt,
                existing.circle_id,
              );
            if (existing.steward_bot_actor_id) {
              this.host.syncStewardBotPromptForCircle({
                botActorId: existing.steward_bot_actor_id,
                circleTitle: circle.title,
                manifesto: circle.manifesto,
                stewardRulesZh: circle.steward_rules_zh,
              });
            }
            circleMutated = true;
          }
        }

        if (circleMutated) {
          const persistedRow = this.db
            .prepare(
              `SELECT c.*, m.joined_at, m.role AS member_role, fa.handle AS founder_handle
               FROM dist_circles c
               JOIN dist_circle_members m ON m.circle_id = c.circle_id
               LEFT JOIN platform_actors fa ON fa.actor_id = c.creator_actor_id
               WHERE c.circle_id = ? AND m.actor_id = ?`,
            )
            .get(existing.circle_id, actorId) as unknown as
            | CircleSyncRow
            | undefined;
          if (persistedRow) {
            const persisted = buildPersistedCircleSyncItem(persistedRow);
            recordAppliedEntity(
              "circle",
              slugKey,
              computeCircleEntityHash(persisted.item),
              persisted.effectiveUpdatedAt,
            );
          }
          appliedCount += 1;
        }
      }

      // 3.5. Bookmarked Posts Hydration — strict authenticated author ownership!
      //      NEVER forge or attribute a synced post to a different local human account!
      //      Own-authored posts support LWW edits; external posts not present locally
      //      are preserved as deferred snapshots in platform_sync_deferred_bookmarks.
      const incomingBookmarkedPostById = new Map<string, SyncBookmarkedPostItem>();
      const deferredPostSnapshots = new Map<string, SyncBookmarkedPostItem>();
      const conflictingBookmarkedPostIds = new Set<string>();
      const ownHydratedPostIds = new Set<string>();
      const incomingBookmarkIdSet = new Set<string>(
        (bundle.bookmarks ?? []).map((b) => b.post_id),
      );
      if ((bundle.bookmarked_posts?.length ?? 0) > 0) {
        const localActor = localActorForCircles;
        const otherActorWithHandleStmt = this.db.prepare(
          "SELECT 1 FROM platform_actors WHERE LOWER(handle) = LOWER(?) AND actor_id != ? LIMIT 1",
        );
        const findExistingPostStmt = this.db.prepare(
          `SELECT p.post_id, p.author_actor_id, a.handle AS author_handle,
                  p.title, p.body, p.tags_json, p.created_at, p.updated_at
           FROM social_posts p
           JOIN platform_actors a ON a.actor_id = p.author_actor_id
           WHERE p.post_id = ?`,
        );
        const insertBookmarkedPostStmt = this.db.prepare(
          `INSERT OR IGNORE INTO social_posts (
             post_id, author_actor_id, channel_thread_id, post_category, title, body,
             tags_json, artifact_json, source_task_id, forward_count,
             screening_enabled, screening_bot_actor_id, screening_goal,
             screening_questions, screening_reject_rules,
             created_at, updated_at
           ) VALUES (?, ?, NULL, 'general', ?, ?, ?, NULL, NULL, 0, 0, NULL, '', '', '', ?, ?)`,
        );
        const updateOwnBookmarkedPostStmt = this.db.prepare(
          `UPDATE social_posts
           SET title = ?, body = ?, tags_json = ?, updated_at = ?
           WHERE post_id = ? AND author_actor_id = ?`,
        );
        const findCircleStmt = this.db.prepare(
          "SELECT circle_id FROM dist_public_circles WHERE circle_id = ? OR LOWER(slug) = LOWER(?)",
        );
        const hasEnrichTable =
          this.db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dist_post_enrichments'",
            )
            .get() !== undefined;
        const insertEnrichStmt = hasEnrichTable
          ? this.db.prepare(
              `INSERT OR IGNORE INTO dist_post_enrichments (
                 post_id, author_actor_id, primary_circle_id,
                 last_active_at_ms, created_at_ms, updated_at_ms
               ) VALUES (?, ?, ?, ?, ?, ?)`,
            )
          : null;
        const updateEnrichTimestampStmt = hasEnrichTable
          ? this.db.prepare(
              `UPDATE dist_post_enrichments
               SET last_active_at_ms = MAX(last_active_at_ms, ?),
                   updated_at_ms = MAX(updated_at_ms, ?)
               WHERE post_id = ?`,
            )
          : null;
        const findDeferredRowStmt = this.db.prepare(
          `SELECT actor_id, post_id, created_at, updated_at, post_snapshot_json, expected_author_handle
           FROM platform_sync_deferred_bookmarks
           WHERE actor_id = ? AND post_id = ?`,
        );

        for (const bp of bundle.bookmarked_posts ?? []) {
          if (bp.circle_id && managedCircle.get(bp.circle_id, bp.circle_id)) continue;
          incomingBookmarkedPostById.set(bp.post_id, bp);
          const createdAt = toCanonicalIso(bp.created_at);
          const updatedAt = toCanonicalIso(bp.updated_at);
          const normalizedAuthorHandle = bp.author_handle.trim().toLowerCase();
          const localHandleLower = localActor.handle.trim().toLowerCase();
          const anotherLocalActorHasHandle =
            normalizedAuthorHandle !== localHandleLower &&
            otherActorWithHandleStmt.get(normalizedAuthorHandle, actorId) !==
              undefined;
          const isOwnAuthoredPost =
            normalizedAuthorHandle === localHandleLower ||
            (bp.is_own_post === true && !anotherLocalActorHasHandle);

          const existingPost = findExistingPostStmt.get(bp.post_id) as
            | {
                readonly post_id: string;
                readonly author_actor_id: string;
                readonly author_handle: string;
                readonly title: string;
                readonly body: string;
                readonly tags_json: string;
                readonly created_at: string;
                readonly updated_at: string;
              }
            | undefined;

          if (isOwnAuthoredPost) {
            if (!existingPost) {
              const insertRes = insertBookmarkedPostStmt.run(
                bp.post_id,
                actorId,
                bp.title,
                bp.body,
                JSON.stringify(normalizeDomainTags(bp.tags)),
                createdAt,
                updatedAt,
              );
              if (Number(insertRes.changes) > 0) {
                if (bp.circle_id && insertEnrichStmt) {
                  const matchedCircle = findCircleStmt.get(
                    bp.circle_id,
                    bp.circle_id,
                  ) as { readonly circle_id: string } | undefined;
                  if (matchedCircle) {
                    const createdMs = Math.max(
                      0,
                      parseTimestampMs(createdAt) || Date.now(),
                    );
                    const updatedMs = Math.max(
                      createdMs,
                      parseTimestampMs(updatedAt) || createdMs,
                    );
                    insertEnrichStmt.run(
                      bp.post_id,
                      actorId,
                      matchedCircle.circle_id,
                      updatedMs,
                      createdMs,
                      updatedMs,
                    );
                  }
                }
                ownHydratedPostIds.add(bp.post_id);
                const persistedBp: SyncBookmarkedPostItem = Object.freeze({
                  ...bp,
                  author_handle: localActor.handle,
                  author_display_name: localActor.display_name,
                  created_at: createdAt,
                  updated_at: updatedAt,
                  is_own_post: true,
                });
                recordAppliedEntity(
                  "bookmarked_post",
                  bp.post_id,
                  computeBookmarkedPostEntityHash(persistedBp),
                  updatedAt,
                );
                appliedCount += 1;
              }
            } else if (existingPost.author_actor_id === actorId) {
              ownHydratedPostIds.add(bp.post_id);
              const existingTags = normalizeDomainTags(
                safeJsonParse<string[]>(existingPost.tags_json, []),
              );
              const incomingTags = normalizeDomainTags(bp.tags);
              const differs =
                existingPost.title !== bp.title ||
                existingPost.body !== bp.body ||
                canonicalJson(existingTags) !== canonicalJson(incomingTags);
              const existingPostHash = sha256Hex(
                canonicalJson({
                  post_id: existingPost.post_id,
                  author_handle: existingPost.author_handle.toLowerCase(),
                  title: existingPost.title,
                  body: existingPost.body,
                  tags: existingTags,
                  created_at: existingPost.created_at,
                }),
              );
              const incomingPostHash = sha256Hex(
                canonicalJson({
                  post_id: bp.post_id,
                  author_handle: normalizedAuthorHandle,
                  title: bp.title,
                  body: bp.body,
                  tags: incomingTags,
                  created_at: createdAt,
                }),
              );
              if (
                (differs &&
                  compareTimestamps(
                    updatedAt,
                    existingPost.updated_at,
                    incomingPostHash,
                    existingPostHash,
                  ) > 0) ||
                (!differs &&
                  compareTimestamps(updatedAt, existingPost.updated_at) > 0)
              ) {
                updateOwnBookmarkedPostStmt.run(
                  bp.title,
                  bp.body,
                  JSON.stringify(incomingTags),
                  updatedAt,
                  bp.post_id,
                  actorId,
                );
                if (updateEnrichTimestampStmt) {
                  const updatedMs = Math.max(
                    0,
                    parseTimestampMs(updatedAt) || Date.now(),
                  );
                  updateEnrichTimestampStmt.run(
                    updatedMs,
                    updatedMs,
                    bp.post_id,
                  );
                }
                const persistedBp: SyncBookmarkedPostItem = Object.freeze({
                  ...bp,
                  author_handle: localActor.handle,
                  author_display_name: localActor.display_name,
                  created_at: existingPost.created_at,
                  updated_at: updatedAt,
                  is_own_post: true,
                });
                recordAppliedEntity(
                  "bookmarked_post",
                  bp.post_id,
                  computeBookmarkedPostEntityHash(persistedBp),
                  updatedAt,
                );
                appliedCount += 1;
              }
            } else {
              // Cross-instance post_id collision with a different local author!
              conflictingBookmarkedPostIds.add(bp.post_id);
            }
            continue;
          }

          // External author's post: NEVER forge a social_posts row under another local user!
          if (existingPost) {
            if (
              existingPost.author_handle.trim().toLowerCase() !==
              normalizedAuthorHandle
            ) {
              conflictingBookmarkedPostIds.add(bp.post_id);
            }
            continue;
          }

          // External post not yet present locally: preserve its snapshot in deferred bookmarks
          deferredPostSnapshots.set(bp.post_id, bp);
          const bmTomb = findTombstoneStmt.get(
            actorId,
            "bookmark",
            bp.post_id,
          ) as unknown as SyncTombstoneRow | undefined;
          if (bmTomb && compareTimestamps(updatedAt, bmTomb.deleted_at) <= 0) {
            continue;
          }
          const existingDeferred = findDeferredRowStmt.get(
            actorId,
            bp.post_id,
          ) as unknown as DeferredBookmarkSyncRow | undefined;
          const snapshotJson = JSON.stringify(bp);
          if (existingDeferred) {
            const prevSnapshot = existingDeferred.post_snapshot_json
              ? safeJsonParse<Record<string, unknown> | null>(
                  existingDeferred.post_snapshot_json,
                  null,
                )
              : null;
            const prevSnapUpdatedAt =
              typeof prevSnapshot?.["updated_at"] === "string"
                ? prevSnapshot["updated_at"]
                : null;
            if (
              !existingDeferred.post_snapshot_json ||
              prevSnapUpdatedAt === null ||
              compareTimestamps(updatedAt, prevSnapUpdatedAt) > 0 ||
              existingDeferred.expected_author_handle !== normalizedAuthorHandle
            ) {
              this.db
                .prepare(
                  `UPDATE platform_sync_deferred_bookmarks
                   SET post_snapshot_json = ?, expected_author_handle = ?
                   WHERE actor_id = ? AND post_id = ?`,
                )
                .run(snapshotJson, normalizedAuthorHandle, actorId, bp.post_id);
              recordAppliedEntity(
                "bookmarked_post",
                bp.post_id,
                computeBookmarkedPostEntityHash(bp),
                updatedAt,
              );
              appliedCount += 1;
            }
          } else if (!incomingBookmarkIdSet.has(bp.post_id)) {
            this.db
              .prepare(
                `INSERT OR IGNORE INTO platform_sync_deferred_bookmarks (
                   actor_id, post_id, created_at, updated_at,
                   post_snapshot_json, expected_author_handle
                 ) VALUES (?, ?, ?, ?, ?, ?)`,
              )
              .run(
                actorId,
                bp.post_id,
                createdAt,
                updatedAt,
                snapshotJson,
                normalizedAuthorHandle,
              );
            recordAppliedEntity(
              "bookmarked_post",
              bp.post_id,
              computeBookmarkedPostEntityHash(bp),
              updatedAt,
            );
            appliedCount += 1;
          }
        }
      }

      // 4. Deliverable Workspace Tasks (tombstones, deterministic equal-version tie-breaker,
      //    full revision_history & last_annotations sync, explicit selected_variant_id: null,
      //    and clean per-(task_id, revision) workspace_artifacts persistence)
      const deleteArtifactsByRevStmt = this.db.prepare(
        "DELETE FROM workspace_artifacts WHERE task_id = ? AND revision = ?",
      );
      const insertArtStmt = this.db.prepare(
        `INSERT INTO workspace_artifacts (
           artifact_id, task_id, revision, filename, language, content, unified_diff,
           summary, change_kind, base_sha256, next_sha256, base_content, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
      );

      interface PreparedArtifactRow {
        readonly artifact_id: string;
        readonly task_id: string;
        readonly revision: number;
        readonly filename: string;
        readonly language: string;
        readonly content: string;
        readonly unified_diff: string | null;
        readonly summary: string;
        readonly created_at: string;
      }

      const prepareTaskPersistencePlan = (
        task: SyncTaskItem,
        currentMeta: Record<string, unknown>,
        isInsert: boolean,
      ): {
        readonly nextMeta: Record<string, unknown>;
        readonly revisionsToReplace: readonly number[];
        readonly rowsToInsertByRev: Map<number, readonly PreparedArtifactRow[]>;
      } => {
        const nextMeta: Record<string, unknown> = { ...currentMeta };

        if (isInsert) {
          nextMeta["collab_execution_mode"] =
            task.collab_execution_mode ?? "single";
          if (task.variant_candidates && task.variant_candidates.length > 0) {
            nextMeta["variant_candidates"] = task.variant_candidates;
          }
          if (task.selected_variant_id !== undefined) {
            nextMeta["selected_variant_id"] = task.selected_variant_id;
          }
        } else {
          if (task.collab_execution_mode !== undefined) {
            nextMeta["collab_execution_mode"] = task.collab_execution_mode;
          }
          if (task.variant_candidates !== undefined) {
            if (task.variant_candidates.length > 0) {
              nextMeta["variant_candidates"] = task.variant_candidates;
            } else {
              delete nextMeta["variant_candidates"];
            }
          }
          // Preserve explicit `selected_variant_id: null` (NEVER delete when `null` is sent!)
          if (task.selected_variant_id !== undefined) {
            nextMeta["selected_variant_id"] = task.selected_variant_id;
          }
        }

        const emptyRevs = new Set<number>(
          Array.isArray(currentMeta["sync_empty_artifacts_revisions"])
            ? (currentMeta["sync_empty_artifacts_revisions"] as unknown[]).filter(
                (r): r is number =>
                  typeof r === "number" && Number.isInteger(r) && r >= 1,
              )
            : [],
        );

        const artifactsByRev = new Map<
          number,
          Map<string, { readonly art: SyncTaskArtifactItem; readonly createdAt: string }>
        >();
        const revisionsToReplace = new Set<number>();

        // 1. Collect per-revision snapshots from incoming revision_history
        const historySnapshotByRev = new Map<number, Record<string, unknown>>();
        if (Array.isArray(currentMeta["revision_history"])) {
          for (const rawSnap of currentMeta["revision_history"] as unknown[]) {
            if (!rawSnap || typeof rawSnap !== "object" || Array.isArray(rawSnap)) {
              continue;
            }
            const s = rawSnap as Record<string, unknown>;
            const snapRev = s["revision"];
            if (
              typeof snapRev === "number" &&
              Number.isInteger(snapRev) &&
              snapRev >= 1 &&
              Array.isArray(s["artifacts"])
            ) {
              historySnapshotByRev.set(snapRev, { ...s });
            }
          }
        }

        const incomingHistoryRevSet = new Set<number>();
        if (task.revision_history !== undefined) {
          for (const snap of task.revision_history) {
            incomingHistoryRevSet.add(snap.revision);
            revisionsToReplace.add(snap.revision);
            const revMap = new Map<
              string,
              { readonly art: SyncTaskArtifactItem; readonly createdAt: string }
            >();
            for (const art of normalizeTaskArtifactsForSync(
              snap.artifacts,
              snap.revision,
              snap.revision,
            )) {
              revMap.set(art.filename, {
                art: Object.freeze({ ...art, revision: snap.revision }),
                createdAt: snap.updated_at,
              });
            }
            artifactsByRev.set(snap.revision, revMap);
            if (revMap.size === 0) {
              emptyRevs.add(snap.revision);
            } else {
              emptyRevs.delete(snap.revision);
            }
            historySnapshotByRev.set(snap.revision, {
              revision: snap.revision,
              ...(snap.source_revision ? { source_revision: snap.source_revision } : {}),
              ...(snap.byline ? { byline: snap.byline } : {}),
              summary: snap.summary,
              artifacts: [], // filled below with hydrated artifact_ids
              ...(snap.variant_candidates !== undefined
                ? { variant_candidates: [...snap.variant_candidates] }
                : {}),
              ...(snap.selected_variant_id !== undefined
                ? { selected_variant_id: snap.selected_variant_id }
                : {}),
              updated_at: snap.updated_at,
            });
          }
        }

        // 2. Collect current `task.artifacts` per effective revision, deduplicated by `(revision, filename)`
        revisionsToReplace.add(task.revision);
        if (task.artifacts.length === 0) {
          artifactsByRev.set(task.revision, new Map());
          emptyRevs.add(task.revision);
          const existingCurrSnap = historySnapshotByRev.get(task.revision);
          if (existingCurrSnap) {
            historySnapshotByRev.set(task.revision, {
              ...existingCurrSnap,
              summary: task.summary,
              artifacts: [],
              updated_at: task.updated_at,
            });
          }
        } else {
          const normalizedCurrentArts = normalizeTaskArtifactsForSync(
            task.artifacts,
            task.revision,
            task.revision,
          );
          const currentArtsGrouped = new Map<number, SyncTaskArtifactItem[]>();
          for (const art of normalizedCurrentArts) {
            const effRev =
              typeof art.revision === "number" &&
              Number.isInteger(art.revision) &&
              art.revision >= 1 &&
              art.revision <= task.revision
                ? art.revision
                : task.revision;
            let list = currentArtsGrouped.get(effRev);
            if (!list) {
              list = [];
              currentArtsGrouped.set(effRev, list);
            }
            list.push(Object.freeze({ ...art, revision: effRev }));
          }
          for (const [effRev, list] of currentArtsGrouped.entries()) {
            revisionsToReplace.add(effRev);
            emptyRevs.delete(effRev);
            if (effRev === task.revision || !incomingHistoryRevSet.has(effRev)) {
              const revMap = new Map<
                string,
                { readonly art: SyncTaskArtifactItem; readonly createdAt: string }
              >();
              for (const art of list) {
                revMap.set(art.filename, { art, createdAt: task.updated_at });
              }
              artifactsByRev.set(effRev, revMap);
            } else {
              const existingMap =
                artifactsByRev.get(effRev) ??
                new Map<
                  string,
                  { readonly art: SyncTaskArtifactItem; readonly createdAt: string }
                >();
              for (const art of list) {
                existingMap.set(art.filename, {
                  art,
                  createdAt: task.updated_at,
                });
              }
              artifactsByRev.set(effRev, existingMap);
            }
          }
        }

        // 3. Pre-generate PreparedArtifactRow objects with deterministic deduplication per (task_id, rev)
        const rowsToInsertByRev = new Map<number, readonly PreparedArtifactRow[]>();
        for (const rev of revisionsToReplace) {
          const revMap = artifactsByRev.get(rev);
          const rows: PreparedArtifactRow[] = [];
          if (revMap) {
            for (const entry of revMap.values()) {
              rows.push(
                Object.freeze({
                  artifact_id: `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
                  task_id: task.task_id,
                  revision: rev,
                  filename: entry.art.filename,
                  language: entry.art.language,
                  content: entry.art.content,
                  unified_diff: entry.art.unified_diff,
                  summary: entry.art.summary,
                  created_at: entry.createdAt,
                }),
              );
            }
          }
          rowsToInsertByRev.set(rev, Object.freeze(rows));

          // Hydrate matching revision_history snapshot with the exact prepared artifact rows
          const snapObj = historySnapshotByRev.get(rev);
          if (
            snapObj &&
            (incomingHistoryRevSet.has(rev) || rev === task.revision)
          ) {
            historySnapshotByRev.set(rev, {
              ...snapObj,
              ...(rev === task.revision && !incomingHistoryRevSet.has(rev)
                ? { summary: task.summary, updated_at: task.updated_at }
                : {}),
              artifacts: rows.map((r) => ({
                artifact_id: r.artifact_id,
                task_id: r.task_id,
                revision: r.revision,
                filename: r.filename,
                language: r.language,
                content: r.content,
                unified_diff: r.unified_diff,
                summary: r.summary,
                change_kind: null,
                base_sha256: null,
                next_sha256: null,
                base_content: null,
                created_at: r.created_at,
              })),
            });
          }
        }

        if (historySnapshotByRev.size > 0) {
          const sortedHistory = Array.from(historySnapshotByRev.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([, snap]) => snap);
          nextMeta["revision_history"] = sortedHistory;
        }

        if (task.last_annotations !== undefined) {
          nextMeta["last_annotations"] = [...task.last_annotations];
          nextMeta["_sync_last_annotations_rev"] = task.revision;
        }

        if (emptyRevs.size > 0) {
          nextMeta["sync_empty_artifacts_revisions"] = Array.from(
            emptyRevs,
          ).sort((a, b) => a - b);
        } else {
          delete nextMeta["sync_empty_artifacts_revisions"];
        }

        return {
          nextMeta,
          revisionsToReplace: Array.from(revisionsToReplace).sort(
            (a, b) => a - b,
          ),
          rowsToInsertByRev,
        };
      };

      const executeTaskArtifactPlan = (
        taskId: string,
        revisionsToReplace: readonly number[],
        rowsToInsertByRev: Map<number, readonly PreparedArtifactRow[]>,
      ): void => {
        for (const rev of revisionsToReplace) {
          deleteArtifactsByRevStmt.run(taskId, rev);
          const rows = rowsToInsertByRev.get(rev) ?? [];
          for (const row of rows) {
            insertArtStmt.run(
              row.artifact_id,
              row.task_id,
              row.revision,
              row.filename,
              row.language,
              row.content,
              row.unified_diff,
              row.summary,
              row.created_at,
            );
          }
        }
      };

      const reloadTaskAndRecordSeq = (
        taskId: string,
        incomingTask: SyncTaskItem,
      ): void => {
        const persisted = this.db
          .prepare(
            `SELECT task_id, title, goal, requested_by_actor_id, assigned_bot_actor_id,
                    status, revision, summary, last_annotations_json,
                    deliverable_meta_json, created_at, updated_at
             FROM workspace_tasks WHERE task_id = ?`,
          )
          .get(taskId) as unknown as TaskSyncRow | undefined;
        if (!persisted) return;
        const exported = this.readTaskExportState(persisted);
        const persistedHash = computeTaskEntityHash(exported.item);
        const incomingHash = computeTaskEntityHash(incomingTask);
        const matchesIncomingExactly =
          persistedHash === incomingHash &&
          persisted.updated_at === incomingTask.updated_at;
        recordAppliedEntity(
          "task",
          persisted.task_id,
          persistedHash,
          persisted.updated_at,
          matchesIncomingExactly,
        );
      };

      for (const task of bundle.tasks) {
        const existingTombstone = findTombstoneStmt.get(
          actorId,
          "workspace_task",
          task.task_id,
        ) as unknown as SyncTombstoneRow | undefined;
        const existing = this.db
          .prepare(
            `SELECT task_id, title, goal, requested_by_actor_id, assigned_bot_actor_id,
                    status, revision, summary, last_annotations_json,
                    deliverable_meta_json, created_at, updated_at
             FROM workspace_tasks WHERE task_id = ?`,
          )
          .get(task.task_id) as unknown as TaskSyncRow | undefined;

        if (isTaskTombstoneItem(task)) {
          const incomingDeletedAt = task.deleted_at ?? task.updated_at;
          const payloadJson = JSON.stringify({
            title: existing?.title ?? task.title,
            goal: existing?.goal ?? task.goal,
            revision: existing?.revision ?? task.revision,
            created_at:
              existing?.created_at ?? task.created_at ?? incomingDeletedAt,
          });
          const tombstoneItem: SyncTaskItem = Object.freeze({
            task_id: task.task_id,
            title: existing?.title ?? task.title,
            goal: existing?.goal ?? task.goal,
            status: "stopped",
            revision: existing?.revision ?? task.revision,
            summary: "",
            assigned_bot_handle: null,
            artifacts: Object.freeze([]),
            created_at:
              existing?.created_at ?? task.created_at ?? incomingDeletedAt,
            updated_at: incomingDeletedAt,
            deleted: true,
            deleted_at: incomingDeletedAt,
          });
          const tombstoneHash = computeTaskEntityHash(tombstoneItem);

          if (existing) {
            if (existing.requested_by_actor_id !== actorId) {
              continue;
            }
            if (compareTimestamps(incomingDeletedAt, existing.updated_at) < 0) {
              continue;
            }
            this.db
              .prepare("DELETE FROM workspace_artifacts WHERE task_id = ?")
              .run(task.task_id);
            this.db
              .prepare("DELETE FROM workspace_task_reviews WHERE task_id = ?")
              .run(task.task_id);
            this.db
              .prepare("DELETE FROM workspace_tasks WHERE task_id = ?")
              .run(task.task_id);
            recordAppliedTombstone(
              "workspace_task",
              task.task_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
              "task",
            );
            appliedCount += 1;
          } else if (
            !existingTombstone ||
            compareTimestamps(incomingDeletedAt, existingTombstone.deleted_at) >
              0
          ) {
            recordAppliedTombstone(
              "workspace_task",
              task.task_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
              "task",
            );
            appliedCount += 1;
          }
          continue;
        }

        // Prevent stale pre-delete cached bundles from resurrecting deleted tasks
        if (
          existingTombstone &&
          compareTimestamps(task.updated_at, existingTombstone.deleted_at) <= 0
        ) {
          continue;
        }

        if (existingTombstone) {
          deleteTombstoneStmt.run(actorId, "workspace_task", task.task_id);
        }

        if (!existing) {
          const botActorId = this.resolveTaskBotActorId(
            actorId,
            task.assigned_bot_handle,
          );
          const createdAt = task.created_at ?? task.updated_at;
          const statusLabel = TASK_STATUS_LABELS[task.status];
          const plan = prepareTaskPersistencePlan(task, {}, true);
          const lastAnnotationsJson = JSON.stringify(
            task.last_annotations ?? [],
          );
          this.db
            .prepare(
              `INSERT INTO workspace_tasks (
                 task_id, thread_id, message_id, title, goal,
                 requested_by_actor_id, assigned_bot_actor_id, permission_profile,
                 status, status_label_zh, revision, source_project_dir, apply_status,
                 summary, needs_user_decision, pending_decision_summary, logs_json,
                 last_annotations_json, deliverable_meta_json, published_post_id,
                 created_at, updated_at
               ) VALUES (?, NULL, NULL, ?, ?, ?, ?, 'managed_workspace', ?, ?, ?, NULL, 'not_applicable', ?, ?, NULL, '[]', ?, ?, NULL, ?, ?)`,
            )
            .run(
              task.task_id,
              task.title,
              task.goal,
              actorId,
              botActorId,
              task.status,
              statusLabel,
              task.revision,
              task.summary,
              task.status === "waiting_approval" ? 1 : 0,
              lastAnnotationsJson,
              JSON.stringify(plan.nextMeta),
              createdAt,
              task.updated_at,
            );

          executeTaskArtifactPlan(
            task.task_id,
            plan.revisionsToReplace,
            plan.rowsToInsertByRev,
          );

          reloadTaskAndRecordSeq(task.task_id, task);
          appliedCount += 1;
          continue;
        }

        if (existing.requested_by_actor_id !== actorId) {
          continue;
        }

        let incomingNewer = task.revision > existing.revision;
        if (!incomingNewer && task.revision === existing.revision) {
          const existingState = this.readTaskExportState(existing);
          const existingStatus: SyncWorkspaceTaskStatus =
            VALID_TASK_STATUSES.has(existing.status as SyncWorkspaceTaskStatus)
              ? (existing.status as SyncWorkspaceTaskStatus)
              : "delivered";
          const existingTaskHash = computeTaskTieBreakerHash({
            title: existing.title,
            goal: existing.goal,
            status: existingStatus,
            revision: existing.revision,
            summary: existing.summary,
            assigned_bot_handle: existingState.assignedBotHandle,
            collab_execution_mode: existingState.collabExecutionMode,
            selected_variant_id: existingState.selectedVariantId,
            artifacts: existingState.artifacts,
            variant_candidates: existingState.variantCandidates,
          });
          const incomingTaskHash = computeTaskTieBreakerHash({
            title: task.title,
            goal: task.goal,
            status: task.status,
            revision: task.revision,
            summary: task.summary,
            assigned_bot_handle:
              task.assigned_bot_handle !== undefined
                ? task.assigned_bot_handle
                : existingState.assignedBotHandle,
            collab_execution_mode:
              task.collab_execution_mode ?? existingState.collabExecutionMode,
            selected_variant_id:
              task.selected_variant_id !== undefined
                ? task.selected_variant_id
                : existingState.selectedVariantId,
            artifacts: task.artifacts,
            variant_candidates:
              task.variant_candidates !== undefined
                ? task.variant_candidates
                : existingState.variantCandidates,
          });
          let tieCmp = compareTimestamps(
            task.updated_at,
            existing.updated_at,
            incomingTaskHash,
            existingTaskHash,
          );
          if (
            tieCmp === 0 &&
            (task.revision_history !== undefined ||
              task.last_annotations !== undefined)
          ) {
            const existingExtraHash = sha256Hex(
              canonicalJson({
                revision_history: existingState.revisionHistory,
                last_annotations: existingState.lastAnnotations,
              }),
            );
            const incomingExtraHash = sha256Hex(
              canonicalJson({
                revision_history:
                  task.revision_history !== undefined
                    ? task.revision_history
                    : existingState.revisionHistory,
                last_annotations:
                  task.last_annotations !== undefined
                    ? task.last_annotations
                    : existingState.lastAnnotations,
              }),
            );
            tieCmp = compareTimestamps(
              task.updated_at,
              existing.updated_at,
              incomingExtraHash,
              existingExtraHash,
            );
          }
          incomingNewer = tieCmp > 0;
        }
        if (!incomingNewer) {
          continue;
        }

        const currentMeta = safeJsonParse<Record<string, unknown>>(
          existing.deliverable_meta_json,
          {},
        );
        const plan = prepareTaskPersistencePlan(task, currentMeta, false);
        const resolvedUpdateBotId =
          task.assigned_bot_handle !== undefined &&
          task.assigned_bot_handle !== null
            ? this.resolveOptionalNamedTaskBotActorId(
                actorId,
                task.assigned_bot_handle,
              )
            : null;
        const nextBotActorId =
          resolvedUpdateBotId ?? existing.assigned_bot_actor_id;
        const statusLabel = TASK_STATUS_LABELS[task.status];
        const nextLastAnnotationsJson =
          task.last_annotations !== undefined
            ? JSON.stringify(task.last_annotations)
            : (existing.last_annotations_json ?? "[]");

        this.db
          .prepare(
            `UPDATE workspace_tasks
             SET title = ?, goal = ?, assigned_bot_actor_id = ?,
                 status = ?, status_label_zh = ?,
                 revision = ?, summary = ?, needs_user_decision = ?,
                 last_annotations_json = ?,
                 deliverable_meta_json = ?, updated_at = ?
             WHERE task_id = ?`,
          )
          .run(
            task.title,
            task.goal,
            nextBotActorId,
            task.status,
            statusLabel,
            task.revision,
            task.summary,
            task.status === "waiting_approval" ? 1 : 0,
            nextLastAnnotationsJson,
            JSON.stringify(plan.nextMeta),
            task.updated_at,
            task.task_id,
          );

        executeTaskArtifactPlan(
          task.task_id,
          plan.revisionsToReplace,
          plan.rowsToInsertByRev,
        );

        reloadTaskAndRecordSeq(task.task_id, task);
        appliedCount += 1;
      }

      // 5. Saved Messages Notes — O(batch_size) indexed lookup, tombstone non-resurrection,
      //    and immediate in-memory `bySyncId` update for same-batch LWW `[2029, 2028]`.
      if (bundle.saved_notes.length > 0) {
        const savedThreadId = this.host.ensureSavedMessagesThreadId(actorId);

        const findByClientMsgIdStmt = this.db.prepare(
          `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                  body, client_message_id, retracted_at, created_at, updated_at
           FROM im_messages
           WHERE thread_id = ? AND client_message_id = ?
           LIMIT 1`,
        );
        const findByMessageIdStmt = this.db.prepare(
          `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                  body, client_message_id, retracted_at, created_at, updated_at
           FROM im_messages
           WHERE message_id = ? AND thread_id = ?
           LIMIT 1`,
        );
        const findByCreatedAtStmt = this.db.prepare(
          `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                  body, client_message_id, retracted_at, created_at, updated_at
           FROM im_messages
           WHERE thread_id = ?
             AND created_at = ?
             AND retracted_at IS NULL
             AND (client_message_id IS NULL OR TRIM(client_message_id) = '')`,
        );

        const bySyncId = new Map<string, SavedMessageSyncRow>();
        const claimedLegacyMessageIds = new Set<string>();
        const tombstoneCache = new Map<string, SyncTombstoneRow | null>();

        const lookupExistingNote = (
          clientSyncId: string,
        ): SavedMessageSyncRow | undefined => {
          const cached = bySyncId.get(clientSyncId);
          if (cached !== undefined) {
            return cached;
          }
          const byClient = findByClientMsgIdStmt.get(
            savedThreadId,
            clientSyncId,
          ) as unknown as SavedMessageSyncRow | undefined;
          if (byClient) {
            bySyncId.set(clientSyncId, byClient);
            const nativeId = computeNativeSavedNoteSyncId(
              byClient.client_message_id,
              byClient.message_id,
            );
            bySyncId.set(nativeId, byClient);
            return byClient;
          }
          if (clientSyncId.startsWith("sync_note_")) {
            const candidateMsgId = clientSyncId.slice("sync_note_".length);
            if (candidateMsgId.length > 0) {
              const byMsgId = findByMessageIdStmt.get(
                candidateMsgId,
                savedThreadId,
              ) as unknown as SavedMessageSyncRow | undefined;
              if (byMsgId) {
                bySyncId.set(clientSyncId, byMsgId);
                const nativeId = computeNativeSavedNoteSyncId(
                  byMsgId.client_message_id,
                  byMsgId.message_id,
                );
                bySyncId.set(nativeId, byMsgId);
                return byMsgId;
              }
            }
          }
          return undefined;
        };

        const lookupSavedNoteTombstone = (
          clientSyncId: string,
        ): SyncTombstoneRow | null => {
          if (tombstoneCache.has(clientSyncId)) {
            return tombstoneCache.get(clientSyncId) ?? null;
          }
          const row =
            (findTombstoneStmt.get(actorId, "saved_note", clientSyncId) as
              | SyncTombstoneRow
              | undefined) ?? null;
          tombstoneCache.set(clientSyncId, row);
          return row;
        };

        const maxSeqDb = this.db
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
          )
          .get(savedThreadId) as { readonly max_seq: number };
        let maxSeq = maxSeqDb.max_seq;

        const insertMsg = this.db.prepare(
          `INSERT INTO im_messages (
             message_id, thread_id, seq, sender_actor_id, message_kind, body,
             reply_to_message_id, forwarded_post_id, forwarded_message_id,
             mentions_json, commands_json, attachments_json, task_id,
             streaming_state, client_message_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, '[]', '[]', '[]', NULL, 'final', ?, ?, ?)`,
        );

        let latestMsgAt: string | null = null;
        for (const note of bundle.saved_notes) {
          let existing = lookupExistingNote(note.client_sync_id);
          const tombstone = lookupSavedNoteTombstone(note.client_sync_id);

          let effectiveTombstoneAt: string | null = tombstone?.deleted_at ?? null;
          if (existing?.retracted_at) {
            if (
              effectiveTombstoneAt === null ||
              compareTimestamps(existing.retracted_at, effectiveTombstoneAt) > 0
            ) {
              effectiveTombstoneAt = existing.retracted_at;
            }
          }

          if (note.deleted === true) {
            const incomingDeletedAt = note.deleted_at ?? note.updated_at;
            const targetKey = existing
              ? computeNativeSavedNoteSyncId(
                  existing.client_message_id,
                  existing.message_id,
                )
              : note.client_sync_id;
            const payloadJson = JSON.stringify({
              created_at: existing?.created_at ?? note.created_at,
              message_kind:
                (existing?.message_kind ?? note.message_kind) === "forward"
                  ? "forward"
                  : "text",
            });
            const tombstoneItem: SyncSavedNoteItem = Object.freeze({
              client_sync_id: targetKey,
              content_hash: computeSavedNoteContentHash(""),
              body: "",
              message_kind:
                (existing?.message_kind ?? note.message_kind) === "forward"
                  ? "forward"
                  : "text",
              created_at: existing?.created_at ?? note.created_at,
              updated_at: incomingDeletedAt,
              deleted: true,
              deleted_at: incomingDeletedAt,
            });
            const tombstoneHash = computeSavedNoteEntityHash(tombstoneItem);

            if (existing && existing.retracted_at === null) {
              if (compareTimestamps(incomingDeletedAt, existing.updated_at) < 0) {
                continue;
              }
              this.db
                .prepare(
                  `UPDATE im_messages
                   SET body = '',
                       mentions_json = '[]',
                       commands_json = '[]',
                       attachments_json = '[]',
                       forwarded_post_id = NULL,
                       forwarded_message_id = NULL,
                       retracted_at = ?,
                       updated_at = ?
                   WHERE message_id = ?`,
                )
                .run(incomingDeletedAt, incomingDeletedAt, existing.message_id);
              const retractedStub: SavedMessageSyncRow = {
                ...existing,
                body: "",
                retracted_at: incomingDeletedAt,
                updated_at: incomingDeletedAt,
              };
              const nativeKey = computeNativeSavedNoteSyncId(
                retractedStub.client_message_id,
                retractedStub.message_id,
              );
              bySyncId.set(note.client_sync_id, retractedStub);
              bySyncId.set(nativeKey, retractedStub);
              const seq = recordAppliedTombstone(
                "saved_note",
                nativeKey,
                incomingDeletedAt,
                payloadJson,
                tombstoneHash,
              );
              const nextTomb: SyncTombstoneRow = {
                actor_id: actorId,
                entity_kind: "saved_note",
                entity_key: nativeKey,
                deleted_at: incomingDeletedAt,
                sync_seq: seq,
                payload_json: payloadJson,
              };
              tombstoneCache.set(note.client_sync_id, nextTomb);
              tombstoneCache.set(nativeKey, nextTomb);
              appliedCount += 1;
            } else if (
              effectiveTombstoneAt === null ||
              compareTimestamps(incomingDeletedAt, effectiveTombstoneAt) > 0
            ) {
              const targetKey = existing
                ? computeNativeSavedNoteSyncId(
                    existing.client_message_id,
                    existing.message_id,
                  )
                : note.client_sync_id;
              const seq = recordAppliedTombstone(
                "saved_note",
                targetKey,
                incomingDeletedAt,
                payloadJson,
                tombstoneHash,
              );
              const nextTomb: SyncTombstoneRow = {
                actor_id: actorId,
                entity_kind: "saved_note",
                entity_key: targetKey,
                deleted_at: incomingDeletedAt,
                sync_seq: seq,
                payload_json: payloadJson,
              };
              tombstoneCache.set(note.client_sync_id, nextTomb);
              tombstoneCache.set(targetKey, nextTomb);
              appliedCount += 1;
            }
            continue;
          }

          // Live note: prevent pre-delete cached bundles (`updated_at <= tombstone.deleted_at`)
          // from resurrecting deleted notes!
          if (
            effectiveTombstoneAt !== null &&
            compareTimestamps(note.updated_at, effectiveTombstoneAt) <= 0
          ) {
            continue;
          }

          // Fallback dedup by (created_at, content_hash) ONLY for legacy local notes
          // whose client_message_id IS NULL — NEVER merge into a note with a different explicit ID!
          if (!existing) {
            const incomingBodyHash = computeSavedNoteContentHash(note.body);
            const sameCreatedAtRows = findByCreatedAtStmt.all(
              savedThreadId,
              note.created_at,
            ) as unknown as SavedMessageSyncRow[];
            for (const candidate of sameCreatedAtRows) {
              if (
                claimedLegacyMessageIds.has(candidate.message_id) ||
                (candidate.client_message_id !== null &&
                  candidate.client_message_id.trim().length > 0 &&
                  candidate.client_message_id.trim() !== note.client_sync_id)
              ) {
                continue;
              }
              const candHash = computeSavedNoteContentHash(candidate.body);
              if (candHash === incomingBodyHash || candHash === note.content_hash) {
                existing = candidate;
                claimedLegacyMessageIds.add(candidate.message_id);
                bySyncId.set(note.client_sync_id, candidate);
                break;
              }
            }
          }

          if (existing) {
            if (existing.retracted_at !== null) {
              // Strictly newer live update after tombstone: restore & clear tombstone
              this.db
                .prepare(
                  `UPDATE im_messages
                   SET body = ?, retracted_at = NULL, edited_at = ?, updated_at = ?
                   WHERE message_id = ?`,
                )
                .run(
                  note.body,
                  note.updated_at,
                  note.updated_at,
                  existing.message_id,
                );
              const nativeKey = computeNativeSavedNoteSyncId(
                existing.client_message_id,
                existing.message_id,
              );
              deleteTombstoneStmt.run(actorId, "saved_note", nativeKey);
              if (nativeKey !== note.client_sync_id) {
                deleteTombstoneStmt.run(
                  actorId,
                  "saved_note",
                  note.client_sync_id,
                );
              }
              tombstoneCache.set(note.client_sync_id, null);
              tombstoneCache.set(nativeKey, null);
              const restoredStub: SavedMessageSyncRow = {
                ...existing,
                body: note.body,
                retracted_at: null,
                updated_at: note.updated_at,
              };
              bySyncId.set(note.client_sync_id, restoredStub);
              bySyncId.set(nativeKey, restoredStub);
              const persistedItem: SyncSavedNoteItem = Object.freeze({
                client_sync_id: nativeKey,
                content_hash: computeSavedNoteContentHash(restoredStub.body),
                body: restoredStub.body,
                message_kind:
                  restoredStub.message_kind === "forward" ? "forward" : "text",
                created_at: restoredStub.created_at,
                updated_at: restoredStub.updated_at,
              });
              recordAppliedEntity(
                "saved_note",
                nativeKey,
                computeSavedNoteEntityHash(persistedItem),
                restoredStub.updated_at,
              );
              appliedCount += 1;
              continue;
            }

            const incomingContentHash = computeSavedNoteContentHash(note.body);
            const existingContentHash = computeSavedNoteContentHash(
              existing.body,
            );
            if (
              existing.body.trim() !== note.body.trim() &&
              compareTimestamps(
                note.updated_at,
                existing.updated_at,
                incomingContentHash,
                existingContentHash,
              ) > 0
            ) {
              this.db
                .prepare(
                  "UPDATE im_messages SET body = ?, edited_at = ?, updated_at = ? WHERE message_id = ?",
                )
                .run(
                  note.body,
                  note.updated_at,
                  note.updated_at,
                  existing.message_id,
                );
              const updatedStub: SavedMessageSyncRow = {
                ...existing,
                body: note.body,
                updated_at: note.updated_at,
              };
              const nativeKey = computeNativeSavedNoteSyncId(
                updatedStub.client_message_id,
                updatedStub.message_id,
              );
              // Update in-memory `bySyncId` immediately so same-batch `[NEWEST@2029, OLDER@2028]` keeps NEWEST!
              bySyncId.set(note.client_sync_id, updatedStub);
              bySyncId.set(nativeKey, updatedStub);
              const persistedItem: SyncSavedNoteItem = Object.freeze({
                client_sync_id: nativeKey,
                content_hash: incomingContentHash,
                body: updatedStub.body,
                message_kind:
                  updatedStub.message_kind === "forward" ? "forward" : "text",
                created_at: updatedStub.created_at,
                updated_at: updatedStub.updated_at,
              });
              recordAppliedEntity(
                "saved_note",
                nativeKey,
                computeSavedNoteEntityHash(persistedItem),
                updatedStub.updated_at,
              );
              appliedCount += 1;
            }
            continue;
          }

          if (tombstone) {
            deleteTombstoneStmt.run(actorId, "saved_note", note.client_sync_id);
            tombstoneCache.set(note.client_sync_id, null);
          }

          maxSeq += 1;
          const messageId = `msg_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
          insertMsg.run(
            messageId,
            savedThreadId,
            maxSeq,
            actorId,
            note.message_kind === "forward" ? "forward" : "text",
            note.body,
            note.client_sync_id,
            note.created_at,
            note.updated_at,
          );
          const insertedStub: SavedMessageSyncRow = {
            message_id: messageId,
            thread_id: savedThreadId,
            seq: maxSeq,
            sender_actor_id: actorId,
            message_kind: note.message_kind ?? "text",
            body: note.body,
            client_message_id: note.client_sync_id,
            retracted_at: null,
            created_at: note.created_at,
            updated_at: note.updated_at,
          };
          bySyncId.set(note.client_sync_id, insertedStub);
          const persistedItem: SyncSavedNoteItem = Object.freeze({
            client_sync_id: note.client_sync_id,
            content_hash: computeSavedNoteContentHash(note.body),
            body: note.body,
            message_kind: note.message_kind === "forward" ? "forward" : "text",
            created_at: note.created_at,
            updated_at: note.updated_at,
          });
          recordAppliedEntity(
            "saved_note",
            note.client_sync_id,
            computeSavedNoteEntityHash(persistedItem),
            note.updated_at,
          );
          if (
            latestMsgAt === null ||
            compareTimestamps(note.created_at, latestMsgAt) > 0
          ) {
            latestMsgAt = note.created_at;
          }
          appliedCount += 1;
        }

        if (latestMsgAt !== null) {
          const canonicalLatest = toCanonicalIso(latestMsgAt);
          this.db
            .prepare(
              `UPDATE im_threads
               SET last_message_at = CASE WHEN last_message_at < ? THEN ? ELSE last_message_at END,
                   updated_at = CASE WHEN updated_at < ? THEN ? ELSE updated_at END
               WHERE thread_id = ?`,
            )
            .run(
              canonicalLatest,
              canonicalLatest,
              canonicalLatest,
              canonicalLatest,
              savedThreadId,
            );
          const prevMember = this.db
            .prepare(
              "SELECT last_read_seq FROM im_members WHERE thread_id = ? AND actor_id = ?",
            )
            .get(savedThreadId, actorId) as
            | { readonly last_read_seq: number }
            | undefined;
          if (prevMember && maxSeq > prevMember.last_read_seq) {
            this.db
              .prepare(
                "UPDATE im_members SET last_read_seq = ? WHERE thread_id = ? AND actor_id = ?",
              )
              .run(maxSeq, savedThreadId, actorId);
            const threadRow = this.db
              .prepare("SELECT updated_at FROM im_threads WHERE thread_id = ?")
              .get(savedThreadId) as { readonly updated_at: string } | undefined;
            recordAppliedEntity(
              "read_cursor",
              SAVED_THREAD_CURSOR_ALIAS,
              computeReadCursorEntityHash(SAVED_THREAD_CURSOR_ALIAS, maxSeq),
              threadRow?.updated_at ?? canonicalLatest,
            );
          }
        }
      }

      // 6. Bookmarks (with first-class tombstone, non-resurrection & deferred missing-post storage)
      for (const bm of bundle.bookmarks ?? []) {
        const existingTombstone = findTombstoneStmt.get(
          actorId,
          "bookmark",
          bm.post_id,
        ) as unknown as SyncTombstoneRow | undefined;
        const existingBm = this.db
          .prepare(
            "SELECT post_id, created_at FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
          )
          .get(bm.post_id, actorId) as unknown as BookmarkSyncRow | undefined;
        const existingDeferred = this.db
          .prepare(
            `SELECT actor_id, post_id, created_at, updated_at,
                    post_snapshot_json, expected_author_handle
             FROM platform_sync_deferred_bookmarks
             WHERE actor_id = ? AND post_id = ?`,
          )
          .get(actorId, bm.post_id) as unknown as
          | DeferredBookmarkSyncRow
          | undefined;

        if (bm.deleted === true) {
          const incomingDeletedAt = toCanonicalIso(
            bm.deleted_at ?? bm.updated_at,
          );
          const payloadJson = JSON.stringify({
            created_at:
              existingBm?.created_at ??
              existingDeferred?.created_at ??
              bm.created_at ??
              incomingDeletedAt,
          });
          const tombstoneItem: SyncBookmarkItem = Object.freeze({
            post_id: bm.post_id,
            updated_at: incomingDeletedAt,
            deleted: true,
            deleted_at: incomingDeletedAt,
          });
          const tombstoneHash = computeBookmarkEntityHash(tombstoneItem);

          if (existingBm) {
            if (compareTimestamps(incomingDeletedAt, existingBm.created_at) < 0) {
              continue;
            }
            this.db
              .prepare(
                "DELETE FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
              )
              .run(bm.post_id, actorId);
            if (existingDeferred) {
              this.db
                .prepare(
                  "DELETE FROM platform_sync_deferred_bookmarks WHERE actor_id = ? AND post_id = ?",
                )
                .run(actorId, bm.post_id);
            }
            recordAppliedTombstone(
              "bookmark",
              bm.post_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          } else if (existingDeferred) {
            if (
              compareTimestamps(incomingDeletedAt, existingDeferred.updated_at) <
              0
            ) {
              continue;
            }
            this.db
              .prepare(
                "DELETE FROM platform_sync_deferred_bookmarks WHERE actor_id = ? AND post_id = ?",
              )
              .run(actorId, bm.post_id);
            recordAppliedTombstone(
              "bookmark",
              bm.post_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          } else if (
            !existingTombstone ||
            compareTimestamps(incomingDeletedAt, existingTombstone.deleted_at) >
              0
          ) {
            recordAppliedTombstone(
              "bookmark",
              bm.post_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          }
          continue;
        }

        if (
          existingTombstone &&
          compareTimestamps(bm.updated_at, existingTombstone.deleted_at) <= 0
        ) {
          continue;
        }

        if (!existingBm) {
          const matchedSnapshot =
            deferredPostSnapshots.get(bm.post_id) ??
            incomingBookmarkedPostById.get(bm.post_id);
          const expectedAuthorHandle =
            bm.author_handle?.trim().toLowerCase() ??
            matchedSnapshot?.author_handle.trim().toLowerCase() ??
            existingDeferred?.expected_author_handle?.trim().toLowerCase() ??
            null;
          const postRow = this.db
            .prepare(
              `SELECT p.post_id, a.handle AS author_handle
               FROM social_posts p
               JOIN platform_actors a ON a.actor_id = p.author_actor_id
               WHERE p.post_id = ?`,
            )
            .get(bm.post_id) as
            | { readonly post_id: string; readonly author_handle: string }
            | undefined;
          const createdAt = toCanonicalIso(bm.created_at ?? bm.updated_at);
          const updatedAt = toCanonicalIso(bm.updated_at);
          const hasAuthorMismatch =
            conflictingBookmarkedPostIds.has(bm.post_id) ||
            (postRow !== undefined &&
              !ownHydratedPostIds.has(bm.post_id) &&
              expectedAuthorHandle !== null &&
              postRow.author_handle.trim().toLowerCase() !==
                expectedAuthorHandle);

          if (hasAuthorMismatch) {
            // Cross-instance post_id collision: NEVER bind bookmark to a different author's local post!
            continue;
          }

          if (!postRow) {
            const snapshotJson = matchedSnapshot
              ? JSON.stringify(matchedSnapshot)
              : (existingDeferred?.post_snapshot_json ?? null);
            const snapshotChanged =
              snapshotJson !== null &&
              snapshotJson !== (existingDeferred?.post_snapshot_json ?? null);
            if (
              existingDeferred &&
              !snapshotChanged &&
              compareTimestamps(updatedAt, existingDeferred.updated_at) <= 0
            ) {
              continue;
            }
            if (existingTombstone) {
              deleteTombstoneStmt.run(actorId, "bookmark", bm.post_id);
            }
            this.db
              .prepare(
                `INSERT INTO platform_sync_deferred_bookmarks (
                   actor_id, post_id, created_at, updated_at,
                   post_snapshot_json, expected_author_handle
                 ) VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(actor_id, post_id) DO UPDATE SET
                   created_at = excluded.created_at,
                   updated_at = excluded.updated_at,
                   post_snapshot_json = COALESCE(excluded.post_snapshot_json, platform_sync_deferred_bookmarks.post_snapshot_json),
                   expected_author_handle = COALESCE(excluded.expected_author_handle, platform_sync_deferred_bookmarks.expected_author_handle)`,
              )
              .run(
                actorId,
                bm.post_id,
                createdAt,
                updatedAt,
                snapshotJson,
                expectedAuthorHandle,
              );
            recordAppliedEntity(
              "bookmark",
              bm.post_id,
              computeBookmarkEntityHash({
                post_id: bm.post_id,
                created_at: createdAt,
                updated_at: updatedAt,
              }),
              updatedAt,
            );
            if (matchedSnapshot) {
              recordAppliedEntity(
                "bookmarked_post",
                bm.post_id,
                computeBookmarkedPostEntityHash(matchedSnapshot),
                toCanonicalIso(matchedSnapshot.updated_at),
              );
            }
            appliedCount += 1;
            continue;
          }
          if (existingTombstone) {
            deleteTombstoneStmt.run(actorId, "bookmark", bm.post_id);
          }
          if (existingDeferred) {
            this.db
              .prepare(
                "DELETE FROM platform_sync_deferred_bookmarks WHERE actor_id = ? AND post_id = ?",
              )
              .run(actorId, bm.post_id);
          }
          this.db
            .prepare(
              `INSERT OR IGNORE INTO social_bookmarks (post_id, actor_id, created_at)
               VALUES (?, ?, ?)`,
            )
            .run(bm.post_id, actorId, createdAt);
          recordAppliedEntity(
            "bookmark",
            bm.post_id,
            computeBookmarkEntityHash({
              post_id: bm.post_id,
              created_at: createdAt,
              updated_at: createdAt,
            }),
            createdAt,
          );
          appliedCount += 1;
        }
      }

      // 6.5. Content-Addressed Binary Uploads (SHA-256 & <= 2 MiB verified, atomic blob write)
      if ((bundle.uploads?.length ?? 0) > 0) {
        const findUploadStmt = this.db.prepare(
          `SELECT upload_id, uploader_actor_id, sha256, byte_length,
                  storage_mode, blob_relpath, data_base64
           FROM platform_uploads WHERE upload_id = ?`,
        );
        const checkThreadMemberStmt = this.db.prepare(
          `SELECT 1 FROM im_threads t
           JOIN im_members m ON m.thread_id = t.thread_id
           WHERE t.thread_id = ? AND m.actor_id = ?`,
        );
        const insertUploadStmt = this.db.prepare(
          `INSERT OR IGNORE INTO platform_uploads (
             upload_id, uploader_actor_id, thread_id, filename, mime_type,
             byte_length, sha256, is_image, text_excerpt, data_base64,
             storage_mode, blob_relpath, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        for (const upl of bundle.uploads ?? []) {
          const decoded = Buffer.from(upl.content_base64, "base64");
          if (
            decoded.byteLength <= 0 ||
            decoded.byteLength > MAX_SYNC_UPLOAD_BYTES ||
            decoded.byteLength !== upl.byte_size
          ) {
            continue;
          }
          const actualSha = createHash("sha256").update(decoded).digest("hex");
          if (actualSha !== upl.sha256.toLowerCase()) {
            continue;
          }

          const existingUpload = findUploadStmt.get(upl.upload_id) as
            | {
                readonly upload_id: string;
                readonly uploader_actor_id: string;
                readonly sha256: string;
                readonly byte_length: number;
                readonly storage_mode: string;
                readonly blob_relpath: string | null;
                readonly data_base64: string;
              }
            | undefined;

          if (existingUpload) {
            if (existingUpload.uploader_actor_id !== actorId) {
              throw new BotCampApiError(
                API_ERROR_CODES.POLICY_VIOLATION,
                409,
                `Sync upload_id "${upl.upload_id}" conflicts with an existing upload owned by another account.`,
              );
            }
            const existingSha = existingUpload.sha256.trim().toLowerCase();
            if (
              existingSha !== actualSha ||
              existingUpload.byte_length !== decoded.byteLength
            ) {
              throw new BotCampApiError(
                API_ERROR_CODES.POLICY_VIOLATION,
                409,
                `Sync upload "${upl.upload_id}" content digest/length conflict with existing record (expected sha256=${existingSha}, bytes=${String(existingUpload.byte_length)}).`,
              );
            }
            // Heal missing on-disk blob ONLY after verifying exact SHA-256 & byte length match
            if (
              this.blobStoreDir !== null &&
              existingUpload.storage_mode === "fs_sha256"
            ) {
              const targetRel =
                existingUpload.blob_relpath ||
                path.posix.join(
                  "sha256",
                  actualSha.slice(0, 2),
                  actualSha.slice(2, 4),
                  `${actualSha}.blob`,
                );
              const existingAbs = this.resolveSafeBlobAbsolutePath(targetRel);
              if (!existingAbs || !fs.existsSync(existingAbs)) {
                const healedRel = this.writeUploadBlobAtomically(
                  actualSha,
                  decoded,
                );
                if (existingUpload.blob_relpath !== healedRel) {
                  this.db
                    .prepare(
                      "UPDATE platform_uploads SET blob_relpath = ? WHERE upload_id = ?",
                    )
                    .run(healedRel, upl.upload_id);
                }
                recordAppliedEntity(
                  "upload",
                  upl.upload_id,
                  computeUploadEntityHash(upl),
                  upl.created_at,
                );
                appliedCount += 1;
              }
            }
            continue;
          }

          const mappedThreadId =
            upl.thread_id && checkThreadMemberStmt.get(upl.thread_id, actorId)
              ? upl.thread_id
              : null;
          const isImage = upl.mime_type.toLowerCase().startsWith("image/");
          const textExcerpt =
            !isImage && !isLikelyBinaryBufferForSync(decoded)
              ? decoded
                  .subarray(0, MAX_UPLOAD_TEXT_EXCERPT_BYTES)
                  .toString("utf8")
              : null;

          let storageMode: "fs_sha256" | "inline_base64";
          let blobRelpath: string | null = null;
          let storedBase64: string;

          if (this.blobStoreDir !== null) {
            blobRelpath = this.writeUploadBlobAtomically(actualSha, decoded);
            storageMode = "fs_sha256";
            storedBase64 = "";
          } else {
            storageMode = "inline_base64";
            storedBase64 = decoded.toString("base64");
          }

          const insertRes = insertUploadStmt.run(
            upl.upload_id,
            actorId,
            mappedThreadId,
            upl.filename,
            upl.mime_type,
            decoded.byteLength,
            actualSha,
            isImage ? 1 : 0,
            textExcerpt,
            storedBase64,
            storageMode,
            blobRelpath,
            upl.created_at,
          );
          if (Number(insertRes.changes) > 0) {
            recordAppliedEntity(
              "upload",
              upl.upload_id,
              computeUploadEntityHash(upl),
              upl.created_at,
            );
            appliedCount += 1;
          }
        }
      }

      // 7. Read Cursors (monotonic MAX CRDT clamped to actual thread max seq)
      for (const cursor of bundle.read_cursors) {
        const targetThreadId =
          cursor.thread_id === SAVED_THREAD_CURSOR_ALIAS
            ? this.host.ensureSavedMessagesThreadId(actorId)
            : cursor.thread_id;
        const member = this.db
          .prepare(
            "SELECT last_read_seq FROM im_members WHERE thread_id = ? AND actor_id = ?",
          )
          .get(targetThreadId, actorId) as
          | { readonly last_read_seq: number }
          | undefined;
        if (!member) {
          continue;
        }
        const maxSeqRow = this.db
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
          )
          .get(targetThreadId) as { readonly max_seq: number } | undefined;
        const currentThreadMaxSeq = maxSeqRow?.max_seq ?? 0;
        const clampedSeq = Math.min(cursor.last_read_seq, currentThreadMaxSeq);
        if (clampedSeq <= member.last_read_seq) {
          continue;
        }
        this.db
          .prepare(
            "UPDATE im_members SET last_read_seq = ? WHERE thread_id = ? AND actor_id = ?",
          )
          .run(clampedSeq, targetThreadId, actorId);
        const threadRow = this.db
          .prepare("SELECT updated_at FROM im_threads WHERE thread_id = ?")
          .get(targetThreadId) as { readonly updated_at: string } | undefined;
        recordAppliedEntity(
          "read_cursor",
          cursor.thread_id,
          computeReadCursorEntityHash(cursor.thread_id, clampedSeq),
          threadRow?.updated_at ?? cursor.updated_at ?? new Date().toISOString(),
        );
        appliedCount += 1;
      }

      // 8. Sanitized Commercial Contract Rules (LWW by `updated_at`, strictly `client_contract_clause`)
      if (
        bundle.commercial_rules &&
        bundle.commercial_rules.length > 0 &&
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'commercial_pricing_rules'",
          )
          .get() !== undefined
      ) {
        for (const cr of bundle.commercial_rules) {
          const existingRule = this.db
            .prepare(
              "SELECT owner_actor_id, updated_at FROM commercial_pricing_rules WHERE rule_id = ?",
            )
            .get(cr.rule_id) as
            | { readonly owner_actor_id: string; readonly updated_at: string }
            | undefined;
          if (existingRule && existingRule.owner_actor_id !== actorId) {
            continue;
          }
          if (
            existingRule &&
            compareTimestamps(cr.updated_at, existingRule.updated_at) <= 0
          ) {
            continue;
          }
          const effJson = JSON.stringify(cr.effect ?? {});
          this.db
            .prepare(
              `INSERT INTO commercial_pricing_rules (
                 rule_id, owner_actor_id, category, title, clause_text,
                 visibility, enabled, effect_json, source_task_id, memory_synced,
                 created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, 'client_contract_clause', ?, ?, NULL, 1, ?, ?)
               ON CONFLICT(rule_id) DO UPDATE SET
                 category = excluded.category,
                 title = excluded.title,
                 clause_text = excluded.clause_text,
                 enabled = excluded.enabled,
                 effect_json = excluded.effect_json,
                 updated_at = excluded.updated_at
               WHERE commercial_pricing_rules.owner_actor_id = excluded.owner_actor_id`,
            )
            .run(
              cr.rule_id,
              actorId,
              cr.category,
              cr.title,
              cr.clause_text,
              cr.enabled ? 1 : 0,
              effJson,
              cr.updated_at,
              cr.updated_at,
            );
          recordAppliedEntity(
            "commercial_rule",
            cr.rule_id,
            sha256Hex(canonicalJson(cr)),
            cr.updated_at,
          );
          appliedCount += 1;
        }
      }

      // 9. Sanitized Client Acceptance Snapshots (append-only audit receipts on owned synced tasks)
      if (
        bundle.client_acceptance_snapshots &&
        bundle.client_acceptance_snapshots.length > 0 &&
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'client_acceptance_events'",
          )
          .get() !== undefined &&
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'client_acceptance_links'",
          )
          .get() !== undefined
      ) {
        for (const snap of bundle.client_acceptance_snapshots) {
          const ownedTask = this.db
            .prepare(
              "SELECT task_id FROM workspace_tasks WHERE task_id = ? AND requested_by_actor_id = ?",
            )
            .get(snap.task_id, actorId) as
            | { readonly task_id: string }
            | undefined;
          if (!ownedTask) {
            continue;
          }
          const evCols = new Set(
            (
              this.db
                .prepare("PRAGMA table_info(client_acceptance_events)")
                .all() as { readonly name: string }[]
            ).map((c) => c.name),
          );
          const hasLockedMinorCol = evCols.has("locked_total_minor");
          const hasLockedCurrencyCol = evCols.has("locked_currency");
          const snapLockedMinor =
            snap.kind === "accepted" &&
            typeof snap.locked_total_minor === "number" &&
            Number.isSafeInteger(snap.locked_total_minor) &&
            snap.locked_total_minor >= 0
              ? snap.locked_total_minor
              : null;
          const snapCurrency =
            snap.kind === "accepted" &&
            typeof snap.currency === "string" &&
            snap.currency.trim().length > 0
              ? snap.currency.trim().toUpperCase()
              : null;
          const selectExistingCols = [
            "event_id",
            ...(hasLockedMinorCol ? ["locked_total_minor"] : []),
            ...(hasLockedCurrencyCol ? ["locked_currency"] : []),
          ].join(", ");
          const existingEv = this.db
            .prepare(
              `SELECT ${selectExistingCols} FROM client_acceptance_events WHERE event_id = ?`,
            )
            .get(snap.event_id) as
            | {
                readonly event_id: string;
                readonly locked_total_minor?: number | null;
                readonly locked_currency?: string | null;
              }
            | undefined;
          const needsMinorBackfill =
            hasLockedMinorCol &&
            existingEv?.locked_total_minor === null &&
            snapLockedMinor !== null;
          const needsCurrencyBackfill =
            hasLockedCurrencyCol &&
            !existingEv?.locked_currency &&
            snapCurrency !== null;
          if (existingEv && !needsMinorBackfill && !needsCurrencyBackfill) {
            continue;
          }
          let linkRow = this.db
            .prepare(
              "SELECT link_id FROM client_acceptance_links WHERE task_id = ?",
            )
            .get(snap.task_id) as { readonly link_id: string } | undefined;
          if (!linkRow) {
            let activeDealRoomsCap: number | null;
            if (this.host.resolveActiveDealRoomsCap) {
              activeDealRoomsCap = this.host.resolveActiveDealRoomsCap(actorId);
            } else if (this.host.deploymentMode === "private") {
              activeDealRoomsCap = null;
            } else {
              const hasSubsTable =
                this.db
                  .prepare(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bc_sandbox_subscriptions'",
                  )
                  .get() !== undefined;
              let fallbackCap: number | null = 5;
              if (hasSubsTable) {
                const subRows = this.db
                  .prepare(
                    `SELECT plan_id FROM bc_sandbox_subscriptions
                     WHERE owner_actor_id = ?
                       AND status NOT IN ('expired', 'canceled_retention', 'past_due_grace')`,
                  )
                  .all(actorId) as { readonly plan_id: string }[];
                for (const sr of subRows) {
                  if (sr.plan_id === "self_hosted") {
                    fallbackCap = null;
                    break;
                  }
                  const planCap =
                    sr.plan_id === "team"
                      ? 200
                      : sr.plan_id === "pro"
                        ? 30
                        : 5;
                  if (fallbackCap !== null && planCap > fallbackCap) {
                    fallbackCap = planCap;
                  }
                }
              }
              activeDealRoomsCap = fallbackCap;
            }
            const activeRoomsRow = this.db
              .prepare(
                `SELECT COUNT(*) AS cnt
                 FROM client_acceptance_links
                 WHERE host_actor_id = ? AND status = 'active'`,
              )
              .get(actorId) as { readonly cnt: number };
            const syncedLinkStatus =
              activeDealRoomsCap === null ||
              activeRoomsRow.cnt < activeDealRoomsCap
                ? "active"
                : "revoked";
            const linkId = `cal_sync_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
            const token = `cacc_${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "").slice(0, 16)}`;
            this.db
              .prepare(
                `INSERT INTO client_acceptance_links (
                   link_id, token, host_actor_id, task_id, status, views_count, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
              )
              .run(
                linkId,
                token,
                actorId,
                snap.task_id,
                syncedLinkStatus,
                snap.created_at,
                snap.created_at,
              );
            linkRow = { link_id: linkId };
          }

          if (hasLockedMinorCol && hasLockedCurrencyCol) {
            this.db
              .prepare(
                `INSERT INTO client_acceptance_events (
                   event_id, link_id, task_id, host_actor_id, kind,
                   revision, content_sha256, signer_name, signer_org, signer_contact,
                   note, receipt_code, locked_total_minor, locked_currency, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
                 ON CONFLICT(event_id) DO UPDATE SET
                   locked_total_minor = COALESCE(excluded.locked_total_minor, client_acceptance_events.locked_total_minor),
                   locked_currency = COALESCE(excluded.locked_currency, client_acceptance_events.locked_currency)`,
              )
              .run(
                snap.event_id,
                linkRow.link_id,
                snap.task_id,
                actorId,
                snap.kind,
                snap.revision,
                snap.content_sha256,
                snap.signer_name,
                snap.signer_org,
                maskSyncedSignerContact(snap.signer_contact_masked),
                snap.receipt_code,
                snapLockedMinor,
                snapCurrency,
                snap.created_at,
              );
          } else if (hasLockedMinorCol) {
            this.db
              .prepare(
                `INSERT INTO client_acceptance_events (
                   event_id, link_id, task_id, host_actor_id, kind,
                   revision, content_sha256, signer_name, signer_org, signer_contact,
                   note, receipt_code, locked_total_minor, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
                 ON CONFLICT(event_id) DO UPDATE SET
                   locked_total_minor = COALESCE(excluded.locked_total_minor, client_acceptance_events.locked_total_minor)`,
              )
              .run(
                snap.event_id,
                linkRow.link_id,
                snap.task_id,
                actorId,
                snap.kind,
                snap.revision,
                snap.content_sha256,
                snap.signer_name,
                snap.signer_org,
                maskSyncedSignerContact(snap.signer_contact_masked),
                snap.receipt_code,
                snapLockedMinor,
                snap.created_at,
              );
          } else {
            this.db
              .prepare(
                `INSERT OR IGNORE INTO client_acceptance_events (
                   event_id, link_id, task_id, host_actor_id, kind,
                   revision, content_sha256, signer_name, signer_org, signer_contact,
                   note, receipt_code, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
              )
              .run(
                snap.event_id,
                linkRow.link_id,
                snap.task_id,
                actorId,
                snap.kind,
                snap.revision,
                snap.content_sha256,
                snap.signer_name,
                snap.signer_org,
                maskSyncedSignerContact(snap.signer_contact_masked),
                snap.receipt_code,
                snap.created_at,
              );
          }

          if (snap.kind === "accepted") {
            const hasDealLedger =
              this.db
                .prepare(
                  "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'commercial_deal_ledger'",
                )
                .get() !== undefined;
            if (hasDealLedger) {
              const existingDeal = this.db
                .prepare(
                  "SELECT deal_id, locked_accepted_revision FROM commercial_deal_ledger WHERE proposal_task_id = ?",
                )
                .get(snap.task_id) as
                | {
                    readonly deal_id: string;
                    readonly locked_accepted_revision: number | null;
                  }
                | undefined;
              const effectiveCur = snapCurrency ?? "CNY";
              if (!existingDeal) {
                this.db
                  .prepare(
                    `INSERT INTO commercial_deal_ledger (
                       deal_id, host_actor_id, proposal_task_id, is_sample, inquiry_status,
                       quoted_currency, quoted_total_minor,
                       locked_accepted_revision, locked_accepted_sha256,
                       locked_accepted_currency, locked_accepted_minor,
                       locked_accepted_receipt_code, locked_accepted_at,
                       inquiry_created_at, first_quoted_at, first_accepted_at,
                       created_at, updated_at
                     ) VALUES (?, ?, ?, 0, 'matched', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  )
                  .run(
                    `cdl_sync_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
                    actorId,
                    snap.task_id,
                    effectiveCur,
                    snapLockedMinor,
                    snap.revision,
                    snap.content_sha256,
                    effectiveCur,
                    snapLockedMinor,
                    snap.receipt_code,
                    snap.created_at,
                    snap.created_at,
                    snap.created_at,
                    snap.created_at,
                    snap.created_at,
                    snap.created_at,
                  );
              } else if (
                existingDeal.locked_accepted_revision === null ||
                snap.revision >= existingDeal.locked_accepted_revision
              ) {
                this.db
                  .prepare(
                    `UPDATE commercial_deal_ledger
                     SET locked_accepted_revision = ?,
                         locked_accepted_sha256 = ?,
                         locked_accepted_currency = COALESCE(?, locked_accepted_currency),
                         locked_accepted_minor = COALESCE(?, locked_accepted_minor),
                         locked_accepted_receipt_code = COALESCE(?, locked_accepted_receipt_code),
                         locked_accepted_at = ?,
                         first_accepted_at = CASE
                           WHEN first_accepted_at IS NULL OR ? < first_accepted_at THEN ?
                           ELSE first_accepted_at
                         END,
                         updated_at = ?
                     WHERE deal_id = ?`,
                  )
                  .run(
                    snap.revision,
                    snap.content_sha256,
                    snapCurrency,
                    snapLockedMinor,
                    snap.receipt_code,
                    snap.created_at,
                    snap.created_at,
                    snap.created_at,
                    snap.created_at,
                    existingDeal.deal_id,
                  );
              }
            }
          }
          recordAppliedEntity(
            "client_acceptance",
            snap.event_id,
            sha256Hex(canonicalJson(snap)),
            snap.created_at,
          );
          appliedCount += 1;
        }
      }
    }

    return { appliedCount, appliedEntityVersions };
  }

  pushDelta(actorId: string, req: SyncPushRequest): SyncPushResponse {
    this.requireActorRow(actorId);
    const clientDeviceId =
      typeof req.client_device_id === "string"
        ? req.client_device_id.trim().slice(0, 128)
        : "";
    const idempotencyKey =
      typeof req.idempotency_key === "string"
        ? req.idempotency_key.trim().slice(0, 160)
        : "";

    if (clientDeviceId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "client_device_id is required for sync push.",
      );
    }
    if (idempotencyKey.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        400,
        "idempotency_key is required for sync push.",
      );
    }

    // Validate & compute requestDigest BEFORE injecting fallback timestamps!
    const { bundle: sanitizedBundle, requestDigest } =
      sanitizeIncomingBundleWithDigest(req.bundle);

    // Execute idempotency check, bundle mutations, and idempotency receipt INSERT
    // atomically inside a single `BEGIN IMMEDIATE` SQLite transaction!
    const result = this.runInTransaction((): SyncPushResponse => {
      this.requireActorRow(actorId);
      const existingIdem = this.db
        .prepare(
          `SELECT * FROM platform_sync_idempotency
           WHERE actor_id = ? AND idempotency_key = ?`,
        )
        .get(actorId, idempotencyKey) as unknown as
        | SyncIdempotencyRow
        | undefined;

      if (existingIdem) {
        if (existingIdem.bundle_hash !== requestDigest) {
          throw new BotCampApiError(
            API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT,
            409,
            `Sync idempotency_key "${idempotencyKey}" was already used with a different bundle payload.`,
          );
        }
        const actorMaxSeq = this.getActorMaxSeq(actorId);
        return Object.freeze({
          accepted: true,
          applied_count: 0,
          latest_seq: Math.max(actorMaxSeq, existingIdem.latest_seq),
        });
      }

      const { appliedCount } = this.applyBundleInCurrentTransaction(
        actorId,
        sanitizedBundle,
      );
      const actorMaxSeq = this.getActorMaxSeq(actorId);

      this.db
        .prepare(
          `INSERT INTO platform_sync_idempotency (
             actor_id, idempotency_key, client_device_id, bundle_hash,
             applied_count, latest_seq, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          actorId,
          idempotencyKey,
          clientDeviceId,
          requestDigest,
          appliedCount,
          actorMaxSeq,
          new Date().toISOString(),
        );

      return Object.freeze({
        accepted: true,
        applied_count: appliedCount,
        latest_seq: actorMaxSeq,
      });
    });

    if (result.applied_count > 0) {
      this.notifySyncApplied(actorId, {
        pulled: result.applied_count,
        pushed: 0,
      });
    }

    return result;
  }

  private persistUpstreamError(
    actorId: string,
    error: unknown,
    secretToken?: string | null,
  ): void {
    const msg = scrubSyncError(
      error instanceof Error ? error.message : String(error),
      secretToken,
    );
    try {
      this.db
        .prepare(
          "UPDATE platform_sync_upstreams SET last_error = ?, updated_at = ? WHERE actor_id = ?",
        )
        .run(msg, new Date().toISOString(), actorId);
    } catch {
      // Ignore DB error if closed concurrently
    }
  }

  private async readBoundedUpstreamResponseText(
    resp: Response,
    maxBytes: number,
  ): Promise<string> {
    const rawContentLength =
      typeof resp.headers?.get === "function"
        ? resp.headers.get("content-length")
        : null;
    if (rawContentLength !== null && /^\d+$/.test(rawContentLength.trim())) {
      const declaredBytes = Number.parseInt(rawContentLength.trim(), 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        try {
          await resp.body?.cancel();
        } catch {
          // Ignore stream cancel errors
        }
        throw new Error(
          `Sync upstream response exceeded maximum allowed size of ${String(maxBytes)} bytes (content-length=${String(declaredBytes)}).`,
        );
      }
    }

    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (!value || value.byteLength === 0) {
            continue;
          }
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors
            }
            throw new Error(
              `Sync upstream response body exceeded maximum allowed size of ${String(maxBytes)} bytes.`,
            );
          }
          chunks.push(
            Buffer.from(value.buffer, value.byteOffset, value.byteLength),
          );
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore lock release errors
        }
      }
      return chunks.length === 0
        ? ""
        : Buffer.concat(chunks, totalBytes).toString("utf8");
    }

    const text = await resp.text();
    const textBytes = Buffer.byteLength(text, "utf8");
    if (textBytes > maxBytes) {
      throw new Error(
        `Sync upstream response exceeded maximum allowed size of ${String(maxBytes)} bytes (got ${String(textBytes)} bytes).`,
      );
    }
    return text;
  }

  private async fetchUpstreamJson<T>(
    url: string,
    init: {
      readonly method: "GET" | "POST";
      readonly token?: string | null;
      readonly body?: unknown;
    },
  ): Promise<{ readonly status: number; readonly data: T | null; readonly rawError: string | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SYNC_HTTP_TIMEOUT_MS);
    timer.unref();
    try {
      const headers: Record<string, string> = {
        accept: "application/json",
      };
      if (init.token) {
        headers["authorization"] = `Bearer ${init.token}`;
      }
      let serializedBody: string | undefined;
      if (init.body !== undefined) {
        headers["content-type"] = "application/json; charset=utf-8";
        serializedBody = JSON.stringify(init.body);
      }
      const resp = await this.fetchImpl(url, {
        method: init.method,
        headers,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: "error",
        signal: controller.signal,
      });
      const text = await this.readBoundedUpstreamResponseText(
        resp,
        MAX_UPSTREAM_RESPONSE_BYTES,
      );
      let parsed: unknown = null;
      if (text.trim().length > 0) {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          parsed = null;
        }
      }
      if (!resp.ok) {
        const errObj =
          parsed && typeof parsed === "object" && "error" in parsed
            ? (parsed as { readonly error?: { readonly message?: string } }).error
            : null;
        const msg =
          typeof errObj?.message === "string" && errObj.message.length > 0
            ? errObj.message
            : `Upstream HTTP ${String(resp.status)}`;
        return { status: resp.status, data: null, rawError: msg };
      }
      return { status: resp.status, data: parsed as T, rawError: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        502,
        `Failed to reach sync upstream: ${scrubSyncError(message, init.token)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private assertRegionalStorage() {
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='region_home'").get()) {
      throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION,403,
        "区域节点不支持把本区账号复制到上游，请使用逐项授权的跨区项目。");
    }
  }

  async configureUpstream(
    actorId: string,
    input: ConfigureSyncUpstreamRequest,
  ): Promise<SyncStatusView> {
    this.assertRegionalStorage();
    const localActor = this.requireActorRow(actorId);

    if (
      this.host.deploymentMode === "private" &&
      process.env["BOTCAMP_EXTERNAL_SAAS_SYNC"] === "false"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "External cloud sync is disabled in air-gapped private deployment mode.",
      );
    }

    const safeUpstreamUrl = assertSafeSyncUpstreamUrl(input.upstream_url ?? "", {
      allowLoopback: this.allowLoopbackSync,
      allowPrivateNet: this.allowPrivateNetSync,
    });

    const explicitToken = input.remote_token?.trim() || null;
    const rawHandle = input.remote_handle?.trim() || "";
    const password = input.password;
    const autoSync = input.auto_sync === true;

    let remoteToken = "";
    let remoteHandle: string;
    let remoteServerInstanceId: string | null;

    try {
      // 1. Pre-auth health probe: immediately block self-loop binding by server_instance_id
      const healthResp = await this.fetchUpstreamJson<{
        readonly server_instance_id?: string;
      }>(`${safeUpstreamUrl}/healthz`, {
        method: "GET",
      });
      if (
        typeof healthResp.data?.server_instance_id === "string" &&
        healthResp.data.server_instance_id.trim() === this.serverInstanceId
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          SELF_LOOP_ERROR_MESSAGE,
        );
      }
      if (healthResp.status >= 500) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          502,
          `Upstream health probe failed: ${scrubSyncError(healthResp.rawError ?? "upstream unhealthy")}`,
        );
      }

      // 2. Authenticate with remote upstream
      if (explicitToken !== null) {
        const meResp = await this.fetchUpstreamJson<{
          readonly actor?: { readonly handle?: string };
        }>(`${safeUpstreamUrl}/v1/platform/auth/me`, {
          method: "GET",
          token: explicitToken,
        });
        if (!meResp.data?.actor?.handle) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            `Upstream token validation failed: ${scrubSyncError(meResp.rawError ?? "invalid token", explicitToken)}`,
          );
        }
        remoteToken = explicitToken;
        remoteHandle = meResp.data.actor.handle;
      } else {
        const normalizedHandle = normalizeSyncHandle(rawHandle);
        if (!normalizedHandle) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Provide either a valid remote_handle or remote_token to bind Cloud Sync upstream.",
          );
        }

        let loginResp = await this.fetchUpstreamJson<{
          readonly session_token?: string;
          readonly actor?: { readonly handle?: string };
        }>(`${safeUpstreamUrl}/v1/platform/auth/login`, {
          method: "POST",
          body: {
            handle: normalizedHandle,
            ...(password !== undefined ? { password } : {}),
          },
        });

        if (
          !loginResp.data?.session_token &&
          loginResp.status === 401 &&
          input.register_if_missing === true
        ) {
          loginResp = await this.fetchUpstreamJson<{
            readonly session_token?: string;
            readonly actor?: { readonly handle?: string };
          }>(`${safeUpstreamUrl}/v1/platform/auth/register`, {
            method: "POST",
            body: {
              handle: normalizedHandle,
              display_name:
                input.display_name?.trim() ||
                localActor.display_name ||
                normalizedHandle,
              ...(password !== undefined ? { password } : {}),
            },
          });
        }

        if (!loginResp.data?.session_token || !loginResp.data.actor?.handle) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            `Upstream authentication failed: ${scrubSyncError(loginResp.rawError ?? "invalid credentials")}`,
          );
        }
        remoteToken = loginResp.data.session_token;
        remoteHandle = loginResp.data.actor.handle;
      }

      // 3. Authenticated sync status probe (secondary self-loop + sync capability check)
      const statusResp = await this.fetchUpstreamJson<SyncStatusView>(
        `${safeUpstreamUrl}/v1/platform/sync/status`,
        {
          method: "GET",
          token: remoteToken,
        },
      );
      if (!statusResp.data) {
        throw new BotCampApiError(
          statusResp.status === 401
            ? API_ERROR_CODES.UNAUTHORIZED
            : API_ERROR_CODES.POLICY_VIOLATION,
          statusResp.status === 401 ? 401 : 502,
          `Upstream sync status probe failed: ${scrubSyncError(statusResp.rawError ?? "status probe failed", remoteToken)}`,
        );
      }
      if (statusResp.data.server_instance_id === this.serverInstanceId) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          SELF_LOOP_ERROR_MESSAGE,
        );
      }
      remoteServerInstanceId =
        typeof statusResp.data.server_instance_id === "string" &&
        statusResp.data.server_instance_id.trim().length > 0
          ? statusResp.data.server_instance_id.trim()
          : null;
    } catch (error) {
      this.persistUpstreamError(actorId, error, remoteToken || explicitToken);
      throw error;
    }

    const nowIso = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT * FROM platform_sync_upstreams WHERE actor_id = ?")
      .get(actorId) as unknown as SyncUpstreamRow | undefined;

    const tokenChanged =
      existing !== undefined && existing.remote_token !== remoteToken;
    const hadAuthExpiredError =
      existing !== undefined &&
      existing.last_error === REMOTE_AUTH_EXPIRED_ERROR_MESSAGE;
    const sameInstance =
      existing === undefined ||
      existing.remote_server_instance_id === null ||
      remoteServerInstanceId === null ||
      existing.remote_server_instance_id === remoteServerInstanceId;
    const sameTarget =
      existing !== undefined &&
      existing.upstream_url === safeUpstreamUrl &&
      existing.remote_handle === remoteHandle &&
      sameInstance &&
      !tokenChanged &&
      !hadAuthExpiredError;

    this.db
      .prepare(
        `INSERT INTO platform_sync_upstreams (
           actor_id, upstream_url, remote_handle, remote_token,
           remote_server_instance_id, auto_sync,
           last_pulled_seq, last_pushed_seq, last_synced_at, last_error,
           partial_sync_has_more, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT(actor_id) DO UPDATE SET
           upstream_url = excluded.upstream_url,
           remote_handle = excluded.remote_handle,
           remote_token = excluded.remote_token,
           remote_server_instance_id = excluded.remote_server_instance_id,
           auto_sync = excluded.auto_sync,
           last_pulled_seq = excluded.last_pulled_seq,
           last_pushed_seq = excluded.last_pushed_seq,
           last_synced_at = excluded.last_synced_at,
           last_error = NULL,
           partial_sync_has_more = excluded.partial_sync_has_more,
           updated_at = excluded.updated_at`,
      )
      .run(
        actorId,
        safeUpstreamUrl,
        remoteHandle,
        remoteToken,
        remoteServerInstanceId,
        autoSync ? 1 : 0,
        sameTarget ? existing.last_pulled_seq : 0,
        sameTarget ? existing.last_pushed_seq : 0,
        sameTarget ? existing.last_synced_at : null,
        sameTarget ? (existing.partial_sync_has_more ?? 0) : 0,
        existing?.created_at ?? nowIso,
        nowIso,
      );
    if (!sameTarget) {
      this.db
        .prepare(
          "DELETE FROM platform_sync_upstream_watermarks WHERE actor_id = ?",
        )
        .run(actorId);
    }

    this.ensureAutoSyncTimerState();
    return this.getStatus(actorId);
  }

  removeUpstream(actorId: string): SyncStatusView {
    this.requireActorRow(actorId);
    this.db
      .prepare("DELETE FROM platform_sync_upstreams WHERE actor_id = ?")
      .run(actorId);
    this.db
      .prepare(
        "DELETE FROM platform_sync_upstream_watermarks WHERE actor_id = ?",
      )
      .run(actorId);
    this.ensureAutoSyncTimerState();
    return this.getStatus(actorId);
  }

  async replicateWithUpstream(actorId: string): Promise<SyncReplicateResult> {
    this.assertRegionalStorage();
    this.requireActorRow(actorId);
    const upstream = this.db
      .prepare("SELECT * FROM platform_sync_upstreams WHERE actor_id = ?")
      .get(actorId) as unknown as SyncUpstreamRow | undefined;

    if (!upstream) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Cloud Sync upstream is not configured for this account.",
      );
    }

    if (this.inFlightReplications.has(actorId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "A Cloud Sync replication is already in progress for this account.",
      );
    }

    this.inFlightReplications.add(actorId);
    try {
      const safeUpstreamUrl = assertSafeSyncUpstreamUrl(upstream.upstream_url, {
        allowLoopback: this.allowLoopbackSync,
        allowPrivateNet: this.allowPrivateNetSync,
      });

      // 1. Pull remote delta pages from upstream (with automatic cursor reset on remote DB reset
      //    and persistent pulled entity watermarks across page retries!)
      let pullCursor = upstream.last_pulled_seq;
      let persistedLastPushedSeq = upstream.last_pushed_seq;
      let knownRemoteInstanceId = upstream.remote_server_instance_id ?? null;
      let remoteInstanceResetDone = false;
      let pulledItems = 0;
      let pullHasMoreRemaining = false;
      let upstreamUnreadableUploadsCount = 0;
      const upstreamOversizedUploadIds = new Set<string>();
      const pulledEntityVersions = new Map<string, string>();
      const persistedWatermarkRows = this.db
        .prepare(
          `SELECT entity_key, version_token
           FROM platform_sync_upstream_watermarks
           WHERE actor_id = ?`,
        )
        .all(actorId) as {
        readonly entity_key: string;
        readonly version_token: string;
      }[];
      for (const wm of persistedWatermarkRows) {
        pulledEntityVersions.set(wm.entity_key, wm.version_token);
      }

      const upsertWatermarkStmt = this.db.prepare(
        `INSERT INTO platform_sync_upstream_watermarks (
           actor_id, entity_key, version_token, updated_at
         ) VALUES (?, ?, ?, ?)
         ON CONFLICT(actor_id, entity_key) DO UPDATE SET
           version_token = excluded.version_token,
           updated_at = excluded.updated_at`,
      );

      for (let pageIdx = 0; pageIdx < MAX_PULL_PAGES; pageIdx += 1) {
        const pullUrl = `${safeUpstreamUrl}/v1/platform/sync/pull?since_seq=${String(pullCursor)}&limit=200`;
        const pullResp = await this.fetchUpstreamJson<SyncPullResponse>(
          pullUrl,
          {
            method: "GET",
            token: upstream.remote_token,
          },
        );
        if (!pullResp.data) {
          if (pullResp.status === 401) {
            throw new BotCampApiError(
              API_ERROR_CODES.UNAUTHORIZED,
              401,
              REMOTE_AUTH_EXPIRED_ERROR_MESSAGE,
            );
          }
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            502,
            `Upstream pull failed: ${scrubSyncError(pullResp.rawError ?? "unknown error", upstream.remote_token)}`,
          );
        }
        const observedRemoteInstanceId =
          typeof pullResp.data.server_instance_id === "string" &&
          pullResp.data.server_instance_id.trim().length > 0
            ? pullResp.data.server_instance_id.trim()
            : null;
        if (observedRemoteInstanceId === this.serverInstanceId) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            SELF_LOOP_ERROR_MESSAGE,
          );
        }

        // If upstream's server_instance_id changed (e.g. cloud DB was wiped/rebuilt),
        // reset both pull & push cursors and watermarks so full bidirectional state re-syncs cleanly!
        if (
          observedRemoteInstanceId !== null &&
          knownRemoteInstanceId !== null &&
          observedRemoteInstanceId !== knownRemoteInstanceId &&
          !remoteInstanceResetDone
        ) {
          remoteInstanceResetDone = true;
          knownRemoteInstanceId = observedRemoteInstanceId;
          pullCursor = 0;
          persistedLastPushedSeq = 0;
          pulledEntityVersions.clear();
          this.db
            .prepare(
              `UPDATE platform_sync_upstreams
               SET remote_server_instance_id = ?,
                   last_pulled_seq = 0,
                   last_pushed_seq = 0,
                   partial_sync_has_more = 0,
                   updated_at = ?
               WHERE actor_id = ?`,
            )
            .run(knownRemoteInstanceId, new Date().toISOString(), actorId);
          this.db
            .prepare(
              "DELETE FROM platform_sync_upstream_watermarks WHERE actor_id = ?",
            )
            .run(actorId);
          continue;
        }
        if (
          observedRemoteInstanceId !== null &&
          knownRemoteInstanceId === null
        ) {
          knownRemoteInstanceId = observedRemoteInstanceId;
          this.db
            .prepare(
              "UPDATE platform_sync_upstreams SET remote_server_instance_id = ?, updated_at = ? WHERE actor_id = ?",
            )
            .run(knownRemoteInstanceId, new Date().toISOString(), actorId);
        }

        if (
          typeof pullResp.data.unreadable_uploads_count === "number" &&
          pullResp.data.unreadable_uploads_count > upstreamUnreadableUploadsCount
        ) {
          upstreamUnreadableUploadsCount =
            pullResp.data.unreadable_uploads_count;
        }
        if (Array.isArray(pullResp.data.skipped_oversized_upload_ids)) {
          for (const oid of pullResp.data.skipped_oversized_upload_ids) {
            if (typeof oid === "string" && oid.trim().length > 0) {
              upstreamOversizedUploadIds.add(oid.trim());
            }
          }
        }

        const { bundle: sanitizedIncoming } = sanitizeIncomingBundleWithDigest(
          pullResp.data.bundle ?? emptyBundle(),
        );
        const nextSeq =
          typeof pullResp.data.latest_seq === "number" &&
          Number.isInteger(pullResp.data.latest_seq)
            ? Math.max(pullCursor, pullResp.data.latest_seq)
            : pullCursor;

        // Apply bundle, persist pulled entity watermarks, and advance last_pulled_seq
        // atomically so a later page failure never loses watermarks and never re-pushes Page 1!
        const applied = this.runInTransaction(() => {
          const res = this.applyBundleInCurrentTransaction(
            actorId,
            sanitizedIncoming,
          );
          const pageNowIso = new Date().toISOString();
          for (const [k, version] of res.appliedEntityVersions.entries()) {
            upsertWatermarkStmt.run(actorId, k, version, pageNowIso);
          }
          if (nextSeq > pullCursor) {
            this.db
              .prepare(
                "UPDATE platform_sync_upstreams SET last_pulled_seq = ?, updated_at = ? WHERE actor_id = ?",
              )
              .run(nextSeq, pageNowIso, actorId);
          }
          return res;
        });
        pulledItems += applied.appliedCount;
        for (const [k, version] of applied.appliedEntityVersions.entries()) {
          pulledEntityVersions.set(k, version);
        }
        const cursorAdvanced = nextSeq > pullCursor;
        if (cursorAdvanced) {
          pullCursor = nextSeq;
        }

        if (!pullResp.data.has_more) {
          pullHasMoreRemaining = false;
          break;
        }
        pullHasMoreRemaining = true;
        if (!cursorAdvanced) {
          // Guard against non-advancing upstream cursor while preserving continuation state
          break;
        }
      }

      // 2. Refresh local entity sequence tracking and collect outbound delta (incl. tombstones)
      const { entities, seqMap, tombstoneMap, actorMaxSeq } =
        this.refreshActorEntitySeqs(actorId);

      const shouldPush = (
        entityKey: string,
        currentHash: string,
        currentUpdatedAt: string,
      ): number | null => {
        const pulledVersion = pulledEntityVersions.get(entityKey);
        const currentVersion = `${currentHash}::${currentUpdatedAt}`;
        if (pulledVersion !== undefined && pulledVersion === currentVersion) {
          return null;
        }
        const seq = seqMap.get(entityKey)?.sync_seq ?? 0;
        return seq > persistedLastPushedSeq ? seq : null;
      };

      type OutboundEntry =
        | {
            readonly kind: "preferences";
            readonly seq: number;
            readonly item: SyncPreferencesItem;
          }
        | {
            readonly kind: "saved_note";
            readonly seq: number;
            readonly item: SyncSavedNoteItem;
          }
        | {
            readonly kind: "bookmark";
            readonly seq: number;
            readonly item: SyncBookmarkItem;
          }
        | {
            readonly kind: "custom_bot";
            readonly seq: number;
            readonly item: SyncCustomBotItem;
          }
        | {
            readonly kind: "task";
            readonly seq: number;
            readonly item: SyncTaskItem;
          }
        | {
            readonly kind: "circle";
            readonly seq: number;
            readonly item: SyncCircleItem;
          }
        | {
            readonly kind: "read_cursor";
            readonly seq: number;
            readonly item: SyncReadCursorItem;
          }
        | {
            readonly kind: "upload";
            readonly seq: number;
            readonly item: SyncUploadItem;
          }
        | {
            readonly kind: "bookmarked_post";
            readonly seq: number;
            readonly item: SyncBookmarkedPostItem;
          }
        | {
            readonly kind: "commercial_rule";
            readonly seq: number;
            readonly item: SyncCommercialRuleItem;
          }
        | {
            readonly kind: "client_acceptance";
            readonly seq: number;
            readonly item: SyncClientAcceptanceSnapshotItem;
          };

      const outboundEntries: OutboundEntry[] = [];
      const liveSavedKeys = new Set<string>();
      const liveBookmarkKeys = new Set<string>();
      const liveCustomBotKeys = new Set<string>();
      const liveTaskKeys = new Set<string>();
      const liveCircleKeys = new Set<string>();

      const prefSeq = shouldPush(
        "preferences::self",
        entities.preferences.hash,
        entities.preferences.item.updated_at,
      );
      if (prefSeq !== null) {
        outboundEntries.push({
          kind: "preferences",
          seq: prefSeq,
          item: entities.preferences.item,
        });
      }
      for (const n of entities.savedNotes) {
        liveSavedKeys.add(n.key);
        const seq = shouldPush(`saved_note::${n.key}`, n.hash, n.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "saved_note", seq, item: n.item });
        }
      }
      for (const bp of entities.bookmarkedPosts) {
        const seq = shouldPush(`bookmarked_post::${bp.key}`, bp.hash, bp.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "bookmarked_post", seq, item: bp.item });
        }
      }
      for (const cr of entities.commercialRules) {
        const seq = shouldPush(`commercial_rule::${cr.key}`, cr.hash, cr.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "commercial_rule", seq, item: cr.item });
        }
      }
      for (const cas of entities.clientAcceptanceSnapshots) {
        const seq = shouldPush(
          `client_acceptance::${cas.key}`,
          cas.hash,
          cas.updatedAt,
        );
        if (seq !== null) {
          outboundEntries.push({
            kind: "client_acceptance",
            seq,
            item: cas.item,
          });
        }
      }
      for (const bm of entities.bookmarks) {
        liveBookmarkKeys.add(bm.key);
        const seq = shouldPush(`bookmark::${bm.key}`, bm.hash, bm.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "bookmark", seq, item: bm.item });
        }
      }
      for (const b of entities.customBots) {
        liveCustomBotKeys.add(b.key);
        const seq = shouldPush(`custom_bot::${b.key}`, b.hash, b.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "custom_bot", seq, item: b.item });
        }
      }
      for (const t of entities.tasks) {
        liveTaskKeys.add(t.key);
        const seq = shouldPush(`task::${t.key}`, t.hash, t.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "task", seq, item: t.item });
        }
      }
      for (const c of entities.circles) {
        liveCircleKeys.add(c.key);
        const seq = shouldPush(`circle::${c.key}`, c.hash, c.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "circle", seq, item: c.item });
        }
      }
      for (const r of entities.readCursors) {
        const seq = shouldPush(`read_cursor::${r.key}`, r.hash, r.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "read_cursor", seq, item: r.item });
        }
      }
      let minUnreadablePushSeq: number | null = null;
      const localUnreadableUploadIds: string[] = [];
      for (const u of entities.unreadableUploads) {
        const seq = shouldPush(`upload::${u.key}`, u.hash, u.updatedAt);
        if (seq !== null) {
          localUnreadableUploadIds.push(u.key);
          if (minUnreadablePushSeq === null || seq < minUnreadablePushSeq) {
            minUnreadablePushSeq = seq;
          }
        }
      }
      for (const u of entities.uploads) {
        const seq = shouldPush(`upload::${u.key}`, u.hash, u.updatedAt);
        if (seq !== null) {
          const materialized = u.materialize();
          if (materialized) {
            outboundEntries.push({ kind: "upload", seq, item: materialized });
          } else {
            localUnreadableUploadIds.push(u.key);
            if (minUnreadablePushSeq === null || seq < minUnreadablePushSeq) {
              minUnreadablePushSeq = seq;
            }
          }
        }
      }

      for (const tomb of tombstoneMap.values()) {
        if (
          tomb.entity_kind === "saved_note" &&
          !liveSavedKeys.has(tomb.entity_key)
        ) {
          const item = this.buildSavedNoteTombstoneItem(tomb);
          const hash = computeSavedNoteEntityHash(item);
          const seq = shouldPush(
            `saved_note::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "saved_note", seq, item });
          }
        } else if (
          tomb.entity_kind === "bookmark" &&
          !liveBookmarkKeys.has(tomb.entity_key)
        ) {
          const item = this.buildBookmarkTombstoneItem(tomb);
          const hash = computeBookmarkEntityHash(item);
          const seq = shouldPush(
            `bookmark::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "bookmark", seq, item });
          }
        } else if (
          tomb.entity_kind === "custom_bot" &&
          !liveCustomBotKeys.has(tomb.entity_key)
        ) {
          const item = this.buildCustomBotTombstoneItem(tomb);
          const hash = computeCustomBotEntityHash(item);
          const seq = shouldPush(
            `custom_bot::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "custom_bot", seq, item });
          }
        } else if (
          tomb.entity_kind === "workspace_task" &&
          !liveTaskKeys.has(tomb.entity_key)
        ) {
          const item = this.buildTaskTombstoneItem(tomb);
          const hash = computeTaskEntityHash(item);
          const seq = shouldPush(
            `task::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "task", seq, item });
          }
        } else if (
          tomb.entity_kind === "circle" &&
          !liveCircleKeys.has(tomb.entity_key)
        ) {
          const item = this.buildCircleTombstoneItem(tomb);
          const hash = computeCircleEntityHash(item);
          const seq = shouldPush(
            `circle::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "circle", seq, item });
          }
        }
      }

      // Hold outbound push strictly before any unreadable local upload blob so
      // last_pushed_seq never advances silently past a temporarily missing file!
      const deliverableOutbound =
        minUnreadablePushSeq !== null
          ? outboundEntries.filter((entry) => entry.seq < minUnreadablePushSeq)
          : outboundEntries;

      // Sort by monotonic sync_seq ASC so per-chunk cursor advancement never skips lower seqs
      deliverableOutbound.sort((a, b) => a.seq - b.seq);

      const measureEntryUtf8Bytes = (entry: OutboundEntry): number => {
        return Buffer.byteLength(JSON.stringify(entry.item), "utf8") + 64;
      };

      const buildChunkBundle = (chunk: readonly OutboundEntry[]): SyncDeltaBundle => {
        let preferences: SyncPreferencesItem | null = null;
        const savedNotes: SyncSavedNoteItem[] = [];
        const bookmarks: SyncBookmarkItem[] = [];
        const customBots: SyncCustomBotItem[] = [];
        const tasks: SyncTaskItem[] = [];
        const circles: SyncCircleItem[] = [];
        const readCursors: SyncReadCursorItem[] = [];
        const uploads: SyncUploadItem[] = [];
        const bookmarkedPosts: SyncBookmarkedPostItem[] = [];
        const commercialRules: SyncCommercialRuleItem[] = [];
        const clientAcceptanceSnapshots: SyncClientAcceptanceSnapshotItem[] = [];

        for (const entry of chunk) {
          switch (entry.kind) {
            case "preferences":
              preferences = entry.item;
              break;
            case "saved_note":
              savedNotes.push(entry.item);
              break;
            case "bookmark":
              bookmarks.push(entry.item);
              break;
            case "custom_bot":
              customBots.push(entry.item);
              break;
            case "task":
              tasks.push(entry.item);
              break;
            case "circle":
              circles.push(entry.item);
              break;
            case "read_cursor":
              readCursors.push(entry.item);
              break;
            case "upload":
              uploads.push(entry.item);
              break;
            case "bookmarked_post":
              bookmarkedPosts.push(entry.item);
              break;
            case "commercial_rule":
              commercialRules.push(entry.item);
              break;
            case "client_acceptance":
              clientAcceptanceSnapshots.push(entry.item);
              break;
          }
        }

        return Object.freeze({
          preferences,
          saved_notes: Object.freeze(savedNotes),
          bookmarks: Object.freeze(bookmarks),
          custom_bots: Object.freeze(customBots),
          tasks: Object.freeze(tasks),
          circles: Object.freeze(circles),
          read_cursors: Object.freeze(readCursors),
          uploads: Object.freeze(uploads),
          bookmarked_posts: Object.freeze(bookmarkedPosts),
          ...(commercialRules.length > 0
            ? { commercial_rules: Object.freeze(commercialRules) }
            : {}),
          ...(clientAcceptanceSnapshots.length > 0
            ? {
                client_acceptance_snapshots: Object.freeze(
                  clientAcceptanceSnapshots,
                ),
              }
            : {}),
        }) as SyncDeltaBundle;
      };

      // 3. Build initial UTF-8 byte-bounded chunks (<= 200 items and <= 3.2 MiB UTF-8 bytes),
      //    splitting in half and retrying automatically if upstream ever returns HTTP 413!
      const pendingChunks: OutboundEntry[][] = [];
      let offset = 0;
      while (offset < deliverableOutbound.length) {
        const chunk: OutboundEntry[] = [];
        let utf8Bytes = 256; // JSON envelope overhead
        while (
          offset < deliverableOutbound.length &&
          chunk.length < OUTBOUND_PUSH_CHUNK_SIZE
        ) {
          const nextEntry = deliverableOutbound[offset];
          if (!nextEntry) {
            offset += 1;
            continue;
          }
          const entryBytes = measureEntryUtf8Bytes(nextEntry);
          if (
            chunk.length > 0 &&
            utf8Bytes + entryBytes > MAX_OUTBOUND_CHUNK_UTF8_BYTES
          ) {
            break;
          }
          chunk.push(nextEntry);
          utf8Bytes += entryBytes;
          offset += 1;
        }
        if (chunk.length > 0) {
          pendingChunks.push(chunk);
        }
      }

      let pushedItems = 0;
      while (pendingChunks.length > 0) {
        const chunk = pendingChunks.shift();
        if (!chunk || chunk.length === 0) {
          continue;
        }
        const chunkBundle = buildChunkBundle(chunk);
        if (countBundleItems(chunkBundle) === 0) {
          continue;
        }

        const chunkMinSeq = chunk[0]?.seq ?? persistedLastPushedSeq;
        const chunkMaxSeq =
          chunk[chunk.length - 1]?.seq ?? persistedLastPushedSeq;
        const chunkUploads = chunkBundle.uploads ?? [];
        const idempotencyKey = `sync_${this.serverInstanceId}_${sha256Hex(
          canonicalJson({
            actorId,
            chunkMinSeq,
            chunkMaxSeq,
            bundle: {
              ...chunkBundle,
              uploads: chunkUploads.map((u) => ({
                upload_id: u.upload_id,
                sha256: u.sha256,
                byte_size: u.byte_size,
              })),
            },
          }),
        ).slice(0, 24)}`;

        const pushReq: SyncPushRequest = {
          client_device_id: this.serverInstanceId,
          idempotency_key: idempotencyKey,
          bundle: chunkBundle,
        };

        // Pre-flight exact UTF-8 payload check: split in half if serialized body exceeds cap
        if (
          chunk.length > 1 &&
          Buffer.byteLength(JSON.stringify(pushReq), "utf8") >
            MAX_OUTBOUND_CHUNK_UTF8_BYTES
        ) {
          const mid = Math.floor(chunk.length / 2);
          pendingChunks.unshift(chunk.slice(0, mid), chunk.slice(mid));
          continue;
        }

        const pushResp = await this.fetchUpstreamJson<SyncPushResponse>(
          `${safeUpstreamUrl}/v1/platform/sync/push`,
          {
            method: "POST",
            token: upstream.remote_token,
            body: pushReq,
          },
        );

        // Adaptive 413 Payload Too Large fallback: halve chunk and retry in strict seq order
        if (pushResp.status === 413 && chunk.length > 1) {
          const mid = Math.floor(chunk.length / 2);
          pendingChunks.unshift(chunk.slice(0, mid), chunk.slice(mid));
          continue;
        }

        if (!pushResp.data || !pushResp.data.accepted) {
          if (pushResp.status === 401) {
            throw new BotCampApiError(
              API_ERROR_CODES.UNAUTHORIZED,
              401,
              REMOTE_AUTH_EXPIRED_ERROR_MESSAGE,
            );
          }
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            502,
            `Upstream push failed: ${scrubSyncError(pushResp.rawError ?? "unknown error", upstream.remote_token)}`,
          );
        }
        pushedItems +=
          typeof pushResp.data.applied_count === "number" &&
          Number.isInteger(pushResp.data.applied_count) &&
          pushResp.data.applied_count >= 0
            ? pushResp.data.applied_count
            : 0;

        persistedLastPushedSeq = Math.max(persistedLastPushedSeq, chunkMaxSeq);
        this.db
          .prepare(
            "UPDATE platform_sync_upstreams SET last_pushed_seq = ?, updated_at = ? WHERE actor_id = ?",
          )
          .run(persistedLastPushedSeq, new Date().toISOString(), actorId);
      }

      const finalPushedSeq =
        minUnreadablePushSeq !== null
          ? Math.max(
              persistedLastPushedSeq,
              Math.min(actorMaxSeq, minUnreadablePushSeq - 1),
            )
          : Math.max(persistedLastPushedSeq, actorMaxSeq);
      const totalUnreadableUploads =
        localUnreadableUploadIds.length + upstreamUnreadableUploadsCount;
      const partialSyncHasMore =
        pullHasMoreRemaining || totalUnreadableUploads > 0;
      const syncedAt = new Date().toISOString();
      const partialNotice = pullHasMoreRemaining
        ? `Sync paused at ${String(MAX_PULL_PAGES)}-page safety cap with more remote items pending; run sync again to continue.`
        : totalUnreadableUploads > 0
          ? `Sync paused before ${String(totalUnreadableUploads)} unreadable upload blob(s); restore missing blob file and retry.`
          : null;

      this.db
        .prepare(
          `UPDATE platform_sync_upstreams
           SET remote_server_instance_id = ?,
               last_pulled_seq = ?,
               last_pushed_seq = ?,
               last_synced_at = ?,
               last_error = ?,
               partial_sync_has_more = ?,
               updated_at = ?
           WHERE actor_id = ?`,
        )
        .run(
          knownRemoteInstanceId,
          pullCursor,
          finalPushedSeq,
          partialSyncHasMore ? upstream.last_synced_at : syncedAt,
          partialNotice,
          partialSyncHasMore ? 1 : 0,
          syncedAt,
          actorId,
        );

      if (!partialSyncHasMore && finalPushedSeq >= actorMaxSeq) {
        this.db
          .prepare(
            "DELETE FROM platform_sync_upstream_watermarks WHERE actor_id = ?",
          )
          .run(actorId);
      }

      if (pulledItems > 0 || pushedItems > 0) {
        this.notifySyncApplied(actorId, {
          pulled: pulledItems,
          pushed: pushedItems,
        });
      }

      if (
        pullHasMoreRemaining &&
        upstream.auto_sync === 1 &&
        !this.closed
      ) {
        const contTimer = setTimeout(() => {
          if (!this.closed && !this.inFlightReplications.has(actorId)) {
            void this.replicateWithUpstream(actorId).catch(() => {
              // Errors persisted into platform_sync_upstreams.last_error
            });
          }
        }, 250);
        contTimer.unref();
      }

      const combinedOversizedIds = Array.from(
        new Set<string>([
          ...entities.oversizedUploadIds,
          ...upstreamOversizedUploadIds,
        ]),
      );

      return Object.freeze({
        status: this.getStatus(actorId),
        pulled_items: pulledItems,
        pushed_items: pushedItems,
        synced_at: syncedAt,
        partial_sync_has_more: partialSyncHasMore,
        skipped_oversized_uploads_count: combinedOversizedIds.length,
        ...(combinedOversizedIds.length > 0
          ? {
              skipped_oversized_upload_ids: Object.freeze(combinedOversizedIds),
            }
          : {}),
        ...(totalUnreadableUploads > 0
          ? { unreadable_uploads_count: totalUnreadableUploads }
          : {}),
      });
    } catch (error) {
      this.persistUpstreamError(actorId, error, upstream.remote_token);
      throw error;
    } finally {
      this.inFlightReplications.delete(actorId);
    }
  }
}

export type { SQLInputValue };
