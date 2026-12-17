import { once } from "node:events";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  briefingMinute,
  dueReminders,
  newTiming,
  observeStart,
  timingTurn,
} from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const agent = "act_bot_doc_writer";
let root: string;
let api: BotCampApiGateway;
function at(iso: string) {
  vi.setSystemTime(new Date(iso));
}
function restart() {
  api?.close();
  api = new BotCampApiGateway({
    platformDbPath: join(root, "timing.sqlite"),
    deploymentMode: "private",
    allowDevImpersonation: false,
    defaultBrowserPrincipalId: null,
    autoSeedPlatform: false,
    cleanWorkspaceBootstrap: false,
  });
}
function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-06-17T00:00Z");
  root = mkdtempSync(join(tmpdir(), "private-clock-"));
  restart();
}
afterEach(() => {
  vi.useRealTimers();
  api?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});
function register(handle: string, zone = "Asia/Shanghai") {
  const store = api.platformStore;
  const user = store.registerHumanAccount({ handle, display_name: handle, password: "LocalTest!2026" });
  const owner = user.actor.actor_id;
  store.notices.settings(owner, { timezone: zone });
  const token = user.session_token;
  const bot = store.getActorById(agent);
  if (!bot) throw Error("Missing bot");
  const botHandle = bot.handle;
  const room = store.createOrGetDirectThread(owner, botHandle).thread.thread_id;
  async function post(body: string, id: string = randomUUID(), main = agent, status = 200) {
    const result = await api.dispatch({
      method: "POST",
      path: "/v1/platform/im/main-agent/turn",
      headers: { authorization: "Bearer " + token },
      body: { main_id: main, client_message_id: id, body },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    return result.body as { message_id: string; body: string };
  }
  function inbox() {
    return api.platformStore
      .listThreadMessages({ threadId: room, viewerActorId: owner })
      .messages.filter((m) => m.message_id.startsWith("msg_notice_"));
  }
  function progress(title: string) {
    const current = api.platformStore;
    const threadId = current.createOrGetDirectThread(owner, botHandle, {
      clientThreadId: randomUUID(),
      title,
    }).thread.thread_id;
    return current.createWorkspaceTask({
      threadId,
      title,
      requestedByActorId: owner,
      assignedBotActorId: agent,
      goal: title,
      status: "delivered",
    });
  }
  return { owner, post, room, inbox, progress, token };
}
const tick = () => api.tickDueBotSchedules(Date.now());

it("sends only current plans to the owner after restarts, retries and concurrent checks", async () => {
  setup();
  const a = register("alice"),
    b = register("bobby");
  const id = randomUUID();
  const event = await a.post("今天上午10点开会", id);
  expect(event.body).toContain("09:45");
  expect(await a.post("今天上午10点开会", id)).toEqual(event);
  expect((await a.post("以后开会提前半小时提醒我")).body).toContain("09:30");
  await a.post("这次提前一小时");
  await a.post("后天交方案");
  await b.post("今天10点开会");
  await b.post("这场会议取消了");
  await b.post("今天下午2点开会");
  await b.post("会议改到明天上午10点");
  await b.post("后天交方案");
  await b.post("已经发了");
  at("2026-06-17T00:59Z");
  await tick();
  expect(a.inbox()).toEqual([]);
  at("2026-06-17T01:00Z");
  const db = api.platformStore.getDatabaseHandle();
  db.exec("CREATE TRIGGER retry BEFORE INSERT ON im_notice_delivery BEGIN SELECT RAISE(ABORT,'fail'); END");
  await expect(tick()).rejects.toThrow("fail");
  expect(a.inbox()).toEqual([]);
  db.exec("DROP TRIGGER retry");
  restart();
  at("2026-06-17T01:03Z");
  await Promise.all([tick(), tick()]);
  expect(a.inbox()).toMatchObject([
    { thread_id: a.room, created_at: "2026-06-17T01:03:00.000Z", body: expect.stringContaining("10:00") },
  ]);
  expect(b.inbox()).toEqual([]);
  at("2026-06-17T01:45Z");
  await tick();
  expect(a.inbox()).toHaveLength(1);
  expect((await a.post("明天10点开会")).body).toContain("09:30");
  at("2026-06-18T01:30Z");
  await tick();
  expect(a.inbox()).toHaveLength(2);
  expect(b.inbox()).toEqual([]);
  at("2026-06-18T01:45Z");
  await tick();
  expect(b.inbox()).toMatchObject([{ thread_id: b.room, body: expect.stringContaining("10:00") }]);
  at("2026-06-18T10:00Z");
  await tick();
  expect(a.inbox().at(-1)?.body).toContain("已经完成了吗");
  expect(b.inbox()).toHaveLength(1);
  expect(() => api.platformStore.listThreadMessages({ threadId: a.room, viewerActorId: b.owner })).toThrow();
});

it("combines only new deliveries per local date, including when a client is offline", async () => {
  setup();
  const a = register("alice", "America/Los_Angeles"),
    b = register("bobby");
  await a.post("以后每天18点再发简报");
  await b.post("我通常10点开始工作");
  a.progress("方案甲");
  a.progress("新脚本");
  b.progress("隔离项");
  at("2026-06-17T00:59Z");
  await tick();
  expect(a.inbox()).toEqual([]);
  at("2026-06-17T01:00Z");
  await tick();
  expect(a.inbox()).toMatchObject([
    {
      created_at: "2026-06-17T01:00:00.000Z",
      notice: {
        date: "2026-06-16",
        links: expect.arrayContaining([
          expect.objectContaining({ label: expect.stringContaining("方案甲") }),
          expect.objectContaining({ label: expect.stringContaining("新脚本") }),
        ]),
      },
    },
  ]);
  expect(b.inbox()).toEqual([]);
  a.progress("留到明天");
  expect((await a.post("每天19点发简报")).body).toContain("今天已发过");
  restart();
  at("2026-06-17T02:00Z");
  await tick();
  expect(a.inbox()).toHaveLength(1);
  expect(b.inbox()[0]?.notice?.links[0]?.label).toContain("隔离项");
  at("2026-06-18T02:00Z");
  await tick();
  expect(a.inbox()).toHaveLength(2);
  expect(
    a
      .inbox()[1]
      ?.notice?.links.map((l) => l.label)
      .join(),
  ).toContain("留到明天");
  expect(
    a
      .inbox()[1]
      ?.notice?.links.map((l) => l.label)
      .join(),
  ).not.toMatch(/方案甲|新脚本|隔离项/);
  at("2026-06-19T02:00Z");
  await tick();
  expect(a.inbox()).toHaveLength(2);
  expect(b.inbox()).toHaveLength(1);
});

it("revalidates sender, source, task access and current main before delivery", async () => {
  setup();
  const a = register("alice"),
    b = register("bobby");
  await a.post("查看提醒安排", randomUUID(), b.owner, 403);
  const event = await a.post("今天10点开会");
  const task = a.progress("撤权");
  const db = api.platformStore.getDatabaseHandle();
  db.prepare("UPDATE im_messages SET retracted_at=? WHERE message_id=?").run(
    new Date().toISOString(),
    event.message_id,
  );
  db.prepare("DELETE FROM im_members WHERE actor_id=? AND thread_id=?").run(a.owner, task.thread_id);
  await b.post("今天10点开会");
  db.prepare("DELETE FROM im_members WHERE actor_id=? AND thread_id=?").run(agent, b.room);
  at("2026-06-17T01:45Z");
  await tick();
  expect(a.inbox()).toEqual([]);
  expect(b.inbox()).toEqual([]);
  await a.post("今天11点开会");
  at("2026-06-17T03:01Z");
  await tick();
  expect(a.inbox()).toEqual([]);
});

it("respects local calendar days over DST, work patterns, explicit times and reset", () => {
  const s = newTiming("America/New_York");
  for (const iso of ["2026-03-03T15:00Z", "2026-03-04T14:50Z", "2026-03-05T15:05Z"])
    observeStart(s, Date.parse(iso));
  expect(briefingMinute(s, "2026-03-07")).toBe(600);
  const turn = (text: string) => timingTurn(s, text, Date.parse("2026-03-07T12:00Z"), randomUUID());
  turn("明天10点交方案");
  expect(dueReminders(s, Date.parse("2026-03-07T14:59Z"))).toHaveLength(0);
  expect(dueReminders(s, Date.parse("2026-03-07T15:00Z"))).toHaveLength(1);
  turn("以后每天11点发简报");
  turn("今天12点发简报");
  expect(briefingMinute(s, "2026-03-07")).toBe(720);
  expect(briefingMinute(s, "2026-03-08")).toBe(660);
  expect(turn("明天凌晨2点开会")).toContain("不存在");
  expect(turn("今天10点开会，9点20分提醒我")).toContain("09:20");
  expect(turn("以后开会提前半小时提醒我")).toContain("09:20");
  expect(turn("如果以后开会提前一小时提醒我")).toBeUndefined();
  expect(turn("今天10点开会，9点20分提醒我")).toContain("09:20");
  expect(s.items).toHaveLength(2);
  expect(turn("恢复智能安排")).toContain("09:20");
  expect(briefingMinute(s, "2026-03-09")).toBe(600);
});

it("uses only the owner's current private habits and preserves the time of a rescheduled event", async () => {
  setup();
  const a = register("alice"),
    b = register("bobby");
  const memory = async (body: unknown) => {
    const res = await api.dispatch({
      method: "POST",
      path: "/v1/platform/personal-agent",
      headers: { authorization: "Bearer " + a.token },
      body,
    });
    expect(res.status).toBe(200);
    return res.body as { items: { id: string; version: number }[] };
  };
  const item = { scope: "private", kind: "preference", basis: "explicit", source: "本人填写", days: 30 };
  const result = await memory({
    kind: "save",
    items: [
      { ...item, text: "我平时开会提前40分钟提醒我" },
      { ...item, text: "我通常十点开始工作" },
    ],
    confirmed: true,
  });
  expect((await a.post("今天10点开会")).body).toContain("09:20");
  expect((await a.post("今天开会改到下午三点")).body).toContain("14:20");
  expect((await a.post("查看提醒安排")).body).toContain("每日简报 10:00");
  expect((await b.post("今天10点开会")).body).toContain("09:45");
  for (const { id, version } of result.items) await memory({ kind: "delete", id, version, confirmed: true });
  expect((await a.post("查看提醒安排")).body).toContain("14:45");
  expect((await a.post("查看提醒安排")).body).toContain("每日简报 09:00");
  await a.post("这次会议提前一小时提醒我");
  expect((await memory({ kind: "list" })).items).toEqual([]);
  at("2026-06-17T06:00Z");
  await tick();
  expect(a.inbox()).toHaveLength(1);
  expect(a.inbox()[0]?.body).toContain("15:00");
});

it("handles midnight, punctual alerts, scoped overrides and late reconnection", () => {
  const s = newTiming();
  const turn = (text: string) => timingTurn(s, text, Date.parse("2026-06-17T12:00Z"), randomUUID());
  expect(turn("明天凌晨0点10分开会")).toContain("06-17 23:55");
  expect(turn("以后开会提前半小时提醒我")).toContain("06-17 23:40");
  expect(turn("这次准时提醒我")).toContain("06-18 00:10");
  expect(turn("周五10点开会")).toContain("09:30");
  expect(turn("他明天上午10点开会")).toBeUndefined();
  expect(turn("取消合作意图")).toBeUndefined();
  expect(dueReminders(s, Date.parse("2026-06-17T15:55Z"))).toEqual([]);
  expect(dueReminders(s, Date.parse("2026-06-17T16:10:12Z"))).toHaveLength(1);
  expect(dueReminders(s, Date.parse("2026-06-17T16:11:00Z"))).toEqual([]);
});

it("binds the same exact turn across the API, CLI and delegated MCP, including revocation", async () => {
  setup();
  const a = register("alice");
  const server = api.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing address");
    const apiUrl = "http://127.0.0.1:" + address.port;
    const turn = { main_id: agent, client_message_id: randomUUID(), body: "以后开会提前半小时提醒我" };
    const bridge = new LocalReverseMcpBridge({
      apiUrl,
      collaboration: {
        sessionToken: a.token,
        projectIds: [],
        personal: { mainTurn: turn },
      },
    });
    const tool = (args: object) =>
      bridge.handleMcpJsonRpcMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "personal.main_turn", arguments: args },
      });
    const reply = await a.post(turn.body, turn.client_message_id);
    expect(
      await runCollabCli(["main", "--api-url", apiUrl, "--token", a.token, "--json", JSON.stringify(turn)]),
    ).toMatchObject({ ok: true, data: reply });
    expect(await tool({})).toMatchObject({ result: { structuredContent: reply } });
    expect(await tool({ body: "恢复智能安排" })).toHaveProperty("error");
    expect((await a.post("今天10点开会")).body).toContain("09:30");
    await api.dispatch({
      method: "POST",
      path: "/v1/platform/auth/logout",
      headers: { authorization: "Bearer " + a.token },
      body: {},
    });
    expect(await tool({})).toHaveProperty("error");
  } finally {
    server.close();
  }
});

it("keeps exact local alert times through a restart and ignores unrelated speakers", async () => {
  setup();
  const a = register("alice");
  await a.post("以后开会提前一个小时提醒我");
  expect((await a.post("明天上午10点开会，9点20分提醒我")).body).toContain("09:20");
  expect((await a.post("后天上午10点开会")).body).toContain("09:00");
  await a.post("今天9点提醒我交方案");
  restart();
  at("2026-06-17T00:59Z");
  await tick();
  expect(a.inbox()).toHaveLength(0);
  at("2026-06-17T01:00:13Z");
  await tick();
  expect(a.inbox()[0]?.notice?.time).toBe("09:00");
  at("2026-06-18T01:00Z");
  await tick();
  expect(a.inbox()).toHaveLength(1);
  at("2026-06-18T01:20Z");
  await tick();
  expect(a.inbox()[1]?.notice?.time).toBe("09:20");
  for (const text of [
    "明天10点陈默开会",
    "今天十点他要开会",
    "如果明天开会",
    "他说以后开会提前一小时提醒我",
  ]) {
    expect(timingTurn(newTiming(), text, Date.now(), "quoted")).toBeUndefined();
  }
});

it("learns a local start from separate days, accepts one brief exception and preserves other settings", async () => {
  setup();
  const a = register("alice");
  for (const day of [17, 18, 19]) {
    at("2026-06-" + day + "T02:15Z");
    await a.post("查看提醒安排");
    at("2026-06-" + day + "T04:10Z");
    await a.post("查看提醒安排");
  }
  expect(api.platformStore.notices.current(a.owner).brief_time).toBe("10:15");
  await a.post("以后开会提前半小时提醒我");
  await a.post("明天9点发简报");
  a.progress("晨间进展");
  at("2026-06-20T01:00Z");
  await tick();
  expect(a.inbox()[0]?.notice?.time).toBe("09:00");
  a.progress("新任务");
  at("2026-06-21T01:00Z");
  await tick();
  expect(a.inbox()).toHaveLength(1);
  at("2026-06-21T02:15Z");
  await tick();
  expect(a.inbox()[1]?.notice?.time).toBe("10:15");
  expect(api.platformStore.notices.settings(a.owner, { brief_time: "11:00" })).toMatchObject({
    lead_minutes: 30,
    brief_time: "11:00",
  });
});
