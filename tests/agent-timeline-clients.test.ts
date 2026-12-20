import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const invoke = (bridge: LocalReverseMcpBridge, name = "personal.timeline", args = {}) =>
  bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call", params:{name, arguments:args}});

it("keeps delegated timeline reads, corrections and private turns within their original scopes", async () => {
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
    const owner = register("timeline_cli"), other = register("timeline_other");
    const token = owner.session_token;
    const main_id = "act_bot_doc_writer";
    const cli = (action:string, input:object, session = token) =>
      runCollabCli([action,"--api-url",apiUrl,"--token",session,"--json",JSON.stringify(input)]);
    const bridge = (personal: NonNullable<CollaborationMcpScope["personal"]>, sessionToken = token) =>
      new LocalReverseMcpBridge({apiUrl, collaboration:{sessionToken, projectIds:[], personal}});

    const turn = {main_id, client_message_id:"voice-request", body:"写一篇宣传片口播"};
    const sender = bridge({mainTurn:turn});
    expect(await invoke(sender, "personal.main_turn", {body:"修改另一份文稿"})).toHaveProperty("error");
    expect(await invoke(sender, "personal.main_turn")).toHaveProperty("result");
    await gateway.botOrchestrator.waitForIdle();
    const first = await cli("main", turn);
    expect(first).toMatchObject({ok:true, data:{status:"final", draft_source:{revision:1}}});
    if (!first.ok) throw Error("Missing delivery");
    const {thread_id, message_id} = first.data as {thread_id:string; message_id:string};
    expect(await invoke(sender, "personal.main_turn")).toMatchObject({result:{structuredContent:first.data}});
    expect(await invoke(sender)).toHaveProperty("error");

    const finance = {main_id, client_message_id:"finance-plan", body:"讨论融资计划，内部预算代号木星"};
    const second = await cli("main", finance);
    if (!second.ok) throw Error("Missing discussion");
    await gateway.botOrchestrator.waitForIdle();
    const destination = (second.data as {thread_id:string}).thread_id;
    expect(destination).not.toBe(thread_id);
    const all = {main_id, action:"read"};
    const read = {main_id, action:"read", thread_id} as const;
    const selection = {...read};
    const reader = bridge({timeline:selection});
    selection.thread_id = destination;
    const correction = {main_id, action:"move", message_id, thread_id:destination} as const;
    const mover = bridge({timeline:correction});
    expect(await invoke(reader, "personal.timeline", {thread_id:destination})).toHaveProperty("error");
    expect(await invoke(mover, "personal.timeline", {action:"read"})).toHaveProperty("error");
    expect(await invoke(bridge({drafts:true}))).toHaveProperty("error");
    expect(await invoke(bridge({timeline:read},other.session_token))).toHaveProperty("error");
    expect(await cli("timeline", correction, other.session_token)).toMatchObject({ok:false});

    const recent = {...all, limit:1, compact:true};
    const page = await cli("timeline", recent);
    if (!page.ok) throw Error("Missing page");
    const http = await gateway.dispatch({method:"POST",path:"/v1/platform/im/main-agent/timeline",
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:recent});
    expect(page.data).toEqual(http.body);
    const {version} = page.data as {version:string};
    expect(await cli("timeline",{...recent,if_version:version})).toEqual({ok:true,data:{unchanged:true,version}});
    expect(await invoke(reader,"personal.timeline",{limit:8})).toHaveProperty("error");
    const before = await cli("timeline", read);
    expect(before).toMatchObject({ok:true, data:{rooms:[{thread:{thread_id}, has_delivery:true, draft:{revision:1}}], moves:{}}});
    if (!before.ok) throw Error("Missing task");
    expect(before.data).not.toHaveProperty("has_confirmed_schedule");
    expect(JSON.stringify(before.data)).not.toContain("木星");
    expect(await invoke(mover)).toMatchObject({result:{structuredContent:{ok:true}}});
    expect(await cli("timeline", all)).toMatchObject({ok:true, data:{moves:{[message_id]:destination}}});
    // The association changes neither the execution thread nor which messages the recipient may read.
    expect(await invoke(reader)).toMatchObject({result:{structuredContent:before.data}});
    const isolated = await invoke(bridge({timeline:{...read, thread_id:destination}}));
    expect(JSON.stringify(isolated)).toContain("木星");
    expect(JSON.stringify(isolated)).not.toContain(turn.body);
    expect(await cli("timeline", {...correction, thread_id:null})).toMatchObject({ok:true,data:{ok:true}});
    expect(await cli("timeline", all)).toMatchObject({ok:true,data:{moves:{[message_id]:null}}});
    expect(await cli("timeline", read)).toEqual(before);

    // An ambiguous request returns no task identifiers to an execution assistant.
    const duplicate = await cli("main", {...turn, client_message_id:"second-voice"});
    if (!duplicate.ok) throw Error("Missing second delivery");
    await gateway.botOrchestrator.waitForIdle();
    const secondVoice = (duplicate.data as {thread_id:string}).thread_id;
    const edit = {main_id, client_message_id:"short-edit", body:"把口播第一版的结尾缩短"};
    expect(await cli("main",edit)).toMatchObject({ok:true, data:{
      status:"clarify", candidates:expect.arrayContaining([thread_id, secondVoice]),
    }});
    const pending = bridge({mainTurn:edit});
    const clarify = await invoke(pending,"personal.main_turn");
    expect(clarify).toMatchObject({result:{structuredContent:{status:"clarify"}}});
    expect(JSON.stringify(clarify)).not.toContain(thread_id);
    expect(await invoke(pending,"personal.main_turn",{confirm_thread_id:secondVoice})).toHaveProperty("error");
    const selected = {...edit,confirm_thread_id:thread_id};
    const confirmed = bridge({mainTurn:selected});
    expect(await invoke(confirmed,"personal.main_turn")).toMatchObject({result:{structuredContent:{thread_id}}});
    await gateway.botOrchestrator.waitForIdle();
    expect(await cli("main", selected)).toMatchObject({ok:true, data:{
      status:"final", thread_id, source_revision:1, draft_activity:{revision:2},
    }});
    expect(await cli("timeline", {...read,thread_id:secondVoice})).toMatchObject({
      ok:true, data:{rooms:[{draft:{revision:1}}]},
    });
    store.revokeSessionToken(token);
    expect(await invoke(reader)).toHaveProperty("error");
    expect(await invoke(mover)).toHaveProperty("error");
    expect(await invoke(sender,"personal.main_turn")).toHaveProperty("error");
    expect(await cli("timeline", all)).toMatchObject({ok:false});
  } finally {
    server.close();
    gateway.close();
  }
});

it("sends the pinned upload and returns a clarification without disclosing other candidates", async () => {
  const file = {kind:"file" as const, title:"brief.txt", upload_id:"brief"};
  const turn = {main_id:"main", client_message_id:"request", body:"继续修改", attachments:[file]};
  const sent: unknown[] = [];
  const bridge = new LocalReverseMcpBridge({
    apiUrl:"https://example.invalid", collaboration:{sessionToken:"session", projectIds:[], personal:{mainTurn:turn}},
    fetchImpl:async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({status:"clarify", body:"private", candidates:["private-task"]});
    },
  });
  file.upload_id = "other";
  expect(await invoke(bridge, "personal.main_turn", {attachments:[file]})).toHaveProperty("error");
  const result = await invoke(bridge, "personal.main_turn");
  expect(sent).toEqual([{...turn, attachments:[{...file, upload_id:"brief"}]}]);
  expect(result).toMatchObject({result:{structuredContent:{status:"clarify"}}});
  expect(JSON.stringify(result)).not.toContain("private");
});

it("limits draft comparisons to the two selected deliveries across HTTP, CLI and MCP, including revocation", async () => {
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
    const create = (handle: string) => store.registerHumanAccount({handle,display_name:handle,password:"Test-1234-Secret"});
    const owner = create("pair_author"), reader = create("pair_reader");
    const bot = store.createBotActor({ownerActorId:owner.actor.actor_id, displayName:"Editor", botEngine:"builtin"});
    const {task_id} = store.createWorkspaceTask({threadId:null, title:"稿件", goal:"修改",
      requestedByActorId:owner.actor.actor_id, assignedBotActorId:bot.actor_id, status:"running"});
    const deliver = (revision:number, text:string) => {
      if (revision > 1) store.beginWorkspaceTaskRevision({
        taskId:task_id, actorId:owner.actor.actor_id, feedback:"修改", skipInsertingUserMessage:true,
      });
      const file = store.completeWorkspaceTaskDelivery({taskId:task_id, expectedRevision:revision, summary:"已交付",
        artifacts:[{filename:"test.md", language:"markdown", content:text}]}).task.artifacts[0];
      if (!file) throw Error("Missing delivery");
      return file.artifact_id;
    };
    const from_artifact_id = deliver(1,"原文");
    deliver(2,"中间版本");
    const to_artifact_id = deliver(3,"定稿");
    const compareDrafts = {task_id, from_artifact_id, to_artifact_id};
    const sessionToken = reader.session_token;
    const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken, projectIds:[],personal:{compareDrafts}}});
    const mcp = () => invoke(bridge, "personal.compare_drafts");
    const cli = () => runCollabCli(["compare-drafts", "--api-url", apiUrl, "--token", sessionToken,
      "--json", JSON.stringify(compareDrafts)]);
    const manage = (path:string,body:object) => gateway.dispatch({method:"POST",path:"/v1/platform/ledger/grants"+path,
      headers:{authorization:"Bearer "+owner.session_token},body});
    expect(await cli()).toMatchObject({ok:false});
    expect(await mcp()).toHaveProperty("error");
    const grant = await manage("",{resource_kind:"task",resource_id:task_id,grantee_actor_id:reader.actor.actor_id,scope:"read"});
    expect(grant.status).toBe(201);
    const http = await gateway.dispatch({method:"GET", headers:{authorization:"Bearer "+sessionToken},
      path:"/v1/platform/workspace/tasks/"+task_id+"/compare?"+new URLSearchParams({from_artifact_id,to_artifact_id})});
    expect(http.status).toBe(200);
    expect(JSON.stringify(http.body)).not.toContain("中间版本");
    expect(await cli()).toEqual({ok:true,data:http.body});
    expect(await mcp()).toMatchObject({result:{structuredContent:http.body}});
    expect(await invoke(bridge,"personal.compare_drafts",{to_artifact_id:"other"})).toHaveProperty("error");
    const id = (grant.body as {grant:{grant_id:string}}).grant.grant_id;
    expect((await manage("/"+id+"/revoke",{})).status).toBe(200);
    expect(await mcp()).toHaveProperty("error");
    expect(await cli()).toMatchObject({ok:false});
  } finally {
    server.close();
    gateway.close();
  }
});

it("rejects mismatched comparison receipts and strips unselected history before dispatch to MCP", async () => {
  const compareDrafts = {task_id:"task", from_artifact_id:"first", to_artifact_id:"last"};
  const from = {artifact_id:"first",revision:1,filename:"file.md",content:"first"};
  const to = {...from,artifact_id:"last",revision:3,content:"last"};
  const pair = {task_id:"task",from,to,unified_diff:null};
  const read = (payload: object) => invoke(new LocalReverseMcpBridge({
    apiUrl:"https://example.invalid", collaboration:{sessionToken:"test",projectIds:[],personal:{compareDrafts}},
    fetchImpl:async () => Response.json(payload),
  }),"personal.compare_drafts");
  expect(await read({...pair,task_id:"other"})).toHaveProperty("error");
  expect(await read({...pair,to:{...to,artifact_id:"second"}})).toHaveProperty("error");
  const result = await read({...pair,from:{...from,notes:"private"},revision_history:["private"]});
  expect(result).toMatchObject({result:{structuredContent:pair}});
  expect(JSON.stringify(result)).not.toContain("private");
});
