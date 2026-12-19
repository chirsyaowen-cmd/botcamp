import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { TimelineRoom } from "../services/api/src/agent-timeline.js";

const main_id = "act_bot_doc_writer";
const turn = "im/main-agent/turn";
const timeline = "im/main-agent/timeline";
const read = {action: "read", main_id};
type Result = {message_id: string; thread_id: string; status: string; candidates?: string[]};
type Session = {session_token: string};

let gateway: BotCampApiGateway;
let root: string;
afterEach(() => {
  gateway?.close();
  vi.useRealTimers();
  rmSync(root, {recursive: true, force: true});
});

function open() {
  gateway = new BotCampApiGateway({
    deploymentMode: "private", platformDbPath: join(root, "turns.sqlite"),
    allowDevImpersonation: false, defaultBrowserPrincipalId: null, autoSeedPlatform: false,
    cleanWorkspaceBootstrap: false,
  });
  gateway.platformStore.inbox.enable();
}

function client(token?: string) {
  return async <T>(path: string, body?: object, status?: number) => {
    const response = await gateway.dispatch({path: "/v1/platform/" + path, method: body ? "POST" : "GET",
      headers: {"content-type": "application/json", ...(token ? {authorization: "Bearer " + token} : {})},
      ...(body && {body})});
    if (status) expect(response.status, path).toBe(status);
    else expect(response.status, path + " " + JSON.stringify(response.body).slice(0, 250)).toBeLessThan(300);
    return response.body as T;
  };
}

async function setup() {
  vi.useFakeTimers({toFake: ["Date"]});
  vi.setSystemTime(new Date("2026-07-14T08:00:00+08:00"));
  root = mkdtempSync(join(tmpdir(), "bc-agent-turn-"));
  open();
  const guest = client();
  const password = randomUUID();
  const register = (handle: string) => guest<Session>("auth/register", {handle, display_name: handle, password});
  const owner = await register("owner_turn");
  const other = client((await register("other_turn")).session_token);
  let api = client(owner.session_token);
  const request = (body: string, extra: object = {}) => ({body, main_id, client_message_id: randomUUID(), ...extra});
  const send = async (body: string, extra?: object) => {
    vi.setSystemTime(Date.now() + 60_000);
    const result = await api<Result>(turn, request(body, extra));
    await gateway.botOrchestrator.waitForIdle();
    return result;
  };
  const rooms = async () => (await api<{rooms: TimelineRoom[]}>(timeline, read)).rooms;
  const restart = async () => {
    await api("auth/logout", {});
    gateway.close();
    vi.setSystemTime(Date.now() + 86_400_000);
    open();
    await api(timeline, read, 401);
    const next = await guest<Session>("auth/login", {handle: "owner_turn", password});
    api = client(next.session_token);
    return api;
  };
  return {api, other, request, send, rooms, restart};
}

it("continues a finalized third script after an intervening discussion, a report and a new login", async () => {
  const {send, rooms, restart, other, request} = await setup();
  const greeting = await send("你好");
  expect(await rooms()).toEqual([]);
  const script = await send("给陈默写一篇 BotCamp 宣传片口播");
  const id = script.thread_id;
  expect((await send("再来一版")).thread_id).toBe(id);
  // A version inside replacement text must not be resolved as a reference.
  expect((await send("开头改成「第三版的开场白。」")).thread_id).toBe(id);
  await send("第三版就定稿吧");
  expect((await rooms())[0]?.draft).toMatchObject({revision: 3, final_revision: 3});
  const discussion = await send("讨论融资计划，内部代号星河");
  expect((await send("这轮融资的估值先按五千万讨论")).thread_id).toBe(discussion.thread_id);
  expect((await send("把口播的开头改成「带上相机。」")).thread_id).toBe(id);
  expect((await send("开头改成「周末去拍片。」")).thread_id).toBe(id);
  const report = await send("做一份 AI 社交产品竞品分析");
  expect((await send("什么是竞品分析？")).thread_id).toBe(greeting.thread_id);
  const before = await rooms();
  expect(before.map(r => r.thread.thread_id)).toEqual([report.thread_id, id, discussion.thread_id]);
  expect(before[0]?.draft?.artifacts[0]?.filename).toBe("竞品分析.md");
  expect(before[2]?.draft).toBeUndefined();
  const fifth = before[1]?.draft;
  expect(fifth).toMatchObject({revision: 5, final_revision: 3});
  const third = fifth?.revision_history?.[2]?.artifacts[0];
  if (!third || !fifth) throw Error("Missing third draft");
  expect(third.content).toContain("第三版的开场白");

  const api = await restart();
  expect((await rooms()).map(r => r.thread.thread_id)).toEqual(before.map(r => r.thread.thread_id));
  const edit = request("把昨天口播第三版的结尾缩短");
  const sent = await api<Result>(turn, edit);
  await gateway.botOrchestrator.waitForIdle();
  expect(await api(turn, edit)).toMatchObject({thread_id: id, message_id: sent.message_id, source_revision: 3});
  const after = await rooms();
  expect(after).toHaveLength(3);
  const current = after[0];
  expect(current?.thread.thread_id).toBe(id);
  expect(JSON.stringify(current)).not.toContain("星河");
  expect(current?.draft).toMatchObject({task_id: fifth.task_id, revision: 6, final_revision: 3});
  const versions = current?.draft?.revision_history;
  expect(versions?.slice(0, 5)).toEqual(fifth.revision_history);
  expect(versions?.map(v => v.source_revision)).toEqual([undefined, 1, 2, 3, 4, 3]);
  const sixth = versions?.[5]?.artifacts[0];
  if (!sixth) throw Error("Missing sixth draft");
  expect(sixth.content.split("\n").slice(0, -1)).toEqual(third.content.split("\n").slice(0, -1));
  expect(sixth.content.length).toBeLessThan(third.content.length);
  expect(current?.messages.filter(m => m.body === edit.body)).toHaveLength(1);
  const pair = "workspace/tasks/" + fifth.task_id + "/compare?" + new URLSearchParams({
    from_artifact_id: third.artifact_id, to_artifact_id: sixth.artifact_id,
  }).toString();
  expect(await api(pair)).toMatchObject({from: {revision: 3, content: third.content}, to: {revision: 6, content: sixth.content}});
  await other(pair, undefined, 403);
  const {grant} = await api<{grant: {grant_id: string}}>("ledger/grants", {
    resource_kind: "task", resource_id: fifth.task_id, grantee_handle: "other_turn", scope: "read",
  }, 201);
  expect(await other(pair)).toMatchObject({from: {revision: 3}, to: {revision: 6}});
  // A task read grant does not grant the owner's timeline, nor permission to edit.
  await other(timeline, {...read, thread_id: id}, 403);
  expect(await other(timeline, read)).toEqual({rooms: [], moves: {}, has_confirmed_schedule: false});
  await other(turn, {...edit, confirm_thread_id: id}, 403);
  await api("ledger/grants/" + grant.grant_id + "/revoke", {});
  await other(pair, undefined, 403);
  await other("workspace/tasks/" + fifth.task_id, undefined, 403);
  expect(await send("昨天给陈默写的那篇口播，第三版有多少字？")).toMatchObject({
    thread_id: id, body: expect.stringContaining("共 " + Array.from(third.content.replace(/\s/gu, "")).length + " 字"),
  });
  expect((await rooms())[0]?.draft?.revision_history).toEqual(versions);

  const source = current?.messages.find(m => m.draft_activity?.revision === 3);
  if (!source) throw Error("Missing third delivery");
  const pinned = {task_thread_id: id, reply_to_message_id: source.message_id,
    draft_source: {revision: 3, artifact_id: third.artifact_id, task_id: fifth.task_id, expected_revision: 6}};
  expect(await send("把结尾改成「现在开拍！」", pinned)).toMatchObject({thread_id: id});
  const seventh = (await rooms())[0]?.draft;
  expect(seventh).toMatchObject({task_id: fifth.task_id, revision: 7, final_revision: 3});
  expect(seventh?.revision_history?.[6]?.source_revision).toBe(3);
  expect(seventh?.artifacts[0]?.content).toBe(third.content.slice(0, third.content.lastIndexOf("\n")) + "\n现在开拍！");
  await api(turn, request("把结尾再缩短", pinned), 409);
  expect((await rooms())[0]?.draft?.revision).toBe(7);
});

it("asks before choosing a namesake and binds a retried edit to one chosen room", async () => {
  const {request, send, api, rooms} = await setup();
  const first = await send("给陈默写一篇宣传片口播");
  const second = await send("给小林写一篇宣传片口播");
  expect(second.thread_id).not.toBe(first.thread_id);
  expect((await rooms()).map(r => r.thread.title)).toEqual(["宣传片口播", "宣传片口播"]);
  const edit = request("把口播第一版的结尾缩短");
  expect(await api(turn, edit)).toMatchObject({status: "clarify", candidates: [second.thread_id, first.thread_id]});
  expect((await rooms()).map(r => r.draft?.revision)).toEqual([1, 1]);
  const confirmed = {...edit, confirm_thread_id: first.thread_id};
  const saved = await api<Result>(turn, confirmed);
  await gateway.botOrchestrator.waitForIdle();
  await send("讨论融资计划");
  expect(await api(turn, confirmed)).toMatchObject({message_id: saved.message_id, thread_id: first.thread_id});
  await api(turn, {...confirmed, confirm_thread_id: second.thread_id}, 409);
  const results = await rooms();
  expect(results.find(r => r.thread.thread_id === first.thread_id)?.draft?.revision).toBe(2);
  expect(results.find(r => r.thread.thread_id === second.thread_id)?.draft?.revision).toBe(1);
});

it("binds an uploaded brief to the inferred task exactly once and denies cross-room or cross-account reuse", async () => {
  const {api, other, request, rooms} = await setup();
  const {upload} = await api<{upload: {upload_id: string}}>("uploads", {filename: "brief.txt",
    content_base64: Buffer.from("只用于该口播的原句").toString("base64")});
  const attachments = [{kind: "file", title: "brief.txt", upload_id: upload.upload_id}];
  const draft = request("根据附件写一篇宣传片口播", {attachments});
  const report = request("完成一份竞品分析");
  const [one, two] = await Promise.all([api<Result>(turn, draft), api<Result>(turn, report)]);
  await gateway.botOrchestrator.waitForIdle();
  expect(one.thread_id).not.toBe(two.thread_id);
  expect(await api(turn, draft)).toMatchObject({thread_id: one.thread_id, message_id: one.message_id});
  await other("uploads/" + upload.upload_id + "/raw", undefined, 403);
  await other(turn, request("写一篇口播", {attachments}), 403);
  await api(turn, request("写一篇口播", {attachments, task_thread_id: two.thread_id}), 403);
  await api(turn, request("写一篇别的口播", {attachments}), 403);
  const results = await rooms();
  expect(results).toHaveLength(2);
  const script = results.find(r => r.thread.thread_id === one.thread_id);
  expect(script?.draft?.artifacts[0]?.content).toContain("只用于该口播的原句");
  expect(script?.messages.filter(m => m.sender.kind === "human")).toHaveLength(1);
  expect(JSON.stringify(results.find(r => r.thread.thread_id === two.thread_id))).not.toContain("只用于该口播的原句");
});

it("isolates a pending review from another turn and fences both the claimed read and retries on revocation", async () => {
  const {api, other, request, rooms, send} = await setup();
  const script = await send("写一篇 BotCamp 宣传片口播");
  const finance = await send("讨论融资计划，专用代号金星");
  // Changing the directory index does not authorize disclosure of another room's source messages.
  await api(timeline, {main_id, action: "move", message_id: finance.message_id, thread_id: script.thread_id});
  const store = gateway.platformStore;
  const owner = (await api<{actor: {actor_id: string}}>("auth/me")).actor.actor_id;
  const bot = store.createBotActor({ownerActorId: owner, handle: "turn_checker", displayName: "核对",
    botEngine: "local_oar", oarRuntimeFamily: "codex"});
  const device = store.exchangeRunnerPairCode({shortCode: store.createRunnerPairIntent({ownerActorId: owner}).short_code});
  const online = await gateway.dispatch({method: "POST", path: "/v1/runner/heartbeat",
    headers: {"x-device-credential": device.credential_token},
    body: {runtime_inspections: [{connector_id: "oar-codex-local", state: "available", authenticated: true,
      runtime_installed: true, model_ready: true, device_online: true, os_sandbox_enforced: false,
      permission_boundary_note: "测试", adapter_version: "1.0", runtime_version: "1.0", observed_at: new Date().toISOString()}]}});
  expect(online.status).toBe(200);
  await api("im/project-reviews", {action: "grant", main_id, bot_id: bot.actor_id, device_id: device.device_id,
    directory: join(root, "source"), expires_at: new Date(Date.now() + 3_600_000).toISOString()});
  const check = request("请 Codex 核实口播第一版的功能是否已上线");
  const result = await api<Result>(turn, check);
  await gateway.botOrchestrator.waitForIdle();
  expect(result.thread_id).toBe(script.thread_id);
  const approval = (await rooms()).find(r => r.thread.thread_id === script.thread_id)
    ?.messages.find(m => m.message_id === result.message_id)?.review_consent;
  if (!approval) throw Error("Missing review consent");
  const claim = () => store.claimNextRunnerBotJob(device.device_id, owner).job;
  const permit = "im/review-consent";
  const allow = {action: "allow", consent_id: approval.consent_id, limit_reads: 2};
  await other(permit, allow, 403);
  expect(claim()).toBeNull();
  await api(permit, allow);
  const job = claim();
  if (!job) throw Error("Missing authorized review");
  const report = await api<Result>(turn, request("完成一份竞品分析"));
  await api(permit, {action: "revoke", consent_id: approval.consent_id});
  expect(job.thread_id).toBe(script.thread_id);
  expect(job.prompt).toContain("功能是否已上线");
  expect(job.prompt).not.toContain("金星");
  expect(store.projectReviews.binding(job)?.valid).toBe(false);
  expect(() => store.completeRunnerJob({jobId: job.job_id, leaseEpoch: job.lease_epoch,
    assistantText: "[VERDICT:APPROVED] 撤销后到达的回执"})).toThrow();
  await gateway.botOrchestrator.waitForIdle();
  await api(turn, check);
  await api(turn, {...check, client_message_id: randomUUID()});
  await gateway.botOrchestrator.waitForIdle();
  expect(claim()).toBeNull();
  const results = await rooms();
  expect(results.find(r => r.thread.thread_id === report.thread_id)?.draft?.status).toBe("delivered");
  const current = results.find(r => r.thread.thread_id === script.thread_id);
  expect(current?.draft?.revision).toBe(1);
  expect(JSON.stringify(current)).not.toMatch(/金星|撤销后到达的回执/u);
  expect(current?.messages.find(m => m.message_id === result.message_id)?.review_consent)
    .toMatchObject({used_reads: 1, status: "revoked"});
});
