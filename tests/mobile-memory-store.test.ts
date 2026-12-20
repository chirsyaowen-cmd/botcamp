import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { mergePersonalView, type PersonalEntry, type PersonalMemory, type PersonalView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { CircleHub } from "../services/api/src/circle-hub.js";
import { isPostgres, openPostgres, pgNative } from "../services/api/src/storage/postgres.js";
import { atomic, digest, migrate } from "../services/api/src/botrank/store.js";

const gateways: BotCampApiGateway[] = [];
afterEach(() => {
  for (const gateway of gateways.splice(0)) gateway.close();
  vi.useRealTimers();
});

const denied = expect.objectContaining({ httpStatus: 403 });
const stale = expect.objectContaining({ httpStatus: 409 });
const invalid = expect.objectContaining({ httpStatus: 400 });
const day = 86_400_000;
const note: PersonalEntry = { source: "本人填写", basis: "explicit", scope: "private", days: 2,
  kind: "need", text: "杭州周六上午找网球搭子，3.5级，只打单打" };
const matching = { ...note, scope: "matching" as const };
const ref = (row: PersonalMemory) => ({ id: row.id, version: row.version });
function single(view: PersonalView): PersonalMemory {
  expect(view.items).toHaveLength(1);
  const first = view.items[0];
  if (!first) throw Error("Missing entry");
  return first;
}

function setup() {
  const gateway = new BotCampApiGateway({ deploymentMode: "saas", cleanWorkspaceBootstrap: true,
    autoSeedPlatform: false, allowDevImpersonation: false });
  gateways.push(gateway);
  const store = gateway.platformStore, db = store.getDatabaseHandle(), rank = botRankFor(store);
  const user = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: randomUUID() + "mA!1",
  }).actor.actor_id;
  const owner = user("mem_player"), founder = user("mem_organizer");
  const circle = (name: string) => {
    const { circle } = store.circleHub(founder, { kind: "create", name, description: "约球", confirmed: true,
      policy: { template: "buddy", region: "only", city: "杭州", tags: ["网球"], admission: "open", fields: [],
        rules: "周末运动", kinds: ["buddy"], autoMatch: true, moderate: false } });
    if (!circle) throw Error("Missing circle");
    store.circleHub(owner, { kind: "join", confirmed: true, circleId: circle.id });
    return circle.id;
  };
  const list = (circleId?: string) => rank.personal(owner, { kind: "list", circleId });
  const save = (circleId?: string, ...items: object[]) =>
    rank.personal(owner, { kind: "save", items: items.length ? items : [note], circleId, confirmed: true });
  const replace = (row: PersonalMemory, item: object) =>
    rank.personal(owner, { kind: "replace", ...ref(row), item, confirmed: true, circleId: row.circleId });
  const preview = (row: PersonalMemory, circleId?: string) =>
    rank.request(owner, { kind: "preview", circleId, personalRef: ref(row), text: row.text });
  const publish = (draftId: string, circleId: string) => rank.request(owner, { kind: "publish", draftId,
    confirmed: true, circleId, alias: "小陈", summary: "杭州约网球", disclosed: ["city"] });
  return { owner, founder, store, rank, db, circle, user, list, save, replace, preview, publish };
}

it("isolates identical memories, grants and clear revisions by owner and circle", async () => {
  const { owner, founder, user, circle, rank, list, save, replace, preview, publish } = setup();
  const a = circle("杭州网球东区"), b = circle("杭州网球西区");
  const outsider = user("mem_visitor");
  const personal = single(save());
  const before = save(a), first = single(before), second = single(save(b));
  expect(new Set([personal.id, first.id, second.id]).size).toBe(3);
  expect(single(save(a, { ...matching, text: note.text.replace("3.5", "３．５"), days: 80 }))).toEqual(first);
  expect(rank.personal(founder, { kind: "list", circleId: a }).items).toEqual([]);
  expect(() => rank.personal(outsider, { kind: "save", circleId: a, confirmed: true, items: [note] })).toThrow(denied);
  expect(() => rank.personal(founder, { kind: "delete", circleId: a, confirmed: true, ...ref(first) })).toThrow(stale);
  await expect(preview(first, a)).rejects.toMatchObject({ httpStatus: 403 });
  const granted = single(replace(first, matching));
  await expect(preview(granted)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(preview(granted, b)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(preview(personal, a)).rejects.toMatchObject({ httpStatus: 409 });
  const { draftId } = await preview(granted, a);
  if (!draftId) throw Error("Missing draft");
  const active = await publish(draftId, a);
  expect(active.intents[0]).toMatchObject({ personalBound: true, expiresAt: first.expiresAt });
  const clear = (revision: string) => rank.personal(owner, { kind: "clear", confirmed: true, circleId: a, revision });
  expect(() => clear(before.revision)).toThrow(stale);
  expect(() => clear(list(b).revision)).toThrow(stale);
  expect(clear(list(a).revision).items).toEqual([]);
  expect((await rank.request(owner, { kind: "list", circleId: a })).intents).toEqual([]);
  expect(single(list())).toEqual(personal);
  expect(single(list(b))).toEqual(second);
});

it("deletes stored circle entries and their draft links on departure or removal", async () => {
  const { store, owner, founder, db, circle, save, list, preview } = setup();
  const personal = single(save());
  for (const voluntary of [true, false]) {
    const circleId = circle(voluntary ? "杭州主动离圈" : "杭州圈主移除");
    if (isPostgres(db)) {
      // Two independent PG sessions. Keep a permitted import uncommitted while
      // the other session attempts to leave or remove that same member.
      const url = process.env.BOTCAMP_PG_APP_URL ?? process.env.BOTCAMP_TEST_POSTGRES_URL;
      if (!url) throw Error("Missing isolated PG test database");
      const schema = String(pgNative(db, "SELECT current_schema() AS name").rows[0]?.name);
      const peer = openPostgres({ url, schema, createSchema:false, bootstrap:false });
      try {
        const hub = new CircleHub(peer);
        pgNative(peer, "SET lock_timeout='200ms'");
        atomic(db, () => {
          single(save(circleId, matching));
          const depart = () => voluntary
            ? hub.execute(owner, { kind:"leave", circleId, confirmed:true })
            : hub.execute(founder, { kind:"remove", handle:"mem_player", circleId, confirmed:true });
          expect(depart).toThrow(expect.objectContaining({code:"55P03"}));
        });
        expect(single(list(circleId)).text).toEqual(matching.text);
      } finally { peer.close(); }
    }
    const source = single(save(circleId, matching));
    const { draftId } = await preview(source, circleId);
    if (!draftId) throw Error("Missing draft");
    const memory = () => db.prepare("SELECT id FROM br_personal WHERE owner=? AND id=?").get(owner, source.id);
    const binding = () => db.prepare("SELECT intent FROM br_personal_links WHERE memory=?").get(source.id);
    expect(memory()?.id).toBe(source.id);
    expect(binding()?.intent).toBe(draftId);
    if (voluntary) store.circleHub(owner, { kind: "leave", confirmed: true, circleId });
    else store.circleHub(founder, { kind: "remove", handle: "mem_player", confirmed: true, circleId });
    expect(memory()).toBeUndefined();
    expect(binding()).toBeUndefined();
    expect(db.prepare("SELECT id FROM br_intents WHERE id=?").get(draftId)).toBeUndefined();
    expect(() => list(circleId)).toThrow(denied);
    expect(() => save(circleId)).toThrow(denied);
    if (voluntary) {
      store.circleHub(owner, { kind: "join", confirmed: true, circleId });
      expect(list(circleId).items).toEqual([]);
    }
  }
  expect(single(list())).toEqual(personal);
});

it("revalidates scope on inherited corrections, draft persistence and publishing legacy links", async () => {
  const { owner, db, rank, circle, save, preview, publish, replace } = setup();
  const a = circle("杭州网球晨练"), b = circle("杭州网球晚练");
  const first = single(save(a, matching)), second = single(save(b, matching));
  const active = await preview(first, a), pending = await preview(first, a);
  if (!active.draftId || !pending.draftId) throw Error("Expected two drafts");
  const { intentId } = await publish(active.draftId, a);
  if (!intentId) throw Error("Missing publication");
  // Simulate old, owner-valid links with the wrong circle. No UI can create them.
  const moved = db.prepare(`UPDATE br_personal_links SET memory=?,version=?
    WHERE owner=? AND intent IN (?,?)`).run(second.id, second.version, owner, pending.draftId, intentId);
  expect(Number(moved.changes)).toBe(2);
  await expect(publish(pending.draftId, a)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(publish(intentId, a)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(rank.request(owner, { kind: "preview", circleId: a, previousId: intentId, text: "改为周日" }))
    .rejects.toMatchObject({ httpStatus: 409 });
  expect(db.prepare("SELECT status FROM br_intents WHERE id=?").get(pending.draftId)?.status).toBe("draft");
  // Revoke between the synchronous preflight and the asynchronous draft result.
  const inFlight = preview(first, a);
  replace(first, note);
  await expect(inFlight).rejects.toMatchObject({ httpStatus: 409 });
  expect(db.prepare("SELECT 1 FROM br_personal_links WHERE memory=?").get(first.id)).toBeUndefined();
});

it("rejects unreviewed imports, forged capture authority and sensitive values without partial saves", () => {
  const { list, save, replace } = setup();
  const capture = { origin: "chat", reviewed: true, locator: "c2:m8", observedAt: Date.now() - day, redactions: 1 };
  const candidate = { ...note, source: "手机摘要", capture };
  expect(() => save(undefined, note, { ...candidate, capture: { ...capture, reviewed: false } })).toThrow(denied);
  expect(() => save(undefined, { ...candidate, scope: "matching" })).toThrow(denied);
  for (const patch of [{ origin: "outcome" }, { origin: "preference" }, { locator: "第三方会话原文" },
    { observedAt: Date.now() + day }, { redactions: -1 }]) {
    expect(() => save(undefined, { ...candidate, capture: { ...capture, ...patch } })).toThrow(invalid);
  }
  for (const secret of ["手机 13800000000", "私人底价 350 元", "联系 test@example.invalid", "微信号 ABC123456"]) {
    expect(() => save(undefined, note, { ...candidate, text: secret })).toThrow(invalid);
    expect(() => save(undefined, { ...candidate, source: secret })).toThrow(invalid);
  }
  expect(list().items).toEqual([]);
  const forged = { ...candidate, circleId: "foreign", adoptedId: "not-a-receipt", verified: true,
    evidence: { origin: "outcome", confidence: 1, verified: true }, history: [{ event: "granted" }] };
  const saved = single(save(undefined, forged));
  expect(saved).toMatchObject({ scope: "private", evidence: { origin: "chat", verified: false,
    locator: capture.locator, observedAt: capture.observedAt, redactions: 1 },
    history: [{ event: "created", scope: "private" }] });
  expect(saved.evidence?.confidence).toBeLessThan(1);
  for (const key of ["capture", "circleId", "adoptedId", "verified"]) expect(saved).not.toHaveProperty(key);
  expect(() => replace(saved, { ...candidate, text: "未经核对的外部摘要",
    capture: { ...capture, reviewed: false } })).toThrow(denied);
  expect(single(list())).toEqual(saved);
});

it("links reviewed originals across providers without changing trust, expiry or live authorization", () => {
  const { save, list, replace, circle } = setup();
  const first = { ...note, source:"ChatGPT", capture:{origin:"chat",reviewed:true,locator:"c1:m3"} };
  const next = { ...note, source:"豆包", days:90, capture:{origin:"original",reviewed:true,locator:"p2"} };
  const before = single(save(undefined, first));
  expect(() => save(undefined,next,{...next,text:"请不要保存或分享这条私密需求"})).toThrow(invalid);
  expect(single(list())).toEqual(before);
  const after = single(save(undefined,next));
  expect(after).toMatchObject({id:before.id,version:2,days:2,expiresAt:before.expiresAt,source:first.source,
    evidence:{verified:false,confidence:before.evidence?.confidence,locator:"c1:m3",
      alsoFrom:[{source:"豆包",origin:"original",locator:"p2"}]},
    history:[{event:"created"},{event:"linked"}]});
  expect(single(save(undefined,next,first))).toEqual(after);
  expect(() => replace(before, matching)).toThrow(stale);
  const id = circle("私人活动");
  const batch = single(save(id,first,next,next));
  expect(batch.evidence?.alsoFrom?.map(s=>s.source)).toEqual(["豆包"]);
  expect(save(id,{...next,source:"Claude",days:1}).items).toHaveLength(2);
  expect(single(list())).toEqual(after);
  const granted = single(replace(after,{...matching,source:first.source}));
  expect(save(undefined,{...first,source:"Codex"}).items).toContainEqual(granted);
  expect(list().items).toHaveLength(2);
});

it("keeps unanchored or differently qualified claims independent and discards forged corroboration", () => {
  const {save}=setup();
  const candidate={...note,source:"ChatGPT",capture:{origin:"chat",reviewed:true}};
  const view=save(undefined,candidate,{...candidate,basis:"inferred",source:"豆包"},
    {...candidate,source:"Claude",capture:{origin:"summary",reviewed:true},evidence:{alsoFrom:[{source:"Codex"}]}},
    {...candidate,text:note.text+"，不要双打",source:"Codex"});
  expect(view.items).toHaveLength(4);
  expect(view.items.every(item=>!item.evidence?.alsoFrom)).toBe(true);
});

it("serializes stale writers, never extends expiry on grants and keeps only 16 metadata revisions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { save, list, replace, db } = setup();
  const initial = single(save());
  vi.setSystemTime(Date.now() + day);
  const attempts = await Promise.allSettled([matching, { ...note, text: "想找瑜伽课" }]
    .map(item => Promise.resolve().then(() => replace(initial, item))));
  expect(attempts.map(r => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(attempts[1]).toMatchObject({ reason: { httpStatus: 409 } });
  const granted = single(list());
  expect(granted).toMatchObject({ version: 2, scope: "matching", expiresAt: initial.expiresAt, evidence: initial.evidence });
  expect(granted.history?.at(-1)?.event).toBe("granted");
  vi.setSystemTime(Date.now() + 60_000);
  const revoked = single(replace(granted, note));
  expect(revoked.expiresAt).toBe(initial.expiresAt);
  expect(revoked.history?.at(-1)?.event).toBe("revoked");
  const edited = { ...note, text: "上海周日只打羽毛球", source: "手动更新" };
  expect(() => replace(revoked, { ...edited, scope: "matching" })).toThrow(denied);
  let current = single(replace(revoked, edited));
  expect(current.evidence).toMatchObject({ origin: "edit", verified: false });
  expect(current.history?.at(-1)?.event).toBe("edited");
  expect(current.expiresAt).toBe(Date.now() + 2 * day);
  expect(JSON.stringify(current)).not.toMatch(/杭州|网球|本人填写/);
  const stored = db.prepare("SELECT entry_json FROM br_personal WHERE id=?").get(current.id);
  expect(stored?.entry_json).not.toMatch(/杭州|网球|本人填写/);
  for (let i = 0; i < 18; i++) {
    current = single(replace(current, { ...edited, text: "练习羽毛球第 " + i + " 组" }));
  }
  expect(current.version).toBe(22);
  expect(current.history?.map(h => h.version)).toEqual(Array.from({ length: 16 }, (_, i) => i + 7));
  for (const event of current.history ?? []) expect(Object.keys(event).sort()).toEqual(["at", "event", "scope", "version"]);
  expect(JSON.stringify(current)).not.toContain("第 16 组");
  vi.setSystemTime(current.expiresAt);
  expect(list().items).toEqual([]);
});

it("keeps pre-upgrade entries personal and permits revoking a legacy phone number without re-granting it", async () => {
  const { owner, db, circle, list, replace, preview } = setup();
  const circleId = circle("杭州网球旧数据");
  const old = { ...matching, text: "杭州周末网球，手机 13800000000" };
  const id = randomUUID(), updated = Date.now() - day;
  const fingerprint = digest(old.kind, old.source.normalize("NFKC").toLowerCase(),
    old.text.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase());
  db.prepare(`INSERT INTO br_personal(id,owner,version,updated,expires,entry_json,fingerprint)
    VALUES(?,?,?,?,?,?,?)`).run(id, owner, 4, updated, updated + 2 * day, JSON.stringify(old), fingerprint);
  const legacy = single(list());
  expect(legacy).toMatchObject({ id, version: 4, scope: "matching",
    evidence: { origin: "legacy", observedAt: updated, verified: false }, history: [{ event: "legacy", version: 4 }] });
  expect(list(circleId).items).toEqual([]);
  await expect(preview(legacy, circleId)).rejects.toMatchObject({ httpStatus: 409 });
  const revoked = single(replace(legacy, { ...old, scope: "private" }));
  expect(revoked).toMatchObject({ id, version: 5, scope: "private", expiresAt: legacy.expiresAt });
  expect(revoked.history?.at(-1)?.event).toBe("revoked");
  expect(() => replace(revoked, old)).toThrow(invalid);
  const clean = single(replace(revoked, note));
  expect(JSON.stringify(clean)).not.toContain("13800000000");
  expect(single(replace(clean, matching)).scope).toBe("matching");
});

it("distinguishes a user-restored quote from an edited or unanchored model summary",()=>{
  const {save}=setup();
  const summary={...note,source:"千问"};
  const capture={origin:"summary",reviewed:true};
  const {items}=save(undefined,summary,
    {...summary,text:"杭州周二上午找网球搭子",capture:{...capture,comparison:"edited"}},
    {...summary,text:"杭州周六上午找网球搭子",capture:{...capture,comparison:"exact"}});
  expect(items).toHaveLength(3);
  const restored=items.find(i=>i.evidence?.comparison==="exact");
  expect(restored?.evidence?.spans.length).toBeGreaterThan(0);
  for(const m of items){
    expect(m.evidence?.verified).toBe(false);
    if(m!==restored)expect(m.evidence?.spans).toEqual([]);
    for(const span of m.evidence?.spans??[])expect(m.text.slice(span.start,span.end)).toBe(span.quote);
  }
  expect(()=>save(undefined,{...summary,capture:{...capture,origin:"chat",comparison:"exact"}})).toThrow(invalid);
});

it("keeps a full 300-entry archive in sync with small deltas, atomic quota checks and scope-bound clears", () => {
  const { owner, rank, list, save, circle } = setup();
  const circleId = circle("分页对比");
  const text = "我希望参加网球训练".repeat(65);
  const batch = (start: number) => Array.from({length: 30}, (_, i) => ({ ...note, text: text + (start+i) }));
  let snapshot = list();
  for (let i = 0; i < 10; i++) {
    const items = batch(i*30);
    const added = rank.personal(owner, { kind: "save", confirmed: true, items, ifRevision: snapshot.revision });
    expect(added.items).toHaveLength(30);
    expect(added.delta?.order).toHaveLength(i*30+30);
    snapshot = mergePersonalView(snapshot, added);
  }
  const full = list();
  expect(snapshot.items).toEqual(full.items);
  expect(snapshot.revision).toEqual(full.revision);
  expect(full.items).toHaveLength(300);
  expect(full).not.toHaveProperty("delta");
  const check = { kind: "list", ifRevision: full.revision };
  const unchanged = rank.personal(owner, check);
  expect(JSON.stringify(unchanged).length).toBeLessThan(200);
  expect(mergePersonalView(snapshot, unchanged)).toEqual(full);
  const known = full.items.map(ref);
  const same = rank.personal(owner, { ...check, known });
  expect(same).toEqual(unchanged);
  for (const malformed of [[], [known[0], known[0]], [...known, known[0]], [{ id:"legacy", version:1, text:"不可发送" }], [{id:"x",version:0}]]) {
    expect(() => rank.personal(owner, { ...check, known:malformed })).toThrow(invalid);
  }
  expect(() => rank.personal(owner, { kind:"list", known })).toThrow(invalid);
  expect(rank.personal(owner, { ...check, known:known.slice(1) })).toEqual(full);
  const suggestions = rank.personal(owner, { ...check, kind: "suggestions" });
  expect(suggestions.suggestions).toEqual([]);
  expect(suggestions.items).toHaveLength(0);
  expect(mergePersonalView(full, suggestions)).toEqual({ ...full, suggestions: [] });
  const repeated = rank.personal(owner, { ...check, kind: "save", items: batch(0), confirmed: true });
  expect(repeated.notice).toContain("跳过 30 条");
  expect(repeated.items).toHaveLength(0);
  expect(() => save(undefined, ...batch(271))).toThrow(invalid);
  expect(() => save(circleId)).toThrow(invalid);
  expect(list()).toEqual(full);
  const row = full.items.at(-1);
  if (!row) throw Error("Missing last entry");
  const update = rank.personal(owner, { ...check, kind: "replace", confirmed: true, ...ref(row), item: { ...matching, text: row.text } });
  expect(update.items).toHaveLength(1);
  expect(JSON.stringify(update).length).toBeLessThan(JSON.stringify(full).length / 5);
  snapshot = mergePersonalView(full, update);
  expect(snapshot).toEqual(list());
  const catchUp = rank.personal(owner, { ...check, known });
  expect(catchUp).toEqual(update);
  expect(mergePersonalView(full, catchUp)).toEqual(snapshot);
  expect(() => rank.personal(owner, { ...check, known, kind:"clear", confirmed:true, revision:full.revision })).toThrow(stale);
  expect(() => mergePersonalView(snapshot, update)).toThrow();
  expect(() => mergePersonalView(full, { ...update, items: [] })).toThrow();
  expect(() => mergePersonalView(full, { ...update, items: [...update.items, ...update.items] })).toThrow();
  expect(() => mergePersonalView(full, update, circleId)).toThrow();
  expect(() => mergePersonalView(full, { ...update, items: update.items.map(row => ({ ...row, circleId })) })).toThrow();
  const deleted = rank.personal(owner, { kind: "delete", confirmed: true, ...ref(single(update)), ifRevision: snapshot.revision });
  expect(deleted.items).toEqual([]);
  expect(deleted.delta?.order).toHaveLength(299);
  snapshot = mergePersonalView(snapshot, deleted);
  expect(snapshot).toEqual(list());
  const inside = save(circleId);
  expect(() => rank.personal(owner, { kind: "clear", confirmed: true, revision: full.revision, ifRevision: snapshot.revision })).toThrow(stale);
  const cleared = rank.personal(owner, { kind: "clear", confirmed: true, revision: snapshot.revision, ifRevision: snapshot.revision });
  expect(cleared.delta).toEqual({ base: snapshot.revision, order: [] });
  expect(mergePersonalView(snapshot, cleared)).toEqual(list());
  expect(list(circleId).items).toEqual(inside.items);
});

it("falls back to a fresh archive after edits or expiry and checks membership even for an unchanged revision", () => {
  vi.useFakeTimers({toFake:["Date"]});
  const { owner, store, rank, save, replace, list, circle } = setup();
  const circleId = circle("联合球局");
  const personal = save();
  const group = save(circleId);
  const request = { kind: "list", circleId, ifRevision: group.revision };
  expect(rank.personal(owner, { ...request, ifRevision: personal.revision })).toEqual(list(circleId));
  const changed = replace(single(group), matching);
  const refresh = rank.personal(owner, request);
  expect(refresh).toEqual(changed);
  expect(refresh).not.toHaveProperty("delta");
  expect(() => rank.personal(owner, { kind:"delete", circleId, ...ref(single(group)), confirmed:true,
    ifRevision:changed.revision })).toThrow(stale);
  const current = { ...request, ifRevision: changed.revision };
  expect(rank.personal(owner, current).delta).toEqual({ base:changed.revision });
  vi.setSystemTime(single(changed).expiresAt);
  const gone = rank.personal(owner, { ...current, known:changed.items.map(ref) });
  expect(gone.delta).toEqual({ base:changed.revision, order:[] });
  expect(mergePersonalView(changed, gone, circleId).items).toEqual([]);
  const expired = rank.personal(owner, current);
  expect(expired).toEqual(list(circleId));
  expect(expired.items).toHaveLength(0);
  expect(expired).not.toHaveProperty("delta");
  expect(list().items).toHaveLength(0);
  store.circleHub(owner, {kind:"leave", circleId, confirmed:true});
  expect(() => rank.personal(owner, { ...request, ifRevision: expired.revision })).toThrow(denied);
  expect(() => rank.personal(owner, { ...current, known:changed.items.map(ref) })).toThrow(denied);
});

it("upgrades a populated archive idempotently and replays both JSON indexes in an isolated SQLite restore", () => {
  const { db, save, list, circle } = setup();
  const circleId = circle("回迁测试");
  db.exec("DROP INDEX br_personal_scope; DROP INDEX br_personal_adopted");
  const before = single(save()), scoped = single(save(circleId));
  migrate(db);
  migrate(db);
  expect(single(list())).toEqual(before);
  expect(single(list(circleId))).toEqual(scoped);
  const indexes = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='br_personal'
    AND name IN ('br_personal_scope','br_personal_adopted') ORDER BY name`).all();
  expect(indexes).toHaveLength(2);
  const restored = new DatabaseSync(":memory:");
  try {
    restored.exec("CREATE TABLE br_personal(owner TEXT,entry_json TEXT,updated INTEGER,id TEXT,version INTEGER)");
    for (const index of indexes) restored.exec(String(index.sql));
    restored.prepare("INSERT INTO br_personal VALUES(?,?,?,?,?)").run("owner", JSON.stringify(scoped), scoped.updatedAt, scoped.id, scoped.version);
    const found = restored.prepare(`SELECT id FROM br_personal INDEXED BY br_personal_scope
      WHERE owner=? AND COALESCE(json_extract(entry_json,'$.circleId'),'')=? ORDER BY updated DESC,id`).all("owner", circleId);
    expect(found).toEqual([{ id:scoped.id }]);
    expect(restored.prepare(`SELECT id FROM br_personal INDEXED BY br_personal_adopted
      WHERE owner=? AND json_extract(entry_json,'$.adoptedId') IS NOT NULL`).all("owner")).toEqual([]);
  } finally { restored.close(); }
});
