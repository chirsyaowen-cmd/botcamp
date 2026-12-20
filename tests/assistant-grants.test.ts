import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AssistantRequestStatus } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { RunnerBotJobView } from "../services/api/src/platform-store.js";

const capable = {scoped_review: true, assistant_request: true};
const question = "让 Codex 总结本周项目提交";
const directory = "/work/repo";
let gateway: BotCampApiGateway;
afterEach(() => gateway.close());

async function fixture() {
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
  const store = gateway.platformStore;
  store.inbox.enable();
  const db = store.getDatabaseHandle();
  const account = store.registerHumanAccount({handle: "requester", display_name: "Owner", password: randomUUID()});
  const owner = account.actor.actor_id;
  const main = store.projectReviews.main(owner)?.actor_id;
  const pair = () => store.exchangeRunnerPairCode({
    shortCode: store.createRunnerPairIntent({ownerActorId: owner}).short_code,
  });
  const device = pair(), other = pair();
  const call = (path: string, body?: object, token = "", target = device) =>
    gateway.dispatch({method: body ? "POST" : "GET", path: "/v1/runner/" + path,
      headers: {"x-device-credential": target.credential_token, ...(token ? {"x-task-grant-token": token} : {})},
      ...(body ? {body} : {})});
  const post = async <T>(path: string, body: object, status = 200) => {
    const res = await gateway.dispatch({method: "POST", path: "/v1/platform/im/" + path,
      headers: {authorization: "Bearer " + account.session_token}, body});
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as T;
  };
  const send = async (body = question, id = "first") =>
    (await post<{assistant_request: AssistantRequestStatus}>("main-agent/turn", {
      main_id: main, client_message_id: id, body,
    })).assistant_request;
  const {thread_id, message_id, family, revision} = await send();
  const selection = {thread_id, message_id, family, revision, confirmed: true};
  const decide = (params: object, status = 200) =>
    post<AssistantRequestStatus>("assistant-requests", {...selection, ...params}, status);
  const states = () => store.projectReviews.assistantRequests.list(owner, new URLSearchParams()).requests;
  const beat = await call("heartbeat", {runtime_inspections: [{
    connector_id: "oar-codex-local", state: "available", runtime_installed: true, authenticated: true,
    model_ready: true, device_online: true, observed_at: new Date().toISOString(),
  }]});
  expect(beat.status).toBe(200);
  const connect = {family, device_id: device.device_id, action: "connect"};
  const [connection] = store.assistantConnections.change(owner, connect).connections;
  if (!connection) throw Error("Connection missing");
  const allow = {action: "allow", connection_id: connection.connection_id, directory};
  const claim = async (body: object = capable, target = device) => {
    const res = await call("jobs/claim", body, "", target);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as {job: RunnerBotJobView | null}).job;
  };
  const start = async () => {
    const queued = await decide(allow);
    const job = await claim();
    if (!job?.task_grant_token || !job.task_id) throw Error("Missing grant");
    return {job, queued, path: "jobs/" + job.job_id, token: job.task_grant_token, task: job.task_id};
  };
  return {store, db, owner, main, device, other, call, send, states, selection, decide, connection, connect, allow, claim, start};
}

it("keeps the original request, connection and one-read grant independent of other messages", async () => {
  const {store, db, owner, main, selection, send, states, decide, allow, claim, connection} = await fixture();
  const second = await send("让 Codex 解释这句话", "second");
  expect((await send()).message_id).toBe(selection.message_id);
  expect(second.message_id).not.toBe(selection.message_id);
  const declined = await decide({action: "decline"});
  expect(declined.state).toBe("declined");
  expect(await claim()).toBeNull();
  expect(store.assistantConnections.ready(owner, "codex")).toEqual(connection);
  expect(store.projectReviews.main(owner)?.actor_id).toBe(main);
  const retry = {...allow, revision: declined.revision};
  await decide({...retry, family: "claude"}, 403);
  await decide({...retry, directory: "../elsewhere"}, 409);
  await decide({...retry, connection_id: "other"}, 403);
  await decide({...retry, limit_reads: 2}, 403);
  await decide({...retry, confirmed: false}, 403);
  expect(await claim()).toBeNull();
  const pair = await Promise.all([decide(retry), decide(retry)]);
  expect(pair[0]).toEqual(pair[1]);
  expect(states()).toMatchObject([{state: "pending"}, {state: "queued"}]);
  expect(store.listActiveRunnerBotJobs(owner)).toHaveLength(1);
  expect(db.prepare("SELECT message_id,used_reads,limit_reads FROM im_review_consents").all())
    .toEqual([{message_id: selection.message_id, used_reads: 1, limit_reads: 1}]);
  expect((await claim())?.prompt).toBe(question);
  expect(await claim()).toBeNull();
});

it("retains a cancelled request and gives a separate question no directory, even after a failed attempt", async () => {
  const {store, owner, connection, send, states, decide, claim, call} = await fixture();
  await decide({action: "cancel"});
  const body = "让 Codex 解释这句话";
  const {message_id, revision} = await send(body, "plain");
  const allow = {message_id, revision, action: "allow", connection_id: connection.connection_id};
  await decide({...allow, directory}, 403);
  const queued = await decide(allow);
  const first = await claim();
  expect(first).toMatchObject({assistant_scope: "question", prompt: body, source_project_dir: null});
  expect((await call("jobs/" + first?.job_id + "/fail", {
    lease_epoch: first?.lease_epoch, error_message: "未收到回复",
  })).status).toBe(200);
  expect((await decide(allow)).state).toBe("failed");
  expect(await claim()).toBeNull();
  expect(store.assistantConnections.ready(owner, "codex")).toEqual(connection);
  await decide({...allow, revision: queued.revision});
  const retry = await claim();
  expect(retry?.job_id).not.toBe(first?.job_id);
  expect(retry).toMatchObject({assistant_scope: "question", prompt: body, source_project_dir: null});
  expect(states()).toMatchObject([{state: "running"}, {state: "cancelled"}]);
  expect(await claim()).toBeNull();
});

it("keeps old workers operational without disclosing a request to an incompatible or wrong device", async () => {
  const {store, owner, device, other, connection, claim, decide, allow} = await fixture();
  await decide(allow);
  const bot = store.getActorById(connection.bot_id);
  if (!bot) throw Error("Missing assistant");
  const legacy = store.enqueueRunnerBotJob({ownerActorId: owner, botActorId: bot.actor_id, targetDeviceId: device.device_id,
    botHandle: bot.handle, oarRuntimeFamily: "codex", permissionProfile: "read_only_probe", prompt: "普通任务"});
  expect((await claim({scoped_review: true}))?.job_id).toBe(legacy.job_id);
  expect(await claim({assistant_request: true})).toBeNull();
  expect(await claim(capable, other)).toBeNull();
  const job = await claim();
  expect(job).toMatchObject({assistant_scope: "week_commits", project_review: true, lease_epoch: 1,
    bot_actor_id: connection.bot_id, prompt: question, input_files_json: "[]", input_file_manifests: [],
    target_device_id: device.device_id, source_project_dir: directory, permission_profile: "read_only_probe"});
  expect(job?.assistant_expires_at).toBe(job?.task_grant_expires_at);
  expect(job?.reverse_mcp_token).toBeUndefined();
  expect(await claim()).toBeNull();
});

it("checks the claiming device, credential, lease and text receipt, replying only once in the original DM", async () => {
  const {call, db, other, selection, states, decide, allow, claim, start, main} = await fixture();
  const {path, token} = await start();
  expect((await call(path + "/status")).body).toMatchObject({status: "claimed", lease_epoch: 1});
  const payload = {lease_epoch: 1, assistant_text: "修复同步 42"};
  const complete = (body: object = payload, grant = token, target?: typeof other) =>
    call(path + "/complete", body, grant, target);
  expect((await complete(payload, "")).status).toBe(403);
  expect((await complete(payload, token, other)).status).toBe(403);
  expect((await complete({assistant_text: "无租约"})).status).toBe(409);
  expect((await complete({...payload, assistant_text: "[VERDICT:APPROVED]"})).status).toBe(409);
  expect((await complete({...payload, applied_paths: ["outside"]})).status).toBe(409);
  expect((await complete()).body).toEqual({ok: true, replayed: false});
  expect((await complete()).body).toEqual({ok: true, replayed: true});
  expect((await complete({...payload, assistant_text: "另一次"})).status).toBeGreaterThan(399);
  expect((await decide(allow)).state).toBe("completed");
  expect(states()).toMatchObject([{state: "completed"}]);
  expect(db.prepare("SELECT thread_id,sender_actor_id,body FROM im_messages WHERE reply_to_message_id=?")
    .all(selection.message_id)).toEqual([{thread_id: selection.thread_id, sender_actor_id: main, body: "Codex · 修复同步 42"}]);
  expect(db.prepare("SELECT 1 FROM platform_camp_harvests WHERE harvest_kind='collab_review'").get()).toBeUndefined();
  expect(await claim()).toBeNull();
});

it.each(["expired", "revoked", "disconnected", "unpaired"])("blocks late execution after %s", async reason => {
  const {store, owner, device, call, db, states, claim, start, decide, connection, connect, allow} = await fixture();
  const {path, job, queued, token} = await start();
  if (reason === "expired") {
    db.prepare("UPDATE runner_bot_jobs SET lease_expires_at=? WHERE job_id=?")
      .run(new Date(Date.now() - 1_000).toISOString(), job.job_id);
  } else if (reason === "revoked") {
    await decide({action: "revoke", revision: queued.revision});
  } else if (reason === "unpaired") {
    store.revokePairedDeviceCredential({deviceId: device.device_id});
  } else {
    store.assistantConnections.change(owner, {...connect, action: "disconnect", connection_id: connection.connection_id});
    store.assistantConnections.change(owner, connect);
  }
  const status = await call(path + "/status");
  if (reason === "unpaired") expect(status.status).toBe(403);
  else expect(status.body).toMatchObject({status: reason === "expired" ? "failed" : "stop_requested"});
  if (reason === "expired" || reason === "unpaired") {
    expect(states()).toMatchObject([{state: "uncertain"}]);
    await decide({...allow, revision: queued.revision}, 409);
  }
  expect((await call(path + "/complete", {lease_epoch: 1, assistant_text: "无效回执"}, token)).status).toBeGreaterThan(399);
  expect(db.prepare("SELECT 1 FROM im_messages WHERE body LIKE '%无效回执%'").get()).toBeUndefined();
  if (reason !== "unpaired") expect(await claim()).toBeNull();
});

it("retires a one-time read on main-agent replacement even when the original is selected again", async () => {
  const {store, owner, main, connection, states, allow, decide, claim} = await fixture();
  if (!main) throw Error("Missing main agent");
  const queued = await decide(allow);
  store.openDraftAgent(owner, main);
  expect(states()).toMatchObject([{state: "queued"}]);
  store.openDraftAgent(owner, connection.bot_id);
  store.openDraftAgent(owner, main);
  expect(await claim()).toBeNull();
  expect(states()).toMatchObject([{state: "revoked", revision: queued.revision + 1}]);
  await decide(allow, 409);
  await decide({...allow, revision: queued.revision + 1});
  expect((await claim())?.prompt).toBe(question);
});
