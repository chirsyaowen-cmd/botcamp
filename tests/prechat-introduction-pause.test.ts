import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { prechats } from "../services/api/src/botrank/prechat.js";
import * as agent from "../services/api/src/botrank/prechat-agent.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

let store:PlatformStore;
afterEach(()=>{
  store?.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers({toFake:["Date"]});
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  store.inbox.enable();
  const service=botRankFor(store);
  const worker=prechats(store);
  const tick=(ms=30_000)=>{
    vi.setSystemTime(Date.now()+ms);
    return worker.tick();
  };
  function person(handle:string) {
    const owner=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()}).actor.actor_id;
    const rank=(request:object)=>service.request(owner,request);
    const pause=(op:"pause"|"resume",until?:number)=>rank({
      kind:"introductions",op,clientId:randomUUID(),confirmed:true,until,
    });
    const chats=async()=>(await rank({kind:"prechat",op:"list"})).preChats??[];
    const publish=async(demand:boolean,topic?:string)=>{
      const summary=demand?"希望交流社区经验":"可以介绍社区运营经验";
      const match=topic ? {role:"buddy"} : demand ?
        {role:"demand",constraints:[{op:"eq",field:"skill",value:"社区"}]} :
        {role:"supply",fields:{skill:"社区"}};
      const {draftId}=await rank({kind:"preview",domain:"custom",text:summary,...match});
      const introduction=topic ? {topic,available:true,willing:true,prechat:true,autoGroup:false} : undefined;
      const result=await rank({kind:"publish",draftId,summary,alias:handle,confirmed:true,disclosed:[],
        autonomy:"clarify",prechat:{topics:["scope"],facts:{scope:"讨论冷启动经验"}},
        ...(introduction?{introduction}:{})});
      return result.intentId;
    };
    return {rank,pause,chats,publish,owner};
  }
  return {a:person("exchange_first"),b:person("exchange_second"),c:person("exchange_third"),service,tick};
}

it.each(["sender","recipient"])("discards a leased turn even when the %s has resumed by the time it returns",async who=>{
  const {a,b,tick}=setup();
  await a.publish(true);
  await b.publish(false);
  const first=(await a.chats())[0];
  if (!first) throw Error("Missing pending turn");
  const planned=Promise.withResolvers<agent.PrechatInput>(), release=Promise.withResolvers<undefined>();
  vi.spyOn(agent,"planPrechat").mockImplementationOnce(async (_store,input)=>{
    planned.resolve(input);
    await release.promise;
    return {text:"obsolete draft"};
  });
  const work=tick();
  try {
    const input=await Promise.race([planned.promise,work]);
    if(!input)throw Error("Expected initial turn");
    const user=who==="sender"?a:b;
    await user.pause("pause");
    expect(input.allowed()).toBe(false);
    expect((await b.chats())[0]).toMatchObject({messages:[],state:"paused"});
    await user.pause("resume");
    expect(input.allowed()).toBe(false);
    await expect(a.rank({kind:"prechat",op:"say",text:"old retry",version:first.version,
      matchId:first.matchId,clientId:randomUUID(),confirmed:true})).rejects.toMatchObject({httpStatus:409});
  } finally {
    release.resolve(undefined);
    await work;
  }
  expect((await a.chats())[0]).toMatchObject({state:"open",rounds:0,messages:[]});
  await tick();
  const now=(await a.chats())[0];
  expect(now?.messages).toHaveLength(1);
  expect(JSON.stringify(now)).not.toMatch(/obsolete draft|old retry/);
});

it("keeps active discovery passive while paused and schedules only one fresh candidate across both sides' refreshes",async()=>{
  const {a,b,c,service,tick}=setup();
  await a.publish(true);
  await a.pause("pause",Date.now()+60_000);
  await b.publish(false);
  await c.publish(false);
  expect((await a.rank({kind:"list"})).cards).toHaveLength(2);
  await tick(65_000);
  for(const user of [a,b,c]){
    await user.rank({kind:"list"});
    expect(await user.chats()).toEqual([]);
  }
  service.introductions.tick();
  service.introductions.tick();
  for(const user of [b,c,a,b,a,c])await user.rank({kind:"list"});
  await tick();
  expect(await a.chats()).toMatchObject([{rounds:1}]);
  expect([...(await b.chats()),...(await c.chats())]).toHaveLength(1);
});

it("never revives paused listings and does not restore a revoked prechat grant",async()=>{
  const {a,b,c,tick}=setup();
  await a.publish(true);
  const first=await b.publish(false),second=await c.publish(false);
  expect(await a.chats()).toHaveLength(2);
  await a.pause("pause");
  await b.rank({kind:"pause",intentId:first,confirmed:true});
  await c.rank({kind:"prechatGrant",intentId:second,autonomy:"none",version:1,confirmed:true});
  await a.pause("resume");
  for(const user of [a,b,c])await user.rank({kind:"list"});
  await tick();
  expect((await a.chats()).map(c=>c.state).sort()).toEqual(["paused","revoked"]);
  expect((await a.chats()).flatMap(c=>c.messages)).toEqual([]);
});

it("allows only a common reviewed topic, preserving takeover and deadlines on resume",async()=>{
  const {a,b,c,tick}=setup();
  await a.publish(true,"摄影社区");
  await b.publish(false,"海外社区");
  await c.publish(false,"摄影社区");
  const chat=(await a.chats())[0];
  if(!chat)throw Error("Missing shared topic");
  expect(await b.chats()).toEqual([]);
  await a.rank({kind:"prechat",op:"say",matchId:chat.matchId,version:chat.version,
    clientId:randomUUID(),confirmed:true,text:"我来接手"});
  await a.pause("pause");
  await a.pause("resume");
  await tick();
  const resumed=(await a.chats())[0];
  expect(resumed).toMatchObject({mineHuman:true,expiresAt:chat.expiresAt});
  expect(resumed?.messages.filter(m=>m.mine)).toMatchObject([{source:"human"}]);
  await a.pause("pause");
  await tick(4*86_400_000);
  await a.pause("resume");
  await tick();
  const expired=(await a.chats())[0];
  expect(expired?.messages).toEqual(resumed?.messages);
  expect(expired?.state).toBe("expired_unanswered");
});
