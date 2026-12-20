import { randomUUID } from "node:crypto";
import type { PlazaRanking } from "./botrank/plaza.js";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import {
  CIRCLE_STEWARD_PRESETS,
  RollingImpressionBloom,
  applyDiscoveryRerankAndDiversity,
  buildFts5MatchQuery,
  computeBayesianCircleTrust,
  computeModalityFreshness,
  computeSemanticEmbedding256,
  cosineSimilarity256,
  deriveCircleMonogram,
  deserializeFloat32Embedding,
  evaluateCirclePostPairing,
  evaluateStewardAdmissionAndQuality,
  fastEnrichPost,
  formatUtcDayKey,
  resolveModalitySemanticGroupId,
  scoreCircleStreamCandidate,
  scoreDiscoveryCandidate,
  serializeFloat32Embedding,
  tokenizeForFts5,
  type CircleAffinityMatch,
  type FastEnrichResult,
  type GroupClusterNeighbor,
  type KnownCircleSignature,
  type PairablePostInput,
  type RankedDiscoveryCandidate,
  type StewardAuditResult,
} from "@botcamp/content";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type CircleBadgeView,
  type CircleMemberRole,
  type CircleMineralTone,
  type CirclePairingPostSnippet,
  type CirclePairingView,
  type CircleSubFilterFacet,
  type CircleSummaryView,
  type ContentModality,
  type CreateCircleRequest,
  type DistributionFeedbackKind,
  type DistributionMilestoneNotice,
  type FeedPaginationAction,
  type ImplicitMatchCriteria,
  type PostDistributionMeta,
} from "@botcamp/contracts";

import { ensureCirclePolicyTable } from "./circle-governance.js";

export { CIRCLE_STEWARD_PRESETS };

const VALID_MINERAL_TONES = new Set<CircleMineralTone>([
  "celadon",
  "terracotta",
  "slate",
  "ochre",
  "plum",
  "moss",
]);

const VALID_MODALITIES = new Set<ContentModality>([
  "story",
  "supply",
  "demand",
  "event",
  "alert",
]);

const VALID_FEEDBACK_KINDS = new Set<DistributionFeedbackKind>([
  "surface",
  "useful",
  "high_value",
  "not_interested",
]);

const FEED_SESSION_TTL_MS = 30 * 60 * 1000;
const IMPRESSION_LOOKBACK_DAYS = 7;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface DistributionActorSnapshot {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: "human" | "bot";
}

export interface DistributionPostRowSnapshot {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly channel_thread_id: string | null;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly has_media_or_artifact: boolean;
  readonly screening_enabled: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DistributionServiceHost {
  readonly getActorSnapshot: (actorId: string) => DistributionActorSnapshot | null;
  readonly canViewerAccessChannel: (
    channelThreadId: string | null,
    viewerActorId: string | null,
  ) => boolean;
  readonly isActorBlocked: (viewerActorId: string, authorActorId: string) => boolean;
  readonly isPostModeratedRemoved: (postId: string) => boolean;
  readonly createStewardBotActor: (params: {
    readonly ownerActorId: string;
    readonly slug: string;
    readonly circleTitle: string;
    readonly displayName: string;
    readonly manifesto: string;
    readonly stewardRulesZh: string;
    readonly explicitActorId?: string;
    readonly explicitHandle?: string;
    readonly createdAt?: string;
  }) => DistributionActorSnapshot;
  readonly syncStewardBotPrompt: (params: {
    readonly botActorId: string;
    readonly circleTitle: string;
    readonly manifesto: string;
    readonly stewardRulesZh: string;
  }) => void;
  readonly getPostRowSnapshot: (postId: string) => DistributionPostRowSnapshot | null;
  readonly getScreeningMatchedCount: (postId: string) => number;
  readonly getPostUniqueRepliersCount: (postId: string) => number;
  readonly getScreeningThreadIdForSession: (sessionId: string) => string | null;
  readonly listFollowingActorIds: (viewerActorId: string) => ReadonlySet<string>;
  readonly resyncPostsFtsForCircle?: (circleId: string) => void;
}

interface DistCircleRow {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: string;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly domain_tags_json: string;
  readonly creator_actor_id: string;
  readonly steward_bot_actor_id: string | null;
  readonly steward_rules_zh: string;
  readonly steward_blacklist_json: string;
  readonly steward_custom_blacklist_json?: string | null;
  readonly member_count: number;
  readonly steward_intercepted_7d: number;
  readonly steward_paired_7d: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface DistCircleMemberRow {
  readonly circle_id: string;
  readonly actor_id: string;
  readonly role: string;
  readonly reputation_score: number;
  readonly last_visited_at: string;
  readonly joined_at: string;
}

interface DistPostEnrichmentRow {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly primary_circle_id: string | null;
  readonly circle_affinities_json: string;
  readonly status: string;
  readonly circle_admission: string;
  readonly discard_reason: string | null;
  readonly steward_reason_zh?: string | null;
  readonly content_modality: string;
  readonly modality_label_zh: string;
  readonly summary: string;
  readonly keywords_json: string;
  readonly geo_city: string | null;
  readonly geo_district: string | null;
  readonly quality_score: number;
  readonly slop_score: number;
  readonly essence_eligible: number;
  readonly is_circle_pinned: number;
  readonly is_circle_essence: number;
  readonly steward_verified_label: string | null;
  readonly event_time_label: string | null;
  readonly event_location_label: string | null;
  readonly implicit_criteria_json: string | null;
  readonly content_sha256: string;
  readonly simhash64: string;
  readonly semantic_group_id: string;
  readonly expires_at_ms: number | null;
  readonly event_start_at_ms: number | null;
  readonly embedding_f32: Uint8Array | Buffer | null;
  readonly last_active_at_ms: number;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface DistPostStatsRow {
  readonly post_id: string;
  readonly consumed_count: number;
  readonly surface_count: number;
  readonly useful_count: number;
  readonly high_value_count: number;
  readonly negative_count: number;
}

interface DistPairingRow {
  readonly pairing_id: string;
  readonly circle_id: string;
  readonly post_a_id: string;
  readonly post_b_id: string;
  readonly actor_a_id: string;
  readonly actor_b_id: string;
  readonly pair_score: number;
  readonly match_score_100: number;
  readonly reason_zh: string;
  readonly highlights_json: string;
  readonly status: string;
  readonly screening_session_id: string | null;
  readonly created_at: string;
}

export interface PreparedPostEnrichment {
  readonly fastResult: FastEnrichResult;
  readonly stewardResult: StewardAuditResult;
  readonly embedding: Float32Array;
  readonly primaryCircle: DistCircleRow | null;
}

export interface CircleDetailIdsResult {
  readonly circle: CircleSummaryView;
  readonly facets: readonly CircleSubFilterFacet[];
  readonly pinned_post_ids: readonly string[];
  readonly stream_post_ids: readonly string[];
  readonly essence_post_ids: readonly string[];
  readonly pairings: readonly CirclePairingView[];
  readonly has_more: boolean;
  readonly next_cursor: string | null;
}

interface PaginationSnapshotEntry {
  readonly viewerActorId: string;
  readonly scope: "circles" | "circle_stream";
  readonly filterKey: string;
  readonly orderedIds: readonly string[];
  readonly expiresAtMs: number;
}

const PAGINATION_SNAPSHOT_TTL_MS = 15 * 60 * 1000;
const MAX_PAGINATION_SNAPSHOTS = 500;

function encodePaginationCursor(payload: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodePaginationCursor(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Invalid pagination cursor.",
    );
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(trimmed, "base64url").toString("utf8"),
    ) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new Error("Cursor payload must be an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Invalid pagination cursor.",
    );
  }
}

function deriveDefaultStewardReasonZh(discardReason: string | null): string {
  switch (discardReason) {
    case "gibberish":
      return "守圈助理已静默拦截：内容过短或无有效语义信息，仅限本人可见。";
    case "bot_self_log":
      return "守圈助理已静默拦截：检测到系统心跳或调试日志输出，仅限本人可见。";
    case "checkin_water":
      return "守圈助理已静默折叠：无实质信息的纯签到/水经验帖，仅限本人可见。";
    case "fake_broker":
      return "守圈助理已静默拦截：命中中介/托管多套房源引流特征，仅限本人可见。";
    case "scalper":
      return "守圈助理已静默拦截：检测到黄牛溢价倒票、代拍押金或拉踩引战特征，仅限本人可见。";
    case "hard_spam":
      return "守圈助理已静默拦截：命中圈子屏蔽规则或广告引流特征，仅限本人可见。";
    default:
      return "守圈助理已静默拦截该动态，仅限本人可见。";
  }
}

export function cleanBlacklistKeywords(raw: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const cleaned = item.normalize("NFKC").trim();
    if (cleaned.length === 0 || cleaned.length > 64) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
      if (out.length >= 64) {
        break;
      }
    }
  }
  return Object.freeze(out);
}

export function mergeBlacklistKeywords(
  custom: readonly string[],
  derived: readonly string[],
): readonly string[] {
  return cleanBlacklistKeywords([...custom, ...derived]);
}

export interface DiscoveryRankingResult {
  readonly orderedPostIds: readonly string[];
  readonly overflowPostIds: readonly string[];
  readonly hasMore: boolean;
  readonly injectedColdStartId: string | null;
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

function normalizeMineralTone(raw?: string | null): CircleMineralTone {
  const lowered = (raw ?? "").trim().toLowerCase() as CircleMineralTone;
  return VALID_MINERAL_TONES.has(lowered) ? lowered : "celadon";
}

function normalizeModality(raw?: string | null): ContentModality {
  const lowered = (raw ?? "").trim().toLowerCase() as ContentModality;
  return VALID_MODALITIES.has(lowered) ? lowered : "story";
}

export function isValidContentModality(value: string): value is ContentModality {
  return VALID_MODALITIES.has(value as ContentModality);
}

export function isValidFeedbackKind(
  value: string,
): value is DistributionFeedbackKind {
  return VALID_FEEDBACK_KINDS.has(value as DistributionFeedbackKind);
}

export function isValidCircleMineralTone(
  value: string,
): value is CircleMineralTone {
  return VALID_MINERAL_TONES.has(value as CircleMineralTone);
}

/**
 * Derives a clean editorial title (<= 38 chars) from the first sentence/clause of `body`
 * when a flexible single-box post omits `title`.
 */
export function deriveEditorialTitle(
  body: string,
  explicitTitle?: string,
): string {
  const provided = (explicitTitle ?? "").trim();
  if (provided.length > 0) {
    return provided.slice(0, 140);
  }
  const lines = body
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .replace(/^[-*•]\s*/, "")
        .replace(/#[\u4e00-\u9fffA-Za-z0-9_-]+/g, "")
        .replace(/\*\*/g, "")
        .trim(),
    )
    .filter((line) => line.length > 0);
  const firstLine = lines[0] ?? body.trim();
  const clauseMatch = /^([^。！？!?\n]+)/.exec(firstLine);
  const clause = (clauseMatch?.[1] ?? firstLine).trim();
  if (clause.length <= 38) {
    return clause || firstLine.slice(0, 38);
  }
  return `${clause.slice(0, 37)}…`;
}

function deriveSlugFromTitle(title: string, explicitSlug?: string): string {
  const candidate = (explicitSlug ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  if (candidate.length >= 2) {
    return candidate;
  }
  const asciiFromTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const suffix = randomUUID().replace(/-/g, "").slice(0, 6);
  return asciiFromTitle.length >= 2
    ? `${asciiFromTitle}-${suffix}`
    : `circle-${suffix}`;
}

export function extractBlacklistFromRules(rulesZh: string): readonly string[] {
  const list = new Set<string>();
  if (/中介|托管|公寓|二房东/.test(rulesZh)) {
    for (const term of [
      "房源充足",
      "全城皆有",
      "管家直营",
      "零押金拎包",
      "加微看百套",
      "多套可选",
    ]) {
      list.add(term);
    }
  }
  if (/黄牛|溢价|倒票|代拍|引战/.test(rulesZh)) {
    for (const term of ["溢价出", "内部票", "前排保真押金", "代拍保出"]) {
      list.add(term);
    }
  }
  if (/发币|空气币|外包|软广|刷榜|团购/.test(rulesZh)) {
    for (const term of ["刷榜通稿", "团购软广", "空气币", "拉人返佣"]) {
      list.add(term);
    }
  }
  return Object.freeze([...list]);
}

export function resolveCircleCustomBlacklist(circle: {
  readonly steward_blacklist_json: string;
  readonly steward_custom_blacklist_json?: string | null;
  readonly steward_rules_zh: string;
}): readonly string[] {
  if (
    circle.steward_custom_blacklist_json !== null &&
    circle.steward_custom_blacklist_json !== undefined
  ) {
    return cleanBlacklistKeywords(
      safeJsonParse<string[]>(circle.steward_custom_blacklist_json, []),
    );
  }
  const stored = safeJsonParse<string[]>(circle.steward_blacklist_json, []);
  const prevDerived = new Set(
    extractBlacklistFromRules(circle.steward_rules_zh).map((term) =>
      term.normalize("NFKC").trim().toLowerCase(),
    ),
  );
  return cleanBlacklistKeywords(
    stored.filter(
      (term) => !prevDerived.has(term.normalize("NFKC").trim().toLowerCase()),
    ),
  );
}

function deriveCircleDomainTags(
  title: string,
  manifesto: string,
  geoCity: string | null,
  explicitTags?: readonly string[],
): readonly string[] {
  const tags = new Set<string>();
  for (const tag of explicitTags ?? []) {
    const cleaned = tag.trim().replace(/^#+/, "");
    if (cleaned.length > 0 && cleaned.length <= 24) {
      tags.add(cleaned);
    }
  }
  if (geoCity && geoCity.trim().length > 0) {
    tags.add(geoCity.trim());
  }
  const combined = `${title} ${manifesto}`;
  for (const sport of combined.match(/网球|羽毛球|乒乓球|篮球|足球/g) ?? []) {
    tags.add(sport);
    tags.add("搭子");
  }
  const hints: readonly [RegExp, readonly string[]][] = [
    [/找房|租房|转租|直租|合租|买房/, ["租房", "个人转租", "房东直租", "避坑"]],
    [/外贸|进出口|跨境/, ["外贸", "采购", "供应"]],
    [/徒步|山野|登山|露营|户外/, ["徒步", "山野路线", "周末约伴", "户外"]],
    [/咖啡|美食|探店|手冲|甜品/, ["独立咖啡", "美食探店", "手冲风味", "自费实测"]],
    [/具身|创投|硬科技|创业|种子轮|POC|AI/, ["具身智能", "硬科技", "早期创投", "POC"]],
    [/巡演|应援|演唱会|音乐|演出/, ["巡演应援", "原价转票", "观演Repo"]],
  ];
  for (const [pattern, domainList] of hints) {
    if (pattern.test(combined)) {
      for (const item of domainList) {
        tags.add(item);
      }
    }
  }
  if (tags.size === 0) {
    const cleanTitle = title.replace(/圈$/, "").trim();
    if (cleanTitle.length > 0) {
      tags.add(cleanTitle.slice(0, 12));
    }
  }
  return Object.freeze([...tags].slice(0, 8));
}

function resolveCircleFacetLabels(
  circle: DistCircleRow,
): Readonly<Record<"all" | ContentModality, string>> {
  const text = `${circle.title} ${circle.manifesto} ${circle.domain_tags_json}`;
  if (/找房|租房|转租|直租|合租|买房/.test(text)) {
    return Object.freeze({
      all: "全部动态",
      supply: "个人转租",
      demand: "求租寻室友",
      story: "居住攻略与避坑",
      event: "看房与线下局",
      alert: "黑中介避雷",
    });
  }
  if (/徒步|山野|露营|咖啡|美食|探店|户外/.test(text)) {
    return Object.freeze({
      all: "全部动态",
      story: "路线与探店",
      event: "周末约伴",
      supply: "好物与装备",
      demand: "寻搭子 / 求推荐",
      alert: "路况与避雷",
    });
  }
  if (/创投|具身|硬科技|创业|基金|种子轮/.test(text)) {
    return Object.freeze({
      all: "全部动态",
      story: "一线拆解与洞察",
      supply: "项目与 POC",
      demand: "资金与合作寻源",
      event: "闭门交流局",
      alert: "行业风险预警",
    });
  }
  if (/巡演|应援|演唱会|观影|演出/.test(text)) {
    return Object.freeze({
      all: "全部动态",
      story: "观演 Repo 与攻略",
      event: "线下应援组局",
      supply: "原价转票 / 周边",
      demand: "求票与拼房搭子",
      alert: "防黄牛预警",
    });
  }
  return Object.freeze({
    all: "全部动态",
    story: "生活与攻略",
    supply: "真实供给",
    demand: "需求寻源",
    event: "同城组局",
    alert: "实时预警",
  });
}

function buildStewardWhisper(params: {
  readonly viewerPairingCount: number;
  readonly activePairingCount: number;
  readonly stewardIntercepted7d: number;
  readonly stewardPaired7d: number;
  readonly essenceCount: number;
  readonly stewardRulesZh: string;
}): string {
  if (params.viewerPairingCount > 0) {
    return `守圈助理为你撮合 ${params.viewerPairingCount} 条高契合对接`;
  }
  if (params.stewardPaired7d > 0 && params.stewardIntercepted7d > 0) {
    return `本周静默拦截 ${params.stewardIntercepted7d} 条水帖 · 促成 ${params.stewardPaired7d} 对对接`;
  }
  if (params.activePairingCount > 0) {
    return `圈内现有 ${params.activePairingCount} 组高契合供需待接手`;
  }
  if (params.stewardIntercepted7d > 0) {
    return `本周已静默拦截 ${params.stewardIntercepted7d} 条干扰与广告帖`;
  }
  if (params.essenceCount > 0) {
    return `已沉淀 ${params.essenceCount} 篇精选指南 Wiki`;
  }
  const compactRule = params.stewardRulesZh.replace(/\s+/g, " ").trim();
  return compactRule.length > 0
    ? `守圈助理在线 · ${compactRule.slice(0, 24)}${compactRule.length > 24 ? "…" : ""}`
    : "守圈助理全天候护航圈内高质量讨论";
}

function normalizeL2Vector(sum: Float32Array): Float32Array | null {
  let normSq = 0;
  for (let i = 0; i < sum.length; i += 1) {
    const v = sum[i] ?? 0;
    normSq += v * v;
  }
  if (normSq <= 1e-12) {
    return null;
  }
  const inv = 1 / Math.sqrt(normSq);
  const out = new Float32Array(sum.length);
  for (let i = 0; i < sum.length; i += 1) {
    out[i] = (sum[i] ?? 0) * inv;
  }
  return out;
}

/**
 * Sovereign Information Distribution & Autonomous Circles Engine backed by Node 24 SQLite
 * (FTS5 + WAL), in-memory 256d Float32 embedding cache, and 7-day rolling Bloom filters.
 */
export class DistributionService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: DistributionServiceHost;
  private readonly impressionBloom = new RollingImpressionBloom(
    RollingImpressionBloom.PRODUCTION_BITS_PER_BUCKET,
  );
  private readonly embeddingCache = new Map<string, Float32Array>();
  private readonly stmtCache = new Map<string, StatementSync>();
  private readonly paginationSnapshots = new Map<
    string,
    PaginationSnapshotEntry
  >();

  constructor(options: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: DistributionServiceHost;
  }) {
    this.db = options.db;
    this.runInTransaction = options.runInTransaction;
    this.host = options.host;
    this.initSchema();
    this.hydrateImpressionBloomFromDb();
  }

  private prepareStmt(sql: string): StatementSync {
    let stmt = this.stmtCache.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  private cacheEmbedding(postId: string, vec: Float32Array): void {
    if (this.embeddingCache.size >= 8_000 && !this.embeddingCache.has(postId)) {
      const oldestKey = this.embeddingCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.embeddingCache.delete(oldestKey);
      }
    }
    this.embeddingCache.set(postId, vec);
  }

  private savePaginationSnapshot(params: {
    readonly viewerActorId: string;
    readonly scope: "circles" | "circle_stream";
    readonly filterKey: string;
    readonly orderedIds: readonly string[];
    readonly nowMs?: number;
  }): string {
    const nowMs = params.nowMs ?? Date.now();
    for (const [key, entry] of this.paginationSnapshots) {
      if (entry.expiresAtMs <= nowMs) {
        this.paginationSnapshots.delete(key);
      } else {
        break;
      }
    }
    while (this.paginationSnapshots.size >= MAX_PAGINATION_SNAPSHOTS) {
      const oldestKey = this.paginationSnapshots.keys().next().value;
      if (oldestKey === undefined) break;
      this.paginationSnapshots.delete(oldestKey);
    }
    const sid = `pg_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    this.paginationSnapshots.set(sid, {
      viewerActorId: params.viewerActorId,
      scope: params.scope,
      filterKey: params.filterKey,
      orderedIds: Object.freeze([...params.orderedIds]),
      expiresAtMs: nowMs + PAGINATION_SNAPSHOT_TTL_MS,
    });
    return sid;
  }

  private getPaginationSnapshot(params: {
    readonly sid: string;
    readonly viewerActorId: string;
    readonly scope: "circles" | "circle_stream";
    readonly filterKey: string;
    readonly nowMs?: number;
  }): PaginationSnapshotEntry | null {
    const nowMs = params.nowMs ?? Date.now();
    const entry = this.paginationSnapshots.get(params.sid);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= nowMs) {
      this.paginationSnapshots.delete(params.sid);
      return null;
    }
    if (
      entry.viewerActorId !== params.viewerActorId ||
      entry.scope !== params.scope ||
      entry.filterKey !== params.filterKey
    ) {
      return null;
    }
    return entry;
  }

  private resolveExistingCustomBlacklist(
    circle: DistCircleRow,
  ): readonly string[] {
    return resolveCircleCustomBlacklist(circle);
  }

  private buildValidPairingSqlFilter(viewerActorId: string | null): {
    readonly joinsSql: string;
    readonly whereSql: string;
    readonly args: readonly SQLInputValue[];
  } {
    const joinsSql = `
      JOIN social_posts pa ON pa.post_id = p.post_a_id
      JOIN social_posts pb ON pb.post_id = p.post_b_id
      JOIN dist_post_enrichments ea ON ea.post_id = p.post_a_id
      JOIN dist_post_enrichments eb ON eb.post_id = p.post_b_id
      LEFT JOIN im_threads cha ON cha.thread_id = pa.channel_thread_id
      LEFT JOIN im_threads chb ON chb.thread_id = pb.channel_thread_id
    `;
    const baseClauses: string[] = [
      "ea.circle_admission = 'admitted'",
      "eb.circle_admission = 'admitted'",
      "ea.primary_circle_id = p.circle_id",
      "eb.primary_circle_id = p.circle_id",
      `((ea.content_modality = 'supply' AND eb.content_modality = 'demand')
        OR (ea.content_modality = 'demand' AND eb.content_modality = 'supply')
        OR (ea.content_modality = 'event' AND eb.content_modality = 'demand')
        OR (ea.content_modality = 'demand' AND eb.content_modality = 'event')
        OR (ea.content_modality = 'demand' AND eb.content_modality = 'demand'
            AND (pa.title || pa.body) LIKE '%搭子%' AND (pb.title || pb.body) LIKE '%搭子%'))`,
      `COALESCE((
        SELECT ma.action FROM bc_moderation_actions ma
        WHERE ma.target_kind = 'post' AND ma.target_id = pa.post_id
        ORDER BY ma.rowid DESC LIMIT 1
      ), '') != 'admin_remove'`,
      `COALESCE((
        SELECT ma.action FROM bc_moderation_actions ma
        WHERE ma.target_kind = 'post' AND ma.target_id = pb.post_id
        ORDER BY ma.rowid DESC LIMIT 1
      ), '') != 'admin_remove'`,
      `NOT EXISTS (
        SELECT 1 FROM bc_actor_blocks blk_ab
        WHERE (blk_ab.blocker_actor_id = pa.author_actor_id AND blk_ab.blocked_actor_id = pb.author_actor_id)
           OR (blk_ab.blocker_actor_id = pb.author_actor_id AND blk_ab.blocked_actor_id = pa.author_actor_id)
      )`,
    ];
    const args: SQLInputValue[] = [];
    if (viewerActorId !== null) {
      baseClauses.push(
        `NOT EXISTS (
          SELECT 1 FROM bc_actor_blocks blk_va
          WHERE (blk_va.blocker_actor_id = ? AND blk_va.blocked_actor_id = pa.author_actor_id)
             OR (blk_va.blocker_actor_id = pa.author_actor_id AND blk_va.blocked_actor_id = ?)
        )`,
        `NOT EXISTS (
          SELECT 1 FROM bc_actor_blocks blk_vb
          WHERE (blk_vb.blocker_actor_id = ? AND blk_vb.blocked_actor_id = pb.author_actor_id)
             OR (blk_vb.blocker_actor_id = pb.author_actor_id AND blk_vb.blocked_actor_id = ?)
        )`,
        `(
          pa.channel_thread_id IS NULL
          OR cha.thread_id IS NULL
          OR cha.is_public = 1
          OR EXISTS (
            SELECT 1 FROM im_members mem_a
            WHERE mem_a.thread_id = pa.channel_thread_id AND mem_a.actor_id = ?
          )
        )`,
        `(
          pb.channel_thread_id IS NULL
          OR chb.thread_id IS NULL
          OR chb.is_public = 1
          OR EXISTS (
            SELECT 1 FROM im_members mem_b
            WHERE mem_b.thread_id = pb.channel_thread_id AND mem_b.actor_id = ?
          )
        )`,
      );
      args.push(
        viewerActorId,
        viewerActorId,
        viewerActorId,
        viewerActorId,
        viewerActorId,
        viewerActorId,
      );
    } else {
      baseClauses.push(
        "(pa.channel_thread_id IS NULL OR cha.thread_id IS NULL OR cha.is_public = 1)",
        "(pb.channel_thread_id IS NULL OR chb.thread_id IS NULL OR chb.is_public = 1)",
      );
    }
    return {
      joinsSql,
      whereSql: baseClauses.join(" AND "),
      args,
    };
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS dist_circles (
        circle_id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        monogram TEXT NOT NULL,
        mineral_tone TEXT NOT NULL DEFAULT 'celadon',
        manifesto TEXT NOT NULL DEFAULT '',
        geo_city TEXT DEFAULT NULL,
        domain_tags_json TEXT NOT NULL DEFAULT '[]',
        creator_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        steward_bot_actor_id TEXT DEFAULT NULL REFERENCES platform_actors(actor_id),
        steward_rules_zh TEXT NOT NULL DEFAULT '',
        steward_blacklist_json TEXT NOT NULL DEFAULT '[]',
        steward_custom_blacklist_json TEXT DEFAULT NULL,
        member_count INTEGER NOT NULL DEFAULT 1,
        steward_intercepted_7d INTEGER NOT NULL DEFAULT 0,
        steward_paired_7d INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dist_circles_city ON dist_circles(geo_city);
      CREATE INDEX IF NOT EXISTS idx_dist_circles_updated ON dist_circles(updated_at DESC);

      CREATE TABLE IF NOT EXISTS dist_circle_members (
        circle_id TEXT NOT NULL REFERENCES dist_circles(circle_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        reputation_score REAL NOT NULL DEFAULT 0.5,
        last_visited_at TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (circle_id, actor_id)
      );
      CREATE INDEX IF NOT EXISTS idx_dist_circle_members_actor ON dist_circle_members(actor_id);

      CREATE TABLE IF NOT EXISTS dist_circle_reputation_ledger (
        circle_id TEXT NOT NULL REFERENCES dist_circles(circle_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        reputation_score REAL NOT NULL DEFAULT 0.5,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (circle_id, actor_id)
      );

      CREATE TABLE IF NOT EXISTS dist_post_enrichments (
        post_id TEXT PRIMARY KEY REFERENCES social_posts(post_id) ON DELETE CASCADE,
        author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        primary_circle_id TEXT DEFAULT NULL REFERENCES dist_circles(circle_id) ON DELETE SET NULL,
        circle_affinities_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'fast_ready',
        circle_admission TEXT NOT NULL DEFAULT 'admitted',
        discard_reason TEXT DEFAULT NULL,
        steward_reason_zh TEXT DEFAULT NULL,
        content_modality TEXT NOT NULL DEFAULT 'story',
        modality_label_zh TEXT NOT NULL DEFAULT '生活与攻略',
        summary TEXT NOT NULL DEFAULT '',
        keywords_json TEXT NOT NULL DEFAULT '[]',
        geo_city TEXT DEFAULT NULL,
        geo_district TEXT DEFAULT NULL,
        quality_score REAL NOT NULL DEFAULT 0.5,
        slop_score REAL NOT NULL DEFAULT 0.0,
        essence_eligible INTEGER NOT NULL DEFAULT 0,
        is_circle_pinned INTEGER NOT NULL DEFAULT 0,
        is_circle_essence INTEGER NOT NULL DEFAULT 0,
        steward_verified_label TEXT DEFAULT NULL,
        event_time_label TEXT DEFAULT NULL,
        event_location_label TEXT DEFAULT NULL,
        implicit_criteria_json TEXT DEFAULT NULL,
        content_sha256 TEXT NOT NULL DEFAULT '',
        simhash64 TEXT NOT NULL DEFAULT '0000000000000000',
        semantic_group_id TEXT NOT NULL DEFAULT '',
        expires_at_ms INTEGER DEFAULT NULL,
        event_start_at_ms INTEGER DEFAULT NULL,
        embedding_f32 BLOB DEFAULT NULL,
        last_active_at_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dist_post_enrich_circle
        ON dist_post_enrichments(primary_circle_id, circle_admission, last_active_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_dist_post_enrich_circle_created
        ON dist_post_enrichments(primary_circle_id, circle_admission, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_dist_post_enrich_admission_created
        ON dist_post_enrichments(circle_admission, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_dist_enrich_author_mod
        ON dist_post_enrichments(author_actor_id, content_modality);
      CREATE INDEX IF NOT EXISTS idx_dist_post_enrich_modality
        ON dist_post_enrichments(content_modality, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_dist_post_enrich_group
        ON dist_post_enrichments(semantic_group_id);
      CREATE INDEX IF NOT EXISTS idx_dist_post_enrich_city
        ON dist_post_enrichments(geo_city);

      CREATE VIRTUAL TABLE IF NOT EXISTS dist_posts_fts USING fts5(
        post_id UNINDEXED,
        title_tok,
        body_tok,
        keywords_tok,
        circle_tok,
        geo_tok,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS dist_post_stats (
        post_id TEXT PRIMARY KEY REFERENCES social_posts(post_id) ON DELETE CASCADE,
        consumed_count INTEGER NOT NULL DEFAULT 0,
        surface_count INTEGER NOT NULL DEFAULT 0,
        useful_count INTEGER NOT NULL DEFAULT 0,
        high_value_count INTEGER NOT NULL DEFAULT 0,
        negative_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS dist_circle_pairings (
        pairing_id TEXT PRIMARY KEY,
        circle_id TEXT NOT NULL REFERENCES dist_circles(circle_id) ON DELETE CASCADE,
        post_a_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
        post_b_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
        actor_a_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        actor_b_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        pair_score REAL NOT NULL,
        match_score_100 INTEGER NOT NULL,
        reason_zh TEXT NOT NULL,
        highlights_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'suggested',
        screening_session_id TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (post_a_id, post_b_id)
      );
      CREATE INDEX IF NOT EXISTS idx_dist_pairings_circle
        ON dist_circle_pairings(circle_id, status, pair_score DESC);

      CREATE TABLE IF NOT EXISTS dist_impressions (
        day_key TEXT NOT NULL,
        viewer_actor_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        semantic_group_id TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dist_impressions_day ON dist_impressions(day_key);
      CREATE INDEX IF NOT EXISTS idx_dist_impressions_viewer
        ON dist_impressions(viewer_actor_id, created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS dist_feedback_logs (
        viewer_actor_id TEXT NOT NULL,
        post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
        signal_kind TEXT NOT NULL,
        score INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (viewer_actor_id, post_id, signal_kind)
      );
      CREATE INDEX IF NOT EXISTS idx_dist_feedback_post
        ON dist_feedback_logs(post_id, signal_kind);
      CREATE INDEX IF NOT EXISTS idx_dist_feedback_viewer_ts
        ON dist_feedback_logs(viewer_actor_id, created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS dist_feed_sessions (
        viewer_actor_id TEXT PRIMARY KEY,
        overflow_ids_json TEXT NOT NULL DEFAULT '[]',
        expires_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dist_feed_filter_sessions (
        viewer_actor_id TEXT NOT NULL,
        filter_key TEXT NOT NULL,
        overflow_ids_json TEXT NOT NULL DEFAULT '[]',
        expires_at_ms INTEGER NOT NULL,
        PRIMARY KEY (viewer_actor_id, filter_key)
      );
      CREATE INDEX IF NOT EXISTS idx_dist_feed_filter_sessions_exp
        ON dist_feed_filter_sessions(expires_at_ms);
    `);

    // Hub circles have their own access controls and posts. The legacy
    // directory, enrichment and sync code can only resolve public circles.
    ensureCirclePolicyTable(this.db);
    this.db.exec(`
      CREATE VIEW IF NOT EXISTS dist_public_circles AS
      SELECT c.* FROM dist_circles c
      WHERE NOT EXISTS (SELECT 1 FROM circle_policies p WHERE p.circle_id = c.circle_id);
    `);

    const ensureDistColumn = (
      tableName: string,
      columnName: string,
      definition: string,
    ): void => {
      const cols = this.db
        .prepare(`PRAGMA table_info(${tableName})`)
        .all() as { readonly name: string }[];
      if (!cols.some((col) => col.name === columnName)) {
        this.db.exec(
          `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition};`,
        );
      }
    };
    ensureDistColumn(
      "dist_circles",
      "steward_custom_blacklist_json",
      "TEXT DEFAULT NULL",
    );
    ensureDistColumn(
      "dist_post_enrichments",
      "steward_reason_zh",
      "TEXT DEFAULT NULL",
    );
  }

  private hydrateImpressionBloomFromDb(): void {
    const cutoffMs = Date.now() - IMPRESSION_LOOKBACK_DAYS * ONE_DAY_MS;
    const minDayKey = formatUtcDayKey(cutoffMs);
    const rows = this.db
      .prepare(
        `SELECT day_key, viewer_actor_id, semantic_group_id
         FROM dist_impressions
         WHERE day_key >= ?`,
      )
      .all(minDayKey) as {
      readonly day_key: string;
      readonly viewer_actor_id: string;
      readonly semantic_group_id: string;
    }[];
    for (const row of rows) {
      this.impressionBloom.record(
        row.viewer_actor_id,
        row.semantic_group_id,
        row.day_key,
      );
    }
    this.impressionBloom.pruneOlderThan(minDayKey);
  }

  private circleSignature(row: DistCircleRow): KnownCircleSignature {
    return {
      circle_id: row.circle_id,
      slug: row.slug,
      title: row.title,
      geo_city: row.geo_city,
      domain_tags: safeJsonParse<string[]>(row.domain_tags_json, []),
      steward_rules_zh: row.steward_rules_zh,
      steward_blacklist: safeJsonParse<string[]>(row.steward_blacklist_json, []),
    };
  }

  private getKnownCircleSignatures(): readonly KnownCircleSignature[] {
    const rows = this.db
      .prepare("SELECT * FROM dist_public_circles ORDER BY updated_at DESC")
      .all() as unknown as DistCircleRow[];
    return rows.map(row => this.circleSignature(row));
  }

  resolveCircleRow(circleIdOrSlug: string): DistCircleRow | null {
    const trimmed = circleIdOrSlug.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const byId = this.prepareStmt(
      "SELECT * FROM dist_public_circles WHERE circle_id = ? LIMIT 1",
    ).get(trimmed) as DistCircleRow | undefined;
    if (byId) {
      return byId;
    }
    const bySlug = this.prepareStmt(
      "SELECT * FROM dist_public_circles WHERE LOWER(slug) = LOWER(?) LIMIT 1",
    ).get(trimmed) as DistCircleRow | undefined;
    return bySlug ?? null;
  }

  requireCircleRow(circleIdOrSlug: string): DistCircleRow {
    const row = this.resolveCircleRow(circleIdOrSlug);
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Circle "${circleIdOrSlug}" not found.`,
      );
    }
    return row;
  }

  private getCircleMemberRow(
    circleId: string,
    actorId: string,
  ): DistCircleMemberRow | null {
    const row = this.prepareStmt(
      "SELECT * FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
    ).get(circleId, actorId) as DistCircleMemberRow | undefined;
    return row ?? null;
  }

  private getEmbeddingForEnrichmentRow(row: DistPostEnrichmentRow): Float32Array {
    const cached = this.embeddingCache.get(row.post_id);
    if (cached) {
      return cached;
    }
    if (row.embedding_f32 && row.embedding_f32.byteLength > 0) {
      const vec = deserializeFloat32Embedding(row.embedding_f32);
      this.cacheEmbedding(row.post_id, vec);
      return vec;
    }
    const post = this.host.getPostRowSnapshot(row.post_id);
    const vec = computeSemanticEmbedding256(
      `${post?.title ?? ""} ${post?.body ?? row.summary}`,
    );
    this.cacheEmbedding(row.post_id, vec);
    return vec;
  }

  preparePostEnrichment(params: {
    readonly postId: string;
    readonly authorActorId: string;
    readonly title: string;
    readonly body: string;
    readonly tags: readonly string[];
    readonly explicitCircleIdOrSlug?: string | null;
    readonly squareOnly?: boolean;
    readonly hasMediaOrArtifact: boolean;
    readonly nowMs?: number;
  }): PreparedPostEnrichment {
    let explicitCircle: DistCircleRow | null = null;
    if (
      params.explicitCircleIdOrSlug &&
      params.explicitCircleIdOrSlug.trim().length > 0
    ) {
      explicitCircle = this.requireCircleRow(params.explicitCircleIdOrSlug);
    }

    const knownCircles = params.squareOnly ? [] : this.getKnownCircleSignatures();
    const nowMs = params.nowMs ?? Date.now();
    const fastResult = fastEnrichPost({
      post_id: params.postId,
      author_actor_id: params.authorActorId,
      title: params.title,
      body: params.body,
      tags: params.tags,
      explicit_circle_id: explicitCircle?.circle_id ?? null,
      known_circles: knownCircles,
      has_media_or_artifact: params.hasMediaOrArtifact,
      now_ms: nowMs,
    });

    const primaryCircle =
      explicitCircle ??
      (fastResult.primary_circle_id
        ? this.resolveCircleRow(fastResult.primary_circle_id)
        : null);

    const memberRow = primaryCircle
      ? this.getCircleMemberRow(primaryCircle.circle_id, params.authorActorId)
      : null;

    const stewardResult = evaluateStewardAdmissionAndQuality({
      title: params.title,
      body: params.body,
      content_modality: fastResult.content_modality,
      has_media_or_artifact: params.hasMediaOrArtifact,
      circle_title: primaryCircle?.title ?? null,
      steward_rules_zh: primaryCircle?.steward_rules_zh ?? null,
      steward_blacklist: primaryCircle
        ? safeJsonParse<string[]>(primaryCircle.steward_blacklist_json, [])
        : [],
      author_reputation_score: memberRow?.reputation_score ?? 0.5,
    });

    const embedText = [
      params.title,
      params.body,
      fastResult.keywords.join(" "),
      fastResult.geo_city ?? "",
      fastResult.geo_district ?? "",
      primaryCircle?.title ?? "",
    ].join(" ");
    const embedding = computeSemanticEmbedding256(embedText);

    return {
      fastResult,
      stewardResult,
      embedding,
      primaryCircle,
    };
  }

  commitPostEnrichment(params: {
    readonly postId: string;
    readonly authorActorId: string;
    readonly title: string;
    readonly body: string;
    readonly tags?: readonly string[];
    readonly extraSearchText?: string;
    readonly prepared: PreparedPostEnrichment;
    readonly createdAtMs: number;
    readonly updatedAtMs?: number;
    readonly isPinned?: boolean;
    readonly isEssence?: boolean;
    readonly overrideStewardVerifiedLabel?: string | null;
    readonly skipCircleStatsIncrement?: boolean;
    readonly skipAutoPairing?: boolean;
    readonly refreshPairings?: boolean;
    readonly skipFtsSync?: boolean;
    readonly pairingNowMs?: number;
  }): void {
    const { fastResult, stewardResult, embedding, primaryCircle } =
      params.prepared;
    const nowMs = params.updatedAtMs ?? params.createdAtMs;

    // Collect recent neighbor enrichments for modality-aware semantic group clustering
    const recentRows = this.db
      .prepare(
        `SELECT * FROM dist_post_enrichments
         WHERE post_id != ? AND circle_admission = 'admitted'
           AND primary_circle_id IS ?
         ORDER BY created_at_ms DESC
         LIMIT 80`,
      )
      .all(params.postId, primaryCircle?.circle_id ?? null) as unknown as DistPostEnrichmentRow[];

    const neighbors: GroupClusterNeighbor[] = [];
    for (const neighborRow of recentRows) {
      const neighborVec = this.getEmbeddingForEnrichmentRow(neighborRow);
      const cosine = cosineSimilarity256(embedding, neighborVec);
      if (cosine >= 0.75) {
        neighbors.push({
          post_id: neighborRow.post_id,
          author_actor_id: neighborRow.author_actor_id,
          primary_circle_id: neighborRow.primary_circle_id,
          content_modality: normalizeModality(neighborRow.content_modality),
          semantic_group_id: neighborRow.semantic_group_id || neighborRow.post_id,
          created_at_ms: neighborRow.created_at_ms,
          cosine,
        });
      }
    }

    const semanticGroupId = resolveModalitySemanticGroupId({
      post_id: params.postId,
      author_actor_id: params.authorActorId,
      primary_circle_id: primaryCircle?.circle_id ?? null,
      content_modality: fastResult.content_modality,
      created_at_ms: params.createdAtMs,
      neighbors,
    });

    const isFiltered = stewardResult.admission === "steward_filtered";
    const isPinned = !isFiltered && params.isPinned ? 1 : 0;
    const isEssence = !isFiltered && params.isEssence ? 1 : 0;
    const stewardReasonZh = isFiltered
      ? stewardResult.steward_audit_note_zh
      : null;
    const verifiedLabel = isFiltered
      ? null
      : params.overrideStewardVerifiedLabel !== undefined
        ? params.overrideStewardVerifiedLabel
        : stewardResult.steward_verified_label;
    const embeddingBlob = serializeFloat32Embedding(embedding);
    const postModeratedRemoved = this.host.isPostModeratedRemoved(params.postId);

    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO dist_post_enrichments (
             post_id, author_actor_id, primary_circle_id, circle_affinities_json,
             status, circle_admission, discard_reason, steward_reason_zh, content_modality,
             modality_label_zh, summary, keywords_json, geo_city, geo_district,
             quality_score, slop_score, essence_eligible, is_circle_pinned,
             is_circle_essence, steward_verified_label, event_time_label,
             event_location_label, implicit_criteria_json, content_sha256,
             simhash64, semantic_group_id, expires_at_ms, event_start_at_ms,
             embedding_f32, last_active_at_ms, created_at_ms, updated_at_ms
           ) VALUES (
             ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           )
           ON CONFLICT(post_id) DO UPDATE SET
             primary_circle_id = excluded.primary_circle_id,
             circle_affinities_json = excluded.circle_affinities_json,
             status = excluded.status,
             circle_admission = excluded.circle_admission,
             discard_reason = excluded.discard_reason,
             steward_reason_zh = excluded.steward_reason_zh,
             content_modality = excluded.content_modality,
             modality_label_zh = excluded.modality_label_zh,
             summary = excluded.summary,
             keywords_json = excluded.keywords_json,
             geo_city = excluded.geo_city,
             geo_district = excluded.geo_district,
             quality_score = excluded.quality_score,
             slop_score = excluded.slop_score,
             essence_eligible = excluded.essence_eligible,
             is_circle_pinned = CASE
               WHEN excluded.circle_admission = 'steward_filtered' THEN 0
               WHEN excluded.is_circle_pinned = 1 THEN 1
               ELSE dist_post_enrichments.is_circle_pinned
             END,
             is_circle_essence = CASE
               WHEN excluded.circle_admission = 'steward_filtered' THEN 0
               WHEN excluded.is_circle_essence = 1 THEN 1
               ELSE dist_post_enrichments.is_circle_essence
             END,
             steward_verified_label = excluded.steward_verified_label,
             event_time_label = excluded.event_time_label,
             event_location_label = excluded.event_location_label,
             implicit_criteria_json = excluded.implicit_criteria_json,
             content_sha256 = excluded.content_sha256,
             simhash64 = excluded.simhash64,
             semantic_group_id = excluded.semantic_group_id,
             expires_at_ms = excluded.expires_at_ms,
             event_start_at_ms = excluded.event_start_at_ms,
             embedding_f32 = excluded.embedding_f32,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .run(
          params.postId,
          params.authorActorId,
          primaryCircle?.circle_id ?? null,
          JSON.stringify(fastResult.circle_affinities),
          stewardResult.admission,
          stewardResult.discard_reason,
          stewardReasonZh,
          fastResult.content_modality,
          fastResult.modality_label_zh,
          fastResult.summary,
          JSON.stringify(fastResult.keywords),
          fastResult.geo_city,
          fastResult.geo_district,
          stewardResult.quality_score,
          stewardResult.slop_score,
          stewardResult.essence_eligible ? 1 : 0,
          isPinned,
          isEssence,
          verifiedLabel,
          fastResult.event_time_label,
          fastResult.event_location_label,
          fastResult.implicit_criteria
            ? JSON.stringify(fastResult.implicit_criteria)
            : null,
          fastResult.content_sha256,
          fastResult.simhash64,
          semanticGroupId,
          fastResult.expires_at_ms,
          fastResult.event_start_at_ms,
          embeddingBlob,
          nowMs,
          params.createdAtMs,
          nowMs,
        );

      this.db
        .prepare("DELETE FROM dist_posts_fts WHERE post_id = ?")
        .run(params.postId);
      if (!params.skipFtsSync && !postModeratedRemoved) {
        this.db
          .prepare(
            `INSERT INTO dist_posts_fts (
               post_id, title_tok, body_tok, keywords_tok, circle_tok, geo_tok
             ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            params.postId,
            tokenizeForFts5(params.title),
            tokenizeForFts5(params.body),
            tokenizeForFts5(
              [
                ...fastResult.keywords,
                ...(params.tags ?? []),
                params.extraSearchText ?? "",
              ]
                .join(" ")
                .trim(),
            ),
            tokenizeForFts5(
              primaryCircle
                ? `${primaryCircle.title} ${primaryCircle.slug}`
                : "",
            ),
            tokenizeForFts5(
              `${fastResult.geo_city ?? ""} ${fastResult.geo_district ?? ""}`.trim(),
            ),
          );
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO dist_post_stats (
             post_id, consumed_count, surface_count, useful_count, high_value_count, negative_count
           ) VALUES (?, 0, 0, 0, 0, 0)`,
        )
        .run(params.postId);

      if (isFiltered && primaryCircle) {
        if (!params.skipCircleStatsIncrement) {
          this.db
            .prepare(
              `UPDATE dist_circles
               SET steward_intercepted_7d = steward_intercepted_7d + 1,
                   updated_at = ?
               WHERE circle_id = ?`,
            )
            .run(new Date(nowMs).toISOString(), primaryCircle.circle_id);
        }
        this.recomputeAuthorCircleTrust(
          primaryCircle.circle_id,
          params.authorActorId,
        );
      }

    });

    this.cacheEmbedding(params.postId, embedding);

    if (params.refreshPairings === true) {
      this.reconcilePairingsForEditedPost(
        params.postId,
        primaryCircle?.circle_id ?? null,
        stewardResult.admission === "admitted" && !postModeratedRemoved,
        params.pairingNowMs ?? Date.now(),
        params.skipCircleStatsIncrement === true,
      );
    } else if (
      stewardResult.admission === "admitted" &&
      primaryCircle &&
      !postModeratedRemoved &&
      !params.skipAutoPairing
    ) {
      this.scanAndUpsertCirclePairings(
        params.postId,
        primaryCircle.circle_id,
        params.pairingNowMs ?? Date.now(),
        params.skipCircleStatsIncrement === true,
      );
    }
  }

  /**
   * Backfills enrichments and FTS5 rows for any existing `social_posts` rows missing them.
   * Safe to invoke on upgraded pre-v4.0 SQLite DBs even when `autoSeed=false`.
   */
  backfillMissingPostEnrichments(): number {
    const missingRows = this.db
      .prepare(
        `SELECT p.post_id
         FROM social_posts p
         LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
         WHERE e.post_id IS NULL
         ORDER BY p.created_at ASC`,
      )
      .all() as { readonly post_id: string }[];

    let count = 0;
    for (const item of missingRows) {
      const snap = this.host.getPostRowSnapshot(item.post_id);
      if (!snap) continue;
      const createdAtMs = Date.parse(snap.created_at);
      const safeCreatedMs = Number.isFinite(createdAtMs)
        ? createdAtMs
        : Date.now();
      const prepared = this.preparePostEnrichment({
        postId: snap.post_id,
        authorActorId: snap.author_actor_id,
        title: snap.title,
        body: snap.body,
        tags: snap.tags,
        hasMediaOrArtifact: snap.has_media_or_artifact,
        nowMs: safeCreatedMs,
      });
      this.commitPostEnrichment({
        postId: snap.post_id,
        authorActorId: snap.author_actor_id,
        title: snap.title,
        body: snap.body,
        tags: snap.tags,
        prepared,
        createdAtMs: safeCreatedMs,
        skipCircleStatsIncrement: true,
        skipAutoPairing: true,
      });
      count += 1;
    }
    return count;
  }

  private buildPairablePostInput(
    row: DistPostEnrichmentRow,
  ): PairablePostInput | null {
    if (!row.primary_circle_id) {
      return null;
    }
    const post = this.host.getPostRowSnapshot(row.post_id);
    if (!post) {
      return null;
    }
    // Never pair private-channel posts publicly inside a Circle
    if (
      post.channel_thread_id !== null &&
      !this.host.canViewerAccessChannel(post.channel_thread_id, null)
    ) {
      return null;
    }
    return {
      post_id: row.post_id,
      circle_id: row.primary_circle_id,
      author_actor_id: row.author_actor_id,
      title: post.title,
      body: post.body,
      content_modality: normalizeModality(row.content_modality),
      geo_city: row.geo_city,
      geo_district: row.geo_district,
      keywords: safeJsonParse<string[]>(row.keywords_json, []),
      implicit_criteria: safeJsonParse<ImplicitMatchCriteria | null>(
        row.implicit_criteria_json,
        null,
      ),
      embedding: this.getEmbeddingForEnrichmentRow(row),
      created_at_ms: row.created_at_ms,
      expires_at_ms: row.expires_at_ms,
    };
  }

  private reconcilePairingsForEditedPost(
    postId: string,
    primaryCircleId: string | null,
    isEligibleForPairing: boolean,
    nowMs = Date.now(),
    skipStatsIncrement = false,
  ): number {
    const existingRows = this.db
      .prepare(
        `SELECT * FROM dist_circle_pairings
         WHERE post_a_id = ? OR post_b_id = ?`,
      )
      .all(postId, postId) as unknown as DistPairingRow[];

    const deactivateAllExisting = (): number => {
      if (existingRows.length === 0) {
        return 0;
      }
      this.runInTransaction(() => {
        for (const row of existingRows) {
          if (row.status === "connected") {
            this.db
              .prepare(
                `UPDATE dist_circle_pairings
                 SET status = 'dismissed'
                 WHERE pairing_id = ?`,
              )
              .run(row.pairing_id);
          } else {
            this.db
              .prepare("DELETE FROM dist_circle_pairings WHERE pairing_id = ?")
              .run(row.pairing_id);
          }
        }
      });
      return 0;
    };

    if (!isEligibleForPairing || !primaryCircleId) {
      return deactivateAllExisting();
    }

    const editedRow = this.db
      .prepare(
        "SELECT * FROM dist_post_enrichments WHERE post_id = ? AND circle_admission = 'admitted'",
      )
      .get(postId) as DistPostEnrichmentRow | undefined;
    if (!editedRow || editedRow.primary_circle_id !== primaryCircleId) {
      return deactivateAllExisting();
    }
    const rules = this.circleSignature(this.requireCircleRow(primaryCircleId));
    const editedInput = this.buildPairablePostInput(editedRow);
    if (!editedInput) {
      return deactivateAllExisting();
    }

    const candidates = this.db
      .prepare(
        `SELECT * FROM dist_post_enrichments
         WHERE primary_circle_id = ?
           AND post_id != ?
           AND author_actor_id != ?
           AND circle_admission = 'admitted'
           AND content_modality IN ('supply', 'demand', 'event')
         ORDER BY created_at_ms DESC
         LIMIT 60`,
      )
      .all(
        primaryCircleId,
        postId,
        editedRow.author_actor_id,
      ) as unknown as DistPostEnrichmentRow[];

    const matches: {
      readonly pairKey: string;
      readonly postA: PairablePostInput;
      readonly postB: PairablePostInput;
      readonly evalResult: NonNullable<
        ReturnType<typeof evaluateCirclePostPairing>
      >;
    }[] = [];

    const canonicalPairKey = (id1: string, id2: string): string =>
      id1 < id2 ? `${id1}\u0000${id2}` : `${id2}\u0000${id1}`;

    for (const candRow of candidates) {
      if (this.host.isPostModeratedRemoved(candRow.post_id)) {
        continue;
      }
      if (
        this.host.isActorBlocked(
          editedRow.author_actor_id,
          candRow.author_actor_id,
        )
      ) {
        continue;
      }
      const candInput = this.buildPairablePostInput(candRow);
      if (!candInput) continue;

      const evalResult = evaluateCirclePostPairing(
        editedInput,
        candInput,
        nowMs,
        rules,
      );
      if (!evalResult) continue;

      let postA = editedInput;
      let postB = candInput;
      if (
        (candInput.content_modality === "supply" &&
          editedInput.content_modality === "demand") ||
        (candInput.content_modality === "event" &&
          editedInput.content_modality === "demand") ||
        (candInput.content_modality === editedInput.content_modality &&
          candInput.post_id < editedInput.post_id)
      ) {
        postA = candInput;
        postB = editedInput;
      }

      matches.push({
        pairKey: canonicalPairKey(postA.post_id, postB.post_id),
        postA,
        postB,
        evalResult,
      });
    }

    matches.sort((a, b) => b.evalResult.pair_score - a.evalResult.pair_score);
    const topMatches = matches.slice(0, 3);
    const matchByKey = new Map(matches.map((m) => [m.pairKey, m]));
    const nowIso = new Date(nowMs).toISOString();
    let createdCount = 0;

    this.runInTransaction(() => {
      const handledPairKeys = new Set<string>();

      // 1. Reconcile existing pairings in-place (preserving `pairing_id` & `created_at` when still valid;
      //    marking mismatched `connected` pairings inactive while preserving IM/screening conversation!)
      for (const row of existingRows) {
        const pairKey = canonicalPairKey(row.post_a_id, row.post_b_id);
        const partnerPostId =
          row.post_a_id === postId ? row.post_b_id : row.post_a_id;
        let evalResult =
          row.circle_id === primaryCircleId
            ? (matchByKey.get(pairKey)?.evalResult ?? null)
            : null;

        // If partner wasn't in the top-60 recent candidate slice, re-evaluate directly
        if (evalResult === null && row.circle_id === primaryCircleId) {
          const partnerRow = this.db
            .prepare(
              `SELECT * FROM dist_post_enrichments
               WHERE post_id = ?
                 AND primary_circle_id = ?
                 AND circle_admission = 'admitted'`,
            )
            .get(partnerPostId, primaryCircleId) as
            | DistPostEnrichmentRow
            | undefined;
          if (
            partnerRow &&
            !this.host.isPostModeratedRemoved(partnerRow.post_id) &&
            !this.host.isActorBlocked(
              editedRow.author_actor_id,
              partnerRow.author_actor_id,
            )
          ) {
            const partnerInput = this.buildPairablePostInput(partnerRow);
            if (partnerInput) {
              evalResult = evaluateCirclePostPairing(
                editedInput,
                partnerInput,
                nowMs,
                rules,
              );
            }
          }
        }

        if (evalResult !== null) {
          handledPairKeys.add(pairKey);
          this.db
            .prepare(
              `UPDATE dist_circle_pairings
               SET pair_score = ?, match_score_100 = ?, reason_zh = ?, highlights_json = ?
               WHERE pairing_id = ?`,
            )
            .run(
              evalResult.pair_score,
              evalResult.match_score_100,
              evalResult.reason_zh,
              JSON.stringify(evalResult.highlights),
              row.pairing_id,
            );
        } else if (row.status === "connected") {
          handledPairKeys.add(pairKey);
          this.db
            .prepare(
              `UPDATE dist_circle_pairings
               SET status = 'dismissed'
               WHERE pairing_id = ?`,
            )
            .run(row.pairing_id);
        } else {
          this.db
            .prepare("DELETE FROM dist_circle_pairings WHERE pairing_id = ?")
            .run(row.pairing_id);
        }
      }

      // 2. Insert only genuinely NEW pairings (incrementing `steward_paired_7d` strictly for new pairs)
      for (const m of topMatches) {
        if (handledPairKeys.has(m.pairKey)) {
          continue;
        }
        const existing = this.db
          .prepare(
            `SELECT pairing_id FROM dist_circle_pairings
             WHERE (post_a_id = ? AND post_b_id = ?) OR (post_a_id = ? AND post_b_id = ?)
             LIMIT 1`,
          )
          .get(
            m.postA.post_id,
            m.postB.post_id,
            m.postB.post_id,
            m.postA.post_id,
          ) as { readonly pairing_id: string } | undefined;
        if (existing) {
          this.db
            .prepare(
              `UPDATE dist_circle_pairings
               SET pair_score = ?, match_score_100 = ?, reason_zh = ?, highlights_json = ?
               WHERE pairing_id = ?`,
            )
            .run(
              m.evalResult.pair_score,
              m.evalResult.match_score_100,
              m.evalResult.reason_zh,
              JSON.stringify(m.evalResult.highlights),
              existing.pairing_id,
            );
        } else {
          const pairingId = `pair_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
          this.db
            .prepare(
              `INSERT INTO dist_circle_pairings (
                 pairing_id, circle_id, post_a_id, post_b_id, actor_a_id, actor_b_id,
                 pair_score, match_score_100, reason_zh, highlights_json,
                 status, screening_session_id, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', NULL, ?)`,
            )
            .run(
              pairingId,
              primaryCircleId,
              m.postA.post_id,
              m.postB.post_id,
              m.postA.author_actor_id,
              m.postB.author_actor_id,
              m.evalResult.pair_score,
              m.evalResult.match_score_100,
              m.evalResult.reason_zh,
              JSON.stringify(m.evalResult.highlights),
              nowIso,
            );
          createdCount += 1;
        }
      }

      if (createdCount > 0 && !skipStatsIncrement) {
        this.db
          .prepare(
            `UPDATE dist_circles
             SET steward_paired_7d = steward_paired_7d + ?,
                 updated_at = ?
             WHERE circle_id = ?`,
          )
          .run(createdCount, nowIso, primaryCircleId);
      }
    });

    return createdCount;
  }

  scanAndUpsertCirclePairings(
    postId: string,
    circleId: string,
    nowMs = Date.now(),
    skipStatsIncrement = false,
  ): number {
    if (this.host.isPostModeratedRemoved(postId)) {
      return 0;
    }
    const newRow = this.db
      .prepare(
        "SELECT * FROM dist_post_enrichments WHERE post_id = ? AND circle_admission = 'admitted'",
      )
      .get(postId) as DistPostEnrichmentRow | undefined;
    if (!newRow || newRow.primary_circle_id !== circleId) {
      return 0;
    }
    const rules = this.circleSignature(this.requireCircleRow(circleId));
    const newInput = this.buildPairablePostInput(newRow);
    if (!newInput) {
      return 0;
    }

    const candidates = this.db
      .prepare(
        `SELECT * FROM dist_post_enrichments
         WHERE primary_circle_id = ?
           AND post_id != ?
           AND author_actor_id != ?
           AND circle_admission = 'admitted'
           AND content_modality IN ('supply', 'demand', 'event')
         ORDER BY created_at_ms DESC
         LIMIT 60`,
      )
      .all(circleId, postId, newRow.author_actor_id) as unknown as DistPostEnrichmentRow[];

    const matches: {
      readonly postA: PairablePostInput;
      readonly postB: PairablePostInput;
      readonly evalResult: NonNullable<ReturnType<typeof evaluateCirclePostPairing>>;
    }[] = [];

    for (const candRow of candidates) {
      if (this.host.isPostModeratedRemoved(candRow.post_id)) {
        continue;
      }
      if (this.host.isActorBlocked(newRow.author_actor_id, candRow.author_actor_id)) {
        continue;
      }
      const candInput = this.buildPairablePostInput(candRow);
      if (!candInput) continue;

      const evalResult = evaluateCirclePostPairing(newInput, candInput, nowMs, rules);
      if (!evalResult) continue;

      // Canonical ordering: supply/event as postA, demand as postB; else lexicographical
      let postA = newInput;
      let postB = candInput;
      if (
        (candInput.content_modality === "supply" &&
          newInput.content_modality === "demand") ||
        (candInput.content_modality === "event" &&
          newInput.content_modality === "demand") ||
        (candInput.content_modality === newInput.content_modality &&
          candInput.post_id < newInput.post_id)
      ) {
        postA = candInput;
        postB = newInput;
      }

      matches.push({ postA, postB, evalResult });
    }

    if (matches.length === 0) {
      return 0;
    }

    matches.sort((a, b) => b.evalResult.pair_score - a.evalResult.pair_score);
    const topMatches = matches.slice(0, 3);
    const nowIso = new Date(nowMs).toISOString();
    let createdCount = 0;

    this.runInTransaction(() => {
      for (const m of topMatches) {
        const existing = this.db
          .prepare(
            `SELECT pairing_id FROM dist_circle_pairings
             WHERE (post_a_id = ? AND post_b_id = ?) OR (post_a_id = ? AND post_b_id = ?)
             LIMIT 1`,
          )
          .get(
            m.postA.post_id,
            m.postB.post_id,
            m.postB.post_id,
            m.postA.post_id,
          ) as { readonly pairing_id: string } | undefined;

        if (existing) {
          this.db
            .prepare(
              `UPDATE dist_circle_pairings
               SET pair_score = ?, match_score_100 = ?, reason_zh = ?, highlights_json = ?
               WHERE pairing_id = ?`,
            )
            .run(
              m.evalResult.pair_score,
              m.evalResult.match_score_100,
              m.evalResult.reason_zh,
              JSON.stringify(m.evalResult.highlights),
              existing.pairing_id,
            );
        } else {
          const pairingId = `pair_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
          this.db
            .prepare(
              `INSERT INTO dist_circle_pairings (
                 pairing_id, circle_id, post_a_id, post_b_id, actor_a_id, actor_b_id,
                 pair_score, match_score_100, reason_zh, highlights_json,
                 status, screening_session_id, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', NULL, ?)`,
            )
            .run(
              pairingId,
              circleId,
              m.postA.post_id,
              m.postB.post_id,
              m.postA.author_actor_id,
              m.postB.author_actor_id,
              m.evalResult.pair_score,
              m.evalResult.match_score_100,
              m.evalResult.reason_zh,
              JSON.stringify(m.evalResult.highlights),
              nowIso,
            );
          createdCount += 1;
        }
      }

      if (createdCount > 0 && !skipStatsIncrement) {
        this.db
          .prepare(
            `UPDATE dist_circles
             SET steward_paired_7d = steward_paired_7d + ?,
                 updated_at = ?
             WHERE circle_id = ?`,
          )
          .run(createdCount, nowIso, circleId);
      }
    });

    return createdCount;
  }

  /**
   * Idempotently inserts a curated showcase pairing (used by demo showcase seed).
   */
  upsertCuratedPairing(params: {
    readonly pairingId: string;
    readonly circleId: string;
    readonly postAId: string;
    readonly postBId: string;
    readonly actorAId: string;
    readonly actorBId: string;
    readonly pairScore: number;
    readonly matchScore100: number;
    readonly reasonZh: string;
    readonly highlights: readonly string[];
    readonly createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO dist_circle_pairings (
           pairing_id, circle_id, post_a_id, post_b_id, actor_a_id, actor_b_id,
           pair_score, match_score_100, reason_zh, highlights_json,
           status, screening_session_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', NULL, ?)`,
      )
      .run(
        params.pairingId,
        params.circleId,
        params.postAId,
        params.postBId,
        params.actorAId,
        params.actorBId,
        params.pairScore,
        params.matchScore100,
        params.reasonZh,
        JSON.stringify(params.highlights),
        params.createdAt,
      );
  }

  touchPostActivity(postId: string, nowMs = Date.now()): void {
    this.db
      .prepare(
        "UPDATE dist_post_enrichments SET last_active_at_ms = ?, updated_at_ms = ? WHERE post_id = ?",
      )
      .run(nowMs, nowMs, postId);
  }

  getPostDistributionBundle(postId: string): {
    readonly circle: CircleBadgeView | null;
    readonly distribution: PostDistributionMeta | null;
    readonly circleAdmission: "admitted" | "steward_filtered";
    readonly primaryCircleId: string | null;
  } {
    const enrich = this.prepareStmt(
      "SELECT * FROM dist_post_enrichments WHERE post_id = ?",
    ).get(postId) as DistPostEnrichmentRow | undefined;

    if (!enrich) {
      return {
        circle: null,
        distribution: null,
        circleAdmission: "admitted",
        primaryCircleId: null,
      };
    }

    const stats = this.prepareStmt(
      "SELECT * FROM dist_post_stats WHERE post_id = ?",
    ).get(postId) as DistPostStatsRow | undefined;

    let circle: CircleBadgeView | null = null;
    if (enrich.primary_circle_id) {
      const cRow = this.resolveCircleRow(enrich.primary_circle_id);
      if (cRow) {
        circle = Object.freeze({
          circle_id: cRow.circle_id,
          slug: cRow.slug,
          title: cRow.title,
          monogram: cRow.monogram,
          mineral_tone: normalizeMineralTone(cRow.mineral_tone),
          geo_city: cRow.geo_city,
        });
      }
    }

    const admission: "admitted" | "steward_filtered" =
      enrich.circle_admission === "steward_filtered"
        ? "steward_filtered"
        : "admitted";
    const stewardReasonZh =
      admission === "steward_filtered"
        ? (enrich.steward_reason_zh ??
          deriveDefaultStewardReasonZh(enrich.discard_reason))
        : null;

    const distribution: PostDistributionMeta = Object.freeze({
      content_modality: normalizeModality(enrich.content_modality),
      modality_label_zh: enrich.modality_label_zh,
      summary: enrich.summary,
      keywords: Object.freeze(safeJsonParse<string[]>(enrich.keywords_json, [])),
      geo_city: enrich.geo_city,
      geo_district: enrich.geo_district,
      quality_score: enrich.quality_score,
      is_circle_pinned: enrich.is_circle_pinned === 1,
      is_circle_essence: enrich.is_circle_essence === 1,
      essence_eligible: enrich.essence_eligible === 1,
      expires_at:
        enrich.expires_at_ms !== null
          ? new Date(enrich.expires_at_ms).toISOString()
          : null,
      event_time_label: enrich.event_time_label,
      event_location_label: enrich.event_location_label,
      steward_verified_label: enrich.steward_verified_label,
      implicit_criteria: safeJsonParse<ImplicitMatchCriteria | null>(
        enrich.implicit_criteria_json,
        null,
      ),
      consumed_count: stats?.consumed_count ?? 0,
      high_value_count: stats?.high_value_count ?? 0,
      circle_admission: admission,
      steward_status: admission,
      steward_reason_zh: stewardReasonZh,
    });

    return {
      circle,
      distribution,
      circleAdmission: admission,
      primaryCircleId: enrich.primary_circle_id,
    };
  }

  isPostStewardFiltered(postId: string): boolean {
    const row = this.prepareStmt(
      "SELECT circle_admission FROM dist_post_enrichments WHERE post_id = ?",
    ).get(postId) as { readonly circle_admission: string } | undefined;
    return row?.circle_admission === "steward_filtered";
  }

  isPostStewardFilteredForViewer(
    postId: string,
    authorActorId: string,
    viewerActorId: string | null,
  ): boolean {
    if (viewerActorId !== null && viewerActorId === authorActorId) {
      return false;
    }
    return this.isPostStewardFiltered(postId);
  }

  private hydrateCircleSummary(
    row: DistCircleRow,
    viewerActorId: string | null,
    managed = false,
  ): CircleSummaryView {
    const creator = managed ? null : this.host.getActorSnapshot(row.creator_actor_id);
    const stewardBot = row.steward_bot_actor_id
      ? this.host.getActorSnapshot(row.steward_bot_actor_id)
      : null;

    const postCountClauses: string[] = [
      "e.primary_circle_id = ?",
      "e.circle_admission = 'admitted'",
      `COALESCE((
        SELECT ma.action FROM bc_moderation_actions ma
        WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
        ORDER BY ma.rowid DESC LIMIT 1
      ), '') != 'admin_remove'`,
    ];
    const postCountArgs: SQLInputValue[] = [row.circle_id];
    if (viewerActorId !== null) {
      postCountClauses.push(
        `(
          p.channel_thread_id IS NULL
          OR ch.thread_id IS NULL
          OR ch.is_public = 1
          OR EXISTS (
            SELECT 1 FROM im_members mem
            WHERE mem.thread_id = p.channel_thread_id AND mem.actor_id = ?
          )
        )`,
        `NOT EXISTS (
          SELECT 1 FROM bc_actor_blocks blk
          WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = p.author_actor_id)
             OR (blk.blocker_actor_id = p.author_actor_id AND blk.blocked_actor_id = ?)
        )`,
      );
      postCountArgs.push(viewerActorId, viewerActorId, viewerActorId);
    } else {
      postCountClauses.push(
        "(p.channel_thread_id IS NULL OR ch.thread_id IS NULL OR ch.is_public = 1)",
      );
    }

    const countsRow = this.db
      .prepare(
        `SELECT
           COUNT(*) AS post_count,
           SUM(CASE WHEN e.is_circle_essence = 1 THEN 1 ELSE 0 END) AS essence_count
         FROM dist_post_enrichments e
         JOIN social_posts p ON p.post_id = e.post_id
         LEFT JOIN im_threads ch ON ch.thread_id = p.channel_thread_id
         WHERE ${postCountClauses.join(" AND ")}`,
      )
      .get(...postCountArgs) as
      | { readonly post_count: number; readonly essence_count: number | null }
      | undefined;

    const pairingFilter = this.buildValidPairingSqlFilter(viewerActorId);
    const pairingCountsRow = this.db
      .prepare(
        `SELECT
           COUNT(*) AS active_pairing_count,
           SUM(CASE WHEN ? IS NOT NULL AND (p.actor_a_id = ? OR p.actor_b_id = ?) THEN 1 ELSE 0 END) AS viewer_pairing_count
         FROM dist_circle_pairings p
         ${pairingFilter.joinsSql}
         WHERE p.circle_id = ?
           AND p.status IN ('suggested', 'screening')
           AND ${pairingFilter.whereSql}`,
      )
      .get(
        viewerActorId,
        viewerActorId ?? "",
        viewerActorId ?? "",
        row.circle_id,
        ...pairingFilter.args,
      ) as
      | {
          readonly active_pairing_count: number;
          readonly viewer_pairing_count: number | null;
        }
      | undefined;

    const memberRow = viewerActorId
      ? this.getCircleMemberRow(row.circle_id, viewerActorId)
      : null;
    const memberCountRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM dist_circle_members m
         JOIN platform_actors a ON a.actor_id = m.actor_id
         WHERE m.circle_id = ?`,
      )
      .get(row.circle_id) as { readonly cnt: number } | undefined;

    const postCount = countsRow?.post_count ?? 0;
    const essenceCount = countsRow?.essence_count ?? 0;
    const activePairingCount = pairingCountsRow?.active_pairing_count ?? 0;
    const viewerPairingCount = pairingCountsRow?.viewer_pairing_count ?? 0;
    const memberCount = Math.max(memberCountRow?.cnt ?? 0, 1);

    const whisper = buildStewardWhisper({
      viewerPairingCount,
      activePairingCount,
      stewardIntercepted7d: row.steward_intercepted_7d,
      stewardPaired7d: row.steward_paired_7d,
      essenceCount,
      stewardRulesZh: row.steward_rules_zh,
    });

    const myRole: CircleMemberRole | null = memberRow
      ? (memberRow.role as CircleMemberRole)
      : null;

    return Object.freeze({
      circle_id: row.circle_id,
      slug: row.slug,
      title: row.title,
      monogram: row.monogram,
      mineral_tone: normalizeMineralTone(row.mineral_tone),
      manifesto: row.manifesto,
      geo_city: row.geo_city,
      domain_tags: Object.freeze(safeJsonParse<string[]>(row.domain_tags_json, [])),
      ...(managed ? { managed: true } : {}),
      creator_handle: creator?.handle ?? "unknown",
      creator_display_name: creator?.display_name ?? "主理人",
      steward_bot_handle: stewardBot?.handle ?? null,
      steward_bot_display_name:
        stewardBot?.display_name ?? `${row.title.slice(0, 6)}守圈助理`,
      steward_rules_zh: row.steward_rules_zh,
      member_count: memberCount,
      post_count: postCount,
      essence_count: essenceCount,
      active_pairing_count: activePairingCount,
      viewer_pairing_count: viewerPairingCount,
      steward_intercepted_7d: row.steward_intercepted_7d,
      steward_paired_7d: row.steward_paired_7d,
      steward_whisper_zh: whisper,
      joined_by_me: memberRow !== null,
      my_role: myRole,
      my_reputation_score: memberRow ? memberRow.reputation_score : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  listCircles(params: {
    readonly viewerActorId: string;
    readonly q?: string;
    readonly geoCity?: string;
    readonly joinedOnly?: boolean;
    readonly limit?: number;
    readonly cursor?: string;
  }): {
    readonly joined: readonly CircleSummaryView[];
    readonly discover: readonly CircleSummaryView[];
    readonly total: number;
    readonly has_more: boolean;
    readonly next_cursor: string | null;
  } {
    const query = (params.q ?? "").trim().toLowerCase();
    const cityFilter = (params.geoCity ?? "").trim().toLowerCase();

    const rows = this.db
      .prepare(`SELECT c.*, p.circle_id IS NOT NULL AS managed
        FROM dist_circles c
        LEFT JOIN circle_policies p ON c.circle_id = p.circle_id
        WHERE p.circle_id IS NULL OR (p.archived = 0 AND EXISTS (
          SELECT 1 FROM dist_circle_members m WHERE m.circle_id = c.circle_id AND m.actor_id = ?
        ))
        ORDER BY c.updated_at DESC, c.circle_id ASC`)
      .all(params.viewerActorId) as unknown as (DistCircleRow & { managed: number })[];

    const joined: CircleSummaryView[] = [];
    const discover: CircleSummaryView[] = [];

    for (const row of rows) {
      if (cityFilter.length > 0) {
        const rowCity = (row.geo_city ?? "").toLowerCase();
        if (rowCity !== cityFilter && !row.title.toLowerCase().includes(cityFilter)) {
          continue;
        }
      }
      if (query.length > 0) {
        const hay =
          `${row.title} ${row.slug} ${row.manifesto} ${row.geo_city ?? ""} ${row.domain_tags_json} ${row.steward_rules_zh}`.toLowerCase();
        if (!hay.includes(query)) {
          continue;
        }
      }
      const summary = this.hydrateCircleSummary(row, params.viewerActorId, row.managed === 1);
      if (summary.joined_by_me) {
        joined.push(summary);
      } else if (!params.joinedOnly) {
        discover.push(summary);
      }
    }

    joined.sort(
      (a, b) =>
        b.viewer_pairing_count - a.viewer_pairing_count ||
        b.active_pairing_count - a.active_pairing_count ||
        b.post_count - a.post_count ||
        b.updated_at.localeCompare(a.updated_at) ||
        a.circle_id.localeCompare(b.circle_id),
    );
    discover.sort(
      (a, b) =>
        b.post_count +
          b.member_count * 2 +
          b.essence_count * 3 -
          (a.post_count + a.member_count * 2 + a.essence_count * 3) ||
        b.updated_at.localeCompare(a.updated_at) ||
        a.circle_id.localeCompare(b.circle_id),
    );

    const total = joined.length + discover.length;
    const isPaginated =
      params.limit !== undefined ||
      (params.cursor !== undefined && params.cursor.trim().length > 0);
    if (!isPaginated) {
      return Object.freeze({
        joined: Object.freeze(joined),
        discover: Object.freeze(discover),
        total,
        has_more: false,
        next_cursor: null,
      });
    }

    const pageLimit = Math.min(Math.max(params.limit ?? 20, 1), 100);
    const filterKey = JSON.stringify({
      q: query,
      geoCity: cityFilter,
      joinedOnly: Boolean(params.joinedOnly),
    });

    const summaryById = new Map<string, CircleSummaryView>();
    const combinedIds: string[] = [];
    for (const c of joined) {
      summaryById.set(c.circle_id, c);
      combinedIds.push(c.circle_id);
    }
    for (const c of discover) {
      summaryById.set(c.circle_id, c);
      combinedIds.push(c.circle_id);
    }

    let orderedIds: readonly string[] = combinedIds;
    let snapshotId: string | null = null;
    let startOffset = 0;

    if (params.cursor && params.cursor.trim().length > 0) {
      const decoded = decodePaginationCursor(params.cursor);
      if (
        decoded["v"] !== 1 ||
        decoded["scope"] !== "circles" ||
        typeof decoded["off"] !== "number" ||
        !Number.isInteger(decoded["off"]) ||
        decoded["off"] < 0 ||
        decoded["fk"] !== filterKey
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Invalid or mismatched pagination cursor for circles list.",
        );
      }
      const sid = typeof decoded["sid"] === "string" ? decoded["sid"] : "";
      const snap = sid
        ? this.getPaginationSnapshot({
            sid,
            viewerActorId: params.viewerActorId,
            scope: "circles",
            filterKey,
          })
        : null;
      if (snap) {
        // Keep raw snapshot IDs unfiltered so `startOffset` NEVER shifts when earlier items drop out!
        orderedIds = snap.orderedIds;
        snapshotId = sid;
        startOffset = decoded["off"];
      } else {
        const lastId =
          typeof decoded["last_id"] === "string" ? decoded["last_id"] : null;
        const foundIdx = lastId ? combinedIds.indexOf(lastId) : -1;
        startOffset = foundIdx >= 0 ? foundIdx + 1 : decoded["off"];
      }
    }

    const pageIds: string[] = [];
    let scanIdx = startOffset;
    while (scanIdx < orderedIds.length && pageIds.length < pageLimit) {
      const id = orderedIds[scanIdx];
      scanIdx += 1;
      if (id && summaryById.has(id)) {
        pageIds.push(id);
      }
    }
    let hasMore = false;
    for (let k = scanIdx; k < orderedIds.length; k += 1) {
      const id = orderedIds[k];
      if (id && summaryById.has(id)) {
        hasMore = true;
        break;
      }
    }
    const nextOffset = scanIdx;
    if (hasMore && !snapshotId) {
      snapshotId = this.savePaginationSnapshot({
        viewerActorId: params.viewerActorId,
        scope: "circles",
        filterKey,
        orderedIds,
      });
    }
    const nextCursor =
      hasMore && pageIds.length > 0
        ? encodePaginationCursor({
            v: 1,
            scope: "circles",
            fk: filterKey,
            sid: snapshotId,
            off: nextOffset,
            last_id: pageIds[pageIds.length - 1],
          })
        : null;

    const pageJoined: CircleSummaryView[] = [];
    const pageDiscover: CircleSummaryView[] = [];
    for (const id of pageIds) {
      const summary = summaryById.get(id);
      if (!summary) continue;
      if (summary.joined_by_me) {
        pageJoined.push(summary);
      } else {
        pageDiscover.push(summary);
      }
    }

    return Object.freeze({
      joined: Object.freeze(pageJoined),
      discover: Object.freeze(pageDiscover),
      total,
      has_more: hasMore,
      next_cursor: nextCursor,
    });
  }

  createCircle(
    params: CreateCircleRequest & {
      readonly creatorActorId: string;
      readonly explicitCircleId?: string;
      readonly explicitStewardBotId?: string;
      readonly explicitStewardHandle?: string;
      readonly explicitMonogram?: string;
      readonly explicitBlacklist?: readonly string[];
      readonly initialIntercepted7d?: number;
      readonly initialPaired7d?: number;
      readonly createdAt?: string;
      readonly memberActorId?: string;
      readonly memberRole?: CircleMemberRole;
      readonly memberJoinedAt?: string;
      readonly useStewardAsCreator?: boolean;
    },
  ): CircleSummaryView {
    const title = params.title.trim();
    if (title.length < 2 || title.length > 48) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "圈子名称需要 2 到 48 个字符。",
      );
    }
    const manifesto = params.manifesto.trim();
    if (manifesto.length < 2 || manifesto.length > 300) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "圈子主张（Manifesto）需要 2 到 300 个字符。",
      );
    }
    const stewardRulesZh =
      params.steward_rules_zh.trim().length >= 2
        ? params.steward_rules_zh.trim().slice(0, 600)
        : "守住圈子真实交流氛围，静默过滤纯水帖、硬广与低质搬运内容。";

    const geoCity =
      params.geo_city && params.geo_city.trim().length > 0
        ? params.geo_city.trim().slice(0, 32)
        : null;
    if (
      params.mineral_tone !== undefined &&
      !isValidCircleMineralTone(String(params.mineral_tone).trim().toLowerCase())
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "mineral_tone": "${String(params.mineral_tone)}".`,
      );
    }
    const mineralTone = normalizeMineralTone(params.mineral_tone);
    const monogram =
      params.explicitMonogram?.trim() || deriveCircleMonogram(title);
    const domainTags = deriveCircleDomainTags(
      title,
      manifesto,
      geoCity,
      params.domain_tags,
    );
    const customBlacklist =
      params.explicitBlacklist !== undefined
        ? cleanBlacklistKeywords(params.explicitBlacklist)
        : [];
    const derivedBlacklist = extractBlacklistFromRules(stewardRulesZh);
    const blacklist = mergeBlacklistKeywords(customBlacklist, derivedBlacklist);

    if (params.slug !== undefined && params.slug.trim().length > 0) {
      const normalizedExplicitSlug = params.slug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 42);
      if (normalizedExplicitSlug.length > 0) {
        if (/^cir_/i.test(normalizedExplicitSlug)) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            409,
            `Circle slug "${normalizedExplicitSlug}" collides with the reserved circle_id namespace ("cir_*").`,
          );
        }
        const collidesWithCircleId =
          this.db
            .prepare(
              "SELECT 1 FROM dist_circles WHERE LOWER(circle_id) = LOWER(?) LIMIT 1",
            )
            .get(normalizedExplicitSlug) !== undefined;
        if (collidesWithCircleId) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            409,
            `Circle slug "${normalizedExplicitSlug}" collides with an existing circle_id.`,
          );
        }
      }
    }

    const baseSlug = deriveSlugFromTitle(title, params.slug);
    let slug = baseSlug;
    let attempt = 0;
    while (
      /^cir_/i.test(slug) ||
      this.db
        .prepare(
          "SELECT 1 FROM dist_circles WHERE LOWER(slug) = LOWER(?) OR LOWER(circle_id) = LOWER(?)",
        )
        .get(slug, slug) !== undefined
    ) {
      attempt += 1;
      const safeBase = /^cir_/i.test(baseSlug) ? `circle-${baseSlug}` : baseSlug;
      slug = `${safeBase.slice(0, 32)}-${String(attempt)}`;
    }

    const circleId =
      params.explicitCircleId ??
      `cir_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const nowIso = params.createdAt ?? new Date().toISOString();
    const stewardDisplayName =
      params.steward_display_name?.trim() ||
      `${title.replace(/圈$/, "").slice(0, 8)}守圈助理`;

    return this.runInTransaction(() => {
      const stewardBot = this.host.createStewardBotActor({
        ownerActorId: params.creatorActorId,
        slug,
        circleTitle: title,
        displayName: stewardDisplayName,
        manifesto,
        stewardRulesZh,
        ...(params.explicitStewardBotId
          ? { explicitActorId: params.explicitStewardBotId }
          : {}),
        ...(params.explicitStewardHandle
          ? { explicitHandle: params.explicitStewardHandle }
          : {}),
        createdAt: nowIso,
      });

      const effectiveCreatorActorId = params.useStewardAsCreator
        ? stewardBot.actor_id
        : params.creatorActorId;
      const effectiveMemberActorId =
        params.memberActorId ?? effectiveCreatorActorId;
      const effectiveMemberRole: CircleMemberRole =
        params.memberRole ?? "founder";
      const effectiveJoinedAt = params.memberJoinedAt ?? nowIso;
      const initialReputation = effectiveMemberRole === "founder" ? 0.85 : 0.5;

      this.db
        .prepare(
          `INSERT INTO dist_circles (
             circle_id, slug, title, monogram, mineral_tone, manifesto, geo_city,
             domain_tags_json, creator_actor_id, steward_bot_actor_id,
             steward_rules_zh, steward_blacklist_json, steward_custom_blacklist_json, member_count,
             steward_intercepted_7d, steward_paired_7d, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          circleId,
          slug,
          title,
          monogram,
          mineralTone,
          manifesto,
          geoCity,
          JSON.stringify(domainTags),
          effectiveCreatorActorId,
          stewardBot.actor_id,
          stewardRulesZh,
          JSON.stringify(blacklist),
          JSON.stringify(customBlacklist),
          params.initialIntercepted7d ?? 0,
          params.initialPaired7d ?? 0,
          nowIso,
          nowIso,
        );

      this.prepareStmt(
        `INSERT OR IGNORE INTO dist_circle_members (
           circle_id, actor_id, role, reputation_score, last_visited_at, joined_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        circleId,
        effectiveMemberActorId,
        effectiveMemberRole,
        initialReputation,
        effectiveJoinedAt,
        effectiveJoinedAt,
      );

      this.prepareStmt(
        `INSERT INTO dist_circle_reputation_ledger (
           circle_id, actor_id, reputation_score, updated_at
         ) VALUES (?, ?, ?, ?)
         ON CONFLICT(circle_id, actor_id) DO UPDATE SET
           reputation_score = excluded.reputation_score,
           updated_at = excluded.updated_at`,
      ).run(circleId, effectiveMemberActorId, initialReputation, effectiveJoinedAt);

      const createdRow = this.requireCircleRow(circleId);
      return this.hydrateCircleSummary(createdRow, effectiveMemberActorId);
    });
  }

  getCircleSummary(
    circleIdOrSlug: string,
    viewerActorId: string | null,
  ): CircleSummaryView {
    const row = this.requireCircleRow(circleIdOrSlug);
    return this.hydrateCircleSummary(row, viewerActorId);
  }

  joinCircle(
    circleIdOrSlug: string,
    actorId: string,
    role: CircleMemberRole = "member",
    options?: {
      readonly joinedAt?: string;
      readonly preserveCircleUpdatedAt?: boolean;
    },
  ): { readonly circle: CircleSummaryView; readonly joined: boolean } {
    const row = this.requireCircleRow(circleIdOrSlug);
    const nowIso = new Date().toISOString();
    const effectiveJoinedAt = options?.joinedAt ?? nowIso;

    return this.runInTransaction(() => {
      const existing = this.getCircleMemberRow(row.circle_id, actorId);
      if (existing) {
        return Object.freeze({
          circle: this.hydrateCircleSummary(row, actorId),
          joined: true,
        });
      }
      const ledgerRow = this.prepareStmt(
        "SELECT reputation_score FROM dist_circle_reputation_ledger WHERE circle_id = ? AND actor_id = ?",
      ).get(row.circle_id, actorId) as
        | { readonly reputation_score: number }
        | undefined;
      const initialReputation =
        ledgerRow !== undefined
          ? ledgerRow.reputation_score
          : role === "founder"
            ? 0.85
            : 0.5;
      this.prepareStmt(
        `INSERT INTO dist_circle_members (
           circle_id, actor_id, role, reputation_score, last_visited_at, joined_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        row.circle_id,
        actorId,
        role,
        initialReputation,
        effectiveJoinedAt,
        effectiveJoinedAt,
      );
      if (ledgerRow === undefined) {
        this.prepareStmt(
          `INSERT OR IGNORE INTO dist_circle_reputation_ledger (
             circle_id, actor_id, reputation_score, updated_at
           ) VALUES (?, ?, ?, ?)`,
        ).run(row.circle_id, actorId, initialReputation, effectiveJoinedAt);
      }
      const cnt = (
        this.prepareStmt(
          `SELECT COUNT(*) AS cnt
           FROM dist_circle_members m
           JOIN platform_actors a ON a.actor_id = m.actor_id
           WHERE m.circle_id = ?`,
        ).get(row.circle_id) as { readonly cnt: number }
      ).cnt;
      if (options?.preserveCircleUpdatedAt) {
        this.prepareStmt(
          "UPDATE dist_circles SET member_count = ? WHERE circle_id = ?",
        ).run(Math.max(1, cnt), row.circle_id);
      } else {
        this.prepareStmt(
          "UPDATE dist_circles SET member_count = ?, updated_at = ? WHERE circle_id = ?",
        ).run(Math.max(1, cnt), nowIso, row.circle_id);
      }

      const updated = this.requireCircleRow(row.circle_id);
      return Object.freeze({
        circle: this.hydrateCircleSummary(updated, actorId),
        joined: true,
      });
    });
  }

  leaveCircle(
    circleIdOrSlug: string,
    actorId: string,
  ): { readonly circle: CircleSummaryView; readonly joined: boolean } {
    const row = this.requireCircleRow(circleIdOrSlug);
    const existing = this.getCircleMemberRow(row.circle_id, actorId);
    if (existing && existing.role === "founder") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "圈子主理人无法退出自己创建的圈子。",
      );
    }
    if (!existing) {
      return Object.freeze({
        circle: this.hydrateCircleSummary(row, actorId),
        joined: false,
      });
    }
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      this.prepareStmt(
        `INSERT INTO dist_circle_reputation_ledger (
           circle_id, actor_id, reputation_score, updated_at
         ) VALUES (?, ?, ?, ?)
         ON CONFLICT(circle_id, actor_id) DO UPDATE SET
           reputation_score = excluded.reputation_score,
           updated_at = excluded.updated_at`,
      ).run(row.circle_id, actorId, existing.reputation_score, nowIso);

      const delRes = this.prepareStmt(
        "DELETE FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
      ).run(row.circle_id, actorId);

      if (Number(delRes.changes) > 0) {
        const cnt = (
          this.prepareStmt(
            `SELECT COUNT(*) AS cnt
             FROM dist_circle_members m
             JOIN platform_actors a ON a.actor_id = m.actor_id
             WHERE m.circle_id = ?`,
          ).get(row.circle_id) as { readonly cnt: number }
        ).cnt;
        this.prepareStmt(
          "UPDATE dist_circles SET member_count = ?, updated_at = ? WHERE circle_id = ?",
        ).run(Math.max(1, cnt), nowIso, row.circle_id);
      }

      const updated = this.requireCircleRow(row.circle_id);
      return Object.freeze({
        circle: this.hydrateCircleSummary(updated, actorId),
        joined: false,
      });
    });
  }

  private assertIsCircleFounder(circle: DistCircleRow, actorId: string): void {
    if (circle.creator_actor_id === actorId) {
      return;
    }
    const member = this.getCircleMemberRow(circle.circle_id, actorId);
    if (member && member.role === "founder") {
      return;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      "只有圈子主理人可以编辑圈子基础信息与设置。",
    );
  }

  isPostPrimaryCircleFounder(postId: string, actorId: string): boolean {
    const row = this.prepareStmt(
      `SELECT c.circle_id, c.creator_actor_id
       FROM dist_post_enrichments e
       JOIN dist_circles c ON c.circle_id = e.primary_circle_id
       WHERE e.post_id = ?
       LIMIT 1`,
    ).get(postId) as
      | { readonly circle_id: string; readonly creator_actor_id: string }
      | undefined;
    if (!row) {
      return false;
    }
    if (row.creator_actor_id === actorId) {
      return true;
    }
    const member = this.getCircleMemberRow(row.circle_id, actorId);
    return member !== null && member.role === "founder";
  }

  onPostDeleted(postId: string): void {
    this.embeddingCache.delete(postId);
    this.prepareStmt("DELETE FROM dist_posts_fts WHERE post_id = ?").run(
      postId,
    );
  }

  updateCircle(
    circleIdOrSlug: string,
    actorId: string,
    patch: {
      readonly title?: string;
      readonly manifesto?: string;
      readonly geo_city?: string | null;
      readonly domain_tags?: readonly string[];
      readonly mineral_tone?: CircleMineralTone;
      readonly steward_rules_zh?: string;
      readonly steward_blacklist?: readonly string[];
    },
  ): CircleSummaryView {
    const circle = this.requireCircleRow(circleIdOrSlug);
    this.assertIsCircleFounder(circle, actorId);

    const nextTitle =
      patch.title !== undefined ? patch.title.trim() : circle.title;
    if (nextTitle.length < 2 || nextTitle.length > 48) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "圈子名称需要 2 到 48 个字符。",
      );
    }

    const nextManifesto =
      patch.manifesto !== undefined
        ? patch.manifesto.trim()
        : circle.manifesto;
    if (nextManifesto.length < 2 || nextManifesto.length > 300) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "圈子主张（Manifesto）需要 2 到 300 个字符。",
      );
    }

    const nextGeoCity =
      patch.geo_city !== undefined
        ? patch.geo_city !== null && patch.geo_city.trim().length > 0
          ? patch.geo_city.trim().slice(0, 32)
          : null
        : circle.geo_city;

    let nextDomainTags: readonly string[];
    if (patch.domain_tags !== undefined) {
      const cleanedTags: string[] = [];
      const seen = new Set<string>();
      for (const rawTag of patch.domain_tags) {
        const cleaned = rawTag.trim().replace(/^#+/, "");
        if (cleaned.length > 0 && cleaned.length <= 24 && !seen.has(cleaned)) {
          seen.add(cleaned);
          cleanedTags.push(cleaned);
          if (cleanedTags.length >= 8) {
            break;
          }
        }
      }
      nextDomainTags = cleanedTags;
    } else {
      nextDomainTags = safeJsonParse<string[]>(circle.domain_tags_json, []);
    }

    const nextRules =
      patch.steward_rules_zh !== undefined
        ? patch.steward_rules_zh.trim().slice(0, 600)
        : circle.steward_rules_zh;
    if (nextRules.length < 2) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "守圈规则不能为空。",
      );
    }

    const nextTone =
      patch.mineral_tone !== undefined
        ? normalizeMineralTone(patch.mineral_tone)
        : normalizeMineralTone(circle.mineral_tone);
    const nextCustomBlacklist =
      patch.steward_blacklist !== undefined
        ? cleanBlacklistKeywords(patch.steward_blacklist)
        : this.resolveExistingCustomBlacklist(circle);
    const nextDerivedBlacklist = extractBlacklistFromRules(nextRules);
    const nextBlacklist = mergeBlacklistKeywords(
      nextCustomBlacklist,
      nextDerivedBlacklist,
    );
    const nextMonogram =
      patch.title !== undefined && nextTitle !== circle.title
        ? deriveCircleMonogram(nextTitle)
        : circle.monogram;
    const titleChanged = nextTitle !== circle.title;

    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE dist_circles
           SET title = ?,
               monogram = ?,
               manifesto = ?,
               geo_city = ?,
               domain_tags_json = ?,
               mineral_tone = ?,
               steward_rules_zh = ?,
               steward_blacklist_json = ?,
               steward_custom_blacklist_json = ?,
               updated_at = ?
           WHERE circle_id = ?`,
        )
        .run(
          nextTitle,
          nextMonogram,
          nextManifesto,
          nextGeoCity,
          JSON.stringify(nextDomainTags),
          nextTone,
          nextRules,
          JSON.stringify(nextBlacklist),
          JSON.stringify(nextCustomBlacklist),
          nowIso,
          circle.circle_id,
        );

      if (circle.steward_bot_actor_id) {
        this.host.syncStewardBotPrompt({
          botActorId: circle.steward_bot_actor_id,
          circleTitle: nextTitle,
          manifesto: nextManifesto,
          stewardRulesZh: nextRules,
        });
      }

      if (titleChanged) {
        this.host.resyncPostsFtsForCircle?.(circle.circle_id);
      }

      const updated = this.requireCircleRow(circle.circle_id);
      return this.hydrateCircleSummary(updated, actorId);
    });
  }

  private assertCanModerateCircle(circle: DistCircleRow, actorId: string): void {
    if (circle.creator_actor_id === actorId) {
      return;
    }
    const member = this.getCircleMemberRow(circle.circle_id, actorId);
    if (member && (member.role === "founder" || member.role === "moderator")) {
      return;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      "只有圈子主理人或管理员可以调整守圈规则与精选内容。",
    );
  }

  updateCircleSteward(
    circleIdOrSlug: string,
    actorId: string,
    patch: {
      readonly manifesto?: string;
      readonly steward_rules_zh?: string;
      readonly mineral_tone?: CircleMineralTone;
      readonly steward_blacklist?: readonly string[];
    },
  ): CircleSummaryView {
    const circle = this.requireCircleRow(circleIdOrSlug);
    this.assertCanModerateCircle(circle, actorId);

    const nextManifesto =
      patch.manifesto !== undefined
        ? patch.manifesto.trim().slice(0, 300)
        : circle.manifesto;
    if (nextManifesto.length < 2) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "圈子主张不能为空。",
      );
    }

    const nextRules =
      patch.steward_rules_zh !== undefined
        ? patch.steward_rules_zh.trim().slice(0, 600)
        : circle.steward_rules_zh;
    if (nextRules.length < 2) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "守圈规则不能为空。",
      );
    }

    const nextTone =
      patch.mineral_tone !== undefined
        ? normalizeMineralTone(patch.mineral_tone)
        : normalizeMineralTone(circle.mineral_tone);
    const nextCustomBlacklist =
      patch.steward_blacklist !== undefined
        ? cleanBlacklistKeywords(patch.steward_blacklist)
        : this.resolveExistingCustomBlacklist(circle);
    const nextDerivedBlacklist = extractBlacklistFromRules(nextRules);
    const nextBlacklist = mergeBlacklistKeywords(
      nextCustomBlacklist,
      nextDerivedBlacklist,
    );

    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE dist_circles
           SET manifesto = ?,
               steward_rules_zh = ?,
               mineral_tone = ?,
               steward_blacklist_json = ?,
               steward_custom_blacklist_json = ?,
               updated_at = ?
           WHERE circle_id = ?`,
        )
        .run(
          nextManifesto,
          nextRules,
          nextTone,
          JSON.stringify(nextBlacklist),
          JSON.stringify(nextCustomBlacklist),
          nowIso,
          circle.circle_id,
        );

      if (circle.steward_bot_actor_id) {
        this.host.syncStewardBotPrompt({
          botActorId: circle.steward_bot_actor_id,
          circleTitle: circle.title,
          manifesto: nextManifesto,
          stewardRulesZh: nextRules,
        });
      }

      const updated = this.requireCircleRow(circle.circle_id);
      return this.hydrateCircleSummary(updated, actorId);
    });
  }

  toggleCircleEssence(
    circleIdOrSlug: string,
    postId: string,
    actorId: string,
    patch?: {
      readonly is_essence?: boolean;
      readonly is_pinned?: boolean;
      readonly admit_filtered?: boolean;
      readonly steward_action?: "approve";
    },
  ): { readonly circle: CircleSummaryView; readonly postId: string } {
    const circle = this.requireCircleRow(circleIdOrSlug);
    this.assertCanModerateCircle(circle, actorId);

    const postSnap = this.host.getPostRowSnapshot(postId);
    if (!postSnap || this.host.isPostModeratedRemoved(postId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${postId}" not found.`,
      );
    }
    if (!this.host.canViewerAccessChannel(postSnap.channel_thread_id, actorId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You cannot curate a post from a private channel you do not belong to.",
      );
    }

    let enrich = this.db
      .prepare("SELECT * FROM dist_post_enrichments WHERE post_id = ?")
      .get(postId) as DistPostEnrichmentRow | undefined;

    if (!enrich) {
      this.backfillMissingPostEnrichments();
      enrich = this.db
        .prepare("SELECT * FROM dist_post_enrichments WHERE post_id = ?")
        .get(postId) as DistPostEnrichmentRow | undefined;
    }

    if (!enrich) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Enrichment for post "${postId}" not found.`,
      );
    }
    if (enrich.primary_circle_id !== circle.circle_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Cannot curate or pin a post that does not belong to this Circle.",
      );
    }

    const explicitApprove =
      patch?.admit_filtered === true || patch?.steward_action === "approve";
    const wasFiltered = enrich.circle_admission === "steward_filtered";
    const explicitEssence = patch?.is_essence;
    const explicitPinned = patch?.is_pinned;
    const nextEssence =
      explicitEssence !== undefined
        ? explicitEssence
          ? 1
          : 0
        : explicitPinned === undefined && !explicitApprove
          ? enrich.is_circle_essence === 1
            ? 0
            : 1
          : enrich.is_circle_essence;
    const nextPinned =
      explicitPinned !== undefined
        ? explicitPinned
          ? 1
          : 0
        : enrich.is_circle_pinned;

    if (wasFiltered && !explicitApprove && (nextEssence === 1 || nextPinned === 1)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "该帖当前已被守圈助理拦截，请先通过 admit_filtered: true 或 steward_action: 'approve' 显式审核放行，再设为精选或置顶。",
      );
    }

    const nextAdmission =
      wasFiltered && !explicitApprove ? "steward_filtered" : "admitted";
    const clearFilterReason = wasFiltered && explicitApprove;

    const nowMs = Date.now();
    this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE dist_post_enrichments
           SET primary_circle_id = COALESCE(primary_circle_id, ?),
               circle_admission = ?,
               discard_reason = CASE WHEN ? = 1 THEN NULL ELSE discard_reason END,
               steward_reason_zh = CASE WHEN ? = 1 THEN NULL ELSE steward_reason_zh END,
               is_circle_essence = ?,
               is_circle_pinned = ?,
               updated_at_ms = ?
           WHERE post_id = ?`,
        )
        .run(
          circle.circle_id,
          nextAdmission,
          clearFilterReason ? 1 : 0,
          clearFilterReason ? 1 : 0,
          nextEssence,
          nextPinned,
          nowMs,
          postId,
        );

      this.recomputeAuthorCircleTrust(circle.circle_id, postSnap.author_actor_id);

      if (clearFilterReason) {
        this.scanAndUpsertCirclePairings(postId, circle.circle_id, nowMs, false);
      }
    });

    const updatedCircle = this.requireCircleRow(circle.circle_id);
    return Object.freeze({
      circle: this.hydrateCircleSummary(updatedCircle, actorId),
      postId,
    });
  }

  private hydratePairingView(
    row: DistPairingRow,
    viewerActorId: string,
  ): CirclePairingView | null {
    const postASnap = this.host.getPostRowSnapshot(row.post_a_id);
    const postBSnap = this.host.getPostRowSnapshot(row.post_b_id);
    if (!postASnap || !postBSnap) {
      return null;
    }
    if (
      this.host.isPostModeratedRemoved(postASnap.post_id) ||
      this.host.isPostModeratedRemoved(postBSnap.post_id) ||
      this.host.isActorBlocked(postASnap.author_actor_id, postBSnap.author_actor_id) ||
      this.host.isActorBlocked(viewerActorId, postASnap.author_actor_id) ||
      this.host.isActorBlocked(viewerActorId, postBSnap.author_actor_id) ||
      !this.host.canViewerAccessChannel(postASnap.channel_thread_id, viewerActorId) ||
      !this.host.canViewerAccessChannel(postBSnap.channel_thread_id, viewerActorId)
    ) {
      return null;
    }

    const enrichA = this.db
      .prepare(
        "SELECT content_modality, circle_admission, primary_circle_id FROM dist_post_enrichments WHERE post_id = ?",
      )
      .get(postASnap.post_id) as
      | {
          readonly content_modality: string;
          readonly circle_admission: string;
          readonly primary_circle_id: string | null;
        }
      | undefined;
    const enrichB = this.db
      .prepare(
        "SELECT content_modality, circle_admission, primary_circle_id FROM dist_post_enrichments WHERE post_id = ?",
      )
      .get(postBSnap.post_id) as
      | {
          readonly content_modality: string;
          readonly circle_admission: string;
          readonly primary_circle_id: string | null;
        }
      | undefined;
    if (
      !enrichA ||
      !enrichB ||
      enrichA.circle_admission !== "admitted" ||
      enrichB.circle_admission !== "admitted" ||
      enrichA.primary_circle_id !== row.circle_id ||
      enrichB.primary_circle_id !== row.circle_id
    ) {
      return null;
    }
    const modA = normalizeModality(enrichA.content_modality);
    const modB = normalizeModality(enrichB.content_modality);
    const modalitiesCompatible =
      (modA === "supply" && modB === "demand") ||
      (modA === "demand" && modB === "supply") ||
      (modA === "event" && modB === "demand") ||
      (modA === "demand" && modB === "event");
    if (!modalitiesCompatible) {
      return null;
    }

    const actorA = this.host.getActorSnapshot(postASnap.author_actor_id);
    const actorB = this.host.getActorSnapshot(postBSnap.author_actor_id);

    const toSnippet = (
      snap: DistributionPostRowSnapshot,
      actor: DistributionActorSnapshot | null,
      modalityRaw?: string,
    ): CirclePairingPostSnippet => {
      const compactBody = snap.body.replace(/\s+/g, " ").trim();
      return Object.freeze({
        post_id: snap.post_id,
        title: snap.title || deriveEditorialTitle(snap.body),
        body_excerpt:
          compactBody.length > 96
            ? `${compactBody.slice(0, 95)}…`
            : compactBody,
        author_handle: actor?.handle ?? "unknown",
        author_display_name: actor?.display_name ?? "圈友",
        content_modality: normalizeModality(modalityRaw),
        created_at: snap.created_at,
      });
    };

    const involvesMe =
      row.actor_a_id === viewerActorId || row.actor_b_id === viewerActorId;
    const counterpartPostId =
      row.actor_a_id === viewerActorId ? row.post_b_id : row.post_a_id;
    const threadId = row.screening_session_id
      ? this.host.getScreeningThreadIdForSession(row.screening_session_id)
      : null;

    return Object.freeze({
      pairing_id: row.pairing_id,
      circle_id: row.circle_id,
      pair_score: row.pair_score,
      match_score_100: row.match_score_100,
      reason_zh: row.reason_zh,
      highlights: Object.freeze(safeJsonParse<string[]>(row.highlights_json, [])),
      status: (row.status as CirclePairingView["status"]) ?? "suggested",
      screening_session_id: involvesMe ? row.screening_session_id : null,
      thread_id: involvesMe ? threadId : null,
      post_a: toSnippet(postASnap, actorA, enrichA?.content_modality),
      post_b: toSnippet(postBSnap, actorB, enrichB?.content_modality),
      involves_me: involvesMe,
      counterpart_post_id: counterpartPostId,
      created_at: row.created_at,
    });
  }

  getCircleDetailIds(
    circleIdOrSlug: string,
    viewerActorId: string,
    options?: {
      readonly modality?: "all" | ContentModality;
      readonly sort?: "editorial" | "latest";
      readonly limit?: number;
      readonly cursor?: string;
    },
  ): CircleDetailIdsResult {
    const circle = this.requireCircleRow(circleIdOrSlug);
    const memberRow = this.getCircleMemberRow(circle.circle_id, viewerActorId);
    const prevVisitedMs = memberRow
      ? Date.parse(memberRow.last_visited_at) || 0
      : 0;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (memberRow) {
      this.db
        .prepare(
          "UPDATE dist_circle_members SET last_visited_at = ? WHERE circle_id = ? AND actor_id = ?",
        )
        .run(nowIso, circle.circle_id, viewerActorId);
    }

    const enrichRows = this.db
      .prepare(
        `SELECT * FROM dist_post_enrichments
         WHERE primary_circle_id = ?
           AND circle_admission = 'admitted'
         ORDER BY created_at_ms DESC, post_id DESC`,
      )
      .all(circle.circle_id) as unknown as DistPostEnrichmentRow[];

    // Filter out blocked / moderated / private-channel posts
    const visibleEnrichRows: DistPostEnrichmentRow[] = [];
    for (const row of enrichRows) {
      const snap = this.host.getPostRowSnapshot(row.post_id);
      if (!snap) continue;
      if (this.host.isPostModeratedRemoved(snap.post_id)) continue;
      if (this.host.isActorBlocked(viewerActorId, snap.author_actor_id)) {
        continue;
      }
      if (!this.host.canViewerAccessChannel(snap.channel_thread_id, viewerActorId)) {
        continue;
      }
      visibleEnrichRows.push(row);
    }

    // Build live modality facets with circle-contextual labels
    const labels = resolveCircleFacetLabels(circle);
    const modalityCounts = new Map<ContentModality, number>();
    for (const row of visibleEnrichRows) {
      const mod = normalizeModality(row.content_modality);
      modalityCounts.set(mod, (modalityCounts.get(mod) ?? 0) + 1);
    }

    const facetOrder: readonly ContentModality[] = [
      "supply",
      "demand",
      "story",
      "event",
      "alert",
    ];
    const facets: CircleSubFilterFacet[] = [
      Object.freeze({
        key: "all" as const,
        label_zh: labels.all,
        count: visibleEnrichRows.length,
      }),
    ];
    for (const mod of facetOrder) {
      const cnt = modalityCounts.get(mod) ?? 0;
      if (cnt > 0) {
        facets.push(
          Object.freeze({
            key: mod,
            label_zh: labels[mod],
            count: cnt,
          }),
        );
      }
    }

    // Hydrate valid pairings in this circle (validity & ACL filtered BEFORE LIMIT 30!)
    const pairingFilter = this.buildValidPairingSqlFilter(viewerActorId);
    const pairingRows = this.db
      .prepare(
        `SELECT p.*
         FROM dist_circle_pairings p
         ${pairingFilter.joinsSql}
         WHERE p.circle_id = ?
           AND p.status != 'dismissed'
           AND ${pairingFilter.whereSql}
         ORDER BY p.pair_score DESC, p.created_at DESC, p.pairing_id ASC
         LIMIT 30`,
      )
      .all(circle.circle_id, ...pairingFilter.args) as unknown as DistPairingRow[];

    const pairings: CirclePairingView[] = [];
    const viewerPairFitByPost = new Map<string, number>();
    const pairingCountByPost = new Map<string, number>();

    for (const pRow of pairingRows) {
      const hydrated = this.hydratePairingView(pRow, viewerActorId);
      if (!hydrated) continue;
      pairings.push(hydrated);
      pairingCountByPost.set(
        pRow.post_a_id,
        (pairingCountByPost.get(pRow.post_a_id) ?? 0) + 1,
      );
      pairingCountByPost.set(
        pRow.post_b_id,
        (pairingCountByPost.get(pRow.post_b_id) ?? 0) + 1,
      );
      if (pRow.actor_a_id === viewerActorId) {
        viewerPairFitByPost.set(
          pRow.post_b_id,
          Math.max(viewerPairFitByPost.get(pRow.post_b_id) ?? 0, pRow.pair_score),
        );
      } else if (pRow.actor_b_id === viewerActorId) {
        viewerPairFitByPost.set(
          pRow.post_a_id,
          Math.max(viewerPairFitByPost.get(pRow.post_a_id) ?? 0, pRow.pair_score),
        );
      }
    }

    // Author trust lookup map within this circle
    const trustMap = new Map<string, number>();
    const memberRows = this.db
      .prepare(
        "SELECT actor_id, reputation_score FROM dist_circle_members WHERE circle_id = ?",
      )
      .all(circle.circle_id) as {
      readonly actor_id: string;
      readonly reputation_score: number;
    }[];
    for (const m of memberRows) {
      trustMap.set(m.actor_id, m.reputation_score);
    }

    const pinnedRows = visibleEnrichRows
      .filter((r) => r.is_circle_pinned === 1)
      .sort(
        (a, b) =>
          b.updated_at_ms - a.updated_at_ms ||
          b.post_id.localeCompare(a.post_id),
      );

    const essenceRows = visibleEnrichRows
      .filter((r) => r.is_circle_essence === 1)
      .sort(
        (a, b) =>
          b.is_circle_pinned - a.is_circle_pinned ||
          b.quality_score - a.quality_score ||
          b.created_at_ms - a.created_at_ms ||
          b.post_id.localeCompare(a.post_id),
      );

    const modalityFilter =
      options?.modality && options.modality !== "all" ? options.modality : null;
    const filteredStreamRows = modalityFilter
      ? visibleEnrichRows.filter(
          (r) => normalizeModality(r.content_modality) === modalityFilter,
        )
      : visibleEnrichRows;

    const sortMode = options?.sort ?? "editorial";
    let orderedStreamRows: DistPostEnrichmentRow[];
    if (sortMode === "latest") {
      orderedStreamRows = [...filteredStreamRows].sort(
        (a, b) =>
          b.created_at_ms - a.created_at_ms ||
          b.post_id.localeCompare(a.post_id),
      );
    } else {
      const scored = filteredStreamRows.map((row) => {
        const verifiedMatches =
          this.host.getScreeningMatchedCount(row.post_id) +
          (pairingCountByPost.get(row.post_id) ?? 0);
        const uniqueRepliers = this.host.getPostUniqueRepliersCount(row.post_id);
        const score = scoreCircleStreamCandidate({
          is_pinned: row.is_circle_pinned === 1,
          is_essence: row.is_circle_essence === 1,
          quality_score: row.quality_score,
          unique_repliers: uniqueRepliers,
          verified_matches: verifiedMatches,
          pair_fit_for_viewer: viewerPairFitByPost.get(row.post_id) ?? 0,
          author_trust_score: trustMap.get(row.author_actor_id) ?? 0.5,
          last_active_at_ms: row.last_active_at_ms,
          now_ms: nowMs,
          has_unread_activity:
            prevVisitedMs > 0 && row.last_active_at_ms > prevVisitedMs,
        });
        return { row, score };
      });
      scored.sort(
        (a, b) =>
          b.score - a.score ||
          b.row.created_at_ms - a.row.created_at_ms ||
          b.row.post_id.localeCompare(a.row.post_id),
      );
      orderedStreamRows = scored.map((entry) => entry.row);
    }

    const fullStreamIds = orderedStreamRows.map((r) => r.post_id);
    const visibleStreamIdSet = new Set(fullStreamIds);
    const isPaginated =
      options?.limit !== undefined ||
      (options?.cursor !== undefined && options.cursor.trim().length > 0);

    let streamPageIds: readonly string[] = fullStreamIds;
    let hasMore = false;
    let nextCursor: string | null = null;

    if (isPaginated) {
      const pageLimit = Math.min(Math.max(options?.limit ?? 20, 1), 150);
      const filterKey = JSON.stringify({
        circleId: circle.circle_id,
        modality: modalityFilter ?? "all",
        sort: sortMode,
      });

      let orderedIds: readonly string[] = fullStreamIds;
      let snapshotId: string | null = null;
      let startOffset = 0;

      if (options?.cursor && options.cursor.trim().length > 0) {
        const decoded = decodePaginationCursor(options.cursor);
        if (
          decoded["v"] !== 1 ||
          decoded["scope"] !== "circle_stream" ||
          typeof decoded["off"] !== "number" ||
          !Number.isInteger(decoded["off"]) ||
          decoded["off"] < 0 ||
          decoded["fk"] !== filterKey
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Invalid or mismatched pagination cursor for circle stream.",
          );
        }
        const sid = typeof decoded["sid"] === "string" ? decoded["sid"] : "";
        const snap = sid
          ? this.getPaginationSnapshot({
              sid,
              viewerActorId,
              scope: "circle_stream",
              filterKey,
              nowMs,
            })
          : null;
        if (snap) {
          // Keep raw snapshot IDs unfiltered so `startOffset` NEVER skips items when earlier posts drop out!
          orderedIds = snap.orderedIds;
          snapshotId = sid;
          startOffset = decoded["off"];
        } else {
          const lastId =
            typeof decoded["last_id"] === "string" ? decoded["last_id"] : null;
          const foundIdx = lastId ? fullStreamIds.indexOf(lastId) : -1;
          startOffset = foundIdx >= 0 ? foundIdx + 1 : decoded["off"];
        }
      }

      const collectedStreamIds: string[] = [];
      let scanIdx = startOffset;
      while (
        scanIdx < orderedIds.length &&
        collectedStreamIds.length < pageLimit
      ) {
        const id = orderedIds[scanIdx];
        scanIdx += 1;
        if (id && visibleStreamIdSet.has(id)) {
          collectedStreamIds.push(id);
        }
      }
      streamPageIds = collectedStreamIds;
      hasMore = false;
      for (let k = scanIdx; k < orderedIds.length; k += 1) {
        const id = orderedIds[k];
        if (id && visibleStreamIdSet.has(id)) {
          hasMore = true;
          break;
        }
      }
      const nextOffset = scanIdx;
      if (hasMore && !snapshotId) {
        snapshotId = this.savePaginationSnapshot({
          viewerActorId,
          scope: "circle_stream",
          filterKey,
          orderedIds,
          nowMs,
        });
      }
      nextCursor =
        hasMore && streamPageIds.length > 0
          ? encodePaginationCursor({
              v: 1,
              scope: "circle_stream",
              fk: filterKey,
              sid: snapshotId,
              off: nextOffset,
              last_id: streamPageIds[streamPageIds.length - 1],
            })
          : null;
    }

    return Object.freeze({
      circle: this.hydrateCircleSummary(circle, viewerActorId),
      facets: Object.freeze(facets),
      pinned_post_ids: Object.freeze(pinnedRows.map((r) => r.post_id)),
      stream_post_ids: Object.freeze(streamPageIds),
      essence_post_ids: Object.freeze(essenceRows.map((r) => r.post_id)),
      pairings: Object.freeze(pairings),
      has_more: hasMore,
      next_cursor: nextCursor,
    });
  }

  getPairingRowForConnect(
    circleIdOrSlug: string,
    pairingId: string,
  ): { readonly circle: DistCircleRow; readonly pairing: DistPairingRow } {
    const circle = this.requireCircleRow(circleIdOrSlug);
    const pairing = this.db
      .prepare(
        "SELECT * FROM dist_circle_pairings WHERE pairing_id = ? AND circle_id = ?",
      )
      .get(pairingId, circle.circle_id) as DistPairingRow | undefined;
    if (!pairing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Pairing "${pairingId}" not found in circle "${circle.slug}".`,
      );
    }
    return { circle, pairing };
  }

  markPairingConnected(
    pairingId: string,
    screeningSessionId: string | null,
    viewerActorId: string,
  ): CirclePairingView {
    this.db
      .prepare(
        `UPDATE dist_circle_pairings
         SET status = 'connected',
             screening_session_id = COALESCE(?, screening_session_id)
         WHERE pairing_id = ?`,
      )
      .run(screeningSessionId, pairingId);

    const row = this.db
      .prepare("SELECT * FROM dist_circle_pairings WHERE pairing_id = ?")
      .get(pairingId) as DistPairingRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Pairing "${pairingId}" not found.`,
      );
    }
    const hydrated = this.hydratePairingView(row, viewerActorId);
    if (!hydrated) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Pairing "${pairingId}" is no longer accessible.`,
      );
    }
    return hydrated;
  }

  recordPostFeedback(params: {
    readonly viewerActorId: string;
    readonly postId: string;
    readonly kind: DistributionFeedbackKind;
  }): { readonly ok: true; readonly score: number } {
    if (!isValidFeedbackKind(params.kind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid feedback kind "${String(params.kind)}". Expected surface | useful | high_value | not_interested.`,
      );
    }

    const postSnap = this.host.getPostRowSnapshot(params.postId);
    if (!postSnap) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    if (
      !this.host.canViewerAccessChannel(
        postSnap.channel_thread_id,
        params.viewerActorId,
      )
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You do not have access to this private channel post.",
      );
    }

    const scoreMap: Readonly<Record<DistributionFeedbackKind, number>> = {
      surface: 0,
      useful: 1,
      high_value: 2,
      not_interested: -1,
    };
    const score = scoreMap[params.kind];
    const nowMs = Date.now();
    const isSelfAuthor = params.viewerActorId === postSnap.author_actor_id;

    this.runInTransaction(() => {
      const existing = this.db
        .prepare(
          `SELECT 1 FROM dist_feedback_logs
           WHERE viewer_actor_id = ? AND post_id = ? AND signal_kind = ?`,
        )
        .get(params.viewerActorId, params.postId, params.kind);

      if (existing) {
        return;
      }

      this.db
        .prepare(
          `INSERT INTO dist_feedback_logs (
             viewer_actor_id, post_id, signal_kind, score, created_at_ms
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(params.viewerActorId, params.postId, params.kind, score, nowMs);

      if (isSelfAuthor) {
        // Protect author reputation & post stats from self-inflation
        return;
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO dist_post_stats (
             post_id, consumed_count, surface_count, useful_count, high_value_count, negative_count
           ) VALUES (?, 0, 0, 0, 0, 0)`,
        )
        .run(params.postId);

      const colByKind: Readonly<Record<DistributionFeedbackKind, string>> = {
        surface: "surface_count",
        useful: "useful_count",
        high_value: "high_value_count",
        not_interested: "negative_count",
      };
      const targetCol = colByKind[params.kind];
      this.db
        .prepare(
          `UPDATE dist_post_stats SET ${targetCol} = ${targetCol} + 1 WHERE post_id = ?`,
        )
        .run(params.postId);

      const enrich = this.db
        .prepare(
          "SELECT primary_circle_id FROM dist_post_enrichments WHERE post_id = ?",
        )
        .get(params.postId) as { readonly primary_circle_id: string | null } | undefined;
      if (enrich?.primary_circle_id) {
        this.recomputeAuthorCircleTrust(
          enrich.primary_circle_id,
          postSnap.author_actor_id,
        );
      }
    });

    return Object.freeze({ ok: true as const, score });
  }

  private recomputeAuthorCircleTrust(
    circleId: string,
    authorActorId: string,
  ): void {
    const member = this.getCircleMemberRow(circleId, authorActorId);

    const agg = this.prepareStmt(
      `SELECT
         COALESCE(SUM(s.useful_count), 0) AS useful_count,
         COALESCE(SUM(s.high_value_count), 0) AS high_value_count,
         COALESCE(SUM(CASE WHEN e.is_circle_essence = 1 THEN 1 ELSE 0 END), 0) AS essence_count,
         COALESCE(SUM(s.negative_count), 0) AS negative_count,
         COALESCE(SUM(CASE WHEN e.circle_admission = 'steward_filtered' THEN 1 ELSE 0 END), 0) AS steward_filtered_count
       FROM dist_post_enrichments e
       LEFT JOIN dist_post_stats s ON s.post_id = e.post_id
       WHERE e.primary_circle_id = ? AND e.author_actor_id = ?`,
    ).get(circleId, authorActorId) as
      | {
          readonly useful_count: number;
          readonly high_value_count: number;
          readonly essence_count: number;
          readonly negative_count: number;
          readonly steward_filtered_count: number;
        }
      | undefined;

    const nextTrust = computeBayesianCircleTrust({
      useful_count: agg?.useful_count ?? 0,
      high_value_count: agg?.high_value_count ?? 0,
      essence_count: agg?.essence_count ?? 0,
      negative_count: agg?.negative_count ?? 0,
      steward_filtered_count: agg?.steward_filtered_count ?? 0,
    });

    const nowIso = new Date().toISOString();
    this.prepareStmt(
      `INSERT INTO dist_circle_reputation_ledger (
         circle_id, actor_id, reputation_score, updated_at
       ) VALUES (?, ?, ?, ?)
       ON CONFLICT(circle_id, actor_id) DO UPDATE SET
         reputation_score = excluded.reputation_score,
         updated_at = excluded.updated_at`,
    ).run(circleId, authorActorId, nextTrust, nowIso);

    if (member) {
      this.prepareStmt(
        "UPDATE dist_circle_members SET reputation_score = ? WHERE circle_id = ? AND actor_id = ?",
      ).run(nextTrust, circleId, authorActorId);
    }
  }

  getDismissedPostIds(viewerActorId: string): ReadonlySet<string> {
    const rows = this.prepareStmt(
      `SELECT post_id FROM dist_feedback_logs
       WHERE viewer_actor_id = ? AND signal_kind = 'not_interested'`,
    ).all(viewerActorId) as { readonly post_id: string }[];
    return new Set(rows.map((r) => r.post_id));
  }

  /**
   * Computes a normalized 256d viewer interest vector from positive feedback, bookmarks,
   * and recent authored posts (plus optional query text).
   */
  private buildViewerInterestVector(
    viewerActorId: string,
    queryText?: string,
    circleId?: string,
  ): Float32Array | null {
    const sum = new Float32Array(256);
    let totalWeight = 0;

    if (queryText && queryText.trim().length > 0) {
      const qVec = computeSemanticEmbedding256(queryText);
      for (let i = 0; i < 256; i += 1) {
        sum[i] = (sum[i] ?? 0) + (qVec[i] ?? 0) * 3.0;
      }
      totalWeight += 3.0;
    }

    const feedbackRows = this.prepareStmt(
      `SELECT f.post_id, f.score, e.embedding_f32
       FROM dist_feedback_logs f
       JOIN dist_post_enrichments e ON e.post_id = f.post_id
       WHERE f.viewer_actor_id = ? AND f.score > 0
         AND (? IS NULL OR e.primary_circle_id = ?)
       ORDER BY f.created_at_ms DESC
       LIMIT 25`,
    ).all(viewerActorId, circleId ?? null, circleId ?? null) as {
      readonly post_id: string;
      readonly score: number;
      readonly embedding_f32: Uint8Array | Buffer | null;
    }[];

    for (const row of feedbackRows) {
      if (!row.embedding_f32 || row.embedding_f32.byteLength === 0) continue;
      const vec =
        this.embeddingCache.get(row.post_id) ??
        deserializeFloat32Embedding(row.embedding_f32);
      const weight = row.score >= 2 ? 1.5 : 1.0;
      for (let i = 0; i < 256; i += 1) {
        sum[i] = (sum[i] ?? 0) + (vec[i] ?? 0) * weight;
      }
      totalWeight += weight;
    }

    if (totalWeight <= 0) {
      return null;
    }
    return normalizeL2Vector(sum);
  }

  queryFts5PostScores(queryText: string, limit = 120, circleId?: string): ReadonlyMap<string, number> {
    const matchExpr = buildFts5MatchQuery(queryText);
    const scores = new Map<string, number>();
    if (!matchExpr) {
      return scores;
    }
    try {
      const rows = this.db
        .prepare(
          `SELECT post_id, bm25(dist_posts_fts, 4.0, 1.5, 3.0, 2.5, 2.0) AS rank
           FROM dist_posts_fts
           WHERE dist_posts_fts MATCH ?
             AND (? IS NULL OR EXISTS (SELECT 1 FROM dist_post_enrichments e
               WHERE e.post_id = dist_posts_fts.post_id AND e.primary_circle_id = ?))
           ORDER BY rank ASC
           LIMIT ?`,
        )
        .all(matchExpr, circleId ?? null, circleId ?? null, limit) as {
        readonly post_id: string;
        readonly rank: number;
      }[];
      for (const row of rows) {
        // SQLite bm25() returns negative numbers (more negative = stronger match)
        const magnitude = Math.abs(row.rank);
        const norm = Math.min(1, magnitude / (magnitude + 2.5));
        scores.set(row.post_id, Math.max(0.25, norm));
      }
    } catch {
      // Never throw on unexpected FTS5 edge input; caller falls back to substring search
    }
    return scores;
  }

  popFeedSessionPage(
    viewerActorId: string,
    limit: number,
    filterKey = "default",
  ): {
    readonly pageIds: readonly string[];
    readonly remainingIds: readonly string[];
    readonly hasMore: boolean;
    readonly foundSession: boolean;
  } {
    const nowMs = Date.now();
    const row = this.db
      .prepare(
        `SELECT viewer_actor_id, filter_key, overflow_ids_json, expires_at_ms
         FROM dist_feed_filter_sessions
         WHERE viewer_actor_id = ? AND filter_key = ?`,
      )
      .get(viewerActorId, filterKey) as
      | {
          readonly viewer_actor_id: string;
          readonly filter_key: string;
          readonly overflow_ids_json: string;
          readonly expires_at_ms: number;
        }
      | undefined;

    if (!row || row.expires_at_ms < nowMs) {
      return {
        pageIds: [],
        remainingIds: [],
        hasMore: false,
        foundSession: false,
      };
    }

    const overflow = safeJsonParse<string[]>(row.overflow_ids_json, []);
    const pageIds = overflow.slice(0, limit);
    const remaining = overflow.slice(limit);

    this.db
      .prepare(
        `UPDATE dist_feed_filter_sessions
         SET overflow_ids_json = ?, expires_at_ms = ?
         WHERE viewer_actor_id = ? AND filter_key = ?`,
      )
      .run(
        JSON.stringify(remaining),
        nowMs + FEED_SESSION_TTL_MS,
        viewerActorId,
        filterKey,
      );

    return {
      pageIds,
      remainingIds: remaining,
      hasMore: remaining.length > 0,
      foundSession: true,
    };
  }

  saveFeedSessionOverflow(
    viewerActorId: string,
    overflowIds: readonly string[],
    filterKey = "default",
  ): void {
    const nowMs = Date.now();
    this.db
      .prepare("DELETE FROM dist_feed_filter_sessions WHERE expires_at_ms < ?")
      .run(nowMs);
    this.db
      .prepare(
        `INSERT INTO dist_feed_filter_sessions (
           viewer_actor_id, filter_key, overflow_ids_json, expires_at_ms
         ) VALUES (?, ?, ?, ?)
         ON CONFLICT(viewer_actor_id, filter_key) DO UPDATE SET
           overflow_ids_json = excluded.overflow_ids_json,
           expires_at_ms = excluded.expires_at_ms`,
      )
      .run(
        viewerActorId,
        filterKey,
        JSON.stringify(overflowIds.slice(0, 400)),
        nowMs + FEED_SESSION_TTL_MS,
      );
  }

  recordFeedImpressions(
    viewerActorId: string,
    postIds: readonly string[],
    nowMs = Date.now(),
  ): void {
    if (postIds.length === 0) {
      return;
    }
    const dayKey = formatUtcDayKey(nowMs);

    this.runInTransaction(() => {
      const insertImpr = this.prepareStmt(
        `INSERT INTO dist_impressions (
           day_key, viewer_actor_id, post_id, semantic_group_id, created_at_ms
         ) VALUES (?, ?, ?, ?, ?)`,
      );
      const ensureStats = this.prepareStmt(
        `INSERT OR IGNORE INTO dist_post_stats (
           post_id, consumed_count, surface_count, useful_count, high_value_count, negative_count
         ) VALUES (?, 0, 0, 0, 0, 0)`,
      );
      const incConsumed = this.prepareStmt(
        "UPDATE dist_post_stats SET consumed_count = consumed_count + 1 WHERE post_id = ?",
      );
      const getGroup = this.prepareStmt(
        "SELECT semantic_group_id FROM dist_post_enrichments WHERE post_id = ?",
      );

      for (const postId of postIds) {
        const row = getGroup.get(postId) as
          | { readonly semantic_group_id: string }
          | undefined;
        const groupId = row?.semantic_group_id || postId;
        insertImpr.run(dayKey, viewerActorId, postId, groupId, nowMs);
        ensureStats.run(postId);
        incConsumed.run(postId);
        this.impressionBloom.record(viewerActorId, groupId, dayKey);
      }
    });
  }

  rankDiscoveryCandidates(params: {
    readonly botrank?: PlazaRanking;
    readonly viewerActorId: string;
    readonly candidatePostIds: readonly string[];
    readonly circleId?: string;
    readonly limit: number;
    readonly action?: FeedPaginationAction;
    readonly queryText?: string;
    readonly geoCity?: string;
  }): DiscoveryRankingResult {
    const nowMs = Date.now();
    if (params.candidatePostIds.length === 0) {
      return {
        orderedPostIds: [],
        overflowPostIds: [],
        hasMore: false,
        injectedColdStartId: null,
      };
    }

    // Deduplicate candidate IDs and bound batch fetches strictly to candidates (never full-table scans!)
    const uniqueCandidateIds = [...new Set(params.candidatePostIds)];

    const scope = params.circleId ?? null;
    const joinedCircles = new Set<string>(
      (
        this.prepareStmt(
          `SELECT circle_id FROM dist_circle_members JOIN dist_public_circles USING (circle_id)
           WHERE actor_id = ? AND (? IS NULL OR circle_id = ?)`,
        ).all(params.viewerActorId, scope, scope) as { readonly circle_id: string }[]
      ).map((r) => r.circle_id),
    );
    const joinedCities = new Set<string>();
    if (params.geoCity && params.geoCity.trim().length > 0) {
      joinedCities.add(params.geoCity.trim());
    }
    if (joinedCircles.size > 0) {
      const circleRows = this.prepareStmt(
        "SELECT circle_id, geo_city FROM dist_public_circles WHERE geo_city IS NOT NULL",
      ).all() as { readonly circle_id: string; readonly geo_city: string }[];
      for (const c of circleRows) {
        if (joinedCircles.has(c.circle_id)) {
          joinedCities.add(c.geo_city);
        }
      }
    }

    const followingIds = this.host.listFollowingActorIds(params.viewerActorId);
    const viewerVector = this.buildViewerInterestVector(
      params.viewerActorId,
      params.queryText,
      params.circleId,
    );
    const ftsScores = params.queryText
      ? this.queryFts5PostScores(params.queryText, 120, params.circleId)
      : new Map<string, number>();

    // Collect viewer's complementary active modalities (uses idx_dist_enrich_author_mod)
    const viewerModalities = new Set<ContentModality>(
      (
        this.prepareStmt(
          `SELECT DISTINCT content_modality FROM dist_post_enrichments
           WHERE author_actor_id = ? AND content_modality IN ('supply', 'demand', 'event')
             AND (? IS NULL OR primary_circle_id = ?)`,
        ).all(params.viewerActorId, scope, scope) as { readonly content_modality: string }[]
      ).map((r) => normalizeModality(r.content_modality)),
    );

    const enrichMap = new Map<string, DistPostEnrichmentRow>();
    const statsMap = new Map<string, DistPostStatsRow>();
    const postMetaMap = new Map<
      string,
      { readonly author_actor_id: string; readonly created_at: string }
    >();
    const screeningMatchedMap = new Map<string, number>();

    const CHUNK_SIZE = 400;
    for (let offset = 0; offset < uniqueCandidateIds.length; offset += CHUNK_SIZE) {
      const chunk = uniqueCandidateIds.slice(offset, offset + CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");

      const enrichRows = this.db
        .prepare(
          `SELECT * FROM dist_post_enrichments WHERE post_id IN (${placeholders})`,
        )
        .all(...chunk) as unknown as DistPostEnrichmentRow[];
      for (const row of enrichRows) {
        enrichMap.set(row.post_id, row);
      }

      const statsRows = this.db
        .prepare(
          `SELECT * FROM dist_post_stats WHERE post_id IN (${placeholders})`,
        )
        .all(...chunk) as unknown as DistPostStatsRow[];
      for (const row of statsRows) {
        statsMap.set(row.post_id, row);
      }

      const postRows = this.db
        .prepare(
          `SELECT post_id, author_actor_id, created_at FROM social_posts WHERE post_id IN (${placeholders})`,
        )
        .all(...chunk) as {
        readonly post_id: string;
        readonly author_actor_id: string;
        readonly created_at: string;
      }[];
      for (const row of postRows) {
        postMetaMap.set(row.post_id, {
          author_actor_id: row.author_actor_id,
          created_at: row.created_at,
        });
      }

      const matchRows = this.db
        .prepare(
          `SELECT source_post_id, COUNT(*) AS cnt
           FROM screening_sessions
           WHERE source_kind = 'post'
             AND source_post_id IN (${placeholders})
             AND status IN ('matched', 'handed_off')
           GROUP BY source_post_id`,
        )
        .all(...chunk) as {
        readonly source_post_id: string;
        readonly cnt: number;
      }[];
      for (const row of matchRows) {
        screeningMatchedMap.set(row.source_post_id, row.cnt);
      }
    }

    const rankedCandidates: RankedDiscoveryCandidate[] = [];
    for (const postId of uniqueCandidateIds) {
      const enrich = enrichMap.get(postId);
      const postMeta = postMetaMap.get(postId);
      if (!postMeta || (scope && enrich?.primary_circle_id !== scope)) continue;

      const modality = normalizeModality(enrich?.content_modality);
      const createdAtMs =
        enrich?.created_at_ms ?? (Date.parse(postMeta.created_at) || nowMs);
      const stats = statsMap.get(postId);
      const consumedCount = stats?.consumed_count ?? 0;

      const freshness = computeModalityFreshness({
        content_modality: modality,
        created_at_ms: createdAtMs,
        now_ms: nowMs,
        expires_at_ms: enrich?.expires_at_ms ?? null,
        event_start_at_ms: enrich?.event_start_at_ms ?? null,
      });

      const isJoinedCircle =
        enrich?.primary_circle_id !== null &&
        enrich?.primary_circle_id !== undefined &&
        joinedCircles.has(enrich.primary_circle_id);

      let circleAffinity: number | null = null;
      if (isJoinedCircle) {
        circleAffinity = 1.0;
      } else if (enrich) {
        const affinities = safeJsonParse<CircleAffinityMatch[]>(
          enrich.circle_affinities_json,
          [],
        );
        const bestJoined = affinities.find((a) => joinedCircles.has(a.circle_id));
        if (bestJoined) {
          circleAffinity = bestJoined.score;
        }
      }

      const geoMatch =
        enrich?.geo_city && joinedCities.has(enrich.geo_city) ? 1.0 : null;

      let semanticCosine: number | null = null;
      if (viewerVector && enrich) {
        const postVec = this.getEmbeddingForEnrichmentRow(enrich);
        semanticCosine = Math.max(0, cosineSimilarity256(viewerVector, postVec));
      }

      const complementsIntent =
        (modality === "supply" && viewerModalities.has("demand")) ||
        (modality === "demand" && viewerModalities.has("supply")) ||
        (modality === "event" && viewerModalities.has("demand"));

      const baseScore = scoreDiscoveryCandidate({
        lexical_bm25_norm: ftsScores.get(postId) ?? null,
        semantic_cosine: semanticCosine,
        circle_affinity: circleAffinity,
        geo_match: geoMatch,
        quality_score: enrich?.quality_score ?? 0.55,
        freshness,
        consumed_count: consumedCount,
        useful_count: stats?.useful_count ?? 0,
        high_value_count: stats?.high_value_count ?? 0,
        matched_screening_count: screeningMatchedMap.get(postId) ?? 0,
        negative_count: stats?.negative_count ?? 0,
        complements_viewer_intent: complementsIntent,
        is_draft: false,
      });

      const groupId = enrich?.semantic_group_id || postId;
      rankedCandidates.push({
        post_id: postId,
        author_actor_id: postMeta.author_actor_id,
        primary_circle_id: enrich?.primary_circle_id ?? null,
        semantic_group_id: groupId,
        content_modality: modality,
        quality_score: enrich?.quality_score ?? 0.55,
        score: params.botrank?.score(postId, baseScore, {
          lexical: ftsScores.get(postId) ?? 0, similarity: semanticCosine ?? 0,
          joined: Number(isJoinedCircle), geo: geoMatch ?? 0, freshness,
          quality: enrich?.quality_score ?? 0.55, complement: Number(complementsIntent),
        }) ?? baseScore,
        is_following_author:
          postMeta.author_actor_id === params.viewerActorId ||
          followingIds.has(postMeta.author_actor_id),
        is_joined_circle: isJoinedCircle,
        is_cold_start_unexposed: consumedCount === 0,
        is_swing_i2i: semanticCosine !== null && semanticCosine >= 0.45,
        created_at_ms: createdAtMs,
      });
    }

    const applyBloomHiding = params.action === "refresh";
    const unseenCandidates = rankedCandidates.filter(
      (c) => !this.impressionBloom.hasSeen(params.viewerActorId, c.semantic_group_id),
    );

    if (applyBloomHiding && unseenCandidates.length >= 3) {
      const strictResult = applyDiscoveryRerankAndDiversity(rankedCandidates, {
        viewer_actor_id: params.viewerActorId,
        limit: params.limit,
        seen_group_checker: (groupId) =>
          this.impressionBloom.hasSeen(params.viewerActorId, groupId),
        min_score_threshold: 0.05,
      });

      const pageIds = [...strictResult.page_ids];
      const overflowIds = [...strictResult.overflow_ids];

      // Graceful backfill on small local/test DBs (< 20 candidates) so repeated refreshes never look sparse
      if (rankedCandidates.length < 20 && pageIds.length < Math.min(params.limit, rankedCandidates.length)) {
        const alreadyPicked = new Set<string>([...pageIds, ...overflowIds]);
        const seenBackfill = rankedCandidates
          .filter((c) => !alreadyPicked.has(c.post_id))
          .map((c) => ({ ...c, score: c.score * 0.55 }))
          .sort(
            (a, b) =>
              b.score - a.score || b.created_at_ms - a.created_at_ms,
          );
        for (const item of seenBackfill) {
          if (pageIds.length < params.limit) {
            pageIds.push(item.post_id);
          } else {
            overflowIds.push(item.post_id);
          }
        }
      }

      return {
        orderedPostIds: pageIds,
        overflowPostIds: overflowIds,
        hasMore: overflowIds.length > 0,
        injectedColdStartId: strictResult.injected_cold_start_id,
      };
    }

    // Either non-refresh load OR small DB where unseen < 3 -> demote seen by 0.55x without blanking feed
    const adjustedCandidates: RankedDiscoveryCandidate[] = applyBloomHiding
      ? rankedCandidates.map((c) =>
          this.impressionBloom.hasSeen(params.viewerActorId, c.semantic_group_id)
            ? { ...c, score: c.score * 0.55 }
            : c,
        )
      : rankedCandidates;

    const reranked = applyDiscoveryRerankAndDiversity(adjustedCandidates, {
      viewer_actor_id: params.viewerActorId,
      limit: params.limit,
      min_score_threshold: 0.05,
    });

    // Preserve diversity-ranked head, then fill up to `limit` with any diversity-deferred
    // overflow items when the pool is smaller than `limit` (e.g. single-circle filter or small DB)
    const pageIds = [...reranked.page_ids];
    let overflowIds = [...reranked.overflow_ids];
    const covered = new Set<string>([...pageIds, ...overflowIds]);
    for (const c of adjustedCandidates) {
      if (!covered.has(c.post_id)) {
        overflowIds.push(c.post_id);
        covered.add(c.post_id);
      }
    }
    if (pageIds.length < params.limit && overflowIds.length > 0) {
      const needed = params.limit - pageIds.length;
      pageIds.push(...overflowIds.slice(0, needed));
      overflowIds = overflowIds.slice(needed);
    }

    return {
      orderedPostIds: pageIds,
      overflowPostIds: overflowIds,
      hasMore: overflowIds.length > 0,
      injectedColdStartId: reranked.injected_cold_start_id,
    };
  }

  buildMilestoneNotices(
    viewerActorId: string,
    circleIdOrSlug?: string,
  ): readonly DistributionMilestoneNotice[] {
    const notices: DistributionMilestoneNotice[] = [];
    const scope = circleIdOrSlug?.trim();
    const circleId = scope ? this.resolveCircleRow(scope)?.circle_id : undefined;
    if (scope && !circleId) return notices;
    const scopeFilter = circleId ? "AND c.circle_id = ?" : "";
    const scopeArgs = circleId ? [circleId] : [];

    // 1. Active circle pairings involving viewer (only valid, admitted, non-removed, non-blocked, accessible pairings)
    const pairingFilter = this.buildValidPairingSqlFilter(viewerActorId);
    const pairedRows = this.db
      .prepare(
        `SELECT p.pairing_id, p.post_a_id, p.post_b_id, p.actor_a_id, p.match_score_100, p.created_at, c.title AS circle_title
         FROM dist_circle_pairings p
         JOIN dist_public_circles c ON c.circle_id = p.circle_id
         ${pairingFilter.joinsSql}
         WHERE (p.actor_a_id = ? OR p.actor_b_id = ?)
           ${scopeFilter}
           AND p.status = 'suggested'
           AND ${pairingFilter.whereSql}
         ORDER BY p.pair_score DESC, p.created_at DESC, p.pairing_id ASC
         LIMIT 2`,
      )
      .all(viewerActorId, viewerActorId, ...scopeArgs, ...pairingFilter.args) as {
      readonly pairing_id: string;
      readonly post_a_id: string;
      readonly post_b_id: string;
      readonly actor_a_id: string;
      readonly match_score_100: number;
      readonly created_at: string;
      readonly circle_title: string;
    }[];

    for (const row of pairedRows) {
      const ownPostId =
        row.actor_a_id === viewerActorId ? row.post_a_id : row.post_b_id;
      notices.push(
        Object.freeze({
          milestone_id: `ms_pair_${row.pairing_id}`,
          post_id: ownPostId,
          kind: "circle_paired" as const,
          message_zh: `「${row.circle_title}」守圈助理为你发现 1 组 ${row.match_score_100} 分高契合对接`,
          created_at: row.created_at,
        }),
      );
    }

    // 2. Viewer's posts archived into Circle Essence Wiki
    const essenceRows = this.prepareStmt(
      `SELECT e.post_id, e.updated_at_ms, c.title AS circle_title
       FROM dist_post_enrichments e
       JOIN dist_public_circles c ON c.circle_id = e.primary_circle_id
       WHERE e.author_actor_id = ?
         ${scopeFilter}
         AND e.is_circle_essence = 1
         AND e.circle_admission = 'admitted'
         AND COALESCE((
           SELECT ma.action FROM bc_moderation_actions ma
           WHERE ma.target_kind = 'post' AND ma.target_id = e.post_id
           ORDER BY ma.rowid DESC LIMIT 1
         ), '') != 'admin_remove'
       ORDER BY e.updated_at_ms DESC, e.post_id DESC
       LIMIT 2`,
    ).all(viewerActorId, ...scopeArgs) as {
      readonly post_id: string;
      readonly updated_at_ms: number;
      readonly circle_title: string;
    }[];

    for (const row of essenceRows) {
      notices.push(
        Object.freeze({
          milestone_id: `ms_essence_${row.post_id}`,
          post_id: row.post_id,
          kind: "essence_archived" as const,
          message_zh: `你的笔记已收入「${row.circle_title}」精选沉淀 Wiki`,
          created_at: new Date(row.updated_at_ms).toISOString(),
        }),
      );
    }

    return Object.freeze(notices.slice(0, 3));
  }
}
