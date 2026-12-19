import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { IntroductionRecord } from "../packages/contracts/src/index.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { privacyRequest } from "../services/api/src/privacy.js";

let store:PlatformStore;
afterEach(()=>{
  store?.close();
  vi.useRealTimers();
});

const fact="改用短语音开场后，第二天继续交流的人从两位增加到十位。";
const grant={topic:"",prechat:true,willing:true,available:false,autoGroup:false};
const privacy={chat:true,group:false,project:"",ceiling:"",notes:"private note"};

function required<T>(item:T|undefined):T {
  if (item===undefined) throw Error("Missing exchange data");
  return item;
}

async function setup(disclosure=fact) {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(Date.parse("2026-05-20T08:50:00Z"));
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  store.inbox.enable();
  const service=botRankFor(store);
  const db=store.getDatabaseHandle();
  function member(handle:string) {
    const owner=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()}).actor.actor_id;
    store.notices.settings(owner,{timezone:"UTC",brief_time:"09:00"});
    const send=(body:object,delegated=false)=>service.request(owner,body,()=>true,delegated);
    const records=async()=>required((await send({kind:"introductions",op:"list"})).introductions).records;
    const record=async()=>{
      const list=await records();
      expect(list).toHaveLength(1);
      return required(list[0]);
    };
    const decide=(r:IntroductionRecord,choice:string,delegated=false)=>send({
      kind:"introductions",op:"decide",id:r.id,choice,revision:r.revision,confirmed:true,
    },delegated);
    const chat=async()=>required((await send({kind:"prechat",op:"list"})).preChats?.[0]);
    const publish=async(summary:string,experiments?:string)=>{
      const {draftId}=await send({kind:"preview",text:summary,domain:"custom",role:"buddy"});
      const result=await send({kind:"publish",draftId,summary,disclosed:[],privacy,confirmed:true,
        introduction:grant,autonomy:"clarify",prechat:{topics:["experiments","challenges","discussion"],
          facts:experiments?{experiments}:{}}});
      return required(result.intentId);
    };
    return {owner,send,records,record,decide,chat,publish};
  }
  const a=member("peer_intro_a"),b=member("peer_intro_b"),c=member("peer_intro_c");
  const bId=await b.publish("正在做语音社交，想交流破冰经验",disclosure);
  const aId=await a.publish("想认识做语音社交的同行，交流破冰经验");
  async function tick() {
    vi.setSystemTime(Date.now()+30_000);
    await prechats(store).tick();
  }
  const rooms=()=>db.prepare("SELECT * FROM br_group_rooms").all();
  return {a,b,c,aId,bId,tick,rooms,db};
}

it("requires a real exchange, independent one-off approvals and no standing group permission",async()=>{
  const {a,b,c,aId,tick,rooms,db}=await setup();
  const {matchId}=await a.chat();
  await a.send({kind:"introductions",op:"advance"});
  await tick();
  expect((await a.chat()).messages).toHaveLength(1);
  expect(await a.records()).toEqual([]);
  expect(()=>privacyRequest(store,a.owner,{op:"group",matchId,decision:"agree",confirmed:true,version:""})).toThrow();
  await expect(a.send({kind:"introductions",op:"grant",intentId:aId,revision:1,confirmed:true,
    grant:{...grant,autoGroup:true,available:true}})).rejects.toMatchObject({httpStatus:403});
  expect(()=>privacyRequest(store,a.owner,{op:"configure",intentId:aId,revision:1,confirmed:true,
    privacy:{...privacy,group:true}})).toThrow();
  await tick();
  const left=await a.record(),right=await b.record();
  expect(left).toMatchObject({matchId,state:"ask",peerDiscovery:{mine:false,speaker:"agent",delivered:false}});
  expect(right).toMatchObject({id:left.id,state:"ask",peerDiscovery:{mine:true,delivered:false}});
  expect(left.reason).toContain(fact);
  expect(right.reason).toContain("你的 Agent");
  expect(JSON.stringify([left,right])).not.toContain(privacy.notes);
  expect(left.messages).toHaveLength(2);
  expect(left.messages.find(m=>m.messageId===left.peerDiscovery?.messageId))
    .toMatchObject({agent:true,mine:false,body:expect.stringContaining(fact)});
  expect((await a.send({kind:"introductions",op:"list"},true)).introductionPrompts).toEqual([]);
  expect(await c.records()).toEqual([]);
  await expect(c.decide(left,"agree")).rejects.toMatchObject({httpStatus:404});
  await expect(a.decide(left,"agree",true)).rejects.toMatchObject({httpStatus:403});
  await a.decide(left,"agree");
  expect(await b.record()).toEqual(right);
  await a.decide(await a.record(),"withdraw");
  await b.decide(right,"agree");
  expect(rooms()).toEqual([]);
  const withdrawn=await a.record();
  expect(withdrawn.state).toBe("withdrawn");
  await Promise.all([a.decide(withdrawn,"agree"),a.decide(withdrawn,"agree")]);
  expect(rooms()).toHaveLength(1);
  const room=(await a.record()).room;
  expect(room).toBeTruthy();
  expect((await b.record()).room).toBe(room);
  expect(db.prepare("SELECT * FROM br_intro_pairs").all()).toHaveLength(1);
  expect(db.prepare("SELECT * FROM br_prechat_messages").all()).toHaveLength(2);
  for (const {owner} of [a,b]) expect(store.inbox.state(owner).settings)
    .toContainEqual(expect.objectContaining({room,new_match:true}));
});

it("keeps a decline private, without excluding the member from a fresh opportunity",async()=>{
  const {a,b,tick,rooms,db}=await setup();
  await tick();
  await tick();
  const before=await b.record();
  await a.decide(await a.record(),"decline");
  expect(await b.record()).toEqual(before);
  await b.decide(before,"agree");
  expect(rooms()).toEqual([]);
  expect((await a.send({kind:"list"})).cards).toEqual([]);
  expect(db.prepare("SELECT 1 FROM br_recommendation_rules WHERE owner=?").get(a.owner)).toBeUndefined();
});

it("limits delegated prompts to a delivered discovery and respects takeover",async()=>{
  const {a,b,tick}=await setup();
  const prompts=async()=>(await a.send({kind:"introductions",op:"list"},true)).introductionPrompts;
  await tick();
  await tick();
  expect(await prompts()).toEqual([]);
  vi.setSystemTime(Date.parse("2026-05-20T09:00:00Z"));
  expect(store.notices.tick(a.owner,Date.now(),()=>{})).toHaveLength(1);
  expect(await prompts()).toMatchObject([{reason:expect.stringContaining(fact)}]);
  expect((await b.send({kind:"introductions",op:"list"},true)).introductionPrompts).toEqual([]);
  const chat=await a.chat();
  await a.send({kind:"prechat",op:"say",version:chat.version,matchId:chat.matchId,
    clientId:randomUUID(),confirmed:true,text:"我来听听具体的做法。"});
  expect(await prompts()).toEqual([]);
  expect((await a.record()).state).toBe("ask");
  await a.decide(await a.record(),"agree");
  await b.decide(await b.record(),"agree");
  const room=(await a.record()).room;
  expect(room).toBeTruthy();
  expect(await a.record()).toMatchObject({room,newMatch:false});
  expect(await b.record()).toMatchObject({room,newMatch:true});
});

it("does not apply a previous approval to a new disclosure revision",async()=>{
  const {a,b,bId,tick,rooms}=await setup();
  await tick();
  await tick();
  await a.decide(await a.record(),"agree");
  const stale=await b.record();
  const replacement="语音改成文字之后，二次回复率反而下降了两成。";
  await b.send({kind:"prechatGrant",intentId:bId,version:1,autonomy:"clarify",previousRevision:1,
    privacy,confirmed:true,prechat:{topics:["experiments"],facts:{experiments:replacement}}});
  expect(await a.records()).toEqual([]);
  for (const [actor,text] of [[a,"换一种做法之后呢？"],[b,replacement]] as const) {
    const chat=await actor.chat();
    await actor.send({kind:"prechat",op:"say",version:chat.version,matchId:chat.matchId,
      clientId:randomUUID(),confirmed:true,text});
  }
  expect((await a.record()).state).toBe("withdrawn");
  await expect(b.decide(stale,"agree")).rejects.toMatchObject({httpStatus:409});
  await b.decide(await b.record(),"agree");
  expect(rooms()).toEqual([]);
});

it.each(["retraction","revocation","pause","block","expiry"])("rechecks %s after the first approval",async condition=>{
  const {a,b,bId,tick,rooms}=await setup();
  await tick();
  await tick();
  const left=await a.record(),right=await b.record();
  await a.decide(left,"agree");
  if (condition==="retraction") {
    const chat=await b.chat();
    await b.send({kind:"prechat",op:"retract",matchId:right.matchId,messageId:required(left.peerDiscovery).messageId,
      version:chat.version,clientId:randomUUID(),confirmed:true});
  } else if (condition==="revocation") {
    await b.send({kind:"prechatGrant",intentId:bId,version:1,autonomy:"none",confirmed:true});
  } else if (condition==="pause") {
    await a.send({kind:"introductions",op:"pause",clientId:randomUUID(),confirmed:true});
  } else if (condition==="block") {
    store.governance.blockActor({blocker_actor_id:a.owner,blocked_actor_id:b.owner});
  } else vi.setSystemTime((await a.chat()).expiresAt+1);
  expect(await a.records()).toEqual([]);
  expect(await b.records()).toEqual([]);
  await expect(b.decide(right,"agree")).rejects.toMatchObject({httpStatus:expect.any(Number)});
  expect(rooms()).toEqual([]);
});

it("keeps a generic exchange out of both group queues",async()=>{
  const {a,b,tick,rooms}=await setup("最近也在研究语音社交，想听听大家的经验。");
  await tick();
  await tick();
  expect((await a.chat()).messages).toHaveLength(2);
  expect(await a.records()).toEqual([]);
  expect(await b.records()).toEqual([]);
  expect(rooms()).toEqual([]);
});
