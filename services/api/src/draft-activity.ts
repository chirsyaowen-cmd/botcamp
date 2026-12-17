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
