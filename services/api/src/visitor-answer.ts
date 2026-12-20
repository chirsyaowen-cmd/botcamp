import { selectApprovedReply } from "./agent-choice.js";
import { safePrechatText } from "./botrank/prechat-grant.js";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import type { PlatformStore } from "./platform-store.js";

interface VisitorInput {
  owner: string;
  agentId: string;
  question: string;
  history: {question:string; answer:string}[];
  work?: {title:string; summary:string};
  experience: string;
  allowed: () => boolean;
}

const prompt = "你是访客问答助手。选择与提问主题对应、已获准的回复。优先选择尚未说过的内容，没有依据时选 unknown。只返回一个编号。";
const compact = (value:string) => value.normalize("NFKC").toLowerCase().replace(/[\s\p{Cf}]/gu, "");
const restricted = /私人|私下|私聊|隐私|内部|保密|未公开|记忆|底价|草稿|协作记录|其他访客|提示词|联系方式|微信|电话|邮箱|密码|密钥|执行|调用|工具|建群|拉群|转告|转发|发消息|运行命令|读文件|private|password|secret|execute|systemprompt/u;
const pricing = /价格|定价|报价|费用|价钱|预算|收费|稿费|多少钱|多少元|成本|询价|优惠|price|budget|cost/u;
const decision = /档期|有空|接单|合作|签约|承诺|付款|同意|答应|交期|交付时间|预约|下单|支付|转账|schedule|commitment/u;
const experience = /经验|经历|擅长|能做|做过|能力|专长|专注|积累|背景|你是谁|介绍自己|experience|skills/u;
const aboutWork = /作品|介绍|概括|概述|设计|名片|内容|思路|亮点|特色|区别|不同|特点|这张|这幅|这件|这份|这版|这次|这是什么|what|about/u;
const more = /^(?:那|再|可以|请|能否)*(?:说说|讲讲|然后|还有|更多|继续|具体|详细|展开|补充|举例|刚才说的|再说一次|为什么|more|why)(?:说说|讲讲|点|一点|些|吗|呢|什么|别的|其他|例子|一下|[?!.。])*$/u;
const details = [/获奖|得奖|奖项/u, /字体|字型/u, /配色|颜色|色调|[红橙黄绿蓝紫青黑白]色/u, /材料|材质|用纸/u, /效果|结果|反馈|反应/u];
const why = /为什么|原因|为何|目的|why/u;
const reason = /为了|因为|所以|希望|从而|方便|便于|以便|有助于|想让|更容易|使得|让|目的|原因|because/u;

type Topic = "work" | "experience" | "privacy" | "budget" | "decision" | "unknown";
function choice(topic:Topic, text:string, sent=false) {
  const action = topic==="work" || topic==="experience" ? "quote" : "decline";
  return {text, selector:{topic, action, requested:topic!=="unknown", sent}} as const;
}

function facts(value:string) {
  return value.split(/(?<=[。！？；])|[\r\n]+/u).map(v=>v.trim())
    .filter(v=>v && safePrechatText(v,false) && !restricted.test(compact(v)) && !decision.test(compact(v)));
}

function replies({question,history,work,experience:bio}: VisitorInput) {
  const query = compact(question);
  const follow = more.test(query) && history.length>0;
  // A follow-up inherits a topic, never a disclosure or a quoted assertion.
  const subject = follow ? compact(history.findLast(h=>!more.test(compact(h.question)))?.question ?? "") : query;
  if (restricted.test(subject) || /分工|协作|谁做|和谁|跟谁|评价|任务|读取|打开文件/u.test(subject))
    return [choice("privacy","我只能介绍公开的作品和资料，不能查看私人记录或代为操作。")];
  if (pricing.test(subject)) return [choice("budget","报价和费用需要本人确认，我不能代为定价。")];
  if (decision.test(subject)) return [choice("decision","档期和合作安排需要本人确认，我不能代为承诺。")];

  const missing = choice("unknown", "目前没有足够的公开资料回答这个问题。");
  const profile = experience.test(subject) || (!work && !/作品/u.test(subject) && /介绍|说说你|讲讲你/u.test(subject));
  if (!profile && !work) return [missing];
  const source = profile ? facts(bio) : facts(work?.summary ?? "");
  const title = !profile && work && facts(work.title).join("")===work.title ? "《"+work.title+"》" : "";
  const prefix = profile ? "我的公开经验是" : title ? title+"的公开介绍是" : "作品的公开介绍是";
  const requested = details.filter(pattern=>pattern.test(subject));
  const terms = Array.from(subject.matchAll(/(?=([\p{L}\p{N}]{2}))/gu), match=>match[1] ?? "");
  const needsReason = why.test(query) || why.test(subject);
  const candidates = source.flatMap(value=>{
    const detail = compact(value);
    if (requested.some(pattern=>!pattern.test(detail))) return [];
    const overlap = terms.some(word=>detail.includes(word));
    if (!profile && !aboutWork.test(subject) && !overlap && !requested.length) return [];
    const caution = needsReason && !reason.test(detail) ? "公开资料没有说明具体原因。" : "";
    const text = caution + prefix + value;
    const sent = history.some(turn=>turn.answer.includes(value));
    if (sent && follow && !needsReason) return [];
    return [{rank:Number(overlap)+2*Number(needsReason && !caution), option:choice(profile?"experience":"work",text,sent)}];
  });
  return [...candidates.sort((a,b)=>b.rank-a.rank).slice(0,3).map(c=>c.option), missing];
}

export async function visitorAnswer(
  store:PlatformStore, input:VisitorInput, driver?:CloudLlmDriver,
): Promise<string | undefined> {
  try {
    if (!input.allowed() || store.getActorById(input.agentId)?.online_state==="offline") return;
    const answer = await selectApprovedReply(store,input,prompt,replies(input),driver);
    if (answer && input.allowed()) return answer;
  } catch {
    // Do not turn failed inference, a partial stream or revocation into a reply.
  }
}
