import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { privacyRequest } from "../services/api/src/privacy.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { prechats } from "../services/api/src/botrank/prechat.js";

let store: PlatformStore;
afterEach(() => store.close());

const privacy = { chat: true, group: false, project: "青石", ceiling: "最高 9700 元", notes: "内部交代" };
const grant = { autonomy: "clarify", prechat: { topics: ["schedule"], facts: { schedule: "周六上午" } } };

async function pair(mixed = false) {
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  store.inbox.enable();
  const service = botRankFor(store);
  async function publish(handle: string, text: string, managed: boolean) {
    const id = store.registerHumanAccount({ handle, display_name: handle, password: randomUUID() }).actor.actor_id;
    const rank = (input: object) => service.request(id, input);
    const { draftId } = await rank({ kind: "preview", text });
    const { intentId } = await rank({ kind: "publish", draftId, summary: text, alias: "旧化名", disclosed: [],
      confirmed: true, ...grant, ...(managed ? { privacy } : {}) });
    if (!intentId) throw Error("Missing published listing");
    const chats = async () => (await rank({ kind: "prechat", op: "list" })).preChats;
    return { id, intentId, rank, chats };
  }
  const a = await publish("privacy_client", "寻找短片剪辑师", true);
  const b = await publish("privacy_editor", "我能提供剪辑，周六可接短片", !mixed);
  return { a, b, tick: () => prechats(store).tick(Date.now() + 30_000) };
}

it("sends only the approved fact and prevents an older privacy client from bypassing takeover", async () => {
  const { a, b, tick } = await pair();
  await tick();
  const chat = (await b.chats())?.[0];
  if (!chat) throw Error("Missing managed conversation");
  expect(chat).toMatchObject({ alias: "privacy_client", rounds: 1,
    messages: [{ source: "agent", mine: false, text: expect.stringContaining("周六上午") }] });
  expect(JSON.stringify(chat)).not.toMatch(/青石|9700|内部交代|旧化名/);
  const matchId = chat.matchId;
  await b.rank({ kind: "prechat", op: "say", matchId, version: chat.version,
    clientId: randomUUID(), text: "我来核对", confirmed: true });
  for (const op of ["ask", "say", "resume"]) {
    expect(() => privacyRequest(store, b.id, { op, matchId, topic: "terms", text: "旧通道",
      clientId: randomUUID(), confirmed: true })).toThrow(/完整预聊/);
  }
  expect(await a.chats()).toMatchObject([{ peerHuman: true, rounds: 1, messages: [{}, { source: "human" }] }]);
});

it.each(["configure", "pauseIntroductions"])("stops a pending send after privacy.%s", async op => {
  const { a, b, tick } = await pair();
  const change = op === "configure" ? { intentId: a.intentId, revision: 1, privacy: { ...privacy, chat: false } }
    : { revision: 0, until: null };
  privacyRequest(store, a.id, { op, confirmed: true, ...change });
  await b.rank({ kind: "list" });
  await tick();
  expect(await b.chats()).toMatchObject([{ state: op === "configure" ? "revoked" : "paused", messages: [] }]);
});

it("updates privacy and prechat in one transaction with both revisions checked", async () => {
  const { a } = await pair();
  const change = { kind: "prechatGrant", intentId: a.intentId, confirmed: true, privacy, ...grant };
  await expect(a.rank({ ...change, version: 1, previousRevision: 1, privacy: { ...privacy, chat: false } })).rejects.toThrow();
  const result = await a.rank({ ...change, version: 1, previousRevision: 1 });
  expect(result.intents[0]?.grantVersion).toBe(2);
  await expect(a.rank({ ...change, version: 2, previousRevision: 1 })).rejects.toThrow();
  await expect(a.rank({ ...change, version: 1, previousRevision: 2 })).rejects.toThrow();
  expect((await a.rank({ kind: "list" })).intents[0]?.grantVersion).toBe(2);
  expect(store.getDatabaseHandle().prepare("SELECT revision,chat FROM br_privacy WHERE intent=?")
    .get(a.intentId)).toMatchObject({ revision: 2, chat: 1 });
});

it("never opens an automatic channel between a legacy alias and a profile listing", async () => {
  const { a, b, tick } = await pair(true);
  for (const user of [a, b]) await user.rank({ kind: "list" });
  await tick();
  for (const user of [a, b]) expect(await user.chats()).toEqual([]);
});
