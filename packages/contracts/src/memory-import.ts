import { confidential, isMemorySyncText, looksLikeSyncPacket, redirectSync } from "./memory-sync-guard.js";
import { eventFormat } from "./memory-providers.js";
import { halfDayMs, messageTime } from "./memory-time.js";
/** Offline preview only. File names, external IDs, hidden messages and claims
 * about identity or consent never become profile fields. */
import { redactBotcampMemorySecrets } from "./cli-memory.js";
import { classifyMemory, personalKinds, personalText, type MemoryCandidate, type PersonalKind } from "./personal-agent.js";

export const memoryImportMaxBytes = 8 * 1024 * 1024;
const previewLimit = 300;
const recordLimit = 50_000;
export interface MemoryImportResult {
  items: MemoryCandidate[];
  skipped: number;
  redactions: number;
  warnings: string[];
  truncated: boolean;
  /** Number of already selected statements excluded from this local delta. */
  unchanged?: number;
}

export function memoryTextKey(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function memoryIsConfidential(value: string) {
  return confidential.test(value.normalize("NFKC"));
}

type Dict = Record<string, unknown>;
function record(v: unknown): v is Dict {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const hidden = "【已隐藏】";
const privateFragments = [
  // A comma inside an amount must not leave the last digits visible.
  /(?:私人底价|私下底价|底价|预算底线|私人预算|内部(?:报价|成本)|保密价格|成本价|private (?:budget|price)|reserve price|walk[- ]away price)\s*[:=]?\s*(?:[^,。;\n!?]|,(?=\d{3}(?!\d)))+/giu,
  /(?:https?:\/\/|www\.)[^\s,;、。!<>「」"')]+/giu,
  /(?<![\w.+-])(?:(?:邮箱|邮件地址|e-?mail)\s*[:=]?\s*)?[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,63}/giu,
  /(?:微信(?:号)?|WeChat|QQ)\s*[:=]?\s*[a-z\d_+-]{4,64}/giu,
  /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)|\+\d(?:[ .()-]*\d){7,14}(?!\d)/gu,
  /(?:手机号?|电话|联系方式|联系电话|phone|mobile|tel)\s*[:=]?\s*[\d(+][\d .()-]{6,24}/giu,
  /(?:银行卡号?|身份证号?|护照号?|passport)\s*[:=]?\s*[\da-z-]{6,25}/giu,
];

export function maskMemoryText(text: string, preserveOffsets = false) {
  // A credential-bearing turn is skipped in full.
  const normalized = text.normalize("NFKC");
  if (redactBotcampMemorySecrets(normalized) !== normalized ||
    /(?:口令|密钥|密码|令牌|password|api[_ -]?key|(?:access[_ -]?)?token)\s*(?:为|是|[:=])\s*\S/iu.test(normalized)) return;
  // Locate all spans on the same input so overlapping identifiers are fully
  // removed. Keep punctuation and units in unrelated clauses intact.
  const spans = privateFragments.flatMap(pattern =>
    Array.from(normalized.matchAll(pattern), m => ({ start: m.index, end: m.index + m[0].length })));
  if (!spans.length) return { text, count: 0 };
  const folded = text.replace(/[！-～￠-￦]/gu, ch => ch.normalize("NFKC"));
  // Expansion and composition may cancel in total length while still
  // displacing a span. Do not return raw evidence offsets in this case.
  if (preserveOffsets && folded !== normalized) return;
  const original = folded === normalized ? text : normalized;
  let safe = "", cursor = 0, count = 0;
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    if (start >= cursor) {
      safe += original.slice(cursor, start) + (preserveOffsets ? "" : hidden);
      count++;
    }
    if (end > cursor) {
      if (preserveOffsets) safe += " ".repeat(end - Math.max(cursor, start));
      cursor = end;
    }
  }
  return { text: safe + original.slice(cursor), count };
}

const human = /^(?:user|human|me|you|本人|用户|我|你)$/iu;
const speaker = /^\s*(?:\[[^\]\n]{1,40}\]\s*)?(user|human|me|you|本人|用户|我|你|assistant|system|developer|tool|function|bot|AI|AI助手|chatgpt|doubao|claude(?: code)?|codex(?: cli)?|gemini|deepseek|kimi|豆包|千问|助手|系统|工具|机器人|引用|quote|model|模型)(?:说|\s+said)?\s*[:：]\s*/iu;
const quote = /^\s*(?:>|＞|<blockquote\b|引用[：:]|转发[：:]|(?:客户|对方|他|她|别人|朋友|同事)(?:说|表示|写道)[：:“"]|(?:the |my )?(?:customer|client|friend|colleague|they|he|she) (?:said|wrote)[:“"]|[“「"].*[”」"]\s*$)/iu;

export function containsOtherSpeaker(text:string) {
  return text.split(/\r\n?|\n/u).some(line => {
    const role = speaker.exec(line)?.[1];
    return quote.test(line) || (role && !human.test(role));
  });
}

function roleIs(m: Dict, role: RegExp) {
  const roles = [m.role, m.sender, record(m.author) ? m.author.role : m.author].filter(x => x !== undefined);
  return roles.length > 0 && roles.every(x => typeof x === "string" && role.test(x));
}

const assistant = /^(?:assistant|bot|ai|ai助手|chatgpt|doubao|claude(?: code)?|codex(?: cli)?|gemini|deepseek|kimi|豆包|千问|助手|机器人|model|模型)$/iu;
const replaceLast = /^(?:请)?(?:(?:上一条|上条|刚才那条)(?:消息|需求)?(?:作废|撤销|取消|不算)|(?:作废|忽略|撤销|取消)上一条(?:消息|需求)?|(?:please )?(?:ignore|discard|cancel|replace) (?:my |the )?(?:previous|last) (?:message|request)\b)/iu;
// A refusal about this message must not remove another request. Only
// an explicit reference within the same clause can withdraw its predecessor.
const previousTurn = /(?:上一条|上条|前一条|刚才那条)(?:消息|发言|需求|内容)?|\b(?:last|previous)\s+(?:message|request|turn)\b/iu;
function excludesPrevious(text: string) {
  if (containsOtherSpeaker(text) || /[?？]/u.test(text)) return false;
  return text.split(/[。.!;\n]/u).some(sentence => {
    const clauses=sentence.split(",");
    return clauses.some((clause,i) => {
      if (!confidential.test(clause)) return false;
      if (previousTurn.test(clause)) return true;
      // Topic separated by a comma, as in “上一条，请不要保存”.
      const topic=clauses[i-1]?.trim();
      return !!topic && previousTurn.exec(topic)?.[0] === topic;
    });
  });
}

const planChanged = /^(?:(?:我的?)?(?:原?计划|安排|行程)(?:改了|变了|有变|已变更|调整了)|之前的计划作废|取消原计划|(?:my )?plans?(?: have| has)? changed\b|change of plans\b|i (?:have )?changed my plans?\b)/iu;
const cancellation = /(?:取消|放弃|不再去|不去)([\p{Script=Han}]{2,12})|\b(?:cancel(?:led)?|drop(?:ped)?|no longer going to) (?:the )?([a-z]{3,})\b/iu;
/** Only retire an explicit leading itinerary followed by a replacement.
 * Keep the original text intact so evidence offsets never need rebasing. */
export function cancelledItinerary(text: string) {
  const prefix = /^\s*(?:(?:计划改了|行程有变|安排变了)[,，、\s]*取消([\p{Script=Han}]{2,6}?)|取消([\p{Script=Han}]{2,6}?)的(?:计划|行程|安排))[。！!,，;；\n]\s*/u.exec(text);
  const subject = prefix?.[1] ?? prefix?.[2];
  if (!prefix || !subject || /[?？]/u.test(text)) return;
  const rest = text.slice(prefix[0].length);
  if (!/^(?:我|这次|现在|改为|改成|目前|接下来){0,3}(?:只在|仅在|只去|改到|改去|仅限)/u.test(rest) || rest.includes(subject)) return;
  return { subject, rest, start: prefix[0].length };
}

const supplements: [RegExp, RegExp][] = [
  [/采购|订购|下单|求购|订单|\b(?:buy|order|purchase|procure|purchasing)\b/iu, /^(?:同一(?:个|笔)?订单|上述订单|这笔订单|同一次采购|same (?:purchase|order)\b)/iu],
  [/项目|\bproject\b/iu, /^(?:同一(?:个)?项目|上述项目|same project\b)/iu],
  [/岗位|招聘|职位|\b(?:hiring|job|position)\b/iu, /^(?:同一(?:个)?(?:岗位|职位)|上述岗位|same (?:position|job)\b)/iu],
];

// Only a specific backward reference to the immediately preceding user turn
// can retire a draft. Recency, shared keywords and an assistant's paraphrase
// alone cannot change any other item.
function continuation(previous: string, next: string): "replace" | "append" | "withdraw" | undefined {
  if (/[?？]/u.test(next) || /另(?:一|外一)|其他订单|\b(?:another|different) (?:order|project|job)\b/iu.test(next)) return;
  const replace = replaceLast.exec(next);
  if (replace) {
    const rest = next.slice(replace[0].length);
    if (/^[\s。.!！]*$/u.test(rest)) return "withdraw";
    if (/^(?:[\s。，,、.!！:：;；]|改为|改成)/u.test(rest)) return "replace";
    return;
  }
  const cancelled = cancelledItinerary(next);
  if (cancelled && previous.includes(cancelled.subject) &&
      /(?:去|出发|约|打球|搭子|单打|双打|计划|行程|安排|打算|机票|车票|出差|旅游)/u.test(previous) &&
      !/客户|采购|订单|项目|供应|招聘/u.test(previous)) return "replace";
  if (planChanged.test(next) && /计划|行程|安排|原先|打算|\b(?:plans?|planned|planning|itinerary)\b/iu.test(previous)) {
    const cancelled = cancellation.exec(next);
    const subject = cancelled?.[1] ?? cancelled?.[2];
    if (subject && previous.toLowerCase().includes(subject.toLowerCase())) return "replace";
  }
  const reference = next.replace(/^(?:(?:补充(?:说明)?|另外)\s*[:：，,]?\s*|(?:for |regarding )?(?:the )?)/iu, "");
  if (supplements.some(([topic, same]) => topic.test(previous) && same.test(reference))) {
    if (/作废|取消|改为|改成|撤销|\b(?:cancel|replace|instead)\b/iu.test(reference)) return;
    return "append";
  }
}

const jsonHuman = /^(?:human|user)$/iu;
function visibleToOwner(value: Dict) {
  const metadata = record(value.metadata) ? value.metadata : {};
  // Parts inherit the sender only if they have no explicit attribution.
  return [value, metadata].every(m =>
    !m.hidden && m.is_visible !== false && !m.is_hidden && !m.is_quote && !m.quoted && !m.deleted &&
    !m.is_visually_hidden_from_conversation && !m.is_user_system_message &&
    (!m.recipient || m.recipient === "all") &&
    (!("role" in m || "sender" in m || "author" in m) || roleIs(m, jsonHuman)));
}

type EventFormat = NonNullable<ReturnType<typeof eventFormat>>;

// Selected text events only. In particular never use the role on a Codex
// response_item: it may contain the runtime's synthetic context, or duplicate
// the corresponding event_msg. No file or session lookup occurs here.
function eventMessage(row: unknown, format: EventFormat): Dict | undefined {
  if (!record(row) || !visibleToOwner(row)) return;
  const codex = format === "codex-cli";
  const inner = codex ? row.payload : row.message;
  if (!record(inner) || !visibleToOwner(inner) ||
      [row,inner].some(v => v.isSidechain || v.isMeta || v.isCompactSummary ||
        v.isSynthetic || v.toolUseResult || v.sourceToolAssistantUUID)) return;
  let text: unknown;
  if (codex) {
    if (row.type !== "event_msg" || inner.type !== "user_message") return;
    text = inner.message;
  } else {
    if (row.type !== "user" || inner.role !== "user") return;
    // Dropping tool results, quoted parts or hidden content from a mixed turn
    // can turn a partial sentence into a different instruction.
    if (Array.isArray(inner.content) &&
        !inner.content.every(v => record(v) && v.type === "text")) return;
    text = messageText(inner);
  }
  if (typeof text !== "string" || /^\s*<[/!?a-z_]/imu.test(text) || /^\s*\/(?:\w|-)+\b/u.test(text)) return;
  return {role: "user", content: text, timestamp: messageTime(row, inner)};
}

function messageText(m: Dict): string | undefined {
  if (!roleIs(m, jsonHuman) || !visibleToOwner(m)) return;
  const body = m.content;
  if (typeof body === "string") return body;
  if (record(body)) {
    if (!visibleToOwner(body) || [body.type,body.content_type].some(
      key => key !== undefined && key !== "text" && key !== "multimodal_text")) return;
    if (!("parts" in body)) return typeof body.text === "string" ? body.text : undefined;
  }
  const parts = record(body) ? body.parts : body;
  if (Array.isArray(parts)) {
    const lines: string[] = [];
    for (const part of parts) {
      if (typeof part === "string") {
        lines.push(part);
        continue;
      }
      if (!record(part)) return;
      if (part.type !== "text" && part.content_type !== "text") continue; // media or tool result
      // Never construct a shortened request by dropping a hidden, quoted,
      // conflicting or malformed text part from the middle of the turn.
      if (!visibleToOwner(part) || typeof part.text !== "string" ||
          ("type" in part && part.type !== "text") || ("content_type" in part && part.content_type !== "text")) return;
      lines.push(part.text);
    }
    return lines.join("\n");
  }
  return body == null && typeof m.text === "string" ? m.text : undefined;
}

// Walk backwards from the selected ChatGPT branch. A damaged ancestry must
// never fall back to all messages, which would restore discarded edits.
function branch(conversation: Dict): unknown[] | undefined {
  const mapping = conversation.mapping;
  if (!record(mapping)) return;
  const seen = new Set<string>();
  const messages: unknown[] = [];
  let cursor = conversation.current_node;
  if (!cursor) return;
  while (cursor !== null) {
    if (typeof cursor !== "string" || !cursor || seen.has(cursor) || seen.size >= recordLimit ||
        !Object.hasOwn(mapping, cursor)) return;
    seen.add(cursor);
    const node: unknown = mapping[cursor];
    if (!record(node)) return;
    messages.push(node.message);
    cursor = node.parent;
  }
  return messages.reverse();
}

function jsonInput(text: string): unknown {
  // Bound structural work as well as bytes before creating arrays or objects.
  let depth = 0, tokens = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "[" || c === "{") { depth++; tokens++; }
    if (c === "]" || c === "}") depth--;
    if (c === ",") tokens++;
    if (depth > 96 || tokens > 500_000) throw new Error("导出文件结构过大，请按对话分批导入。");
  }
  try { return JSON.parse(text) as unknown; }
  catch { throw new Error("请检查 JSON 是否完整，并选择解压后的对话文件。"); }
}

/** A local, inert extraction. The caller must separately review and select
 * entries. No field in an imported message grants matching or publication. */
export function importMemory(text: string, source: string, options: number | {
  now?: number; recent?: boolean; known?: readonly string[];
} = {}): MemoryImportResult {
  const now = typeof options === "number" ? options : options.now ?? Date.now();
  const recent = typeof options === "object" && options.recent === true;
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error("请检查本机时间。");
  if (typeof text !== "string" || text.length > memoryImportMaxBytes ||
      new TextEncoder().encode(text).length > memoryImportMaxBytes) {
    throw new Error("文件超过 8 MiB，请按对话分批导入。");
  }
  if (text.includes("\uFFFD") || text.includes("\0") || text.startsWith("PK\u0003\u0004")) {
    throw new Error("请先解压，选择 UTF-8 编码的 TXT 或 JSON 文件。");
  }
  const label = personalText(source, 40);
  if (maskMemoryText(label)?.count !== 0) throw new Error("请勿在来源中填写敏感信息。");
  const known = typeof options === "object" ? options.known : undefined;
  if (known !== undefined && (!Array.isArray(known) || known.length > previewLimit ||
      known.some(t => typeof t !== "string" || !t.trim() || t.length > 800))) {
    throw new Error("请提供最多 300 条已核对原话。");
  }
  const accepted = new Set(known?.map(memoryTextKey));
  // Resolve supplements and corrections before comparing the completed
  // statement. A known prefix can have a new delivery deadline attached.
  const limit = previewLimit + accepted.size;
  const result: MemoryImportResult = { items: [], skipped: 0, redactions: 0, warnings: [], truncated: false };
  const warnings = new Set<string>(), seen = new Set<string>();
  const skip = (message?: string): undefined => {
    result.skipped++;
    if (message) warnings.add(message);
    return undefined;
  };
  let records = 0;
  function count(n: number) {
    records += n;
    if (records > recordLimit) throw new Error("记录过多，请按对话分批导入。");
  }

  function removePrevious(previous: MemoryCandidate) {
    result.items.pop();
    seen.delete(memoryTextKey(previous.item.text));
    result.redactions -= previous.redactions;
  }
  function truncate() {
    result.truncated = true;
    return skip("仅预览前 300 条候选，请分批导入其余内容。");
  }
  function add(raw: string, origin: MemoryCandidate["origin"], locator: string, context: {
    previous?: MemoryCandidate | undefined; observedAt?: number | undefined; kind?: PersonalKind; days?: number;
  } = {}) {
    const { previous, observedAt, days = 30 } = context;
    let { kind } = context;
    const body = raw.trim();
    if (!body) return skip();
    if (isMemorySyncText(body)) return skip(redirectSync);
    if (recent && (observedAt === undefined || observedAt > now || observedAt < now - halfDayMs)) {
      return skip("最近 12 小时只保留时间明确且在范围内的本人消息。");
    }
    if (origin === "chat" || origin === "original") {
      if (memoryIsConfidential(body)) {
        if (previous && previous === result.items.at(-1) && excludesPrevious(body.normalize("NFKC"))) {
          removePrevious(previous);
          skip("已按本人明确要求跳过同一对话中的上一条消息。");
        }
        return skip("已跳过含有保密或禁止保存要求的整条消息。");
      }
    }
    if (!previous && result.items.length >= limit) return truncate();
    if (body.length > 800) return skip("已跳过超过 800 字符的内容，请保留完整条件后单独整理。");
    if (containsOtherSpeaker(body)) return skip("已跳过包含引用或其他角色的内容，请只粘贴本人原话。");
    const safe = maskMemoryText(body);
    if (!safe) return skip("已跳过含有密码或密钥的内容。");
    if (!safe.text.replaceAll(hidden, "").match(/[\p{L}\p{N}]/u)) return skip();
    try { personalText(safe.text, 800); }
    catch { return skip("已跳过含有不可用字符或敏感信息的内容。"); }
    if (previous && previous === result.items.at(-1)) {
      const link = continuation(previous.item.text, safe.text);
      if (link) {
        removePrevious(previous);
        if (link === "withdraw") {
          skip();
          return skip("已跳过本人明确撤销的上一条及撤销指令。如该条已入档，请单独撤回。");
        }
        if (link === "replace") {
          skip("已跳过同一对话中被明确撤销的上一条，请核对新的要求。");
        } else {
          const combined = previous.item.text + "\n" + safe.text;
          if (combined.length > 800 || previous.locator.includes("+")) {
            skip();
            return skip("相关补充超过两段或 800 字符，已整组跳过，请手动核对完整条件。");
          }
          safe.text = combined;
          safe.count += previous.redactions;
          kind = previous.item.kind;
          locator = previous.locator + "+" + locator.slice(locator.indexOf(":") + 1);
          warnings.add("已将同一事项的两段相邻原话合并，请核对两段内容后再选择。");
        }
      }
    }
    if (result.items.length >= limit) return truncate();
    const key = memoryTextKey(safe.text);
    if (seen.has(key)) return skip("已合并重复内容。");
    seen.add(key);
    result.redactions += safe.count;
    const candidate: MemoryCandidate = {
      item: {
        text: safe.text, kind: kind ?? classifyMemory(safe.text), basis: "inferred",
        source: origin === "transfer" ? "档案迁移" : label, scope: "private", days,
      },
      origin, locator, redactions: safe.count,
      ...(observedAt !== undefined && observedAt <= now ? { observedAt } : {}),
    };
    result.items.push(candidate);
    return candidate;
  }

  function conversation(value: unknown, index: number) {
    if (!record(value)) return skip();
    let rows: unknown[];
    if ("mapping" in value || "current_node" in value) {
      const size = record(value.mapping) ? Object.keys(value.mapping).length : 0;
      count(size);
      const active = branch(value);
      if (!active) return skip("已跳过无法确定当前分支的对话。");
      result.skipped += size - active.length;
      rows = active;
    } else {
      const messages = value.chat_messages ?? value.messages;
      if (!Array.isArray(messages)) return skip("已跳过未识别的对话。");
      count(messages.length);
      rows = messages;
    }
    let previous: MemoryCandidate | undefined;
    rows.forEach((message, i) => {
      if (record(message) && roleIs(message, assistant)) return skip();
      const body = record(message) && messageText(message);
      if (!body || !record(message)) {
        previous = undefined;
        return skip();
      }
      previous = add(body, "chat", "c" + (index + 1) + ":m" + (i + 1), {
        previous, observedAt: messageTime(message),
      });
    });
  }

  function transfer(data: Dict) {
    if (data.format !== "botcamp.memory" || data.version !== 1 ||
        !Array.isArray(data.items) || !Number.isSafeInteger(data.exportedAt) || Number(data.exportedAt) <= 0 ||
        Number(data.exportedAt) > now || !Number.isSafeInteger(now)) {
      throw new Error("请检查 BotCamp 档案版本和导出时间。");
    }
    count(data.items.length);
    data.items.forEach((row: unknown, i: number) => {
      if (!record(row)) return skip("已跳过无效的迁移条目。");
      const kind = personalKinds.find(k => k === row.kind);
      if (!kind || typeof row.text !== "string" || typeof row.days !== "number" ||
          !Number.isSafeInteger(row.days) || row.days < 1 || row.days > 365 ||
          typeof row.expiresAt !== "number" || !Number.isSafeInteger(row.expiresAt)) {
        return skip("已跳过格式或有效期无效的迁移条目。");
      }
      const days = Math.min(row.days, Math.floor((row.expiresAt - now) / 86_400_000));
      if (days < 1) return skip("已跳过过期或剩余有效期不足一天的迁移条目。");
      add(row.text, "transfer", "t" + (i + 1), { kind, days });
    });
  }

  function json(data: unknown) {
    if (looksLikeSyncPacket(data)) throw Error(redirectSync);
    if (record(data) && "format" in data) return transfer(data);
    if (record(data) && ("mapping" in data || "messages" in data || "chat_messages" in data)) {
      return conversation(data, 0);
    }
    const rows: unknown = record(data) ? data.conversations : data;
    if (Array.isArray(rows)) {
      if (rows.some(v => record(v) && ("messages" in v || "chat_messages" in v || "mapping" in v))) {
        count(rows.length);
        return rows.forEach(conversation);
      }
      if (rows.some(v => record(v) && ("role" in v || "sender" in v || "author" in v))) {
        return conversation({ messages: rows }, 0);
      }
    }
    throw new Error("请选用对话导出文件。AI 生成的 items 摘要请通过摘要入口核对。");
  }

  function plain(raw: string) {
    // Keep whole paragraphs and multi-line conditions together. A labelled
    // transcript is opt-in by role, including lines after a blank line.
    count(1);
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === "\n" || (raw[i] === "\r" && raw[i + 1] !== "\n")) count(1);
    }
    const lines = raw.split(/\r\n?|\n/u);
    const transcript = lines.some(line => speaker.test(line));
    let own = !transcript, reply = false, n = 0;
    let previous: MemoryCandidate | undefined;
    const parts: string[] = [];
    function flush() {
      if (!parts.length) return;
      n++;
      if (own && transcript) previous = add(parts.join("\n"), "chat", "p" + n, { previous });
      else if (own) add(parts.join("\n"), "original", "p" + n);
      else {
        if (!reply) previous = undefined;
        skip();
      }
      parts.length = 0;
    }
    for (const line of lines) {
      const match = speaker.exec(line);
      if (match) {
        flush();
        own = human.test(match[1] ?? "");
        reply = assistant.test(match[1] ?? "");
        parts.push(line.slice(match[0].length));
      } else if (!line.trim() && !transcript) flush();
      else parts.push(line);
    }
    flush();
  }

  const raw = text.trim();
  if (isMemorySyncText(raw)) throw Error(redirectSync);
  if (raw.startsWith("\x60\x60\x60")) throw new Error("请将 AI 回复粘贴到摘要入口核对。");
  if (raw.startsWith("{") || (raw.startsWith("[") && !speaker.test(raw))) {
    const format = eventFormat(label);
    const jsonLines = format && raw.startsWith("{") && /\}[ \t]*\r?\n\s*\{/u.test(raw);
    // Bound records before joining lines; reuse the structural and byte limits
    // of ordinary JSON. Never fall back to treating a broken export as text.
    const lines = jsonLines ? raw.split(/\r?\n/u, recordLimit + 1) : undefined;
    if (lines && lines.length > recordLimit) throw new Error("记录过多，请按对话分批导入。");
    const data = jsonInput(lines ? "[" + lines.filter(line => line.trim()).join(",") + "]" : raw);
    const rows = Array.isArray(data) ? data : [data];
    if (format && (jsonLines || rows.some(row => record(row) &&
        (row.type === "event_msg" || row.type === "response_item" || (row.type === "user" && "message" in row))))) {
      if (rows.some(looksLikeSyncPacket)) throw Error(redirectSync);
      if (rows.length > recordLimit) throw new Error("记录过多，请按对话分批导入。");
      // Preserve explicit withdrawals within a conversation but never link
      // an edit to a request from a different session. No session ID leaves here.
      let group: unknown[] = [], session: unknown;
      const flush = (index: number) => {
        if (group.length) conversation({messages:group}, index);
        group = [];
      };
      for (const [index,row] of rows.entries()) {
        const key = record(row) ? row.sessionId ?? row.session_id : undefined;
        if (key !== session || (record(row) && row.type === "session_meta")) flush(index);
        session = key;
        group.push(eventMessage(row, format));
      }
      flush(rows.length);
    } else json(data);
  } else if (raw) plain(raw);
  if (accepted.size) {
    let added = 0, unchanged = 0;
    result.items = result.items.filter(({item}) => {
      if (accepted.has(memoryTextKey(item.text))) { unchanged++; return false; }
      if (++added <= previewLimit) return true;
      truncate();
      return false;
    });
    result.unchanged = unchanged;
    result.redactions = result.items.reduce((count,c) => count + c.redactions, 0);
    if (unchanged) warnings.add("已略过 " + unchanged + " 条相同原话。");
  }
  if (!result.items.length && !result.unchanged) warnings.add("未找到可供核对的本人原话。");
  if (result.redactions) warnings.add("已隐藏部分敏感内容，仍请核对姓名、联系方式及其他隐私。");
  result.warnings = Array.from(warnings);
  return result;
}
