import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { V55Discovery } from "../services/api/src/a2a/v55-discovery.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

let store:PlatformStore;
let viewer:string, producer:string;
beforeEach(()=>{
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  const account=(handle:string)=>store.registerHumanAccount({
    handle,display_name:handle,password:randomUUID()+"Aa!",
  }).actor.actor_id;
  viewer=account("director");
  producer=account("producer");
});
afterEach(()=>store.close());

const shoot="一起拍视频", discuss="交流社区运营";
async function publish(owner:string,text:string,details:object={},options:object={}) {
  const rank=botRankFor(store);
  const {draftId}=await rank.request(owner,{kind:"preview",text,domain:"custom",
    role:owner===viewer?"demand":"supply",...details});
  return rank.request(owner,{kind:"publish",draftId,alias:owner===viewer?"director":"producer",
    summary:text,disclosed:[],confirmed:true,...options});
}

function legacyPair(discovery:V55Discovery) {
  for(const actor of [viewer,producer]){
    discovery.save(actor,{alias:actor===viewer?"host":"guest",goal:shoot,
      offers:[actor===viewer?"活动场地":"活动组织"],needs:[actor===viewer?"活动组织":"活动场地"],
      term:"short",modes:["project"],availability:"本周六",confirmed:true,
      sharing:{audience:"members",relay:["offers","needs","availability"],prechat:true,identity:"alias",
        expiresAt:new Date(Date.now()+86400000).toISOString()},
    });
  }
}

it("does not promote an old V55 mode refusal to a cross-domain account block",async()=>{
  const discovery=new V55Discovery(store.getDatabaseHandle());
  legacyPair(discovery);
  const id=discovery.list(viewer).opportunities[0]?.opportunityId;
  if(!id)throw Error("Missing opportunity");
  discovery.feedback(viewer,id,"direction");
  expect(discovery.list(viewer).opportunities).toEqual([]);
  await publish(producer,discuss);
  const card=(await publish(viewer,discuss)).cards[0];
  if(!card)throw Error("Missing unrelated collaboration");
  const rank=botRankFor(store);
  const trace=()=>rank.request(viewer,{kind:"trace",recommendationId:card.recommendationId});
  expect((await trace()).trace?.matchId).toBe(card.matchId);
  store.governance.blockActor({blocker_actor_id:producer,blocked_actor_id:viewer});
  expect((await rank.request(viewer,{kind:"list"})).cards).toEqual([]);
  await expect(trace()).rejects.toMatchObject({httpStatus:404});
});

it("filters before deduplication, auto-questions and exposure writes, even with an old match id",async()=>{
  const rank=botRankFor(store);
  const db=store.getDatabaseHandle();
  await publish(producer,discuss);
  await publish(producer,"剪辑视频");
  const subject=await publish(producer,shoot);
  const initial=await publish(viewer,shoot);
  const card=initial.cards[0];
  if(!card)throw Error("Missing video collaboration");
  expect(card).toMatchObject({summary:shoot,direction:shoot,status:"UNKNOWN"});
  const {feedbackReceipt}=await rank.request(viewer,{kind:"feedbackSet",scope:"direction",
    recommendationId:card.recommendationId,requestId:randomUUID()});
  await expect(rank.request(viewer,{kind:"ask",matchId:card.matchId,confirmed:true})).rejects.toThrow();
  expect((await publish(viewer,"另找人一起拍视频",{},{autonomy:"clarify"})).cards).toEqual([]);
  expect(db.prepare("SELECT * FROM br_questions WHERE recipient=?").all(producer)).toEqual([]);
  expect(db.prepare("SELECT * FROM botrank_recommendations WHERE viewer=?").all(viewer)).toHaveLength(1);
  expect((await publish(viewer,discuss)).cards).toMatchObject([{summary:discuss,direction:discuss}]);
  expect((await publish(viewer,"剪辑视频")).cards).toMatchObject([{summary:"剪辑视频",direction:"剪辑视频"}]);
  await rank.request(producer,{kind:"withdraw",intentId:subject.intentId,confirmed:true});
  await rank.request(viewer,{kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
  expect((await rank.request(viewer,{kind:"list",intentId:initial.intentId})).cards).toEqual([]);
});

it("keeps a permitted negotiation readable without recording a new impression or opening a new approach",async()=>{
  const rank=botRankFor(store);
  await publish(producer,shoot,{fields:{skill:"production"}});
  const card=(await publish(viewer,shoot,{constraints:[{op:"eq",field:"skill",value:"production"}]})).cards[0];
  if(!card)throw Error("Missing production match");
  const talk=(op:string)=>rank.request(viewer,{kind:"negotiate",matchId:card.matchId,confirmed:true,action:{op}});
  const session=(await talk("open")).negotiation;
  await rank.request(viewer,{kind:"feedbackSet",scope:"person",recommendationId:card.recommendationId,requestId:randomUUID()});
  const list=()=>rank.request(viewer,{kind:"list"});
  const result=await list();
  expect(result.cards).toEqual([]);
  expect(result.history).toMatchObject([{matchId:card.matchId,negotiationId:session?.negotiationId}]);
  expect((await talk("view")).negotiation?.negotiationId).toBe(session?.negotiationId);
  await expect(talk("open")).rejects.toThrow();
  expect(store.getDatabaseHandle().prepare("SELECT * FROM botrank_recommendations WHERE viewer=?").all(viewer)).toHaveLength(1);
  store.governance.blockActor({blocker_actor_id:producer,blocked_actor_id:viewer});
  expect((await list()).history).toBeUndefined();
  await expect(talk("view")).rejects.toThrow();
});

it("does not deliver automated follow-ups to a paused recipient or disclose the decision to the sender",async()=>{
  const rank=botRankFor(store);
  const db=store.getDatabaseHandle();
  await publish(producer,shoot);
  const card=(await publish(viewer,shoot)).cards[0];
  if(!card)throw Error("Missing match");
  await rank.request(viewer,{kind:"feedbackSet",scope:"pause",recommendationId:card.recommendationId,requestId:randomUUID()});
  const reverse=await publish(producer,"新项目，一起拍视频",{},{autonomy:"clarify"});
  const matchId=reverse.cards[0]?.matchId;
  expect(reverse.cards).toMatchObject([{alias:"director",status:"UNKNOWN"}]);
  expect(reverse).not.toHaveProperty("feedbackRules");
  expect(reverse).not.toHaveProperty("feedbackReceipt");
  const ask=await rank.request(producer,{kind:"ask",matchId},()=>true,true);
  expect(ask.notice).toBeTruthy();
  expect(db.prepare("SELECT * FROM br_questions WHERE recipient=?").all(viewer)).toEqual([]);
});

it("suppresses only the viewer's recommendation without spending legacy prechat quota or hiding circle posts",async()=>{
  const rank=botRankFor(store);
  await publish(producer,shoot);
  const card=(await publish(viewer,shoot)).cards[0];
  if(!card)throw Error("Missing match");
  const {circle}=store.circleHub(viewer,{kind:"create",name:"同城活动",description:"",confirmed:true,policy:{
    template:"buddy",region:"only",city:"杭州",tags:["网球"],rules:"",admission:"open",autoMatch:true,
    moderate:true,kinds:["buddy"],fields:[{name:"活动",required:true,match:"exact"}],
  }});
  const circleId=circle?.id;
  const hub=(actor:string,kind="view",extra:object={})=>store.circleHub(actor,{kind,circleId,confirmed:true,...extra});
  hub(producer,"join");
  for(const actor of [viewer,producer])hub(actor,"publish",{draft:{
    kind:"buddy",city:"杭州",title:"本周末网球",body:"找同城网球搭档",fields:{活动:"网球"},
  }});
  expect(hub(viewer).circle?.recommendationCount).toBe(1);
  const {feedbackReceipt}=await rank.request(viewer,{kind:"feedbackSet",scope:"pause",
    recommendationId:card.recommendationId,requestId:randomUUID()});
  const discovery=new V55Discovery(store.getDatabaseHandle());
  legacyPair(discovery);
  expect(discovery.metrics().prechatParticipants).toBe(0);
  expect(discovery.list(viewer).opportunities).toEqual([]);
  expect(hub(viewer)).toMatchObject({recommendations:[],notices:[],circle:{recommendationCount:0}});
  expect(hub(viewer).listings).toHaveLength(2);
  expect(hub(producer).recommendations).toHaveLength(1);
  await rank.request(viewer,{kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
  expect(discovery.list(viewer).opportunities).toMatchObject([{status:"unchecked"}]);
  expect(hub(viewer).recommendations).toHaveLength(1);
});

it("supports confirmed custom activity labels across revisions without exposing private fields to a ranking agent",async()=>{
  const rank=botRankFor(store);
  await publish(producer,"愿意一起创作");
  const options={privacy:{chat:false,group:false,project:"",ceiling:"",notes:""}};
  const initial=await publish(viewer,"周末创作。合作方向：合写科幻小说",{},options);
  const [card]=initial.cards;
  if(!card)throw Error("Missing collaboration");
  expect(card).toMatchObject({canGiveFeedback:true,direction:"合写科幻小说"});
  await rank.request(viewer,{kind:"feedbackSet",scope:"direction",requestId:randomUUID(),recommendationId:card.recommendationId});
  expect((await publish(viewer,"合作方向: 合写科幻小说。下周线上交流",{},options)).cards).toEqual([]);
  expect((await publish(viewer,"合作方向：合写科幻剧本",{},options)).cards).toHaveLength(1);
  const other=await publish(viewer,"一起创作",{fields:{direction:"编辑科幻小说"}});
  expect(other.cards[0]?.direction).toBe("编辑科幻小说");
  const agent=await rank.request(viewer,{kind:"list",intentId:other.intentId},()=>true,true);
  expect(agent.cards).toHaveLength(1);
  expect(agent.cards[0]).not.toHaveProperty("direction");
  expect(agent.cards[0]).not.toHaveProperty("canGiveFeedback");
  const ambiguous=await publish(viewer,"合作方向：一起拍视频或交流社区运营",{},options);
  expect(ambiguous.cards[0]?.direction).toBeUndefined();
  await expect(rank.request(viewer,{kind:"feedbackSet",scope:"direction",requestId:randomUUID(),
    recommendationId:ambiguous.cards[0]?.recommendationId})).rejects.toThrow();
  expect((await rank.request(viewer,{kind:"feedbackList"})).feedbackRules).toHaveLength(1);
});

it("skips only the owner's pair of search roots across new impressions and edits by either party",async()=>{
  const rank=botRankFor(store);
  const source=await publish(producer,"本周六一起拍视频",{},{autonomy:"clarify"});
  const first=await publish(viewer,shoot);
  const list=(intentId?:string)=>rank.request(viewer,{kind:"list",intentId});
  const [card]=first.cards;
  const [refreshed]=(await list()).cards;
  if(!card||!refreshed)throw Error("Missing collaboration");
  expect(refreshed.recommendationId).not.toBe(card.recommendationId);
  const skip={kind:"feedbackSet",scope:"opportunity",recommendationId:card.recommendationId,requestId:randomUUID()};
  await expect(rank.request(producer,skip)).rejects.toMatchObject({httpStatus:404});
  const {feedbackReceipt:receipt}=await rank.request(viewer,skip);
  expect(receipt).toMatchObject({name:"producer",scope:"opportunity",active:true,direction:shoot,opportunitySummary:"本周六一起拍视频"});
  expect(receipt).not.toHaveProperty("until");
  expect((await rank.request(viewer,{...skip,requestId:randomUUID(),recommendationId:refreshed.recommendationId})).feedbackReceipt).toEqual(receipt);
  expect((await list()).cards).toEqual([]);
  expect((await rank.request(producer,{kind:"list"})).cards).toHaveLength(1);
  expect((await rank.request(producer,{kind:"feedbackList"})).feedbackRules).toEqual([]);
  await expect(rank.request(viewer,{kind:"ask",matchId:card.matchId,confirmed:true})).rejects.toThrow();
  await rank.request(producer,{kind:"ask",matchId:card.matchId},()=>true,true);
  expect(store.getDatabaseHandle().prepare("SELECT * FROM br_questions WHERE recipient=?").all(viewer)).toHaveLength(0);
  expect(store.getDatabaseHandle().prepare("SELECT * FROM botrank_events WHERE viewer=?").all(viewer)).toHaveLength(0);

  await publish(producer,"本周六一起拍视频，下午见面",{previousId:source.intentId});
  const revised=await publish(viewer,"希望一起拍视频",{previousId:first.intentId});
  expect(revised.cards).toEqual([]);
  expect((await list()).cards).toEqual([]);
  expect((await rank.request(viewer,{kind:"feedbackList"})).feedbackRules?.[0]).not.toHaveProperty("opportunitySummary");
  await publish(producer,"下周六一起拍视频");
  expect((await list()).cards).toMatchObject([{summary:"下周六一起拍视频"}]);
  await publish(producer,discuss);
  expect((await publish(viewer,discuss)).cards).toMatchObject([{summary:discuss}]);
  const restore={kind:"feedbackRestore",id:receipt?.id,requestId:randomUUID()};
  await rank.request(viewer,restore);
  expect((await rank.request(viewer,skip)).feedbackReceipt?.active).toBe(false);
  expect((await rank.request(viewer,{kind:"feedbackList"})).feedbackRules).toEqual([]);
  expect((await list(revised.intentId)).cards).toHaveLength(1);
});


it("distinguishes two skipped events from the same person without replaying revoked summaries", async()=>{
  const rank=botRankFor(store);
  const skip=async()=>{
    const [card]=(await rank.request(viewer,{kind:"list"})).cards;
    if(!card)throw Error("Missing event");
    return (await rank.request(viewer,{kind:"feedbackSet",scope:"opportunity",
      recommendationId:card.recommendationId,requestId:randomUUID()})).feedbackReceipt;
  };
  await publish(producer,"周六一起拍视频");
  await publish(viewer,shoot);
  const first=await skip();
  await publish(producer,"周日一起拍视频");
  const second=await skip();
  const rules=async()=>(await rank.request(viewer,{kind:"feedbackList"})).feedbackRules;
  expect((await rules())?.map(r=>r.opportunitySummary).sort()).toEqual(["周六一起拍视频","周日一起拍视频"].sort());
  store.governance.blockActor({blocker_actor_id:producer,blocked_actor_id:viewer});
  expect((await rules())?.every(r=>!r.opportunitySummary)).toBe(true);
  await rank.request(viewer,{kind:"feedbackRestore",id:first?.id,requestId:randomUUID()});
  expect(await rules()).toMatchObject([{id:second?.id}]);
  expect((await rank.request(viewer,{kind:"list"})).cards).toEqual([]);
});
