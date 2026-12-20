import {createHash, randomBytes, randomUUID} from "node:crypto";
import {once} from "node:events";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, expect, it, vi} from "vitest";
import {BotCampApiGateway} from "../services/api/src/index.js";
import {collaborationFor} from "../services/api/src/a2a/v55-projects.js";
import {botRankFor} from "../services/api/src/botrank/service.js";
import {mobileRemoteEnabled} from "../services/api/src/mobile-remote.js";

const base="/v1/mcp/mobile";
const auth="/.well-known/oauth-authorization-server";
const meta="/.well-known/oauth-protected-resource"+base;
const client={name:"手机助手 <测试>",clientId:"mobile",redirectUri:"https://assistant.example/callback",
  scopes:["botrank.preview","botrank.list","personal.prompt","personal.sync","circle.discover","circle.suggest","project.review","botrank.delegate"]};
const buyerText="采购500个保温杯，必须定制包装，正常情况下单价不能超过20元，如果10天以内可以交货，可以接受23元，最晚30天交货。";
const sellerText="供应保温杯，单价22元，8天交货，支持定制包装，100个起订";
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for(const close of cleanup.splice(0)) await close();
});

async function setup(){
  const dir=mkdtempSync(join(tmpdir(),"remote-mcp-"));
  const gateway=new BotCampApiGateway({deploymentMode:"saas",autoSeedPlatform:false,
    platformDbPath:join(dir,"test.sqlite"),cleanWorkspaceBootstrap:true,allowDevImpersonation:false});
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  cleanup.push(async()=>{
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    gateway.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const addr=server.address();
  if(!addr||typeof addr==="string")throw Error("Missing server");
  const origin="http://127.0.0.1:"+addr.port;
  const store=gateway.platformStore;
  const user=(name:string)=>{
    const {actor,session_token}=store.registerHumanAccount({handle:name,display_name:name,password:randomUUID()+"Aa!"});
    return {id:actor.actor_id,session:session_token,cookie:"botcamp_session="+session_token};
  };
  const a=user("mobile_owner"),b=user("another_user");
  vi.stubEnv("BOTCAMP_REMOTE_MCP_ORIGIN",origin);
  vi.stubEnv("BOTCAMP_REMOTE_MCP_CLIENTS",JSON.stringify([client]));
  const verifier=randomBytes(32).toString("base64url");
  const request={
    response_type:"code",client_id:client.clientId,redirect_uri:client.redirectUri,state:randomUUID(),
    code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url"),
    resource:origin+base,scope:client.scopes.join(" "),
  };
  const get=(path:string,cookie="")=>fetch(origin+path,{headers:{cookie},redirect:"manual"});
  const form=(path:string,fields:Record<string,string>|URLSearchParams,cookie="",source=origin)=>
    fetch(origin+base+path,{method:"POST",redirect:"manual",body:new URLSearchParams(fields), headers:{origin:source,cookie}});
  const open=(patch:Record<string,string>={},cookie=a.cookie)=>
    get(base+"/authorize?"+new URLSearchParams({...request,...patch}).toString(),cookie);
  let lastPage="";
  async function consent(scope=request.scope){
    const page=await open({scope});
    expect(page.status).toBe(200);
    expect(page.headers.get("referrer-policy")).toBe("strict-origin");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html=await page.text();
    lastPage=html;
    expect(html).toContain("手机助手 &lt;测试&gt;");
    expect(html).not.toContain(a.session);
    const id=/name="request" value="([^"]+)"/.exec(html)?.[1];
    if(!id)throw Error("Missing approval form");
    return id;
  }
  async function approve(scopes:string[],audience="members"){
    const nonce=await consent();
    const p=new URLSearchParams({request:nonce,decision:"allow",audience});
    for(const scope of scopes)p.append("scope",scope);
    for(const target of ["project.review","botrank.delegate"]){
      if(!scopes.includes(target))continue;
      const value=lastPage.split('<select name="'+target+'"')[1]?.split("</select>")[0]?.match(/<option value="([\w-]+)">/)?.[1];
      if(!value)throw Error("Missing "+target+" choice");
      p.append(target,value);
    }
    const response=await form("/authorize",p,a.cookie);
    expect(response.status).toBe(303);
    const next=new URL(response.headers.get("location")??"");
    expect(next.origin+next.pathname).toBe(client.redirectUri);
    expect(next.searchParams.get("state")).toBe(request.state);
    expect(next.searchParams.get("iss")).toBe(origin);
    const code=next.searchParams.get("code");
    if(!code)throw Error("Missing code");
    return {grant_type:"authorization_code",code,client_id:client.clientId,redirect_uri:client.redirectUri,
      code_verifier:verifier,resource:origin+base};
  }
  async function issue(scopes:string[],audience="members"){
    const response=await form("/token",await approve(scopes,audience));
    expect(response.status).toBe(200);
    const json=await response.json() as {access_token:string};
    expect(json).toMatchObject({scope:scopes.join(" "),token_type:"Bearer",expires_in:600});
    expect(json.access_token).toMatch(/^bcrm_/);
    return json.access_token;
  }
  const rpc=(token:string,method:string,params:unknown={},headers:Record<string,string>={})=>
    fetch(origin+base,{method:"POST",headers:{"content-type":"application/json",
      accept:"application/json, text/event-stream",authorization:"Bearer "+token,...headers},
      body:JSON.stringify({jsonrpc:"2.0",...(!method.startsWith("notifications/")?{id:1}:{}),method,params})});
  const tool=async(auth:string,name:string,args:unknown={})=>
    (await rpc(auth,"tools/call",{name,arguments:args})).json() as Promise<unknown>;
  return {store,a,b,origin,form,open,consent,approve,issue,rpc,tool,get,verifier};
}

it("is opt-in and advertises a single origin with RFC 9728 discovery, S256 and a pre-registered public client",async()=>{
  const {get,origin,a,store}=await setup();
  const challenge=await get(base,a.cookie);
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("www-authenticate")).toContain(origin+meta);
  expect(await (await get(meta)).json()).toMatchObject({resource:origin+base,authorization_servers:[origin]});
  expect(await (await get(auth)).json()).toMatchObject({issuer:origin,authorization_endpoint:origin+base+"/authorize",
    token_endpoint:origin+base+"/token",code_challenge_methods_supported:["S256"]});
  expect(mobileRemoteEnabled(store)).toBe(true);
  for(const env of ["","[]",JSON.stringify([{...client,redirectUri:"http://app.example/callback"}]),
    JSON.stringify([{...client,redirectUri:origin+"/same-host"}]),
    JSON.stringify([{...client,scopes:["botrank.publish"]}]),JSON.stringify([client,client])]){
    vi.stubEnv("BOTCAMP_REMOTE_MCP_CLIENTS",env);
    expect((await get(meta)).status).toBe(404);
    expect(mobileRemoteEnabled(store)).toBe(false);
  }
  vi.stubEnv("BOTCAMP_REMOTE_MCP_CLIENTS",JSON.stringify([client]));
  vi.stubEnv("BOTCAMP_REMOTE_MCP_ORIGIN","https://botcamp.example");
  expect((await get(auth)).status).toBe(403);
});

it("requires exact audience, registered callback, signed-in human and a one-time same-origin consent",async()=>{
  const {open,consent,a,b,form}=await setup();
  for(const patch of [{client_id:"other"},{redirect_uri:client.redirectUri+"/other"},{code_challenge_method:"plain"},
    {resource:"https://elsewhere.example"},{scope:"botrank.publish"},{state:""}]){
    expect((await open(patch)).status).toBe(400);
  }
  const signedOut=await (await open({},"")).text();
  expect(signedOut).toContain("登录");
  expect(signedOut).not.toContain('name="request"');
  const request=await consent("personal.prompt");
  const decision={request,decision:"allow",scope:"personal.prompt"};
  const empty=await form("/authorize",{request,decision:"allow"},a.cookie);
  expect(empty.status).toBe(400);
  expect(await empty.text()).toContain("请勾选至少一项操作");
  expect((await form("/authorize",decision,b.cookie)).status).toBe(403);
  expect((await form("/authorize",decision,a.cookie,"https://other.example")).status).toBe(403);
  expect((await form("/authorize",{...decision,scope:"botrank.list"},a.cookie)).status).toBe(400);
  const denied=await form("/authorize",{request,decision:"deny"},a.cookie);
  expect(denied.headers.get("location")).toContain("error=access_denied");
  expect((await form("/authorize",decision,a.cookie)).status).toBe(403);
});

it("binds the code to the client, verifier and resource, permitting one exchange under concurrent submissions",async()=>{
  const {approve,form}=await setup();
  const data=await approve(["personal.prompt"]);
  for(const invalid of [{client_id:"different"},{redirect_uri:client.redirectUri+"/different"},
    {resource:""},{code_verifier:randomBytes(32).toString("base64url")}]){
    expect((await form("/token",{...data,...invalid})).status).toBe(400);
  }
  const outcomes=await Promise.all([form("/token",data),form("/token",data)]);
  expect(outcomes.map(r=>r.status).sort()).toEqual([200,400]);
});

it("initializes over HTTP, narrows tools to the granted scopes and never grants publishing authority",async()=>{
  const {a,origin,issue,rpc,tool,store}=await setup();
  const token=await issue(["personal.prompt","botrank.preview"]);
  const init=await rpc(token,"initialize",{protocolVersion:"2025-06-18",clientInfo:{name:"tester",version:"1"},capabilities:{}});
  expect(await init.json()).toMatchObject({id:1,result:{protocolVersion:"2025-06-18",capabilities:{tools:{listChanged:false}}}});
  expect((await rpc(token,"notifications/initialized")).status).toBe(202);
  expect((await rpc(token,"ping",{},{"mcp-protocol-version":"not-supported"})).status).toBe(400);
  expect((await rpc(token,"ping",{},{origin:"https://other.example"})).status).toBe(403);
  expect((await rpc(a.session,"tools/list")).status).toBe(401);
  const list=await (await rpc(token,"tools/list")).json();
  expect(list).toMatchObject({result:{tools:[{name:"personal.prompt"},{name:"botrank.preview"}]}});
  const template=await tool(token,"personal.prompt",{source:"豆包"});
  expect(JSON.stringify(template)).toContain("来源为 豆包");
  const summary=await tool(token,"botrank.preview",{text:buyerText});
  expect(summary).toMatchObject({result:{structuredContent:{status:"pending_owner_review",draft:{domain:"trade"}}}});
  expect(JSON.stringify(summary)).not.toContain(a.id);
  expect(JSON.stringify(summary)).not.toContain("draftId");
  expect((await botRankFor(store).request(a.id,{kind:"list"})).intents).toHaveLength(0);
  for(const name of ["personal.list","botrank.publish","botrank.list","circle.view","project.approve","agent.run"]){
    expect(await tool(token,name)).toMatchObject({error:{code:-32602}});
  }
  for(const extra of [{circleId:"outside"},{model:"cloud"},{confirmed:true},{agentId:"other"},{previousId:"raw"}]){
    expect(await tool(token,"botrank.preview",{text:buyerText,...extra})).toMatchObject({error:{code:-32602}});
  }
  const elsewhere=await fetch(origin+"/v1/platform/botrank",{method:"POST",headers:{"content-type":"application/json",
    authorization:"Bearer "+token},body:JSON.stringify({kind:"list"})});
  expect(elsewhere.status).toBe(401);
});

it("submits a selected draft only with separate mobile consent and never returns private records",async()=>{
  const {a,b,store,issue,rpc,tool,form,open}=await setup();
  const text="我想找一位周末在杭州打网球的搭子。";
  const packet=JSON.stringify({format:"botcamp.sync",version:1,source:"doubao",coverage:"partial",
    items:[{op:"add",kind:"need",text,quote:text,basis:"explicit"}]});
  const page=await (await open({scope:"personal.sync"})).text();
  expect(page).toContain("私人待核对列表");
  expect(page).not.toContain("checked");
  const prompt=await issue(["personal.prompt"]);
  const denied={error:{code:-32602}};
  expect(await tool(prompt,"personal.sync",{packet})).toMatchObject(denied);
  for (const source of ["codex","claude"]) {
    const template=await tool(prompt,"personal.prompt",{source,mode:"scheduled"});
    expect(template).toMatchObject({result:{structuredContent:{template:expect.stringContaining('"source":"'+source+'"')}}});
    expect(JSON.stringify(template)).toContain("21:00");
  }
  for (const bad of [{mode:"once"},{source:"claude",mode:"hourly"},{source:"codex",mode:"once",confirmed:true}]) {
    expect(await tool(prompt,"personal.prompt",bad)).toMatchObject(denied);
  }
  const token=await issue(["personal.sync"]);
  expect(await (await rpc(token,"tools/list")).json()).toMatchObject({
    result:{tools:[{name:"personal.sync",annotations:{readOnlyHint:false}}]},
  });
  for(const name of ["personal.list","personal.approve","personal.sync.decide","personal.sync.list","personal.prompt"]) {
    expect(await tool(token,name,{packet})).toMatchObject(denied);
  }
  for(const extra of [{circleId:"elsewhere"},{original:"private"},{confirmed:true},{actor:a.id}]){
    expect(await tool(token,"personal.sync",{packet,...extra})).toMatchObject(denied);
  }
  const invalid=await tool(token,"personal.sync",{packet:JSON.stringify({...JSON.parse(packet),confirmed:true})});
  expect(invalid).toMatchObject({result:{isError:true}});
  expect(JSON.stringify(invalid)).not.toContain(text);
  const service=botRankFor(store);
  expect(service.memorySync(a.id,{kind:"list"}).pending).toEqual([]);
  const receipt=await tool(token,"personal.sync",{packet});
  expect(receipt).toMatchObject({result:{structuredContent:{status:"pending_owner_review"}}});
  expect(JSON.stringify(receipt)).not.toContain(text);
  expect(service.memorySync(a.id,{kind:"list"}).pending).toMatchObject([{channel:"mcp",item:{text}}]);
  for (const source of ["codex","claude"]) {
    const selected=JSON.stringify({...JSON.parse(packet),source});
    expect(await tool(token,"personal.sync",{packet:selected}))
      .toMatchObject({result:{structuredContent:{status:"pending_owner_review"}}});
    expect(service.memorySync(a.id,{kind:"list"}).pending)
      .toContainEqual(expect.objectContaining({channel:"mcp",source}));
  }
  expect(service.personal(a.id,{kind:"list"}).items).toEqual([]);
  expect(service.memorySync(b.id,{kind:"list"}).pending).toEqual([]);
  expect((await form("/revoke",{client_id:client.clientId,token})).status).toBe(200);
  expect((await rpc(token,"tools/call",{name:"personal.sync",arguments:{packet}})).status).toBe(401);
});

it("shares only approved match summaries and never discloses the raw requirement or a counterparty handle",async()=>{
  const {a,b,store,tool,issue}=await setup();
  for (const [id,text,summary] of [[b.id,sellerText,"工厂供货"],[a.id,buyerText,"保温杯需求"]] as const) {
    const draft=await botRankFor(store).request(id,{kind:"preview",text});
    await botRankFor(store).request(id,{kind:"publish",confirmed:true,alias:"匿名",draftId:draft.draftId,summary,disclosed:[]});
  }
  const result=await tool(await issue(["botrank.list"]),"botrank.list");
  expect(result).toMatchObject({result:{structuredContent:{intents:[{summary:"保温杯需求"}],cards:[{summary:"工厂供货",status:"SATISFIED"}]}}});
  for (const field of [a.id,b.id,sellerText,buyerText,"another_user","unit_price","capability","recommendationId"]) {
    expect(JSON.stringify(result)).not.toContain(field);
  }
});

it("applies one joined circle and re-checks membership for each operation",async()=>{
  const {a,b,store,issue,tool}=await setup();
  const created=store.circleHub(b.id,{kind:"create",name:"杭州网球",description:"周末",confirmed:true,
    policy:{template:"buddy",region:"only",city:"杭州",tags:["网球"],admission:"open",fields:[],rules:"打球",
      kinds:["buddy","event"],autoMatch:true,moderate:false}});
  const id=created.circle?.id;
  if(!id)throw Error("No circle");
  store.circleHub(a.id,{kind:"join",circleId:id,confirmed:true});
  const token=await issue(["circle.discover","circle.suggest","botrank.list"],id);
  const directory=await tool(token,"circle.discover",{query:"网球"});
  expect(directory).toMatchObject({result:{structuredContent:{circles:[{name:"杭州网球"}]}}});
  expect(JSON.stringify(directory)).not.toMatch(/joined|role|governance|profile/);
  const args={text:"杭州周六打网球，希望找个球友"};
  expect(await tool(token,"circle.suggest",args)).toMatchObject({result:{structuredContent:{status:"pending_owner_review",
    suggestion:{method:"local-rules"}}}});
  expect(await tool(token,"circle.suggest",{...args,circleId:"other"})).toMatchObject({error:{code:-32602}});
  const write=await issue(["personal.sync"],id);
  const packet=JSON.stringify({format:"botcamp.sync",version:1,source:"chatgpt",coverage:"current",
    items:[{op:"add",kind:"need",text:args.text,quote:args.text,basis:"explicit"}]});
  expect(await tool(write,"personal.sync",{packet})).toMatchObject({result:{structuredContent:{status:"pending_owner_review"}}});
  expect(botRankFor(store).memorySync(a.id,{kind:"list"}).pending).toEqual([]);
  expect(botRankFor(store).memorySync(a.id,{kind:"list",circleId:id}).pending).toMatchObject([{item:args}]);
  expect(store.circleHub(b.id,{kind:"view",circleId:id}).listings).toHaveLength(0);
  store.circleHub(b.id,{kind:"remove",confirmed:true,circleId:id,handle:"mobile_owner"});
  expect(await tool(write,"personal.sync",{packet})).toMatchObject({result:{isError:true}});
  expect(await tool(token,"circle.suggest",args)).toMatchObject({result:{isError:true}});
  expect(await tool(token,"botrank.list")).toMatchObject({result:{isError:true}});
});

it("revokes from the owner page and RFC 7009 endpoint and honors logout",async()=>{
  const {a,b,get,issue,rpc,store,form}=await setup();
  const token=await issue(["personal.prompt"]);
  const html=await (await get(base+"/grants",a.cookie)).text();
  expect(html).not.toContain(token);
  const id=/name="id" value="([^"]+)"/.exec(html)?.[1];
  if(!id)throw Error("Missing grant id");
  expect(await (await get(base+"/grants",b.cookie)).text()).not.toContain(id);
  const revoke={id,decision:"revoke"};
  expect((await form("/grants",revoke,b.cookie)).status).toBe(400);
  expect((await rpc(token,"ping")).status).toBe(200);
  expect((await form("/grants",revoke,a.cookie)).status).toBe(303);
  expect((await rpc(token,"ping")).status).toBe(401);
  const current=await issue(["botrank.preview"]);
  expect((await form("/revoke",{client_id:client.clientId,token:current})).status).toBe(200);
  expect((await rpc(current,"ping")).status).toBe(401);
  const last=await issue(["personal.prompt"]);
  store.revokeSessionToken(a.session);
  expect((await rpc(last,"ping")).status).toBe(401);
});

it("rejects expired access tokens and authorization codes, rotating all grants on configuration change",async()=>{
  const {rpc,issue,approve,form}=await setup();
  const first=await issue(["personal.prompt"]);
  vi.stubEnv("BOTCAMP_REMOTE_MCP_CLIENTS",JSON.stringify([client,{...client,clientId:"new-client",name:"新助手"}]));
  expect((await rpc(first,"ping")).status).toBe(401);
  const token=await issue(["personal.prompt"]);
  const code=await approve(["botrank.preview"]);
  vi.spyOn(Date,"now").mockReturnValue(Date.now()+61000);
  expect((await form("/token",code)).status).toBe(400);
  expect((await rpc(token,"ping")).status).toBe(200);
  vi.spyOn(Date,"now").mockReturnValue(Date.now()+600000);
  expect((await rpc(token,"ping")).status).toBe(401);
});

it("allows just one tentative relay of pre-approved alternatives for one match, never a new price or confirmation",async()=>{
  const {a,b,store,issue,tool,consent,form}=await setup();
  const rank=botRankFor(store);
  for (const [id,text,summary] of [[b.id,sellerText,"工厂"],[a.id,buyerText,"采购"]] as const) {
    const draft=await rank.request(id,{kind:"preview",text});
    await rank.request(id,{kind:"publish",confirmed:true,alias:"匿名",draftId:draft.draftId,summary,
      autonomy:id===a.id?"propose":"none",disclosed:[]});
  }
  const matchId=(await rank.request(a.id,{kind:"list"})).cards[0]?.matchId;
  const negotiate=async(owner:string,action:object)=>
    (await rank.request(owner,{kind:"negotiate",confirmed:true,matchId,action})).negotiation;
  await negotiate(b.id,{op:"open"});
  const scope="botrank.delegate";
  const notAllowed=await consent(scope);
  expect((await form("/authorize",{request:notAllowed,decision:"allow",scope,[scope]:"missing"},a.cookie)).status).toBe(403);
  const terms={scope:"定制包装保温杯",priceMinor:2200,currency:"CNY",quantity:500,unit:"个",deliveryDays:8};
  const policy={currency:"CNY",maxPriceMinor:2377,alternatives:[terms]};
  await negotiate(a.id,{op:"policy",version:1,policy});
  const old=await issue([scope]);
  await negotiate(a.id,{op:"policy",version:2,policy});
  expect(await tool(old,scope)).toMatchObject({result:{isError:true}});
  const token=await issue([scope]);
  for(const args of [{matchId},{terms},{version:3},{op:"confirm"}]){
    expect(await tool(token,scope,args)).toMatchObject({error:{code:-32602}});
  }
  const result=await tool(token,scope);
  expect(result).toMatchObject({result:{structuredContent:{status:"tentative_sent",formal:false,version:4}}});
  expect(JSON.stringify(result)).not.toMatch(/policy|2377|2200|alternatives/);
  expect(await tool(token,scope)).toMatchObject({result:{isError:true}});
  const view=await negotiate(b.id,{op:"view"});
  expect(view?.rounds).toHaveLength(1);
  expect(view?.rounds[0]).toMatchObject({formal:false,source:"agent",proposals:[{terms}]});
  expect(view?.state).toBe("open");
});

it("pins only the selected merged project revision, hides private notes and rejects a returned revision",async()=>{
  const {a,b,store,issue,tool,consent,form}=await setup();
  const service=collaborationFor(store);
  for(const owner of [a.id,b.id]){
    const host=owner===a.id;
    service.act(owner,{kind:"save",intent:{
      alias:host?"产品方":"活动方",goal:host?"增长":"实操课",
      offers:host?["试用产品"]:["社群成员"],needs:host?["试用团队"]:["实操课题"],
      availability:"本周",term:"either",modes:["workshop"],confirmed:true,proof:"私人材料",
      sharing:{audience:"members",relay:["goal","offers","needs","availability"],identity:"alias",
        prechat:true,expiresAt:new Date(Date.now()+864000000).toISOString()},
    }});
  }
  const opportunityId=service.home(b.id).discovery.opportunities[0]?.opportunityId;
  service.act(a.id,{kind:"invite",opportunityId,text:"共同准备工作坊"});
  const projectId=service.home(a.id).projects[0]?.id;
  service.act(b.id,{kind:"accept",projectId});
  service.act(a.id,{kind:"message",projectId,text:"群聊秘密"});
  service.act(a.id,{kind:"message",projectId,text:"@青禾 @海星 请写活动手册"});
  for(const owner of [a.id,b.id]){
    service.act(owner,{kind:"grant",projectId,round:1,provider:"manual",confirmed:true});
  }
  for(const [owner,text] of [[a.id,"双方分工"],[a.id,"甲的初稿"],[b.id,"乙的初稿"],[a.id,"共同成果"],[b.id,"复核意见"]] as const){
    const stepId=service.home(owner).projects[0]?.manualStep?.id;
    expect(stepId).toBeTruthy();
    service.act(owner,{kind:"submit-step",projectId,round:1,confirmed:true,stepId,text});
  }
  const scope="project.review";
  const request=await consent(scope);
  expect((await form("/authorize",{request,decision:"allow",scope,[scope]:"arbitrary"},a.cookie)).status).toBe(403);
  const token=await issue([scope]);
  expect(await tool(token,scope,{projectId})).toMatchObject({error:{code:-32602}});
  expect(await tool(token,"project.approve")).toMatchObject({error:{code:-32602}});
  const result=await tool(token,scope);
  expect(result).toMatchObject({result:{structuredContent:{text:"共同成果",phase:"review",needsReview:true,mineAccepted:false}}});
  expect(JSON.stringify(result)).not.toMatch(/私人材料|群聊秘密|初稿|复核意见|消息|receipt/);
  const hash=service.home(a.id).projects[0]?.artifact?.hash;
  service.act(a.id,{kind:"approve",projectId,hash,round:1});
  expect(await tool(token,scope)).toMatchObject({result:{structuredContent:{needsReview:false,mineAccepted:true}}});
  service.act(b.id,{kind:"revise",projectId,hash,round:1});
  expect(await tool(token,scope)).toMatchObject({result:{isError:true}});
});

it("narrows SEP-835 SDK discovery scopes to the client registration and the owner's actual selection",async()=>{
  const {a,get,open,consent,form,tool,verifier}=await setup();
  const narrow={...client,scopes:["personal.prompt","botrank.preview"]};
  const other={...client,clientId:"another",scopes:["project.review","botrank.delegate"]};
  vi.stubEnv("BOTCAMP_REMOTE_MCP_CLIENTS",JSON.stringify([narrow,other]));
  const metadata=await (await get(meta)).json() as {scopes_supported:string[]; resource:string};
  const scope=metadata.scopes_supported.join(" ");
  expect(scope).toBe("personal.prompt botrank.preview project.review botrank.delegate");
  expect((await open({scope:"botrank.delegate"})).status).toBe(400);
  expect((await open({scope:scope+" botrank.publish"})).status).toBe(400);
  expect((await open({scope:scope+" personal.prompt"})).status).toBe(400);
  const html=await (await open({scope})).text();
  expect(html).toContain('value="personal.prompt"');
  expect(html).toContain('value="botrank.preview"');
  expect(html).not.toMatch(/project\.review|botrank\.delegate/);
  const request=await consent(scope);
  const decision={request,decision:"allow",scope:"personal.prompt"};
  const changed=new URLSearchParams(decision);
  changed.append("scope","botrank.delegate");
  expect((await form("/authorize",changed,a.cookie)).status).toBe(400);
  const allowed=await form("/authorize",decision,a.cookie);
  expect(allowed.status).toBe(303);
  const code=new URL(allowed.headers.get("location")??"").searchParams.get("code");
  if (!code) throw Error("No authorization");
  const response=await form("/token",{grant_type:"authorization_code",code,client_id:client.clientId,
    redirect_uri:client.redirectUri,resource:metadata.resource,code_verifier:verifier});
  const auth=await response.json() as {access_token:string;scope:string};
  expect(auth.scope).toBe("personal.prompt");
  expect(await tool(auth.access_token,"personal.prompt")).toHaveProperty("result");
  for(const unavailable of ["botrank.preview","project.review","botrank.delegate"]){
    expect(await tool(auth.access_token,unavailable)).toMatchObject({error:{code:-32602}});
  }
});
