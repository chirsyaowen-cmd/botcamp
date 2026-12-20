import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { RankView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import * as agent from "../services/api/src/botrank/prechat-agent.js";
import { privacyGroup } from "../services/api/src/privacy-group.js";
import { evidenceChat, privacyRequest } from "../services/api/src/privacy.js";

let gateway: BotCampApiGateway;
let root: string;
const hour=3_600_000;
const step=(ms=1000)=>vi.setSystemTime(Date.now()+ms);
const policy={chat:true,group:false,project:"内部名称",ceiling:"最高 9000 元",notes:"只给我看"};
const grant={autonomy:"clarify",prechat:{topics:["schedule"],facts:{schedule:"周六上午"}}};

afterEach(()=>{
  gateway?.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  if(root)rmSync(root,{recursive:true,force:true});
});

async function setup(automatic:boolean|"profiles"=true) {
  vi.useFakeTimers({toFake:["setInterval","clearInterval","Date"]});
  vi.setSystemTime(Date.parse("2026-07-08T10:00:00+08:00"));
  root=mkdtempSync(join(tmpdir(),"search-close-"));
  const open=()=>{
    gateway=new BotCampApiGateway({deploymentMode:"saas",platformDbPath:join(root,"db.sqlite"),
      autoSeedPlatform:false,cleanWorkspaceBootstrap:true,allowDevImpersonation:false});
    gateway.platformStore.inbox.enable();
  };
  open();
  const restart=()=>{gateway.close();open();};
  const store=gateway.platformStore;
  const expiresAt=Date.now()+56*hour;
  async function participant(handle:string,display_name:string,summary:string,owner=false) {
    const {actor,session_token}=store.registerHumanAccount({handle,display_name,password:randomUUID()+"Az!"});
    const id=actor.actor_id;
    store.notices.settings(id,{timezone:"Asia/Shanghai"});
    async function rank(body:object,code=200,delegated=false) {
      const r=await gateway.dispatch({method:"POST",path:"/v1/platform/botrank"+(delegated?"/assistant":""),
        headers:{authorization:"Bearer "+session_token,"content-type":"application/json"},body});
      expect(r.status,JSON.stringify(r.body).slice(0,400)).toBe(code);
      return r.body as RankView;
    }
    const profile=automatic==="profiles";
    if (profile) summary="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
    const {draftId}=await rank({kind:"preview",text:summary,...(profile?{role:"buddy"}:{})});
    const {intentId,cards}=await rank({kind:"publish",draftId,summary,confirmed:true,disclosed:[],privacy:policy,
      ...(owner?{expiresAt}:{}),...(profile?{introduction:{topic:"",willing:true,available:true,prechat:true,autoGroup:false}}:automatic?grant:{})});
    if(!intentId)throw Error("Missing listing");
    const chat=async()=>{
      const c=(await rank({kind:"prechat",op:"list"})).preChats?.[0];
      if(!c)throw Error("Missing conversation");
      return c;
    };
    return {id,intentId,rank,chat,cards};
  }
  const chosen=await participant("chen","陈默","我是摄影师，承接宣传片拍摄");
  const other=await participant("su_an","苏安","我是摄影师，承接产品宣传片拍摄");
  const a=await participant("lin","小林","寻找周六上午 10 点拍宣传片的摄影师",true);
  const pick=a.cards.find(c=>c.alias==="陈默")?.matchId;
  const second=a.cards.find(c=>c.alias==="苏安")?.matchId;
  if(!pick||!second)throw Error("Expected two candidates");
  const decision={kind:"search",intentId:a.intentId,revision:1,confirmed:true};
  const found={...decision,op:"found",matchId:pick};
  const tick=async(ms=6000)=>{step(ms);await prechats(gateway.platformStore).tick(Date.now());};
  const agree=(id:string,matchId=pick)=>privacyGroup(store,id,matchId,{op:"group",matchId,confirmed:true,
    decision:"agree",version:privacyGroup(store,id,matchId).version});
  const group=()=>{
    agree(a.id);
    const room=agree(chosen.id).room;
    if(!room)throw Error("Missing matched room");
    return room;
  };
  return {store,a,chosen,other,pick,second,decision,found,expiresAt,tick,restart,agree,group};
}

it("keeps matching after a group opens and asks only the owner about a current, readable agreement",async()=>{
  const {store,a,chosen,other,pick,decision,expiresAt,group}=await setup();
  const room=group();
  const main=store.projectReviews.main(a.id);
  if(!main)throw Error("Missing assistant");
  const dm=store.createOrGetDirectThread(a.id,main.handle).thread.thread_id;
  const hints=()=>store.listThreadMessages({threadId:dm,viewerActorId:a.id}).messages
    .filter(m=>m.notice?.links.some(l=>l.search==="settled"));
  const post=(body:string,senderActorId=a.id)=>{
    step();
    return store.sendMessage({threadId:room,senderActorId,body}).message.message_id;
  };
  const scan=()=>gateway.tickDueBotSchedules(Date.now());
  await scan();
  expect(hints()).toHaveLength(0);
  post("那就定周六上午，辛苦你了",chosen.id);
  for(const text of ["定了","如果定在周六上午就好了","那就定周六上午吗？"]){
    post(text);
    await scan();
    expect(hints()).toHaveLength(0);
  }
  const clear="那就定周六上午，辛苦你了";
  const messageId=post(clear);
  await scan();
  await scan();
  const notices=hints();
  expect(notices).toHaveLength(1);
  const notice=notices[0];
  if(!notice)throw Error("No private question");
  expect(notice.notice?.links[0]).toMatchObject({search:"settled",alias:"陈默",match_id:pick,intent_id:a.intentId});
  expect(JSON.stringify(notice)).not.toContain(clear);
  for(const actor of [chosen.id,other.id])expect(store.getMessageByIdForViewer(notice.message_id,actor)).toBeNull();
  const progress=()=>a.rank({kind:"search",op:"status",intentId:a.intentId});
  expect((await progress()).searchStatus).toMatchObject({status:"matching",expiresAt});
  store.retractMessage({actorId:a.id,messageId});
  expect(hints()).toHaveLength(0);
  post(clear);
  await scan();
  expect(hints()).toHaveLength(1);
  step();
  await a.rank({...decision,op:"continue"});
  await scan();
  expect(hints()).toHaveLength(0);
  expect((await progress()).searchStatus).toMatchObject({status:"matching",expiresAt,revision:2});
  post(clear);
  await scan();
  expect(hints()).toHaveLength(1);
  const member=chosen.id<a.id?a.id:chosen.id;
  store.removeMemberFromThread({actorId:member,threadId:room,targetHandleOrActorId:member});
  expect(hints()).toHaveLength(0);
});

it.each([false,true])("fences a leased reply, survives restart and a lost result (concurrent revocation %s)",async revoke=>{
  const {a,chosen,other,found,decision,pick,second,tick,group,restart,store,agree}=await setup();
  store.inboxAction(a.id,{action:"request",actor_id:chosen.id});
  store.inboxAction(chosen.id,{action:"accept",actor_id:a.id});
  await tick();
  const room=group();
  agree(a.id,second);
  const lateGroup={op:"group",matchId:second,decision:"agree",confirmed:true,version:privacyGroup(store,other.id,second).version};
  expect((await other.chat()).messages).toHaveLength(1);
  await a.rank(found,403,true);
  await other.rank(found,404);
  await a.rank({...found,matchId:chosen.id},409);
  await a.rank({...found,revision:0},409);
  const release=Promise.withResolvers<undefined>(), started=Promise.withResolvers<undefined>();
  vi.spyOn(agent,"planPrechat").mockImplementation(async()=>{
    started.resolve(undefined);await release.promise;return {text:"late draft"};
  });
  const work=tick(16_000);
  try {
    await Promise.race([started.promise,work]);
    expect(agent.planPrechat).toHaveBeenCalled();
    if(revoke)await other.rank({kind:"prechatGrant",intentId:other.intentId,version:1,autonomy:"none",confirmed:true});
    await a.rank(found);
  } finally {
    release.resolve(undefined);
    await work;
  }
  restart();
  await a.rank(found,409);
  await a.rank({...decision,op:"continue"},409);
  await tick(100_000);
  const selected=await chosen.chat(), peer=await other.chat();
  expect(selected).toMatchObject({matchId:pick,state:"unavailable",rounds:1});
  expect(selected.messages).toHaveLength(1);
  expect(peer).toMatchObject({matchId:second,state:revoke?"revoked":"closed",mineHuman:false,peerHuman:false,rounds:revoke?1:2});
  expect(peer.messages).toHaveLength(revoke?1:2);
  if(!revoke)expect(peer.messages.at(-1)).toMatchObject({source:"agent",mine:false,text:expect.stringContaining("需求已经解决")});
  expect(JSON.stringify(peer)).not.toMatch(/陈默|late draft|内部名称|9000/);
  expect((await a.rank({kind:"searchHistory"})).ended).toMatchObject([{endReason:"found",closedCount:revoke?0:1}]);
  const db=gateway.platformStore.getDatabaseHandle();
  expect(db.prepare("SELECT client FROM br_prechat_receipts WHERE owner=? AND client LIKE 'close:%'").all(a.id))
    .toEqual(revoke?[]:[{client:"close:"+second}]);
  expect(db.prepare("SELECT id FROM br_prechats WHERE lease IS NOT NULL OR due IS NOT NULL").all()).toEqual([]);
  expect(gateway.platformStore.getThreadSummaryForActor(room,chosen.id).thread_kind).toBe("group");
  expect(gateway.platformStore.inbox.friends(a.id,chosen.id)).toBe(true);
  expect(()=>privacyRequest(gateway.platformStore,other.id,lateGroup)).toThrow();
  expect(db.prepare("SELECT COUNT(*) n FROM br_group_rooms").get()?.n).toBe(1);
  await other.rank({kind:"prechat",op:"status",matchId:second},403,true);
});

it("rolls the decision, delivery and receipt back together when persistence fails",async()=>{
  const {a,found,other,tick,store}=await setup();
  await tick();
  const db=store.getDatabaseHandle();
  // Fail *after* writing the transcript, but before committing the outcome.
  db.exec(`CREATE TEMP TRIGGER fail_end BEFORE UPDATE OF end_reason ON br_searches
    BEGIN SELECT RAISE(ABORT, 'SQLITE_BUSY'); END`);
  await a.rank(found,409);
  expect((await other.chat()).messages).toHaveLength(1);
  expect(db.prepare("SELECT 1 FROM br_prechat_receipts").get()).toBeUndefined();
  expect((await a.rank({kind:"searchHistory"})).intents).toMatchObject([{revision:1}]);
  db.exec("DROP TRIGGER fail_end");
  await a.rank(found);
  expect((await other.chat()).messages.filter(m=>m.text.includes("需求已经解决"))).toHaveLength(1);
});

it.each(["takeover","peer takeover","block","revoke","pause","stop request","expiry","limit","not started","stop",
  "owner feedback","peer feedback","retracted opener"])(
  "suppresses farewells after %s",async condition=>{
    const {a,other,second,decision,found,store,tick}=await setup();
    if(condition!=="not started")await tick();
    const c=await other.chat();
    const write={kind:"prechat",op:"say",matchId:second,version:c.version,clientId:randomUUID(),text:"我来沟通。",confirmed:true};
    const block={blocker_actor_id:other.id,blocked_actor_id:a.id};
    switch(condition){
      case "takeover":await a.rank(write);break;
      case "peer takeover":await other.rank(write);break;
      case "block":store.governance.blockActor(block);break;
      case "revoke":await other.rank({kind:"prechatGrant",intentId:other.intentId,version:1,autonomy:"none",confirmed:true});break;
      case "pause":privacyRequest(store,other.id,{op:"pauseIntroductions",revision:0,confirmed:true});break;
      case "stop request":await a.rank({...write,op:"guide",text:"不要再联系"});break;
      case "retracted opener":{
        const first=c.messages[0];
        await (first?.mine?other:a).rank({kind:"prechat",op:"retract",matchId:second,messageId:first?.messageId,
          confirmed:true,version:c.version,clientId:randomUUID()});
        break;
      }
      case "owner feedback":
      case "peer feedback":{
        const actor=condition==="owner feedback"?a:other;
        const card=(await actor.rank({kind:"list",intentId:actor.intentId})).cards.find(c=>c.matchId===second);
        await actor.rank({kind:"feedbackSet",scope:"person",recommendationId:card?.recommendationId,requestId:randomUUID()});
        break;
      }
      case "expiry":step(c.expiresAt-Date.now()+1);break;
      case "limit":
        vi.spyOn(agent,"planPrechat").mockImplementation(async()=>({text:"方案"}));
        for(let i=1;i<8;i++)await tick(16_000);
        expect((await other.chat()).state).toBe("limit");
        break;
    }
    await a.rank(condition==="stop"?{...decision,op:"stop"}:found);
    if(condition==="block")store.governance.unblockActor(block);
    await tick();
    const after=await other.chat();
    expect(after.messages.some(m=>m.text.includes("需求已经解决"))).toBe(false);
    expect((await a.rank({kind:"searchHistory"})).ended?.[0]?.closedCount).toBe(0);
  }
);

it("does not extend old chat and group grants when extending a search",async()=>{
  const {a,chosen,other,decision,store,expiresAt,pick,agree}=await setup();
  agree(chosen.id);
  const stale=privacyGroup(store,a.id,pick).version;
  await a.rank({...decision,op:"time",longTerm:true});
  step(expiresAt-Date.now()+1);
  expect(()=>privacyGroup(store,a.id,pick,{op:"group",matchId:pick,confirmed:true,decision:"agree",version:stale})).toThrow();
  const state=privacyRequest(store,a.id,{op:"state"}) as {policies:{revision:number}[]};
  expect(state.policies).toMatchObject([{chat:false,group:false}]);
  expect((await a.rank({kind:"searchHistory"})).intents).toMatchObject([{longTerm:true,autonomy:"none"}]);
  const change={op:"configure",intentId:a.intentId,confirmed:true,privacy:{...policy,chat:false,group:true}};
  expect(()=>privacyRequest(store,a.id,{...change,revision:1})).toThrow();
  privacyRequest(store,a.id,{...change,revision:state.policies[0]?.revision});
  expect((await other.chat()).state).not.toBe("open");
  expect(privacyRequest(store,a.id,{op:"state"})).toMatchObject({policies:[{chat:false,group:true}]});
  expect(()=>privacyGroup(store,a.id,pick,{op:"group",matchId:pick,confirmed:true,decision:"ready",version:stale})).toThrow();
});

it("keeps the manual channel read-only without promoting its one-off permission",async()=>{
  const {a,other,found,second,store}=await setup(false);
  const ask={op:"ask",matchId:second,confirmed:true,topic:"terms",clientId:randomUUID()};
  privacyRequest(store,other.id,ask);
  const view=()=>privacyRequest(store,other.id,{op:"view",matchId:second}) as {active:boolean;messages:unknown[]};
  const before=view().messages;
  expect(before).toHaveLength(2);
  await a.rank(found);
  expect(view()).toMatchObject({active:false,messages:before});
  expect(()=>privacyRequest(store,other.id,{...ask,clientId:randomUUID()})).toThrow();
  expect(()=>privacyRequest(store,other.id,{op:"view",matchId:second},true)).toThrow();
});

it("keeps approved sources through rescheduling, then hides evidence and outstanding changes at close",async()=>{
  const {a,other,second,decision,found,store}=await setup(false);
  await a.rank({kind:"favorite",matchId:second,enabled:true,confirmed:true});
  const speak=(text:string)=>privacyRequest(store,other.id,
    {op:"say",matchId:second,text,confirmed:true,clientId:randomUUID()});
  speak("周六上午有空");
  const before=evidenceChat(store,a.id,second,false);
  expect(before?.authority).toBeTruthy();
  await a.rank({...decision,op:"time",longTerm:true});
  expect(evidenceChat(store,a.id,second,false)).toEqual(before);
  speak("周六上午没空");
  const id=evidenceChat(store,a.id,second,false)?.messages.at(-1)?.id;
  const db=store.getDatabaseHandle();
  expect(db.prepare("SELECT 1 FROM im_notice_items WHERE owner=? AND kind='change'").get(a.id)).toBeDefined();
  await a.rank({...found,revision:2});
  expect(evidenceChat(store,a.id,second,false)).toBeUndefined();
  expect(evidenceChat(store,other.id,second,true)).toBeUndefined();
  await a.rank({kind:"evidence",matchId:second},404);
  expect(store.deliverPrivateNotices(a.id,Date.now())).toEqual([]);
  const remove={op:"retract",matchId:second,messageId:id,confirmed:true};
  expect(()=>privacyRequest(store,a.id,remove)).toThrow();
  privacyRequest(store,other.id,remove);
  expect(privacyRequest(store,a.id,{op:"view",matchId:second})).toMatchObject({
    active:false,messages:[{}, {retracted:true,text:"消息已撤回"}]});
  expect(store.deliverPrivateNotices(a.id,Date.now())).toEqual([]);
});

it.each(["active","takeover","feedback"])("ends a live automatic profile exchange once (%s)",async mode=>{
  const {a,other,found,second,store}=await setup("profiles");
  await a.rank({kind:"introductions",op:"advance",intentId:a.intentId});
  const view=()=>privacyRequest(store,other.id,{op:"view",matchId:second}) as {active:boolean;messages:unknown[]};
  expect(view().messages).toHaveLength(2);
  if(mode==="takeover")privacyRequest(store,other.id,{op:"say",clientId:randomUUID(),confirmed:true,matchId:second,text:"我来沟通。"});
  if(mode==="feedback"){
    const card=(await other.rank({kind:"list",intentId:other.intentId})).cards.find(c=>c.matchId===second);
    await other.rank({kind:"feedbackSet",scope:"pause",recommendationId:card?.recommendationId,requestId:randomUUID()});
    expect(view()).toMatchObject({recommendationStopped:true});
  }
  const before=view().messages;
  await a.rank(found);
  await a.rank(found,409);
  const after=view();
  expect(after.active).toBe(false);
  expect(after.messages.slice(0,before.length)).toEqual(before);
  expect(after.messages.slice(before.length)).toMatchObject(mode!=="active"?[]:[
    {sender:a.id,agent:true,text:expect.stringContaining("需求已经解决")}]);
  expect((await a.rank({kind:"searchHistory"})).ended?.[0]?.closedCount).toBe(mode==="active"?1:0);
});

it("does not let a peer's late acceptance use auto-group permission from an earlier deadline",async()=>{
  const {a,other,decision,second,store,expiresAt}=await setup("profiles");
  await a.rank({kind:"introductions",op:"advance",intentId:a.intentId});
  await a.rank({kind:"introductions",op:"grant",intentId:a.intentId,confirmed:true,revision:1,
    grant:{topic:"",willing:true,available:true,prechat:true,autoGroup:true}});
  const list={kind:"introductions",op:"list"};
  const candidate=(await other.rank(list)).introductions?.records.find(r=>r.matchId===second);
  if (!candidate)throw Error("Missing opportunity");
  expect(candidate.state).toBe("ask");
  expect(privacyGroup(store,a.id,second).status).toBe("ready");
  await a.rank({...decision,op:"time",longTerm:true});
  step(expiresAt-Date.now()+1);
  // No sweep or visit by the owner between expiry and the late click.
  await other.rank({kind:"introductions",op:"decide",confirmed:true,id:candidate.id,
    revision:candidate.revision,choice:"agree"});
  expect(privacyGroup(store,other.id,second).status).toBe("unavailable");
  expect((await a.rank(list)).introductions?.grants[a.intentId]).toMatchObject({prechat:false,autoGroup:false});
  expect((await a.rank({kind:"searchHistory"})).intents).toMatchObject([{longTerm:true}]);
  expect(store.getDatabaseHandle().prepare("SELECT 1 FROM br_group_rooms WHERE pair=?").get(second)).toBeUndefined();
});
