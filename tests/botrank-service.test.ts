import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { CloudLlmDriver } from "../services/api/src/cloud-llm-driver.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { memberProfile } from "../services/api/src/member-profile.js";
import { ownerRecords } from "../services/api/src/collaboration-records.js";
import { privacyRequest } from "../services/api/src/privacy.js";
import type { RankView, BotRankNegotiationAction, CollaborationMcpScope } from "../packages/contracts/src/index.js";
import { previewCapabilities } from "../packages/contracts/src/index.js";

const cleanup:(()=>Promise<void>|void)[]=[];
afterEach(async()=>{
  vi.restoreAllMocks();
  for(const f of cleanup.splice(0).reverse())await f();
});
async function network(){
  const root=mkdtempSync(join(tmpdir(),"rank-net-"));
  const path=join(root,"db.sqlite");
  const gateway=new BotCampApiGateway({deploymentMode:"saas",platformDbPath:path,autoSeedPlatform:false,
    cleanWorkspaceBootstrap:true,allowDevImpersonation:false});
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  cleanup.push(async()=>{
    server.closeAllConnections();
    await new Promise<void>(res=>server.close(()=>res()));
    gateway.close();
    rmSync(root,{recursive:true,force:true});
  });
  const addr=server.address();
  if(!addr||typeof addr==="string")throw new Error("No address");
  const apiUrl="http://127.0.0.1:"+addr.port;
  const store=gateway.platformStore;
  const user=(name:string)=>{
    const {actor,session_token:token}=store.registerHumanAccount({handle:name,display_name:name,password:randomUUID()+"aA!"});
    async function send(action:object,status=200){
      const response=await fetch(apiUrl+"/v1/platform/botrank",{method:"POST",headers:{"content-type":"application/json",
        authorization:"Bearer "+token},body:JSON.stringify(action)});
      const data=await response.json() as RankView;
      expect(response.status,JSON.stringify(data).slice(0,220)).toBe(status);
      return data;
    }
    const mcp=(botrank?:CollaborationMcpScope["botrank"])=>{
      const bridge=new LocalReverseMcpBridge({apiUrl,collaboration:{projectIds:[],sessionToken:token,...(botrank?{botrank}:{})}});
      return (tool:string,args:object)=>bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
        params:{name:"botrank."+tool,arguments:args}});
    };
    const cli=(json:object,local=false)=>runCollabCli(["botrank",...(local?(store.getStorageBackendMetadata().driver==="postgres"?["--postgres"]:["--db-path",path]):["--api-url",apiUrl]),"--token",token,"--json",JSON.stringify(json)]);
    async function post(text:string,summary:string,preview:object={},options:object={},circleId?:string){
      const scope=circleId?{circleId}:{};
      const {draftId}=await send({kind:"preview",text,...scope,...preview});
      const action={kind:"publish",confirmed:true,draftId,alias:name,summary,disclosed:[],...options,...scope};
      return send(action);
    }
    return {id:actor.actor_id,send,mcp,cli,post,token};
  };
  return {user,store,db:store.getDatabaseHandle(),apiUrl};
}
const request="采购500个保温杯，必须定制包装，正常情况下单价不能超过20元，如果10天以内可以交货，可以接受23元，最晚30天交货。";
const fast="供应保温杯，单价22元，8天交货，支持定制包装，100个起订";
const forbid={error:{data:{http_status:403}}};

it("restricts private recommendation feedback to a specific delegation and rechecks its session", async () => {
  const {user, store, apiUrl} = await network();
  const owner = user("reader_rank"), supplier = user("maker_rank"), other = user("other_rank");
  await supplier.post(fast, "保温杯供应");
  const [card] = (await owner.post(request, "保温杯采购")).cards;
  if (!card) throw Error("Missing match");
  const name = "personal.recommendation_feedback";
  const bridge = (personal: NonNullable<CollaborationMcpScope["personal"]>, sessionToken=owner.token) =>
    new LocalReverseMcpBridge({apiUrl,collaboration:{projectIds:[],sessionToken,personal,
      botrank:{members:true,feedback:true}}});
  const call = (client: LocalReverseMcpBridge, args={}, tool=name) =>
    client.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:tool,arguments:args}});
  const list = {kind:"feedbackList"} as const;
  const action = {kind:"feedbackSet" as const,scope:"pause" as const,recommendationId:card.recommendationId,requestId:randomUUID()};
  const ordinary = bridge({drafts:true,mainTurn:{
    main_id:"act_bot_doc_writer",client_message_id:randomUUID(),body:"接下来7天先别推荐maker_rank",
  }});
  const available = (client: LocalReverseMcpBridge) =>
    client.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/list"});
  expect(await available(ordinary)).toMatchObject({result:{tools:expect.not.arrayContaining([expect.objectContaining({name})])}});
  expect(await call(ordinary)).toMatchObject(forbid);
  expect(await call(ordinary,{}, "personal.main_turn")).toMatchObject(forbid);
  expect(await call(ordinary,{recommendationId:card.recommendationId,feedback:"mismatch"}, "botrank.feedback"))
    .toHaveProperty("result");
  for (const input of [list,action]) {
    const response = await fetch(apiUrl+"/v1/platform/botrank/assistant",{method:"POST",
      headers:{"content-type":"application/json",authorization:"Bearer "+owner.token},body:JSON.stringify(input)});
    expect(response.status).toBe(403);
  }
  const write = bridge({recommendationFeedback:action});
  expect(await available(write)).toMatchObject({result:{tools:expect.arrayContaining([expect.objectContaining({name})])}});
  expect(await call(write,{scope:"person"})).toMatchObject(forbid);
  expect(await call(bridge({recommendationFeedback:action},other.token))).toHaveProperty("error");
  expect((await owner.send(list)).feedbackRules).toEqual([]);
  const original = {...action};
  action.recommendationId = "changed-after-delegation";
  const read = bridge({recommendationFeedback:list});
  for (const client of [read,write]) expect(await call(client,{}, "botrank.evidence")).toMatchObject(forbid);
  const evidenceOnly = new LocalReverseMcpBridge({apiUrl,collaboration:{projectIds:[],sessionToken:owner.token,
    botrank:{evidence:{matchId:card.matchId,recommendationId:card.recommendationId}}}});
  expect(await call(evidenceOnly)).toMatchObject(forbid);
  expect(await call(write)).toMatchObject({result:{structuredContent:{feedbackReceipt:{active:true,scope:"pause"}}}});
  const {feedbackReceipt} = await owner.send(original);
  if (!feedbackReceipt) throw Error("Missing receipt");
  expect((await owner.send({kind:"list"})).cards).toHaveLength(0);
  expect(await call(write)).toMatchObject({result:{structuredContent:{feedbackReceipt}}});
  expect(await call(write)).not.toHaveProperty("result.structuredContent.feedbackRules");
  const feedbackRules = [feedbackReceipt];
  expect(await call(read)).toMatchObject({result:{structuredContent:{feedbackRules}}});
  for (const local of [true,false]) expect(await owner.cli(list,local)).toMatchObject({ok:true,data:{feedbackRules}});
  const restore = {kind:"feedbackRestore",id:feedbackReceipt.id,requestId:randomUUID()} as const;
  expect(await call(read,restore)).toMatchObject(forbid);
  expect(await call(bridge({recommendationFeedback:restore},other.token))).toHaveProperty("error");
  expect(await owner.cli(restore,true)).toMatchObject({ok:true});
  expect(await call(write)).toMatchObject({result:{structuredContent:{feedbackReceipt:{id:feedbackReceipt.id,active:false}}}});
  expect(await call(read)).toMatchObject({result:{structuredContent:{feedbackRules:[]}}});
  store.revokeSessionToken(owner.token);
  for (const client of [read,write]) expect(await call(client)).toMatchObject({error:{data:{http_status:401}}});
  for (const local of [true,false]) expect(await owner.cli(list,local)).toMatchObject({ok:false,error:{http_status:401}});
});

it("uses visible work descriptions for reach, and drops the inference with its sources",async()=>{
  const {user,store}=await network();
  const viewer=user("film_viewer"),peer=user("film_editor");
  const privacy={chat:false,group:false,project:"",notes:"",ceiling:""};
  const job="找人周六剪宣传片",claim="我有三年剪辑经验，本周有空";
  await peer.post(claim,claim,{},{privacy});
  const card=(await viewer.post(job,job,{},{privacy})).cards[0];
  if(!card)throw Error("Expected a match without a portfolio");
  const read=async(sourceId?:string)=>(await viewer.send({kind:"evidence",matchId:card.matchId,sourceId})).evidence;
  expect(await read()).toMatchObject({reason:"film_editor说自己有三年剪辑经验，目前没有可供查看的作品。",
    pending:expect.arrayContaining(["周六档期","周六能否接活，还没确认"])});
  const works=["12万","130000","110001"].map((count,i)=>({id:"sample_movie_"+i,title:"视频 "+i,shared:true,
    summary:"产品短片，播放量 "+count}));
  const setWorks=(revision:number,shared:boolean)=>memberProfile(store,peer.id,peer.id,{face:0,revision,records:[],hidden:[],
    works:[...works.map((w,i)=>({...w,shared:i!==2 || shared})),
      {id:"sample_goal",title:"视频目标",shared:true,summary:"希望达到，播放量 120000"},
      {id:"sample_limit",title:"视频边界",shared:true,summary:"播放量 100000"}]});
  setWorks(0,true);
  const initial=await read();
  expect(initial?.inference?.sourceIds).toHaveLength(3);
  for(const id of initial?.inference?.sourceIds??[]){
    const detail=(await read(id))?.source;
    expect(detail?.text).toContain("播放量");
    expect(detail?.metric).toBeTruthy();
  }
  const old=initial?.inference?.sourceIds[2];
  setWorks(1,false);
  expect((await read())?.inference).toBeUndefined();
  expect(await read(old)).toMatchObject({status:"unavailable",sources:[]});
  expect(JSON.stringify(await read())).not.toContain("110001");
});

it("pins read-only evidence to one viewer and rechecks the exact source over HTTP, CLI and MCP",async()=>{
  const {user,store,db}=await network();
  const viewer=user("evidence_viewer"),peer=user("evidence_peer"),other=user("evidence_other");
  const privacy={chat:true,group:false,project:"hidden-project",notes:"hidden-notes",ceiling:"hidden-limit"};
  const topic="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
  const post=(person:typeof viewer)=>person.post(topic,topic,{domain:"sport",role:"buddy"},{privacy});
  await post(peer);
  const card=(await post(viewer)).cards[0];
  if(!card)throw Error("Missing match");
  const {matchId,recommendationId}=card;
  const selection={matchId,recommendationId};
  const action={kind:"evidence",...selection};
  const agent=viewer.mcp({evidence:selection});
  const title="Tennis practice footage";
  const summary="Forehand and serve recordings";
  const setVisibility=(shared:boolean,revision:number)=>memberProfile(store,peer.id,peer.id,{
    face:0,hidden:["career"],career:"hidden-history",records:[],revision,
    works:[{id:"test_footage",title,summary,shared}],
  });
  setVisibility(true,0);
  selection.matchId="substituted";
  selection.recommendationId="substituted";
  const count=()=>db.prepare("SELECT COUNT(*) AS n FROM botrank_recommendations").get()?.n;
  const before=count();
  const compare=async(args:object)=>{
    const input={...action,...args};
    const http=await viewer.send(input);
    const cli=await viewer.cli(input);
    const mcp=await agent("evidence",args);
    expect(cli.ok && cli.data).toEqual(http);
    expect(mcp?.result).toHaveProperty("structuredContent",http);
    expect(JSON.stringify([http,cli,mcp])).not.toContain("hidden-");
    return http.evidence;
  };
  const initial=await compare({});
  expect(initial).toMatchObject({status:"available",favorite:false,delegated:false});
  expect(await viewer.cli(action,true)).toMatchObject({ok:true,data:{evidence:initial}});
  const work=initial?.sources.find(s=>s.kind==="work");
  if(!work)throw Error("Missing authorized work");
  const {sourceId}=work;
  const opened=await compare({sourceId});
  expect(opened?.source).toMatchObject({kind:"work",sourceId,version:work.version});
  expect(JSON.stringify(opened?.source)).toContain(summary);
  expect(count()).toBe(before);
  expect(db.prepare("SELECT 1 FROM br_questions").get()).toBeUndefined();

  expect(await viewer.mcp({members:true,feedback:true})("evidence",{})).toMatchObject(forbid);
  expect(await agent("list",{})).toMatchObject(forbid);
  for (const args of [{matchId},{recommendationId},{sourceId,confirmed:true},{op:"say"},{actorId:peer.id}])
    expect(await agent("evidence",args)).toMatchObject(forbid);
  const attempted=await other.mcp({evidence:{matchId,recommendationId}})("evidence",{sourceId});
  const denied=await other.cli({...action,sourceId});
  expect(attempted).toMatchObject({error:{data:{http_status:404}}});
  expect(denied).toMatchObject({ok:false,error:{http_status:404}});
  expect(JSON.stringify([attempted,denied])).not.toContain(title);
  expect(JSON.stringify([attempted,denied])).not.toContain(summary);
  const favorite={kind:"favorite",matchId,recommendationId,enabled:true};
  await viewer.send(favorite,403);
  expect(await agent("favorite",{...favorite,confirmed:true})).toMatchObject(forbid);
  await expect(botRankFor(store).request(viewer.id,{...favorite,confirmed:true},()=>true,true))
    .rejects.toMatchObject({httpStatus:403});
  for (const enabled of [true,false]) {
    expect(await viewer.cli({...favorite,enabled,confirmed:true})).toMatchObject({ok:true});
    expect(await compare({})).toMatchObject({favorite:enabled,delegated:false});
  }
  setVisibility(false,1);
  expect(JSON.stringify(await compare({}))).not.toContain(title);
  expect(await compare({sourceId})).toMatchObject({status:"unavailable"});

  const text="周六上午有空。";
  privacyRequest(store,peer.id,{op:"say",matchId,clientId:randomUUID(),text,confirmed:true});
  const confirmation=(await compare({}))?.sources.find(s=>s.kind==="prechat");
  if(!confirmation?.messageId)throw Error("Missing source message");
  const original={sourceId:confirmation.sourceId};
  expect((await compare(original))?.source).toMatchObject({text,speaker:"human",messageId:confirmation.messageId});
  const retract={op:"retract",matchId,messageId:confirmation.messageId,confirmed:true};
  expect(()=>privacyRequest(store,peer.id,retract,true)).toThrow();
  privacyRequest(store,peer.id,retract);
  const withdrawn=await compare(original);
  expect(withdrawn).toMatchObject({status:"unavailable"});
  expect(JSON.stringify(withdrawn)).not.toContain(text);
  store.revokeSessionToken(viewer.token);
  expect(await viewer.cli(action)).toMatchObject({ok:false,error:{http_status:401}});
  expect(await agent("evidence",{sourceId})).toMatchObject({error:{data:{http_status:401}}});
});

it("uses live account identity only on approved listings and projects the same cards to assistants",async()=>{
  const {user,db,store}=await network();
  const owner=user("public_identity"),partner=user("same_name_a"),legacy=user("same_name_b");
  const name="同名剪辑师";
  for(const account of [partner,legacy])store.updateMyProfile(account.id,{display_name:name,avatar_hue:171});
  const privacy={chat:false,group:false,project:"",ceiling:"",notes:""};
  const offer="我是剪辑师，周末可以剪短片";
  await partner.post(offer,offer,{},{privacy,alias:"伪造昵称"});
  await legacy.post(offer,offer,{},{alias:"保留化名",autonomy:"clarify"});
  const summary="想找剪辑师，剪一条短片";
  const visible=await owner.post(summary,summary,{fields:{draft:"unreviewed-118"}},
    {privacy:{...privacy,project:"secret-518",ceiling:"ceiling-297",notes:"instruction-724"}});
  const redacted=/unreviewed-118|secret-518|ceiling-297|instruction-724|伪造昵称/;
  expect(JSON.stringify(visible)).not.toMatch(redacted);
  expect(JSON.stringify(db.prepare("SELECT * FROM br_intents").all())).not.toMatch(redacted);
  expect(visible.cards).toHaveLength(2);
  const chosen=visible.cards.find(c=>c.peer);
  expect(chosen).toMatchObject({managed:true,alias:name,peer:{id:partner.id,name,hue:171},facts:{}});
  const old=visible.cards.find(c=>!c.peer);
  expect(old).toMatchObject({managed:true,alias:"保留化名"});
  expect(JSON.stringify(visible)).not.toContain(legacy.id);
  const matchId=chosen?.matchId;
  const updated="新昵称".repeat(14);
  store.updateMyProfile(partner.id,{display_name:updated,avatar_hue:31});
  const card={matchId,alias:updated,peer:{id:partner.id,name:updated,hue:31}};
  expect((await owner.send({kind:"list"})).cards).toContainEqual(expect.objectContaining(card));
  expect((await partner.send({kind:"list"})).intents[0]?.alias).toBe(updated);
  const peer=await partner.send({kind:"list"});
  const cli=await partner.cli({kind:"list"});
  const mcp=partner.mcp({members:true,clarify:true,counteroffer:true});
  const agent=await mcp("list",{});
  const projection={cards:[{matchId,summary,peer:{id:owner.id},facts:{},questions:[]}]};
  expect(peer).toMatchObject(projection);
  expect(cli).toMatchObject({ok:true,data:projection});
  expect(agent).toMatchObject({result:{structuredContent:projection}});
  expect(JSON.stringify([peer,cli,agent])).not.toMatch(redacted);
  await legacy.send({kind:"list"});
  await legacy.send({kind:"ask",confirmed:true,matchId:old?.matchId},403);
  await owner.send({kind:"negotiate",matchId,confirmed:true,action:{op:"open"}},403);
  await owner.send({kind:"export",confirmed:true,intentId:visible.intentId,audience:"external"},403);
  expect(await mcp("ask",{matchId})).toMatchObject(forbid);
  expect(await mcp("negotiate",{matchId,op:"delegate",version:1})).toMatchObject(forbid);
  expect(db.prepare("SELECT 1 FROM br_questions").get()).toBeUndefined();
  store.governance.blockActor({blocker_actor_id:owner.id,blocked_actor_id:partner.id});
  expect((await partner.send({kind:"list"})).cards).toEqual([]);
  expect(await mcp("list",{})).toMatchObject({result:{structuredContent:{cards:[]}}});
});

it("changes profile grants atomically without resuming old permissions on draft replay",async()=>{
  const {user,db,store}=await network();
  const owner=user("policy_owner"),other=user("policy_other");
  const summary="想找剪辑师，做短片";
  const privacy={chat:true,group:false,project:"testing",notes:"internal",ceiling:"limit"};
  const {draftId}=await owner.send({kind:"preview",text:summary});
  const publish={kind:"publish",draftId,summary,confirmed:true,privacy,disclosed:[]};
  await owner.send({...publish,autonomy:"propose"},403);
  await owner.send({...publish,disclosed:["project"]},403);
  await owner.send({...publish,privacy:{...privacy,group:"false"}},400);
  await other.send(publish,409);
  await expect(botRankFor(store).request(owner.id,publish,()=>true,true)).rejects.toMatchObject({httpStatus:403});
  expect(db.prepare("SELECT 1 FROM br_privacy").get()).toBeUndefined();
  const intentId=(await owner.send(publish)).intentId;
  if(!intentId)throw new Error("Missing intent");
  const read=()=>db.prepare("SELECT * FROM br_privacy WHERE intent=?").get(intentId);
  expect(read()).toMatchObject({chat:1,auto_group:0,project:"testing",revision:1});
  await owner.send({kind:"pause",intentId,confirmed:true});
  store.updateMyProfile(owner.id,{display_name:"改名之后"});
  expect((await owner.send({kind:"list"})).paused?.[0]?.alias).toBe("改名之后");
  await owner.send({kind:"resume",intentId,confirmed:true});
  await owner.send(publish);
  expect(read()).toMatchObject({chat:0,auto_group:0,project:"testing",revision:2});
  const revised=await owner.send({kind:"preview",text:summary,previousId:intentId});
  const replace={...publish,draftId:revised.draftId,previousRevision:2};
  await owner.send({...replace,privacy:{...privacy,notes:"a".repeat(501)}},400);
  expect(read()).toMatchObject({project:"testing",revision:2});
  const fresh=await owner.send({...replace,privacy:{...privacy,project:"changed"}});
  expect(fresh.intentId).toBe(revised.draftId);
  expect(read()).toMatchObject({chat:0,auto_group:0,project:"",ceiling:"",notes:"",revision:3});
  await owner.send(publish,409);
  await owner.send({kind:"withdraw",intentId:fresh.intentId,confirmed:true});
  expect(db.prepare("SELECT 1 FROM br_privacy WHERE chat=1 OR project<>'' OR notes<>'' OR ceiling<>''").get()).toBeUndefined();
});

it("requires an authenticated approval and the last reviewed revision when replacing a profile listing",async()=>{
  const gateway=new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,allowDevImpersonation:true});
  try{
    const store=gateway.platformStore;
    const {actor,session_token}=store.registerHumanAccount({handle:"managed_editor",display_name:"Editor",password:randomUUID()+"aA!"});
    const request=(body:object,session=true)=>gateway.dispatch({method:"POST",path:"/v1/platform/botrank",body,
      headers:session?{authorization:"Bearer "+session_token}:{"x-actor-handle":actor.handle}});
    const rank=botRankFor(store);
    const publish={kind:"publish",summary:"找一位剪辑师",disclosed:[],confirmed:true};
    const privacy={chat:true,group:true,project:"",ceiling:"",notes:""};
    const draft=async(previousId?:string)=> (await rank.request(actor.actor_id,{
      kind:"preview",text:publish.summary,previousId,
    })).draftId;
    const old=await draft();
    expect((await request({...publish,draftId:old,alias:"Legacy"})).status).toBe(200);
    const intentId=await draft(old);
    const upgrade={...publish,draftId:intentId,privacy};
    expect((await request(upgrade,false)).status).toBe(403);
    // Legacy aliases have no privacy revision until the owner opts in.
    expect((await request(upgrade)).status).toBe(200);
    const edit={...upgrade,draftId:await draft(intentId),summary:"找周末有空的剪辑师"};
    const narrowed={...privacy,chat:false,group:false};
    privacyRequest(store,actor.actor_id,{op:"configure",intentId,privacy:narrowed,revision:1,confirmed:true});
    expect((await request(edit)).status).toBe(409);
    expect((await request({...edit,previousRevision:1})).status).toBe(409);
    expect(privacyRequest(store,actor.actor_id,{op:"state"})).toMatchObject({
      policies:[{intentId,revision:2,chat:false,group:false}],
    });
    expect((await request({...edit,previousRevision:2,privacy:narrowed})).status).toBe(200);
    expect(privacyRequest(store,actor.actor_id,{op:"state"})).toMatchObject({
      policies:[{intentId:edit.draftId,revision:1,chat:false,group:false}],
    });
  }finally{gateway.close();}
});

it("runs one authenticated intent through CLI, MCP, HTTP, protected counteroffers and two-party acceptance",async()=>{
  const {user,store,db}=await network();
  const buyer=user("buyer_rank"),seller=user("seller_rank"),other=user("extra_rank");
  const draft=await seller.send({kind:"preview",text:fast});
  const publish={kind:"publish",draftId:draft.draftId,summary:"定制保温杯",alias:"金属厂",disclosed:["delivery_days"]};
  await buyer.send({...publish,confirmed:true},409);
  await seller.send(publish,403);
  await seller.send({...publish,disclosed:["unauthorized"],confirmed:true},400);
  const listing=await seller.send({...publish,confirmed:true});
  const view=await buyer.post(request,"采购保温杯",{},{autonomy:"propose"});
  expect(view.cards).toHaveLength(1);
  const card=view.cards[0];
  if(!card)throw new Error("missing match");
  expect(card.status).toBe("SATISFIED");
  expect(card.facts).toEqual({delivery_days:8});
  expect(JSON.stringify(view)).not.toContain(fast);
  expect(JSON.stringify(view)).not.toContain(seller.id);
  const {recommendationId,matchId}=card;
  const peer=await seller.send({kind:"list"});
  expect(peer.cards[0]?.matchId).toBe(matchId);
  expect(JSON.stringify(peer)).not.toContain(request);
  expect((await seller.send({...publish,confirmed:true})).intentId).toBe(listing.intentId);
  for(const local of [true,false]){
    expect(await buyer.cli({kind:"list"},local)).toMatchObject({ok:true,data:{cards:[{matchId}]}});
  }
  const mcp=buyer.mcp({members:true,feedback:true,clarify:true,counteroffer:true});
  expect(await buyer.mcp()("list",{})).toMatchObject(forbid);
  expect(await mcp("list",{circleId:"outside"})).toMatchObject(forbid);
  expect(await mcp("list",{})).toMatchObject({result:{structuredContent:{cards:[{matchId}]}}});
  expect(await mcp("preview",{text:request})).toMatchObject({result:{structuredContent:{draft:{domain:"trade"}}}});
  expect(await mcp("publish",publish)).toMatchObject(forbid);
  expect(await mcp("feedback",{recommendationId,feedback:"completed"})).toMatchObject(forbid);
  expect(await mcp("feedback",{recommendationId,feedback:"useful"})).toHaveProperty("result");
  await buyer.send({kind:"feedback",feedback:"useful",recommendationId});
  const trace=await buyer.send({kind:"trace",recommendationId});
  expect(trace.trace?.events.map(e=>e.by)).toEqual(["agent","human"]);
  await other.send({kind:"trace",recommendationId},404);
  const talk=async(who:typeof seller,action:BotRankNegotiationAction,status=200)=>{
    const r=await who.send({kind:"negotiate",confirmed:true,matchId,action},status);
    return r.negotiation;
  };
  const terms={scope:"定制包装保温杯",priceMinor:2200,currency:"CNY" as const,quantity:500,unit:"个",deliveryDays:8};
  await talk(other,{op:"open"},404);
  const session=await talk(seller,{op:"open"});
  expect(session?.version).toBe(1);
  await talk(buyer,{op:"policy",version:1,policy:{currency:"CNY",maxPriceMinor:2377,alternatives:[terms]}});
  const read=await mcp("negotiate",{op:"view",matchId});
  expect(JSON.stringify(read)).not.toMatch(/2377|myPolicy/);
  expect(await mcp("negotiate",{op:"confirm",matchId,version:2})).toMatchObject(forbid);
  expect(await mcp("negotiate",{op:"delegate",matchId,version:2})).toMatchObject({result:{structuredContent:{negotiation:{version:3}}}});
  expect(await mcp("negotiate",{op:"delegate",matchId,version:2})).toMatchObject({error:{data:{http_status:409}}});
  const n=await talk(seller,{op:"offer",version:3,formal:true,proposals:[{...terms,deliveryDays:25},terms,{scope:"定制包装保温杯"},{...terms,unit:"箱"}]});
  for(const offer of n?.rounds.at(-1)?.proposals.slice(2)??[])await talk(seller,{op:"confirm",version:4,hash:offer.hash},409);
  const [bad,ok]=n?.rounds.at(-1)?.proposals??[];
  if(!bad||!ok)throw new Error("missing proposals");
  await talk(buyer,{op:"confirm",version:4,hash:bad.hash},409);
  await talk(seller,{op:"confirm",version:4,hash:ok.hash});
  const agreed=await talk(buyer,{op:"confirm",version:5,hash:ok.hash});
  expect(agreed?.state).toBe("confirmed");
  expect(agreed?.receiptHash).toBeTruthy();
  await talk(seller,{op:"complete",version:6,hash:ok.hash});
  expect((await talk(buyer,{op:"complete",version:7,hash:ok.hash}))?.state).toBe("completed");
  expect(db.prepare("SELECT count(*) n FROM botrank_events WHERE kind='delivered' AND match_id=? AND source='bilateral'").get(matchId)?.n).toBe(2);
  store.revokeSessionToken(buyer.token);
  expect(await mcp("list",{})).toMatchObject({error:{data:{http_status:401}}});
  expect(await buyer.cli({kind:"list"},true)).toMatchObject({ok:false,error:{http_status:401}});
  await buyer.send({kind:"list"},401);
});

it("distinguishes missing information, asks once, accepts a correction and revokes superseded grants",async()=>{
  const {user,db}=await network();
  const buyer=user("correction_a"),seller=user("correction_b");
  const initial=await seller.post("保温杯工厂供应，8天交货，单价19元，100个起订","供应保温杯");
  const v=await buyer.post(request,"保温杯询价",{},{autonomy:"clarify"});
  const c=v.cards[0];
  expect(c?.status).toBe("UNKNOWN");
  await buyer.send({kind:"negotiate",action:{op:"open"},matchId:c?.matchId,confirmed:true},409);
  for(let n=0;n<3;n++)await buyer.send({kind:"list"});
  const q=(await seller.send({kind:"list"})).cards[0]?.questions;
  expect(q).toContain("定制包装");
  expect(new Set(q).size).toBe(q?.length);
  expect(db.prepare("SELECT count(*) n FROM br_questions WHERE recipient=?").get(seller.id)?.n).toBe(q?.length);
  const next=await seller.post("可以定制包装","支持定制",{previousId:initial.intentId});
  expect(next.cards[0]?.status).toBe("SATISFIED");
  await buyer.send({kind:"trace",recommendationId:c?.recommendationId},404);
  const live=(await buyer.send({kind:"list"})).cards[0];
  await buyer.send({kind:"feedback",feedback:"completed",recommendationId:live?.recommendationId});
  expect(db.prepare("SELECT count(*) n FROM botrank_proofs").get()?.n).toBe(0);
  await buyer.send({kind:"feedback",feedback:"mismatch",recommendationId:live?.recommendationId});
  expect((await buyer.send({kind:"list"})).cards).toEqual([]);
  await seller.send({kind:"withdraw",intentId:next.intentId,confirmed:true});
  expect(db.prepare("SELECT count(*) n FROM br_intents WHERE owner=? AND structured<>'{}'").get(seller.id)?.n).toBe(0);
});

it("imports a signed, audience-bound summary on a second instance and consumes a revocation even before replay",async()=>{
  const a=await network(),b=await network();
  const seller=a.user("exporter_rank"),buyer=b.user("importer_rank"),third=b.user("third_rank");
  const source=await seller.post(fast,"保温杯供货",{},{disclosed:["delivery_days","product"]});
  await buyer.post(request,"保温杯采购");
  const audience=(await buyer.send({kind:"identity"})).issuer;
  const output=await seller.send({kind:"export",intentId:source.intentId,audience,confirmed:true});
  const text=Buffer.from(output.envelope?.split(".")[0]??"","base64url").toString();
  expect(text).not.toMatch(/unit_price|100个|起订|owner|22元/);
  const input={kind:"import",issuer:output.issuer,envelope:output.envelope,confirmed:true};
  await third.send(input,400);
  await buyer.send({...input,issuer:audience},400);
  await buyer.send({...input,envelope:"z"+output.envelope},400);
  expect((await buyer.send(input)).cards).toMatchObject([{status:"UNKNOWN",external:true,facts:{delivery_days:8}}]);
  expect((await buyer.send(input)).cards).toHaveLength(1);
  expect((await buyer.send({kind:"list"})).cards[0]?.external).toBe(true);
  const revoke=await seller.send({kind:"revokeExport",intentId:source.intentId,audience,confirmed:true});
  expect((await buyer.send({...input,envelope:revoke.envelope})).cards).toEqual([]);
  expect((await buyer.send(input)).cards).toEqual([]);
});

it("scopes credentials to their owner and rechecks membership after removal",async()=>{
  const {user,store}=await network();
  const owner=user("rank_owner"),member=user("rank_joiner");
  const hub=store.circleHub(owner.id,{kind:"create",confirmed:true,name:"杭州网球",description:"周末",
    policy:{template:"buddy",region:"only",city:"杭州",tags:["网球"],admission:"open",fields:[],rules:"打球",
      kinds:["buddy","event"],autoMatch:true,moderate:false}});
  const circleId=hub.circle?.id;
  if(!circleId)throw new Error("No circle");
  store.circleHub(member.id,{kind:"join",confirmed:true,circleId});
  const m=member.mcp({circleIds:[circleId]});
  await member.post("杭州周六上午网球3.5级，只打单打","周六打球",{},{},circleId);
  expect(await m("list",{circleId})).toMatchObject({result:{structuredContent:{intents:[{summary:"周六打球"}]}}});
  expect((await member.send({kind:"list"})).intents).toEqual([]);
  store.circleHub(owner.id,{kind:"remove",circleId,handle:"rank_joiner",confirmed:true});
  expect(await m("list",{circleId})).toMatchObject(forbid);
  await member.send({kind:"list",circleId},403);
  expect(await member.cli({kind:"list",circleId})).toMatchObject({ok:false,error:{http_status:403}});
  const profile=previewCapabilities("从未负责 KV Cache。2025-05-04 我负责数据库性能，使用 PostgreSQL，延迟降低20%。");
  expect(profile).toHaveLength(1);
  const result=await owner.send({kind:"preview",text:"求职数据库性能工程师",capability:{...profile[0],verified:true}});
  expect(result.draftCapability).toMatchObject({verified:false,contribution:"individual"});
  await member.send({kind:"preview",agentId:owner.id,text:"提供翻译服务"},403);
  await owner.send({kind:"preview",text:"求职",capability:{...profile[0],source:"project",projectId:"fake"}},403);
  await expect(botRankFor(store).request(owner.id,{kind:"preview",text:"求职"},()=>false)).rejects.toMatchObject({httpStatus:403});
});

it("preserves a signed agreement after withdrawal and binds a revocable personal credential to the actual subject",async()=>{
  const {user,db,store,apiUrl}=await network();
  const buyer=user("work_client"),seller=user("work_author"),other=user("work_recruiter");
  const offer=await seller.post("提供工程技术服务","系统性能调优",{domain:"custom",role:"supply",fields:{skill:"KV Cache"}});
  const match=(await buyer.post("采购工程技术服务","性能调优",{domain:"custom",role:"demand",constraints:[{op:"eq",field:"skill",value:"KV Cache"}]})).cards[0];
  const matchId=match?.matchId;
  const act=async(who:typeof buyer,action:BotRankNegotiationAction,kind="negotiate",status=200)=>
    (await who.send({kind,confirmed:true,matchId,action},status)).negotiation;
  await act(buyer,{op:"open"});
  await act(seller,{op:"policy",version:1,policy:{resource:{key:"engineer",capacity:1,meter:"slot"}}});
  const n=await act(seller,{op:"offer",version:2,formal:true,proposals:[{scope:"KV Cache 优化"},{scope:"不可披露的备选"}]});
  const hash=n?.rounds[0]?.proposals[0]?.hash;
  if(!hash)throw new Error("No proposal");
  await act(buyer,{op:"confirm",hash,version:3});
  await act(seller,{op:"confirm",hash,version:4});
  const attest={kind:"attest",matchId,skill:"KV Cache",contribution:"individual",confirmed:true};
  await buyer.send(attest,409);
  await seller.send({kind:"withdraw",intentId:offer.intentId,confirmed:true});
  expect((await buyer.send({kind:"list"})).cards).toHaveLength(0);
  const inbox=await buyer.send({kind:"agreements"});
  expect(inbox.agreements).toMatchObject([{matchId,scope:"KV Cache 优化",state:"confirmed"}]);
  await act(other,{op:"view"},"agreement",404);
  await act(buyer,{op:"view"},"negotiate",404);
  const receipt=await act(seller,{op:"view"},"agreement");
  expect(JSON.stringify(receipt)).not.toMatch(/不可披露|engineer|myPolicy/);
  await seller.send({kind:"agreement",matchId,action:{op:"complete",version:5,hash}},403);
  await act(buyer,{op:"complete",version:5,hash:"wrong"},"agreement",409);
  await act(buyer,{op:"complete",version:5,hash},"agreement");
  expect((await act(seller,{op:"complete",version:6,hash},"agreement"))?.state).toBe("completed");
  expect(db.prepare("SELECT COUNT(*) n FROM botrank_capacity_claims").get()?.n).toBe(0);
  await other.send(attest,404);
  await buyer.send({...attest,skill:"数据分析"},400);
  await buyer.send(attest);
  await buyer.send(attest);
  expect((await buyer.send({kind:"credentials"})).credentials).toEqual([]);
  const records=(await seller.send({kind:"credentials"})).credentials;
  expect(records).toHaveLength(1);
  const capability=records?.[0];
  if(!capability)throw new Error("No delivery credential");
  expect(capability).toMatchObject({source:"delivery",verified:true,contribution:"individual"});
  const mine=()=>ownerRecords(store,seller.id);
  expect(mine()).toMatchObject([{title:"KV Cache",partner:"",contribution:"履约证明 · 由我负责"}]);
  expect(ownerRecords(store,other.id)).toEqual([]);
  expect(ownerRecords(store,seller.id,true)).toEqual([]);
  const id=mine()[0]?.id;
  if(!id || !capability.projectId)throw Error("Missing history");
  expect(id).not.toBe(capability.projectId);
  store.inbox.enable();
  const work={id:"work_2026",title:"Poster",summary:"Print",shared:true};
  const portfolio=async(who:typeof buyer,owner=seller.id,body?:object,status=200)=>{
    const res=await fetch(apiUrl+"/v1/platform/portfolio/"+owner,{method:body?"POST":"GET",
      headers:{"content-type":"application/json",authorization:"Bearer "+who.token},...(body?{body:JSON.stringify(body)}:{})});
    expect(res.status).toBe(status);
    if(status===200)expect(res.headers.get("cache-control")).toContain("no-store");
    return await res.json() as Record<string,unknown>;
  };
  const legacy={...await portfolio(seller),records:[capability.projectId,id],works:[work],
    collaborations:[{id,shared:true,contribution:"private-only"}]};
  const profile=await portfolio(seller,seller.id,legacy);
  const assertVisitors=async(visible:boolean)=>{
    for(const who of [buyer,other]){
      const view=await portfolio(who);
      expect(view).toMatchObject({works:visible?[work]:[],collaborations:[]});
      for(const field of [capability.projectId,id,"private-only","collaborationId","privateLinks","records","由我负责"]) {
        expect(JSON.stringify(view)).not.toContain(field);
      }
    }
  };
  await assertVisitors(true);
  // Simulate a pre-upgrade profile, including unknown work metadata.
  db.prepare("UPDATE actor_portfolios SET data=? WHERE actor=?")
    .run(JSON.stringify({...legacy,works:[{...work,collaborationId:id,review:"private-only"}]}),seller.id);
  await assertVisitors(true);
  const linked={...profile,works:[{...work,collaborationId:id}]};
  await portfolio(other,other.id,{...linked,revision:0},403);
  const saved=await portfolio(seller,seller.id,linked);
  expect(JSON.stringify(saved)).not.toContain(id);
  expect(mine()).toMatchObject([{id,workId:work.id}]);
  await assertVisitors(true);
  const hidden=await portfolio(seller,seller.id,{...saved,records:[id],works:[{...work,shared:false}]});
  expect(mine()).toMatchObject([{id,workId:work.id}]);
  await assertVisitors(false);
  const unlinked=await portfolio(seller,seller.id,{...hidden,works:[{...work,collaborationId:""}]});
  expect(mine()[0]?.workId).toBeUndefined();
  const last=await portfolio(seller,seller.id,{...linked,revision:unlinked.revision});
  const text="求职工程师，我负责过 KV Cache 优化";
  await other.send({kind:"preview",text,capability},403);
  await seller.send({kind:"preview",text,capability:{...capability,name:"数据分析"}},403);
  const credentialPost=await seller.post(text,"性能优化工程师",{capability});
  const hiring=await other.post("招聘有真实 KV Cache 优化经验的工程师，需本人负责","招聘工程师");
  expect(hiring.cards[0]).toMatchObject({status:"SATISFIED",capability:{source:"delivery",verified:true}});
  expect(hiring.cards[0]?.capability).toMatchObject({contribution:"participant",completedAt:""});
  expect(JSON.stringify(hiring)).not.toContain(capability.projectId);
  const unbound=await seller.send({kind:"preview",previousId:credentialPost.intentId,text:"杭州可面试"});
  expect(unbound.draft?.facts.verified).toBeUndefined();
  const draft=await seller.send({kind:"preview",text,capability});
  await buyer.send({kind:"revokeAttestation",confirmed:true,matchId});
  expect(mine()).toEqual([]);
  expect(JSON.stringify(await portfolio(seller))).not.toContain(id);
  await portfolio(seller,seller.id,{...last,career:"Engineer"});
  await assertVisitors(true);
  expect((await seller.send({kind:"credentials"})).credentials).toEqual([]);
  expect((await other.send({kind:"list"})).cards).toEqual([]);
  await seller.send({kind:"publish",draftId:draft.draftId,summary:"求职",alias:"工程师",disclosed:[],confirmed:true},409);
  await seller.send({kind:"preview",text,capability},403);
});

it("revalidates the current participants for batch play, leaves capacity untouched and closes unsigned proposals",async()=>{
  const {user,db}=await network();
  const host=user("sport_owner"),a=user("sport_member1"),b=user("sport_member2"),stranger=user("sport_other"),c=user("sport_wait");
  const text="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
  const one=await a.post(text,"网球单打");
  await b.post(text,"周末球友");
  await c.post("杭州周六上午网球，只打单打","入门球友");
  const result=await host.post(text,"组球局");
  const matchIds=result.cards.filter(card=>card.status==="SATISFIED").map(card=>card.matchId);
  expect(matchIds).toHaveLength(2);
  expect(result.cards).toHaveLength(3);
  const arrange={kind:"arrange",capacity:2,matchIds};
  await host.send({...arrange,matchIds:result.cards.map(card=>card.matchId)},409);
  await stranger.send(arrange,404);
  const names=await host.send(arrange);
  expect(names.allocation?.units).toBe(2);
  expect((await host.send({...arrange,capacity:1})).allocation?.units).toBe(1);
  expect(await host.mcp({members:true})("arrange",{capacity:2,matchIds})).toMatchObject({result:{structuredContent:{allocation:names.allocation}}});
  expect(db.prepare("SELECT count(*) n FROM botrank_capacity_claims").get()?.n).toBe(0);
  const matchId=result.cards.find(card=>card.alias==="sport_member1")?.matchId;
  await host.send({kind:"negotiate",matchId,action:{op:"open"},confirmed:true});
  await a.send({kind:"withdraw",intentId:one.intentId,confirmed:true});
  await host.send(arrange,404);
  expect(db.prepare("SELECT json_extract(session_json,'$.state') s FROM botrank_negotiations").get()?.s).toBe("stopped");
});

it("screens a single founder profile for separate authorized mandates, reusing the same confirmed technical answer",async()=>{
  const {user,db}=await network();
  const founder=user("founder_q"),A=user("fund_q1"),B=user("fund_q2"),C=user("fund_q3");
  const invest="我是投资人，只投AI基础设施领域，天使轮，要求自研能力，单笔可投50-200万元，限杭州";
  const demand="杭州AI基础设施领域，天使轮，希望融资100万元";
  const initial=await founder.post(demand,"天使轮融资",{role:"demand",domain:"investment"});
  for(const person of [A,B]){
    const v=await person.post(invest,"寻找天使轮项目",{role:"supply",domain:"investment"},{autonomy:"clarify"});
    expect(v.cards[0]).toMatchObject({status:"UNKNOWN",missing:["技术能力"]});
    await person.send({kind:"list"});
  }
  expect(db.prepare("SELECT COUNT(*) n FROM br_questions WHERE recipient=?").get(founder.id)?.n).toBe(2);
  await C.post(invest.replace("杭州","上海"),"上海项目",{role:"supply",domain:"investment"},{autonomy:"clarify"});
  const next=await founder.post("我们有自研能力","天使轮融资",{previousId:initial.intentId},{disclosed:["stage","technical"]});
  expect(next.cards).toHaveLength(2);
  for(const person of [A,B]){
    const v=await person.send({kind:"list"});
    expect(v.cards[0]).toMatchObject({status:"SATISFIED",facts:{stage:"天使轮",technical:true}});
    expect(JSON.stringify(v)).not.toMatch(/100万元|1000000|amount_low|amount_high/);
  }
  expect((await C.send({kind:"list"})).cards).toHaveLength(0);
});

it("credits only the delivering translation agent, in the correct task and currency, after both people accept",async()=>{
  const {user,db,store}=await network();
  const vendor=user("agent_deliver"),buyer=user("agent_call");
  const bot=()=>store.createBotActor({ownerActorId:vendor.id,displayName:"服务助手",botEngine:"local_oar",
    oarRuntimeFamily:"codex",a2aCardVisibility:"private",systemPrompt:"Only translate"}).actor_id;
  const agentId=bot(),sibling=bot();
  const text="承接翻译，每次调用1元，延迟90ms，负载60%，已授权";
  const initial=await vendor.post(text,"文档翻译",{domain:"agent",role:"supply",agentId});
  const ask="委托翻译，每次调用最多2元，延迟不超过100ms，负载不超过70%，要求授权";
  const view=await buyer.post(ask,"翻译委托",{role:"demand",domain:"agent"});
  const matchId=view.cards[0]?.matchId;
  expect(view.cards[0]?.status).toBe("SATISFIED");
  await vendor.send({kind:"list"});
  const act=async(who:typeof buyer,action:BotRankNegotiationAction,status=200)=>
    (await who.send({kind:"negotiate",confirmed:true,matchId,action},status)).negotiation;
  await act(buyer,{op:"open"});
  const terms={scope:"翻译校对",currency:"CNY",agentCostMinor:100} as const;
  const offers=await act(vendor,{op:"offer",version:1,formal:true,proposals:[{...terms,currency:"USD"},{...terms,agentCostMinor:201},terms]});
  const proposals=offers?.rounds.at(-1)?.proposals;
  const hash=proposals?.[2]?.hash;
  if(!hash)throw new Error("No quotation");
  for(const p of proposals?.slice(0,2)??[])await act(vendor,{op:"confirm",version:2,hash:p.hash},409);
  await act(buyer,{op:"confirm",version:2,hash});
  await act(vendor,{op:"confirm",version:3,hash});
  await act(buyer,{op:"complete",version:4,hash});
  expect(db.prepare("SELECT count(*) n FROM botrank_proofs WHERE subject='agent'").get()?.n).toBe(0);
  await act(vendor,{op:"complete",version:5,hash});
  expect((await buyer.send({kind:"list"})).cards[0]?.samples).toBe(1);
  const proof=db.prepare("SELECT peer,task FROM botrank_proofs WHERE subject='agent' AND dimension='reliability'").get();
  expect(proof?.peer).toBe(agentId);
  expect(proof?.task).toBeTruthy();
  await vendor.send({kind:"withdraw",intentId:initial.intentId,confirmed:true});
  await vendor.post(text,"另一个助手",{role:"supply",domain:"agent",agentId:sibling});
  expect((await buyer.send({kind:"list"})).cards[0]?.samples).toBe(0);
});

it("isolates actor model settings, sends only the authorized text and drops a late result after revocation",async()=>{
  const {user,db,store}=await network();
  const person=user("model_user"),other=user("model_other");
  const realm=botRankFor(store);
  const input={kind:"preview",model:"cloud",domain:"trade",role:"supply",text:"供应木柄软毛刷，位于昆明",
    fields:{内部备注:"仅限本人阅读"},confirmed:true};
  const driver=vi.spyOn(CloudLlmDriver.prototype,"streamCompletion");
  let allowed=true;
  const modelAnswer={model:"test-only",protocol:"openai_compatible" as const,chunkCount:1,artifacts:[],
    fullText:JSON.stringify({fields:[{field:"city",quote:"位于昆明",value:"昆明",confidence:0.98},
      {field:"unit_price",quote:"单价8元",value:"8元",confidence:1},{field:"verified",value:true,quote:"供应",confidence:1}]})};
  driver.mockResolvedValue(modelAnswer);
  store.createCloudProvider({createdByActorId:person.id,protocol:"openai_compatible",displayName:"测试专用",
    baseUrl:"https://model.example.com/v1",defaultModel:"test-only",apiKey:"synthetic-local-test"});
  await other.send(input,400);
  await person.send({...input,confirmed:false},403);
  await expect(realm.request(person.id,input,()=>true,true)).rejects.toMatchObject({httpStatus:403});
  expect(driver).not.toHaveBeenCalled();
  const x=await person.send(input);
  expect(x.draft?.facts.city).toBe("昆明");
  expect(x.draft?.facts.unit_price).toBeUndefined();
  expect(x.draft?.facts.verified).toBeUndefined();
  expect(JSON.stringify(driver.mock.calls[0]?.[0].messages)).not.toMatch(/内部备注|仅限本人阅读/);
  expect(JSON.stringify(x)).not.toContain("synthetic-local-test");
  driver.mockImplementationOnce(async()=>{allowed=false;return modelAnswer;});
  await expect(realm.request(person.id,input,()=>allowed)).rejects.toMatchObject({httpStatus:403});
  expect(driver).toHaveBeenCalledTimes(2);
  expect(db.prepare("SELECT count(*) n FROM br_intents WHERE owner=?").get(person.id)?.n).toBe(1);
});

it("uses both players' actual tolerances in a circle while preserving an exact circle rule",async()=>{
  const {user,store}=await network();
  const owner=user("tennis_owner"),member=user("tennis_member");
  for(const match of ["prefer","exact"] as const){
    const c=store.circleHub(owner.id,{kind:"create",confirmed:true,name:"网球小组"+match,description:"周六",
      policy:{template:"buddy",region:"only",city:"杭州",tags:["网球"],admission:"open",rules:"文明交流",
        kinds:["buddy","event"],autoMatch:true,moderate:false,fields:[{name:"活动",required:true,match:"exact"},{name:"水平",required:true,match}]}});
    const circleId=c.circle?.id;
    if(!circleId)throw new Error("Missing circle");
    store.circleHub(member.id,{kind:"join",confirmed:true,circleId});
    const v=await member.post("杭州周六上午网球3.5级，只打单打，水平差1.0以内","杭州球友",{},{},circleId);
    const result=await owner.post("杭州周六上午网球4.5级，只打单打，水平差1.0以内","周末球友",{},{},circleId);
    expect(result.cards).toHaveLength(match==="prefer"?1:0);
    await member.post("水平差更正为0.5","周末网球",{previousId:v.intentId},{},circleId);
    expect((await owner.send({kind:"list",circleId})).cards).toHaveLength(0);
  }
});
