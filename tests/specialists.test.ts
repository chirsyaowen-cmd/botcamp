import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { specialistIntent } from "../services/api/src/specialists.js";

type Data=Record<string,unknown>;
type Profile={id:string; name:string; version:number; memories:string[]; references:string[]; turns:Turn[]; deleted?:boolean};
type Turn={id:string; output:string; status:string; previous?:string};
type Result={assistant:Profile;turn:Turn;items:Data[];proposal?:string;share_id:string;engine:{id:string}};
const create={name:"公众号写作助手",description:"公众号文章写作",methods:[],examples:[],references:[],
  general:false,auto:true,enabled:true,memories:[],confirmed:true};
let gateway: BotCampApiGateway;
let root: string;
afterEach(()=>{
  gateway?.close();
  if (root) rmSync(root,{recursive:true,force:true});
});
function setup() {
  root=mkdtempSync(join(tmpdir(),"specialists-"));
  const restart=()=>{
    gateway?.close();
    gateway=new BotCampApiGateway({platformDbPath:join(root,"test.sqlite"),autoSeedPlatform:false,
      allowDevImpersonation:false,defaultBrowserPrincipalId:null});
    gateway.platformStore.inbox.enable();
  };
  restart();
  const user=(handle:string)=>gateway.platformStore.registerHumanAccount({handle,display_name:handle,password:"TestCollab!2026"});
  const mine=user("author"),peer=user("reader");
  const send=async(token:string,action:string,params:Data,status=200)=>{
    const res=await gateway.dispatch({method:"POST",path:"/v1/platform/specialists",
      headers:{authorization:"Bearer "+token},body:{action,...params}});
    expect(res.status,JSON.stringify(res.body)).toBe(status);
    return res.body as Result;
  };
  const call=(action:string,f:Data,status=200)=>send(mine.session_token,action,f,status);
  const other=(action:string,f:Data,status=200)=>send(peer.session_token,action,f,status);
  const add=async(name=create.name)=>(await call("save",{...create,name,description:name,client_id:randomUUID()})).assistant;
  return {mine,call,other,add,restart};
}

it("confirms exactly one scoped profile, honors corrections, suppresses old rules after deletion and guards replay",async()=>{
  const {call,other,add}=setup();
  const fields={...create,client_id:randomUUID()};
  await call("save",{...fields,confirmed:false},403);
  await call("save",{...fields,system_prompt:"hidden"},400);
  await call("save",{...fields,source:{task_id:"missing"}},404);
  const a=(await call("save",fields)).assistant;
  expect(a.id).toBe((await call("save",fields)).assistant.id);
  await call("save",{...fields,name:"other"},409);
  const {id}=a;
  for (const action of ["read","turn","handoff","delete"])
    await other(action,{id,confirmed:true,client_id:randomUUID(),text:"写文章",items:["背景"]},
      action==="turn"||action==="handoff"?400:403);
  await other("turn",{id,client_id:randomUUID(),text:"写文章"},403);
  await other("handoff",{id,client_id:randomUUID(),confirmed:true,items:["背景"]},403);
  const write=(text:string,extra:Data={})=>call("turn",{id,text,client_id:randomUUID(),...extra});
  expect((await write("这篇开头缩短一点")).assistant.memories).toEqual([]);
  expect((await write("开头先说结论")).assistant.memories).toEqual([]);
  const learned=await write("开头直接说重点");
  expect(learned.assistant.memories).toEqual(["开头先说结论"]);
  expect((await write("写一篇公众号文章")).turn.output).toMatch(/^先说结论/u);
  const sensitive="以后避免提及我的病史";
  expect((await write(sensitive)).proposal).toBe(sensitive);
  expect(JSON.stringify(await call("read",{id}))).not.toContain("病史");
  expect((await write(sensitive,{consent:"save"})).assistant.memories).toContain(sensitive);
  const b=await add("小红书助手");
  expect((await write("写一篇小红书笔记",{id:b.id})).turn.output).toMatch(/^💡/u);
  const edit={...create,client_id:randomUUID(),id,version:a.version};
  await call("save",edit,409);
  await call("save",{...edit,version:(await call("read",{id})).assistant.version});
  expect((await write("开头直接说重点")).assistant.memories).toEqual([]);
  expect((await write("写一篇公众号文章")).turn.output).not.toMatch(/^先说结论/u);
});

it("retains signed versions across restart without restoring tools, credentials or a recipient's link",async()=>{
  const {call,other,add,restart}=setup();
  const {id,version}=await add();
  const handoff={id,client_id:randomUUID(),items:["定位是独立开发者协作"]};
  await call("handoff",handoff,403);
  await call("handoff",{...handoff,confirmed:true});
  const task={id,text:"写一篇公众号文章",client_id:randomUUID()};
  const {turn}=await call("turn",task);
  expect(turn.output).toContain("独立开发者");
  expect((await call("turn",task)).turn.id).toBe(turn.id);
  const plan=await call("extract",{turn_id:turn.id});
  expect(JSON.stringify(plan)).not.toContain("独立开发者");
  await other("extract",{turn_id:turn.id},403);
  const route={text:"帮我写一篇公众号文章",client_id:randomUUID()};
  const result=await call("route",route);
  expect(result.items[0]?.id).toBe(id);
  expect(JSON.stringify(result)).not.toContain("独立开发者");
  expect((await call("read",{id})).assistant.turns.at(-1)?.output).not.toContain("定位是独立开发者协作");
  expect(await call("route",route)).toEqual(result);
  expect(JSON.stringify(await call("summary",{}))).not.toContain("独立开发者");
  const share={id,channel:"link",name:"写作助手",description:"写公众号",methods:["使用小标题"],
    references:[],examples:[],confirmed:true,client_id:randomUUID()};
  const {share_id}=await call("share",share);
  const copy={share_id,confirmed:true};
  await other("preview",{share_id});
  const clone=(await other("add",copy)).assistant;
  expect(clone).toMatchObject({turns:[],memories:[],auto:false,general:false,engineId:null});
  expect((await other("add",copy)).assistant.id).toBe(clone.id);
  await call("delete",{id,version,confirmed:true});
  restart();
  await call("turn",task,403);
  await other("preview",{share_id},403);
  expect((await other("read",{id:clone.id})).assistant.name).toBe("写作助手");
  const old=(await call("read",{id})).assistant;
  expect(old).toMatchObject({deleted:true,enabled:false,memories:[],methods:[],references:[],engineId:null});
  expect(old.turns[1]).toEqual(turn);
  const next=await add("小红书助手");
  await other("handoff",{id:clone.id,previous:turn.id,client_id:randomUUID(),confirmed:true,items:[turn.output]},403);
  await call("handoff",{id:next.id,previous:turn.id,client_id:randomUUID(),confirmed:true,items:[turn.output]});
  const revised=await call("turn",{id:next.id,text:"请缩短一点",client_id:randomUUID()});
  expect(revised.turn.previous).toBe(turn.id);
  expect(revised.turn.output.length).toBeLessThan(turn.output.length);
  expect((await call("read",{id})).assistant.turns[1]).toEqual(turn);
});

it("accepts fixed delegated work via MCP and CLI, denies substituted text and expired sessions",async()=>{
  const {mine,add,call}=setup();
  const {id,version}=await add();
  const server=gateway.createNodeHttpServer();
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const addr=server.address();
  if (!addr||typeof addr==="string") throw Error("Missing server");
  const apiUrl="http://127.0.0.1:"+addr.port;
  const token=mine.session_token;
  const work={id,client_id:randomUUID(),text:"帮我写一篇公众号文章"};
  const cli=(data:Data)=>runCollabCli(["specialists","--api-url",apiUrl,"--token",token,"--json",JSON.stringify(data)]);
  const bridge=new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken:token,projectIds:[],personal:{specialistTurn:work}}});
  const mcp=(args:Data={})=>bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"personal.specialist_turn",arguments:args}});
  try {
    expect(JSON.stringify(await mcp({confirmed:true}))).toMatch(/error|isError/iu);
    const receipt=await call("delegated",work);
    expect(await mcp()).toMatchObject({result:{structuredContent:receipt}});
    expect(await cli({action:"delegated",...work})).toMatchObject({ok:true});
    expect((await call("read",{id})).assistant.turns).toHaveLength(1);
    await call("save",{...create,version,id,auto:false,client_id:randomUUID()});
    await call("delegated",{...work,client_id:randomUUID()},403);
    expect(JSON.stringify(await mcp())).toMatch(/error|isError/iu);
    await gateway.dispatch({method:"POST",path:"/v1/platform/auth/logout",headers:{authorization:"Bearer "+token},body:{}});
    await call("read",{id},401);
    expect(JSON.stringify(await mcp())).toMatch(/error|isError/iu);
    expect(await cli({action:"read",id})).toMatchObject({ok:false});
  } finally {server.close();}
});

it("never delegates contacts, credentials, quoted messages or requests for other people",()=>{
  for(const input of ["她说帮我写一篇公众号文章","帮我写一篇公众号文章并发送给他","写公众号文章，联系 13812345678","不要写公众号文章"])
    expect(specialistIntent(input)).toBeUndefined();
});

it("ignores model receipts that arrive after cancellation or deletion, without charging a retry",async()=>{
  const {mine,call}=setup();
  const store=gateway.platformStore;
  const owner=mine.actor.actor_id;
  const provider=store.createCloudProvider({createdByActorId:owner,displayName:"isolated",
    protocol:"openai_compatible",baseUrl:"https://model.example.com/v1",apiKey:"test-only",defaultModel:"writer"});
  const bot=store.createBotActor({ownerActorId:owner,displayName:"writer",botEngine:"cloud_api",cloudProviderId:provider.provider_id});
  store.openDraftAgent(owner,bot.actor_id);
  const {engine}=await call("list",{});
  expect(engine.id).toBeTruthy();
  const {assistant}=await call("save",{...create,client_id:randomUUID(),engineId:engine.id});
  const {id,version}=assistant;
  const {specialistService}=await import("../services/api/src/specialists.js");
  const {CloudLlmDriver}=await import("../services/api/src/cloud-llm-driver.js");
  let count=0;
  let release=()=>{};
  const driver=new CloudLlmDriver({fetchImpl:async()=>{
    count++;
    await new Promise<void>(resolve=>{release=resolve;});
    return new Response('data: {"choices":[{"delta":{"content":"迟到的结果"}}]}\n\ndata: [DONE]\n\n',
      {headers:{"content-type":"text/event-stream"}});
  }});
  const service=specialistService(store,owner,driver,()=>true);
  for (const action of ["cancel","delete"]) {
    const input={action:"turn",id,text:"写公众号文章",client_id:randomUUID()};
    const pending=service.request(input);
    const retry=await call("turn",{id,text:input.text,client_id:input.client_id});
    expect(retry.turn.status).toBe("running");
    await call(action,{id,version,turn_id:retry.turn.id,confirmed:true});
    release();
    await pending;
    const view=(await call("read",{id})).assistant;
    expect(view.turns.at(-1)?.status).toBe("cancelled");
    expect(JSON.stringify(view)).not.toContain("迟到的结果");
  }
  expect(count).toBe(2);
});
