import { briefingMinute, localClock, timingInstant, type Timing } from "@botcamp/contracts";
import { wallTime } from "../notice-time.js";
import type { PlatformStore } from "../platform-store.js";
import { currentConditions, statementConditions } from "./condition-sources.js";
import { evaluateConstraint } from "./constraints.js";
import { negative } from "./intent-language.js";
import type { resolveMatch } from "./recommend.js";
import { searchState } from "./search.js";
import { decode, publicFacts } from "./store.js";

// A delivery remembers only the facts needed to explain when it was sent.
// The descriptions and any supporting claims must be resolved again on read.
export type Priority = {closing:number|null; next_brief:number; valuable:number};
type Match = ReturnType<typeof resolveMatch> & {id:string};

// Use the same local policy as the digest. An exception belongs to its own
// calendar day. During a spring gap use the first existing local minute.
export function upcomingBrief(policy:Timing,now:number,delivered:(day:string)=>boolean) {
  const local=localClock(now,policy.zone);
  for(let offset=0;offset<3;offset++){
    const day=new Date(Date.parse(local.day)+offset*86_400_000).toISOString().slice(0,10);
    const minute=briefingMinute(policy,day);
    if((!offset && local.minute>=minute) || delivered(day))continue;
    for(let m=minute;m<1440;m++){
      const time=timingInstant(day,m,policy.zone);
      if(Number.isFinite(time) && time>now)return time;
    }
  }
  return;
}

// Do not interpret a date in a summary, a meeting time, a technical TTL,
// or the expiry of a linked personal record as a request to hurry.
export function closingTime(store:PlatformStore,{mine,peer}:Match) {
  const db=store.getDatabaseHandle();
  const deadlines=[mine,peer].flatMap(row=>{
    const s=searchState(db,row);
    return s.versioned && !s.longTerm && s.deadline===row.expires ? [s.deadline] : [];
  });
  return deadlines.length?Math.min(...deadlines):undefined;
}

const coreFields=new Set(["skill","capability","product","industry","专业","能力","技能","合作方向"]);
const uncertain=/[?？]|如果|可能|假如|转述|他说|听说|暂时|没空|未确认|并非|不是|没有|缺乏/u;

// Deliberately stronger than matching on role, domain, rank or affinity.
// A positive claim must be visible to this requester. In particular do not
// turn a private skill field or another user's constraint into an explanation.
export function coreFit(store:PlatformStore,{mine,peer,decision,id}:Match) {
  const left=decode(mine),right=decode(peer);
  if(left.role==="supply" || !left.confirmed || !right.confirmed || uncertain.test(peer.summary) ||
      negative.test(peer.summary) || negative.test(mine.summary))return;
  const facts=publicFacts(peer);
  const verified=left.constraints.find(c=>c.op==="eq" && coreFields.has(c.field) &&
    typeof c.value==="string" && c.value!=="none" && evaluateConstraint(c,facts)==="SATISFIED");
  if(verified?.op==="eq" && decision.status==="SATISFIED")
    return "对方公开填写了「"+String(verified.value)+"」，符合你这次寻找的关键条件。";

  // Profile-backed publication deliberately discards draft fields. Match
  // an explicit role in the two approved summaries, never the private draft.
  if(left.role==="demand" && right.role==="supply" && searchState(store.getDatabaseHandle(),mine).longTerm){
    const goal=/(?:找|招募|需要|物色|招聘)(?:了[一二三四五六七八九十半两\d]+个?月的?)?(?:一[位名个])?([\p{L}\d]{2,16}?(?:合伙人|负责人|工程师|设计师|顾问|专家|搭档))/u.exec(mine.summary)?.[1];
    const stated=peer.summary.match(/(?:我是|我做过|我曾(?:做过|担任)|我可以(?:做|担任)|愿意担任|曾担任|担任过)(?:一[位名个])?([\p{L}\d]{2,16}?(?:合伙人|负责人|工程师|设计师|顾问|专家|搭档))/u)?.[1];
    if(goal && stated===goal && decision.missing.every(k=>k==="合作意愿" || k==="具体合作条件"))
      return "你一直在找「"+goal+"」，对方的自述和这项需求吻合。";
  }
  // An authorized first-person update can establish a previously missing
  // availability requirement. It is never acceptance of the job.
  const day=/(?:本|这|下)?(?:周|星期)[一二三四五六日天](?:上午|下午|晚上)?/u.exec(mine.summary)?.[0];
  if(!day || left.role!=="demand" || !left.facts.skill || left.facts.skill!==right.facts.skill ||
      !peer.summary.includes(String(left.facts.skill)))return;
  const schedule=currentConditions(store,mine.owner,id).find(c=>c.key==="schedule" && c.confirmed)
    ?? statementConditions(peer.summary).find(c=>c.key==="schedule");
  if(schedule?.value===day.replace("星期","周").replace("周天","周日")+"有空")
    return "你的需求指定了"+day+"，对方的档期回复正好符合。能否接活还要确认。";
}

export function explainPriority(p:Priority,zone:string,currentClosing:number|undefined,fit?:string) {
  const reasons:string[]=[];
  if(p.valuable && fit)reasons.push(fit);
  if(p.closing!==null && p.closing===currentClosing){
    const end=wallTime(p.closing,zone),brief=wallTime(p.next_brief,zone);
    reasons.push("这次匹配在 "+end.day+" "+end.time+" 截止，等到 "+brief.day+" "+brief.time+" 的简报可能会错过。");
  }
  return reasons.join("")||"这条推荐的条件已经更新，请重新核对。";
}
