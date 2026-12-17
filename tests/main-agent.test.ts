import { once } from "node:events";
import { runCollabCli } from "../services/api/src/cli.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway, type PlatformMessageView, type PlatformThreadSummary } from "../services/api/src/index.js";
import { LocalBotJobWorker } from "../apps/runner/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";

let gateway: BotCampApiGateway;
let root: string;
afterEach(() => {
  vi.useRealTimers();
  gateway.close();
  rmSync(root, {recursive: true, force: true});
});

const goal = "请写两版 30 秒的 BotCamp 介绍，并核实功能是否上线";
const result = "第一版：从找伙伴开始。第二版：从拍片开始。";
async function setup(persist = false) {
  root = mkdtempSync(join(realpathSync(tmpdir()), "main-agent-"));
  const inputs: string[] = [];
  gateway = new BotCampApiGateway({
    platformDbPath: persist ? join(root, "test.sqlite") : ":memory:", allowDevImpersonation: false, defaultBrowserPrincipalId: null,
    cleanWorkspaceBootstrap: true, autoSeedPlatform: true,
    cloudLlmFetch: async (_, init) => {
      inputs.push(String(init?.body));
      const content = inputs.at(-1)?.includes("<draft>") ? "<draft>第一版</draft><draft>第二版</draft>" : result;
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
        {headers: {"content-type": "text/event-stream"}});
    },
  });
  const store = gateway.platformStore;
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "TestCollab!2026",
  });
  const mine = register("author");
  const peer = register("chenmo");
  const owner = mine.actor.actor_id;
  const client = async <T>(path: string, body?: unknown, status?: number,
    method: "POST" | "PATCH" | "GET" = body ? "POST" : "GET") => {
    const res = await gateway.dispatch({method, path: "/v1/platform/" + path,
      headers: {authorization: "Bearer " + mine.session_token}, ...(body ? {body} : {})});
    if (status) expect(res.status, JSON.stringify(res.body)).toBe(status);
    else expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body as T;
  };
  await client("ai/providers/prov_openai", {api_key: "sk-test-main-key"}, 200, "PATCH");
  const writer = store.createBotActor({ownerActorId: owner, handle: "writer", displayName: "主笔",
    botEngine: "cloud_api", cloudProviderId: "prov_openai", cloudModel: "gpt-4o-mini"});
  const local = (ownerActorId: string, handle: string) => store.createBotActor({
    ownerActorId, handle, displayName: handle, botEngine: "local_oar", oarRuntimeFamily: "codex",
  });
  const codex = local(owner, "my_codex");
  const other = local(peer.actor.actor_id, "other_codex");
  const pair = (ownerActorId: string) => store.exchangeRunnerPairCode({
    shortCode: store.createRunnerPairIntent({ownerActorId}).short_code,
  });
  const device = pair(owner);
  const foreign = pair(peer.actor.actor_id);
  const online = async (token = device.credential_token) => {
    const res = await gateway.dispatch({method: "POST", path: "/v1/runner/heartbeat",
      headers: {"x-device-credential": token},
      body: {runtime_inspections: [{connector_id: "oar-codex-local", state: "available",
        runtime_installed: true, authenticated: true, model_ready: true, device_online: true,
        os_sandbox_enforced: false, permission_boundary_note: "隔离", adapter_version: "0.2.0",
        runtime_version: "1.6.0", observed_at: new Date().toISOString()}]}});
    expect(res.status).toBe(200);
  };
  await client("im/draft-agent", {bot_actor_id: writer.actor_id});
  const {thread} = await client<{thread: PlatformThreadSummary}>("im/main-agent", {});
  const path = "im/threads/" + thread.thread_id + "/messages";
  const send = (body: string) => client(path, {body});
  const answer = async () => {
    await gateway.botOrchestrator.waitForIdle();
    const {messages} = await client<{messages: PlatformMessageView[]}>(path);
    const last = messages.filter(m => m.sender.actor_id === writer.actor_id).at(-1);
    expect(last?.streaming_state, JSON.stringify(last)).toBe("final");
    if (!last) throw new Error("No reply");
    return last;
  };
  const grant = {action: "grant", bot_id: codex.actor_id, main_id: writer.actor_id, device_id: device.device_id,
    directory: root, expires_at: new Date(Date.now() + 3600_000).toISOString()};
  const authorize = async () => {
    const {scopes} = await client<{scopes: {grant_id: string}[]}>("im/project-reviews", grant);
    return () => client("im/project-reviews", {action: "revoke", grant_id: scopes[0]?.grant_id});
  };
  const claim = () => store.claimNextRunnerBotJob(device.device_id, owner).job;
  return {store, mine, peer, client, path, send, answer, inputs, writer, codex, other, foreign, device, online, grant, authorize, claim, thread};
}

it("writes two versions in one main DM without delegating or trusting names", async () => {
  const {client, grant, send, answer, inputs, claim, online, authorize, thread} = await setup();
  expect((await client<{thread: PlatformThreadSummary}>("im/main-agent", {})).thread.thread_id).toBe(thread.thread_id);
  await online();
  await authorize();
  await send("请写两版 30 秒的 BotCamp 介绍");
  expect((await answer()).body).toBe(result);
  await send("请自己完成，写两版并核实功能是否上线");
  expect((await answer()).body).toContain("尚未核实");
  expect(inputs).toHaveLength(2);
  expect(claim()).toBeNull();
  await client("im/draft-agent", {bot_actor_id: grant.bot_id});
  await client("im/threads/" + thread.thread_id + "/messages", {main_agent:true, body:goal}, 403);
  expect(inputs).toHaveLength(2);
});

it("uses the paired Runner, a read-only snapshot and a real review receipt before answering", async () => {
  const {send, answer, inputs, device, online, authorize} = await setup();
  await online();
  await authorize();
  writeFileSync(join(root, "release.md"), "邀请功能已上线");
  const runtime = createControlledScriptedRuntime({
    id: "codex", model: "fixture",
    onTurn({cwd, prompt}) {
      expect(prompt).toContain("核实功能是否上线");
      expect(prompt).not.toContain("私密预算");
      expect(cwd).not.toBe(root);
      return "[VERDICT:COMMENT] " + readFileSync(join(cwd, "release.md"), "utf8") + "，拍片未核实";
    },
  });
  const worker = new LocalBotJobWorker({
    apiUrl: "https://platform.invalid", deviceCredential: device.credential_token,
    defaultSourceProjectDir: "/never/read", customRuntimes: {codex: runtime},
    fetchImpl: async (url, init) => {
      const res = await gateway.dispatch({method: init?.method === "GET" ? "GET" : "POST",
        path: new URL(String(url)).pathname, headers: Object.fromEntries(new Headers(init?.headers)),
        body: JSON.parse(String(init?.body ?? "{}")) as unknown});
      return Response.json(res.body, {status: res.status});
    },
  });
  await send("私密预算 30 万。" + goal);
  expect(inputs).toHaveLength(0);
  expect(await worker.pollOnce()).toMatchObject({claimed: true, status: "completed"});
  const reply = await answer();
  expect(inputs[0]).toContain("邀请功能已上线");
  expect(reply.body).toContain("拍片未核实");
  expect(reply.draft_activity).toMatchObject({review:"partial", progress:null,
    contributors:[{role:"draft"},{role:"feedback"}]});
  expect(reply.task_card?.reviews[0]).toMatchObject({status: "completed", delegation_depth: 1});
  await send("核实第二个项目是否上线");
  expect((await answer()).body).toContain("尚未核实");
  expect((await worker.pollOnce()).claimed).toBe(false);
});

it("denies foreign devices, foreign assistants, missing grants and offline targets without fallback", async () => {
  const {client, grant, other, foreign, online, authorize, send, answer, claim} = await setup();
  await online(foreign.credential_token);
  await client("im/project-reviews", {...grant, bot_id: other.actor_id}, 403);
  await client("im/project-reviews", {...grant, device_id: foreign.device_id}, 403);
  await client("workspace/tasks", {title: goal, assigned_bot_handle: other.handle}, 403);
  await send("请 Codex 帮我核对这句");
  expect((await answer()).body).toContain("未获有效");
  await authorize();
  await send(goal);
  expect((await answer()).body).toContain("离线");
  expect(claim()).toBeNull();
});

it.each(["queued", "claimed", "timeout"])("fences %s work and never accepts a late result", async stage => {
  const {online, authorize, send, claim, answer, store} = await setup();
  await online();
  const revoke = await authorize();
  await send(goal);
  const job = stage === "queued" ? null : claim();
  if (stage === "timeout") {
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(Date.now() + 121_000);
  } else await revoke();
  if (stage === "queued") expect(claim()).toBeNull();
  else {
    expect(job?.permission_profile).toBe("read_only_probe");
    if (!job) throw new Error("No review");
    expect(() => store.completeRunnerJob({jobId: job.job_id, leaseEpoch: job.lease_epoch,
      assistantText: "[VERDICT:APPROVED] 伪造的迟到结果"})).toThrow();
  }
  const reply = await answer();
  expect(reply.body).toContain(stage === "timeout" ? "超时" : "未获有效");
  expect(reply.body).not.toContain("伪造");
  expect(reply.draft_activity).toMatchObject({review:"incomplete", contributors:[{role:"draft"}]});
  expect(reply.body).toContain(result);
});

it("shares a single authorized turn over HTTP, CLI and a scoped MCP bridge, then rechecks revocation", async () => {
  const {mine, writer, online, authorize, client, inputs, claim, store} = await setup();
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No test port");
  const apiUrl = "http://127.0.0.1:" + addr.port;
  try {
    await online();
    const revoke = await authorize();
    const turn = {main_id: writer.actor_id, body: goal, client_message_id: "main001"};
    const cli = () => runCollabCli(["main", "--api-url", apiUrl, "--token", mine.session_token, "--json", JSON.stringify(turn)]);
    const mcp = (args = {}, delegated = true) => {
      const bridge = new LocalReverseMcpBridge({apiUrl, collaboration: {
        sessionToken: mine.session_token, projectIds: [], ...(delegated ? {personal:{mainTurn: turn}} : {}),
      }});
      return bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call",
        params:{name:"personal.main_turn", arguments:args}});
    };
    expect(await mcp({action:"grant"})).toHaveProperty("error");
    expect(await mcp({}, false)).toHaveProperty("error");
    expect(await cli()).toMatchObject({ok:true,data:{status:"streaming",draft_activity:{progress:expect.stringContaining("等待")}}});
    const job = claim();
    expect(job?.project_review).toBe(true);
    if (!job) throw new Error("No review");
    store.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,assistantText:"[VERDICT:APPROVED] 版本记录显示已上线"});
    await gateway.botOrchestrator.waitForIdle();
    const first = await client("im/main-agent/turn", turn);
    expect(first).toMatchObject({draft_activity:{progress:null, review:"verified",
      contributors:[{role:"draft"},{role:"review"}]}});
    expect(first).toMatchObject({status:"final",body:expect.stringContaining("版本记录")});
    expect(await mcp()).toMatchObject({result:{structuredContent:first}});
    expect(inputs).toHaveLength(1);
    await revoke();
    turn.client_message_id = "main002";
    await mcp();
    await gateway.botOrchestrator.waitForIdle();
    expect(await cli()).toMatchObject({ok:true,data:{status:"final",body:expect.stringContaining("尚未核实")}});
    expect(claim()).toBeNull();
    expect(inputs).toHaveLength(2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it("keeps both versions private, transfers one and only lets the owner's main agent answer in public", async () => {
  const {client, path, writer, other, inputs, online, foreign} = await setup();
  await online(foreign.credential_token);
  const group = await client<{thread: PlatformThreadSummary}>("im/threads", {
    thread_kind:"group", title:"讨论", member_handles:["chenmo",writer.handle,other.handle],
  });
  const chat = "im/threads/" + group.thread.thread_id + "/messages";
  const {message} = await client<{message:PlatformMessageView}>(chat, {body:"帮我介绍产品"});
  await gateway.botOrchestrator.waitForIdle();
  const before = await client(chat);
  const reference = {bot_actor_id:writer.actor_id, source_thread_id:group.thread.thread_id, source_updated_at:message.updated_at};
  await client(path, {private_draft:reference, forwarded_message_id:message.message_id, client_message_id:"private001", body:goal});
  await gateway.botOrchestrator.waitForIdle();
  const {messages} = await client<{messages:PlatformMessageView[]}>(path);
  const reply = messages.at(-1);
  if (!reply) throw new Error("No reply");
  expect(reply.body).toContain("尚未核实");
  const picked = await client(path.replace(/messages$/, "draft-body"), {
    ...reference, reply_id:reply.message_id, forwarded_message_id:message.message_id, version:1,
  });
  expect(picked).toEqual({body:"第二版"});
  expect(reply.draft_count).toBe(2);
  expect(reply.draft_activity?.contributors).toMatchObject([{role:"draft"}]);
  await client(path, {private_draft:reference, forwarded_message_id:message.message_id, reply_to_message_id:reply.message_id,
    client_message_id:"private002", body:"谁写的？"});
  await gateway.botOrchestrator.waitForIdle();
  expect((await client<{messages:PlatformMessageView[]}>(path)).messages.at(-1)?.body).toContain("主笔负责起草");
  expect(await client(chat)).toEqual(before);
  const prior = inputs.length;
  await client(chat, {body:"@writer @other_codex 请公开回复"});
  await gateway.botOrchestrator.waitForIdle();
  expect(inputs).toHaveLength(prior + 1);
  expect((await client<{messages:PlatformMessageView[]}>(chat)).messages.at(-1)?.sender.actor_id).toBe(writer.actor_id);
});

it("checks just the explicitly quoted draft and invalidates work after replacing the directory", async () => {
  const {online, authorize, client, path, send, answer, claim, grant, store} = await setup();
  await online();
  await authorize();
  await send("给我两种开场");
  const draft = await answer();
  await client(path, {body: "请 Codex 帮我核对这句", reply_to_message_id: draft.message_id});
  const job = claim();
  if (!job) throw new Error("Missing review");
  expect(job.prompt).toContain(result);
  expect(job.prompt).not.toContain("给我两种开场");
  await client("im/project-reviews", {...grant, directory: join(root, "other")});
  expect(store.getRunnerBotJob(job.job_id).status).toBe("stop_requested");
  expect((await answer()).body).toContain("尚未核实");
});

it("labels built-in drafts as templates, without inventing a reviewer or creating a group", async () => {
  const {store, peer, inputs} = await setup();
  const client = (path: string, body: object) => gateway.dispatch({
    method:"POST",path:"/v1/platform/im/" + path, headers:{authorization:"Bearer " + peer.session_token},body,
  });
  const clean = store.registerHumanAccount({handle:"reader", display_name:"读者", password:"TestCollab!2026"});
  const request = await gateway.dispatch({method:"POST", path:"/v1/platform/im/main-agent/turn",
    headers:{authorization:"Bearer " + clean.session_token},
    body:{main_id:"act_bot_doc_writer",client_message_id:"reader001",body:goal}});
  expect(request.status).toBe(200);
  await gateway.botOrchestrator.waitForIdle();
  const tasks = store.listWorkspaceTasks().filter(t => t.requested_by.actor_id === clean.actor.actor_id);
  const task = tasks.find(t => t.goal === goal);
  if (!task?.thread_id) throw new Error("Missing task");
  expect(store.getThreadSummaryForActor(task.thread_id, clean.actor.actor_id).thread_kind).toBe("direct");
  expect(store.findLatestBotMessageForTask(task.task_id)?.body).toContain("模板初稿");
  expect(task.reviews).toHaveLength(0);
  expect(task?.artifacts[0]?.content).toMatch(/第一版[\s\S]*第二版/u);
  expect(task?.summary).toContain("尚未核实");
  expect(inputs).toEqual([]);
  expect((await client("main-agent/turn", {main_id:"act_bot_doc_writer",client_message_id:"reader002",body:goal})).status).toBe(403);
});

it("updates a single reply from Runner state, then restores each revision and answers about the quoted one", async () => {
  const {client, path, writer, codex, online, authorize, send, answer, claim, store, inputs, peer} = await setup();
  const replies = async () => (await client<{messages:PlatformMessageView[]}>(path)).messages
    .filter(m => m.sender.actor_id === writer.actor_id);
  await online();
  await authorize();
  await send(goal);
  const queued = await replies();
  expect(queued).toHaveLength(1);
  expect(queued[0]?.draft_activity?.progress).toContain("等待");
  const job = claim();
  if (!job) throw new Error("Missing review");
  const lease = {jobId:job.job_id, leaseEpoch:job.lease_epoch};
  store.reportRunnerJobProgress({...lease,summary:"核对中"});
  await vi.waitFor(async () => expect((await replies())[0]?.draft_activity?.progress).toContain("正在核对"), {timeout:2500});
  store.completeRunnerJob({...lease,assistantText:"[VERDICT:APPROVED] 已查到版本记录"});
  const first = await answer();
  expect(first.message_id).toBe(queued[0]?.message_id);
  expect(await replies()).toHaveLength(1);
  expect(first.draft_activity).toMatchObject({revision:1,progress:null,
    contributors:[{actor_id:writer.actor_id,role:"draft"},{actor_id:codex.actor_id,role:"review"}]});
  expect(store.getMessageByIdForViewer(first.message_id, peer.actor.actor_id)?.draft_activity).toBeUndefined();
  const forbidden = await gateway.dispatch({method:"GET",path:"/v1/platform/"+path,
    headers:{authorization:"Bearer "+peer.session_token}});
  expect(forbidden.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(forbidden.body)).not.toContain("draft_activity");
  await client(path,{body:"把开头改短",reply_to_message_id:first.message_id});
  const second = await answer();
  expect(second.draft_activity).toMatchObject({revision:2,progress:null,contributors:[{role:"revision"}]});
  expect((await replies())[0]?.draft_activity).toEqual(first.draft_activity);
  await client(path,{body:"这版是谁核对的？",reply_to_message_id:first.message_id});
  expect((await answer()).body).toContain("my_codex负责核对项目证据");
  await send("谁写的？");
  expect((await answer()).body).toContain("主笔负责修改");
  expect(inputs).toHaveLength(2);
  expect(claim()).toBeNull();
});

it("reports a failed review without attributing it or disclosing raw diagnostics", async () => {
  const {store, send, answer, authorize, online, claim} = await setup();
  await online();
  await authorize();
  await send(goal);
  const job = claim();
  if (!job) throw new Error("Missing review");
  store.failRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,errorMessage:"private-diagnostic"});
  const reply = await answer();
  expect(reply.draft_activity).toMatchObject({review:"incomplete",progress:null,contributors:[{role:"draft"}]});
  expect(reply.body).toContain("尚未核实");
  await send("为什么没有核对？");
  const info = await answer();
  expect(info.body).toContain("失败");
  expect(info.body).not.toContain("private-diagnostic");
});

it.each(["success","empty","failed"])("tracks the local writer and signs only a delivered reply (%s)", async outcome => {
  const {client, online, codex, store, claim} = await setup();
  await online();
  await client("im/draft-agent", {bot_actor_id: codex.actor_id});
  const turn = {main_id:codex.actor_id,client_message_id:"localDraft01",body:"写两版简介"};
  const read = () => client("im/main-agent/turn", turn);
  await read();
  await gateway.botOrchestrator.waitForIdle();
  expect(await read()).toMatchObject({draft_activity:{progress:expect.stringContaining("等待")}});
  const job = claim();
  if (!job) throw new Error("Missing writer");
  const lease = {jobId:job.job_id,leaseEpoch:job.lease_epoch};
  expect(await read()).toMatchObject({draft_activity:{progress:expect.stringContaining("已领取")}});
  store.reportRunnerJobProgress({...lease,summary:"processing",partialText:"第一版"});
  expect(await read()).toMatchObject({draft_activity:{progress:expect.stringContaining("正在起草")}});
  if (outcome === "failed") store.failRunnerJob({...lease,errorMessage:"断线"});
  else store.completeRunnerJob({...lease,assistantText:outcome === "empty" ? "" : "第一版、第二版"});
  expect(await read()).toMatchObject({status:outcome === "success" ? "final" : "error",
    draft_activity:{progress:null,contributors:outcome === "success" ? [{actor_id:codex.actor_id,role:"draft"}] : []}});
});

it("restores the reply snapshot after a database restart, independently of the current task", async () => {
  const {send,answer,client,path} = await setup(true);
  await send("写两版开头");
  const original = await answer();
  expect(original.draft_activity?.contributors).toMatchObject([{role:"draft"}]);
  gateway.close();
  gateway = new BotCampApiGateway({platformDbPath: join(root,"test.sqlite"),allowDevImpersonation:false,
    defaultBrowserPrincipalId:null,cleanWorkspaceBootstrap:true,autoSeedPlatform:true});
  const page = await client<{messages:PlatformMessageView[]}>(path);
  expect(page.messages.find(m => m.message_id === original.message_id)?.draft_activity).toEqual(original.draft_activity);
});

it("does not sign a stopped local draft even though IM closes its stream as final", async () => {
  const {client,online,codex,claim,store} = await setup();
  await online();
  await client("im/draft-agent",{bot_actor_id:codex.actor_id});
  const turn = {main_id:codex.actor_id,client_message_id:"stopDraft01",body:"写两版说明"};
  await client("im/main-agent/turn",turn);
  await gateway.botOrchestrator.waitForIdle();
  const job = claim();
  if (!job) throw new Error("Missing writer");
  store.markRunnerJobStopped({jobId:job.job_id,leaseEpoch:job.lease_epoch,partialText:"未完成的开头"});
  expect(await client("im/main-agent/turn",turn)).toMatchObject({
    status:"final",draft_activity:{progress:null,contributors:[]}});
});
