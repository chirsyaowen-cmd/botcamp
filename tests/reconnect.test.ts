import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { RankView } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";

const start = Date.parse("2031-06-11T08:00:00+08:00");
let gateway: BotCampApiGateway;
afterEach(() => {
  gateway?.close();
  vi.useRealTimers();
});

async function fixture(anonymous = false) {
  vi.useFakeTimers({toFake:["Date","setInterval","clearInterval"]});
  vi.setSystemTime(start);
  gateway = new BotCampApiGateway({platformDbPath:":memory:", autoSeedPlatform:false,
    allowDevImpersonation:false, defaultBrowserPrincipalId:null, cleanWorkspaceBootstrap:true});
  const store = gateway.platformStore;
  store.inbox.enable();
  const policy = {chat:false,group:false,project:"",ceiling:"",notes:""};
  const user = (handle: string, display_name: string) => {
    const {actor, session_token: token} = store.registerHumanAccount({handle, display_name, password:randomUUID()+"Az!"});
    const id = actor.actor_id;
    async function rank(body: object) {
      const result = await gateway.dispatch({method:"POST",path:"/v1/platform/botrank",body,
        headers:{authorization:"Bearer "+token}});
      expect(result.status, JSON.stringify(result.body).slice(0,160)).toBe(200);
      return result.body as RankView;
    }
    async function publish(text: string, profile = true) {
      const {draftId} = await rank({kind:"preview",text});
      return rank({kind:"publish",draftId,confirmed:true,summary:text,disclosed:[],
        ...(profile?{privacy:policy}:{alias:display_name}),expiresAt:start+2*3_600_000});
    }
    return {id, token, rank, publish};
  };
  const a = user("searcher", "Avery"), b = user("artist", "Cam"), c = user("viewer", "Cam");
  const {room} = store.inboxAction(a.id,{action:"create",title:"Studio",members:[b.id,c.id],
    client_thread_id:randomUUID()}) as {room:string};
  for(const u of [b,c])store.inboxAction(u.id,{action:"agree",thread_id:room});
  const send = (senderActorId:string,body:string) => store.sendMessage({senderActorId,threadId:room,body}).message;
  send(c.id,"建议把演示放在片头。");
  send(a.id,"我整理好了宣传片的演示流程。");
  const board = send(b.id,"我按你的演示流程排好了宣传片分镜，第一镜是登录。");
  send(a.id,"项目取消了，这次不拍了。");
  expect(store.collaborationEvents.list(a.id)).toMatchObject([{actorId:b.id}]);
  const dm = store.createOrGetDirectThread(a.id,"doc_helper").thread.thread_id;
  store.notices.settings(a.id,{timezone:"Asia/Shanghai",brief_time:"09:00"});
  const history = () => store.listThreadMessages({viewerActorId:a.id,threadId:dm}).messages;
  const reminders = () => history().filter(m => m.notice?.kind==="reconnect");
  await b.publish("我是摄影师，承接拍摄。", !anonymous);
  await c.publish("我是摄影师，愿意拍摄宣传片，擅长自然光和运动镜头。");
  const view = await a.publish("想找一位摄影师，周六拍摄宣传片，擅长自然光和运动镜头。");
  const card = view.cards.find(row => row.peer?.id!==c.id);
  if(!card || !view.intentId) throw Error("Missing matching listing");
  const {matchId, recommendationId} = card;
  const status = () => store.notices.reconnectStatus(a.id,matchId);
  const sweep = () => botRankFor(store).sweep(Date.now());
  const deliver = () => store.deliverPrivateNotices(a.id,Date.now());
  return {store, a,b,c,board,history,reminders,view,matchId,recommendationId,intentId:view.intentId,status,sweep,deliver};
}

it("keeps the normal order and sends a single private reminder after a background sweep, even on rollback",async()=>{
  const {store,a,b,c,history,reminders,matchId,intentId,view,status,sweep,deliver}=await fixture();
  const db=store.getDatabaseHandle();
  expect(view.cards.map(card=>card.peer?.id)).toEqual([c.id,b.id]);
  expect(view.cards[0]?.score).toBeGreaterThan(view.cards[1]?.score??0);
  expect(JSON.stringify(view)).not.toMatch(/分镜|演示流程/);
  sweep();
  expect(status()).toMatchObject({state:"queued",match_id:matchId,intent_id:intentId});
  db.exec("CREATE TRIGGER fail_notice BEFORE INSERT ON im_messages WHEN NEW.message_id LIKE 'msg_notice_%' BEGIN SELECT RAISE(ABORT,'not sent'); END");
  expect(deliver).toThrow();
  db.exec("DROP TRIGGER fail_notice");
  expect(status()?.state).toBe("queued");
  expect(deliver()).toHaveLength(1);
  const message=reminders()[0];
  if(!message)throw Error("Missing reminder");
  expect(message.body).toContain("宣传片分镜");
  expect(message.body).not.toMatch(/第一镜|演示流程/);
  expect(message.notice?.links).toMatchObject([{match_id:matchId,intent_id:intentId}]);
  expect(status()).toMatchObject({state:"sent",body:message.body});
  expect(db.prepare("SELECT body FROM im_messages WHERE message_id=?").get(message.message_id)?.body).toBe("私人提醒");
  for(const u of [b,c]){
    expect(store.getMessageByIdForViewer(message.message_id,u.id)).toBeNull();
    expect(store.notices.reconnectStatus(u.id,matchId)).toBeUndefined();
  }
  for(const u of [a,b,c]){
    expect((await u.rank({kind:"prechat",op:"list"})).preChats).toEqual([]);
    expect(JSON.stringify(await u.rank({kind:"list",readOnly:true}))).not.toMatch(/分镜|演示流程/);
  }
  vi.setSystemTime(start+3_600_000);
  sweep(); deliver(); deliver();
  expect(reminders()).toHaveLength(1);
  expect(history().flatMap(m=>m.notice?.links??[]).filter(l=>l.match_id===matchId)).toHaveLength(1);
});

it("coalesces a real deadline and previous collaboration into one private delivery",async()=>{
  const {store,a,history,reminders,matchId,status,sweep,deliver}=await fixture();
  store.notices.settings(a.id,{timezone:"Asia/Shanghai",brief_time:"11:00"});
  sweep(); deliver();
  const [message]=reminders();
  expect(message?.body).toContain("宣传片分镜");
  expect(message?.body).toContain("10:00 截止");
  expect(status()?.body).toBe(message?.body);
  await a.rank({kind:"list"});
  sweep(); deliver();
  expect(history().flatMap(m=>m.notice?.links??[]).filter(l=>l.match_id===matchId)).toHaveLength(1);
});

it("never identifies an alias, even if it equals a current collaborator's name",async()=>{
  const {reminders,sweep,deliver,status}=await fixture(true);
  sweep(); deliver();
  expect(reminders()).toEqual([]);
  expect(status()).toBeUndefined();
});

it.each(["pause","stop","expire","retract","block","revoke","person","direction","opportunity","later"])(
  "rechecks a queued reminder before delivery after %s",async change=>{
    const {a,b,board,store,status,reminders,sweep,deliver,intentId,recommendationId}=await fixture();
    sweep();
    expect(status()?.state).toBe("queued");
    vi.setSystemTime(start+2000);
    switch(change){
      case "pause": await a.rank({kind:"pause",intentId,confirmed:true,revision:1});break;
      case "stop": await a.rank({kind:"search",op:"stop",intentId,confirmed:true,revision:1});break;
      case "expire": vi.setSystemTime(start+3*3_600_000);break;
      case "retract": store.retractMessage({actorId:b.id,messageId:board.message_id});break;
      case "block": {
        const block={blocker_actor_id:b.id,blocked_actor_id:a.id};
        store.governance.blockActor(block);
        store.governance.unblockActor(block);
        break;
      }
      case "revoke": store.collaborationEvents.revoke(a.id);break;
      default: {
        const scope=change==="later"?"pause":change;
        const {feedbackReceipt}=await a.rank({kind:"feedbackSet",scope,recommendationId,requestId:randomUUID()});
        if(scope==="pause")await a.rank({kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
      }
    }
    deliver();
    expect(status()).toBeUndefined();
    expect(reminders()).toEqual([]);
  });

it("pins a single reminder for CLI and MCP and rechecks the source and session", async()=>{
  const {a,b,c,store,sweep,deliver,matchId,status,board}=await fixture();
  sweep(); deliver();
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if(!addr || typeof addr==="string")throw Error("No gateway");
    const apiUrl="http://127.0.0.1:"+addr.port;
    const selection={main_id:"act_bot_doc_writer",match_id:matchId};
    const bridge=(sessionToken:string)=>new LocalReverseMcpBridge({apiUrl,
      collaboration:{projectIds:[],sessionToken,personal:{collaborationRecords:selection}}});
    const invoke=(client:LocalReverseMcpBridge,args:object={})=>client.handleMcpJsonRpcMessage({
      jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"personal.collaboration_records",arguments:args}});
    const cli=(token:string)=>runCollabCli(["records","--token",token,"--api-url",apiUrl,
      "--json",JSON.stringify({match_id:matchId})]);
    const owner=bridge(a.token);
    const data={reconnect:status()};
    expect(data.reconnect?.state).toBe("sent");
    expect(await cli(a.token)).toEqual({ok:true,data});
    expect(await invoke(owner)).toMatchObject({result:{structuredContent:data}});
    const denial={error:{data:{http_status:403}}};
    expect(await invoke(owner,{match_id:matchId})).toMatchObject(denial);
    for(const u of [b,c]){
      expect(await cli(u.token)).toMatchObject({ok:false});
      expect(await invoke(bridge(u.token))).toMatchObject(denial);
    }
    store.retractMessage({messageId:board.message_id,actorId:b.id});
    expect(status()).toBeUndefined();
    expect(await cli(a.token)).toMatchObject({ok:false});
    expect(await invoke(owner)).toMatchObject(denial);
    store.revokeSessionToken(a.token);
    expect(await invoke(owner)).toMatchObject({error:{data:{http_status:401}}});
  } finally { server.close(); }
});
