import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { RegionRelay } from "../services/api/src/a2a/region-relay.js";
import { RegionRevisions } from "../services/api/src/a2a/region-sync.js";
import { openPostgres, pgNative } from "../services/api/src/storage/postgres.js";

// The default workspace suite exercises SQLite. The PG suite runs the same
// scenarios in private schemas. No request can leave this process.
const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
const cleanup: (() => void)[] = [];

function database() {
  const schema = "relay_" + randomUUID().replaceAll("-", "");
  const db = url ? openPostgres({url, schema, createSchema:"exclusive"}) : new DatabaseSync(":memory:");
  cleanup.push(() => {
    try { if (url) pgNative(db, 'DROP SCHEMA "' + schema + '" CASCADE'); }
    finally { db.close(); }
  });
  return db;
}

const clock = Date.UTC(2026, 2, 1, 12);
function pair(concurrency = 2) {
  const db = database(), peer = database(), secret = randomBytes(32).toString("hex");
  const apply = vi.fn();
  const restart = () => new RegionRelay(db, {region:"cn", peerUrl:"https://us.invalid", secret, concurrency}, vi.fn());
  const receiver = new RegionRelay(peer, {region:"us", peerUrl:"https://cn.invalid", secret, concurrency}, apply);
  const send = (request: RequestInit) => Response.json(receiver.handle(JSON.parse(String(request.body))));
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(clock);
  return {db, sender:restart(), restart, send, apply};
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) close();
});

it("persists the peer's retry window only on the blocked head and drains other projects after restart", async () => {
  const {db, sender, restart, send, apply} = pair();
  const id = sender.enqueue({projectId:"busy", n:0});
  const pause = vi.fn(() => new Response(null, {status:429, headers:{"retry-after":"5"}}));
  vi.stubGlobal("fetch", pause);
  await sender.flush();
  expect(pause).toHaveBeenCalledOnce();
  expect(db.prepare("SELECT retry_after FROM region_outbox WHERE id=?").get(id)?.retry_after).toBe(clock + 5000);
  sender.close();
  db.exec("DROP INDEX region_lane_retry");
  const fresh = restart();
  expect(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?")
    .get("region_lane_retry")).toEqual({name:"region_lane_retry"});
  if (url) expect(pgNative(db, `SELECT indexname FROM pg_indexes WHERE schemaname=current_schema()
    AND tablename='region_outbox' AND indexname='region_lane_retry'`).rows).toHaveLength(1);
  for (let n=1; n<40; n++) fresh.enqueue({projectId:"busy", n});
  const other = fresh.enqueue({projectId:"other"});
  vi.stubGlobal("fetch", async (_url:string, req:RequestInit) => send(req));
  vi.setSystemTime(clock + 4999);
  await fresh.flush();
  expect(fresh.status(other)).toBe("delivered");
  expect(fresh.status(id)).toBe("pending");
  expect(fresh.backlog().pending).toBe(40);
  vi.setSystemTime(clock + 5000);
  await fresh.flush();
  expect(fresh.backlog().pending).toBe(0);
  expect(apply.mock.calls.map(([entry]) => entry)).toEqual([{projectId:"other"},
    ...Array.from({length:40}, (_,n) => ({projectId:"busy", n}))]);
});

it("bounds HTTP-date throttling and preserves v1 order even across concurrent cancellations", async () => {
  const {db, sender, send, apply} = pair(1);
  const ids = ["a","b","c"].map(projectId => sender.enqueue({projectId}));
  const overload = () => new Response(null, {status:503,
    headers:{"Retry-After":new Date(clock+3600000).toUTCString()}});
  vi.stubGlobal("fetch", overload);
  await sender.flush();
  expect(db.prepare("SELECT retry_after FROM region_outbox ORDER BY seq LIMIT 1").get()?.retry_after).toBe(clock+60000);
  vi.setSystemTime(clock + 60000);
  const blocked = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => blocked.promise);
  const waiting = sender.flush();
  sender.cancel(ids.slice(0,2));
  blocked.resolve(overload());
  await waiting;
  expect(db.prepare("SELECT payload, retry_after FROM region_outbox WHERE state='rejected'").all())
    .toEqual(Array(2).fill({payload:null, retry_after:0}));
  vi.stubGlobal("fetch", async (_url:string, req:RequestInit) => send(req));
  await sender.flush();
  expect(apply.mock.calls).toEqual([[{projectId:"c"}]]);
  expect(sender.backlog().pending).toBe(0);
});

it("does not reopen failed lanes on an overlapping pump when every slot is still busy", async () => {
  const {sender, send, apply} = pair();
  const failed = sender.enqueue({projectId:"a"});
  sender.enqueue({projectId:"b"});
  sender.enqueue({projectId:"c"});
  const saturated = Promise.withResolvers<boolean>();
  const release = Promise.withResolvers<boolean>();
  let requests=0;
  vi.stubGlobal("fetch", async (_url:string, req:RequestInit) => {
    requests++;
    if (requests===1) return new Response(null, {status:503, headers:{"Retry-After":"n/a"}});
    if (requests===3) saturated.resolve(true);
    await release.promise;
    return send(req);
  });
  const pump = sender.flush();
  await saturated.promise;
  const overlap = sender.flush();
  release.resolve(true);
  await Promise.all([pump, overlap]);
  expect(requests).toBe(3);
  expect(sender.status(failed)).toBe("pending");
  await sender.flush();
  expect(sender.status(failed)).toBe("delivered");
  expect(apply).toHaveBeenCalledTimes(3);
});

it("never batches through a restored retry deadline, without withholding the earlier messages", async () => {
  const {db, sender, send, apply} = pair();
  vi.stubGlobal("fetch", async (_url:string, req:RequestInit) => send(req));
  const chat = (n:number) => ({projectId:"chat", type:"message", n});
  sender.enqueue(chat(0));
  await sender.flush(); // Negotiate batch support.
  sender.enqueue(chat(1));
  const delayed = sender.enqueue(chat(2));
  sender.enqueue(chat(3));
  db.prepare("UPDATE region_outbox SET retry_after=? WHERE id=?").run(clock+5000, delayed);
  await sender.flush();
  expect(apply.mock.calls.map(([msg]) => msg)).toEqual([chat(0),chat(1)]);
  vi.setSystemTime(clock+5000);
  await sender.flush();
  expect(apply.mock.calls.map(([msg]) => msg)).toEqual([chat(0),chat(1),chat(2),chat(3)]);
});

it("paces revision fanout, replays a failed wakeup and advances past retired projects", () => {
  const db = database();
  db.exec(`
    CREATE TABLE region_projects(id TEXT PRIMARY KEY,owner TEXT NOT NULL);
    CREATE TABLE region_outbox(id TEXT PRIMARY KEY,state TEXT NOT NULL);
    CREATE TABLE region_dispatch(event TEXT PRIMARY KEY,project TEXT NOT NULL);
    CREATE TABLE region_suggestions(id TEXT PRIMARY KEY,project TEXT NOT NULL);
    CREATE TABLE region_work_rounds(project_id TEXT PRIMARY KEY,state TEXT NOT NULL);
  `);
  const revisions = new RegionRevisions(db);
  db.exec(`WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<1030)
    INSERT INTO region_projects(id,owner) SELECT CAST(n AS TEXT), CAST(n AS TEXT) FROM series ORDER BY n`);
  db.exec("DELETE FROM region_projects WHERE id='1'");
  expect(() => revisions.notifyOwners(() => { throw Error("interrupted"); })).toThrow(/interrupted/);
  const owners:string[] = [];
  revisions.notifyOwners(id => owners.push(id));
  expect(owners.length).toBe(1023);
  revisions.notifyOwners(id => owners.push(id));
  expect(owners.length).toBe(1029);
  expect(new Set(owners)).toEqual(new Set(Array.from({length:1029}, (_,i) => String(i+2))));
  revisions.notifyOwners(() => { throw Error("Unexpected repeat"); });
});
