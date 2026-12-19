import type { DatabaseSync } from "node:sqlite";
import { peerLabels, peerTopics } from "@botcamp/contracts";
import { memberProfile } from "../member-profile.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { prechats } from "./prechat.js";
import { contactStopped } from "./prechat-agent.js";
import { peerConsent, peerFirst } from "./prechat-grant.js";
import { currentIdentity } from "./privacy-policy.js";
import { publicFacts, type IntentRow } from "./store.js";

function normalized(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{Cf}]/gu, "");
}

// Compare only against what this viewer could already read, including the
// current listing. A hidden field must not affect another person's results.
function publicText(store: PlatformStore, mine: IntentRow, peer: IntentRow) {
  const member=memberProfile(store,mine.owner,peer.owner);
  const profile:Record<string,unknown>=member;
  return [peer.summary, ...Object.values(publicFacts(peer)), store.getActorById(peer.owner)?.bio,
    ...["career","education","doing","seek","experience"].map(key=>profile[key]),
    ...member.works.flatMap(work=>[work.title,work.summary])].map(x=>normalized(String(x??""))).filter(Boolean);
}

// A discussion topic, a greeting or a question alone is not a finding.
// Require a concrete observed outcome or an actual obstacle. A sentence
// copied from a profile cannot be made novel by appending an invitation.
function finding(fact:string, known:string[]) {
  const outcome = /反馈说|发现.{2,}(?:会|只|更|才|却|就)|导致|增加|减少|降低|提高|提升|下降|上升|翻倍|增长|反而|聊了起来|(?:开始|继续|主动).{0,6}(?:聊|答|回|联系|分享|开口)/u;
  const obstacle = /没(?:人|法|能|再)|无人|失败|卡在|困在|流失|难以|无法|不再|不敢|不愿|不能|不回复|接不上|接不住|不准|不稳定|不匹配|中断|放弃|退群|断掉|断了/u;
  const measured = /[0-9]+(?:[.][0-9]+)?%|[0-9]+(?:组|人|位|对).{0,12}(?:了|约到|留下|成功|完成|参加|使用|回复|回访|返回)/u;
  const value=normalized(fact);
  if(value.length<10 || known.some(k=>k.includes(value)) ||
      /(?:假如|如果|也许|可能|希望|打算|猜测|估计|听说|据说|计划|举例|尚未|未确认|[?？])/u.test(fact))return false;
  return fact.normalize("NFKC").split(/[,。;!\n]/u).some(piece=>{
    const clause=normalized(piece);
    if(clause.length<4 || known.some(k=>k.includes(clause)))return false;
    if(/(?:想要?|愿意|欢迎|期待|方便|可以|有空).{0,8}(?:聊|交流|分享|探讨|沟通)/u.test(clause))return false;
    // A non-answer describes disclosure limits, not the peer's work.
    if(/(?:无法|不能|不愿|不便|没法|不方便|难以).{0,6}(?:说|提供|透露|公开|分享|披露|回答|告知|交流|回复|评论|确认|联系|沟通|详谈|说明|帮忙|帮助)/u.test(clause))return false;
    if(!outcome.test(clause) && !obstacle.test(clause) && !measured.test(piece.replace(/\s/gu,"")))return false;
    // Tolerate a changed prefix and punctuation when restating a public claim.
    const pairs=Array.from(clause.slice(1),(_,i)=>clause.slice(i,i+2));
    return pairs.filter(pair=>known.some(k=>k.includes(pair))).length < pairs.length*0.75;
  });
}

export interface PeerDiscovery {
  messageId:string;
  text:string;
  speaker:"agent"|"human";
  reason:string;
  pending:string[];
}

// undefined = ordinary listing. null = a conversation-first listing whose
// current exchange does not support an introduction. There is no fallback
// to profile-only recommendations when the grant has been withdrawn.
export function peerDiscovery(store:PlatformStore,mine:IntentRow,peer:IntentRow,matchId:string,delegated=false):PeerDiscovery|null|undefined {
  const db=store.getDatabaseHandle();
  if(mine.scope!=="members" || !peerFirst(db,mine.id))return;
  if(!peerConsent(db,mine.id) || !peerConsent(db,peer.id))return null;
  const messages=prechats(store).evidence(mine.owner,matchId,delegated);
  if(!messages.some(m=>m.mine && !m.retracted) || !messages.some(m=>!m.mine && !m.retracted) ||
      contactStopped(messages,[]))return null;
  const known=publicText(store,mine,peer);
  for(const message of messages.reverse()){
    if(message.mine)continue;
    // Do not fall back to an earlier version of a withdrawn statement.
    if(message.retracted)return null;
    for(const line of message.text.split("\n")){
      const topic=peerTopics.find(key=>line.startsWith(peerLabels[key]+"："));
      if(!topic && message.source==="agent")continue;
      const fact=topic?line.slice(peerLabels[topic].length+1).trim():line.trim();
      if(!finding(fact,known))continue;
      const name=currentIdentity(db,peer.owner).name;
      const speaker=message.source;
      const origin=name+(speaker==="agent"?"的 Agent":"本人");
      const subject=topic==="challenges"?"这件事卡在哪里、各自试过哪些办法":"这次尝试为什么会有这样的结果";
      return {messageId:message.messageId,text:message.text,speaker,
        reason:origin+"说「"+fact+"」。你们可以聊聊"+subject+"。",
        pending:["对方本人是否愿意进一步交流，还没确认"]};
    }
  }
  return null;
}

// A private decision only affects the deciding account. In particular,
// never condition the other participant's prompt on a decline here.
export function visibleDiscovery(store:PlatformStore,mine:IntentRow,peer:IntentRow,matchId:string,delegated=false) {
  const discovery=peerDiscovery(store,mine,peer,matchId,delegated);
  if(discovery && store.getDatabaseHandle().prepare(`SELECT 1 FROM br_intro_pairs p JOIN br_intro_choices c ON c.pair=p.id
    WHERE p.match_id=? AND c.owner=? AND c.choice='decline'`).get(matchId,mine.owner))return null;
  return discovery;
}

export function discoveryDelivered(db:DatabaseSync,owner:string,matchId:string) {
  return !!db.prepare("SELECT 1 FROM im_notice_items WHERE owner=? AND kind='match' AND room=? AND state='sent'")
    .get(owner,matchId);
}

// A daily search may already have run before a reply arrived. Re-evaluate
// the two sides at message commit, without waiting a day or writing a second
// message. The ordinary queue owns timing, deduplication and delivery.
export function refreshPeerDiscovery(store:PlatformStore,matchId:string) {
  const db=store.getDatabaseHandle();
  const sides=db.prepare(`SELECT i.id,i.owner FROM br_matches m JOIN br_intents i ON i.id IN(m.a,m.b)
    WHERE m.id=? AND m.scope='members'`).all(matchId);
  for(const {id,owner} of sides){
    if(!peerFirst(db,String(id)))continue;
    rankContext(db,String(owner),"members",()=>store.notices.matches(String(owner),{
      intentId:String(id),intents:[],cards:[{matchId}],
    }));
  }
}
