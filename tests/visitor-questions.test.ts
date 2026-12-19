import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { VisitorQuestionTarget } from "../packages/contracts/src/index.js";
import { CloudLlmDriver } from "../services/api/src/cloud-llm-driver.js";
import { memberProfile } from "../services/api/src/member-profile.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { visitorQuestions } from "../services/api/src/visitor-questions.js";
import { questionPortfolio } from "../services/api/src/visitor-target.js";

let store:PlatformStore, owner:string, visitor:string, token:string;
const builtin="act_bot_doc_writer";
const work={id:"sample-work",title:"Garden",summary:"从坡道进花园。",shared:true,agent_id:builtin};
const profile=(viewer=visitor)=>questionPortfolio(store,viewer,owner,memberProfile(store,viewer,owner));
function save(patch:Record<string,unknown>){
  memberProfile(store,owner,owner,{...profile(owner),...patch});
}
const inbox=()=>visitorQuestions(store,owner,{action:"inbox"},false,()=>true);
function send(target:VisitorQuestionTarget|undefined,question="请介绍作品"){
  if(!target)throw Error("Expected verified target");
  const {owner_id,agent_id,work_id,target_id}=target;
  return {action:"send",owner_id,agent_id,work_id,target_id,question,client_message_id:randomUUID()};
}
const call=(body:object,driver?:CloudLlmDriver)=>visitorQuestions(store,visitor,{...body},false,
  ()=>store.resolveActorBySessionToken(token)?.actor_id===visitor,driver);

beforeEach(()=>{
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  store.inbox.enable();
  const register=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Test-Account-1234!"});
  owner=register("garden_author").actor.actor_id;
  const guest=register("garden_guest");
  visitor=guest.actor.actor_id;
  token=guest.session_token;
  save({works:[work],hidden:[],experience:"整理过城市绿色步道。"});
});
afterEach(()=>store.close());

it("isolates identical built-in agents by owner and rejects stale, forged and ambiguous credits",async()=>{
  const recipient=profile().works[0]?.question_target;
  const first=send(recipient);
  const [one,two]=await Promise.all([call(first),call(first)]);
  expect(two).toEqual(one);
  expect(one).toMatchObject({total:1});
  if(!("thread" in one) || !one.thread)throw Error("Missing thread");
  const read={action:"read",id:one.thread.id};
  save({name:"Revised public name"});
  expect(await call(read)).toMatchObject({thread:{agent_name:"Revised public name"},total:1});
  await expect(call({...first,question:"another payload"})).rejects.toThrow();
  expect(()=>save({works:[work,work]})).toThrow();
  expect(()=>save({works:[{...work,agent_id:visitor}]})).toThrow();
  expect(()=>save({works:[{...work,credit_source:{task_id:"unknown",artifact_id:"missing",revision:1}}]})).toThrow();
  expect(profile().works[0]?.question_target?.target_id).toBe(recipient?.target_id);
  const other=store.registerHumanAccount({handle:"garden_other",display_name:"Other",password:"Test-Other-1234!"}).actor.actor_id;
  memberProfile(store,other,other,{face:0,hidden:[],revision:0,works:[work]});
  const second=questionPortfolio(store,visitor,other,memberProfile(store,visitor,other)).works[0]?.question_target;
  expect(second?.target_id).not.toBe(recipient?.target_id);
  await expect(call({...first,owner_id:other})).rejects.toThrow();
  const next=await call(send(second,"介绍第二件作品"));
  expect(next).toMatchObject({thread:{owner_id:other},total:1});
  expect(JSON.stringify(await inbox())).not.toContain(other);
  expect(JSON.stringify(await call(read))).not.toContain("第二件作品");
  save({works:[{...work,summary:"A replacement",agent_id:undefined}]});
  expect(profile().works[0]?.question_target).toBeUndefined();
  await expect(call(read)).rejects.toThrow();
  await expect(call(first)).rejects.toThrow();
});

function useCloud(){
  const config=store.createCloudProvider({createdByActorId:owner,displayName:"test",protocol:"openai_compatible",
    baseUrl:"https://model.example.com/v1",apiKey:"test-only",defaultModel:"test"});
  const bot=store.createBotActor({ownerActorId:owner,displayName:"selector",botEngine:"cloud_api",cloudProviderId:config.provider_id});
  store.openDraftAgent(owner,bot.actor_id);
  expect(profile().question_target).toBeUndefined();
  expect(profile().works[0]?.question_target).toBeUndefined();
  const engine=profile(owner).question_engine;
  expect(engine?.enabled).toBe(false);
  const signed={...work,agent_id:bot.actor_id};
  save({question_grant:engine?.id,works:[signed]});
  return signed;
}
function stream(text:string){
  return new Response("data: "+JSON.stringify({choices:[{delta:{content:text}}]})+"\n\ndata: [DONE]\n\n",
    {headers:{"content-type":"text/event-stream"}});
}

it.each(["block","unblock","hide","withdraw and restore","rebind","revoke","logout"])(
  "discards a late result after %s, including replays",async(change)=>{
    const item=useCloud();
    const message=send(profile().works[0]?.question_target);
    const started=Promise.withResolvers<undefined>(), release=Promise.withResolvers<undefined>();
    const driver=new CloudLlmDriver({fetchImpl:async()=>{
      started.resolve(undefined);
      await release.promise;
      return stream("1");
    }});
    const pending=call(message,driver);
    try {
      await Promise.race([started.promise,pending]);
      expect(await inbox()).toEqual({threads:[]});
      const block={blocker_actor_id:owner,blocked_actor_id:visitor};
      switch(change){
        case "block":
        case "unblock":
          store.governance.blockActor(block);
          if(change==="unblock")store.governance.unblockActor(block);
          break;
        case "hide": save({hidden:["experience"]}); break;
        case "withdraw and restore": save({works:[{...item,shared:false}]}); save({works:[item]}); break;
        case "rebind": store.openDraftAgent(owner,builtin); break;
        case "revoke": save({question_grant:""}); break;
        case "logout": store.revokeSessionToken(token); break;
      }
    } finally { release.resolve(undefined); }
    await expect(pending).rejects.toThrow();
    await expect(call(message,driver)).rejects.toThrow();
    expect(await inbox()).toEqual({threads:[]});
    expect(store.getDatabaseHandle().prepare("SELECT COUNT(*) AS n FROM im_visitor_turns").get()?.n).toBe(0);
  });

it("never falls back to a person or another bot and permits a clean retry after a failed stream",async()=>{
  const prior=send(profile().question_target);
  useCloud();
  const message=send(profile().question_target,"你有什么经验？");
  let attempts=0;
  const driver=new CloudLlmDriver({fetchImpl:async()=>stream(++attempts===1?"invalid":"1")});
  await expect(call(message,driver)).rejects.toThrow();
  expect(await inbox()).toEqual({threads:[]});
  expect(await call(message,driver)).toMatchObject({total:1,turns:[{answer:expect.stringContaining("绿色步道")}]});
  expect(await call(message,driver)).toMatchObject({total:1});
  expect(attempts).toBe(2);
  store.openDraftAgent(owner,builtin);
  await expect(call(prior)).rejects.toThrow();
  expect(await inbox()).toEqual({threads:[]});
  const fresh=send(profile().question_target);
  store.getDatabaseHandle().prepare("UPDATE platform_actors SET online_state='offline' WHERE actor_id=?").run(builtin);
  expect(profile().question_target).toBeUndefined();
  await expect(call(fresh)).rejects.toThrow();
  expect(await inbox()).toEqual({threads:[]});
});
