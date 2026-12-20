import { confidential } from "./memory-sync-guard.js";
import { cancelledItinerary, maskMemoryText, memoryIsConfidential } from "./memory-import.js";
import type { MemoryReview, MemorySpan } from "./personal-agent.js";

// Order is also the question priority. Neither diagnostics nor derived values
// may echo a discarded, possibly private part of the source to the user.
const diagnostics = {
  size: ["内容过长，无法逐项核对", "能否分成几条，每条只保留一个需求？"],
  empty: ["没有可核对的文字", "你想保留的具体内容是什么？"],
  privacy: ["可能含有联系方式、保密内容或私人底价", "能否移除敏感信息，只保留可使用的条件？"],
  conflict: ["同一条件出现不同数值", "哪个数值仍有效？请只保留最终条件，或补充各自的适用范围。"],
  dependency: ["条件与例外之间的联系改变或缺失", "正常和例外情况下分别接受什么条件？"],
  polarity: ["否定、拒绝或限制发生变化", "哪些事项明确不做或不接受？"],
  attribution: ["实际负责人或参与方式不同", "哪些由你负责，哪些是团队或其他人完成的？"],
  money: ["金额、币种或计价单位不同", "预算、单价和币种是否与原话一致？"],
  quantity: ["数量、单位或起订量不同", "具体数量、计量单位和起订要求是什么？"],
  duration: ["时长或交付期限不同", "最晚期限和加急时限分别是多少？"],
  time: ["日期、时段或时区不同", "哪一天、哪个时段有效？"],
  location: ["地点有增减或变化", "最终接受哪些地点？"],
  skill: ["技能、项目或活动有增减", "哪些经历或活动能用你的原话确认？"],
  constraint: ["必要条件或数值范围不同", "哪些条件必须满足？请核对上下限。"],
  value: ["数字、比例或等级不同", "原话中的关键数字和单位是什么？"],
  no_source: ["只有摘要，没有对照原话", "请逐项确认，或补充对应原话进行核对。"],
  redacted: ["已隐藏的片段不参与核对", "剩余内容是否足以表达你的意思？"],
  addition: ["有些表述在原话中找不到", "新增内容是你现在确认的事实吗？"],
  edited: ["内容经过改写或删减", "改写后是否仍符合你的原意？"],
  many: ["证据过多，只展示前 48 条", "能否按主题拆分，方便逐项确认？"],
} as const;
type Code = keyof typeof diagnostics;
type Fact = Omit<MemorySpan, "quote" | "field"> & { field: Code; value: string };

function result(codes: Set<Code>, evidence: MemorySpan[] = []): MemoryReview {
  const issues = (Object.keys(diagnostics) as Code[]).filter(code => codes.has(code)).map(code => {
    const [message, question] = diagnostics[code];
    return { code, message, question, blocking: !["no_source", "edited", "redacted", "many", "addition"].includes(code) };
  });
  const status = issues.some(issue => issue.blocking) ? "blocked" : issues.length ? "check" : "ready";
  // Ordinal provenance indicator, never a probability of truth or consent.
  const confidence = status === "blocked" ? 0 : codes.has("no_source") ? 0.2 : status === "check" ? 0.6 : 1;
  return { status, confidence, issues, evidence };
}

const revision = /更正|重新确认|改(?:了|成|为|到)|调整(?:为|到)|纠正|以.+为准|correction|instead|revised?|changed? to/iu;
const condition = /如果|若|只有|否则|除非|加急|正常|通常|常规|分批|分档|阶梯|任选|或者|二选一|\b(?:if|when|unless|or|otherwise|normally|standard)\b/iu;

// Folding only one UTF-16 code unit at a time keeps source offsets valid.
function fold(text: string) {
  return text.replace(/[！-～]/gu, s => String.fromCharCode(s.charCodeAt(0) - 0xfee0));
}

const numerals = /(?:UTC|GMT)[+-]\d{1,2}(?::\d\d)?|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?|\d{1,2}月\d{1,2}[日号]|\d{1,2}:\d{2}(?:\s*[ap]m)?|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})[点時时](?:\d{1,2}分?|半)?|\d+(?:,\d{3})*(?:\.\d+)?|(?<![周星期拜同])(?:[零一二两三四五六七八九十百千万]{1,12})(?=个|件|只|公斤|千克|元|天|小时|周|箱|套|年|人|台|次|份|倍)/giu;
const currency = /^\s*([万亿千]?)(元人民币|人民币|美金|美元|港元|日元|英镑|欧元|元|块钱?|CNY|RMB|USD|GBP|EUR|JPY|HKD|[$¥￥€£])/iu;
const currencyBefore = /(人民币|CNY|RMB|USD|GBP|EUR|JPY|HKD|[$¥￥€£])\s*$/iu;
const units = /^\s*(毫秒|小时|分钟|工作日|自然日|公斤|千克|千米|公里|套|米|克|件|只|台|个|箱|次|人|天|周|年|月份?|日|秒|级|岁|倍|万|吨|%|(?:kg|km|pcs?|pieces?|units?|days?|hours?|weeks?|years?|ms|s|g|k|m)\b)/iu;
const alias: Record<string, string> = {
  元人民币: "CNY", 人民币: "CNY", RMB: "CNY", 元: "CNY", 块钱: "CNY", 块: "CNY", "¥": "CNY", "￥": "CNY",
  美元: "USD", 美金: "USD", 欧元: "EUR", "€": "EUR", 英镑: "GBP", "£": "GBP", 日元: "JPY", 港元: "HKD",
  KG: "公斤", 千克: "公斤", KM: "公里", 千米: "公里", G: "克", MS: "毫秒", S: "秒", M: "米",
  DAY: "天", DAYS: "天", HOURS: "小时", HOUR: "小时", WEEKS: "周", WEEK: "周", YEAR: "年", YEARS: "年",
  PC: "个", PCS: "个", UNITS: "个", UNIT: "个", PIECE: "个", PIECES: "个",
};

function bound(before: string, after: string) {
  if (/(?:不(?:得|能|可)?(?:超过|高于|多于)|最多|上限|最晚|至多|最高|at most|within|up to|<=)\s*$/iu.test(before) || /^\s*(?:以?内|以下)/u.test(after)) return "<=";
  if (/(?:不(?:得|能|可)?低于|不少于|最低|至少|最少|at least|>=)\s*$/iu.test(before) || /^\s*(?:以上|起订)/u.test(after)) return ">=";
  if (/(?:超过|大于|高于|more than|over|>)\s*$/iu.test(before)) return ">";
  if (/(?:低于|小于|少于|less than|under|<)\s*$/iu.test(before)) return "<";
  return "";
}

function quantityRole(before: string, after: string) {
  return /(?:起订量?|MOQ)(?:\s*is|为|:)?\s*$/iu.test(before) || /^\s*(?:起订|起售|MOQ)/iu.test(after) ? "moq" : "";
}

function rate(before: string, after: string) {
  const unit = /(?:每|per )\s*(个|件|箱|次|天|人|公斤|千克|小时|月|年|piece|unit|kg|hour|month|year)|单价/iu.exec(before)?.[0]
    ?? /^\s*(?:一|\/|每|per )\s*(?:个|件|箱|次|天|人|公斤|千克|小时|月|年|piece|unit|kg|hour|month|year)/iu.exec(after)?.[0];
  if (!unit) return /总(?:额|价)|total/iu.test(before) ? "total" : "";
  if (/单价|个|件|piece|unit/iu.test(unit)) return "each";
  return unit.replace(/^[\s一/每]+|per /giu, "").trim().toLowerCase();
}

function leading(text: string, start: number) {
  return text.slice(Math.max(0, start - 36), start).split(/[,\n;。!?]/u).pop() ?? "";
}

// Two products or suppliers in one request can have distinct terms.
// Only flag a repeated slot as contradictory for the same named subject.
function sameSubject(text: string, label: string, a: Fact, b: Fact) {
  const subject = (fact: Fact) => {
    const clause = leading(text, fact.start).toLowerCase();
    const prefix = clause.slice(0, clause.lastIndexOf(label)).replace(/(?:本人|我|们|的|想要|想|要|希望|打算|请记住|请记录|此次|这次|我的|目前|现有|最新|现在|仍然|my|our|the|\s)/giu, "");
    const product = label === "采购" ? /^[\p{L}]{1,16}/u.exec(text.slice(fact.end, fact.end + 16))?.[0] : undefined;
    return prefix + "/" + (product ?? "");
  };
  return subject(a) === subject(b);
}

function numbers(text: string, codes: Set<Code>): Fact[] {
  const facts: Fact[] = [];
  const latest = new Map<string, Fact>();
  const disputed = new Map<string, Fact[]>();
  const retired = new Set<Fact>();
  let priorSlot = "";
  let lastEnd = 0;
  for (const match of text.matchAll(numerals)) {
    const raw = match[0], index = match.index;
    if (index < lastEnd) continue;
    const before = leading(text, index), after = text.slice(index + raw.length, index + raw.length + 30);
    if (/[:时点時/年月+-]/u.test(raw)) {
      facts.push({ field: "time", value: raw.toLowerCase(), start: index, end: index + raw.length });
      continue;
    }
    const amount = raw.replace(/,/gu, "").replace(/(\.\d*?)0+$/u, "$1").replace(/\.$/u, "");
    const prefix = currencyBefore.exec(before)?.[0] ?? "";
    const price = currency.exec(after);
    const suffix = price ?? units.exec(after);
    const token = (price?.[2] ?? suffix?.[1] ?? prefix).trim().toUpperCase();
    const unit = (price?.[1] ?? "") + (alias[token] ?? token);
    const start = index - prefix.length, end = index + raw.length + (suffix?.[0].length ?? 0);
    const left = leading(text, start), right = text.slice(end, end + 30);
    const field = price || prefix ? "money" :
      /^(?:天|自然日|工作日|周|小时|分钟|秒|毫秒)$/u.test(unit) ? "duration" :
      /^(?:年|月份?|日)$/u.test(unit) ? "time" :
      /^(?:个|件|台|只|公斤|克|箱|套|人|次|吨)$/u.test(unit) ? "quantity" : "value";
    let basis = field === "money" ? rate(left, right) : field === "quantity" ? quantityRole(left, right) : "";
    const prior = facts.at(-1);
    const correcting = prior?.field === field && revision.test(text.slice(prior.end, start));
    if (correcting && !basis) basis = prior.value.split("|")[2] ?? "";
    if (raw === "一" && /(?:元|块|美元|人民币)$/u.test(before) && field === "quantity") continue;
    const value = [amount, unit, basis, bound(left, right)].join("|");
    const fact: Fact = { field, value, start, end };
    lastEnd = end;

    // Different roles (e.g. unit price vs. total, lead time vs. transit
    // time) may coexist. Disputes in a role survive until corrected.
    const label = /(单价|报价|预算|交期|采购|数量|起订量?|price|budget|quantity|MOQ)\s*(?:为|是|:|is)?\s*$/iu.exec(left)?.[1]?.toLowerCase();
    const slot = !label && correcting ? priorSlot : field + ":" + (label || basis || unit);
    const previous = latest.get(slot);
    if (previous) {
      const between = text.slice(previous.end, start);
      if (revision.test(between)) {
        retired.add(previous);
        for (const older of disputed.get(slot) ?? []) retired.add(older);
        disputed.delete(slot);
      } else if (label && previous.value !== value && /[。!?;,\n]/u.test(between) &&
        sameSubject(text, label, previous, fact) &&
        !condition.test(text.slice(Math.max(0, previous.start - 18), end))) {
        const older = disputed.get(slot) ?? [];
        older.push(previous);
        disputed.set(slot, older);
      }
    }
    priorSlot = slot;
    latest.set(slot, fact);
    facts.push(fact);
  }
  if (disputed.size) codes.add("conflict");
  return facts.filter(f => !retired.has(f));
}

// Compare the condition and its consequence, not just a bag of amounts.
// Only the two endpoints are quoted. The text between them can be private.
function dependencies(text: string, facts: Fact[]): Fact[] {
  const relevant = facts.filter(f => f.field === "money" || f.field === "duration" || f.field === "quantity");
  const links: Fact[] = [];
  for (let i = 1; i < relevant.length; i++) {
    const a = relevant[i - 1], b = relevant[i];
    if (!a || !b || a.field === b.field || (a.field !== "money" && b.field !== "money")) continue;
    const forward = b.field === "money";
    const trigger = forward ? a : b, outcome = forward ? b : a;
    const between = text.slice(a.end, b.start);
    if (between.length > 50 || /[。!?;\n]/u.test(between)) continue;
    const explicit = /如果|若|只有|除非|只要|加急|\b(?:if|when|unless|provided)\b/iu;
    const threshold = /[><]=?/u.test(trigger.value);
    if (forward ? explicit.test(leading(text, a.start)) ||
      threshold && /接受|允许|(?:可|能)(?:以)?(?:提高|加价|给|付|到)|则|报价|价格|单价|pay|accept/iu.test(between)
      : explicit.test(between)) {
      const exception = /除非|\bunless\b/iu.test(forward ? leading(text, a.start) : between);
      links.push({ ...trigger, field: "dependency", value: (exception ? "!" : "") + trigger.value + "→" + outcome.value });
    }
  }
  return links;
}

// "取消" already counts as a negative cue. A set of negative words alone
// cannot distinguish an instruction to cancel from a refusal to do so.
export function refusesWithdrawal(text:string):boolean {
  const folded=text.normalize("NFKC");
  // Distinguish “不再需要纸杯，请撤回” from “不需要撤回”.
  const zh = /(?:(?:不(?!(?:再)?需要)|没|未|拒绝|禁止|勿|别|无需)[^。,;!?\n]{0,12}|不(?:再)?需要\s*(?:再|立即|马上|自动)?\s*)(?:取消|撤回|撤销|撤单|删除|作废|终止|放弃|移除|停止)/u;
  const en = /\b(?:not|never|without|cannot|\w+n['’]t|no (?:need|plans?) to)\s+(?:\w+\s+){0,3}(?:cancel(?:l?ed|l?ing)?|withdraw(?:n|ing)?|remove|delete|revoke|retire|terminate)\b/iu;
  return zh.test(folded) || en.test(folded);
}

const negative = /从(?:来)?没(?:有)?|从未|不曾|不(?!(?:得|能|可)?(?:超过|低于|少于|多于|高于))(?:要|可|愿|能|会|想|许)?|没(?:有)?|未曾?|拒绝|禁止|取消|无需|\b(?:never|not|no|cannot|without|won't|don't|didn't)\b/giu;
const cues: [Code, RegExp][] = [
  ["polarity", negative],
  ["attribution", /(?:他人|别人|同事|团队|公司|本人|个人|独立|我们(?=负责|完成|主导)|代理人|助手|agent|my team|colleague)|参与|协助|负责|主导|独自|配合|帮助|参与者|\b(?:led|lead|owned|assisted|participated|contributed)\b/giu],
  ["time", /(?:周|星期|礼拜)[一二三四五六日天]|周末|凌晨|清早|上午|早上|中午|下午|傍晚|晚上|明天|后天|今天|下周|本周|下月|北京时间|(?:mon|tues|wednes|thurs|fri|satur|sun)day|morning|evening|afternoon|weekend|tomorrow|today|yesterday|next week|Asia\/[A-Za-z_]+/giu],
  ["location", /北京|天津|上海|杭州|宁波|义乌|金华|苏州|武汉|深圳|佛山|广州|南京|重庆|成都|西安|青岛|厦门|合肥|长沙|东莞|香港|澳门|台北|新加坡|东京|伦敦|纽约|洛杉矶|旧金山|[一-龥]{2,4}市|远程|异地|\b(?:beijing|shanghai|hangzhou|shenzhen|ningbo|yiwu|guangzhou|london|tokyo|new york|singapore|remote)\b/giu],
  ["skill", /\b(?:kv[\s_-]*cache|elixir|fpga|assembly|opengl|vulkan|wasm|tensorrt|postgres(?:ql)?|mysql|oracle|kubernetes|k8s|llama|python|docker|cuda|rust|redis|react|golang|tensorflow|pytorch|typescript|javascript|java|graphql|spark|vllm|triton|flashattention|rocm|p\d+|gpt-?\d+|tennis|badminton|insulated bottles?)\b|数据库|分布式训练|慢查询|故障处理|大模型|微调|视频生成|代码审查|数据分析|工业设计|翻译|网球|羽毛球|乒乓球|台球|保温杯/giu],
  ["skill", /\b(?:[A-Z]{2,}[a-z]+[A-Z][a-zA-Z]+|[A-Z][a-z]+[A-Z][A-Za-z]+|[A-Z]{3,})\b/gu],
  ["constraint", /定制包装|包装定制|只(?:能|打|接受|考虑|要|允许)|必须|务必|双打|单打|起订量?|求职|换工作|到岗|采购|供应|出差|加班|\b(?:mandatory|must|only|required|singles|doubles|MOQ|custom packaging)\b/giu],
];

function extract(text: string, codes: Set<Code>): Fact[] {
  // Retire a cancelled plan, preserving offsets and all subsequent turns.
  const itinerary = cancelledItinerary(text);
  if (itinerary) text = " ".repeat(itinerary.start) + itinerary.rest;
  const reset = /(?:计划改了|之前的计划作废|取消原计划)[,\s]*(?:取消[^。!?\n]{1,30}[。!?\n])?/u.exec(text);
  if (reset) {
    const until = reset.index + reset[0].length;
    text = " ".repeat(until) + text.slice(until);
  }
  const numeric = numbers(text, codes);
  const all: Fact[] = [...numeric, ...dependencies(text, numeric)];
  for (const [field, pattern] of cues) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index, end = start + match[0].length;
      if (field === "skill" && /^(?:USD|CNY|RMB|EUR|JPY|GBP|HKD|MOQ|UTC|GMT|MON|TUE|WED|THU|FRI|SAT|SUN)$/u.test(match[0])) continue;
      let value = match[0].toLowerCase().replace(/[\s_-]+/gu, "");
      const left = leading(text, start);
      if (field === "polarity") value = "no";
      else {
        if (left.search(negative) !== -1) value = "!" + value;
        if (field === "skill" && /团队|同事|别人|代理人|\b(?:agent|colleague|team)\b/iu.test(left)) value = "group:" + value;
      }
      all.push({ field, value, start, end });
    }
  }
  return all.sort((a, b) => a.start - b.start);
}

function compare(source: Fact[], draft: Fact[], codes: Set<Code>) {
  for (const field of new Set([...source, ...draft].map(f => f.field))) {
    // Retain ordering of ordered quantities, clock ranges and changes in
    // measurements. Other cues may be moved across sentence boundaries.
    const signature = (facts: Fact[]) => {
      const values = facts.filter(f => f.field === field).map(f => f.value);
      if (["skill", "attribution", "constraint", "polarity"].includes(field))
        return [...new Set(values)].sort().join("\n");
      return values.join("\n");
    };
    if (signature(source) !== signature(draft)) codes.add(field);
  }
}

function spans(text: string, clean: string, source: Fact[], codes: Set<Code>) {
  const evidence: MemorySpan[] = [];
  for (const { field, start, end } of source) {
    if (evidence.length === 48) {
      codes.add("many");
      break;
    }
    const quote = text.slice(start, end);
    // A space-tolerant match can bridge a private span that masking replaced
    // with whitespace (e.g. currency, email address, amount).
    if (fold(quote) === clean.slice(start, end)) evidence.push({ field, start, end, quote });
  }
  return evidence;
}

/** Local review only. Offsets are UTF-16 [start,end) in the unmodified
 * original. A ready result never implies consent, authority or verification. */
export function reviewMemory(original: string | undefined, draft: string): MemoryReview {
  const codes = new Set<Code>();
  if (draft.length > 800 || (original?.length ?? 0) > 8_000) return result(new Set(["size"]));
  if (!draft.trim()) return result(new Set(["empty"]));
  if (maskMemoryText(draft)?.count !== 0 || memoryIsConfidential(draft))
    return result(new Set(["privacy"]));
  const candidate = extract(fold(draft), codes);
  if (draft.includes("【已隐藏】")) codes.add("redacted");
  if (!original?.trim()) {
    codes.add("no_source");
    return result(codes);
  }
  const safe = maskMemoryText(original, true);
  if (!safe || safe.text.length !== original.length) {
    codes.add("redacted");
    return result(codes);
  }
  if (safe.count || original.includes("【已隐藏】")) codes.add("redacted");
  const clean = fold(safe.text).replace(/[^。!?;\n]+/gu, part => {
    if (!confidential.test(part)) return part;
    codes.add("redacted");
    return " ".repeat(part.length);
  });
  const identical = original.trim() === draft.trim();
  const source = original === draft ? candidate : extract(clean, codes);
  if (!identical) {
    if (refusesWithdrawal(clean) !== refusesWithdrawal(draft)) codes.add("polarity");
    compare(source, candidate, codes);
    if (!codes.size) {
      const literal = clean.toLowerCase();
      const additions = draft.toLowerCase().match(/[a-z]{5,}|[一-龥]{4,}/gu) ?? [];
      codes.add(additions.some(term => !literal.includes(term)) ? "addition" : "edited");
    }
  }
  const evidence = spans(original, clean, source, codes);
  if (identical && !evidence.length && !codes.has("redacted")) {
    const start = original.indexOf(draft.trim());
    evidence.push({ field: "statement", start, end: start + draft.trim().length, quote: draft.trim() });
  }
  return result(codes, evidence);
}
