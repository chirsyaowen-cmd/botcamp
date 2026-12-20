import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { prechats } from "../services/api/src/botrank/prechat.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { privacyRequest } from "../services/api/src/privacy.js";

let store: PlatformStore;
afterEach(() => {
  store?.close();
  vi.useRealTimers();
});

const summary = "杭州周六上午网球3.5级，只打单打，水平差0.5以内";
const introduction = { topic: "", willing: true, available: true, prechat: true, autoGroup: false };
const note = "先核实档期，内部代号紫杏不要外传";
const privateText = /紫杏|青石|9700|内部交代/;
const list = { kind: "introductions", op: "list" };

async function pair(autoGroup = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-05-06T10:00:00+08:00"));
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  store.inbox.enable();
  const service = botRankFor(store);
  async function profile(handle: string) {
    const { actor, session_token } = store.registerHumanAccount({
      handle, display_name: handle, password: randomUUID() + "Az!",
    });
    const owner = actor.actor_id;
    const rank = (action: object, agent = false) => service.request(owner, action,
      () => store.resolveActorBySessionToken(session_token)?.actor_id === owner, agent);
    const { draftId } = await rank({ kind: "preview", text: summary, role: "buddy" });
    const { intentId } = await rank({
      kind: "publish", draftId, summary, confirmed: true, disclosed: [], autonomy: "clarify",
      prechat: { topics: ["schedule"], facts: { schedule: "周六上午九点" } },
      privacy: { chat: true, group: autoGroup, project: "青石", ceiling: "最高 9700 元", notes: "内部交代" },
      introduction: { ...introduction, autoGroup },
    });
    if (!intentId) throw Error("Missing tennis listing");
    async function record() {
      const records = (await rank(list)).introductions?.records;
      expect(records).toHaveLength(1);
      if (!records?.[0]) throw Error("Missing introduction");
      return records[0];
    }
    async function chat() {
      const chats = (await rank({ kind: "prechat", op: "list" })).preChats;
      expect(chats).toHaveLength(1);
      if (!chats?.[0]) throw Error("Missing conversation");
      return chats[0];
    }
    async function write(op: "guide" | "say" | "handback", text?: string) {
      const { matchId, version } = await chat();
      const action = { kind: "prechat", op, matchId, version, clientId: randomUUID(), confirmed: true,
        ...(text ? { text } : {}) };
      await rank(action);
      return action;
    }
    async function agree() {
      const { id, revision } = await record();
      await rank({ kind: "introductions", op: "decide", id, revision, choice: "agree", confirmed: true });
    }
    return { owner, intentId, rank, record, chat, write, agree };
  }
  const a = await profile("court_first"), b = await profile("court_second");
  const { cards } = await a.rank({ kind: "list" });
  const { matchId } = await a.record();
  expect(cards).toMatchObject(autoGroup ? [] : [{ matchId, status: "SATISFIED" }]);
  const tick = async () => {
    vi.setSystemTime(Date.now() + 30_000);
    await prechats(store).tick();
  };
  const db = store.getDatabaseHandle();
  function noDuplicateSummary() {
    privacyRequest(store, a.owner, { op: "state" });
    expect(db.prepare("SELECT 1 FROM prechat_messages WHERE match_id=?").all(matchId)).toEqual([]);
    expect(db.prepare("SELECT 1 FROM botrank_negotiations WHERE match_id=?").all(matchId)).toEqual([]);
  }
  return { a, b, tick, matchId, db, noDuplicateSummary };
}

it.each([[false,false],[false,true],[true,false],[true,true]])(
  "routes each participant by delivered human prechat turns (first %s, second %s)", async (first,second) => {
    const { a,b,tick,db,matchId } = await pair();
    await tick();
    const people = [[a, first],[b, second]] as const;
    for (const [user, spoke] of people) {
      await user.write("guide", note);
      const rejected = { kind:"prechat", op:"say", matchId, clientId:randomUUID(), confirmed:true,
        version:(await user.chat()).version, text:"must fail" };
      await expect(user.rank(rejected,true)).rejects.toMatchObject({ httpStatus:403 });
      await expect(user.rank({ ...rejected, version:0 })).rejects.toMatchObject({ httpStatus:409 });
      if (spoke) {
        const sent = await user.write("say","周六球场见。");
        await user.rank(sent); // the original response was lost
        await user.write("handback");
      }
    }
    expect((await a.chat()).messages.filter(m => m.source==="human")).toHaveLength(Number(first)+Number(second));
    await a.agree();
    expect((await b.record()).state).toBe("ask");
    expect(db.prepare("SELECT room FROM im_introduction_rooms").all()).toEqual([]);
    await b.agree();
    const room=(await a.record()).room;
    if (!room) throw Error("Expected one room");
    const check=async (replied:boolean, read=false)=>{
      for(const [user,spoke] of people) {
        const fresh=!spoke && !replied, unread=Number(fresh && !(read && user===a));
        const state=store.inbox.state(user.owner);
        expect(state.settings).toMatchObject([{room,new_match:fresh}]);
        expect(state.unread_new_matches).toBe(unread);
        const view=(await user.rank(list)).introductions;
        expect(view).toMatchObject({records:[{room,newMatch:fresh}], unreadNewMatches:unread});
        expect(Boolean(view?.suggestion)).toBe(!!unread);
        expect(privacyRequest(store,user.owner,{op:"state"})).toMatchObject({groups:fresh?[{room}]:[]});
        expect(JSON.stringify([view, state, await user.rank(list,true)])).not.toMatch(privateText);
      }
    };
    await check(false);
    store.sendMessage({threadId:room,senderActorId:"act_bot_doc_writer",body:"hello"});
    store.markThreadRead({threadId:room,actorId:a.owner});
    await check(false,true);
    const sender=first?b:a, peer=sender===a?b:a;
    store.markThreadRead({threadId:room,actorId:peer.owner});
    const send=()=>store.sendMessage({threadId:room,senderActorId:sender.owner,body:"see you",clientMessageId:"reply"});
    send();
    expect(send().deduplicated).toBe(true);
    await check(true);
    expect(store.getThreadSummaryForActor(room,peer.owner).unread_count).toBe(1);
    expect(store.getThreadSummaryForActor(room,sender.owner).unread_count).toBe(0);
  });

it("uses the scoped prechat transcript before and after joining and fences the next queued reply", async () => {
  const { a, b, tick, matchId, db, noDuplicateSummary } = await pair();
  noDuplicateSummary();
  expect(await a.record()).toMatchObject({ state: "ask", messages: [] });
  await a.write("guide", note);
  await tick();
  const first = await a.chat();
  expect(first).toMatchObject({ matchId, guidance: [note], rounds: 1,
    messages: [{ source: "agent", text: expect.stringContaining("周六上午九点") }] });
  expect((await b.chat()).guidance).toEqual([]);
  const speaker = first.messages[0]?.mine ? a : b;
  await speaker.write("say", "我来确认球场，九点见。");
  expect(db.prepare("SELECT due FROM br_prechats WHERE id=?").get(matchId)?.due).toBeGreaterThan(Date.now());
  async function compare() {
    for (const user of [a, b]) {
      const { messages } = await user.chat();
      expect(messages).toMatchObject([{ source: "agent" }, { mine: user === speaker, source: "human" }]);
      const shared = await user.record();
      expect(shared.messages).toEqual(messages.map(m => ({
        mine: m.mine, agent: m.source === "agent", body: m.text, at: new Date(m.at).toISOString(),
      })));
      expect(JSON.stringify([shared, await user.rank(list, true)])).not.toMatch(privateText);
    }
    expect(JSON.stringify([await b.chat(), db.prepare("SELECT body FROM im_messages").all()])).not.toMatch(privateText);
    noDuplicateSummary();
  }
  await compare();
  await a.agree();
  expect((await b.record()).state).toBe("ask");
  await b.agree();
  const room = (await a.record()).room;
  expect(room).toBeTruthy();
  expect(await b.record()).toMatchObject({ room, state: "grouped" });
  expect((await b.rank({ kind: "list" })).cards).toEqual([]);
  await tick();
  await compare();
  expect(db.prepare("SELECT due FROM br_prechats WHERE id=?").get(matchId)?.due).toBeNull();
});

it("does not start a second conversation when both owners already authorized the group", async () => {
  const { a, b, tick, matchId, db, noDuplicateSummary } = await pair(true);
  expect(await a.record()).toMatchObject({ state: "grouped", messages: [] });
  expect((await b.rank({ kind: "list" })).cards).toEqual([]);
  await tick();
  noDuplicateSummary();
  expect((await b.record()).messages).toEqual([]);
  expect(db.prepare("SELECT 1 FROM br_prechat_messages WHERE session=?").all(matchId)).toEqual([]);
});

it("keeps prechat revoked across stale and fresh edits to the independent group grant", async () => {
  const { a, b, tick, db, noDuplicateSummary } = await pair();
  const before = (await a.rank(list)).introductions?.grants[a.intentId];
  expect(before?.prechat).toBe(true);
  await a.rank({ kind: "prechatGrant", intentId: a.intentId, autonomy: "none", version: 1, confirmed: true });
  const current = (await a.rank(list)).introductions?.grants[a.intentId];
  expect(current?.prechat).toBe(false);
  const update = { kind: "introductions", op: "grant", intentId: a.intentId, confirmed: true };
  await expect(a.rank({ ...update, revision: before?.revision, grant: { ...introduction, autoGroup: true } }))
    .rejects.toMatchObject({ httpStatus: 409 });
  await a.rank({ ...update, revision: current?.revision, grant: { ...introduction, prechat: false, autoGroup: true } });
  expect((await a.rank({ kind: "list" })).intents[0]).toMatchObject({ autonomy: "none", grantVersion: 2 });
  await b.rank({ kind: "list" });
  await tick();
  expect(await b.chat()).toMatchObject({ state: "revoked", messages: [] });
  expect((await b.record()).messages).toEqual([]);
  expect(db.prepare("SELECT chat,auto_group FROM br_privacy WHERE intent=?").get(a.intentId))
    .toMatchObject({ chat: 0, auto_group: 1 });
  noDuplicateSummary();
});
