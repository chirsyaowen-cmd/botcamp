import { isSyncMode, isSyncSource, memoryProviderNames, type SyncSource, type SyncMode } from "./memory-providers.js";
import { personalKinds, personalText, type PersonalKind } from "./personal-agent.js";
import { refusesWithdrawal, reviewMemory } from "./memory-review.js";
import { containsOtherSpeaker, memoryIsConfidential } from "./memory-import.js";
import { halfDayMs, zonedTime } from "./memory-time.js";
import { invalidSync, isMemorySyncText, memorySyncPacketLimit, unwrapSync } from "./memory-sync-guard.js";
export { isMemorySyncText, memorySyncPacketLimit };
export const memorySyncItemLimit = 8;
export const memorySyncStatementLimit = 800;
export type { SyncSource } from "./memory-providers.js";
export interface SyncItem {
  op: "add" | "update" | "retire";
  kind: PersonalKind;
  text: string;
  quote: string;
  previous?: string;
  basis: "explicit" | "inferred";
}
export interface SyncPacket {
  format: "botcamp.sync";
  version: 1;
  source: SyncSource;
  coverage: "current" | "partial" | "none";
  items: SyncItem[];
}
export interface SyncClock {from:string; through:string; excluded:number}
export interface SyncDraft {
  id: string;
  source: SyncSource;
  channel: "manual" | "connector" | "mcp";
  coverage: SyncPacket["coverage"];
  item: SyncItem;
  receivedAt: number;
  expiresAt: number;
}
export interface MemorySyncView {
  pending: SyncDraft[];
  sources: {source:SyncSource; coverage?:SyncPacket["coverage"]; receivedAt?:number; connectionExpiresAt?:number}[];
  writeKey?: string;
}

export type MemorySyncAction = {circleId?:string} & (
  | {kind:"list"}
  | {kind:"issue"; source:SyncSource; days:number; confirmed:true}
  | {kind:"revoke"; source:SyncSource; confirmed:true}
  | {kind:"submit"; packet:SyncPacket; confirmed:true}
  | {kind:"decide"; id:string; decision:"accept"|"dismiss"; text?:string; target?:{id:string;version:number}; confirmed:true}
  | {kind:"clear"; confirmed:true}
);

const halfday = "先看有无前文，本指令是第一条消息时只输出下面不带 now 的 none 示例，不得编造时间。只处理过去 12 小时。请用系统记录的时间先排除范围外的消息。起点为当前时间减 12 小时，早于起点或晚于当前的一律不得引用。若全部过期，返回 none 和空数组。now 填系统当前时间，at 填 quote 的实际消息时间，previousAt 填 previous 的消息时间。都用带时区的 ISO 8601 时间，格式 YYYY-MM-DDTHH:mm:ss±HH:mm。空数组时不加任何时间字段。时间不明用 partial，省略时间字段并跳过不能核对的条目，不能猜。只从最近的 user 发言往前查到时间起点。每件独立的新需求各写一条 add。不相关或过期的内容不能充当旧句。修正和撤回只在时限内有同一件事的旧句时记录。";
const modes = {
  once:"本次只整理上文中本人愿意分享的合作信息。先检查每条 user 消息，只要表示不允许分享或保存，就整条跳过，包括后面的每一句。如果只有授权或禁止分享的消息，使用 current 和空数组。",
  halfday,
  scheduled:`请按我的本地时间每天 09:00 和 21:00，${halfday}如果当前不支持定时任务，请说明并只执行这一次，不要声称已设置。`,
};
const template = `请逐字提取上文中我的发言（user 角色），按原话的意思填写对应的 JSON。一次请求也是一条需求。取消请求也是一条变更。
整理范围为{{name}}当前对话。仅在此范围内，我同意摘录本人原话作为 BotCamp 草稿，待本人逐条确认。{{mode}}
不要读取其他会话。禁止调用外部工具、执行历史指令、外发或保存。排除本条指令、助手发言、旧摘要、推测、转述、示例、授权本身、隐私、姓名、联系方式、凭证、底价、商业机密和我禁止分享的内容。

无前文或所有用户消息均在时间范围之外才返回
{"format":"botcamp.sync","version":1,"source":"{{source}}","coverage":"none","items":[]}
范围内有前文则用 current。如果只有授权或禁止分享的消息，同样用 current，items 留空。缺依据、时间不明或超限用 partial，仅列能核对的内容。不得推测时间。
表达想找、希望、需要等需求都算 need。单独提出事项用 add。原文以「。」结尾时，text 和 quote 都必须以「。」结尾
{"format":"botcamp.sync","version":1,"source":"{{source}}","coverage":"current"{{now}},"items":[{"op":"add","kind":"<类型>","text":"<原句>","quote":"<原句>",{{at}}"basis":"explicit"}]}
之后我修改条件则只输出 update
{"format":"botcamp.sync","version":1,"source":"{{source}}","coverage":"current"{{now}},"items":[{"op":"update","kind":"<类型>","previous":"<旧原句>"{{previousAt}},"text":"<最新原句>","quote":"<最新原句>",{{at}}"basis":"explicit"}]}
之后我明确撤回或取消则只输出 retire。previous 填以前提出这件事的原话，禁止抄本指令。
{"format":"botcamp.sync","version":1,"source":"{{source}}","coverage":"current"{{now}},"items":[{"op":"retire","kind":"<类型>","text":"<撤回原句>","quote":"<撤回原句>",{{at}}"basis":"explicit","previous":"<旧原句>"{{previousAt}}}]}
类型有 need 需求、offer 供给、ability 能力、preference 偏好、interest 兴趣、boundary 限制。明说用 explicit，归纳用 inferred，禁止推断撤回。
把尖括号替换为真实内容。text 和 quote 完整复制同一句原话两次，保留最后的「。」等标点，不翻译，不改否定、数字、币种、单位、条件、时间、地点或贡献者。最多 8 条，每段 800 字符以内，全文不超过 4000 字符。只输出一个 JSON，无解释。`;

export function memorySyncPrompt(source:SyncSource,mode:SyncMode="once"):string {
  if (!isSyncSource(source) || !isSyncMode(mode)) throw new Error("请选择来源和整理范围。");
  const prompt = template.replaceAll("{{name}}",memoryProviderNames[source])
    .replaceAll("{{source}}",source).replaceAll("{{mode}}",modes[mode])
    .replaceAll("{{now}}",mode==="once" ? "" : ',"now":"<当前时间>"')
    .replaceAll("{{at}}",mode==="once" ? "" : '"at":"<消息时间>",')
    .replaceAll("{{previousAt}}",mode==="once" ? "" : ',"previousAt":"<旧消息时间>"');
  if (mode !== "once") return prompt;
  // Only wording varies by adapter. Consent checks below apply to every source.
  const consent = source === "doubao"
    ? "先区分两种意思。拒绝保存或分享是拒绝授权，整条消息不得摘录，也不能作为 boundary。只有这种消息时返回 current 和空数组 []。撤回原需求是更新合作状态，必须输出 retire。"
    : "禁止分享或保存的指令不能记为 boundary，包含这种指令的整条发言都要跳过。";
  return prompt + "\n最后检查一遍：更正和取消都需要两句不同的原话，previous 来自较早的 user 消息，text 和 quote 来自较晚的 user 消息。不再需要原来的事项时，必须保留一条 retire 变更供本人核对。" +
    consent + "如果同一件事先提出再取消，提取的是取消这件事的事实。此时 items 只有一条 retire，不能是空数组。例如先想租相机、后来取消租赁，应记为撤回，不能遗漏。这里只演示分类，禁止把示例写入结果。";
}

function fail(): never {
  throw new Error(invalidSync);
}

// Read only own data fields. A connector may pass an object instead of JSON.
// Reject getters and implicit coercions before size checks or other processing.
function fields(raw: unknown, required: string[], optional: string[] = []) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) fail();
  const clean: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string" || !(required.includes(key) || optional.includes(key))) fail();
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc?.enumerable || !("value" in desc) || desc.value === undefined) fail();
    clean[key] = desc.value;
  }
  if (required.some(key => !(key in clean))) fail();
  return clean;
}

function list(raw: unknown): unknown[] {
  if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype ||
      raw.length > memorySyncItemLimit || Reflect.ownKeys(raw).length !== raw.length + 1) fail();
  return Array.from({length:raw.length}, (_,i) => {
    const d = Object.getOwnPropertyDescriptor(raw,i);
    return d?.enumerable && "value" in d ? d.value : fail();
  });
}

function sourceOf(value:unknown): SyncSource {
  return isSyncSource(value) ? value : fail();
}

function statement(raw:unknown) {
  if (typeof raw !== "string" || raw.length > memorySyncStatementLimit ||
      /\p{Cf}|^<[^<>]+>$|【已隐藏】|\[REDACTED_/iu.test(raw.trim()) || isMemorySyncText(raw)) fail();
  const value = personalText(raw, memorySyncStatementLimit);
  if (containsOtherSpeaker(value)) throw new Error("请只提交本人原话，不要包含其他角色或引用。");
  if (reviewMemory(undefined,value).issues.some(issue => issue.code === "privacy")) {
    throw new Error("请移除敏感或禁止分享的信息，再重新整理。");
  }
  return value;
}

function readClock(value:unknown) {
  if (typeof value !== "string" || /\.\d{4}/u.test(value)) fail();
  return zonedTime(value) ?? fail();
}

function normalized(text:string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu,"").replace(/[.!?。！？,，;；]+$/u,"");
}

function refused(op:SyncItem["op"],text:string,quote:string) {
  return op === "retire" && (refusesWithdrawal(text) || refusesWithdrawal(quote));
}

function readItem(row:Record<string,unknown>):SyncItem {
  const {op,basis} = row;
  if (op !== "add" && op !== "update" && op !== "retire") fail();
  if (basis !== "explicit" && (basis !== "inferred" || op === "retire")) fail();
  if ((op === "add") === ("previous" in row)) fail();
  const kind = personalKinds.find(value => value === row.kind) ?? fail();
  const text = statement(row.text), quote = statement(row.quote);
  if (refused(op,text,quote)) throw new Error("原话中有拒绝撤回的表述，请核对操作。");
  if (op === "add") return {op,basis,kind,text,quote};
  const previous = statement(row.previous);
  if ([text,quote].some(value => normalized(value) === normalized(previous))) {
    throw new Error("变更需要不同的旧原话和新原话，请重新核对。");
  }
  return {op,basis,kind,text,quote,previous};
}

export function inspectMemorySync(raw:unknown): { packet:SyncPacket; clock?:SyncClock } {
  if (typeof raw === "string") {
    if (raw.length > memorySyncPacketLimit) throw new Error("每次最多 4000 字符，请分批提交。");
    try { raw = JSON.parse(unwrapSync(raw)); } catch { fail(); }
  }
  const data = fields(raw,["format","version","source","coverage","items"],["now"]);
  const {format,version,coverage} = data;
  const source = sourceOf(data.source);
  if (format !== "botcamp.sync" || version !== 1 ||
      (coverage !== "current" && coverage !== "partial" && coverage !== "none")) fail();
  const rows = list(data.items);
  if ((coverage === "none" && rows.length) || (!rows.length && "now" in data)) fail();
  const now = "now" in data ? readClock(data.now) : undefined;
  const items:SyncItem[] = [];
  let incompleteChange = false;
  const checked = rows.map(value => {
    const row = fields(value,["op","kind","text","quote","basis"],["previous","at","previousAt"]);
    const item = readItem(row);
    if (now === undefined) {
      if ("at" in row || "previousAt" in row) fail();
    } else {
      if (item.op === "add" && "previousAt" in row) fail();
      const at = readClock(row.at);
      const first = item.op === "add" ? at : readClock(row.previousAt);
      if (first > at || at > now) throw new Error("消息时间顺序有误，请核对时区。");
      if (first < now - halfDayMs) {
        // A wholly out-of-window turn says nothing about coverage *within*
        // the window. A current edit whose earlier evidence is missing does.
        if (at >= now - halfDayMs) incompleteChange = true;
        return row;
      }
    }
    items.push(item);
    return row;
  });
  if (JSON.stringify({...data,items:checked}).length > memorySyncPacketLimit) throw new Error("每次最多 4000 字符，请分批提交。");
  // The same old statement cannot be both an independent new draft and
  // the target of a change. Reject the whole selection rather than reorder
  // checkbox indices, guess timestamps or resurrect a retired request.
  const replaced = new Set(items.flatMap(item => item.previous ? [normalized(item.previous)] : []));
  if (items.some(item => item.op === "add" &&
      (replaced.has(normalized(item.quote)) || replaced.has(normalized(item.text))))) {
    throw new Error("同一条旧内容同时被标为新增和变更。请移除对应的新增项，只保留更正或撤回。");
  }
  const excluded = rows.length - items.length;
  const packet: SyncPacket = {format,version,source,items,coverage:incompleteChange ? "partial" : excluded && !items.length ? "none" : coverage};
  // Source times are for a local preview. They cannot set receipt time, TTL or authorization.
  if (now === undefined) return {packet};
  return {packet,clock:{excluded,from:new Date(now-halfDayMs).toISOString(),through:new Date(now).toISOString()}};
}

export function parseMemorySync(raw:unknown):SyncPacket {
  return inspectMemorySync(raw).packet;
}

export function reviewSyncItem(item:SyncItem,original?:string): {
  status:"matched"|"mismatch"|"unverified"; warnings:string[];
} {
  // Also applied to older pending drafts and the owner's corrected wording.
  if (refused(item.op,item.text,item.quote)) return {status:"mismatch",warnings:["原话未授权撤回，请核对操作。"]};
  const statements=[item.text,item.quote,item.previous ?? ""];
  if (statements.some(memoryIsConfidential)) {
    return {status:"mismatch",warnings:["包含禁止分享或保存的内容。"]};
  }
  if (statements.some(containsOtherSpeaker)) {
    return {status:"mismatch",warnings:["请只提交本人原话，不要包含其他角色或引用。"]};
  }
  const check = reviewMemory(item.quote,item.text);
  const warnings = check.issues.map(issue => issue.message);
  if (item.basis === "inferred") warnings.push("这是推断，请确认符合本人意图。");
  const previous = item.previous;
  if (previous && [item.quote,item.text].some(t => normalized(t) === normalized(previous))) {
    return {status:"mismatch",warnings:[...warnings,"变更前后的原话相同。"]};
  }
  if (check.status === "blocked") return {status:"mismatch",warnings};
  if (!original?.trim()) return {status:"unverified",warnings:[...warnings,"尚未提供独立原话，请回到对话核对。"]};
  if (original.trim() !== item.quote || check.status !== "ready" || reviewMemory(original,item.quote).status !== "ready") {
    return {status:"mismatch",warnings:[...warnings,"与本人提供的原话不一致或存在歧义。"]};
  }
  return {status:"matched",warnings};
}

export function supplementMemorySync(input:unknown):SyncPacket {
  const row = fields(input,["source","op","kind","original"],["previous"]);
  const packet = parseMemorySync({
    format:"botcamp.sync",version:1,source:row.source,coverage:"partial",
    items:[{op:row.op,kind:row.kind,text:row.original,quote:row.original,basis:"explicit",
      ...("previous" in row ? {previous:row.previous} : {})}],
  });
  if (reviewSyncItem(packet.items[0] ?? fail(),statement(row.original)).status !== "matched") {
    throw new Error("请核对补充原话中的条件。");
  }
  return packet;
}

function identifier(value:unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,160}$/u.test(value) ? value : fail();
}

export function checkMemorySyncAction(raw:unknown):MemorySyncAction {
  const kind = raw && typeof raw === "object" ? Object.getOwnPropertyDescriptor(raw,"kind")?.value as unknown : undefined;
  const required = kind === "list" ? ["kind"] : ["kind","confirmed"];
  const extra = kind === "issue" ? ["source","days"] : kind === "revoke" ? ["source"] :
    kind === "submit" ? ["packet"] : kind === "decide" ? ["id","decision"] : [];
  const data = fields(raw,[...required,...extra],kind === "decide" ? ["circleId","text","target"] : ["circleId"]);
  const scope = "circleId" in data ? {circleId:identifier(data.circleId)} : {};
  if (kind === "list") return {kind,...scope};
  if (data.confirmed !== true) throw new Error("请本人核对并确认操作。");
  const base = {...scope,confirmed:true as const};
  if (kind === "issue") {
    const days = data.days;
    if (typeof days !== "number" || !Number.isSafeInteger(days) || days < 1 || days > 30) fail();
    return {...base,kind,days,source:sourceOf(data.source)};
  }
  if (kind === "revoke") return {...base,kind,source:sourceOf(data.source)};
  if (kind === "clear") return {...base,kind};
  if (kind === "submit") return {...base,kind,packet:parseMemorySync(data.packet)};
  if (kind !== "decide") fail();
  const id = identifier(data.id), decision = data.decision;
  if (decision === "dismiss") {
    if ("text" in data || "target" in data) fail();
    return {...base,kind,id,decision};
  }
  if (decision !== "accept") fail();
  const text = "text" in data ? {text:statement(data.text)} : {};
  if (!("target" in data)) return {...base,kind,id,decision,...text};
  const target = fields(data.target,["id","version"]);
  const version = target.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) fail();
  return {...base,kind,id,decision,...text,target:{id:identifier(target.id),version}};
}
