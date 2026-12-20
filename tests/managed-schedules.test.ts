import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway, type ApiGatewayRequest } from "../services/api/src/index.js";
import { GovernanceAndSharingService } from "../services/api/src/bc-governance-shares.js";
import { specialistService } from "../services/api/src/specialists.js";
import { specialistEngine } from "../services/api/src/specialist-execution.js";
import * as sources from "../services/api/src/schedule-source.js";
import * as delivery from "../services/api/src/schedule-delivery.js";

interface Schedule {
  schedule_id: string;
  version: number;
  status: string;
  next_run_at: string | null;
  plan: { target: string };
}
interface Run {
  run_id: string;
  slot: string;
  trigger_kind: string;
  summary_zh: string;
  result: string;
}
let gateway: BotCampApiGateway;
let directory: string;
const endpoint = "schedules";
const main = "act_bot_doc_writer";
const at = (day: number, time = "17:00") => Date.parse(`2026-06-${day}T${time}:00+08:00`);
const tick = () => gateway.tickDueBotSchedules(Date.now());

afterEach(() => {
  vi.restoreAllMocks();
  gateway?.close();
  vi.useRealTimers();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(12, "08:00"));
  directory = mkdtempSync(join(tmpdir(), "schedule-"));
  const start = () => {
    gateway = new BotCampApiGateway({
      platformDbPath: join(directory, "data.sqlite"),
      deploymentMode: "private",
      autoSeedPlatform: false,
      cleanWorkspaceBootstrap: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    });
    gateway.platformStore.inbox.enable();
  };
  start();
  const store = gateway.platformStore;
  const password = randomUUID();
  const register = (handle: string) => store.registerHumanAccount({ handle, display_name: handle, password });
  const user = register("plan_owner");
  const peer = register("plan_member");
  const owner = user.actor.actor_id;
  const other = peer.actor.actor_id;
  let session = user.session_token;
  const { room } = store.inboxAction(other, {
    action: "create", title: "Team", members: [owner], client_thread_id: randomUUID(),
  }) as { room: string };
  store.inboxAction(owner, { action: "agree", thread_id: room });
  const dm = store.createOrGetDirectThread(owner, "doc_helper").thread.thread_id;
  const plan = {
    title: "进展汇总", instruction: "整理项目进展，内部备注只供本人参考",
    cadence_kind: "weekly", weekday: 5, timezone: "Asia/Shanghai", run_time_local: "17:00",
    bot_handle: "doc_helper", source: "group", source_id: room, target: room, purpose: "report",
    end_at: "", grant_until: "",
  };
  function api(method: ApiGatewayRequest["method"], path: string, body?: unknown, token = session) {
    return gateway.dispatch({
      method, path: "/v1/platform/" + path, body,
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    });
  }
  async function ok<T>(method: ApiGatewayRequest["method"], path: string, body?: unknown) {
    const response = await api(method, path, body);
    expect(response.status, JSON.stringify(response.body)).toBeGreaterThanOrEqual(200);
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    return response.body as T;
  }
  async function draft(fields = {}, request_id = randomUUID()) {
    const response = await ok<{ schedule: Schedule }>("POST", endpoint, {
      action: "draft", plan: { ...plan, ...fields }, request_id,
    });
    expect(response.schedule.status).toBe("draft");
    return response.schedule;
  }
  const path = (s: Schedule) => endpoint + "/" + s.schedule_id;
  async function change(s: Schedule, action: string, data = {}) {
    const response = await ok<{ schedule: Schedule }>("PATCH", path(s), { action, version: s.version, ...data });
    return response.schedule;
  }
  const confirm = (s: Schedule) => change(s, "confirm", { confirmed: true, read: true, send: !!s.plan.target });
  const history = async (s: Schedule, query = "") =>
    (await ok<{ items: Run[] }>("GET", path(s) + "/runs" + query)).items;
  const list = async () => (await ok<{ managed: { items: Schedule[] } }>("GET", endpoint)).managed.items;
  const send = (body: string, threadId = room) => gateway.platformStore.sendMessage({
    threadId, senderActorId: owner, body, clientMessageId: randomUUID(),
  });
  const messages = (threadId: string, viewerActorId: string) =>
    gateway.platformStore.listThreadMessages({ threadId, viewerActorId }).messages;
  const reports = () => messages(room, other).filter(m => m.sender.actor_id === main && m.message_kind !== "system");
  const summaries = () => messages(dm, owner).filter(m => m.sender.actor_id === main && m.body.includes("[定时任务:"));
  const restart = () => {
    gateway.platformStore.revokeSessionToken(session);
    gateway.close();
    start();
    session = gateway.platformStore.loginHumanAccount({ handle: user.actor.handle, password }).session_token;
  };
  return { api, ok, plan, draft, path, change, confirm, history, list, send, messages, reports, summaries,
    restart, room, dm, owner, other, peer, register };
}

it("records only explicit confirmation across draft changes, removal and restart, without granting execution", async () => {
  const { api, ok, draft, confirm, change, path, plan, peer, restart, list, reports } = setup();
  const timeline = "im/main-agent/timeline";
  const read = { action: "read", main_id: main };
  const check = async (expected: boolean) => {
    expect(await ok("GET", endpoint)).toMatchObject({ managed: { has_confirmed: expected } });
    expect(await ok("POST", timeline, read)).toMatchObject({ has_confirmed_schedule: expected });
    expect((await api("POST", timeline, read, peer.session_token)).body).toMatchObject({ has_confirmed_schedule: false });
  };
  const trial = await draft();
  await ok("POST", path(trial) + "/test-run", { read: true, version: trial.version, request_id: randomUUID() });
  await check(false);
  await change(trial, "end");
  restart();
  await check(false);
  const active = await confirm(await draft());
  await check(true);
  await change(active, "pause");
  // Simulate an older database that predates first-use tracking.
  gateway.platformStore.getDatabaseHandle().exec("DROP TABLE managed_schedule_confirmations");
  restart();
  await check(true);
  const paused = (await list()).find(s => s.status === "paused");
  if (!paused) throw Error("Missing paused schedule");
  const edited = await change(paused, "draft", { plan: { ...plan, title: "Updated" }, request_id: randomUUID() });
  await check(true);
  await ok("DELETE", path(edited));
  restart();
  await check(true);
  vi.setSystemTime(at(12));
  await tick();
  expect(reports()).toEqual([]);
});

it("previews privately, delivers once per slot and keeps owner-only history after revocation and re-login", async () => {
  const { draft, send, room, dm, other, messages, ok, path, history, list, confirm, restart, reports, summaries, change } = setup();
  const request = randomUUID();
  const pending = await draft({}, request);
  expect((await draft({}, request)).schedule_id).toBe(pending.schedule_id);
  send("私聊备忘：个人出行安排", dm);
  send("项目进展：完成导出功能");
  const before = messages(room, other);
  const groupResources = () => ["platform_uploads", "workspace_tasks", "im_messages"].map(table =>
    gateway.platformStore.getDatabaseHandle().prepare("SELECT COUNT(*) AS n FROM " + table + " WHERE thread_id=?").get(room));
  const counts = groupResources();
  const test = () => ok<{ preview: string; run: Run }>("POST", path(pending) + "/test-run", {
    read: true, version: pending.version, request_id: request,
  });
  const trial = await test();
  expect(trial.preview).toContain("导出功能");
  expect((await test()).run.run_id).toBe(trial.run.run_id);
  expect(await history(pending)).toMatchObject([{ trigger_kind: "test_run" }]);
  expect(await list()).toMatchObject([{ status: "draft" }]);
  expect(groupResources()).toEqual(counts);
  expect(messages(room, other)).toEqual(before);
  expect(summaries()).toEqual([]);

  const active = await confirm(pending);
  expect(active.next_run_at).toBe(new Date(at(12)).toISOString());
  vi.setSystemTime(at(12));
  await Promise.all([tick(), tick()]);
  restart();
  await tick();
  const first = (await history(active)).find(r => r.trigger_kind === "scheduled");
  if (!first) throw Error("missing scheduled execution");
  expect(first.result).toContain("导出功能");
  expect(reports()).toMatchObject([{ body: expect.stringContaining("导出功能"), attachments: [], task_card: null }]);
  expect(reports()[0]?.body).not.toMatch(/个人出行|内部备注|定时任务:|#agent/);
  expect(summaries()).toMatchObject([{ body: expect.stringContaining(`[定时任务:${active.schedule_id}:${first.run_id}]`) }]);
  expect(await history(active, "?run_id=" + first.run_id)).toEqual([first]);

  const revoked = await change(active, "revoke");
  expect(revoked.status).toBe("active");
  expect(revoked.plan.target).toBe("");
  restart();
  vi.setSystemTime(at(19, "16:00"));
  send("项目进展：完成搜索功能");
  vi.setSystemTime(at(19));
  await tick();
  expect(summaries()).toHaveLength(2);
  expect(reports()).toHaveLength(1);
  const second = await history(revoked);
  expect(second).toHaveLength(3);
  expect(second[0]?.result).toContain("搜索功能");
  expect(second[1]).toEqual(first);
  vi.setSystemTime(at(26));
  await tick();
  expect((await history(revoked))[0]?.summary_zh).toContain("无新内容");
  expect(summaries()).toHaveLength(2);
  expect(reports()).toHaveLength(1);
});

it("requires separate grants, rejects legacy activation, stale confirmation and non-owner requests", async () => {
  const { draft, plan, path, peer, api, confirm, change, list, history, send, reports, ok } = setup();
  const pending = await draft();
  const url = path(pending);
  const auth = { action: "confirm", version: pending.version, confirmed: true, read: true, send: true };
  for (const body of [
    { enabled: true }, { status: "active" }, { ...auth, read: false }, { ...auth, send: false },
    { ...auth, confirmed: false }, { action: "resume", version: pending.version },
  ]) {
    expect((await api("PATCH", url, body)).status).toBeGreaterThanOrEqual(400);
  }
  const trial = { read: true, version: pending.version, request_id: randomUUID() };
  expect((await api("POST", url + "/test-run", { ...trial, read: false })).status).toBeGreaterThanOrEqual(400);
  for (const [method, suffix, body] of [
    ["GET", "/runs", undefined], ["POST", "/test-run", trial], ["PATCH", "", auth], ["DELETE", "", undefined],
  ] as const) {
    expect([403, 404]).toContain((await api(method, url + suffix, body, peer.session_token)).status);
  }
  expect(JSON.stringify((await api("GET", endpoint, undefined, peer.session_token)).body)).not.toContain(pending.schedule_id);
  const updated = await change(pending, "draft", {
    plan: { ...plan, run_time_local: "18:00" }, request_id: randomUUID(),
  });
  expect((await api("PATCH", url, auth)).status).toBeGreaterThanOrEqual(400);
  send("项目进展：完成测试");
  vi.setSystemTime(at(12));
  await tick();
  expect(await history(updated)).toHaveLength(0);
  expect(reports()).toHaveLength(0);
  const active = await confirm(updated);
  expect(active.next_run_at).toBe(new Date(at(12, "18:00")).toISOString());
  const paused = await change(active, "pause");
  vi.setSystemTime(at(12, "18:00"));
  await tick();
  expect(await history(paused)).toHaveLength(0);
  const resumed = await change(paused, "resume");
  expect(resumed.next_run_at).toBe(new Date(at(19, "18:00")).toISOString());
  await ok("DELETE", url);
  expect(await list()).toEqual([]);
});

it("does not pass recalled group text to the model when the source changes during a read", async () => {
  const { draft, confirm, send, history, owner, reports } = setup();
  const schedule = await confirm(await draft());
  vi.setSystemTime(at(12) - 1_000);
  const message = send("项目进展：撤回这段资料").message;
  const read = sources.readScheduleSource;
  vi.spyOn(sources, "readScheduleSource").mockImplementationOnce(async (...args) => {
    const snapshot = await read(...args);
    expect(snapshot.lines).toContain(message.body);
    gateway.platformStore.retractMessage({ messageId: message.message_id, actorId: owner });
    return snapshot;
  });
  const generate = vi.spyOn(sources, "generateSchedule");
  await afterSlot(0);
  expect(generate.mock.calls).toHaveLength(0);
  expect(await history(schedule)).toMatchObject([{ stage: "attention", result: "", summary_zh: expect.stringContaining("撤回") }]);
  expect(reports()).toEqual([]);
});

it("does not reuse a schedule grant after replacing the cloud account at the same endpoint", async () => {
  const { draft, confirm, send, history, owner, reports } = setup();
  const store = gateway.platformStore;
  const provider = store.createCloudProvider({
    createdByActorId: owner, displayName: "Report", protocol: "openai_compatible",
    baseUrl: "https://model.example.com/v1", defaultModel: "example", apiKey: "first-test-account",
  });
  const bot = store.createBotActor({
    ownerActorId: owner, displayName: "cloud", botEngine: "cloud_api", cloudProviderId: provider.provider_id,
  });
  const schedule = await confirm(await draft({ bot_handle: bot.handle }));
  send("项目进展：仅限原模型账号");
  vi.setSystemTime(at(12, "09:00"));
  store.updateCloudProvider(provider.provider_id, { actorId: owner, apiKey: "second-test-account" });
  const generate = vi.spyOn(sources, "generateSchedule").mockRejectedValue(new Error("unexpected cloud request"));
  await afterSlot(0);
  expect(generate.mock.calls).toHaveLength(0);
  expect(await history(schedule)).toMatchObject([{ stage: "attention", result: "", summary_zh: expect.stringContaining("重新确认") }]);
  expect(reports()).toEqual([]);
});

it("rechecks the send grant after generation starts without discarding the private result", async () => {
  const { draft, confirm, change, send, summaries, reports, history } = setup();
  const active = await confirm(await draft());
  send("项目进展：布局已更新");
  const generate = sources.generateSchedule;
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const calls = vi.spyOn(sources, "generateSchedule").mockImplementationOnce(async (...args) => {
    entered.resolve(undefined);
    await release.promise;
    return generate(...args);
  });
  vi.setSystemTime(at(12));
  const running = tick();
  try {
    await Promise.race([entered.promise, running.then(() => { throw Error("generation was skipped"); })]);
    await change(active, "revoke");
  } finally {
    release.resolve(undefined);
    await running;
  }
  await tick();
  expect(calls).toHaveBeenCalledTimes(1);
  expect(reports()).toEqual([]);
  expect(summaries()).toHaveLength(1);
  expect(await history(active)).toMatchObject([{ result: expect.stringContaining("布局已更新") }]);
});

it("catches up useful work, skips stale preparation and honors the end date", async () => {
  const { draft, confirm, send, history, list, reports } = setup();
  const limits = { end_at: new Date(at(12, "18:00")).toISOString(), run_time_local: "09:00" };
  const report = await confirm(await draft(limits));
  const meeting = await confirm(await draft({ ...limits, purpose: "meeting", title: "会前材料" }));
  send("项目进展：整理会议记录");
  vi.setSystemTime(at(12, "15:00"));
  await tick();
  await tick();
  expect(await history(report)).toMatchObject([{ slot: new Date(at(12, "09:00")).toISOString(),
    result: expect.stringContaining("会议记录") }]);
  expect(await history(meeting)).toMatchObject([{ summary_zh: expect.stringMatching(/过时|跳过|过期/) }]);
  expect(reports()).toHaveLength(1);
  vi.setSystemTime(at(12, "18:01"));
  await tick();
  expect(await list()).toMatchObject([{ status: "ended" }, { status: "ended" }]);
});

it("notifies the owner when a source is revoked instead of recording an empty report", async () => {
  const { draft, confirm, room, owner, other, history, summaries, reports } = setup();
  const schedule = await confirm(await draft());
  gateway.platformStore.removeMemberFromThread({ actorId: other, threadId: room, targetHandleOrActorId: owner });
  vi.setSystemTime(at(12));
  await tick();
  await tick();
  expect(await history(schedule)).toMatchObject([{ stage: "attention" }]);
  expect(summaries()).toHaveLength(1);
  expect(reports()).toEqual([]);
});

it("respects personal quota and allows stopping a schedule without new charges", async () => {
  const { owner, ok, draft, confirm, send, reports, history, summaries, change, path } = setup();
  const schedule = await confirm(await draft());
  const { billing_account } = await ok<{ billing_account: { status: string } }>("POST", "ledger/billing-accounts", {
    account_kind: "personal", domain_space_id: "personal:" + owner, display_name: "Personal", status: "quota_exhausted",
  });
  expect(billing_account.status).toBe("quota_exhausted");
  send("项目进展：准备提交");
  vi.setSystemTime(at(12));
  await tick();
  await tick();
  expect(reports()).toEqual([]);
  expect(await history(schedule)).toHaveLength(1);
  expect(summaries()).toMatchObject([{ body: expect.stringMatching(/额度|quota/i) }]);
  await change(schedule, "pause");
  await ok("DELETE", path(schedule));
});

it("keeps a suggestion advisory and stops external delivery when its grant expires", async () => {
  const { draft, confirm, send, reports, history, list, change } = setup();
  const active = await confirm(await draft({ grant_until: new Date(at(13)).toISOString() }));
  send("项目进展：已经找到插画师");
  vi.setSystemTime(at(12));
  await tick();
  expect(await history(active)).toMatchObject([{ suggestion: expect.stringContaining("结束") }]);
  expect(await list()).toMatchObject([{ status: "active" }]);
  expect(reports()).toHaveLength(1);
  vi.setSystemTime(at(19, "16:10"));
  send("项目进展：签订合同");
  vi.setSystemTime(at(19));
  await tick();
  expect(reports()).toHaveLength(1);
  expect((await history(active))[0]?.result).toContain("签订合同");
  const [current] = await list();
  if (!current) throw Error("missing schedule");
  expect(current.status).toBe("active");
  expect((await change(current, "end")).status).toBe("ended");
});

it("blocks automatic activation and publication through legacy schedule parameters", async () => {
  const { room, api, ok, reports, send } = setup();
  const legacy = {
    bot_handle: "doc_helper", target_thread_id: room, title: "Status", instruction: "Summarize",
    cadence_kind: "daily", run_time_local: "17:00", timezone: "Asia/Shanghai",
  };
  for (const enable of [{ activate_immediately: true }, { enabled: true }]) {
    expect((await api("POST", endpoint, { ...legacy, ...enable })).status).toBeGreaterThanOrEqual(400);
  }
  const { schedule } = await ok<{ schedule: Schedule }>("POST", endpoint, legacy);
  const url = endpoint + "/" + schedule.schedule_id;
  send("项目进展：昨天已交稿");
  expect((await api("POST", url + "/test-run", { force_run: true })).status).toBeGreaterThanOrEqual(400);
  expect((await api("PATCH", url, { status: "active" })).status).toBeGreaterThanOrEqual(400);
  vi.setSystemTime(at(12));
  await tick();
  expect(reports()).toEqual([]);
});

it("suspends external delivery when group membership expands but retains private execution", async () => {
  const { draft, confirm, send, summaries, reports, history, list, room, other, register } = setup();
  const schedule = await confirm(await draft());
  const newcomer = register("plan_new_member").actor.actor_id;
  const store = gateway.platformStore;
  store.inboxAction(other, { action: "invite", thread_id: room, members: [newcomer] });
  store.inboxAction(newcomer, { action: "agree", thread_id: room });
  send("项目进展：完成权限检查");
  vi.setSystemTime(at(12));
  await tick();
  expect(await history(schedule)).toMatchObject([{ stage: "attention", result: expect.stringContaining("权限检查") }]);
  expect(summaries()).toHaveLength(1);
  expect(reports()).toHaveLength(0);
  expect(await list()).toMatchObject([{ status: "active", plan: { target: "" } }]);
  vi.setSystemTime(at(19, "16:30"));
  send("项目进展：已交稿");
  vi.setSystemTime(at(19));
  await tick();
  expect(summaries()).toHaveLength(2);
  expect(reports()).toHaveLength(0);
});

it("changes timezone and wall clock without reporting the same source data twice", async () => {
  const { draft, confirm, change, plan, send, reports, summaries, history } = setup();
  const active = await confirm(await draft());
  send("项目进展：交付首页");
  vi.setSystemTime(at(12));
  await tick();
  expect(reports()).toHaveLength(1);
  const revised = await change(active, "draft", {
    request_id: randomUUID(), plan: { ...plan, timezone: "America/New_York", run_time_local: "09:30" },
  });
  const resumed = await confirm(revised);
  expect(resumed.next_run_at).toBe("2026-06-12T13:30:00.000Z");
  vi.setSystemTime(at(12, "21:30"));
  await tick();
  expect((await history(resumed))[0]).toMatchObject({ stage: "empty" });
  expect(reports()).toHaveLength(1);
  expect(summaries()).toHaveLength(1);
  vi.setSystemTime(at(19, "20:00"));
  send("项目进展：修复首页按钮");
  vi.setSystemTime(at(19, "21:30"));
  await tick();
  expect(reports()).toHaveLength(2);
  expect(reports()[1]?.body).toContain("修复首页按钮");
  expect(reports()[1]?.body).not.toContain("交付首页");
});

const unavailable = () => Object.assign(new Error("网络暂时不可用"), { retryable: true });
const afterSlot = async (seconds: number) => {
  vi.setSystemTime(at(12) + seconds * 1000);
  await tick();
};

it.each(["read", "send"])("recovers the %s stage after restart without repeating a successful generation", async stage => {
  const { draft, confirm, send, reports, summaries, history, restart } = setup();
  const active = await confirm(await draft());
  send("项目进展：补齐执行回执");
  const read = vi.spyOn(sources, "readScheduleSource");
  const generate = vi.spyOn(sources, "generateSchedule");
  const publish = vi.spyOn(delivery, "deliverSchedule");
  const fail = () => { throw unavailable(); };
  if (stage === "read") read.mockRejectedValueOnce(unavailable()).mockRejectedValueOnce(unavailable());
  else publish.mockImplementationOnce(fail).mockImplementationOnce(fail);

  await afterSlot(0);
  const [run] = await history(active);
  expect(run).toMatchObject({ stage: "retry_" + stage, attempts: 1 });
  expect(generate).toHaveBeenCalledTimes(stage === "send" ? 1 : 0);
  restart();
  await afterSlot(29);
  expect(await history(active)).toEqual([run]);
  await afterSlot(30);
  await afterSlot(89);
  expect(await history(active)).toMatchObject([{ stage: "retry_" + stage, attempts: 2 }]);
  expect(summaries()).toHaveLength(0);
  expect(reports()).toHaveLength(0);
  await afterSlot(90);
  await tick();
  expect(await history(active)).toMatchObject([{ run_id: run?.run_id, stage: "sent" }]);
  expect(read).toHaveBeenCalledTimes(stage === "read" ? 3 : 1);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(stage === "send" ? 3 : 1);
  expect(reports()).toHaveLength(1);
  expect(summaries()).toHaveLength(1);
});

async function localWriter(owner: string, specialist: boolean) {
  const store = gateway.platformStore;
  const bot = store.createBotActor({
    ownerActorId: owner, displayName: "local", botEngine: "local_oar", oarRuntimeFamily: "codex",
  });
  const { device_id } = store.exchangeRunnerPairCode({ shortCode: store.createRunnerPairIntent({ ownerActorId: owner }).short_code });
  if (!specialist) return { device_id, bot_handle: bot.handle };
  store.openDraftAgent(owner, bot.actor_id);
  store.v55Execution.notePoll(device_id);
  const service = specialistService(store, owner, gateway.cloudLlmDriver, () => true);
  const { assistant } = await service.request({
    action: "save", name: "周报助手", description: "整理进展", confirmed: true, enabled: true,
    methods: [], examples: [], memories: [], references: [], client_id: randomUUID(), engineId: specialistEngine(store, owner).id,
  }) as { assistant: { id: string } };
  return { device_id, bot_handle: "specialist:" + assistant.id };
}

it.each([false, true])("does not release recalled text to a queued device (specialist: %s)", async specialist => {
  const { draft, confirm, history, owner, send, reports } = setup();
  const store = gateway.platformStore;
  const { device_id, bot_handle } = await localWriter(owner, specialist);
  const schedule = await confirm(await draft({ bot_handle, target: "" }));
  vi.setSystemTime(at(12) - 1_000);
  store.v55Execution.notePoll(device_id);
  const message = send("项目进展：已撤回的群资料").message;
  const queued = Promise.withResolvers<string>();
  const enqueue = store.v55Execution.enqueuePrivateTurn.bind(store.v55Execution);
  vi.spyOn(store.v55Execution, "enqueuePrivateTurn").mockImplementationOnce((...args) => {
    const job = enqueue(...args);
    queued.resolve(job.jobId);
    return job;
  });
  const running = afterSlot(0);
  const jobId = await Promise.race([queued.promise, running.then(() => { throw Error("job was skipped"); })]);
  store.retractMessage({ messageId: message.message_id, actorId: owner });
  const claim = store.claimNextRunnerBotJob(device_id, owner, false, true).job;
  if (claim) store.v55Execution.cancel(jobId);
  await running;
  expect(claim?.job_id).toBeUndefined();
  expect(store.getRunnerBotJob(jobId).prompt).toBe("");
  expect(await history(schedule)).toMatchObject([{ result: "" }]);
  expect(reports()).toEqual([]);
});

it("backs off and stops when a specialist's paired device is offline before the source read", async () => {
  const { draft, confirm, history, owner, reports } = setup();
  const { bot_handle } = await localWriter(owner, true);
  const schedule = await confirm(await draft({ bot_handle, target: "" }));
  const read = vi.spyOn(sources, "readScheduleSource");
  for (const seconds of [0, 1, 29]) await afterSlot(seconds);
  expect(await history(schedule)).toMatchObject([{ stage: "retry_read", attempts: 1 }]);
  for (const seconds of [30, 89, 90, 120]) await afterSlot(seconds);
  expect(await history(schedule)).toMatchObject([{ stage: "attention", attempts: 3 }]);
  expect(read.mock.calls).toHaveLength(0);
  expect(reports()).toEqual([]);
});

it("stops after three transient failures and privately notifies once", async () => {
  const { draft, confirm, history, summaries, reports, restart } = setup();
  const active = await confirm(await draft());
  const read = vi.spyOn(sources, "readScheduleSource").mockRejectedValue(unavailable());
  for (const delay of [0, 30, 90]) await afterSlot(delay);
  restart();
  await afterSlot(600);
  expect(read).toHaveBeenCalledTimes(3);
  expect(await history(active)).toMatchObject([{ stage: "attention", attempts: 3 }]);
  expect(summaries()).toMatchObject([{ body: expect.stringContaining("网络暂时不可用") }]);
  expect(reports()).toEqual([]);
});

it.each(["generate", "send"])("does not replay %s when the receipt is uncertain", async stage => {
  const { draft, confirm, history, send, reports, summaries, restart } = setup();
  const active = await confirm(await draft());
  send("项目进展：已校对稿件");
  const generate = vi.spyOn(sources, "generateSchedule");
  const publish = vi.spyOn(delivery, "deliverSchedule");
  const unknown = Object.assign(new Error("回执不明"), { uncertain: true, retryable: true });
  if (stage === "generate") generate.mockRejectedValueOnce(unknown);
  else publish.mockImplementationOnce(() => { throw unknown; });
  await afterSlot(0);
  restart();
  await afterSlot(600);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(stage === "send" ? 1 : 0);
  expect(await history(active)).toMatchObject([{ stage: "uncertain" }]);
  expect(summaries()).toHaveLength(1);
  expect(reports()).toHaveLength(0);
});

it("revoking a queued retry keeps the generated receipt and suppresses delivery after restart", async () => {
  const { draft, confirm, send, change, restart, reports, summaries, history } = setup();
  const active = await confirm(await draft());
  send("项目进展：校验已完成");
  const generate = vi.spyOn(sources, "generateSchedule");
  const publish = vi.spyOn(delivery, "deliverSchedule").mockImplementationOnce(() => { throw unavailable(); });
  await afterSlot(0);
  expect(await history(active)).toMatchObject([{ stage: "retry_send" }]);
  await change(active, "revoke");
  restart();
  await afterSlot(30);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(reports()).toEqual([]);
  expect(summaries()).toHaveLength(1);
  expect(await history(active)).toMatchObject([{ stage: "private", result: expect.stringContaining("校验已完成") }]);
});

it("does not deliver an old match report when feedback arrives before a notice retry", async () => {
  const { owner, peer, api, ok, draft, confirm, restart, history, summaries } = setup();
  gateway.platformStore.notices.settings(owner,{timezone:"Asia/Shanghai"});
  const text = "杭州周六上午网球3.5级，只打单打，水平差0.5以内";
  for (const [alias, token] of [["player_a",undefined],["player_b",peer.session_token]] as const) {
    const preview=await api("POST","botrank",{kind:"preview",text,domain:"sport",role:"buddy"},token);
    const {draftId}=preview.body as {draftId:string};
    expect((await api("POST","botrank",{
      kind:"publish",draftId,summary:text,alias,disclosed:[],confirmed:true,
    },token)).status).toBe(200);
  }
  const { cards }=await ok<{cards:{recommendationId:string}[]}>("POST","botrank",{kind:"list"});
  expect(cards).toHaveLength(1);
  const schedule=await confirm(await draft({source:"matches",target:"",source_id:""}));
  const fail=vi.spyOn(delivery,"notifySchedule").mockImplementation(()=>{throw new Error("offline");});
  vi.setSystemTime(at(12));
  await tick();
  expect(fail).toHaveBeenCalled();
  expect(await history(schedule)).toMatchObject([{stage:"private",result:expect.stringContaining("player_b")}]);
  fail.mockRestore();
  await ok("POST","botrank",{kind:"feedbackSet",recommendationId:cards[0]?.recommendationId,scope:"pause",requestId:randomUUID()});
  restart();
  vi.setSystemTime(at(12,"17:02"));
  await tick();
  expect(summaries()).toEqual([]);
  expect(await history(schedule)).toMatchObject([{stage:"skipped"}]);
  vi.setSystemTime(at(19));
  await tick();
  expect(summaries()).toEqual([]);
});

it("drops a late response after the owner issues an emergency stop", async () => {
  const { draft, confirm, send, history, reports, owner, other } = setup();
  const active = await confirm(await draft());
  send("项目进展：完成登录");
  const original = sources.generateSchedule;
  vi.spyOn(sources, "generateSchedule").mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    gateway.botOrchestrator.emergencyStopAll("stop", other);
    gateway.botOrchestrator.emergencyStopAll("stop", owner);
    return result;
  });
  vi.setSystemTime(at(12));
  await tick();
  await tick();
  expect(reports()).toHaveLength(0);
  expect(await history(active)).toMatchObject([{ stage: "skipped", summary_zh: expect.stringContaining("紧急停止") }]);
});

it("revokes a group's queued report even if the block is lifted before a restarted retry", async () => {
  const { draft, confirm, send, restart, reports, history, owner, other, list } = setup();
  const active = await confirm(await draft());
  send("项目进展：交付测试报告");
  const deliver = vi.spyOn(delivery, "deliverSchedule").mockImplementationOnce(() => { throw unavailable(); });
  await afterSlot(0);
  expect(await history(active)).toMatchObject([{ stage: "retry_send" }]);
  const block = { blocker_actor_id: other, blocked_actor_id: owner };
  gateway.platformStore.governance.blockActor(block);
  expect(await list()).toMatchObject([{ plan: { target: "" } }]);
  gateway.platformStore.governance.unblockActor(block);
  restart();
  await afterSlot(30);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(reports()).toEqual([]);
  expect(await history(active)).toMatchObject([{ stage: "private" }]);
  expect(await list()).toMatchObject([{ plan: { target: "" } }]);
});

it("retains shared reports in a larger group until a member leaves the blocked pair alone", async () => {
  const { register, owner, other, room, draft, confirm, list, send, reports } = setup();
  const store = gateway.platformStore;
  const third = register("plan_guest").actor.actor_id;
  store.inboxAction(owner, { action: "invite", thread_id: room, members: [third] });
  store.inboxAction(third, { action: "agree", thread_id: room });
  await confirm(await draft());
  const block = { blocker_actor_id: owner, blocked_actor_id: other };
  store.governance.blockActor(block);
  expect(await list()).toMatchObject([{ plan: { target: room } }]);
  for (const actorId of [other, third]) store.markThreadRead({ threadId: room, actorId });
  send("项目进展：文稿已完成");
  await afterSlot(0);
  expect(reports()).toHaveLength(1);
  expect(store.getThreadSummaryForActor(room, other)).toMatchObject({ unread_count: 2, unread_alert_count: 0 });
  expect(store.getThreadSummaryForActor(room, third)).toMatchObject({ unread_count: 2, unread_alert_count: 2 });
  store.removeMemberFromThread({ actorId: third, threadId: room, targetHandleOrActorId: third });
  store.governance.unblockActor(block);
  expect(await list()).toMatchObject([{ plan: { target: "" } }]);
});

it("upgrades existing blocks before an unblock, preserving quiet history and revoking old pair grants", async () => {
  const { register, owner, other, draft, confirm, list, send, reports, restart, room: pair } = setup();
  const store = gateway.platformStore;
  await confirm(await draft());
  const third = register("legacy_guest").actor.actor_id;
  const { room } = store.inboxAction(owner, {
    action: "create", title: "Team", members: [other, third], client_thread_id: randomUUID(),
  }) as { room: string };
  for (const actorId of [other, third]) store.inboxAction(actorId, { action: "agree", thread_id: room });
  for (const actorId of [owner, other, third]) store.markThreadRead({ threadId: room, actorId });
  send("项目进展：交付测试报告");
  send("@plan_member before", room);
  vi.setSystemTime(at(12, "08:01"));
  const block = { blocker_actor_id: other, blocked_actor_id: owner };
  const db = store.getDatabaseHandle();
  // Emulate the old service: same governance API, without group hooks or delivery receipts.
  new GovernanceAndSharingService(db).blockActor(block);
  send("@plan_member after", room);

  store.sendMessage({ threadId: room, senderActorId: third, body: "@plan_member from third" });
  expect(await list()).toMatchObject([{ plan: { target: pair } }]);
  db.exec("DROP TABLE im_group_quiet; DELETE FROM platform_meta WHERE meta_key='im_group_quiet_v1'");
  restart();
  expect(await list()).toMatchObject([{ plan: { target: "" } }]);
  gateway.platformStore.governance.unblockActor(block);
  restart();
  const summary = (actor: string) => gateway.platformStore.getThreadSummaryForActor(room, actor);
  expect(summary(other)).toMatchObject({ unread_count: 3, unread_alert_count: 2, unread_mention_count: 2 });
  expect(summary(owner)).toMatchObject({ unread_count: 1, unread_alert_count: 1, unread_mention_count: 0 });
  await afterSlot(0);
  expect(reports()).toEqual([]);
  expect(await list()).toMatchObject([{ plan: { target: "" } }]);
});
