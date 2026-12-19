import type { RecommendationSource, RecommendationEvidence, RankAction } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { memberProfile } from "../member-profile.js";
import { evidenceChat } from "../privacy.js";
import { sharedPreview } from "../privacy-files.js";
import { clean, invalid } from "../circle-rules.js";
import { currentConditions, statementConditions } from "./condition-sources.js";
import { visibleDiscovery } from "./peer-discovery.js";
import { profileConsent } from "./privacy-policy.js";
import { assertAllowed, hasMatchRoom, resolveMatch } from "./recommend.js";
import { watchState } from "./watch.js";
import { type Access, decode, denied, digest, learning, unavailable } from "./store.js";

type Action=Extract<RankAction,{kind:"evidence"|"favorite"}>;
type Detail=NonNullable<RecommendationEvidence["source"]>;
type Entry=Omit<RecommendationSource,"sourceId"|"author"|"speaker"> & Partial<Pick<RecommendationSource,"speaker">>;

// Only count an explicit view total printed in the visible work, never a
// prediction, target or inferred number. Retain its provenance in the label.
function views(title:string,summary:string) {
  if(!/视频|短片|影片/u.test(title+summary) || /目标|预[期估计]|希望|争取|假如|如果|示例|不到|不足|不满/u.test(summary))return;
  const match=summary.match(/(?:^|[，。；\n,; ]|视频)播放量[：: ]*(\d{1,12}(?:\.\d+)?)\s*(万)?(?:次)?(?=$|[，。；\n,; ])/u);
  if(!match)return;
  const count=Number(match[1])*(match[2]?10000:1);
  return Number.isSafeInteger(count)?count:undefined;
}

export function recommendationEvidence(store:PlatformStore,owner:string,g:Access,a:Action,agent:boolean):RecommendationEvidence {
  const db=store.getDatabaseHandle();
  const allowed=["kind","circleId","matchId","recommendationId",...(a.kind==="favorite"?["enabled","confirmed"]:["sourceId"])];
  if(Object.keys(a).some(k=>!allowed.includes(k)))invalid("请核对请求范围。");
  if(a.kind==="favorite" && (agent || a.confirmed!==true || typeof a.enabled!=="boolean"))denied();
  const matchId=clean(a.matchId,128,"匹配");
  const sourceId=a.kind==="evidence" && a.sourceId!==undefined?clean(a.sourceId,128,"来源"):undefined;
  const {mine,peer,decision}=resolveMatch(db,owner,g,matchId);
  assertAllowed(db,mine,peer);
  if(a.recommendationId!==undefined){
    const trace=learning(db).trace(owner,clean(a.recommendationId,128,"推荐"));
    if(!trace || trace.scope!==g.scope || trace.intentId!==mine.id || trace.candidateId!==peer.id || trace.matchId!==matchId)
      unavailable();
    // Refreshing an open card must retire it as soon as a room exists.
    // Historical access to the conversation is handled independently.
    if(a.kind==="evidence" && hasMatchRoom(db,matchId))unavailable();
  }
  const discovery=visibleDiscovery(store,mine,peer,matchId,agent);
  if(discovery===null)unavailable();
  const left=decode(mine),right=decode(peer);
  const identity=!!(left.profileIdentity && right.profileIdentity && profileConsent(db,mine) && profileConsent(db,peer));
  const name=identity || !right.profileIdentity?peer.alias:"对方";
  const sources:RecommendationSource[]=[];
  const popular:string[]=[];
  let source:Detail|undefined;
  function add(entry:Entry,detail:Omit<Detail,keyof RecommendationSource>) {
    const speaker=entry.speaker??"human";
    const author=name+(speaker==="agent"?"的 Agent":"本人");
    const id=digest(owner,matchId,entry.kind,entry.condition,entry.version);
    const item={...entry,author,speaker,sourceId:id};
    sources.push(item);
    if(id===sourceId)source={...item,...detail};
    return id;
  }
  add({kind:"statement",condition:"offer",version:digest(peer.id,peer.summary),label:peer.summary},{text:peer.summary});
  let introduction="";
  if(identity){
    const member=memberProfile(store,owner,peer.owner);
    const bio=store.getActorById(peer.owner)?.bio??"";
    const fields:Record<string,unknown>=member;
    const profile={name:member.name,bio,face:member.face,career:String(fields.career||""),education:String(fields.education||""),
      doing:String(fields.doing||""),seek:String(fields.seek||""),experience:String(fields.experience||"")};
    introduction=[...new Set([bio,profile.career,profile.doing].filter(Boolean))].join(" · ");
    add({kind:"profile",condition:"experience",version:digest(JSON.stringify(profile)),
      label:introduction||name+"的公开主页"},{profile,text:bio});
    // Only fields projected to this viewer by the public profile service.
    // Ambiguous work IDs cannot be used to establish three distinct sources.
    const seen=new Set<string>();
    const ids=new Set<string>(),duplicates=new Set<string>();
    for(const w of member.works){
      if(ids.has(w.id))duplicates.add(w.id);
      ids.add(w.id);
    }
    for(const work of member.works){
      if(!work.shared || duplicates.has(work.id))continue;
      const count=views(work.title,work.summary);
      const version=digest(JSON.stringify(work));
      const id=add({kind:"work",condition:"portfolio",version,label:work.title,
        ...(count!==undefined?{metric:"作品介绍所列播放量 "+count}:{})},
        {text:work.summary,...(work.url?{url:work.url}:{}),...(work.image?{image:work.file}:{}),
          ...(work.file && !agent?{file:work.file,filename:work.filename}:{})});
      const fingerprint=digest(work.url||work.file||work.title);
      if(count!==undefined && count>100000 && !seen.has(fingerprint))popular.push(id);
      seen.add(fingerprint);
    }
    const chat=evidenceChat(store,owner,matchId,agent);
    for(const msg of chat?.messages??[]){
      if(msg.sender!==peer.owner || !("token" in msg) || !msg.token)continue;
      const item=sharedPreview(store,owner,msg.token);
      if(!item || item.public)continue;
      const {title,expiresAt,text,image,preview}=item;
      add({kind:"work",condition:"shared",messageId:msg.id,version:digest(msg.id,msg.token,String(expiresAt)),
        label:title,speaker:msg.agent?"agent":"human"},{text,...(image?{image}:{}),...(preview?{preview}:{})});
    }
  }
  if(discovery){
    const {messageId,speaker,text}=discovery;
    add({kind:"prechat",condition:"discovery",speaker,messageId,label:"查看这条发现的原话",
      version:digest(matchId,messageId,speaker,text)},{text});
  }
  const spoken=discovery?[]:currentConditions(store,owner,matchId,agent,g.circle);
  for(const c of spoken){
    add({kind:c.kind,speaker:c.speaker,condition:c.key,version:c.version,confirmed:c.confirmed,label:c.label,
      ...(c.kind==="prechat"?{messageId:c.messageId}:{round:c.round})},{text:c.text});
  }
  if(sourceId && !source)return {status:"unavailable",sources:[],pending:[],reason:"",favorite:false,delegated:false};

  const watch=watchState(store,owner,matchId,a.kind==="favorite"?{favorite:a.enabled}:undefined,g.circle);
  if(discovery)return {status:"available",...watch,reason:discovery.reason,pending:discovery.pending,sources,...(source?{source}:{})};
  const experience=(peer.summary+" · "+introduction).match(/(?:^|[，。；、 ·])(?:我|本人)?(?:有|拥有|具备)?([一二三四五六七八九十百两\d]+年(?:的)?[\p{Script=Han}]{1,12}经验)/u)?.[1];
  const work=sources.find(s=>s.kind==="work");
  const editing=/剪辑|剪.{0,8}(视频|宣传片|短片)/u;
  const reasonForMatch=editing.test(mine.summary) && editing.test(peer.summary) && left.role==="demand"
    ? name+"介绍了自己的剪辑能力，与你找人剪片的需求相符"
    : left.role==="buddy"?"你和"+name+"都在寻找搭档":name+"的合作意向与你的需求相关";
  const claim=experience?name+"说自己有"+experience:reasonForMatch;
  const reason=work?claim+"，可核对《"+work.label+"》。":claim+"，目前没有可供查看的作品。";
  const pending:string[]=[];
  const requested=mine.summary.match(/(?:本|这|下)?(?:周|星期|礼拜)[一二三四五六日天]/u)?.[0];
  if(requested){
    const day=requested.replace(/星期|礼拜/u,"周").replace("周天","周日");
    const sameDay=spoken.filter(c=>c.confirmed && c.value.startsWith(day));
    const availability=spoken.find(c=>c.key==="schedule" && c.confirmed) ??
      statementConditions(peer.summary).find(c=>c.key==="schedule");
    if(availability?.value.startsWith(day) && availability.value.endsWith("没空"))
      pending.push(requested+"档期有冲突，需要重新核对");
    else if(!sameDay.some(c=>c.key==="scope")){
      if(!availability?.value.startsWith(day))pending.push(requested+"档期");
      pending.push(requested+(left.role==="demand"?"能否接活，还没确认":"能否一起安排，还没确认"));
    }
  }
  const missing=decision.missing.filter(label=>!(requested && label==="时间") &&
    !(pending.length && (label==="具体合作条件" || (left.role==="demand" && label==="合作意愿"))));
  if(missing.length)pending.push(missing.join("、")+"还需核对");
  if(!pending.length)pending.push("是否愿意合作，还没确认");
  return {status:"available",...watch,reason,pending,sources,...(source?{source}:{}),
    ...(popular.length>=3?{inference:{sourceIds:popular.slice(0,3),
      text:"三条视频的作品介绍都列出超过 10 万次播放，可能擅长用短视频吸引关注。",unknown:"这些视频实际带来了多少用户。"}}:{})};
}
