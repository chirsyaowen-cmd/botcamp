import { expect, it } from "vitest";
import { resolveAgentIntent, type Room } from "../services/api/src/agent-intent.js";

const now = Date.parse("2026-06-18T16:05:00Z");
const yesterday = "2026-06-18T15:59:59Z";
const today = "2026-06-18T16:04:00Z";

function draft(id: string, title: string, body: string, created_at = yesterday): Room {
  return {
    thread: { thread_id: id, title, last_message_at: created_at },
    messages: [{ body, created_at, sender: { kind: "human" } }],
    draft: { task_id: id, revision: 5, artifacts: [{ filename: id + ".md", content: "数据来自" + id }] },
  };
}
const first = draft("早报", "宣传片口播", "给小林写一篇宣传片口播");
const second = draft("晚报", "宣传片口播", "给小张写一篇宣传片口播", today);
const other = draft("邀请", "面试邀请", "给小林写一份面试邀请", today);
const financing: Room = {
  thread: { thread_id: "plan", title: "融资计划讨论", last_message_at: today },
  messages: [{ body: "讨论一下融资计划", created_at: today, sender: { kind: "human" } }],
};

it.each([
  "你好", "聊聊天", "随便聊聊", "聊聊今天的天气", "写口播要注意什么", "今天有什么进展？", "怎么写一篇公众号文章？", "什么是竞品分析？", "为什么要融资？",
  "请推荐合作伙伴", "明天开会改到下午三点", "每周一写一篇周报", "我想找一位设计师一起做一份竞品分析",
  "帮我找昨天的面试邀请", "今天10点前把脚本发给小张", "我不喜欢开会，尽量用文字沟通", "不要写一篇文章",
])("leaves ordinary questions and unrelated main-agent actions alone: %s", text => {
  expect(resolveAgentIntent(text, [first, other], false)).toEqual({ kind: "chat" });
});

it.each([
  ["请写一段宣传片口播", "宣传片口播"],
  ["请写一段宣传片口播，口语化一些", "宣传片口播"],
  ["给小林写一篇宣传片口播", "宣传片口播"],
  ["写一篇关于独立开发者合作的公众号文章", "关于独立开发者合作的公众号文章"],
  ["写一封面试邀请，邀请小林周五下午2点参加上海办公室的设计师面试", "面试邀请"],
  ["帮我整理一份 AI 社交产品的竞品分析。", "AI 社交产品的竞品分析"],
  ["请写两版 30 秒的产品介绍，并核实功能是否上线。", "两版 30 秒的产品介绍"],
])("starts a separate deliverable for %s", (text, title) => {
  expect(resolveAgentIntent(text, [first, other], false)).toEqual({kind: "draft", title});
});

it("keeps discussion-only topics and file requests distinct from revisions", () => {
  expect(resolveAgentIntent("讨论一下融资计划", [first], false)).toEqual({kind: "discussion", title: financing.thread.title});
  expect(resolveAgentIntent("继续聊昨天的融资计划", [first, financing], false))
    .toEqual({kind: "discussion", title: financing.thread.title, thread_id: "plan"});
  expect(resolveAgentIntent("本轮融资目标改为三百万", [first, financing], false))
    .toEqual({kind: "discussion", title: financing.thread.title, thread_id: "plan"});
  expect(resolveAgentIntent("算出总销量", [first], true)).toEqual({kind: "draft", title: "算出总销量"});
});

it("resolves by requested recipient, date, owner message, title or artifact, without mutating inputs", () => {
  const rooms = [other, first, second, draft("报告", "新用户调研", "整理渠道转化报告")];
  const before = structuredClone(rooms);
  for (const [query, id] of [
    ["把昨天口播第三版的结尾缩短", "早报"], ["昨天给小林写的那篇口播，把第三版的结尾缩短一点。", "早报"],
    ["给小张写的那篇口播，缩短第三版", "晚报"], ["把新用户调研第三版的结尾缩短", "报告"],
    ["把渠道转化报告第三版缩短", "报告"],
  ]) expect(resolveAgentIntent(query ?? "", rooms, false, now), query).toEqual({kind: "continue", thread_id: id, revision: 3});
  expect(resolveAgentIntent("把“数据来自早报”改成“外部数据”", rooms, false)).toEqual({ kind: "continue", thread_id: "早报" });
  expect(rooms).toEqual(before);
});

it("does not choose between duplicate names or fall back from a missing task or version", () => {
  const rooms = [first, second, other];
  expect(resolveAgentIntent("把口播第三版缩短", rooms, false)).toMatchObject({
    kind: "clarify", candidates: ["晚报", "早报"],
  });
  expect(resolveAgentIntent("把昨天给小周写的口播第三版缩短", rooms, false, now)).toMatchObject({kind: "clarify", candidates: []});
  expect(resolveAgentIntent("把美国旅行攻略第三版缩短", rooms, false)).toMatchObject({kind: "clarify", candidates: []});
  expect(resolveAgentIntent("把昨天那篇演出日记改短", [other], false)).toMatchObject({kind: "clarify", candidates: []});
  expect(resolveAgentIntent("把口播第九版缩短", [first], false)).toMatchObject({kind: "clarify"});
  expect(resolveAgentIntent("把第三版和第五版都缩短", [first], false)).toMatchObject({kind: "clarify"});
  expect(resolveAgentIntent("把“完全无关”改成“其他”", rooms, false)).toMatchObject({kind: "clarify", candidates: []});
});

it("uses user turns over unrelated late bot completions for immediate edits and inspections", () => {
  const late = { ...first, thread: { ...first.thread, last_message_at: new Date(now).toISOString() } };
  const rooms = [late, other];
  for (const text of ["再来一版", "再试一个结尾", "开头先说结论", "开头改成「合作」。", "时间改为周日下午4点",
    "请核实稿件中提到的功能是否已上线。", "这版有多少个字？", "贡献者是谁，谁起草的？", "补充“这是第3稿。”"]) {
    expect(resolveAgentIntent(text, rooms, false), text).toEqual({kind: "continue", thread_id: "邀请"});
  }
  expect(resolveAgentIntent("第三版就定稿吧", rooms, false)).toEqual({kind: "continue", thread_id: "邀请", revision: 3});
});

it("adds explicitly supplied materials only to one identified context", () => {
  const rooms = [first, second, financing];
  expect(resolveAgentIntent("给昨天口播补一份资料", rooms, true, now))
    .toEqual({kind: "materials", thread_id: "早报"});
  expect(resolveAgentIntent("这份是融资计划附件", rooms, true, now))
    .toEqual({kind: "materials", thread_id: "plan"});
  expect(resolveAgentIntent("补个附件", [first, financing], true, now))
    .toEqual({kind: "materials", thread_id: "plan"});
  expect(resolveAgentIntent("给口播补一份素材", rooms, true, now)).toMatchObject({
    kind: "clarify", candidates: ["早报", "晚报"],
  });
  expect(resolveAgentIntent("给不存在的项目补个附件", rooms, true, now))
    .toMatchObject({kind: "clarify", candidates: []});
  expect(resolveAgentIntent("补个附件", rooms, true, now)).toMatchObject({kind: "clarify"});
  for (const text of ["整理一份口播资料", "这里是附件", "写一段口播，再补一份资料", "根据附件写一篇宣传片口播"]) {
    expect(resolveAgentIntent(text, rooms, true, now), text).toMatchObject({kind: "draft"});
  }
});

it.each(["自然一点", "再短点", "换一版", "再来一版"])("requires context for short edits after a discussion: %s", text => {
  expect(resolveAgentIntent(text, [first], false)).toEqual({kind: "continue", thread_id: "早报"});
  expect(resolveAgentIntent(text, [first, financing], false)).toMatchObject({kind: "clarify", candidates: ["早报"]});
  expect(resolveAgentIntent("口播" + text, [first, financing], false)).toEqual({kind: "continue", thread_id: "早报"});
});
