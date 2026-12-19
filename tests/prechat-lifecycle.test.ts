import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { PrechatGrant, PrechatView, RankView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import * as agent from "../services/api/src/botrank/prechat-agent.js";

let gateway: BotCampApiGateway;
let root: string;
afterEach(() => {
  gateway?.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (root) rmSync(root, { recursive: true, force: true });
});

const grant: PrechatGrant = {
  topics: ["schedule", "scope"], facts: { schedule: "明天", scope: "剪一条短片" },
  alternatives: ["字幕另谈"],
};
const list = { kind: "prechat", op: "list" };
function action(chat: PrechatView, op: "say" | "guide" | "handback", text?: string) {
  return { kind: "prechat", op, matchId: chat.matchId, version: chat.version,
    confirmed: true, clientId: randomUUID(), ...(text ? { text } : {}) };
}

// Dispatch through the authenticated gateway. Only the worker clock is driven manually.
async function pair(authorize = true, natural?: { demand: string; supply: string }) {
  root = mkdtempSync(join(tmpdir(), "prechat-life-"));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const open = () => {
    gateway = new BotCampApiGateway({ deploymentMode: "saas", platformDbPath: join(root, "db.sqlite"),
      autoSeedPlatform: false, cleanWorkspaceBootstrap: true, allowDevImpersonation: false });
    gateway.platformStore.inbox.enable();
  };
  open();
  const restart = (offlineMs = 0) => { gateway.close(); now+=offlineMs; open(); };
  const tick = (ms = 16_000) => {
    now += ms;
    return prechats(gateway.platformStore).tick(now);
  };
  async function publish(handle: string, supply: boolean) {
    const { session_token, actor } = gateway.platformStore.registerHumanAccount({
      handle, display_name: handle, password: randomUUID() + "Az!",
    });
    const id = actor.actor_id;
    async function send(body: object, expected = 200, delegated = false) {
      const result = await gateway.dispatch({ method: "POST",
        path: "/v1/platform/botrank" + (delegated ? "/assistant" : ""),
        headers: { authorization: "Bearer " + session_token, "content-type": "application/json" }, body });
      expect(result.status, JSON.stringify(result.body).slice(0, 360)).toBe(expected);
      return result.body as RankView;
    }
    const summary = (supply ? natural?.supply : natural?.demand) ?? (supply ? "提供短片剪辑服务" : "寻找短片剪辑师");
    const offer = natural ? {} : supply ? { domain: "custom", role: "supply", fields: { skill: "剪辑" } }
      : { domain: "custom", role: "demand", constraints: [{ op: "eq", field: "skill", value: "剪辑" }] };
    const { draftId } = await send({ kind: "preview", text: summary, ...offer });
    const prechat = natural ? { topics: ["budget"], facts: { budget: "1500元" } } : grant;
    const settings = supply || authorize ? { autonomy: "propose", prechat } : { autonomy: "none" };
    const { intentId } = await send({ kind: "publish", draftId, summary, alias: supply ? "云朵" : "山茶",
      disclosed: [], confirmed: true, ...settings });
    if (!intentId) throw Error("Expected an active listing");
    async function view() {
      const { preChats } = await send(list);
      expect(preChats).toHaveLength(1);
      const chat = preChats?.[0];
      if (!chat) throw Error("Missing prechat");
      return chat;
    }
    function notices() {
      const db = gateway.platformStore.getDatabaseHandle();
      return db.prepare(`SELECT m.body FROM im_messages m JOIN im_members u ON m.thread_id=u.thread_id
        WHERE u.actor_id=? AND m.message_kind='text'`).all(id).map(r => String(r.body));
    }
    const update = (version: number, prechat?: PrechatGrant) => ({ kind: "prechatGrant", intentId,
      version, confirmed: true, ...(prechat ? { autonomy: "propose", prechat } : { autonomy: "none" }) });
    return { id, intentId, send, view, notices, update };
  }
  const b = await publish("pc_editor", true), a = await publish("pc_client", false);
  return { a, b, tick, restart };
}

it.each([
  { demand: "寻找法律顾问", supply: "提供餐饮服务", status: "UNKNOWN" },
  { demand: "招聘前端工程师", supply: "求职售后工程师", status: "SATISFIED" },
])("retains a recommendation but never contacts an unrelated candidate for $demand", async listing => {
  const { a, b, tick, restart } = await pair(true, listing);
  const plan = vi.spyOn(agent, "planPrechat");
  for (const user of [a, b, a]) {
    const { cards } = await user.send({ kind: "list" });
    expect(cards).toMatchObject([{ status: listing.status }]);
    expect(cards[0]?.prechatId).toBeUndefined();
  }
  restart();
  await tick();
  for (const user of [a, b]) {
    expect((await user.send(list)).preChats).toEqual([]);
    expect(JSON.stringify(user.notices())).not.toContain("1500");
  }
  expect(plan).not.toHaveBeenCalled();
});

it("can clarify missing details when BotRank has identified a shared skill", async () => {
  const { a, b, tick } = await pair(true, {
    demand: "想找周六有空的剪辑师，一起剪一条短片", supply: "我是视频剪辑师，承接短片剪辑",
  });
  const { cards } = await a.send({ kind: "list" });
  expect(cards).toMatchObject([{ status: "UNKNOWN", prechatId: (await b.view()).matchId }]);
  await tick();
  expect((await b.view()).messages).toMatchObject([{ mine: false, text: expect.stringContaining("1500") }]);
});

it("checks the subject again before processing a pre-existing queued match", async () => {
  const { a, b, tick, restart } = await pair();
  expect(await a.view()).toMatchObject({ state: "open", messages: [] });
  // Simulate a stored custom match from before subject checks. Both owners
  // granted access, but only the role now matches the request.
  gateway.platformStore.getDatabaseHandle().prepare(
    "UPDATE br_intents SET structured=json_remove(structured,'$.facts.skill') WHERE id=?",
  ).run(b.intentId);
  restart();
  const plan = vi.spyOn(agent, "planPrechat");
  await tick();
  expect(plan).not.toHaveBeenCalled();
  for (const user of [a, b]) expect(await user.view()).toMatchObject({ state: "unavailable", messages: [] });
});

it("requires both grants, isolates private guidance and exposes only status to a delegated reader", async () => {
  const { a, b, tick } = await pair(false);
  for (const user of [a, b, a]) {
    const rank = await user.send({ kind: "list" });
    expect(rank.cards).toHaveLength(1);
    expect(rank.cards[0]?.questions ?? []).toEqual([]);
    expect(rank.cards[0]?.prechatId).toBeUndefined();
  }
  await tick();
  for (const user of [a, b]) expect((await user.send(list)).preChats).toEqual([]);
  await a.send(a.update(0, { topics: ["scope"], facts: { scope: "预算 2500 元" } }), 400);
  await a.send(a.update(0, grant), 403, true);
  await a.send(a.update(0, grant));
  const first = await a.view();
  const privateText = "先核实档期，内部代号青石不要外传";
  const note = action(first, "guide", privateText);
  await a.send(note);
  await a.send(note);
  expect(await a.view()).toMatchObject({ rounds: 0, mineHuman: false, guidance: [privateText], messages: [] });
  await tick();
  await tick();
  const mine = await a.view(), peer = await b.view();
  expect(mine.messages).toHaveLength(2);
  expect(mine.messages.every(m => m.source === "agent")).toBe(true);
  expect(mine.messages[0]?.mine).not.toBe(mine.messages[1]?.mine);
  expect(peer.messages).toEqual(mine.messages.map(m => ({ ...m, mine: !m.mine })));
  expect(peer.guidance).toEqual([]);
  expect(JSON.stringify([peer, b.notices(), await b.send({ kind: "list" })])).not.toContain("青石");
  await a.send(list, 403, true);
  const status = await a.send({ kind: "prechat", op: "status", matchId: mine.matchId }, 200, true);
  expect(status.prechatStatus).toMatchObject({ rounds: mine.rounds, version: mine.version });
  expect(JSON.stringify(status)).not.toMatch(/青石|guidance|messages|字幕另谈/);
});

it("commits a takeover once, survives reconnect, and only resumes on the owner's explicit return", async () => {
  const { a, b, tick, restart } = await pair();
  const chat = await a.view();
  const say = action(chat, "say", "初稿可以先看看吗？");
  await a.send(say, 403, true);
  await Promise.all([a.send(say), a.send(say)]);
  await a.send({ ...say, text: "不同的内容" }, 409);
  const sent = await a.view();
  expect(sent.mineHuman).toBe(true);
  expect(sent.messages).toMatchObject([{ text: say.text, mine: true, source: "human" }]);
  expect(await b.view()).toMatchObject({ peerHuman: true, mineHuman: false });
  await tick();
  const reply = await a.view();
  expect(reply.messages.at(-1)).toMatchObject({ source: "agent", mine: false });
  await a.send(action(reply, "say", "请确认剪辑工作范围。"));
  await tick();
  restart();
  const resumed = await a.view();
  expect(resumed.mineHuman).toBe(true);
  expect(resumed.messages.map(m => m.source)).toEqual(["human", "agent", "human", "agent"]);
  expect(b.notices().filter(body => body.includes("已由本人接管"))).toHaveLength(1);
  await a.send(say);
  expect(await a.view()).toEqual(resumed);
  await a.send(action(resumed, "handback"), 403, true);
  await a.send({ ...action(resumed, "handback"), confirmed: false }, 403);
  await a.send(action(resumed, "guide", "你接着聊"), 400);
  await a.send(action(resumed, "guide", "不要交还，这段我自己聊"));
  expect((await a.view()).mineHuman).toBe(true);
  await b.send(action(await b.view(), "say", "这段你接着帮我聊"));
  expect(await a.view()).toMatchObject({ mineHuman: true, peerHuman: true });
  await a.send(action(await a.view(), "guide", "这段你接着帮我聊"));
  expect(await a.view()).toMatchObject({ mineHuman: false, peerHuman: true });
  await tick();
  expect((await b.view()).messages.at(-1)).toMatchObject({ source: "agent", mine: false });
});

it.each(["pause","person","direction","opportunity"] as const)("drops a queued turn across a %s and restore without changing manual access", async scope => {
  const {a,b,tick,restart}=await pair();
  const card=(await a.send({kind:"list"})).cards[0];
  const before=await b.view();
  const {feedbackReceipt}=await a.send({kind:"feedbackSet",scope,recommendationId:card?.recommendationId,requestId:randomUUID()});
  expect(feedbackReceipt?.active).toBe(true);
  expect((await a.send({kind:"list"})).cards).toEqual([]);
  expect((await b.send({kind:"list"})).cards).toHaveLength(1);
  await a.send({kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
  restart();
  const plan=vi.spyOn(agent,"planPrechat");
  await tick();
  await a.send({kind:"list"});
  await tick();
  expect(plan).not.toHaveBeenCalled();
  expect(await a.view()).toMatchObject({state:"open",rounds:0,messages:[]});
  expect(await b.view()).toEqual(before);
  const row=gateway.platformStore.getDatabaseHandle().prepare(
    "SELECT lease,due,json_extract(session_json,'$.due') AS queued FROM br_prechats WHERE id=?").get(before.matchId);
  expect(row).toMatchObject({lease:null,due:null,queued:null});
  expect(b.notices()).toEqual([]);
  await a.send(action(await a.view(),"say","先确认一下档期"));
  await tick();
  expect((await b.view()).messages.map(m=>m.source)).toEqual(["human","agent"]);
  expect((await a.view()).mineHuman).toBe(true);
});

it("does not start an automated session from the other participant's results while suppressed", async()=>{
  const {a,b,tick}=await pair(false);
  const {cards}=await a.send({kind:"list"});
  await a.send({kind:"feedbackSet",scope:"person",recommendationId:cards[0]?.recommendationId,requestId:randomUUID()});
  await a.send(a.update(0,grant));
  await b.send({kind:"list"});
  await tick();
  expect((await b.send(list)).preChats).toEqual([]);
  expect((await a.send(list)).preChats).toEqual([]);
  expect(b.notices()).toEqual([]);
});

it.each(["takeover", "pause", "narrow", "block", "block then unblock", "revoke", "withdraw", "expire",
  "sender feedback", "recipient feedback then restore"])(
  "discards an in-flight agent reply after %s", async change => {
    const { a, b, tick } = await pair();
    await tick();
    const first = await a.view();
    expect(first.messages).toHaveLength(1);
    const [writer, peer] = first.messages[0]?.mine ? [b, a] as const : [a, b] as const;
    const before = await writer.view();
    const block = { blocker_actor_id: peer.id, blocked_actor_id: writer.id };
    const started = Promise.withResolvers<string>(), release = Promise.withResolvers<undefined>();
    const stale = "在途草稿不应送达";
    vi.spyOn(agent, "planPrechat").mockImplementationOnce(async (_store, input) => {
      started.resolve(input.owner);
      await release.promise;
      return { text: stale };
    });
    const work = tick();
    try {
      expect(await Promise.race([started.promise, work])).toBe(writer.id);
      switch (change) {
        case "takeover": await writer.send(action(before, "say", "由我来沟通。")); break;
        case "pause": await peer.send({ kind: "pause", intentId: peer.intentId, confirmed: true }); break;
        case "narrow": await writer.send(writer.update(1, { topics: ["scope"], facts: {} })); break;
        case "sender feedback":
        case "recipient feedback then restore": {
          const party=change==="sender feedback"?writer:peer;
          const {cards}=await party.send({kind:"list"});
          const {feedbackReceipt}=await party.send({kind:"feedbackSet",scope:"pause",
            recommendationId:cards[0]?.recommendationId,requestId:randomUUID()});
          if(change==="recipient feedback then restore")
            await party.send({kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
          break;
        }
        case "block":
        case "block then unblock":
          gateway.platformStore.governance.blockActor(block);
          expect((await writer.send(list)).preChats).toEqual([]);
          if (change === "block then unblock") gateway.platformStore.governance.unblockActor(block);
          break;
        case "revoke": await peer.send(peer.update(1)); break;
        case "withdraw": await writer.send({ kind: "withdraw", intentId: writer.intentId, confirmed: true }); break;
        case "expire": await tick(before.expiresAt - Date.now() + 1); break;
      }
    } finally {
      release.resolve(undefined);
      await work;
    }
    if (change === "block") gateway.platformStore.governance.unblockActor(block);
    const after = await peer.view();
    expect(after.messages.filter(m => m.source === "agent")).toHaveLength(1);
    expect(JSON.stringify([after, peer.notices()])).not.toContain(stale);
    if (change.includes("feedback")) {
      await tick(91_000);
      expect((await peer.view()).messages).toEqual(after.messages);
      expect(after.state).toBe("open");
      await writer.send(action(await writer.view(),"say","我来沟通"));
      expect((await peer.view()).messages.at(-1)).toMatchObject({source:"human",text:"我来沟通"});
    }
    if (change.startsWith("block")) {
      expect(after.state).toBe("unavailable");
      await tick(91_000);
      expect((await peer.view()).messages).toEqual(after.messages);
    }
    if (change === "takeover") expect(after).toMatchObject({ peerHuman: true, mineHuman: false });
    if (change === "revoke") {
      await peer.send(peer.update(1, grant), 409);
      await writer.send(action(await writer.view(), "handback"), 403);
      await tick();
      expect(await peer.view()).toMatchObject({ state: "revoked", messages: before.messages.map(m => ({ mine: !m.mine })) });
    }
  },
);

it.each(["builtin", "controlled"])("limits the %s planner to eight deliveries across concurrent ticks, rediscovery and restart", async mode => {
  const { a, b, tick, restart } = await pair();
  const plan = vi.spyOn(agent, "planPrechat");
  if (mode === "builtin") {
    for (const [user, scope] of [[a, "短片"], [b, "长片"]] as const) {
      await user.send(user.update(1, {
        topics: ["scope"], facts: { scope }, alternatives: ["仅粗剪", "含字幕", "含调色"].map(s => scope + s),
      }));
    }
  } else {
    plan.mockImplementation(async (_store, input) =>
      ({ text: "初步方案，待双方本人确认\n工作范围：第" + (input.history.length + 1) + "版剪辑" }));
  }
  for (let i = 1; i <= 8; i++) {
    await Promise.all([tick(), tick(0)]);
    expect(await a.view()).toMatchObject({ rounds: i, state: i === 8 ? "limit" : "open" });
  }
  const limited = await b.view();
  expect(limited.messages).toHaveLength(8);
  expect(new Set(limited.messages.map(m => m.text)).size).toBe(8);
  expect(limited.messages.every((m, i) => m.source === "agent" && m.mine === (i % 2 === 1))).toBe(true);
  expect(limited.report).toBeTruthy();
  restart();
  await b.send({ kind: "list" });
  await a.send({ kind: "list" });
  await b.send({ kind: "negotiate", matchId: limited.matchId, confirmed: true, action: { op: "open" } }, 403);
  await tick();
  expect(plan).toHaveBeenCalledTimes(8);
  expect(await b.view()).toEqual(limited);
  await b.send(action(limited, "say", "这几种方案我会再看一下。"));
  await b.send(action(await b.view(), "handback"), 403);
  await tick();
  expect((await a.view()).rounds).toBe(8);
  expect(plan).toHaveBeenCalledTimes(8);
});

it("waits silently across a restart, expires without a page read and keeps the underlying intent", async () => {
  const { a, b, tick, restart } = await pair();
  await a.send(action(await a.view(), "say", "能先核对档期吗？"));
  const plan = vi.spyOn(agent, "planPrechat");
  await tick();
  const waiting = await b.view();
  expect(waiting.messages.at(-1)).toMatchObject({ source: "agent", mine: true });
  const pending = action(waiting, "say", "过期不应送达");
  restart();
  await tick(60_000);
  await tick(waiting.expiresAt - Date.now() - 1);
  expect(plan).toHaveBeenCalledTimes(1);
  await tick(2);
  expect(gateway.platformStore.getDatabaseHandle().prepare("SELECT state FROM br_prechats WHERE id=?")
    .get(waiting.matchId)?.state).toBe("expired_unanswered");
  restart();
  await b.send(pending, 409);
  expect(await b.view()).toMatchObject({ state: "expired_unanswered", messages: waiting.messages, rounds: waiting.rounds });
  expect((await a.send({ kind: "list" })).intents.map(i => i.intentId)).toContain(a.intentId);
  expect(plan).toHaveBeenCalledTimes(1);
});

it("stops early on a price gap with no authorized alternatives and privately informs both owners", async () => {
  const { a, b, tick } = await pair();
  await a.send(a.update(1, { topics: ["budget"], facts: { budget: "2000元" } }));
  await b.send(b.update(1, { topics: ["budget"], facts: { budget: "2500元" } }));
  for (let i = 0; i < 4; i++) await tick();
  const stalled = await a.view();
  expect(stalled).toMatchObject({ state: "stalled", rounds: 2 });
  expect(stalled.messages).toHaveLength(2);
  expect(stalled.report).toMatch(/2000.*2500/);
  for (const user of [a, b]) {
    expect(user.notices().some(s=>s.includes("暂无新的可行方案"))).toBe(true);
    expect(user.notices().join(" ")).not.toMatch(/2000|2500/);
    expect((await user.view()).report).toMatch(/2000.*2500/);
  }
  await tick(90_000);
  expect(await a.view()).toEqual(stalled);
  await a.send(a.update(2));
  expect((await b.view()).report).toBeUndefined();
});

it("rolls back a failed takeover notice and retries the exact same client command once", async () => {
  const { a, b } = await pair();
  const initial = await a.view();
  const command = action(initial, "say", "我想直接了解剪辑范围。");
  vi.spyOn(gateway.platformStore, "sendMessage").mockImplementationOnce(() => {
    throw Error("SQLITE_BUSY: database is locked");
  });
  await a.send(command, 409);
  expect(await a.view()).toEqual(initial);
  expect(await b.view()).toMatchObject({ peerHuman: false, messages: [] });
  await a.send(command);
  await a.send(command);
  expect(await b.view()).toMatchObject({ peerHuman: true, messages: [{ source: "human", text: command.text }] });
  expect(b.notices().filter(body => body.includes("已由本人接管"))).toHaveLength(1);
});

it("resolves the inbox main agent before checking pending prechats on cold start",async()=>{
  const {a,b,restart}=await pair();
  const store=gateway.platformStore;
  store.createBotActor({ownerActorId:a.id,displayName:"standby",botEngine:"local_oar",oarRuntimeFamily:"codex",
    a2aCardVisibility:"private"});
  expect(store.projectReviews.main(a.id)?.actor_id).toBe("act_bot_doc_writer");
  restart(16_000);
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(await b.view()).toMatchObject({state:"open",rounds:1,messages:[{source:"agent",mine:false}]});
});
