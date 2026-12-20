import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import {
  collaborationTurn, introductionCommand, type CollaborationSuggestion, type RankView,
} from "../packages/contracts/src/index.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { isPostgres } from "../services/api/src/storage/postgres.js";

const cleanup:(()=>void)[]=[];
afterEach(()=>{
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) close();
});

async function network() {
  const dir=mkdtempSync(join(tmpdir(),"introductions-"));
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
  const platformDbPath=join(dir,"private.sqlite");
  const api=new BotCampApiGateway({platformDbPath,autoSeedPlatform:false,allowDevImpersonation:true,
    defaultBrowserPrincipalId:null,cleanWorkspaceBootstrap:false});
  cleanup.push(()=>api.close());
  const store=api.platformStore;
  store.inbox.enable();
  const server=api.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  cleanup.push(()=>{server.closeAllConnections();server.close();});
  const addr=server.address();
  if (!addr || typeof addr==="string") throw Error("Missing port");
  const apiUrl="http://127.0.0.1:"+addr.port;
  const localArgs = isPostgres(store.getDatabaseHandle()) ? ["--postgres"] : ["--db-path", platformDbPath];
  function account(handle:string) {
    const {actor,session_token:token}=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"a!"});
    const id=actor.actor_id;
    const main=store.projectReviews.main(id);
    if (!main) throw Error("Missing assistant");
    const turn=(body:string)=>({main_id:main.actor_id,client_message_id:randomUUID(),body});
    const cli=(body:object,local=false,command="botrank")=>runCollabCli([
      command,...(local ? localArgs : ["--api-url",apiUrl]),"--token",token,"--json",JSON.stringify(body),
    ]);
    const mcp=(introductions=true,matchId?:string)=>{
      const client=new LocalReverseMcpBridge({apiUrl,collaboration:{
        sessionToken:token,projectIds:[],botrank:{members:true,introductions,clarify:true,
          ...(matchId?{prechatMatchIds:[matchId],evidence:{matchId}}:{})},personal:{mainTurn:turn("暂停认识新人")},
      }});
      return (args:object,name="botrank.introductions")=>client.handleMcpJsonRpcMessage({
        jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args},
      });
    };
    async function post<T=RankView>(body:object,path="botrank",status=200) {
      const result=await api.dispatch({method:"POST",path:"/v1/platform/"+path,body,headers:{authorization:"Bearer "+token}});
      expect(result.status,JSON.stringify(result.body)).toBe(status);
      return result.body as T;
    }
    return {id,token,turn,cli,mcp,post};
  }
  return {api,store,account};
}

const list={kind:"introductions",op:"list"};
it("distinguishes social introductions from commands and ignores hypothetical or quoted decisions",()=>{
  const text="最近想认识几个做过社区冷启动的创业者。私下备注。";
  expect(collaborationTurn(text)?.fields).toEqual({
    who:"做过社区冷启动的创业者",goal:"交流经验",alias:"交流伙伴",requirements:"",
  });
  expect(collaborationTurn("我想认识有海外社区运营经验的人")?.fields?.who).toBe("有海外社区运营经验的人");
  expect(collaborationTurn("我想认识几个做社区运营的同行")?.fields?.who).toBe("做社区运营的同行");
  for (const message of [text,"可以继续介绍了吗？","如果这周先别介绍","她说：暂停认识新人","「可以继续介绍了」"])
    expect(introductionCommand(message)).toBeUndefined();
});

it("limits Agent access to delegated prompts and requires an authenticated owner on every surface",async()=>{
  const {api,store,account}=await network();
  const a=account("first_intro"), b=account("next_intro"), c=account("other_intro");
  const tool=a.mcp();
  const message=a.turn("我想认识做过社区冷启动的创业者。私人指导。");
  const {suggestion}=await a.post<{suggestion:CollaborationSuggestion}>(message,"im/main-agent/turn");
  expect(suggestion.status).toBe("pending");
  expect((await a.post({kind:"list"})).intents).toEqual([]);
  const introduction={topic:"社区冷启动",available:true,willing:true,prechat:true,autoGroup:false};
  const confirm={kind:"suggestion",id:suggestion.id,decision:"confirm",confirmed:true,fields:suggestion,introduction};
  await a.post(confirm,"botrank/assistant",403);
  const {intentId}=await a.post(confirm);
  const summary="分享摄影社区冷启动经验";
  const {draftId}=await b.post({kind:"preview",text:summary,role:"buddy",domain:"custom"});
  const published=await b.cli({kind:"publish",draftId,summary,alias:"摄影伙伴",confirmed:true,disclosed:[],introduction});
  expect(published,published.ok?undefined:JSON.stringify(published.error)).toMatchObject({ok:true});
  const current=await a.post(list);
  for (const local of [false,true]) expect(await a.cli(list,local)).toEqual({ok:true,data:current});
  const row=current.introductions?.records[0];
  if (!row) throw Error("Missing opportunity");
  expect(row.state).toBe("ask");
  const expected={introductionPrompts:[{id:row.id,peer:row.peer,reason:row.reason}]};
  for (const op of ["list","advance"]) {
    const response=await tool({op,intentId});
    expect(response).toMatchObject({result:{structuredContent:expected}});
    expect(JSON.stringify(response)).not.toMatch(/私人指导|revision|grants|paused|choice|autoGroup/);
  }
  const decide={...list,op:"decide",id:row.id,revision:row.revision,confirmed:true,choice:"agree"};
  for (const payload of [decide,{...list,op:"pause",confirmed:true,clientId:randomUUID()},
    {...list,op:"grant",intentId,grant:{...introduction,autoGroup:true},revision:1,confirmed:true}]) {
    const {kind,...args}=payload;
    await a.post({...args,kind},"botrank/assistant",403);
    expect(await tool(args)).toHaveProperty("error");
  }
  expect(await tool({op:"list",confirmed:true})).toHaveProperty("error");
  expect(await a.mcp(false)({op:"list"})).toHaveProperty("error");
  expect(await tool({},"personal.main_turn")).toHaveProperty("error");
  expect(await c.cli(decide)).toMatchObject({ok:false});
  expect((await api.dispatch({method:"POST",path:"/v1/platform/botrank",
    headers:{"x-actor-handle":"first_intro"},body:decide})).status).toBe(403);
  expect((await api.dispatch({method:"POST",path:"/v1/platform/botrank?token="+a.token,
    headers:{},body:decide})).status).toBe(403);
  expect(await a.post(list)).toEqual(current);
  const other=await b.post(list);
  expect(await a.cli(decide,true)).toMatchObject({ok:true});
  expect(await b.post(list)).toEqual(other);
  const peer=other.introductions?.records[0];
  const accepted=await b.post({...decide,revision:peer?.revision});
  const room=accepted.introductions?.records[0]?.room;
  expect(room).toBeTruthy();
  expect((await a.post(list)).introductions?.records[0]?.room).toBe(room);
  store.revokeSessionToken(a.token);
  expect(await a.cli(list)).toMatchObject({ok:false});
  expect(await a.cli(list,true)).toMatchObject({ok:false});
  expect(await tool({op:"list"})).toHaveProperty("error");
});

it("returns the owner's own entry to both CLIs and keeps it outside delegated prompts",async()=>{
  const {store,account}=await network();
  const a=account("speaking_owner"), b=account("silent_owner"), c=account("observer_only");
  const introduction={topic:"local communities",available:true,willing:true,prechat:true,autoGroup:false};
  for(const [user,summary] of [[a,"Share my experience"],[b,"Learn about meetups"]] as const) {
    const {draftId}=await user.post({kind:"preview",text:summary,role:"buddy",domain:"custom"});
    await user.post({kind:"publish",draftId,summary,alias:"partner",confirmed:true,disclosed:[],introduction});
  }
  const first=(await a.post(list)).introductions?.records[0];
  if (!first) throw Error("Missing shared topic");
  const {matchId,id,revision}=first;
  const talk=async (user:typeof a,action:object)=>(await user.post({
    kind:"negotiate",confirmed:true,matchId,action,
  })).negotiation;
  const start=await talk(a,{op:"view"});
  const sent=await talk(a,{op:"offer",formal:false,version:start?.version,proposals:[{scope:"See you Saturday"}]});
  const back=await talk(a,{op:"handback",version:sent?.version});
  await talk(b,{op:"takeover",version:back?.version}); // a control action only
  const tool=a.mcp();
  expect(await tool({op:"list"})).toMatchObject({result:{structuredContent:{introductionPrompts:[{id}]}}});
  const agree={...list,op:"decide",id,revision,confirmed:true,choice:"agree"};
  await a.post(agree);
  await b.post(agree);
  const room=(await a.post(list)).introductions?.records[0]?.room;
  if (!room) throw Error("Missing group");
  for (const user of [a,b]) {
    const own=await user.post(list);
    expect(own.introductions).toMatchObject({records:[{room,newMatch:user===b}],unreadNewMatches:Number(user===b)});
    for (const local of [false,true]) expect(await user.cli(list,local)).toEqual({ok:true,data:own});
  }
  expect(await c.cli(list)).toMatchObject({ok:true,data:{introductions:{records:[],unreadNewMatches:0}}});
  expect(await tool({op:"list"})).toMatchObject({result:{structuredContent:{introductionPrompts:[]}}});
  expect(JSON.stringify(await tool({op:"list"}))).not.toMatch(/newMatch|Saturday|thr_grp/);
  store.revokeSessionToken(a.token);
  expect(await tool({op:"list"})).toHaveProperty("error");
  expect(await a.cli(list)).toMatchObject({ok:false});
});

it("applies private owner commands once and resumes on the owner's Monday across a DST change",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2027-03-13T23:00:00Z"));
  const {account,api,store}=await network();
  const a=account("week_intro");
  store.notices.settings(a.id,{timezone:"America/New_York"});
  const {thread}=await a.post<{thread:{thread_id:string}}>({},"im/main-agent");
  const path="im/threads/"+thread.thread_id+"/messages";
  const cmd=a.turn("这周先别介绍新人");
  const receipt=await a.post({body:cmd.body,client_message_id:cmd.client_message_id,main_agent:true},path);
  expect(receipt).toMatchObject({introduction:true,body:expect.any(String)});
  expect(await a.cli(cmd,false,"main")).toMatchObject({ok:true,data:receipt});
  const monday=Date.parse("2027-03-15T04:00:00Z");
  expect((await a.post(list)).introductions).toMatchObject({paused:true,resumeAt:monday});
  vi.setSystemTime(monday);
  await api.tickDueBotSchedules(monday);
  expect((await a.post(list)).introductions?.paused).toBe(false);
  await a.cli(cmd,false,"main");
  expect((await a.post(list)).introductions?.paused).toBe(false);
  await a.post(a.turn("最近别给我介绍人"),"im/main-agent/turn");
  await api.tickDueBotSchedules(monday+14*86400000);
  expect((await a.post(list)).introductions?.paused).toBe(true);
  await a.post(a.turn("可以继续介绍了"),"im/main-agent/turn");
  expect((await a.post(list)).introductions?.paused).toBe(false);
  expect(store.listThreadMessages({threadId:thread.thread_id,viewerActorId:a.id}).messages
    .filter(m=>m.message_kind!=="system")).toHaveLength(0);
});

it("keeps candidate discovery active but rejects queued MCP questions across a pause and resume",async()=>{
  const {account}=await network();
  const a=account("question_owner"), b=account("question_peer");
  const paused=await a.post({...list,op:"pause",confirmed:true,clientId:randomUUID()});
  expect(paused.introductions?.paused).toBe(true);
  for (const [person,text,autonomy] of [
    [b,"保温杯工厂供应，8天交货，单价19元，100个起订","none"],
    [a,"采购500个保温杯，必须定制包装，交期30天以内。","clarify"],
  ] as const) {
    const {draftId}=await person.post({kind:"preview",text});
    await person.post({kind:"publish",draftId,summary:"保温杯",alias:"测试",confirmed:true,disclosed:[],autonomy});
  }
  const stale=(await a.post({kind:"list"})).cards[0];
  if (!stale?.contactToken) throw Error("Missing queue token");
  const tool=a.mcp();
  const ask=(contactToken=stale.contactToken)=>tool({matchId:stale.matchId,contactToken},"botrank.ask");
  expect(await ask()).toHaveProperty("error");
  await a.post({...list,op:"resume",confirmed:true,clientId:randomUUID()});
  expect(await ask()).toHaveProperty("error");
  const current=(await a.post({kind:"list"})).cards[0]?.contactToken;
  expect(current).toBeTruthy();
  expect(current).not.toBe(stale.contactToken);
  expect((await b.post({kind:"list"})).cards[0]?.questions).toEqual([]);
  expect(await ask(current)).toHaveProperty("result");
  expect((await b.post({kind:"list"})).cards[0]?.questions).toContain("定制包装");
});

it("shares an owner-reviewed exchange across private chat, CLI and scoped MCP, including revocation",async()=>{
  vi.useFakeTimers({toFake:["Date"]});
  const {store,account}=await network();
  const a=account("peer_host"),b=account("peer_guest"),c=account("peer_outside");
  const intro="想认识做读书社区的同行，交流第一批读者的留存";
  const fact="把整本书改成一天一小节后，坚持到第七天的人从三位增加到九位。";
  const privacy={chat:true,group:false,project:"",ceiling:"",notes:"internal note"};
  const chat={privacy,autonomy:"clarify",prechat:{topics:["experiments","discussion"],facts:{}}};
  const draft=async(who:typeof a)=>{
    const {suggestion:s}=await who.post<{suggestion:CollaborationSuggestion}>(
      who.turn("最近想认识几个做读书社区的人。私人内容。"),"im/main-agent/turn");
    expect(s.status).toBe("pending");
    return {kind:"suggestion",id:s.id,fields:{...s,peerSummary:intro},decision:"confirm",confirmed:true};
  };
  const start=await draft(a);
  await a.post({...start,...chat},"botrank/assistant",403);
  await a.post({...start,...chat,confirmed:false},"botrank",403);
  await c.post({...start,...chat},"botrank",403);
  expect((await a.post({kind:"list"})).intents).toEqual([]);
  const only=await a.post({...start,privacy:{...privacy,chat:false}});
  expect(only.intents[0]).toMatchObject({summary:intro,autonomy:"none"});
  expect(JSON.stringify(only)).not.toMatch(/私人内容|internal note/);
  const other=await draft(b);
  expect(await b.cli({...other,...chat,prechat:{...chat.prechat,facts:{experiments:fact}}}))
    .toMatchObject({ok:true,data:{cards:[]}});
  const listChats={kind:"prechat",op:"list"};
  expect((await a.post(listChats)).preChats).toEqual([]);
  expect((await a.post({kind:"list"})).cards).toHaveLength(1);
  const grant={kind:"prechatGrant",intentId:only.intentId,version:0,previousRevision:1,confirmed:true,...chat};
  await a.post(grant,"botrank/assistant",403);
  expect(await a.cli(grant)).toMatchObject({ok:true,data:{cards:[]}});
  expect(await a.cli(grant)).toMatchObject({ok:false});
  const matchId=(await a.post(listChats)).preChats?.[0]?.matchId;
  if(!matchId)throw Error("No authorized exchange");
  const tool=a.mcp(true,matchId);
  expect(await tool({},"botrank.list")).toMatchObject({result:{structuredContent:{cards:[]}}});
  expect(await a.mcp()({matchId},"botrank.prechat_status")).toHaveProperty("error");
  expect(await c.mcp(true,matchId)({matchId},"botrank.prechat_status")).toHaveProperty("error");
  expect(await tool({matchId},"botrank.prechat_status")).toMatchObject({result:{structuredContent:{
    prechatStatus:{state:"open",matchId},
  }}});
  for(let i=0;i<2;i++){
    vi.setSystemTime(Date.now()+30_000);
    await prechats(store).tick();
  }
  const evidence={kind:"evidence",matchId};
  const current=await a.post(evidence);
  const sourceId=current.evidence?.sources.find(s=>s.condition==="discovery")?.sourceId;
  expect(sourceId).toBeTruthy();
  const detail=await a.post({...evidence,sourceId});
  expect(detail.evidence?.source?.text).toContain(fact);
  expect(await a.cli({...evidence,sourceId},true)).toEqual({ok:true,data:detail});
  expect(await tool({sourceId},"botrank.evidence")).toMatchObject({result:{structuredContent:detail}});
  expect(await c.mcp(true,matchId)({sourceId},"botrank.evidence")).toHaveProperty("error");
  const stop={kind:"prechatGrant",intentId:only.intentId,confirmed:true,autonomy:"none",version:1};
  expect(await tool(stop,"botrank.prechatGrant")).toHaveProperty("error");
  expect(await c.cli(stop)).toMatchObject({ok:false});
  expect(await a.cli(stop,true)).toMatchObject({ok:true});
  expect(await tool({matchId},"botrank.prechat_status")).toHaveProperty("error");
  expect(await tool({sourceId},"botrank.evidence")).toHaveProperty("error");
  expect(await a.cli(evidence)).toMatchObject({ok:false});
  expect(await a.post({kind:"list"})).toMatchObject({cards:[],intents:[{intentId:only.intentId,autonomy:"none"}]});
  expect(JSON.stringify(await a.post(listChats))).not.toContain(fact);
});
