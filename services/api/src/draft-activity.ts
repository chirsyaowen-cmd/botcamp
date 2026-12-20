import type { DraftActivity, DraftContribution } from "@botcamp/contracts";

export interface DraftRecord extends DraftActivity {
  readonly owner: string;
  readonly writer: DraftContribution;
  readonly review_id?: string;
}

export function startDraft(owner: string, writer: DraftContribution, revision: number): DraftRecord {
  return { owner, writer, revision, progress: writer.name + " 正在整理要求",
    contributors: [], review: "none", issue: null };
}

// Only the server's delivery paths can attest a writer. A stopped stream can
// also be marked final by IM, so "final" alone is never a completion receipt.
export function endDraft(record: DraftRecord, delivered: boolean): DraftRecord {
  return { ...record, progress: null,
    contributors: delivered ? [record.writer, ...record.contributors] : record.contributors };
}

export function draftView(record: DraftRecord): DraftActivity {
  const { revision, progress, contributors, review, issue } = record;
  return { revision, progress, contributors: progress ? [] : contributors, review, issue,
    ...(record.review_topic ? {review_topic: record.review_topic} : {}) };
}

export function asksAboutDraft(body: string) {
  if (/(?:核对|核实).{0,20}(?:上线|发布|支持|实现)了?吗/u.test(body) && !/谁|有没有核|核[实对]过/u.test(body)) return false;
  return /谁.{0,10}(写|起草|改|参与|核对|核实|检查|润色|负责)|哪些助手|如何分工|怎么分工|分工[是情]|协作(记录|过程)|(?:助手|你|他|她|codex|claude).{0,8}做了什么|分别做|谁做的|谁帮[了忙]|哪些.{0,8}没.{0,4}核[实对]|核[实对].{0,12}(了吗|过吗|了什么|了哪些|完成了吗|结果如何)|有没有.{0,8}核[实对]|为什么.{0,8}没.{0,5}核[实对]/iu.test(body);
}

export function explainDraft(activity: DraftActivity) {
  if (activity.progress) return activity.progress + "，这版还没有交付。";
  const roles = {draft: "起草", revision: "修改", summary: "汇总", review: "核对项目证据", feedback: "提供核对意见"};
  const work = activity.contributors.map(c => c.name + "负责" + roles[c.role]).join("，");
  const topic = activity.review_topic === "release" ? "功能是否已上线" :
    activity.review_topic === "statement" ? "引用的说法是否有项目依据" : "项目中的功能实现";
  const check = activity.review === "verified" ? "本次核对的是" + topic + "，已收到支持该结论的项目证据。" :
    activity.review === "partial" ? "本次核对的是" + topic + "。" + activity.issue : activity.issue;
  return [work ? "这版由" + work + "。" : "这版没有已完成的分工记录。",
    !activity.contributors.some(c => c.role !== "review" && c.role !== "feedback") ? "主 Agent 未完成交稿。" : "",
    activity.review === "none" ? "没有另行核对项目的记录。" : check,
  ].filter(Boolean).join("");
}

// A plain model response has no artifact envelope. Require a writing request
// before treating that text as a manuscript. Explicit files use the usual path.
export function isWritingRequest(body: string) {
  return !asksAboutDraft(body) && !/(?:怎么|如何|为什么|是否|不要|不用|别|无需).{0,6}(?:写|起草|生成|改)/u.test(body) &&
    /起草|撰写|写(?:一|两|个|份|段|封|篇|出|下|好|给|稿|文案|邮件|脚本|介绍|口播)|(?:生成|整理|拟|给我|输出|来).{0,12}(?:文案|稿|开场|邀请|口播|邮件|脚本|方案|介绍)|\b(?:write|draft|compose)\b/iu.test(body);
}

export function isEditingRequest(body: string) {
  return !asksAboutDraft(body) && !/(?:怎么|如何|为什么|是否|不要|不用|别|无需).{0,6}(?:改|润色|删|重写)/u.test(body) &&
    /改(?:为|成|到|稿|一下|下|写|短|长|得|掉|好|一改)|把.{1,30}改|修订|修改|润色|重写|精简|缩(?:短|到)|压缩|删(?:掉|除|去)|补(?:充|上)|换(?:成|个|一)|再.{0,6}(?:点|些)|再(?:写|来|改)一版|口语化|\b(?:revise|rewrite|shorten|polish)\b/iu.test(body);
}
