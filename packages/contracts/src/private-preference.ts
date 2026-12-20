import { containsOtherSpeaker, maskMemoryText } from "./memory-import.js";
import { contactQuestion, type ContactSuggestion } from "./contact-suggestions.js";
import type { PersonalEntry, PersonalMemory } from "./personal-agent.js";

export const preferenceSource = "主 Agent 私聊";
export type PreferenceResult = {
  status: "ignored" | "blocked" | "confirmation" | "unchanged" | "saved" | "updated" | "answer";
  body: string;
  item?: PersonalMemory;
  previous?: PersonalEntry;
  revision?: string;
  suggestions?: ContactSuggestion[];
};

const partner = /合作偏好|和谁合作|合作伙伴|搭档|合伙人|设计师|工程师|开发者|创业经历|[和跟与].{1,36}(?:合作|共事|搭档)/u;
const communication = /开会|会议|沟通|交流|电话|语音|文字|视频通话|邮件|书面/u;
const correction = /^(?:不对|纠正一下|更正一下|你记错了|我说错了|其实|改一下|记错了)[，, ]*/u;
const statement = /^(?:以后|今后|平时|通常|现在)?[，, ]*我(?:平时|通常|一般|一直|向来|以后|现在|今后|还是|其实|更|比较|最|不再|不太|不|只|很|特别)*(?:喜欢|偏好|倾向于?|习惯|希望以后|爱用|讨厌|愿意|偏爱)(.+)$/u;
const transient = /今天|今晚|明天|昨天|这[次周个月回两天]|本[次周月]|下[周次个]|暂时|临时|最近|刚才|刚刚|目前|一次性|这份|这个项目|先用|这段时间/u;
const ambiguous = /[?？“”"「」『』‘’'《》\n:：>]|转述|引用|转发|他说|她说|别人|同事说|朋友说|客户说|原话|举例|例如|比如|假如|如果|假设|也许|可能|不要记|别记|不用记|不必记|不要保存|别保存|别存|不存|不要存|不想记|忘掉|忘记|不要把|(?:吗|呢|吧|么)[。！!]*$/u;

// Only a complete, low-risk expression can bypass review. An unfamiliar
// qualifier (including extra clauses) never inherits a safe topic's consent.
const collaborator = /^(?:和|跟|与)?(?:(?:有|具备|拥有)?(?:创业|产品|项目|开发|设计|工作)(?:经验|经历|背景)的)?(?:产品|平面|视觉|UI|UX)?(?:设计师|工程师|开发者|产品经理)(?:一起)?(?:合作|共事|搭档)$/iu;
const channel = /^(?:用|通过|以|发|写|打|先|直接|异步|线上|线下){0,3}(?:文字|文本|书面|邮件|消息|短信|电话|语音|视频|会议|开会|面对面|短会)(?:消息|方式|沟通|交流|联系|回复|回答|通话|开会|为主){0,2}$/u;
const style = /^(?:用|看|写)?(?:简短|简洁|详细|直接|先说结论|先给结论|中文|英文)(?:的?(?:回复|回答|沟通|解释))?$/u;
const habit = /^(?:喝|吃|听|读|用)?(?:咖啡|黑咖啡|绿茶|茶|美式咖啡|音乐|爵士乐|阅读|跑步|游泳|蓝色|绿色|红色|深色模式|浅色模式|远程办公|远程协作)$/u;
function safe(value: string) {
  const clauses = value.replace(/[了。！!]+$/u,"").split(/[，,]/u);
  return clauses.length <= 2 && clauses.every((part,i) => {
    const phrase=i ? part.trim().replace(/^(?:以后|尽量|最好|优先|多|少|改成|改用|更喜欢)+/u,"") : part.trim();
    return [collaborator,channel,style,habit].some(rule=>rule.test(phrase));
  });
}
function topic(text: string) {
  if (partner.test(text)) return "partner";
  if (communication.test(text)) return "communication";
  if (/回复|回答|结论/u.test(text)) return "response";
  if (/深色模式|浅色模式/u.test(text)) return "theme";
  if (/中文|英文/u.test(text)) return "language";
  return "";
}
const negative = /不|讨厌|拒绝|避免|别|排除|远离/u;
const normalized = (text:string) => text.normalize("NFKC").replace(correction,"")
  .replace(/[\s,。.!！]/gu,"").replace(/^我(?:现在|平时|更|很|一直)+/u,"我").toLowerCase();

export function privatePreferences(items: PersonalMemory[]) {
  return items.filter(i=>!i.circleId && i.scope==="private" && i.kind==="preference" &&
    i.basis==="explicit" && (i.source===preferenceSource || i.source==="本人填写"));
}

export type PreferencePlan = PreferenceResult & { change?: PersonalEntry; target?: PersonalMemory; recommend?: boolean; criteria?: string };
/** Called only for a plain human turn to their current main agent. No model,
 * transcript, task, favorite or quoted message is an input to extraction. */
export function preferencePlan(input:string, items:PersonalMemory[]):PreferencePlan | undefined {
  const text = input.trim().replace(correction,"");
  const preferences = privatePreferences(items);
  if (!text || text.length>240 || containsOtherSpeaker(text)) return;
  const value=statement.exec(text)?.[1];
  if (value && (maskMemoryText(text)?.count!==0 || /密码|密钥|口令|验证码|身份证|银行卡/u.test(text)))
    return {status:"blocked",body:"这条消息可能包含联系方式或凭证，我没有保存。请去掉这些信息再说。"};
  const question=contactQuestion(text);
  if (question) {
    // A concrete role describes this search only, even when a different
    // partner preference was saved previously.
    if (!/^(?:合作伙伴|合伙人|搭档|伙伴)$/u.test(question))
      return {status:"answer",recommend:true,criteria:question,body:""};
    const partners=preferences.filter(i=>topic(i.text)==="partner");
    const pref=partners.find(i=>!negative.test(i.text))??partners[0];
    return {status:"answer",recommend:true,...(pref && !partners.some(i=>negative.test(i.text))?{criteria:pref.text}:{}),body:pref ?
      "我会先按这条偏好筛选联系人：「"+pref.text+"」。" : "你更看重合作伙伴的哪些经验或技能？"};
  }
  if (/^(?:你还记得|你记得|还记得|请说说|告诉我|说说)?(?:我(?:的|有|有哪些|有什么)?(?:沟通|合作|私人|长期)?偏好(?:是什么|有哪些|什么)?|我喜欢(?:怎样沟通|怎么沟通|和谁合作|什么)|你(?:都)?记住了什么)(?:吗|呢)?[?？。]?$/u.test(text)) {
    const key=topic(text);
    const found=preferences.filter(i=>!key || topic(i.text)===key);
    return {status:"answer",body:found.length ? "你提过这些偏好：\n"+found.slice(0,6).map(i=>i.text).join("\n") : "目前没有记下相关偏好。"};
  }
  if (transient.test(text)) {
    if (/开会|会议/u.test(text) && /改到|改成|改为|推迟|提前/u.test(text))
      return {status:"ignored",body:"明白了，这是这次会议的时间调整。我没有改动日历。"};
    return;
  }
  if (!value || ambiguous.test(text) || /^(?:什么|哪|怎么|怎样|如何|谁)|(?:他说|她说|他喜欢|她喜欢|这句话|翻译|改写|写一|帮我)/u.test(value)) return;
  const key=topic(text);
  const same=preferences.find(i=>normalized(i.text)===normalized(text));
  if (same) return {target:same,status:"unchanged",body:"这条偏好已经在私人记忆里了。"};
  // Compatible preferences in a broad category may coexist. Only supersede
  // a specific object or a clear change of mind in that category.
  const changing=correction.test(input.trim()) || /现在|以后|今后|不再|改为|改用|更喜欢|更偏好/u.test(text);
  const subject=(s:string)=>normalized(s.split(/[，,]/u)[0]??s).replace(/不再|不太|不|了$/gu,"");
  const managed=preferences.filter(i=>i.source===preferenceSource);
  const target=managed.find(i=>subject(i.text)===subject(text)) ??
    (key && changing ? managed.find(i=>topic(i.text)===key) : undefined);
  const change:PersonalEntry={kind:"preference",scope:"private",basis:"explicit",text,source:preferenceSource,days:365};
  const body=key==="partner" ? "以后你问我推荐谁时，我会考虑这一点。不会主动联系任何人。" :
    key==="communication" && /(?:尽量|优先)用文字沟通/u.test(text) && /不(?:太)?喜欢开会/u.test(text) ?
      "好，以后我先把要点写清楚，尽量少安排会议。" : "好，以后给你建议时我会考虑这一点。";
  const automatic=safe(value);
  return {status:automatic ? target?"updated":"saved" : "confirmation",change,...(target?{target}:{}),
    body:automatic ? body : "这条偏好可能涉及隐私。要存入私人记忆吗？"};
}
