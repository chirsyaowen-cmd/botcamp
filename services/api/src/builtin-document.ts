import { comparison, comparisonFile, editVoiceover, scriptFile, voiceover } from "./builtin-copy.js";
import { writingRules } from "./writing-rules.js";
// Exact, bounded offline operations. A rejected input must never fall through
// to the generic draft template and be recorded as an attachment analysis.
interface DocumentResult {
  readonly filename: string;
  readonly content: string;
  readonly language: "markdown";
  readonly summary: string;
}
type Outcome = DocumentResult | { readonly error: string };
const salesName = "sales-total.md";
const invitationName = "interview-invitation.md";
const connect = "请在设置中连接能处理此任务的本机或云端助手。";
const unsupported = { error: "内置助手未能完整处理资料，未生成交付物。" + connect };

function salesRows(text: string): { amount: bigint; unit: string } | null {
  const lines = text.split(/\r\n?|\n/u).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  const header = lines[0] ?? "";
  const sep = header.includes("\t") ? "\t" : ",";
  const columns = header.split(sep).map(s => s.trim());
  const field = /^(?:销量|销售量|数量|units|quantity)(?:[（(](台|件|个|份|套)[）)])?$/iu;
  const index = columns.findIndex(s => field.test(s));
  const table = index >= 0;
  if (table && (lines.length < 2 || columns.filter(s => field.test(s)).length !== 1)) return null;
  let amount = 0n;
  let unit = table ? field.exec(columns[index] ?? "")?.[1] ?? "" : "";
  for (const line of lines.slice(table ? 1 : 0)) {
    // Reject malformed/quoted CSV, mixed units, subtotals, decimals and
    // unrecognized rows. Do not accidentally sum IDs, prices or dates.
    if (/(?:合计|总计|小计|总销量|总销售量|total|["“”])/iu.test(line)) return null;
    const cells = line.split(sep);
    if (table && cells.length !== columns.length) return null;
    const value = table ? cells[index]?.trim() : line;
    if (!value) return null;
    const row = table ? /^(\d{1,16})\s*([台件个份套]?)$/u.exec(value)
      : /^(?:[^,，;；\t]{0,100}?(?:销量|销售量|数量)\s*[：:=]?\s*)?(\d{1,16})\s*([台件个份套]?)$/u.exec(value);
    if (!row?.[1] || (!table && (line.match(/销量|销售量|数量/gu)?.length ?? 0) > 1)) return null;
    if (unit && row[2] && row[2] !== unit) return null;
    unit ||= row[2] ?? "";
    amount += BigInt(row[1]);
  }
  return { amount, unit };
}

function salesTotal(goal: string, inputs: readonly Buffer[]): Outcome {
  const format = /(合计|总计|总销量)([：:]\s*)[XxＸ]\s*([台件个份套]?)/u.exec(goal);
  // Accept a whole-table sum only. Unknown qualifiers must not silently
  // disappear, even if they follow a complete sentence or the output format.
  const request = (format ? goal.replace(format[0], "") : goal)
    .replace(/^\s*(?:@[\w-]+\s+)?(?:\/task\s+)?/u, "")
    .replace(/[\s，,。.!！?？「」“”"'：:、；;]/gu, "");
  const operation = /总(?:销量|销售量|数量)|(?:销量|销售量|数量)(?:的)?(?:合计|汇总|求和|总和)/u;
  const remainder = request.replace(operation, "")
    .replace(/^(?:(?:请|帮我|麻烦|根据|按照|读取|使用|计算出?|统计|汇总|求出?|算出?|加总|合计|附件|上传|文件|表格|表中|表内|数据|里的?|中的?|所有|全部|各个|各|门店|的|CSV|TSV|sales(?:txt)?))+/iu, "");
  if (!operation.test(request) || !/^(?:(?:只|仅)?(?:需要|需)?(?:输出|返回|给出|显示)(?:格式(?:为)?|结果)?|是多少)?$/u.test(remainder)) {
    return { error: "内置助手仅支持整张整数销量表求和。请先筛选或更正数据，再上传完整表格计算总销量。" + connect };
  }
  let unit = format?.[3] ?? "";
  let amount = 0n;
  for (const data of inputs) {
    let rows;
    try {
      rows = salesRows(new TextDecoder("utf-8", { fatal: true }).decode(data));
    } catch {
      return unsupported;
    }
    if (!rows || (unit && rows.unit && rows.unit !== unit)) return unsupported;
    unit ||= rows.unit;
    amount += rows.amount;
  }
  const prefix = format ? String(format[1]) + String(format[2]) : "合计：";
  const content = prefix + String(amount) + (unit ? " " + unit : "");
  return { filename: salesName, content, language: "markdown", summary: content };
}

const day = /(?:下周|本周|周|星期)[一二三四五六日天]|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]/u;
const time = /(?:上午|中午|下午|早上|晚上)?(?:[01]?\d|2[0-3])(?:点(?:半|[0-5]?\d分)?|[:：][0-5]\d)/u;

function cappedInvitation(goal: string, content: string): Outcome {
  const limit = /(?:不超过|最多|限)?\s*(\d+)\s*(?:个)?字/u.exec(goal);
  if (limit && Array.from(content).length > Number(limit[1])) return unsupported;
  return {filename: invitationName, language: "markdown", content, summary: "面试邀请正文"};
}

function invitation(goal: string): Outcome {
  const date = day.exec(goal);
  const clock = time.exec(goal);
  if (!date || !clock || clock.index < date.index) return unsupported;
  const name = /邀请\s*([\p{L}·]{1,16}?)(?:于|在)?\s*$/u.exec(goal.slice(0,date.index))?.[1];
  const detail = /^(?:参加|前往|到|在)\s*([^，。；,]{1,32}?)的([^，。；,]{1,24}?)面试/u.exec(
    goal.slice(clock.index + clock[0].length).trim(),
  );
  const signature = /落款(?:是|为|[：:])?\s*([^，。；,\n]{1,24})/u.exec(goal)?.[1];
  if (!name || !detail || !signature) return unsupported;
  const content = name + "，您好！诚邀您于" + date[0] + clock[0] + "到" + String(detail[1]) +
    "参加" + String(detail[2]) + "面试。期待您的回复！\n" + signature;
  return cappedInvitation(goal,content);
}

function article(text:string,previous?:string): Outcome {
  try {
    const content=writingRules({text,previous,description:"",methods:[],references:[],general:[]});
    if (!content) return unsupported;
    return {content,filename:"article.md",language:"markdown",summary:"文章草稿 · 内置规则"};
  } catch { return unsupported; }
}

const narration = /口播|宣传片.{0,12}(?:介绍|文案|旁白)|介绍.{0,12}宣传片/u;
const question = /怎么|如何|为什么|什么是|不要写|不用写|先别写|[？?]$/u;

export function builtinDocument(goal: string, inputs: readonly Buffer[], privateText = false): Outcome | null {
  if (inputs.length) {
    if (privateText && narration.test(goal) && !question.test(goal) && /写|起草|生成|撰写|整理/u.test(goal) &&
        !/销量|计算|求和|统计|汇总|竞品|面试|不要引用|不用附件/u.test(goal)) {
      const content = voiceover(goal, inputs);
      return content ? {filename:scriptFile, content, language:"markdown",
        summary:"口播初稿已摘取每份资料的首行，每份最多 120 字。请核对原文。"} : unsupported;
    }
    return salesTotal(goal, inputs);
  }
  if (/(?:根据|读取|分析|处理|汇总|统计).{0,12}(?:附件|上传的文件)/u.test(goal)) return unsupported;
  if (/公众号|小红书/u.test(goal) && /写|起草|创作/u.test(goal)) return article(goal);
  if (/面试邀请|邀请.{1,48}参加.{1,48}面试/u.test(goal)) return invitation(goal);
  if (question.test(goal)) return null;
  if (/竞品.{0,8}(?:分析|比较|对比|调研)|分析.{0,16}竞品/u.test(goal)) {
    return {filename:comparisonFile, content:comparison(goal), language:"markdown", summary:"竞品分析 · 内置规则"};
  }
  if (narration.test(goal)) {
    const content = voiceover(goal);
    return content ? {filename:scriptFile, content, language:"markdown", summary:"宣传片口播 · 内置规则"} : unsupported;
  }
  return null;
}

export function reviseBuiltinDocument(
  goal: string, previous: {filename: string; content: string} | undefined, feedback: string,
): Outcome | null {
  if (previous?.filename==="article.md" && /公众号|小红书/u.test(goal)) return article(feedback,previous.content);
  if (previous?.filename === salesName) {
    return {error: "请在私聊中附上更新后的完整销量表重新计算，或连接其他助手进行修改。"};
  }
  if (previous && (previous.filename === scriptFile || (/口播/u.test(goal) &&
      /\.(?:txt|md|markdown)$/iu.test(previous.filename) && /结尾|最后一句|最后一段|收尾/u.test(feedback)))) {
    const content = editVoiceover(previous.content, feedback);
    if (!content || content === previous.content) return {error:"未能改写这版口播，请说明替换的原文和新内容。"};
    return {filename:previous.filename, content, language:"markdown", summary:"口播修订 · 内置规则"};
  }
  if (previous?.filename !== invitationName) return null;
  const clauses = feedback.split(/[，,。；;！!\n]+/u).map(s => s.trim()).filter(Boolean);
  const edit = clauses.shift() ?? "";
  const instruction = /^(?:请)?(?:把|将)?(?:面试)?(?:时间)?\s*(?:改成|改为|调整到|调整为|换到)\s*(.+)$/u.exec(edit);
  const replacement = instruction?.[1]?.replace(/\s/gu, "") ?? "";
  const clock = time.exec(replacement);
  const date = day.exec(replacement);
  if (!clock || (date?.[0] ?? "") + clock[0] !== replacement ||
      clauses.some(s => !/^(?:删除旧时间|不要出现改稿记录|只要正文)$/u.test(s))) {
    return { error: "内置助手一次只能修改一个面试时间，例如“时间改为周六下午3点”。请检查其他要求。" + connect };
  }
  // Replace only the appointment in the generated sentence.
  const slot = new RegExp(`诚邀您于(${day.source})(${time.source})到`, "u");
  const prior = slot.exec(previous.content);
  if (!prior?.[1]) return unsupported;
  const content = previous.content.replace(slot, "诚邀您于" + (date?.[0] ?? prior[1]) + clock[0] + "到");
  return cappedInvitation(goal, content);
}

export { unsupported as unsupportedDocument };
