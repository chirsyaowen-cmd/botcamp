import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { IntroductionGrant, IntroductionRecord } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { privacyRequest } from "../services/api/src/privacy.js";
import { botRankFor } from "../services/api/src/botrank/service.js";

const cleanup: (()=>void)[]=[];
afterEach(()=>{
  vi.useRealTimers();
  for (const f of cleanup.splice(0).reverse()) f();
});

const grant:IntroductionGrant={topic:"Community building",prechat:true,autoGroup:false,willing:true,available:true};
const auto={...grant,autoGroup:true};

function setup(){
  const dir=mkdtempSync(join(tmpdir(),"bc-intro-"));
  const open=()=>new BotCampApiGateway({platformDbPath:join(dir,"test.sqlite"),autoSeedPlatform:false,allowDevImpersonation:false});
  let gateway=open();
  cleanup.push(()=>{gateway.close();rmSync(dir,{force:true,recursive:true});});
  gateway.platformStore.inbox.enable();
  const platform=()=>gateway.platformStore;
  const service=()=>botRankFor(platform());
  const db=()=>platform().getDatabaseHandle();
  function account(handle:string) {
    const {actor,session_token}=platform().registerHumanAccount({handle,display_name:handle,password:"Test!"+randomUUID()});
    const owner=actor.actor_id;
    const send=(data:object,agent=false)=>service().request(owner,data,
      ()=>platform().resolveActorBySessionToken(session_token)?.actor_id===owner,agent);
    const act=async(input:object={})=>{
      const view=await send({kind:"introductions",op:"list",...input});
      if (!view.introductions) throw new Error("Missing introductions");
      return view.introductions;
    };
    const publish=async(introduction?:IntroductionGrant,text=handle+" community",previousId?:string,extra:object={})=>{
      const {draftId}=await send({kind:"preview",text,role:"buddy",domain:"custom",previousId,...extra});
      const result=await send({kind:"publish",draftId,summary:text,alias:handle,confirmed:true,disclosed:[],introduction});
      if (!result.intentId) throw Error("not published");
      return result.intentId;
    };
    const profile=async(introduction:IntroductionGrant,summary="杭州周六上午网球3.5级，只打单打，水平差0.5以内")=>{
      const {draftId}=await send({kind:"preview",text:summary,role:"buddy"});
      const {intentId}=await send({kind:"publish",draftId,summary,confirmed:true,disclosed:[],introduction,
        privacy:{chat:introduction.prechat,group:introduction.autoGroup,project:"private",notes:"hidden",ceiling:"secret"}});
      if (!intentId) throw Error("no intent");
      return intentId;
    };
    const decide=(r:IntroductionRecord,choice:string)=>act({op:"decide",id:r.id,revision:r.revision,choice,confirmed:true});
    const edit=(intentId:string,policy:IntroductionGrant,revision=1)=>act({op:"grant",grant:policy,revision,intentId,confirmed:true});
    const first=async()=>{
      const [record]=(await act()).records;
      if (!record) throw Error("no matching opportunity");
      return record;
    };
    return {owner,send,publish,act,first,decide,edit,profile};
  }
  return {a:account("alpha_intro"),b:account("bravo_intro"),c:account("charlie_intro"),
    service,platform,db,restart:()=>{gateway.close();gateway=open();}};
}

it.each([[true,true],[false,true],[true,false],[false,false]])(
  "uses only per-listing authority (first %s, second %s)",async(left,right)=>{
    const {a,b,c,platform}=setup();
    const id=await a.publish({...grant,autoGroup:left});
    const bid=await b.publish({...grant,autoGroup:right});
    const l=await a.first(),r=await b.first();
    expect(l.id).toBe(r.id);
    expect(l.messages).toHaveLength(2);
    expect(l.messages.map(m=>m.mine)).toEqual(r.messages.map(m=>!m.mine));
    expect(r.messages.every(m=>m.agent)).toBe(true);
    expect(l.state).toBe(left&&right?"grouped":left?"agreed":"ask");
    expect(r.state).toBe(left&&right?"grouped":right?"agreed":"ask");
    expect(l.expiresAt).toBeUndefined();
    expect((await c.act()).records).toEqual([]);
    await expect(c.decide(l,"agree")).rejects.toMatchObject({httpStatus:404});
    await expect(c.edit(id,auto)).rejects.toMatchObject({httpStatus:404});
    if (!left) await a.decide(l,"agree");
    if (!right) await b.decide(r,"agree");
    const room=(await a.first()).room;
    expect(room).toBeTruthy();
    expect((await b.first()).room).toBe(room);
    expect(platform().inbox.state(a.owner)).toMatchObject({settings:[{room,new_match:true}],invites:[],contacts:[]});
    const state=await a.act();
    expect(state.grants[id]?.autoGroup).toBe(left);
    expect(state.paused).toBe(false);
    expect(state.suggestion).toContain("1 个新匹配");
    await b.edit(bid,{...grant,available:false});
    await c.publish(auto);
    const next=(await a.act()).records.find(p=>p.id!==l.id);
    expect(next?.state).toBe(left?"grouped":"ask");
    if (!left) expect(next?.peer.id).not.toBe(c.owner);
  });

it("separates discovery, prechat and automatic grouping across revisions and overlapping topics",async()=>{
  const {a,b,db}=setup();
  const none={...grant,prechat:false};
  const id=await a.publish(none);
  await b.publish(auto);
  expect((await a.act()).records).toEqual([]);
  expect((await a.send({kind:"list"})).cards.length).toBeGreaterThan(0);
  expect(db().prepare("SELECT * FROM botrank_negotiations").all()).toEqual([]);
  await a.edit(id,{...auto,prechat:false});
  expect(await a.first()).toMatchObject({state:"grouped",messages:[]});
  const other={...grant,topic:"Overseas communities"};
  await b.publish({...other,autoGroup:true},"Second topic");
  const second=await a.publish(other,"Second community");
  const record=(await a.act()).records.find(r=>r.intentId===second);
  expect(record).toMatchObject({state:"ask"});
  const replacement=await a.publish(undefined,"Changed requirements",second);
  expect((await a.act()).grants[replacement]).toBeUndefined();
  if (!record) throw Error("Missing second opportunity");
  await expect(a.decide(record,"agree")).rejects.toMatchObject({httpStatus:403});
  expect(db().prepare("SELECT room FROM im_introduction_rooms").all()).toHaveLength(1);
});

it("does not waive an unmet constraint when the exchange topic matches",async()=>{
  const {a,b}=setup();
  await a.publish(auto,"Specific conditions",undefined,{constraints:[{op:"eq",field:"region",value:"East"}]});
  await b.publish(auto);
  expect((await a.act()).records).toEqual([]);
});

it.each([false,true])("hides a negative answer exactly like no response until an independent deadline (%s)",async(decline)=>{
  vi.useFakeTimers({toFake:["Date"]});
  const {a,b,db,restart,service}=setup();
  const end=Date.now()+3*86_400_000;
  await a.publish({...grant,confirmBy:end});
  await b.publish({...grant,confirmBy:end+60_000});
  const first=await a.first();
  await a.decide(first,"agree");
  const before=await a.act();
  const relay=()=>a.send({kind:"introductions",op:"list"},true);
  const beforeRelay=await relay();
  const own=await b.first();
  if (decline) await b.decide(own,"decline");
  expect(await a.act()).toEqual(before);
  expect(await relay()).toEqual(beforeRelay);
  expect(await a.act({op:"advance"})).toEqual(before);
  restart();
  vi.setSystemTime(end-1);
  expect(await a.act()).toEqual(before);
  vi.setSystemTime(end);
  service().introductions.tick(end);
  expect(await a.first()).toMatchObject({state:"expired",expiresAt:end});
  expect(await b.first()).toMatchObject({state:"expired",expiresAt:end});
  await expect(b.decide(own,"agree")).rejects.toMatchObject({httpStatus:409});
  expect(db().prepare("SELECT choice FROM br_intro_choices WHERE owner=?").get(b.owner)?.choice).toBe(decline?"decline":"pending");
  expect(db().prepare("SELECT * FROM im_introduction_rooms").all()).toEqual([]);
});

it("rechecks revoked grants, blocks and per-opportunity withdrawals at commit",async()=>{
  const {a,b,platform}=setup();
  const id=await a.publish(auto);
  await b.publish(grant);
  await a.edit(id,grant);
  await b.decide(await b.first(),"agree");
  expect((await a.first()).state).toBe("ask");
  await b.decide(await b.first(),"withdraw");
  await a.decide(await a.first(),"agree");
  const r=await b.first();
  expect(r.state).toBe("withdrawn");
  platform().governance.blockActor({blocker_actor_id:a.owner,blocked_actor_id:b.owner});
  await b.decide(r,"agree");
  expect(platform().inbox.state(a.owner).settings).toEqual([]);
  expect((await a.act()).records).toEqual([]);
});

it("persists indefinite and timed pauses, chooses one best live candidate and never restores an individual grant",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  const {a,b,c,service,db,restart}=setup();
  const now=Date.now();
  await a.act({op:"pause",confirmed:true,clientId:randomUUID()});
  await b.publish({...auto,available:false});
  const aid=await a.publish(auto);
  const another=await a.publish(auto,"A separate intent");
  await a.send({kind:"pause",confirmed:true,intentId:another});
  const cid=await c.publish({...auto,available:false});
  await c.edit(cid,auto);
  expect((await a.send({kind:"list",intentId:aid})).cards).toHaveLength(2);
  expect(db().prepare("SELECT * FROM botrank_negotiations").all()).toEqual([]);
  restart();
  service().introductions.tick(now+10*86_400_000);
  expect((await a.act()).paused).toBe(true);
  const until=now+3600_000;
  await a.act({op:"pause",until,confirmed:true,clientId:randomUUID()});
  restart();
  vi.setSystemTime(until);
  service().introductions.tick(until);
  service().introductions.tick(until);
  const view=await a.act();
  expect(view).toMatchObject({paused:false,records:[{state:"grouped",peer:{id:c.owner}}]});
  expect(view.grants[another]).toMatchObject({autoGroup:false,prechat:false});
  expect(view.grants[aid]?.autoGroup).toBe(true);
  expect(db().prepare("SELECT * FROM im_introduction_rooms").all()).toHaveLength(1);
});

it("does not replay a backlog or let a stale approval revive a withdrawn grant",async()=>{
  const {a,b,c,db}=setup();
  await a.act({op:"pause",confirmed:true,clientId:randomUUID()});
  await a.publish(auto);
  await b.publish(auto);
  await c.publish(auto);
  const count=()=>db().prepare("SELECT * FROM br_intro_choices WHERE owner=?").all(a.owner).length;
  expect(count()).toBe(0);
  const clientId=randomUUID();
  await a.act({op:"resume",confirmed:true,clientId});
  await a.act({op:"resume",confirmed:true,clientId});
  await a.act({op:"resume",confirmed:true,clientId:randomUUID()});
  expect(count()).toBe(1);
});

it("uses verified matching conditions without requiring an exchange topic",async()=>{
  const {a,b,c}=setup();
  await a.profile({...auto,topic:""});
  await b.profile({...auto,topic:""});
  expect(await a.first()).toMatchObject({state:"grouped",peer:{id:b.owner}});
  await c.profile({...auto,topic:""},"杭州周六上午网球，只打单打");
  expect((await c.act()).records).toEqual([]);
});

it("honors a changed schedule and a withdrawn group permission on both profile and rank channels",async()=>{
  const {a,b,platform,db}=setup();
  const policy={...auto,topic:""};
  const id=await a.profile(policy);
  await b.profile({...grant,topic:""});
  const before=await a.first();
  const matchId=before.matchId;
  const ask=()=>privacyRequest(platform(),b.owner,{op:"ask",topic:"project",matchId,confirmed:true,clientId:randomUUID()});
  ask();
  const prompt=db().prepare("SELECT id FROM prechat_prompts WHERE owner=?").get(a.owner)?.id;
  expect(prompt).toBeTruthy();
  privacyRequest(platform(),a.owner,{op:"decide",id:prompt,scope:"peer",confirmed:true});
  await a.edit(id,{...policy,available:false});
  expect(()=>ask()).toThrow();
  const send=()=>privacyRequest(platform(),a.owner,{op:"deliver",id:prompt});
  expect(send).toThrow();
  await a.edit(id,{...policy,autoGroup:false},2);
  expect(send).toThrow();
  const configure={op:"configure",confirmed:true,intentId:id,
    privacy:{chat:true,group:false,project:"private",notes:"updated",ceiling:"secret"}};
  expect(()=>privacyRequest(platform(),a.owner,{...configure,revision:1})).toThrow();
  await b.decide(await b.first(),"agree");
  expect((await a.first()).state).toBe("ask");
  expect(JSON.stringify(await b.act())).not.toMatch(/private|hidden|secret/);
  expect(db().prepare("SELECT * FROM br_group_rooms").all()).toEqual([]);
  const revision=db().prepare("SELECT revision FROM br_privacy WHERE intent=?").get(id)?.revision;
  privacyRequest(platform(),a.owner,{...configure,revision,privacy:{...configure.privacy,group:true}});
  expect((await a.first()).state).toBe("grouped");
});

it("shortens a pending confirmation without re-opening it or cutting off authorized prechat",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  const {a,b,platform}=setup();
  const g={...grant,topic:""};
  const id=await a.profile(g);
  await b.profile(g);
  const end=Date.now()+60_000;
  await a.edit(id,{...g,confirmBy:end});
  const other=await b.first();
  expect(other.expiresAt).toBe(end);
  vi.setSystemTime(end);
  await a.edit(id,{...g,autoGroup:true},2);
  expect((await b.first()).state).toBe("expired");
  await expect(b.decide(other,"agree")).rejects.toMatchObject({httpStatus:409});
  expect(privacyRequest(platform(),b.owner,{op:"view",matchId:other.matchId})).toMatchObject({active:true});
});

it("rejects a queued profile question across pause and recovery until freshly authorized",async()=>{
  const {a,b,platform}=setup();
  await a.profile({...grant,topic:""});
  await b.profile({...grant,topic:""});
  const {matchId}=await b.first();
  const queued={op:"ask",topic:"terms",matchId,confirmed:true,clientId:randomUUID()};
  const send=(input:Record<string,unknown>)=>privacyRequest(platform(),b.owner,input);
  const read=()=>send({op:"view",matchId}) as {messages:unknown[];contactToken?:string};
  const before=read();
  await a.act({op:"pause",confirmed:true,clientId:randomUUID()});
  expect(()=>send(queued)).toThrow();
  await a.act({op:"resume",confirmed:true,clientId:randomUUID()});
  expect(()=>send(queued)).toThrow();
  const current=read();
  expect(current.messages).toEqual(before.messages);
  expect(current.contactToken).toBeTruthy();
  expect(send({...queued,contactToken:current.contactToken})).toEqual({ok:true});
  expect(read().messages.length).toBeGreaterThan(before.messages.length);
});

it("requires fresh consent when editing an alias after a group grant was revoked elsewhere", async()=>{
  const {a}=setup();
  const previousId=await a.publish(auto);
  const {draftId}=await a.send({kind:"preview",text:"New text",domain:"custom",role:"buddy",previousId});
  await a.edit(previousId,{...auto,autoGroup:false});
  await expect(a.send({kind:"publish",draftId,summary:"New text",alias:"another",disclosed:[],
    introduction:auto,confirmed:true,previousIntroductionRevision:1})).rejects.toMatchObject({httpStatus:409});
  expect((await a.act()).grants[previousId]?.autoGroup).toBe(false);
});

it.each(["direction","opportunity"] as const)("does not turn a suppressed %s into a prompt or a group, keeping the owner's history",async scope=>{
  const {a,b}=setup();
  const first=await a.publish(grant);
  await b.publish(grant);
  const old=await a.first();
  const other=await b.first();
  const [card]=(await a.send({kind:"list",intentId:first})).cards;
  expect(card?.direction).toBe("交流"+grant.topic);
  const {feedbackReceipt}=await a.send({kind:"feedbackSet",recommendationId:card?.recommendationId,
    scope,requestId:randomUUID()});
  expect((await a.send({kind:"introductions",op:"list"},true)).introductionPrompts).toEqual([]);
  expect(await a.first()).toMatchObject({recommendationStopped:true,messages:old.messages});
  await expect(a.decide(old,"agree")).rejects.toMatchObject({httpStatus:403});
  expect(await b.first()).toEqual(other);
  await b.decide(other,"agree");
  expect((await b.first()).room).toBeUndefined();
  await a.edit(first,{...grant,available:false});
  await a.send({kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
  expect((await a.first()).room).toBeUndefined();
  expect((await a.act()).grants[first]?.available).toBe(false);
});
