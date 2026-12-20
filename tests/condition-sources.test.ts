import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { automaticConditions, currentConditions, statementConditions, summaryConditions } from "../services/api/src/botrank/condition-sources.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { watchState } from "../services/api/src/botrank/watch.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { evidenceChat, privacyRequest } from "../services/api/src/privacy.js";

let store: PlatformStore;
let owner: string, peer: string, outsider: string;
const privacy = {chat:true, group:false, ceiling:"unshared", notes:"unshared", project:"unshared"};
beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(Date.parse("2026-07-10T08:00:00+08:00"));
  store = new PlatformStore({dbPath:":memory:",autoSeed:false});
  store.inbox.enable();
  const register = (handle:string) => store.registerHumanAccount({
    handle,display_name:"Same name",password:randomUUID()+"aA!"
  }).actor.actor_id;
  owner=register("first_account");
  peer=register("second_account");
  outsider=register("different_account");
});

afterEach(() => {
  store.close();
  vi.useRealTimers();
});

async function setup(legacy=false) {
  const rank=botRankFor(store);
  async function publish(actor:string) {
    const text="杭州周六上午有空，网球3.5级，只打单打，水平差0.5以内";
    const {draftId}=await rank.request(actor,{kind:"preview",domain:"sport",role:"buddy",text});
    return rank.request(actor,{kind:"publish",draftId,alias:"Alias",summary:text,disclosed:[],confirmed:true,
      ...(legacy ? {} : {privacy})});
  }
  const {intentId}=await publish(peer);
  const matchId=(await publish(owner)).cards[0]?.matchId;
  if (!matchId || !intentId) throw Error("Missing match");
  const act=(actor:string,options:object,agent=false) =>
    privacyRequest(store,actor,{matchId,clientId:randomUUID(),confirmed:true,...options},agent);
  const read=(actor=owner,agent=false) => currentConditions(store,actor,matchId,agent);
  const transcript=(actor=owner) => evidenceChat(store,actor,matchId,false);
  const watch=() => watchState(store,owner,matchId);
  return {rank,matchId,intentId,act,read,transcript,watch};
}

it("retains the exact peer message and rejects replays, stale writes and cross-actor withdrawals",async()=>{
  const {act,matchId,read,transcript,watch}=await setup();
  const ask={op:"ask",topic:"terms",clientId:randomUUID()};
  act(owner,{op:"view"});
  expect(read()).toEqual([]);
  expect(watch().delegated).toBe(false);
  act(owner,ask);
  expect(watch().delegated).toBe(false);
  expect(()=>act(owner,{...ask,delegate:true})).toThrow();
  const reply=read()[0];
  expect(reply).toMatchObject({kind:"prechat",speaker:"agent",key:"schedule",label:"周六上午有空",confirmed:true});
  expect(transcript()?.messages.find(m=>m.id===reply?.messageId)).toMatchObject({sender:peer,agent:true,text:reply?.text});
  expect(read(outsider)).toEqual([]);
  const v=transcript()?.version;
  const first={op:"say",text:"我确认周六上午有空。",expectedVersion:v,clientId:randomUUID()};
  act(peer,first);
  expect(read()).toMatchObject([{speaker:"human",text:first.text,label:"周六上午有空"}]);
  expect(read()[0]?.messageId).not.toBe(reply?.messageId);
  expect(read(owner,true)).toEqual(read());
  act(peer,{op:"say",text:"报价 200 元"});
  expect(read()).toHaveLength(2);
  act(peer,{op:"say",text:"周六上午能接活"});
  expect(read().find(f=>f.key==="scope")).toMatchObject({label:"周六上午能接活"});
  act(peer,{op:"say",text:"周六上午没空了。"});
  expect(read().find(f=>f.key==="scope")).toBeUndefined();
  act(peer,first);
  expect(()=>act(peer,{...first,clientId:randomUUID()})).toThrow();
  const changed=read().find(f=>f.key==="schedule");
  expect(changed).toMatchObject({speaker:"human",label:"周六上午没空"});
  act(peer,{op:"resume"});
  act(owner,{op:"ask",topic:"terms",delegate:true});
  expect(watch().delegated).toBe(true);
  expect(read().find(f=>f.key==="schedule")).toEqual(changed);
  const undo={op:"retract",messageId:changed?.messageId};
  expect(act(peer,{op:"view"})).toMatchObject({retractable:expect.arrayContaining([changed?.messageId])});
  expect(act(owner,{op:"view"})).not.toMatchObject({retractable:expect.arrayContaining([changed?.messageId])});
  expect(act(owner,{op:"view"},true)).not.toHaveProperty("retractable");
  expect(()=>act(owner,undo)).toThrow();
  expect(()=>act(peer,undo,true)).toThrow();
  expect(()=>act(outsider,undo)).toThrow();
  act(peer,undo);
  act(peer,undo);
  expect(read()).toMatchObject([{key:"price",label:"报价200 元"}]);
  expect(JSON.stringify(act(owner,{op:"view"}))).not.toContain("没空");
  expect(JSON.stringify(transcript())).not.toContain("unshared");
  expect(store.getDatabaseHandle().prepare("SELECT 1 FROM br_questions WHERE match_id=?").get(matchId)).toBeUndefined();
});

it("excludes private advice, other speakers, invalid grants, prior grants and expired chats",async()=>{
  const {act,read,intentId,transcript}=await setup();
  act(peer,{op:"guide",text:"周六上午没空"});
  act(peer,{op:"say",text:"听说周六上午没空。"});
  expect(read()).toEqual([]);
  act(peer,{op:"say",text:"周六上午有空。"});
  act(owner,{op:"say",text:"周六上午没空。"});
  expect(read()).toMatchObject([{label:"周六上午有空"}]);
  expect(read(owner,true)).toEqual([]);
  act(owner,{op:"resume"});
  expect(read(owner,true)).toEqual(read());
  const update={op:"configure",intentId};
  act(peer,{...update,revision:1,privacy:{...privacy,chat:false}});
  expect(read()).toEqual([]);
  expect(transcript()).toBeUndefined();
  act(peer,{...update,revision:2,privacy});
  expect(read()).toEqual([]);
  act(peer,{op:"say",text:"周六上午有空。"});
  expect(read()).toHaveLength(1);
  vi.setSystemTime(Date.now()+8*86_400_000);
  expect(read()).toEqual([]);
  expect(transcript()).toBeUndefined();
});

it("keeps private feedback out of the other participant's delegation and transcript",async()=>{
  const {act,read,rank,transcript,watch,matchId}=await setup();
  const suppress=async(actor:string)=>{
    const card=(await rank.request(actor,{kind:"list"})).cards.find(c=>c.matchId===matchId);
    await rank.request(actor,{kind:"feedbackSet",scope:"person",recommendationId:card?.recommendationId,requestId:randomUUID()});
  };
  await suppress(peer);
  const before=act(owner,{op:"view"});
  const ask={op:"ask",topic:"terms"};
  expect(before).not.toHaveProperty("recommendationStopped");
  expect(act(owner,ask)).toEqual({ok:true});
  expect(()=>act(owner,{...ask,delegate:true},true)).toThrow();
  expect(()=>act(owner,{...ask,delegate:true,confirmed:false})).toThrow();
  expect(watch().delegated).toBe(false);
  expect(act(owner,{...ask,delegate:true})).toEqual({ok:true});
  expect(watch().delegated).toBe(true);
  expect(act(owner,{op:"view"})).toEqual(before);
  expect(act(peer,{op:"view"})).toMatchObject({recommendationStopped:true});
  expect(transcript(peer)).toBeUndefined();
  act(peer,{op:"say",text:"周六上午有空"});
  expect(read()).toHaveLength(1);
  await suppress(owner);
  expect(read()).toEqual([]);
  expect(read(owner,true)).toEqual([]);
  expect(transcript()).toBeUndefined();
  expect(()=>act(owner,{...ask,delegate:true})).toThrow();
  expect(act(owner,{op:"view"})).toMatchObject({recommendationStopped:true});
});

it("invalidates evidence and stale delegation when either party pauses contact",async()=>{
  const {act,read,rank,transcript,watch}=await setup();
  act(peer,{op:"say",text:"周六上午有空"});
  expect(read()).toHaveLength(1);
  const queued={op:"ask",topic:"terms",delegate:true,expectedVersion:transcript()?.version};
  const pause=(op:string)=>rank.request(peer,{kind:"introductions",op,confirmed:true,clientId:randomUUID()});
  await pause("pause");
  expect(read()).toEqual([]);
  expect(read(owner,true)).toEqual([]);
  expect(()=>act(owner,queued)).toThrow();
  await pause("resume");
  expect(read()).toEqual([]);
  expect(()=>act(owner,queued)).toThrow();
  expect(watch().delegated).toBe(false);
  const {contactToken}=act(owner,{op:"view"}) as {contactToken?:string};
  expect(contactToken).toBeTruthy();
  act(owner,{...queued,contactToken});
  expect(watch().delegated).toBe(true);
});

it("reads only a peer's sent negotiation round without opening talks or inferring approval",async()=>{
  const {rank,matchId,read}=await setup(true);
  const act=(user:string,action:object)=>rank.request(user,{kind:"negotiate",matchId,confirmed:true,action});
  expect(read()).toEqual([]);
  expect(store.getDatabaseHandle().prepare("SELECT 1 FROM botrank_negotiations WHERE match_id=?").get(matchId)).toBeUndefined();
  await act(owner,{op:"open"});
  expect(read()).toEqual([]);
  await act(owner,{op:"offer",version:1,formal:true,proposals:[{scope:"周六上午有空"}]});
  expect(read()).toEqual([]);
  const item=await act(peer,{op:"offer",version:2,formal:true,proposals:[{scope:"周六下午有空"}]});
  const hash=item.negotiation?.rounds.at(-1)?.proposals[0]?.hash;
  expect(read()).toMatchObject([{kind:"negotiation",speaker:"human",round:2,text:"周六下午有空",confirmed:false}]);
  await act(owner,{op:"confirm",version:3,hash});
  await act(peer,{op:"confirm",version:4,hash});
  expect(read()[0]?.confirmed).toBe(false);
  expect(read(outsider)).toEqual([]);
  await rank.request(peer,{kind:"introductions",op:"pause",confirmed:true,clientId:randomUUID()});
  expect(read()).toEqual([]);
  expect(read(owner,true)).toEqual([]);
});

it("normalizes equivalent schedules without treating a bare date, a quote or a question as confirmation",()=>{
  for (const text of ["杭州周六上午网球","听说周六上午有空","“周六上午有空”","如果周六上午有空","周六上午有空吗？"])
    expect(statementConditions(text)).toEqual([]);
  expect(summaryConditions("杭州周六上午网球")).not.toEqual(summaryConditions("杭州周日上午网球"));
  expect(statementConditions("这周有时间")).toEqual(statementConditions("本周有空"));
  expect(statementConditions("周六已经没空了")).toEqual(statementConditions("周六没有空。"));
  expect(statementConditions("周六下午有空")).toEqual([{key:"schedule",label:"周六下午有空",value:"周六下午有空"}]);
  expect(automaticConditions("初步方案，待双方本人确认\n档期与交期：周六下午有空\n这组条件是否可行？","agent")).toEqual([]);
  expect(automaticConditions("档期与交期：周六下午有空\n这是目前的条件，最终由本人确认。","human")).toEqual([]);
});

it("pins automatic exchanges to sent messages and current grants without starting a turn",async()=>{
  const rank=botRankFor(store);
  const pub=async(actor:string,summary:string,schedule:string)=>{
    const {draftId}=await rank.request(actor,{kind:"preview",text:summary});
    return rank.request(actor,{kind:"publish",draftId,summary,disclosed:[],confirmed:true,privacy,
      autonomy:"clarify",prechat:{topics:["schedule"],facts:{schedule}}});
  };
  await pub(owner,"寻找短片剪辑师","周六下午有空");
  const {cards,intentId}=await pub(peer,"我能提供剪辑，周六可接短片","周六下午有空");
  const matchId=cards[0]?.prechatId;
  if(!matchId || !intentId)throw Error("No automatic exchange");
  const read=(actor=owner,delegated=false)=>currentConditions(store,actor,matchId,delegated);
  const evidence=async(sourceId?:string,delegated=false)=>(await rank.request(owner,
    {kind:"evidence",matchId,sourceId},()=>true,delegated)).evidence;
  const view=async()=>{
    const chat=(await rank.request(peer,{kind:"prechat",op:"list"})).preChats?.[0];
    if(!chat)throw Error("Missing exchange");
    return chat;
  };
  const send=async(op:string,fields:object)=>rank.request(peer,{kind:"prechat",op,matchId,
    version:(await view()).version,clientId:randomUUID(),confirmed:true,...fields});
  await send("guide",{text:"仅供内部参考"});
  const tick=async()=>{vi.setSystemTime(Date.now()+30_000);await prechats(store).tick();};
  expect(read()).toEqual([]);
  await tick();
  expect(read()).toEqual([]); // The viewer sent exactly the same words.
  await tick();
  const before=await view();
  const reply=before.messages.find(m=>m.mine);
  if(!reply?.messageId)throw Error("Missing sent message ID");
  expect(read()).toMatchObject([{messageId:reply.messageId,speaker:"agent",text:reply.text,label:"周六下午有空"}]);
  const agentLink=(await evidence())?.sources.find(s=>s.messageId===reply.messageId)?.sourceId;
  if(!agentLink)throw Error("Expected a verifiable source");
  expect((await evidence(agentLink))?.source).toMatchObject({text:reply.text,speaker:"agent"});
  expect(await evidence(agentLink,true)).toEqual(await evidence(agentLink));
  expect(read(owner,true)).toEqual(read());
  expect(JSON.stringify(read())).not.toMatch(/内部参考|unshared/);
  expect(read(outsider)).toEqual([]);
  expect(await view()).toEqual(before);
  await send("say",{text:"周六下午有空"});
  const human=read()[0];
  expect(human).toMatchObject({speaker:"human",text:"周六下午有空"});
  expect(human?.messageId).not.toBe(reply.messageId);
  expect(await evidence(agentLink)).toMatchObject({status:"unavailable"});
  const humanLink=(await evidence())?.sources.find(s=>s.messageId===human?.messageId)?.sourceId;
  if(!humanLink)throw Error("Expected a new source");
  await send("retract",{messageId:human?.messageId});
  expect(read()).toEqual([]);
  expect(await evidence(humanLink,true)).toMatchObject({status:"unavailable"});
  await send("say",{text:"周六下午没空"});
  expect(read()[0]?.label).toBe("周六下午没空");
  await rank.request(peer,{kind:"prechatGrant",intentId,version:1,confirmed:true,autonomy:"none"});
  expect(read()).toEqual([]);
  expect(read(owner,true)).toEqual([]);
});
