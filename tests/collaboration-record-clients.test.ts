import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope, CollaborationRecord } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const name = "personal.collaboration_records";
const main_id = "act_bot_doc_writer";
const invoke = (bridge: LocalReverseMcpBridge, args: object = {}) =>
  bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call", params:{name, arguments:args}});
type Personal = NonNullable<CollaborationMcpScope["personal"]>;

it("rechecks exact record grants, source access and the session on every read", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath:":memory:", autoSeedPlatform:false, allowDevImpersonation:false, defaultBrowserPrincipalId:null,
  });
  const server = gateway.createNodeHttpServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + address.port;
    const store = gateway.platformStore;
    store.inbox.enable();
    const register = (handle:string) => store.registerHumanAccount({handle, display_name:handle, password:"Test-1234-Secret"});
    const owner = register("record_owner"), peer = register("record_peer"), viewer = register("record_viewer");
    const token = owner.session_token;
    const cli = (body?:object, session = token) => runCollabCli(["records", "--api-url", apiUrl, "--token", session,
      ...(body ? ["--json",JSON.stringify(body)] : [])]);
    const bridge = (personal:Personal, sessionToken = token) =>
      new LocalReverseMcpBridge({apiUrl, collaboration:{sessionToken, projectIds:["project"], personal}});
    const api = async (body:object, session = token, suffix = "") => {
      const response = await fetch(apiUrl + "/v1/platform/collaboration-records" + suffix, {
        method:"POST", headers:{authorization:"Bearer " + session, "content-type":"application/json"},
        body:JSON.stringify(body),
      });
      if (response.ok) expect(response.headers.get("cache-control")).toContain("no-store");
      return {status:response.status, data:await response.json()};
    };

    const me = owner.actor.actor_id, other = peer.actor.actor_id;
    const {room} = store.inboxAction(me, {action:"create", title:"Study", members:[other,viewer.actor.actor_id],
      client_thread_id:"study"}) as {room:string};
    for (const member of [other, viewer.actor.actor_id]) store.inboxAction(member, {action:"agree", thread_id:room});
    const first = store.sendMessage({threadId:room, senderActorId:me, body:"我整理好了宣传片的演示流程，先登录，再建群。"});
    expect(await cli()).toEqual({ok:true, data:{records:[]}});
    const second = store.sendMessage({threadId:room, senderActorId:other, body:"我根据你的演示流程排好了宣传片分镜，第一镜是登录。",
      replyToMessageId:first.message.message_id});
    const query = "宣传片  分镜";
    const list = await api({query});
    expect(list.status).toBe(200);
    const records = (list.data as {records:CollaborationRecord[]}).records;
    expect(records).toHaveLength(1);
    const record = records[0];
    if (!record) throw Error("Missing collaboration");
    const {id, partner, title, contribution, partnerWork, date} = record;
    const minimal = {records:[{id, partner, title, contribution, partnerWork, date}]};
    expect(await cli({query})).toEqual({ok:true, data:list.data});
    expect(await cli({id})).toEqual({ok:true, data:(await api({id})).data});
    expect(await api({main_id,id},token,"/assistant")).toEqual({status:200, data:minimal});
    expect((await api({main_id},token,"/assistant")).status).toBe(403);
    expect((await api([],token)).status).toBe(400);
    expect((await api({id},token,"?actor_id="+me)).status).toBe(403);
    for (const input of [{query,id},{owner:me},{id,shared:true},{action:"save",id}]) {
      expect((await api(input)).status).toBe(400);
      expect(await cli(input)).toMatchObject({ok:false});
    }
    const selection = {main_id,id};
    const read = bridge({collaborationRecords:selection}), find = bridge({collaborationRecords:{main_id,query}});
    selection.id = "other";
    expect(await invoke(read)).toMatchObject({result:{structuredContent:minimal}});
    expect(await invoke(find)).toMatchObject({result:{structuredContent:minimal}});
    const unrelated = bridge({drafts:true, pendingCount:true, recommendationFeedback:{kind:"feedbackList"},
      timeline:{action:"read", main_id, thread_id:room}});
    const tools = (b:LocalReverseMcpBridge) => b.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/list"});
    expect(JSON.stringify(await tools(read))).toContain(name);
    expect(JSON.stringify(await tools(unrelated))).not.toContain(name);
    const forbidden = {error:{data:{http_status:403}}};
    expect(await invoke(unrelated)).toMatchObject(forbidden);
    expect(await invoke(read,{id})).toMatchObject(forbidden);
    expect(await invoke(find,{query:""})).toMatchObject(forbidden);
    expect(await invoke(bridge({collaborationRecords:{main_id,query:"  "}}))).toMatchObject(forbidden);
    for (const session of [peer.session_token, viewer.session_token]) {
      const results = [await api({id},session), await cli({id},session),
        await invoke(bridge({collaborationRecords:{main_id,id}},session))];
      expect(results).toMatchObject([{status:403},{ok:false},forbidden]);
      for (const value of [id,title,contribution,partnerWork]) expect(JSON.stringify(results)).not.toContain(value);
    }

    const replacement = await gateway.dispatch({method:"POST", path:"/v1/platform/bots",
      headers:{authorization:"Bearer "+token}, body:{display_name:"Assistant", bot_engine:"local_oar",
        oar_runtime_family:"codex", default_permission_profile:"read_only_probe"}});
    store.openDraftAgent(me, (replacement.body as {bot:{actor_id:string}}).bot.actor_id);
    expect(await invoke(read)).toMatchObject(forbidden);
    expect(await invoke(find)).toMatchObject(forbidden);
    store.openDraftAgent(me, main_id);
    store.retractMessage({actorId:other, messageId:second.message.message_id});
    expect(await invoke(read)).toMatchObject(forbidden);
    expect(await invoke(find)).toMatchObject({result:{structuredContent:{records:[]}}});
    expect((await api({id})).status).toBe(403);
    expect(await cli({id})).toMatchObject({ok:false});
    expect(await cli({query})).toEqual({ok:true, data:{records:[]}});
    store.revokeSessionToken(token);
    expect((await api({id})).status).toBe(401);
    expect(await cli({id})).toMatchObject({ok:false, error:{code:"UNAUTHORIZED"}});
    expect(await invoke(read)).toMatchObject({error:{data:{http_status:401}}});
  } finally {
    server.close();
    gateway.close();
  }
});

it("does not relay a legacy full listing or private links through a selected record grant", async () => {
  const visible = {id:"one", partner:"A", title:"Design", contribution:"Draft", partnerWork:"Change", date:"2026-01-01"};
  const records = [{...visible, review:"personal", actorId:"secret", chat:"secret", workId:"secret", partnerKey:"secret"},
    {...visible, id:"two", title:"irrelevant"}];
  const bridge = (collaborationRecords:NonNullable<Personal["collaborationRecords"]>) => new LocalReverseMcpBridge({
    apiUrl:"https://example.invalid", collaboration:{sessionToken:"test-session", projectIds:[], personal:{collaborationRecords}},
    fetchImpl:async () => Response.json({records, internal:"secret"}),
  });
  const expected = (items:object[]) => ({result:{structuredContent:{records:items}}});
  const result = await invoke(bridge({main_id,query:"Ｄｅｓｉｇｎ draft"}));
  expect(result).toMatchObject(expected([visible]));
  expect(JSON.stringify(result)).not.toMatch(/secret|personal|irrelevant/);
  expect(await invoke(bridge({main_id,query:"personal"}))).toMatchObject(expected([]));
  expect(await invoke(bridge({main_id,id:"one"}))).toMatchObject(expected([{...visible,review:"personal"}]));
  expect(await invoke(bridge({main_id,id:"missing"}))).toHaveProperty("error");
});
