/** Only the reviewed fields cross the boundary into ranking. */
export interface CollaborationFields {
  who: string;
  goal: string;
  requirements: string;
  alias: string;
}

export interface CollaborationSuggestion extends CollaborationFields {
  id: string;
  status: "pending" | "dismissed" | "matching" | "paused" | "ended";
  intentId?: string;
  summary?: string;
}

export function collaborationSummary(fields: CollaborationFields) {
  return "找" + fields.who.trim() + "，一起" + fields.goal.trim() +
    (fields.requirements.trim() ? "，" + fields.requirements.trim() : "");
}

export function collaborationKey({who, goal}: CollaborationFields) {
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
  return normalize(who) + ":" + normalize(goal).replace(/^(?:合作|共同|一起)*(?:做|开发|打造|参与)/u, "");
}

// High precision only. Ignore quoted, speculative and third-party requests.
// Never expand the candidate from history, a profile or a memory.
export function collaborationTurn(input: string): {reply: string; fields?: CollaborationFields} | undefined {
  const text = input.trim();
  if (!text || text.length > 240 || /[“”「」"？?]|假如|如果|朋友想|他说|她说|举例|不要找|不想找|不用找|不匹配|不要匹配|别匹配|先不|不要推荐|不需要|别帮我/u.test(text)) return;
  if (/^(?:我)?(?:更?喜欢|偏好|倾向于).{1,48}(?:合作|共事|搭档)/u.test(text)) {
    return {reply:"了解，这是你的合作偏好。我不会据此开始匹配。"};
  }
  if (/(?:可能|也许|以后|将来|有机会|假设|还没想好|说不定|暂时|考虑一下|不确定)/u.test(text)) {
    if (/找.{0,18}(?:设计师|工程师|开发者|伙伴|合伙人|搭档)/u.test(text))
      return {reply:"好，等你确定要找人时再聊。"};
    return;
  }
  // A request to meet someone can start a draft without a joint project.
  // Keep qualifications in the subject so distinct audiences do not collide.
  const meet = /^(?:我)?(?:最近|现在|目前|这周)?(?:我)?(?:想要?|希望|打算)认识(?:一下)?(?:一?[个位名]|几[个位名])?([^，,。；;！!\n]{1,32})(?=[，,。；;！!\n]|$)/u.exec(text);
  const who = meet?.[1]?.trim();
  if (who && /(?:师|员|者|家|人|伙伴|搭档|同学|朋友|团队|顾问|专家|运营)$/u.test(who)) {
    return {
      reply:"要按这些条件帮你找人吗？预聊和自动拉群可以分别选择。",
      fields:{who,goal:"交流经验",requirements:"",alias:"交流伙伴"},
    };
  }
  const request = /^(?:我(?:们)?)?(?:最近|现在|目前|这段时间|这周|正在|准备)?(?:我(?:们)?)?(?:想要?|需要|打算|希望|正在|请帮我|帮我|要|在)?(?:寻找|找|招募|招|需要(?=一?[位名个]))(?:一?[个位名]|几[个位名])?\s*/u.exec(text);
  if (!request) return;
  const match = /^([^，,。；;！!\n]{1,32}?)\s*[，,]?\s*(?:来|跟我|和我)?(?:一起|共同|合作|一块儿?)\s*([^，,。；;！!\n]{1,64})(?:[，,]\s*([^，,。；;！!\n]{1,56}))?(?=[，,。；;！!\n]|$)/u.exec(text.slice(request[0].length));
  if (!match) return;
  const [, person = "", project = "", condition = ""] = match;
  const goal = project.trim();
  if (!/(?:师|员|者|家|人|伙伴|搭档|搭子|同事|队友|同学|朋友|合伙人|经理|顾问|专家|团队|运营|开发|前端|后端|全栈|美术|产品|剪辑|编导|导演|文案|策划|插画|设计|程序猿|程序媛|架构|销售|市场|技术|CTO|PM|UI|UX)$/iu.test(person.trim())) return;
  if (!goal || /^(?:聊聊|看看|试试|合作|做点什么|做点事|做|做个项目|玩)$/u.test(goal)) return;
  const [, qualifier = "", role = person] = /^(.{1,20})的([^的]{1,16})$/u.exec(person) ?? [];
  const extra = /^(?:要求|希望|最好|需要|必须|擅长|熟悉|有|能|会|优先)/u.test(condition) ? condition.trim() : "";
  const requirements = [qualifier, extra].filter(Boolean).join("，");
  if (requirements.length > 56) return;
  return {
    reply:"我可以帮你找合适的人。看看下面的条件，要按这些信息开始匹配吗？",
    fields:{who:role.trim(), goal, requirements, alias:"合作伙伴"},
  };
}
