import { preferencePlan, type PersonalView, type PreferenceResult, type ReviewConsent } from "../packages/contracts/src/index.js";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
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
async function setup(persist = false, manuscripts: string[] = []) {
  root = mkdtempSync(join(realpathSync(tmpdir()), "main-agent-"));
  const inputs: string[] = [];
  gateway = new BotCampApiGateway({
    platformDbPath: persist ? join(root, "test.sqlite") : ":memory:", allowDevImpersonation: false, defaultBrowserPrincipalId: null,
    cleanWorkspaceBootstrap: true, autoSeedPlatform: true,
    cloudLlmFetch: async (_, init) => {
      inputs.push(String(init?.body));
      const content = inputs.at(-1)?.includes("<draft>") ? "<draft>第一版</draft><draft>第二版</draft>" : manuscripts.shift() ?? result;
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
  const pending = async () => {
    await gateway.botOrchestrator.waitForIdle();
    const {messages} = await client<{messages: PlatformMessageView[]}>(path);
    const consent = messages.findLast(m => m.review_consent?.status === "pending")?.review_consent;
    if (!consent) throw new Error("Missing approval request: " + JSON.stringify(messages.map(m => [m.body,m.review_consent])));
    return consent;
  };
  const decide = (consent_id: string, action: "allow" | "decline" | "revoke", limit_reads=3) =>
    client<{consent: ReviewConsent}>("im/review-consent", {action, consent_id, ...(action === "allow" ? {limit_reads} : {})});
  const allow = async (limit=3) => decide((await pending()).consent_id, "allow", limit);
  const claim = () => store.claimNextRunnerBotJob(device.device_id, owner).job;
  const complete = async () => {
    const job = claim();
    if (!job) throw new Error("Missing authorized read");
    store.completeRunnerJob({jobId:job.job_id, leaseEpoch:job.lease_epoch, assistantText:"[VERDICT:APPROVED] 发布记录已核实"});
    return answer();
  };
  const follow = (reply: PlatformMessageView, body = goal) => client(path, {body, reply_to_message_id:reply.message_id});
  return {pending, decide, allow, complete, follow, store, mine, peer, client, path, send, answer, inputs, writer, codex, other, foreign, device, online, grant, authorize, claim, thread};
}

it("keeps private task turns, attachments and retries separate from daily chat and real groups", async () => {
  const {store, client, mine, peer, writer, codex, thread, inputs, online, authorize, grant, claim} = await setup(true);
  const owner = mine.actor.actor_id;
  const group = await client<{thread: PlatformThreadSummary}>("im/threads", {
    thread_kind: "group", title: "拍摄讨论", member_handles: [peer.actor.handle, writer.handle],
  });
  const groups = () => store.listThreadsForActor(owner).filter(t => t.thread_kind === "group");
  const before = groups();
  const open = (client_thread_id: string) => client<{thread: PlatformThreadSummary}>("im/main-agent", {
    title: "宣传片口播", client_thread_id,
  });
  const {thread: first} = await open("task001");
  expect(first).toMatchObject({thread_kind:"direct", is_agent_task:true, is_public:false, title:"宣传片口播"});
  expect(first.thread_id).not.toBe(thread.thread_id);
  expect((await open("task001")).thread.thread_id).toBe(first.thread_id);
  await client("im/main-agent", {client_thread_id:"task001", title:"其他任务"}, 409);
  const {thread: second} = await open("task002");
  expect(second.thread_id).not.toBe(first.thread_id);
  const path = (id: string) => "im/threads/" + id + "/messages";
  await client(path(first.thread_id), {body:goal, collab_execution_mode:"split_roles"}, 403);
  await client("workspace/tasks", {thread_id:first.thread_id, title:goal, resource_domain:"team"}, 403);
  await client(path(second.thread_id), {body:"隔壁任务的内部预算"});
  await gateway.botOrchestrator.waitForIdle();
  const file = store.createUpload({uploaderActorId:owner, filename:"素材.txt", contentBase64:"YWJj"});
  const draft = {client_message_id:"task001", body:"为绿色市集写两版口播",
    attachments:[{kind:"doc", title:"素材.txt", upload_id:file.upload_id}]};
  await client(path(first.thread_id), draft);
  await client(path(first.thread_id), draft);
  await gateway.botOrchestrator.waitForIdle();
  const read = () => client<{messages: PlatformMessageView[]}>(path(first.thread_id));
  const {messages} = await read();
  expect(messages).toHaveLength(2);
  expect(messages[0]?.attachments[0]?.upload_id).toBe(file.upload_id);
  await online();
  await authorize();
  const turn = {main_id: writer.actor_id, client_message_id:"edit001", task_thread_id:first.thread_id,
    body:"请 Codex 核实功能是否上线，保留开头缩到 15 秒"};
  await client("im/main-agent/turn", {...turn, task_thread_id:group.thread.thread_id}, 403);
  await client("im/main-agent/turn", {...turn, task_thread_id:thread.thread_id}, 403);
  await client("im/main-agent/turn", turn);
  await client("im/main-agent/turn", turn);
  const approveHere = async () => {
    await gateway.botOrchestrator.waitForIdle();
    const prompt = (await read()).messages.findLast(m => m.review_consent?.status === "pending")?.review_consent;
    expect(prompt?.status).toBe("pending");
    await client("im/review-consent", {action:"allow", consent_id:prompt?.consent_id, limit_reads:3});
  };
  await approveHere();
  expect((await read()).messages.at(-1)?.draft_activity?.progress).toContain("等待");
  const job = claim();
  expect(job?.thread_id).toBe(first.thread_id);
  if (!job) throw new Error("Missing review");
  store.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,assistantText:"[VERDICT:APPROVED] 已核实上线"});
  await gateway.botOrchestrator.waitForIdle();
  expect(await client("im/main-agent/turn", turn)).toMatchObject({thread_id:first.thread_id,status:"final"});
  expect(claim()).toBeNull();
  const reopened = store.listThreadsForActor(owner).filter(t => t.is_agent_task);
  expect(reopened).toHaveLength(2);
  expect(reopened.find(t => t.thread_id === first.thread_id)?.members.map(m => m.actor_id).sort())
    .toEqual([owner, writer.actor_id].sort());
  const delivered = (await read()).messages;
  expect(delivered).toHaveLength(4);
  expect(delivered[3]?.draft_activity).toMatchObject({revision:2, progress:null,
    contributors:[{actor_id:writer.actor_id,role:"revision"},{actor_id:codex.actor_id,role:"review"}]});
  expect(delivered[3]?.task_card?.task_id).toBe(messages[1]?.task_card?.task_id);
  await client(path(first.thread_id), {body:"再改短一些"});
  await gateway.botOrchestrator.waitForIdle();
  const edited = (await read()).messages;
  expect(edited[5]?.draft_activity?.revision).toBe(3);
  expect(edited[3]?.draft_activity).toEqual(delivered[3]?.draft_activity);
  expect(edited[0]?.attachments[0]?.upload_id).toBe(file.upload_id);
  const checker = store.createBotActor({ownerActorId:owner, handle:"secondcheck", displayName:"复核",
    botEngine:"local_oar", oarRuntimeFamily:"codex"});
  await client("im/project-reviews", {...grant, bot_id:checker.actor_id});
  await client(path(first.thread_id), {body:"请 secondcheck 再核实发布功能"});
  await approveHere();
  const next = claim();
  if (!next) throw new Error("Missing second review");
  expect(next).toMatchObject({thread_id:first.thread_id, task_id:job.task_id, bot_actor_id:checker.actor_id});
  store.completeRunnerJob({jobId:next.job_id,leaseEpoch:next.lease_epoch,assistantText:"[VERDICT:APPROVED] 已核实"});
  await gateway.botOrchestrator.waitForIdle();
  expect(inputs.at(-1)).toContain("绿色市集");
  expect(inputs.at(-1)).not.toContain("隔壁任务的内部预算");
  expect(groups()).toEqual(before);
  await client("im/draft-agent", {bot_actor_id:codex.actor_id});
  await client(path(first.thread_id), {body:"不能转给新主笔"}, 403);
  expect(() => store.getThreadSummaryForActor(first.thread_id, peer.actor.actor_id)).toThrow();
  expect((await client<{messages:PlatformMessageView[]}>(path(thread.thread_id))).messages).toHaveLength(0);
  gateway.close();
  gateway = new BotCampApiGateway({platformDbPath:join(root,"test.sqlite"), allowDevImpersonation:false,
    defaultBrowserPrincipalId:null, cleanWorkspaceBootstrap:true, autoSeedPlatform:true});
  const restored = (await read()).messages;
  expect(restored[0]?.attachments[0]?.upload_id).toBe(file.upload_id);
  expect(restored[3]?.draft_activity).toEqual(delivered[3]?.draft_activity);
  expect(restored[7]?.draft_activity).toMatchObject({revision:3,
    contributors:[{role:"summary"}, {role:"review",actor_id:checker.actor_id}]});
});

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
  const {send, answer, inputs, device, online, authorize, allow, pending, decide} = await setup();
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
  expect((await worker.pollOnce()).claimed).toBe(false);
  await allow();
  expect(await worker.pollOnce()).toMatchObject({claimed: true, status: "completed"});
  const reply = await answer();
  expect(inputs[0]).toContain("邀请功能已上线");
  expect(reply.body).toContain("拍片未核实");
  expect(reply.draft_activity).toMatchObject({review:"partial", progress:null,
    contributors:[{role:"draft"},{role:"feedback"}]});
  expect(reply.task_card?.reviews[0]).toMatchObject({status: "completed", delegation_depth: 1});
  await send("核实第二个项目是否上线");
  const next = await pending();
  expect(next.change).toContain("新任务");
  await decide(next.consent_id, "decline");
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
  const {online, authorize, send, claim, answer, store, allow} = await setup();
  await online();
  const revoke = await authorize();
  await send(goal);
  await allow();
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
    const turn = {main_id: writer.actor_id, body: goal, client_message_id: "main001", task_title:"改稿"};
    const cli = () => runCollabCli(["main", "--api-url", apiUrl, "--token", mine.session_token, "--json", JSON.stringify(turn)]);
    const mcp = (args = {}, delegated = true) => {
      const bridge = new LocalReverseMcpBridge({apiUrl, collaboration: {
        sessionToken: mine.session_token, projectIds: [], ...(delegated ? {personal:{mainTurn: turn}} : {}),
      }});
      return bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call",
        params:{name:"personal.main_turn", arguments:args}});
    };
    expect(await mcp({action:"grant"})).toHaveProperty("error");
    expect(await mcp({task_thread_id:"another"})).toHaveProperty("error");
    expect(await mcp({}, false)).toHaveProperty("error");
    const firstRequest = await cli();
    expect(firstRequest).toMatchObject({ok:true,data:{status:"awaiting_approval"}});
    if (!firstRequest.ok) throw new Error("Missing approval");
    const {consent} = firstRequest.data as {consent: ReviewConsent};
    expect(await mcp()).toMatchObject({result:{structuredContent:{status:"awaiting_approval", consent}}});
    expect(claim()).toBeNull();
    expect(await runCollabCli(["review-consent","--api-url",apiUrl,"--token",mine.session_token,
      "--json",JSON.stringify({action:"allow",consent_id:consent.consent_id,limit_reads:2})])).toMatchObject({ok:true});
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
  const {online, authorize, client, path, send, answer, claim, grant, store, allow} = await setup();
  await online();
  await authorize();
  await send("给我两种开场");
  const draft = await answer();
  await client(path, {body: "请 Codex 帮我核对这句", reply_to_message_id: draft.message_id});
  await allow();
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
  const {client, path, writer, codex, online, authorize, send, answer, claim, store, inputs, peer, allow} = await setup();
  const replies = async () => (await client<{messages:PlatformMessageView[]}>(path)).messages
    .filter(m => m.sender.actor_id === writer.actor_id);
  await online();
  await authorize();
  await send(goal);
  await allow();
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
  expect(first.task_card?.revision_history?.[0]).toMatchObject({
    byline: "主笔 起草 · my_codex 核对功能", artifacts: [{content: result}],
  });
  expect(store.getMessageByIdForViewer(first.message_id, peer.actor.actor_id)?.draft_activity).toBeUndefined();
  const forbidden = await gateway.dispatch({method:"GET",path:"/v1/platform/"+path,
    headers:{authorization:"Bearer "+peer.session_token}});
  expect(forbidden.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(forbidden.body)).not.toContain("draft_activity");
  await client(path,{body:"把开头改短",reply_to_message_id:first.message_id});
  const second = await answer();
  expect(second.draft_activity).toMatchObject({revision:2,progress:null,contributors:[{role:"revision"}]});
  expect(second.task_card?.revision_history?.map(s => s.byline))
    .toEqual(["主笔 起草 · my_codex 核对功能", "主笔 改稿"]);
  expect((await replies())[0]?.draft_activity).toEqual(first.draft_activity);
  await client(path,{body:"这版是谁核对的？",reply_to_message_id:first.message_id});
  expect((await answer()).body).toContain("my_codex负责核对项目证据");
  await send("谁写的？");
  expect((await answer()).body).toContain("主笔负责修改");
  expect(inputs).toHaveLength(2);
  expect(claim()).toBeNull();
});

it("reports a failed review without attributing it or disclosing raw diagnostics", async () => {
  const {store, send, answer, authorize, online, claim, allow} = await setup();
  await online();
  await authorize();
  await send(goal);
  await allow();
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
  const history = () => store.getWorkspaceTask(String(job.task_id)).revision_history;
  expect(history()).toEqual([]);
  expect(await read()).toMatchObject({draft_activity:{progress:expect.stringContaining("正在起草")}});
  if (outcome === "failed") store.failRunnerJob({...lease,errorMessage:"断线"});
  else store.completeRunnerJob({...lease,assistantText:outcome === "empty" ? "" : "第一版、第二版"});
  if (outcome === "success") {
    store.completeRunnerJob({...lease,assistantText:"第一版、第二版"});
    expect(history()).toMatchObject([{byline: "my_codex 起草", artifacts:[{content:"第一版、第二版"}]}]);
  } else expect(history()).toEqual([]);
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

it("rechecks the open task on reload, charges reads once and waits before extending", async () => {
  const {online, authorize, send, pending, claim, decide, complete, client, path, follow, grant, mine} = await setup();
  await online();
  await authorize();
  await send(goal);
  const c = await pending();
  expect(c).toMatchObject({directory: grant.directory, payer_id:mine.actor.actor_id, limit_reads:0,
    bot_id:grant.bot_id, billing_mode:"external_unobserved", platform_fee_cny:0});
  expect(claim()).toBeNull();
  await decide(c.consent_id, "allow", 2);
  const first = await complete();
  const reopened = (await client<{messages:PlatformMessageView[]}>(path)).messages;
  expect(reopened.find(m => m.message_id === c.message_id)?.review_consent)
    .toMatchObject({status:"allowed",used_reads:1,limit_reads:2});
  await follow(first, "群消息能置顶吗？");
  const second = await complete();
  expect(second.task_card?.task_id).toBe(c.task_id);
  await follow(second);
  const more = await pending();
  expect(more.change).toContain("已用完");
  expect(claim()).toBeNull();
  await decide(more.consent_id, "allow", 1);
  expect((await complete()).task_card?.task_id).toBe(c.task_id);
});

it.each(["decline","revoke"] as const)("respects %s across assistants within a task", async action => {
  const {online, authorize, send, pending, decide, claim, answer, store, mine, client, grant, follow, complete} = await setup();
  await online();
  await authorize();
  await send(goal);
  const c = await pending();
  if (action === "revoke") await decide(c.consent_id, "allow");
  const first = action === "revoke" ? await complete() : undefined;
  await decide(c.consent_id, action);
  const reply = first ?? await answer();
  const other = store.createBotActor({ownerActorId:mine.actor.actor_id, handle:"alternate",
    displayName:"备用助手", botEngine:"local_oar", oarRuntimeFamily:"codex"});
  await client("im/project-reviews", {...grant, bot_id:other.actor_id});
  await follow(reply, "找 alternate 核实项目功能");
  expect((await answer()).body).toContain("尚未核实");
  expect(claim()).toBeNull();
});

it.each(["directory", "purpose", "assistant", "new task"])("pauses before changing %s", async change => {
  const {online, authorize, send, pending, allow, complete, follow, store, mine, grant, client, claim} = await setup();
  await online();
  await authorize();
  await send(goal);
  const first = await pending();
  await allow();
  const reply = await complete();
  if (change === "directory") await client("im/project-reviews", {...grant, directory:join(root,"new")});
  if (change === "assistant") {
    const other = store.createBotActor({ownerActorId:mine.actor.actor_id, handle:"alternate",
      displayName:"备用助手", botEngine:"local_oar", oarRuntimeFamily:"codex"});
    await client("im/project-reviews", {...grant, bot_id:other.actor_id});
  }
  if (change === "new task") await send(goal);
  else await follow(reply, change === "assistant" ? "让 alternate 核实项目功能" :
    change === "purpose" ? "请核对项目代码质量" : goal);
  const next = await pending();
  expect(next.consent_id).not.toBe(first.consent_id);
  expect(next.change).not.toBe("");
  expect(claim()).toBeNull();
  await allow();
  expect((await complete()).task_card?.task_id).toBe(next.task_id);
});

it("rejects foreign, malformed, stale and duplicate decisions, and expires at acceptance", async () => {
  const {online, authorize, send, pending, client, peer, mine, store, complete, allow, claim} = await setup();
  await online();
  await authorize();
  await send(goal);
  const c = await pending();
  const payload = {action:"allow",consent_id:c.consent_id,limit_reads:1};
  const path = "im/review-consent";
  const foreign = await gateway.dispatch({method:"POST",path:"/v1/platform/"+path,
    headers:{authorization:"Bearer "+peer.session_token},body:payload});
  expect(foreign.status).toBe(403);
  for (const extra of [{fee:1},{write:true},{action:"publish"},{group_id:"other"}]) await client(path,{...payload,...extra},400);
  await client(path,{...payload,limit_reads:0},403);
  expect(claim()).toBeNull();
  await allow();
  await client(path,payload,403);
  await complete();
  store.acceptWorkspaceTask(c.task_id,mine.actor.actor_id);
  expect(await client(path,{action:"status",message_id:c.message_id})).toMatchObject({consent:{status:"expired"}});
  await client(path,payload,403);
});

it.each(["revoke", "expired", "ended"])("invalidates a claimed task read when %s", async reason => {
  const {online, authorize, send, pending, allow, decide, claim, store, answer} = await setup();
  await online();
  await authorize();
  await send(goal);
  const c = await pending();
  await allow();
  const job = claim();
  if (!job) throw new Error("Missing authorized read");
  if (reason === "revoke") await decide(c.consent_id,"revoke");
  if (reason === "expired") {
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(Date.parse(c.expires_at)+1);
  }
  if (reason === "ended") store.failWorkspaceTask(c.task_id,"停止任务");
  expect(store.projectReviews.binding(job)?.valid).toBe(false);
  expect(() => store.completeRunnerJob({jobId:job.job_id, leaseEpoch:job.lease_epoch, assistantText:"不应接收"})).toThrow();
  if (reason !== "ended") expect((await answer()).body).toContain("尚未核实");
  else await gateway.botOrchestrator.waitForIdle();
});

it.each(["online", "revoked", "canceled", "edited", "expired", "restart"] as const)(
  "fences private task recovery and reconciles a single receipt on %s", async outcome => {
    const {mine, client, writer, device, authorize, decide, online, store} = await setup(true);
    await authorize();
    const turn = {main_id:writer.actor_id, task_title:"独立稿件", client_message_id:"retry01", body:goal};
    const request = await client<{thread_id:string; consent:ReviewConsent}>("im/main-agent/turn",turn);
    await decide(request.consent.consent_id,"allow");
    await gateway.botOrchestrator.waitForIdle();
    const path = "im/threads/" + request.thread_id + "/messages";
    const read = async () => (await client<{messages:PlatformMessageView[]}>(path)).messages;
    const initial = await read();
    expect(initial.at(-1)?.body).toContain("离线");
    expect(initial.at(-1)?.draft_activity?.contributors).toHaveLength(1);
    expect(initial[0]?.recovery?.state).toBe("waiting");
    expect(initial[0]?.review_consent?.used_reads).toBe(0);
    const taskId = request.consent.task_id;
    if (outcome === "restart") {
      gateway.close();
      gateway = new BotCampApiGateway({platformDbPath:join(root,"test.sqlite"),allowDevImpersonation:false,
        defaultBrowserPrincipalId:null,cleanWorkspaceBootstrap:true,autoSeedPlatform:true});
    }
    if (outcome === "revoked") await decide(request.consent.consent_id,"revoke");
    if (outcome === "canceled") await client("im/review-consent",{action:"cancel_recovery",task_id:taskId});
    if (outcome === "expired") {
      store.getDatabaseHandle().prepare("UPDATE im_review_scopes SET expires_at=? WHERE task_id=?")
        .run(new Date(0).toISOString(),taskId);
    }
    if (outcome === "edited") {
      await client(path,{body:"改短一点"});
      await gateway.botOrchestrator.waitForIdle();
    }
    await online();
    await online();
    const db = gateway.platformStore;
    const claim = () => db.claimNextRunnerBotJob(device.device_id,mine.actor.actor_id).job;
    const job = claim();
    if (outcome === "online" || outcome === "restart") {
      if (!job) throw new Error(JSON.stringify(await read()));
      expect(job.task_id).toBe(taskId);
      db.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,
        assistantText:"[VERDICT:APPROVED] 样例发布记录已核实"});
      await online();
      await online();
      const messages = await read();
      expect(messages.filter(m => m.body.includes("样例发布记录已核实"))).toHaveLength(1);
      expect(messages[1]?.draft_activity?.contributors.at(-1)?.role).toBe("review");
      expect(messages[0]?.review_consent?.used_reads).toBe(1);
      expect(messages[1]?.task_card?.revision_history?.[0]?.byline).toContain("my_codex");
      expect(await client("im/main-agent/turn",turn)).toMatchObject({recovery:{state:"settled", revision:1}});
    } else {
      expect(job).toBeNull();
      expect((await read())[0]?.review_consent?.used_reads).toBe(0);
    }
    expect(claim()).toBeNull();
  });

it("marks a specific private delivery through IM, CLI and scoped MCP without accepting it", async () => {
  const {client, mine, peer, writer, codex, inputs} = await setup(true);
  const {thread} = await client<{thread:PlatformThreadSummary}>("im/main-agent", {
    title:"脚本", client_thread_id:"script001",
  });
  const path = "im/threads/" + thread.thread_id + "/messages";
  const read = async () => {
    await gateway.botOrchestrator.waitForIdle();
    return (await client<{messages:PlatformMessageView[]}>(path)).messages;
  };
  const task = async () => (await read()).findLast(m => m.task_card)?.task_card;
  const send = async (body:string) => {
    await client(path, {main_agent:true, body});
    return task();
  };
  await send("帮我写一段口播");
  await send("改得更自然");
  const before = await send("再短一些");
  expect(before?.revision).toBe(3);
  expect(before?.final_revision).toBeUndefined();
  const count = inputs.length;
  const select = {main_agent:true, body:"第三版就定稿吧", client_message_id:"select003",
    expected_draft_task_id:before?.task_id};
  await client(path, {...select, expected_draft_task_id:"wrong"}, 409);
  const other = await gateway.dispatch({method:"POST", path:"/v1/platform/" + path,
    headers:{authorization:"Bearer " + peer.session_token}, body:select});
  expect([403,404]).toContain(other.status);
  const n = (await read()).length;
  await client(path,select);
  await client(path,select);
  expect(await read()).toHaveLength(n+2);
  expect((await read()).at(-1)).toMatchObject({marked_revision:3, body:"已把 V3 标为定稿。",task_card:null});
  expect(await task()).toEqual({...before,final_revision:3});
  for (const text of ["第二版先不要定稿", "第二版定稿吗？", "第九版定稿", "他说「第一版定稿」"]) {
    expect(await send(text)).toEqual({...before,final_revision:3});
  }
  expect(inputs).toHaveLength(count);
  const after = await send("再改短一些");
  expect(after).toMatchObject({status:"delivered",revision:4,final_revision:3,published_post_id:null});
  expect(after?.revision_history?.[2]).toEqual(before?.revision_history?.[2]);

  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No test port");
  const apiUrl = "http://127.0.0.1:" + addr.port;
  const turn = {main_id:writer.actor_id,task_thread_id:thread.thread_id,client_message_id:"select002",body:"V2 定稿"};
  try {
    const cli = await runCollabCli(["main","--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(turn)]);
    expect(cli).toMatchObject({ok:true,data:{status:"final",marked_revision:2}});
    const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{
      sessionToken:mine.session_token,projectIds:[],personal:{mainTurn:turn},
    }});
    const mcp = (args:Record<string,string>) => bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.main_turn",arguments:args}});
    expect(await mcp({body:"第一版定稿"})).toHaveProperty("error");
    expect(await mcp({})).toMatchObject({result:{structuredContent:{status:"final",marked_revision:2}}});
    await client(path, select);
    expect((await task())?.final_revision).toBe(2);
    await client("im/draft-agent", {bot_actor_id:codex.actor_id});
    await client("im/main-agent/turn",turn,403);
    await client(path,{...select,client_message_id:"revoked1"},403);
  } finally {
    server.close();
  }
  gateway.close();
  gateway = new BotCampApiGateway({platformDbPath:join(root,"test.sqlite"),allowDevImpersonation:false,
    defaultBrowserPrincipalId:null,cleanWorkspaceBootstrap:true,autoSeedPlatform:true});
  expect(await task()).toMatchObject({status:"delivered",revision:4,final_revision:2});
});

it("binds a delegated reply to the owner's delivery and rechecks access on replay", async () => {
  const {client, mine, writer, codex} = await setup();
  const route = "im/main-agent/turn";
  const first = {main_id:writer.actor_id, client_message_id:"first001", task_title:"开场", body:"写一段口播"};
  await client(route, first);
  await gateway.botOrchestrator.waitForIdle();
  const {thread_id, draft_message_id} = await client<{thread_id:string, draft_message_id:string}>(route, first);
  expect(draft_message_id).toBeTruthy();
  const turn = {main_id:writer.actor_id, task_thread_id:thread_id, client_message_id:"second02", body:"再短一些"};
  await client(route, turn);
  await gateway.botOrchestrator.waitForIdle();
  const edit = {...turn, client_message_id:"quoted03", reply_to_message_id:draft_message_id};
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No test port");
  const apiUrl = "http://127.0.0.1:" + addr.port;
  try {
    const bridge = new LocalReverseMcpBridge({apiUrl, collaboration:{
      sessionToken:mine.session_token, projectIds:[], personal:{mainTurn:edit},
    }});
    const call = (args:Record<string,string>) => bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.main_turn",arguments:args}});
    expect(await call({reply_to_message_id:"other"})).toHaveProperty("error");
    await call({});
    await gateway.botOrchestrator.waitForIdle();
    const receipt = {status:"final", source_revision:1, draft_activity:{revision:3}};
    const cli = await runCollabCli(["main","--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(edit)]);
    expect(cli).toMatchObject({ok:true,data:receipt});
    expect(await call({})).toMatchObject({result:{structuredContent:receipt}});
    await client("im/draft-agent", {bot_actor_id:codex.actor_id});
    await client(route, edit, 403);
    expect(await call({})).toHaveProperty("error");
  } finally {
    server.close();
  }
});

const statement = "邀请会自动发送";
const third = "开场🎬。" + statement + "。未公开的预算。" + statement + "。";
async function deliveredReview() {
  const ctx = await setup(true, ["第一份", "第二份", third, "下一份", "仅可手动邀请。"]);
  const {client, writer} = ctx;
  const {thread} = await client<{thread:PlatformThreadSummary}>("im/main-agent", {title:"邀请",client_thread_id:"invite001"});
  const path = "im/threads/" + thread.thread_id + "/messages";
  const read = async () => {
    await gateway.botOrchestrator.waitForIdle();
    return (await client<{messages:PlatformMessageView[]}>(path)).messages;
  };
  for (const body of ["写一段介绍", "改短一点", "再短一些", "再短一些", "再短一些", "第二版定稿"]) {
    await client(path, {body, main_agent:true});
    await gateway.botOrchestrator.waitForIdle();
  }
  const messages = await read();
  const delivery = messages.find(m => m.draft_activity?.revision === 3);
  const task = delivery?.task_card;
  const artifact = task?.revision_history?.find(v => v.revision === 3)?.artifacts[0];
  if (!artifact || !delivery || !task) throw Error("Missing third delivery");
  expect(artifact.content).toBe(third);
  expect(task).toMatchObject({revision:5, final_revision:2, artifacts:[{content:"仅可手动邀请。"}]});
  const source = {task_id:task.task_id, revision:3, artifact_id:artifact.artifact_id, expected_revision:5};
  const selection = {start:third.lastIndexOf(statement), text:statement};
  const query = {main_id:writer.actor_id, client_message_id:"review003", task_thread_id:thread.thread_id,
    body:"不要透露内部成本。请 Codex 查一下，这个功能上线了吗？", reply_to_message_id:delivery.message_id,
    draft_source:{...source, selection}};
  return {...ctx, path, query, source, read, task, route:"im/main-agent/turn"};
}

it("pins one repeated passage through consent, paired read-only execution, MCP and CLI replay", async () => {
  const {client, route, query, read, store, task, device, online, authorize, decide, mine} = await deliveredReview();
  await online();
  await authorize();
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("No test port");
  const apiUrl = "http://127.0.0.1:" + addr.port;
  try {
    const bridge = new LocalReverseMcpBridge({apiUrl, collaboration:{
      sessionToken:mine.session_token, projectIds:[], personal:{mainTurn:query},
    }});
    const call = (args:object) => bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.main_turn",arguments:args}});
    expect(await call({draft_source:{}})).toHaveProperty("error");
    await call({});
    const approval = (await read()).at(-2)?.review_consent;
    if (!approval) throw Error("No consent");
    expect(await client(route,query)).toMatchObject({status:"awaiting_approval",review_target:query.draft_source});
    writeFileSync(join(root,"release.md"), "仅列出手动邀请，未找到自动邀请上线记录。");
    const prompts: string[] = [];
    const worker = new LocalBotJobWorker({apiUrl,deviceCredential:device.credential_token,
      defaultSourceProjectDir:"/never/read", customRuntimes:{codex:createControlledScriptedRuntime({
        id:"codex", model:"fixture", onTurn({prompt,cwd}) {
          prompts.push(prompt);
          expect(cwd).not.toBe(root);
          return "[VERDICT:COMMENT] " + readFileSync(join(cwd,"release.md"),"utf8");
        },
      })}});
    expect((await worker.pollOnce()).claimed).toBe(false);
    await decide(approval.consent_id, "allow");
    expect(await worker.pollOnce()).toMatchObject({claimed:true,status:"completed"});
    const answer = (await read()).at(-1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(JSON.stringify({question:"请 Codex 查一下，这个功能上线了吗",excerpt:statement}));
    expect(prompts[0]).not.toMatch(/开场|预算|内部成本|仅可手动/u);
    expect(answer).toMatchObject({task_card:null, draft_activity:{revision:3,review:"partial",contributors:[
      {role:"summary"}, {role:"feedback"}]}});
    expect(answer?.body).toContain("第 3 版 · 「" + statement + "」");
    const receipt = {status:"final",review_target:query.draft_source,consent:{used_reads:1},reviews:[{verdict:"comment"}]};
    expect(await call({})).toMatchObject({result:{structuredContent:receipt}});
    expect(await runCollabCli(["main","--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(query)]))
      .toMatchObject({ok:true,data:receipt});
    expect((await worker.pollOnce()).claimed).toBe(false);
    expect(store.getWorkspaceTask(task.task_id)).toMatchObject({revision:5,final_revision:2,
      revision_history:task.revision_history, reviews:[{revision:3,verdict:"comment"}]});
  } finally { server.close(); }
}, 20000);

it("rejects stale, mismatched or missing selections and keeps questions and opt-outs read-only", async () => {
  const {client, route, query, read, store, task, source, mine, authorize, online, claim} = await deliveredReview();
  await online();
  await authorize();
  for (const patch of [{revision:5},{expected_revision:4},{task_id:"other"},{artifact_id:"other"},
    {selection:{start:1,text:statement}},{selection:{start:-1,text:""}}]) {
    await client(route,{...query,draft_source:{...query.draft_source,...patch}},409);
  }
  await client(route,{...query,body:"请核对第五版"},409);
  await client(route,{...query,draft_source:source,body:"帮我复核这句"},409);
  const other = await client<{thread:PlatformThreadSummary}>("im/main-agent",{title:"另一项",client_thread_id:"other003"});
  const denied = await gateway.dispatch({method:"POST",path:"/v1/platform/"+route,
    headers:{authorization:"Bearer "+mine.session_token},
    body:{...query,task_thread_id:other.thread.thread_id}});
  expect(denied.status).toBe(404);
  await client(route,{...query,body:"不要复核"});
  await client(route,{...query,body:"这句多少字？",client_message_id:"question01"});
  expect((await read()).at(-1)?.body).toContain("V3 共");
  expect(claim()).toBeNull();
  expect(store.getWorkspaceTask(task.task_id)).toEqual(task);
});

it("resumes the specified whole delivery only once, and refuses to credit unsupported release claims", async () => {
  const {client, path, read, store, task, authorize, online, claim, decide} = await deliveredReview();
  await authorize();
  const request = {main_agent:true,body:"检查第三版有哪些功能还没上线",client_message_id:"check003"};
  await client(path,request);
  const approval = (await read()).at(-2)?.review_consent;
  if (!approval) throw Error("No consent");
  await decide(approval.consent_id,"allow");
  expect((await read()).at(-2)).toMatchObject({review_target:{revision:3},recovery:{revision:3,state:"waiting"}});
  await online();
  gateway.botOrchestrator.reconcileReviews();
  const job = claim();
  if (!job) throw Error("No job");
  expect(job.prompt).toContain(third);
  expect(job.prompt).not.toContain("仅可手动");
  store.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,assistantText:"[VERDICT:APPROVED] 已上线"});
  gateway.botOrchestrator.reconcileReviews();
  await client(path,request);
  const messages = await read();
  expect(messages.at(-1)?.body).toContain("第 3 版");
  expect(messages.at(-1)?.body).toContain("尚未核实");
  expect(messages.at(-1)?.draft_activity).toMatchObject({revision:3,review:"partial"});
  expect(claim()).toBeNull();
  expect(store.getWorkspaceTask(task.task_id)).toMatchObject({revision:5,final_revision:2,reviews:[{revision:3}]});
});

it.each(["revoke","timeout","ended","changed"] as const)("discards a cited review on %s", async reason => {
  const {client, route, query, read, task, store, authorize, online, claim, decide, path} = await deliveredReview();
  await online();
  await authorize();
  await client(route,query);
  const approval = (await read()).at(-2)?.review_consent;
  if (!approval) throw Error("No consent");
  await decide(approval.consent_id, "allow");
  const job = claim();
  if (!job) throw Error("No job");
  await client(route,{...query,draft_source:{...query.draft_source,
    selection:{start:third.indexOf(statement),text:statement}}},409);
  if (reason === "revoke") await decide(approval.consent_id,"revoke");
  if (reason === "timeout") store.getDatabaseHandle().prepare("UPDATE im_review_jobs SET deadline=? WHERE job_id=?")
    .run(new Date(0).toISOString(),job.job_id);
  if (reason === "ended") store.failWorkspaceTask(task.task_id,"已结束");
  if (reason === "changed") await client(path,{body:"改短一点", main_agent:true});
  expect(store.projectReviews.binding(job)?.valid).toBe(false);
  expect(() => store.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,
    assistantText:"[VERDICT:APPROVED] 不应显示的旧结果"})).toThrow();
  const messages = await read();
  expect(messages.map(m => m.body).join("")).not.toContain("不应显示的旧结果");
  expect(messages.find(m => m.review_consent)?.review_consent?.used_reads).toBe(1);
  expect(claim()).toBeNull();
  expect(store.getWorkspaceTask(task.task_id)).toMatchObject({revision:reason==="changed"?6:5,final_revision:2});
});

it("does not silently substitute a reviewer or broaden a missing selection", async () => {
  const {client, route, query, read, task, store, authorize, online, claim, decide, path} = await deliveredReview();
  await online();
  await authorize();
  await client(path,{body:"帮我复核这句",main_agent:true},409);
  await client(path,{body:"请检查第九版上线情况",main_agent:true},409);
  await client(route,{...query,body:"请 other_codex 查一下，这个功能上线了吗？"});
  expect((await read()).at(-1)?.body).toContain("尚未核实");
  await client(route,{...query,client_message_id:"decline03",body:"帮我复核这句"});
  const c = (await read()).at(-2)?.review_consent;
  if (!c) throw Error("Missing consent");
  await decide(c.consent_id,"decline");
  expect((await read()).at(-1)?.body).toContain("尚未核实");
  expect(claim()).toBeNull();
  expect(store.getWorkspaceTask(task.task_id)).toEqual(task);
});

it("resolves artifact lookups read-only and rechecks membership on every GUI, CLI and MCP request", async () => {
  const {store, client, mine, peer, writer, path, inputs} = await setup();
  const owner = mine.actor.actor_id;
  const {thread} = store.createGroupThread({creatorActorId: peer.actor.actor_id,
    memberHandles: [mine.actor.handle], title: "编辑部"});
  const task = store.createWorkspaceTask({threadId:thread.thread_id, title:"校订年报", goal:"校订",
    requestedByActorId:peer.actor.actor_id, assignedBotActorId: "act_bot_doc_writer", status:"delivered",
    artifacts:[{filename:"report.md", language:"markdown", content:"季度预算和折旧率", summary:"财务报告"}]});
  const turn = {main_id:writer.actor_id, client_message_id:"read-0001", body:"帮我找提到折旧率的文件"};
  const search = () => client("search?scope=artifacts&q=" + encodeURIComponent("折旧率"));
  const dm = () => client(path, {main_agent:true, body:turn.body, client_message_id:turn.client_message_id});
  const route = "im/main-agent/turn";
  const before = store.listWorkspaceTasks();
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No test port");
  const apiUrl = "http://127.0.0.1:" + addr.port;
  try {
    const cli = () => runCollabCli(["main","--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(turn)]);
    const bridge = new LocalReverseMcpBridge({apiUrl, collaboration:{
      sessionToken:mine.session_token,projectIds:[],personal:{mainTurn:turn},
    }});
    const mcp = () => bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.main_turn",arguments:{}}});
    const found = await search();
    expect(found).toMatchObject({counts:{artifacts:1},artifacts:[{task_id:task.task_id, thread_title:"编辑部",
      revision:1, artifact_id:task.artifacts[0]?.artifact_id, snippet:expect.stringContaining("折旧率")}]});
    for (const answer of [await dm(), (await cli()).data, await client(route,turn)]) {
      expect(answer).toMatchObject({artifact_search:found});
    }
    expect(await mcp()).toMatchObject({result:{structuredContent:{artifact_search:found}}});
    await client(route+"?lookup_only=1",{...turn,body:"写一份报告"},400);
    store.removeMemberFromThread({threadId:thread.thread_id,actorId:peer.actor.actor_id,targetHandleOrActorId:owner});
    const empty = await search();
    expect(empty).toMatchObject({counts:{total:0,artifacts:0},artifacts:[]});
    for (const answer of [await dm(), (await cli()).data, await client(route,turn)]) {
      expect(answer).toMatchObject({artifact_search:empty});
      expect(JSON.stringify(answer)).not.toMatch(/年报|季度预算|report\.md|编辑部/);
    }
    expect(await mcp()).toMatchObject({result:{structuredContent:{artifact_search:empty}}});
    await client("workspace/tasks/"+task.task_id,undefined,403);
    expect(store.listWorkspaceTasks()).toEqual(before);
    expect(inputs).toEqual([]);
  } finally { server.close(); }
});

it("matches the task room, filenames and dated historical content before applying the result limit", async () => {
  const {store,client,mine,writer,peer} = await setup();
  const owner = mine.actor.actor_id;
  const create = (id:string,title:string) => store.createOrGetDirectThread(owner,writer.handle,
    {clientThreadId:id,title}).thread.thread_id;
  const make = (id:string, title:string) => store.createWorkspaceTask({threadId:create(id,title),title:"记录",
    goal:"汇总",requestedByActorId:owner,assignedBotActorId:writer.actor_id,status:"running"}).task_id;
  const deliver = (taskId:string, expectedRevision:number,content:string) =>
    store.completeWorkspaceTaskDelivery({taskId,expectedRevision,summary:"已完成",
      artifacts:[{filename:"notes.md",language:"markdown",content,summary:"纪要"}]}).task;
  const a = make("original","项目研讨会议");
  const first = deliver(a,1,"待办事项：寄样");
  store.beginWorkspaceTaskRevision({taskId:a,actorId:owner,feedback:"改内容",skipInsertingUserMessage:true});
  deliver(a,2,"待办事项：归档");
  const b = make("another","每周例会");
  deliver(b,1,"验收计划");
  make("empty000","空白任务");
  const search = (query:string,viewerActorId=owner) => store.searchPlatform({query,viewerActorId,scope:"artifacts"});
  expect(search("项目研讨会议").counts.artifacts).toBe(2);
  const room = first.thread_id;
  if (!room) throw new Error("Missing source thread");
  expect(store.getThreadSummaryForActor(room,owner).latest_task_status).toBe("delivered");
  expect(search("空白任务").counts.artifacts).toBe(0);
  expect(search("notes.md").counts.artifacts).toBe(3);
  expect(search("notes.md",peer.actor.actor_id).counts.total).toBe(0);
  expect(search("寄样").artifacts).toMatchObject([{revision:1,artifact_id:first.artifacts[0]?.artifact_id}]);
  store.getDatabaseHandle().prepare("UPDATE workspace_artifacts SET created_at=? WHERE task_id=? AND revision=1")
    .run("2026-12-31T15:59:59.999Z",a);
  store.getDatabaseHandle().prepare("UPDATE workspace_artifacts SET created_at=? WHERE task_id=? AND revision=2")
    .run("2026-12-31T16:00:00.000Z",a);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2027-01-01T01:00:00Z"));
  const lookup = (body:string) => client("im/main-agent/turn",{main_id:writer.actor_id,body,client_message_id:"search001"});
  expect(await lookup("帮我找文件名为notes.md")).toMatchObject({artifact_search:{counts:{artifacts:3}}});
  expect(await lookup("帮我找上个月提到待办事项的文件")).toMatchObject({
    artifact_search:{counts:{artifacts:1},artifacts:[{task_id:a,revision:1}]}});
  expect(await lookup("帮我找本月提到寄样的稿件")).toMatchObject({artifact_search:{artifacts:[]}});
});

it("keeps chat suggestions private until the owner approves only the reviewed listing", async () => {
  const {client,writer,peer,store,inputs,mine,path,codex} = await setup();
  const db = store.getDatabaseHandle();
  const server = gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const apiUrl = "http://127.0.0.1:" + address.port;
  const turn = {main_id: writer.actor_id, client_message_id:"request-chat",
    body:"我想找位有创业经历的设计师一起做内部代号。私聊备注保密。"};
  const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{
    sessionToken:mine.session_token,projectIds:[],personal:{mainTurn:turn},botrank:{members:true},
  }});
  const tool = (name:string,args:object) => bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
    params:{name,arguments:args}});
  const cli = (action:string,json:object) => runCollabCli([action,"--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(json)]);
  try {
    const first = await client<{suggestion:{id:string}}>("im/main-agent/turn",turn);
    const {id} = first.suggestion;
    expect(first.suggestion).toMatchObject({who:"设计师",goal:"做内部代号",requirements:"有创业经历",status:"pending"});
    expect(await cli("main",turn)).toMatchObject({ok:true,data:first});
    expect(await tool("personal.main_turn",{})).toMatchObject({result:{structuredContent:first}});
    const repeat = await client("im/main-agent/turn",{...turn,client_message_id:"chat-repeat",body:"最近想找一个设计师，一起做内部代号"});
    expect(repeat).not.toHaveProperty("suggestion");
    const fields = {who:"设计师",goal:"做移动应用",requirements:"熟悉原型",alias:"小茶"};
    const action = {kind:"suggestion",decision:"confirm",id,fields,confirmed:true};
    await client("botrank",{...action,confirmed:false},403);
    await client("botrank/assistant",action,403);
    expect(await tool("botrank.suggestion",action)).toHaveProperty("error");
    expect((await gateway.dispatch({method:"POST",path:"/v1/platform/botrank",
      headers:{authorization:"Bearer "+peer.session_token},body:action})).status).toBe(403);
    expect(store.getMessageByIdForViewer(id,writer.actor_id)?.suggestion).toBeUndefined();
    await client("im/draft-agent",{bot_actor_id:codex.actor_id});
    await client("botrank",action,403);
    await client("im/draft-agent",{bot_actor_id:writer.actor_id});
    await client("botrank",{...action,fields:{...fields,who:""}},400);
    expect(db.prepare("SELECT COUNT(*) n FROM br_intents").get()?.n).toBe(0);
    expect(db.prepare("SELECT COUNT(*) n FROM br_matches").get()?.n).toBe(0);
    expect(inputs).toHaveLength(0);
    const approved = await cli("botrank",action);
    expect(approved).toMatchObject({ok:true,data:{intents:[{alias:"小茶",summary:"找设计师，一起做移动应用，熟悉原型",
      autonomy:"none",disclosed:[],domain:"talent",role:"demand"}]}});
    await client("botrank",action,409);
    const rows = db.prepare("SELECT * FROM br_intents WHERE owner=?").all(mine.actor.actor_id);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/内部代号|私聊备注|创业经历/);
    const intentId = rows[0]?.id;
    const peerRank = async (body:object) => {
      const response = await gateway.dispatch({method:"POST",path:"/v1/platform/botrank",
        headers:{authorization:"Bearer "+peer.session_token},body});
      expect(response.status).toBe(200);
      return response.body as {draftId:string;cards:{alias:string;summary:string;negotiationId?:string}[]};
    };
    const offer = "我是设计师，愿意一起做移动应用";
    const {draftId} = await peerRank({kind:"preview",text:offer});
    const visible = await peerRank({kind:"publish",draftId,summary:offer,alias:"同行",confirmed:true,disclosed:[]});
    expect(visible.cards).toContainEqual(expect.objectContaining({alias:"小茶",summary:"找设计师，一起做移动应用，熟悉原型"}));
    expect(JSON.stringify(visible)).not.toMatch(/创业经历|私聊备注|内部代号|negotiationId/);
    expect(db.prepare("SELECT 1 FROM br_questions").get()).toBeUndefined();
    await client("botrank",{kind:"pause",confirmed:true,intentId});
    expect((await peerRank({kind:"list"})).cards).toHaveLength(0);
    expect(await client("im/main-agent/turn",turn)).toMatchObject({suggestion:{id,status:"paused",intentId}});
    await client("botrank",action,409);
    await client("botrank",{kind:"resume",confirmed:true,intentId});
    const {messages} = await client<{messages:PlatformMessageView[]}>(path);
    expect(messages.filter(m=>m.suggestion).map(m=>m.suggestion?.status)).toEqual(["matching"]);
    const summary = "找工程师，一起开发工具";
    const revised = await client<{draftId:string}>("botrank",{kind:"preview",previousId:intentId,text:summary});
    await client("botrank",{kind:"publish",draftId:revised.draftId,summary,alias:"小茶",confirmed:true,disclosed:[]});
    expect(await client("im/main-agent/turn",turn)).toMatchObject({suggestion:{id,status:"matching",intentId:revised.draftId,summary}});
    expect(JSON.stringify(db.prepare("SELECT structured FROM br_intents WHERE id=?").get(revised.draftId))).not.toContain("设计");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it("binds a reviewed chat suggestion to the current profile while keeping private details off the listing",async()=>{
  const {client,writer,store,mine,path}=await setup();
  const {suggestion}=await client<{suggestion:{id:string}}>("im/main-agent/turn",{
    main_id:writer.actor_id,client_message_id:"private-collaboration",body:"想找剪辑师一起做未公开的电影",
  });
  const action={kind:"suggestion",decision:"confirm",id:suggestion.id,confirmed:true,
    fields:{who:"剪辑师",goal:"剪一条短片",requirements:"周末可合作"},
    privacy:{chat:true,group:false,project:"test-project",ceiling:"test-ceiling",notes:"test-notes"}};
  await client("botrank/assistant",action,403);
  await client("botrank",{...action,privacy:{...action.privacy,chat:1}},400);
  const result=await client<{intentId:string}>("botrank",action);
  const summary="找剪辑师，一起剪一条短片，周末可合作";
  expect(result).toMatchObject({intents:[{summary,managed:true,alias:mine.actor.display_name}]});
  expect(JSON.stringify(result)).not.toMatch(/未公开的电影|test-project|test-ceiling|test-notes/);
  expect(store.getDatabaseHandle().prepare("SELECT chat,auto_group,project FROM br_privacy WHERE intent=?")
    .get(result.intentId)).toMatchObject({chat:1,auto_group:0,project:"test-project"});
  store.updateMyProfile(mine.actor.actor_id,{display_name:"已更新的昵称"});
  const {messages}=await client<{messages:PlatformMessageView[]}>(path);
  expect(messages.find(m=>m.suggestion)?.suggestion).toMatchObject({summary,alias:"已更新的昵称"});
  await client("botrank",action,409);
});

it("declines once without starting ranking and rejects a revoked session",async()=>{
  const {client,writer,store,inputs,mine} = await setup();
  const send = (body:string, client_message_id:string) => client<{suggestion?:{id:string}}>(
    "im/main-agent/turn",{main_id:writer.actor_id,client_message_id,body});
  expect(await send("我喜欢和有创业经历的设计师合作","preference")).not.toHaveProperty("suggestion");
  expect(await send("以后有机会可能会找个设计师","maybe")).not.toHaveProperty("suggestion");
  const {suggestion} = await send("最近想找一个设计师，一起做 BotCamp","one");
  const decline = {kind:"suggestion",decision:"dismiss",id:suggestion?.id,confirmed:true};
  await client("botrank",decline);
  await client("botrank",{...decline,decision:"confirm"},409);
  expect(await send("找个设计师一起做botcamp","two")).not.toHaveProperty("suggestion");
  expect(await send("我想找位设计师一起做另一个项目","three")).toHaveProperty("suggestion");
  expect(inputs).toHaveLength(0);
  expect(store.getDatabaseHandle().prepare("SELECT 1 FROM br_intents WHERE owner=?").get(mine.actor.actor_id)).toBeUndefined();
  await client("auth/logout",{});
  await client("botrank",decline,401);
});

it("keeps private preferences outside IM and models, rechecks versions and never resurrects a deletion", async()=>{
  const {client,peer,path,writer,inputs}=await setup(true);
  for (const text of ["他说我喜欢开会","「我喜欢开会」","同事说：我喜欢开会","我今天喜欢开会","我喜欢开会吗？",
    "我喜欢开会，但别记住","我喜欢开会，只是这次","请翻译我喜欢开会","如果我喜欢开会呢"]) {
    expect(preferencePlan(text,[])?.change).toBeUndefined();
  }
  type Result={preference:PreferenceResult};
  const turn=(body:string,client_message_id:string,status=200)=>client<Result>(path,{main_agent:true,client_message_id,body},status);
  const list=()=>client<PersonalView>("personal-agent",{kind:"list"});
  const first="我不喜欢开会，尽量用文字沟通";
  const saved=await turn(first,"pref001");
  expect(saved.preference).toMatchObject({status:"saved",item:{text:first,scope:"private",version:1}});
  const item=saved.preference.item;
  if (!item) throw Error("Missing memory");
  expect(preferencePlan("我喜欢用邮件沟通",[item])?.status).toBe("saved");
  expect(preferencePlan("我喜欢开会",[item])?.status).toBe("updated");
  expect(preferencePlan("请推荐合作伙伴",[{...item,text:"我不太喜欢和设计师合作"}])?.criteria).toBeUndefined();
  expect(await turn(first,"pref001")).toMatchObject({preference:{item:{id:item.id}}});
  expect((await turn(first+"。","pref002")).preference.status).toBe("unchanged");
  expect((await turn("今天开会改到下午三点","pref003")).preference.status).toBe("ignored");
  const edit=await turn("不对，我现在更喜欢电话沟通","pref004");
  expect(edit.preference).toMatchObject({status:"updated",previous:{text:first},item:{id:item.id,version:2}});
  expect((await list()).items).toHaveLength(1);
  await turn(first,"pref001",409);
  const remove={kind:"delete",confirmed:true,id:item.id,version:2};
  await client("personal-agent",{...remove,version:1},409);
  const other=async(body:unknown)=>gateway.dispatch({method:"POST",path:"/v1/platform/personal-agent",
    headers:{authorization:"Bearer "+peer.session_token},body});
  expect((await other({kind:"list"})).body).toMatchObject({items:[]});
  expect((await other(remove)).status).toBe(409);
  await client("personal-agent",remove);
  await turn("不对，我现在更喜欢电话沟通","pref004",409);
  await turn(first+"。","pref002",409);
  expect((await turn("我喜欢怎么沟通？","pref005")).preference.body).not.toContain("电话");
  const input="我喜欢在心理治疗后散步";
  const pending=await turn(input,"pref006");
  expect(pending.preference.status).toBe("confirmation");
  expect((await list()).items).toEqual([]);
  const confirm={kind:"confirm-preference",main:writer.actor_id,clientId:"pref006",input,revision:pending.preference.revision};
  await client("personal-agent",confirm,403);
  await client("personal-agent",{...confirm,input:input+"两小时",confirmed:true},409);
  expect((await other({...confirm,confirmed:true})).status).toBe(403);
  expect((await turn("我喜欢用密码：abcdefgh","pref007")).preference.status).toBe("blocked");
  expect((await list()).items).toEqual([]);
  expect(await client("personal-agent",{...confirm,confirmed:true})).toMatchObject({items:[{text:input,scope:"private"}]});
  expect((await client<{messages:unknown[]}>(path)).messages).toEqual([]);
  expect(inputs).toEqual([]);
});

it("uses only visible contact evidence on demand, without grants, delegation or automatic outreach", async()=>{
  const {client,store,mine,peer,writer}=await setup();
  store.inbox.enable();
  const id=peer.actor.actor_id, owner=mine.actor.actor_id;
  store.inboxAction(owner,{action:"request",actor_id:id});
  store.inboxAction(id,{action:"accept",actor_id:owner});
  const profile=(revision:number,hidden:string[])=>gateway.dispatch({method:"POST",path:"/v1/platform/portfolio/"+id,
    headers:{authorization:"Bearer "+peer.session_token},
    body:{revision,career:"设计师，有两次创业经历",hidden,works:[],face:1,records:[]}});
  expect((await profile(0,["career"])).status).toBe(200);
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const address=server.address();
    if(!address || typeof address==="string")throw Error();
    const apiUrl="http://127.0.0.1:"+address.port;
    const ask={main_id:writer.actor_id,client_message_id:"pref101",body:"请推荐合作伙伴"};
    const input={...ask,client_message_id:"pref102",body:"我喜欢和有创业经历的设计师合作"};
    const cli=(turn:typeof ask)=>runCollabCli(["main","--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(turn)]);
    expect(await cli(input)).toMatchObject({ok:true,data:{preference:{status:"saved"}}});
    const read=()=>client<{body:string}>("im/main-agent/turn",ask);
    expect((await read()).body).not.toContain("@chenmo");
    expect((await profile(1,[])).status).toBe(200);
    expect((await read()).body).toContain("@chenmo");
    expect(await cli({...ask,body:"帮我找找合作伙伴"})).toMatchObject({ok:true,data:{body:expect.stringContaining("@chenmo")}});
    const bridge=new LocalReverseMcpBridge({apiUrl,collaboration:{
      sessionToken:mine.session_token,projectIds:[],personal:{mainTurn:ask}}});
    const reply=await bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.main_turn",arguments:{}}});
    expect(reply).toHaveProperty("error");
    expect(JSON.stringify(reply)).not.toContain("创业");
    expect(store.getDatabaseHandle().prepare("SELECT COUNT(*) n FROM br_intents WHERE owner=?").get(owner)?.["n"]).toBe(0);
    expect(store.listThreadsForActor(id).some(t=>t.peer_actor?.actor_id===owner)).toBe(false);
    const {revision}=await client<{revision:string}>("personal-agent",{kind:"list"});
    await client("personal-agent",{kind:"clear",revision,confirmed:true});
    expect((await read()).body).not.toMatch(/创业|chenmo/u);
    await client("auth/logout",{});
    await client("im/main-agent/turn",ask,401);
  } finally {server.close();}
});

it("uses the selected main model for estimates and keeps explicit choices and unrelated context out of inference",async()=>{
  const {client,writer,inputs}=await setup(false,[
    '{"kind":"meeting","minutes":77}',
    '{"kind":"delivery","minutes":-9,"owner":"unrelated"}'
  ]);
  const post=(body:string,id:string)=>client<{body:string}>("im/main-agent/turn",{body,main_id:writer.actor_id,client_message_id:id});
  await post("我通常十点开始工作","work");
  const turn=await post("明天10点开会，去外地现场参加","estimate");
  expect(turn.body).toContain("08:43");
  expect(await post("明天10点开会，去外地现场参加","estimate")).toEqual(turn);
  expect((await post("查看提醒安排","read")).body).toContain("08:43");
  expect((await post("后天10点开会，提前40分钟提醒我","exact")).body).toContain("09:20");
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toContain("去外地现场参加");
  expect(inputs[0]).not.toContain("十点开始工作");
  expect((await post("后天交方案","fallback")).body).toContain("18:00 提醒");
  expect(inputs).toHaveLength(2);
});

it("binds preparation estimates to the selected local assistant and ignores stale results",async()=>{
  const {client,codex,online,claim,store}=await setup();
  await online();
  await client("im/draft-agent",{bot_actor_id:codex.actor_id});
  const post=(body:string,id:string)=>client<{body:string}>("im/main-agent/turn",{body,main_id:codex.actor_id,client_message_id:id});
  await post("明天10点开会","estimate");
  const job=claim();
  if(!job)throw Error("Missing estimate");
  expect(job).toMatchObject({permission_profile:"read_only_probe",task_id:null,source_project_dir:null});
  expect(job.prompt).toContain("明天10点开会");
  const answer='{"kind":"meeting","minutes":51}';
  store.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,assistantText:answer});
  expect((await post("明天10点开会","estimate")).body).toContain("09:09");
  expect((await post("查看提醒安排","read")).body).toContain("09:09");
  await post("后天11点开会","another");
  const next=claim();
  if(!next)throw Error("Missing estimate");
  await post("这次提前一小时","explicit");
  store.completeRunnerJob({jobId:next.job_id,leaseEpoch:next.lease_epoch,assistantText:answer});
  expect((await post("查看提醒安排","final")).body).toContain("10:00 提醒");
});

it("ranks friends and followed humans together on request, with narrowly delegated read access", async()=>{
  const {client,store,mine,peer,writer,inputs,path}=await setup();
  const owner=mine.actor.actor_id, id=peer.actor.actor_id;
  store.inbox.enable();
  const query={main_id:writer.actor_id,client_message_id:"contact-query",body:"为新项目找一位视觉设计师"};
  const ask=()=>client<{body:string;preference:PreferenceResult}>("im/main-agent/turn",query);
  const profile=async(revision:number,hidden:string[],shared=false)=>{
    const result=await gateway.dispatch({method:"POST",path:"/v1/platform/portfolio/"+id,
      headers:{authorization:"Bearer "+peer.session_token},
      body:{revision,career:"视觉设计师",experience:"有创业经历",seek:"前端开发者",hidden,
        works:[{id:"sample-cover",title:"视觉设计",summary:"项目封面",shared}],face:0}});
    expect(result.status).toBe(200);
  };
  await profile(0,["career"]);
  const follow=()=>client("profiles/"+peer.actor.handle+"/follow",{});
  const unfollow=()=>client("profiles/"+peer.actor.handle+"/unfollow",{});
  await follow();
  expect(store.inbox.friendIds(owner)).toEqual([]);
  expect((await ask()).preference.suggestions).toEqual([]);
  await profile(1,["career"],true);
  expect((await ask()).body).toContain("公开作品");
  await profile(2,[]);
  const first=await ask();
  expect(first.preference.suggestions).toEqual([{name:peer.actor.display_name,handle:peer.actor.handle,
    evidence:["工作经历提到视觉设计师"]}]);
  expect(first.body).not.toMatch(/创业|项目封面/u);
  expect((await client<PersonalView>("personal-agent",{kind:"list"})).items).toEqual([]);
  expect((await client<{messages:unknown[]}>(path)).messages).toEqual([]);
  expect(inputs).toEqual([]);
  expect(store.getDatabaseHandle().prepare("SELECT 1 FROM br_intents WHERE owner=?").get(owner)).toBeUndefined();
  expect(store.listThreadsForActor(id).some(t=>t.peer_actor?.actor_id===owner)).toBe(false);
  await unfollow();
  expect((await ask()).preference.suggestions).toEqual([]);
  // Four earlier friends share the same name. A stronger candidate from
  // another source must still compete before the three-result limit.
  for(const handle of ["south","east","west","north"]) {
    const other=store.registerHumanAccount({handle,display_name:peer.actor.display_name,password:randomUUID()});
    const actor=other.actor.actor_id;
    store.updateMyProfile(actor,{bio:"有视觉设计经验"});
    store.inboxAction(owner,{action:"request",actor_id:actor});
    store.inboxAction(actor,{action:"accept",actor_id:owner});
  }
  await follow();
  const ranked=await ask();
  expect(ranked.preference.suggestions).toHaveLength(3);
  expect(ranked.preference.suggestions?.[0]).toEqual(first.preference.suggestions?.[0]);
  expect(new Set(ranked.preference.suggestions?.map(s=>s.handle)).size).toBe(3);
  store.inboxAction(owner,{action:"request",actor_id:id});
  store.inboxAction(id,{action:"accept",actor_id:owner});
  expect(await ask()).toEqual(ranked);
  await unfollow();
  expect(await ask()).toEqual(ranked);
  await follow();
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const address=server.address();
    if (!address || typeof address==="string")throw Error();
    const apiUrl="http://127.0.0.1:"+address.port;
    const cli=()=>runCollabCli(["main","--api-url",apiUrl,"--token",mine.session_token,"--json",JSON.stringify(query)]);
    const mcp=(body=query.body,allow=true,args:object={})=>{
      const bridge=new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken:mine.session_token,projectIds:[],
        personal:{mainTurn:{...query,body,...(allow?{allowContactSuggestions:true as const}:{})}}}});
      return bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
        params:{name:"personal.main_turn",arguments:args}});
    };
    expect(await cli()).toMatchObject({ok:true,data:ranked});
    expect(await mcp()).toMatchObject({result:{structuredContent:{body:ranked.body,suggestions:ranked.preference.suggestions}}});
    expect(await mcp(query.body,false)).toHaveProperty("error");
    expect(await mcp(query.body,true,{body:"推荐开发者"})).toHaveProperty("error");
    expect(await mcp("我喜欢和设计师合作")).toHaveProperty("error");
    expect(await mcp("请推荐合作伙伴")).toHaveProperty("error");
    expect((await client<PersonalView>("personal-agent",{kind:"list"})).items).toEqual([]);
    await client("blocks",{blocked_actor_id:id},201);
    const updated=await ask();
    expect(updated.body).not.toContain("@"+peer.actor.handle);
    expect(await cli()).toMatchObject({ok:true,data:updated});
    expect(await mcp()).toMatchObject({result:{structuredContent:{body:updated.body,suggestions:updated.preference.suggestions}}});
    await client("auth/logout",{});
    await client("im/main-agent/turn",query,401);
    expect(await mcp()).toHaveProperty("error");
    expect(await cli()).toMatchObject({ok:false});
  } finally {server.closeAllConnections();server.close();}
});

it("lets an older Runner take ordinary work behind a scoped review without claiming the review", async () => {
  const {online, authorize, send, allow, store, mine, codex, device, complete} = await setup();
  await online();
  await authorize();
  await send(goal);
  await allow();
  const owner = mine.actor.actor_id;
  const ordinary = store.enqueueRunnerBotJob({
    ownerActorId: owner, botActorId: codex.actor_id, targetDeviceId: device.device_id,
    botHandle: codex.handle, oarRuntimeFamily: "codex", permissionProfile: "read_only_probe", prompt: "普通任务",
  });
  const legacyClaim = () => store.claimNextRunnerBotJob(device.device_id, owner, false, false, undefined, false).job;
  expect(legacyClaim()?.job_id).toBe(ordinary.job_id);
  expect(legacyClaim()).toBeNull();
  expect((await complete()).draft_activity?.review).toBe("verified");
});

it("does not reactivate a project read when switching back to the previous main agent", async () => {
  const {client, online, authorize, send, pending, allow, claim, codex, writer, store, mine} = await setup();
  await online();
  await authorize();
  await send(goal);
  const consent = await pending();
  await allow();
  const select = (bot_actor_id: string) => client("im/draft-agent", {bot_actor_id});
  await select(writer.actor_id);
  expect(store.projectReviews.settings(mine.actor.actor_id).scopes).toHaveLength(1);
  await select(codex.actor_id);
  await select(writer.actor_id);
  expect(store.projectReviews.settings(mine.actor.actor_id).scopes).toHaveLength(0);
  expect(claim()).toBeNull();
  expect(await client("im/review-consent", {action:"status", message_id:consent.message_id}))
    .toMatchObject({consent:{status:"expired"}});
  await gateway.botOrchestrator.waitForIdle();
});

it("uses the same owner session and review scope through the CLI and HTTP", async () => {
  const {client, mine, peer, online, grant, writer, codex} = await setup();
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + addr.port;
    const cli = (cmd: string, data?: object, session = mine.session_token) =>
      runCollabCli([cmd, "--api-url", apiUrl, "--token", session, ...(data ? ["--json", JSON.stringify(data)] : [])]);
    await online();
    const scopes = "project-reviews";
    const agents = "draft-agent";
    expect(await cli(agents)).toEqual({ok:true, data:await client("im/draft-agent")});
    expect(await cli(agents, {bot_actor_id:writer.actor_id}, peer.session_token)).toMatchObject({ok:false});
    expect(await cli(scopes, grant, peer.session_token)).toMatchObject({ok:false});
    expect(await cli(scopes, {...grant,confirmed:false})).toMatchObject({ok:false});
    expect(await cli(scopes)).toMatchObject({ok:true,data:{scopes:[]}});
    const created = await cli(scopes, grant);
    const settings = await client<{scopes:{grant_id:string}[]}>("im/project-reviews");
    expect(created).toEqual({ok:true,data:settings});
    expect(settings.scopes).toHaveLength(1);
    const revoke = {action:"revoke",grant_id:settings.scopes[0]?.grant_id};
    expect(await cli(scopes,revoke,peer.session_token)).toMatchObject({ok:false});
    expect(await cli(scopes,revoke)).toMatchObject({ok:true,data:{scopes:[]}});
    await client("im/project-reviews", revoke, 403);
    expect(await cli(agents,{bot_actor_id:codex.actor_id})).toMatchObject({ok:true});
    expect(await client("im/draft-agent")).toMatchObject({selected:codex.actor_id});
    gateway.platformStore.revokeSessionToken(mine.session_token);
    expect(await cli(scopes)).toMatchObject({ok:false});
    expect(await cli(agents,{bot_actor_id:writer.actor_id})).toMatchObject({ok:false});
  } finally {
    server.close();
  }
});
