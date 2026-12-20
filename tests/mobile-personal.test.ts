import { afterEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { isPostgres } from "../services/api/src/storage/postgres.js";
import { rankContext } from "../services/api/src/storage/pg-runtime.js";
import { atomic } from "../services/api/src/botrank/store.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { parsePersonalSummary, personalPrompt, type PersonalEntry, type PersonalView } from "../packages/contracts/src/index.js";
import { parseMobileEntry } from "../apps/web/src/client/mobile-entry.js";

function required<T>(item:T|undefined):T{if(item===undefined)throw Error("Missing value");return item;}
const tasks:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();for (const f of tasks.splice(0)) await f();});
const note="杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内";
const item:PersonalEntry={kind:"need",text:note,basis:"explicit",source:"豆包",scope:"private",days:2};
const save={kind:"save",items:[item],confirmed:true};
const matching={...item,scope:"matching" as const};
const approved={...save,items:[matching]};
const publish=(draftId?:string)=>({kind:"publish",confirmed:true,draftId,alias:"小吴",summary:"周六网球",disclosed:["city"]});

async function scenario(){
  const root=mkdtempSync(join(tmpdir(),"bc-mobile-archive-")),path=join(root,"db.sqlite");
  const gateway=new BotCampApiGateway({deploymentMode:"saas",platformDbPath:path,autoSeedPlatform:false,
    cleanWorkspaceBootstrap:true,allowDevImpersonation:false});
  const store=gateway.platformStore,db=store.getDatabaseHandle();
  const server=gateway.createNodeHttpServer().listen(0,"127.0.0.1");
  await once(server,"listening");
  tasks.push(async()=>{
    server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));
    gateway.close();rmSync(root,{recursive:true,force:true});
  });
  const addr=server.address();
  if(!addr||typeof addr==="string")throw Error("missing server");
  const apiUrl="http://127.0.0.1:"+addr.port;
  function account(handle:string){
    const {actor,session_token:token}=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"Ax1!"});
    const owner=actor.actor_id;
    const request=async (data:object,status=200,query="")=>{
      const r=await fetch(apiUrl+"/v1/platform/personal-agent"+query,{
        method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(data)});
      expect(r.status).toBe(status);
      if(status===200)expect(r.headers.get("cache-control")).toContain("no-store");
      return await r.json() as PersonalView;
    };
    const cli=(input:object,local=false)=>runCollabCli(["personal","--token",token,"--json",JSON.stringify(input),
      ...(local?(isPostgres(db)?["--postgres"]:["--db-path",path]):["--api-url",apiUrl])]);
    const mcp=(grant=false)=>{
      const bridge=new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken:token,projectIds:[],
        ...(grant?{personal:{drafts:true,pendingCount:true}}:{})}});
      return (name:string,args:object={})=>bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
        params:{name:"personal."+name,arguments:args}});
    };
    return {owner,request,cli,mcp,rank:(a:object,delegated=false)=>botRankFor(store).request(owner,a,()=>true,delegated)};
  }
  return {a:account("owner_mobile"),b:account("guest_mobile"),db,apiUrl};
}

it("treats a model answer as untrusted content with no authority, even in a JSON fence",()=>{
  const body={items:[{...matching,days:365,verified:true,confirmed:true,owner:"other",agentId:"foreign"},
    {...item,basis:"guess",kind:"interest"}]};
  const text="\x60\x60\x60json\n"+JSON.stringify(body)+"\n\x60\x60\x60";
  expect(parsePersonalSummary(text,"ChatGPT")).toEqual([
    {...item,days:30,source:"ChatGPT"},{...item,kind:"interest",basis:"inferred",days:30,source:"ChatGPT"}]);
  const condition="采购保温杯，单价20元，\n10天内可接受23元。";
  expect(parsePersonalSummary(condition,"Kimi")).toMatchObject([{kind:"need",text:condition,scope:"private",basis:"inferred"}]);
  for(const bad of ["{","[]{}","x".repeat(801),"密码：不要上传",JSON.stringify([{kind:"publish",text:"yes"}]),
    JSON.stringify(Array(31).fill(item))])expect(()=>parsePersonalSummary(bad,"AI")).toThrow();
  expect(personalPrompt("豆包")).toContain("inferred");
});
it("preserves text including delimiters and astral characters, never executes a share as a URL",()=>{
  const text=" 记录 + 3 #你好🍀\nhttps://example.test/?scope=all&a=b ";
  expect(parseMobileEntry("#bc-share="+encodeURIComponent(text))).toEqual({kind:"share",text});
  for(const bad of ["%zz","%00"," ",encodeURIComponent("🎾".repeat(2001))])
    expect(parseMobileEntry("#bc-share="+bad)).toEqual({kind:"invalid"});
  expect(parseMobileEntry("#other")).toBeNull();
  expect(parseMobileEntry("#bc-notifications")).toEqual({kind:"notifications"});
});
it("keeps the archive human-only across HTTP, CLI and MCP and scopes reads to the owner",async()=>{
  const {a,b,apiUrl,db}=await scenario();
  expect((await fetch(apiUrl+"/v1/platform/personal-agent",{method:"POST"})).status).toBe(401);
  await a.request(save,403,"?token=no");
  await a.request({...save,confirmed:false},403);
  await a.request({...save,items:[item,{...item,days:0}]},400);
  expect((await a.request({kind:"list"})).items).toHaveLength(0);
  const one=await a.request(save);
  expect(one.items).toHaveLength(1);
  expect((await a.request(approved)).items[0]?.scope).toBe("private"); // no grant on duplicate import
  for(const local of [true,false])expect(await a.cli({kind:"list"},local)).toMatchObject({ok:true,data:{items:one.items}});
  expect((await b.request({kind:"list"})).items).toEqual([]);
  const first=required(one.items[0]);
  await b.request({kind:"delete",id:first.id,version:first.version,confirmed:true},409);
  await expect(b.rank({kind:"preview",text:note,personalRef:first})).rejects.toMatchObject({httpStatus:409});
  await expect(a.rank({kind:"preview",text:note,personalRef:first})).rejects.toMatchObject({httpStatus:403});
  if(isPostgres(db))expect(atomic(db,()=>rankContext(db,b.owner,"members",
    ()=>db.prepare("SELECT * FROM br_personal WHERE id=?").get(first.id)))).toBeUndefined();
  const forbid={error:{data:{http_status:403}}};
  expect(await a.mcp()("prompt")).toMatchObject(forbid);
  const mcp=a.mcp(true);
  expect(await mcp("prompt",{source:"Kimi"})).toMatchObject({result:{structuredContent:{prompt:personalPrompt("Kimi")}}});
  expect(await mcp("parse",{text:note})).toMatchObject({result:{structuredContent:{items:[{text:note,scope:"private"}]}}});
  expect(await mcp("pending")).toMatchObject({result:{structuredContent:{pendingCount:0}}});
  for(const op of ["publish","list","delete","replace","save"])expect(await mcp(op)).toMatchObject(forbid);
  expect(await mcp("parse",{text:note,confirmed:true})).toMatchObject(forbid);
  expect((await a.request({kind:"list"})).revision).toBe(one.revision);
});
it("survives replay, rejects stale updates and clears only the user's displayed revision",async()=>{
  const {a}=await scenario();
  const saved=await Promise.all([a.request(save),a.request(save)]);
  expect(saved[1]?.revision).toBe(saved[0]?.revision);
  const first=required(saved[0].items[0]);
  const command={kind:"replace",id:first.id,version:first.version,item:matching,confirmed:true};
  const fresh=await a.request(command);
  await a.request(command,409);
  await a.request({kind:"clear",confirmed:true,revision:saved[0].revision},409);
  const merged=await a.request({...save,items:[item,{...item,text:"我负责视频生成",kind:"ability",source:"Claude"}]});
  expect(merged.items).toHaveLength(2);
  expect(merged.items.find(i=>i.id===first.id)).toEqual(fresh.items[0]);
  expect((await a.request({kind:"clear",confirmed:true,revision:merged.revision})).items).toEqual([]);
});
it("binds corrections to the selected version, removes pending and active matches on revoke and never reveals the source",async()=>{
  const {a,b,db}=await scenario();
  const entry=required((await a.request(approved)).items[0]);
  const personalRef={id:entry.id,version:entry.version};
  const preview={kind:"preview",text:note,personalRef};
  await expect(a.rank(preview,true)).rejects.toMatchObject({httpStatus:403});
  const {draftId}=await a.rank(preview);
  const active=await a.rank(publish(draftId));
  expect(active.intents[0]).toMatchObject({expiresAt:entry.expiresAt,personalBound:true});
  expect((await a.rank({kind:"list"},true)).intents[0]).not.toHaveProperty("personalBound");
  const peer=await b.rank({kind:"preview",text:"杭州周六上午网球4.0级，只打单打，水平差0.5以内"});
  const {cards}=await b.rank({...publish(peer.draftId),alias:"小李"});
  expect(cards[0]?.status).toBe("SATISFIED");
  expect(JSON.stringify(cards)).not.toContain(entry.source);
  expect(JSON.stringify(cards)).not.toContain(entry.id);
  const update=await a.rank({kind:"preview",previousId:active.intentId,text:"差距改成1.0以内"});
  const modified=await a.rank({...publish(update.draftId),summary:"周六上午打网球"});
  expect(modified.intents[0]?.personalBound).toBe(true);
  const pending=await a.rank(preview);
  await a.request({kind:"replace",...personalRef,item,confirmed:true});
  await expect(a.rank(publish(pending.draftId))).rejects.toMatchObject({httpStatus:409});
  expect((await b.rank({kind:"list"})).cards).toEqual([]);
  expect(db.prepare("SELECT id FROM br_intents WHERE owner=? AND status='active'").all(a.owner)).toEqual([]);
  expect(db.prepare("SELECT memory FROM br_personal_links WHERE owner=?").all(a.owner)).toEqual([]);
});
it("enforces expiry without a sweep and purges expired source records on next access",async()=>{
  const {a}=await scenario();
  const first=required((await a.request(approved)).items[0]);
  const request={kind:"preview",text:note,personalRef:{id:first.id,version:first.version}};
  const draft=await a.rank(request);
  await a.rank(publish(draft.draftId));
  vi.spyOn(Date,"now").mockReturnValue(first.expiresAt+1);
  await expect(a.rank(request)).rejects.toMatchObject({httpStatus:409});
  expect((await a.rank({kind:"list"})).intents).toEqual([]);
  expect((await a.request({kind:"list"})).items).toEqual([]);
});

it("serves conditional reads without sending private text and never reuses another owner's revision",async()=>{
  const {a,b}=await scenario();
  const saved=await a.request(save);
  const check={kind:"list",ifRevision:saved.revision};
  const known=saved.items.map(({id,version})=>({id,version}));
  const unchanged=await a.request(check);
  expect(await a.request({...check,known})).toEqual(unchanged);
  await a.request({...check,known:saved.items},400);
  expect(await b.request({...check,known})).toEqual(await b.request({kind:"list"}));
  expect(unchanged).toMatchObject({items:[],revision:saved.revision,delta:{base:saved.revision}});
  expect(JSON.stringify(unchanged)).not.toContain(note);
  for(const local of [true,false]){
    expect(await a.cli(check,local)).toMatchObject({ok:true,data:{items:[],revision:saved.revision,delta:{base:saved.revision}}});
    expect(await a.cli({...check,known},local)).toMatchObject({ok:true,data:{items:[],delta:{base:saved.revision}}});
    expect(await a.cli({...check,known:saved.items},local)).toMatchObject({ok:false,error:{http_status:400}});
    expect(await a.cli({kind:"list",ifRevision:note},local)).toMatchObject({ok:false,error:{http_status:400}});
  }
  await a.request({kind:"list",ifRevision:[saved.revision]},400);
  const other=await b.request(check);
  expect(other.items).toEqual([]);
  expect(other).not.toHaveProperty("delta");
  expect(other.revision).not.toEqual(saved.revision);
  const { notice, ...snapshot } = saved;
  expect(notice).toContain("新增 1 条");
  expect(await a.request({kind:"list"})).toEqual(snapshot);
});

it("keeps a long search independent of a second search whose underlying source expires",async()=>{
  const {a}=await scenario();
  const first=required((await a.request(approved)).items[0]);
  const draft=await a.rank({kind:"preview",text:note,personalRef:{id:first.id,version:first.version}});
  const bound=await a.rank({...publish(draft.draftId),longTerm:true});
  expect(bound.intents[0]).toMatchObject({expiresAt:first.expiresAt,personalBound:true,longTerm:true});
  const second=await a.rank({kind:"preview",text:"杭州长期找技术合伙人"});
  const active=await a.rank({...publish(second.draftId),summary:"杭州长期找技术合伙人",longTerm:true,disclosed:[]});
  vi.spyOn(Date,"now").mockReturnValue(first.expiresAt+1);
  const view=await a.rank({kind:"searchHistory"});
  expect(view.ended).toEqual([]);
  expect(view.intents.map(i=>i.intentId)).toEqual([active.intentId]);
  expect(JSON.stringify(view)).not.toContain("网球");
  await expect(a.rank({kind:"search",op:"restart",intentId:bound.intentId,revision:2,requestId:"retry"})).rejects.toThrow();
});
