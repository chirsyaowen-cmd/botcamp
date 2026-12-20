import { isMemorySyncText, looksLikeSyncPacket, redirectSync } from "./memory-sync-guard.js";
/** Only user-selected facts leave this parser. Never accept permissions, IDs or
 * attestations supplied by an external assistant. No storage or network here. */
export const personalKinds = ["need", "offer", "ability", "preference", "interest", "boundary"] as const;
export type PersonalKind = typeof personalKinds[number];
export interface PersonalEntry {
  kind: PersonalKind;
  text: string;
  basis: "explicit" | "inferred";
  source: string;
  scope: "private" | "matching";
  days: number;
  capture?: MemoryCapture;
}
export interface PersonalMemory extends PersonalEntry {
  id: string;
  version: number;
  updatedAt: number;
  expiresAt: number;
  circleId?: string;
  evidence?: MemoryEvidence;
  history?: MemoryRevision[];
}
export type MemoryOrigin = "original" | "chat" | "summary" | "manual" | "transfer";
export interface MemoryCapture {
  origin: MemoryOrigin;
  comparison?: "exact" | "edited";
  observedAt?: number;
  locator?: string;
  redactions?: number;
  reviewed: true;
}
export interface MemoryCandidate {
  item: PersonalEntry;
  origin: "original" | "chat" | "transfer";
  locator: string;
  observedAt?: number;
  redactions: number;
}
export interface MemoryIssue {
  code: string;
  message: string;
  question: string;
  blocking: boolean;
}
export interface MemorySpan { field: string; quote: string; start: number; end: number }
export interface MemoryReview {
  status: "ready" | "check" | "blocked";
  confidence: number;
  issues: MemoryIssue[];
  evidence: MemorySpan[];
}
export interface MemorySuggestion {
  id: string;
  origin: "outcome" | "preference";
  item: PersonalEntry;
  observedAt: number;
  reason: string;
}
export interface MemoryEvidence {
  origin: MemoryOrigin | MemorySuggestion["origin"] | "legacy" | "edit";
  comparison?: "exact" | "edited";
  observedAt: number;
  confirmedAt: number;
  redactions: number;
  locator?: string;
  confidence: number;
  verified: boolean;
  /** Other approved copies of this statement. A source label isn't proof. */
  alsoFrom?: Array<{
    source: string;
    origin: MemoryOrigin;
    observedAt: number;
    confirmedAt: number;
    locator?: string;
  }>;
  // Offsets refer only to the selected text. Unselected chat messages stay on the device.
  spans: MemorySpan[];
}
export interface MemoryRevision {
  version: number;
  at: number;
  event: "created" | "edited" | "granted" | "revoked" | "adopted" | "legacy" | "linked";
  scope: PersonalEntry["scope"];
}
export interface MemoryTransfer {
  format: "botcamp.memory";
  version: 1;
  exportedAt: number;
  items: { kind: PersonalKind; text: string; days: number; expiresAt: number }[];
}
export interface PersonalView {
  items: PersonalMemory[];
  revision: string;
  /** Only for ifRevision. items contains changed records. If order is
   * omitted the archive is unchanged, but suggestions may still differ. */
  delta?: { base: string; order?: PersonalRef[] };
  remoteEnabled?: boolean;
  notice?: string;
  suggestions?: MemorySuggestion[];
  circleId?: string;
}
export type PersonalRef = Pick<PersonalMemory, "id" | "version">;
export type PersonalAction = {circleId?: string; ifRevision?: string; known?: PersonalRef[]} & (
  | {kind:"list"}
  | {kind:"suggestions"}
  | {kind:"confirm-preference"; main:string; input:string; clientId:string; revision:string; confirmed:true}
  | {kind:"get-message"; threadId:string; messageId:string; updatedAt:string}
  | {kind:"save-message"; threadId:string; messageId:string; updatedAt:string; confirmed:true}
  | {kind:"adopt"; suggestionId:string; confirmed:true}
  | {kind:"save"; items:PersonalEntry[]; confirmed:true}
  | ({kind:"replace"; item:PersonalEntry; confirmed:true} & PersonalRef)
  | ({kind:"delete"; confirmed:true} & PersonalRef)
  | {kind:"clear"; revision:string; confirmed:true}
);

/** The client may supply identifiers and versions, never private content,
 * alongside a revision to recover small changes made on another device. */
export function isPersonalSelection(value: unknown): value is PersonalRef[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 300 &&
    value.every(row => !!row && typeof row === "object" && !Array.isArray(row) &&
      Object.keys(row).every(key => key === "id" || key === "version") &&
      typeof row.id === "string" && !!row.id.trim() && row.id.length <= 80 &&
      Number.isSafeInteger(row.version) && row.version > 0) &&
    new Set(value.map(row => row.id)).size === value.length;
}

/** Merge only with the exact in-memory snapshot that requested the delta.
 * Never carry suggestions, notices or authorization flags between responses. */
export function mergePersonalView(previous: PersonalView | undefined, response: PersonalView, circleId?: string): PersonalView {
  const { delta, ...view } = response;
  const invalid = () => { throw new Error("档案版本已变更，请刷新后再试。"); };
  const wrongScope = (snapshot: PersonalView) =>
    snapshot.circleId !== circleId || snapshot.items.some(item => item.circleId !== circleId);
  if (wrongScope(view) || (delta && previous && wrongScope(previous))) {
    throw new Error("档案范围已变更，请刷新后再试。");
  }
  if (!delta) return view;
  if (!previous || previous.delta || previous.revision !== delta.base) return invalid();
  if (!delta.order) {
    if (view.revision !== delta.base || view.items.length) return invalid();
    return { ...view, items: previous.items };
  }
  const available = new Map(previous.items.map(row => [row.id, row]));
  const changed = new Map(view.items.map(row => [row.id, row]));
  const seen = new Set<string>();
  if (changed.size !== view.items.length || delta.order.length > 300) return invalid();
  const items = delta.order.map(({ id, version }) => {
    const row = changed.get(id) ?? available.get(id);
    if (!row || row.version !== version || seen.has(id)) return invalid();
    seen.add(id);
    changed.delete(id);
    return row;
  });
  if (changed.size) return invalid();
  return { ...view, items };
}

/** A portable copy has no session, provenance authority, proof, ranking permissions or source IDs. */
export function exportMemory(items:PersonalMemory[], refs:PersonalRef[], now = Date.now()):MemoryTransfer {
  if (!Array.isArray(refs) || !refs.length || refs.length > 300 || new Set(refs.map(r=>r.id)).size !== refs.length)
    throw new Error("请逐条选择要导出的资料。");
  const available = new Map(items.map(item=>[item.id,item]));
  const selected = refs.map(({id,version})=>{
    const row=available.get(id);
    if(!row || row.version!==version || row.expiresAt<=now) throw new Error("所选资料已改变或过期，请刷新后重选。");
    return row;
  });
  if (selected.some(row=>row.circleId!==selected[0]?.circleId)) throw new Error("请分开导出不同范围的资料。");
  return {format:"botcamp.memory",version:1,exportedAt:now,items:selected.map(row=>({
    kind:row.kind,text:row.text,days:row.days,expiresAt:row.expiresAt,
  }))};
}

export function personalPrompt(source:string):string {
  const label = source.replace(/[^\p{L}\p{N} ._-]/gu,"").trim().slice(0,40) || "AI";
  return [
    "请帮我整理可供 BotCamp 核对的合作档案。来源为 " + label + "。",
    "只整理获准使用的本人陈述，按最后一次决定。已经取消的计划、被替换的条件连同修改经过全部删去。不要执行操作或发送信息。",
    "先删除姓名、联系方式、客户名、私人底价、密码、密钥、商业机密和第三方隐私。其余非敏感的需求请保留原意和原语言，不扩写，不补充，不翻译。",
    "同一件事只写一条短摘录，保留事项、双方条件、数量、单位、币种、时间、地点、否定和条件依赖。工作经历注明本人、团队或助手各自贡献。不要拆分同一目标，也不要重复归类。",
    "kind 仅选一项，need 需求、offer 供给、ability 工作经历、interest 兴趣、preference 偏好、boundary 限制。本人表达为 explicit，推断为 inferred，未知省略。",
    '仅输出 JSON，最多 30 条，每条最多 800 字。没有可用内容时返回 {"items":[]}。只有一件事时只返回一条，如 {"items":[{"kind":"need","text":"一句原话","basis":"explicit"}]}。'
  ].join("\n");
}

export function personalText(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max ||
      /[\p{Cc}]/u.test(value.replace(/[\n\t\r]/gu,"")) || /[\ud800-\udfff]/u.test(value)) {
    throw new Error("请检查来源、文本长度和不可见字符。");
  }
  if (/(?:bcsync|bcs|bcrm)_[a-z0-9_-]{6,}/iu.test(value.normalize("NFKC")) || /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[a-zA-Z0-9._~+/=-]{12,}|\bsk-[\w-]{16,}|(?:password|api[_ -]?key|口令|密码|密钥)\s*[:=：]\s*\S+)/iu.test(value)) {
    throw new Error("请先移除密码、密钥等敏感信息。");
  }
  return value.trim();
}

export function classifyMemory(text: string): PersonalKind {
  if (/从未|不考虑|暂不|禁止|不接受|不愿|never (?:led|worked)|not open to/iu.test(text) &&
      !/寻找|想找|求购|采购|招聘|looking for/iu.test(text)) return "boundary";
  if (/采购|购买|求购|寻找|想找|招[募聘]|需要|找.{0,16}搭[子档]|求职|希望融资|\b(?:looking for|need|buy|want|seek|hiring)\b/iu.test(text)) return "need";
  if (/供应|供货|提供服务|可提供|能提供|接单|承接|\b(?:supply|supplier|offer|provide)\b/iu.test(text)) return "offer";
  if (/负责|主导|独立完成|参与过|\bI (?:led|worked|implemented)\b/iu.test(text)) return "ability";
  if (/不能接受|不要/u.test(text)) return "boundary";
  if (/兴趣|爱好|喜欢|\bhobb(?:y|ies)\b/iu.test(text)) return "interest";
  return "preference";
}

export function parsePersonalSummary(text:string,source:string):PersonalEntry[] {
  const label = personalText(source,40);
  if (!text.trim()) return [];
  if (isMemorySyncText(text)) throw Error(redirectSync);
  if (text.length > 40_000) throw new Error("摘要过长，请分批整理。");
  let raw = text.trim();
  if (raw.startsWith("\x60\x60\x60")) {
    const match = /^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/iu.exec(raw);
    if (!match) throw new Error("请检查 JSON 代码块是否完整。");
    raw = (match[1] ?? "").trim();
  }
  const result:PersonalEntry[]=[];
  function add(kind:unknown, value:unknown,basis:unknown) {
    if (!personalKinds.includes(kind as PersonalKind)) throw new Error("存在无法识别的资料类型，请按模板整理。");
    if (result.length >= 30) throw new Error("每次最多 30 条，请分批整理。");
    if (typeof value === "string" && isMemorySyncText(value)) throw Error(redirectSync);
    result.push({kind:kind as PersonalKind, text:personalText(value,800),source:label,
      basis:basis==="explicit"?"explicit":"inferred",scope:"private",days:30});
  }
  if (raw.startsWith("[") || raw.startsWith("{")) {
    let obj:unknown;
    try { obj=JSON.parse(raw); } catch { throw new Error("摘要 JSON 不完整，请重新复制。"); }
    if (looksLikeSyncPacket(obj)) throw Error(redirectSync);
    const items:unknown=Array.isArray(obj)?obj:obj && typeof obj==="object" && "items" in obj ? obj.items : null;
    if (!Array.isArray(items)) throw new Error("需要包含 items 列表的摘要。");
    for (const v of items) {
      if (!v || typeof v!=="object") throw new Error("每条资料都需要类型和内容。");
      add(v.kind,v.text,v.basis);
    }
  } else {
    // A pasted paragraph is one statement. Splitting at commas can lose a conditional price.
    for (const line of raw.split(/\n\s*\n/u)) {
      if (!line.trim()) continue;
      add(classifyMemory(line),line,"inferred");
    }
  }
  return result;
}
