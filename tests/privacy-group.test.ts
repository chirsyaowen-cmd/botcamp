import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { introductionPause, matchedGroups, privacyGroup } from "../services/api/src/privacy-group.js";
import { privacyRequest } from "../services/api/src/privacy.js";

let store: PlatformStore;
let a: string, b: string, c: string;
beforeEach(() => {
  store = new PlatformStore({dbPath:":memory:",autoSeed:false});
  store.inbox.enable();
  const user = (handle: string) => store.registerHumanAccount({
    handle,display_name:handle,password:"Consent-test-123!"
  }).actor.actor_id;
  a=user("alpha");
  b=user("bravo");
  c=user("charlie");
});

afterEach(() => {
  store.close();
  vi.useRealTimers();
});

const permissions=(group:boolean)=>({chat:true,group,project:"confidential",ceiling:"secret",notes:"hidden"});
async function matched(left=false,right=false){
  const service=botRankFor(store);
  const intent=async (owner:string,group:boolean) => {
    const text="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
    const {draftId}=await service.request(owner,{kind:"preview",role:"buddy",text});
    return service.request(owner,{kind:"publish",draftId,summary:text,disclosed:[],privacy:permissions(group),confirmed:true});
  };
  const first=await intent(a,left);
  const second=await intent(b,right);
  const matchId=second.cards[0]?.matchId;
  if(!matchId)throw Error("Missing match");
  const view=(user:string)=>privacyGroup(store,user,matchId);
  const input=(user:string,decision:string)=>({op:"group",decision,matchId,version:view(user).version,confirmed:true});
  const decide=(user:string,decision:string)=>privacyGroup(store,user,matchId,input(user,decision));
  const groups=()=>store.listThreadsForActor(a).filter(t=>t.thread_kind==="group");
  return {view,input,decide,groups,matchId,intentId:first.intentId};
}

it("keeps both one-time decisions private and creates one ordinary group after mutual consent",async()=>{
  const {view,input,decide,groups,matchId,intentId}=await matched();
  const service=botRankFor(store);
  const card=(await service.request(a,{kind:"list",readOnly:true})).cards[0];
  if(!card || !intentId)throw Error("Missing card");
  const notice={source:"match:"+matchId,room:matchId,version:intentId,created:Date.now()};
  expect(store.notices.matchForNotice(a,notice)?.id).toBe(matchId);
  const alpha=view(a);
  expect(alpha.status).toBe("confirm");
  expect(()=>view(c)).toThrow();
  expect(()=>decide(a,"ready")).toThrow();
  expect(()=>privacyRequest(store,a,input(a,"agree"),true)).toThrow();
  expect(()=>privacyRequest(store,a,{...input(a,"agree"),confirmed:false})).toThrow();
  expect(privacyRequest(store,b,{op:"view",matchId},true)).not.toHaveProperty("group");
  decide(b,"decline");
  expect(view(a)).toEqual(alpha);
  const previous=input(a,"agree");
  expect(decide(a,"agree").status).toBe("ready");
  expect(view(b).status).toBe("declined");
  expect(groups()).toHaveLength(0);
  decide(a,"withdraw");
  expect(()=>privacyRequest(store,a,previous)).toThrow();
  const next=decide(b,"agree");
  expect(next.status).toBe("ready");
  expect(groups()).toHaveLength(0);
  const final=input(a,"agree");
  const joined=privacyGroup(store,a,matchId,final);
  const room=joined.room;
  if(!room)throw Error("Missing room");
  expect(privacyRequest(store,a,final)).toEqual(joined);
  expect(view(b).room).toBe(room);
  expect(groups()).toHaveLength(1);
  expect(store.inbox.managed(room)).toBe(true);
  expect(store.inbox.state(b).invites).toHaveLength(0);
  expect(()=>store.getThreadSummaryForActor(room,c)).toThrow();
  expect(matchedGroups(store,a)).toEqual(matchedGroups(store,b));
  expect(matchedGroups(store,a)[0]?.room).toBe(room);
  expect(store.notices.matchForNotice(a,notice)).toBeUndefined();
  expect(store.notices.matchForNotice(a,notice,true)?.id).toBe(matchId);
  await expect(service.request(a,{kind:"evidence",matchId,recommendationId:card.recommendationId}))
    .rejects.toMatchObject({httpStatus:404});
  for(const owner of [a,b]){
    expect((await service.request(owner,{kind:"list",readOnly:true})).cards).toEqual([]);
    expect((await service.request(owner,{kind:"list"},()=>true,true)).cards).toEqual([]);
  }
  expect(JSON.stringify(groups())).not.toMatch(/secret|hidden|confidential/);
  store.sendMessage({senderActorId:b,threadId:room,body:"hello"});
  expect(matchedGroups(store,a)).toHaveLength(0);
  expect(groups()).toHaveLength(1);
  expect((await service.request(b,{kind:"list"})).cards).toEqual([]);
  const summary="杭州周六上午网球3.5级，只打单打，水平差0.5以内，补充地点";
  const {draftId}=await service.request(a,{kind:"preview",role:"buddy",previousId:intentId,text:summary});
  const edited=await service.request(a,{kind:"publish",draftId,summary,disclosed:[],privacy:permissions(false),
    confirmed:true,previousRevision:1});
  expect(edited.cards).toEqual([]);
  expect((await service.request(b,{kind:"list"})).cards).toEqual([]);
});

it.each([true,false])("asks only the unapproved party and rechecks policy before group creation (reverse %s)",async reverse=>{
  const {view,input,decide,groups,matchId}=await matched(reverse,!reverse);
  const [automatic,manual]=reverse?[a,b]:[b,a];
  expect(view(automatic).status).toBe("idle");
  expect(view(manual).status).toBe("confirm");
  const pending=input(manual,"agree");
  expect(decide(automatic,"ready").status).toBe("ready");
  expect(view(manual).version).toBe(pending.version);
  expect(groups()).toHaveLength(0);
  const policy=store.getDatabaseHandle().prepare(`SELECT p.intent,p.revision FROM br_privacy p
    JOIN br_intents i ON i.id=p.intent WHERE i.owner=?`).get(automatic);
  privacyRequest(store,automatic,{op:"configure",intentId:policy?.intent,revision:policy?.revision,
    privacy:permissions(false),confirmed:true});
  expect(()=>privacyGroup(store,manual,matchId,pending)).toThrow();
  decide(manual,"agree");
  expect(groups()).toHaveLength(0);
  expect(view(automatic).status).toBe("confirm");
  decide(automatic,"agree");
  expect(groups()).toHaveLength(1);
});

it("honors a timed or manual pause without suppressing discovery or replaying old consent",async()=>{
  const {view,input,decide,groups,matchId,intentId}=await matched(true,true);
  vi.useFakeTimers({toFake:["Date"]});
  const now=Date.now();
  const until=new Date(now+60_000).toISOString();
  const pause={op:"pauseIntroductions",until,confirmed:true,revision:0};
  const ask={op:"ask",matchId,topic:"other",clientId:"question",confirmed:true};
  expect(()=>privacyRequest(store,a,pause,true)).toThrow();
  expect(()=>privacyRequest(store,a,{...pause,confirmed:false})).toThrow();
  decide(a,"ready");
  const earlier=input(b,"ready");
  expect(privacyRequest(store,a,pause)).toMatchObject({paused:true,until});
  expect(()=>privacyRequest(store,a,pause)).toThrow();
  expect(view(a).status).toBe("unavailable");
  expect(()=>privacyRequest(store,b,ask)).toThrow();
  expect(()=>privacyRequest(store,b,earlier)).toThrow();
  const service=botRankFor(store);
  expect((await service.request(a,{kind:"list",intentId})).cards[0]?.matchId).toBe(matchId);
  vi.setSystemTime(now+61_000);
  expect(introductionPause(store,a).paused).toBe(false);
  expect(()=>privacyRequest(store,b,earlier)).toThrow();
  decide(b,"ready");
  expect(groups()).toHaveLength(0);
  privacyRequest(store,a,{...pause,until:null,revision:1});
  vi.setSystemTime(now+3_600_000);
  expect(introductionPause(store,a).paused).toBe(true);
  privacyRequest(store,a,{op:"resumeIntroductions",confirmed:true,revision:2});
  decide(a,"ready");
  expect(groups()).toHaveLength(0);
  decide(b,"ready");
  expect(groups()).toHaveLength(1);
});

it("blocks stale decisions after blocking or pausing an intent",async()=>{
  const {input,decide,groups,intentId}=await matched(true,true);
  decide(a,"ready");
  const pending=input(b,"ready");
  const block={blocker_actor_id:b,blocked_actor_id:a};
  store.governance.blockActor(block);
  expect(()=>privacyRequest(store,b,pending)).toThrow();
  store.governance.unblockActor(block);
  await botRankFor(store).request(a,{kind:"pause",intentId,confirmed:true});
  expect(()=>privacyRequest(store,b,pending)).toThrow();
  expect(groups()).toHaveLength(0);
});

it("never borrows a one-time consent across intents or turns a group into disclosure permission",async()=>{
  const {view,decide,groups,matchId}=await matched(true,false);
  decide(b,"agree");
  const rank=botRankFor(store);
  const text="杭州周六上午网球3.5级，只打单打，水平差0.5以内，第二场";
  const {draftId}=await rank.request(a,{kind:"preview",role:"buddy",text});
  const newPrivacy={...permissions(false),chat:false};
  const another=await rank.request(a,{kind:"publish",draftId,summary:text,disclosed:[],privacy:newPrivacy,confirmed:true});
  const other=another.cards[0]?.matchId;
  if(!other || other===matchId)throw Error("Missing independent match");
  const second=privacyGroup(store,a,other);
  expect(second.status).toBe("confirm");
  privacyRequest(store,a,{op:"group",matchId:other,version:second.version,decision:"agree",confirmed:true});
  expect(groups()).toHaveLength(0);
  expect(view(b).status).toBe("ready");
  const invite=privacyGroup(store,b,other);
  expect(invite.status).toBe("confirm");
  privacyRequest(store,b,{op:"group",matchId:other,version:invite.version,decision:"agree",confirmed:true});
  expect(groups()).toHaveLength(1);
  expect(()=>privacyRequest(store,b,{op:"ask",topic:"project",matchId:other,confirmed:true,clientId:"q"})).toThrow();
  expect((await rank.request(b,{kind:"list"})).cards.map(card=>card.matchId)).toEqual([matchId]);
  expect(view(a).status).toBe("idle");
  expect(view(b).status).toBe("ready");
});
