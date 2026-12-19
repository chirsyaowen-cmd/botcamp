import { draftReviewIntent } from "./draft-activity.js";

// Only a direct instruction selects a runtime. Mentions, comparisons, negation
// and ambiguous multi-assistant requests retain the normal conversation route.
export function assistantIntent(text: string) {
  const input = text.trim().replace(/\s+/gu, " ");
  const match = /^(?:(?:请你?|麻烦你?|帮我|我想要?|我要|我需要|能否|可以|你?能不能|你?能|给我)\s*){0,3}(?:(连接|接入|配对|让|叫|用|使用|调用|交给|通过|找|启动|打开)(?:一下)?\s*)?(Codex|Claude\s*Code)\b[，,：:、\s]*(.*)$/iu.exec(input);
  if (!match) return null;
  const [, command, name, rest = ""] = match;
  if (/\b(?:Codex|Claude\s*Code)\b|有什么好处|比较一下|哪个更|^(?:写|做|看|整理|生成|总结|分析)(?:的|得)|区别|多少钱|安全吗|好不好|怎么样|如何使用|怎么用|^(?:帮我)?[写做看用](?:过|了)/iu.test(rest)) return null;
  const family = name?.toLowerCase() === "codex" ? "codex" as const : "claude" as const;
  const connect = command && /^(?:连接|接入|配对)$/u.test(command);
  if (/^[。！!]*$/u.test(rest)) return connect ? {family, scope:"connect" as const} : null;
  const task = connect ? rest.replace(/^(?:并|然后|再|来|之后|后)[，,\s]*/u, "") : rest;
  // A manuscript review must retain its original thread, version and consent.
  const reference = /原稿|原文|这句|选句|(?:这|那|刚才|之前|上次).{0,8}(?:稿件?|文案|口播)|上一版|这一?版|那一?版|第\s*[零一二三四五六七八九十百两\d]+\s*版|\bV\s*\d+/iu;
  if (reference.test(task) && draftReviewIntent(task)) return null;
  if (!/^(?:帮我|帮忙|请|来|去|看|读|检查|分析|总结|整理|查|打开|给我|处理|扫描|审查|写|Review|梳理|汇总|审阅|回顾|跑一下|找出|核实|核对|确认|解释|列出|翻译|回答|审计|修改|生成|设计|起草|验证|评估|check|summarize)/iu.test(task)) return null;
  const project = /项目|代码|仓库|提交|改动|改了|变更|周报|git\b|repo\b|commit/iu.test(task);
  return {family, scope: project ? "week_commits" as const : "question" as const};
}
