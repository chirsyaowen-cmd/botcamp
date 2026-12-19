import { suppressionFilter } from "./botrank/recommendation-rules.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolveMatch } from "./botrank/recommend.js";
import { grantDeadline } from "./botrank/search-deadline.js";
import { access, denied, digest, stale, table, unavailable } from "./botrank/store.js";
import { invalid } from "./circle-rules.js";
import { botRankFor } from "./botrank/service.js";
import type { PlatformStore } from "./platform-store.js";
import { isPostgres, pgNative } from "./storage/postgres.js";

type Input = Record<string, unknown>;
type GroupView = {
  status: "idle" | "confirm" | "ready" | "declined" | "joined" | "unavailable";
  version: string;
  room?: string;
};

function pauseState(db: DatabaseSync, owner: string) {
  const row = table(db, "br_introduction_pause") && db.prepare(
    "SELECT paused,ends,revision FROM br_introduction_pause WHERE owner=?").get(owner);
  const paused = !!row && !!row.paused && (row.ends === null || Number(row.ends) > Date.now());
  return {
    paused,
    until: paused && row && row.ends !== null ? new Date(Number(row.ends)).toISOString() : null,
    revision: row ? Number(row.revision) : 0
  };
}

// A pause never withdraws the search itself. Its version invalidates all
// previously queued actions, even if the deadline passes while the app is off.
export function introductionPause(store: PlatformStore, owner: string, input?: Input) {
  const db = store.getDatabaseHandle();
  if (!input) return pauseState(db, owner);
  return store.runAtomicTransaction(() => {
    access(db, owner);
    const pause = input.op === "pauseIntroductions";
    if (input.confirmed !== true || (!pause && input.op !== "resumeIntroductions")) denied();
    const ends = input.until;
    if (ends != null && (!pause || typeof ends !== "string" || !(Date.parse(ends) > Date.now())))
      invalid("请指定未来的恢复时间，或留空等待手动恢复。");
    const service=botRankFor(store).introductions;
    const current=pauseState(db,owner);
    if(current.revision!==input.revision) stale();
    service.changePause(owner,pause,typeof ends==="string"?Date.parse(ends):undefined,current.revision);
    return pauseState(db, owner);
  });
}

export function initializeGroups(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS br_introduction_pause (
      owner TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      paused INTEGER NOT NULL, ends INTEGER, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS br_group_choices (
      pair TEXT NOT NULL REFERENCES br_matches(id) ON DELETE CASCADE,
      owner TEXT NOT NULL, scope TEXT NOT NULL, answer TEXT NOT NULL,
      nonce TEXT NOT NULL, PRIMARY KEY(pair,owner));
    CREATE TABLE IF NOT EXISTS br_group_rooms (
      pair TEXT PRIMARY KEY REFERENCES br_matches(id) ON DELETE CASCADE,
      room TEXT NOT NULL UNIQUE REFERENCES im_threads(thread_id) ON DELETE CASCADE)`);
}

function matchedRoom(db: DatabaseSync, matchId: string) {
  if (!table(db, "br_group_rooms")) return;
  const row = db.prepare("SELECT room FROM br_group_rooms WHERE pair=?").get(matchId);
  return row ? String(row.room) : undefined;
}

// Both the compatibility endpoint and the matching service create the same
// ordinary IM group. The unique key belongs to the pair, never to a caller.
export function createMatchedRoom(store: PlatformStore, matchId: string, owner: string, peer: string, opportunity="legacy:"+matchId) {
  const db=store.getDatabaseHandle();
  const previous=matchedRoom(db,matchId);
  if(previous) return previous;
  const room=owner<peer ? store.inbox.createIntroduction(opportunity,owner,peer)
    : store.inbox.createIntroduction(opportunity,peer,owner);
  db.prepare("INSERT INTO br_group_rooms(pair,room) VALUES(?,?)").run(matchId,room);
  return room;
}

function choice(db: DatabaseSync, pair: string, owner: string, scope: string) {
  if (!table(db, "br_group_choices")) return;
  return db.prepare("SELECT answer,nonce FROM br_group_choices WHERE pair=? AND owner=? AND scope=?")
    .get(pair,owner,scope);
}

// Read projections depend on my decision alone until a room exists. In
// particular a peer declining must be indistinguishable from no response.
export function privacyGroup(store: PlatformStore, owner: string, matchId: string, input?: Input): GroupView {
  const db = store.getDatabaseHandle();
  const check = (): GroupView => {
    if (input) {
      if (input.op !== "group" || input.matchId !== matchId || input.confirmed !== true) denied();
      if (isPostgres(db)) pgNative(db,`SELECT p.intent FROM br_matches m
        JOIN br_privacy p ON p.intent IN (m.a,m.b) WHERE m.id=$1 ORDER BY p.intent FOR UPDATE`, [matchId]);
    }
    const {mine,peer} = resolveMatch(db,owner,access(db,owner),matchId);
    const policy = db.prepare("SELECT auto_group,revision FROM br_privacy WHERE intent=?");
    const self = policy.get(mine.id), other = policy.get(peer.id);
    if (!self || !other) unavailable();
    const room = matchedRoom(db,matchId);
    if (room) {
      if (!db.prepare("SELECT 1 FROM im_members WHERE thread_id=? AND actor_id=?").get(room,owner)) {
        if (input) denied();
        return {status:"unavailable",version:""};
      }
      return {status:"joined",version:"",room};
    }
    if (!store.inbox.enabled || pauseState(db,owner).paused || pauseState(db,peer.owner).paused ||
        Math.min(grantDeadline(db,mine.id),grantDeadline(db,peer.id))<=Date.now()) {
      if (input) denied();
      return {status:"unavailable",version:""};
    }
    // Once a versioned grant participates, legacy "ready" cannot bypass
    // availability, expiry or a withdrawal through the older group endpoint.
    const service=botRankFor(store).introductions;
    if (service.usesGrants(mine.id,peer.id)) return service.groupView(owner,matchId,input);
    const stopped=suppressionFilter(db,owner,Date.now())(peer.owner,mine,matchId);
    const scope = digest(matchId,...[mine.id + ":" + String(self.revision),peer.id + ":" + String(other.revision)].sort());
    const mineNow = choice(db,matchId,owner,scope);
    const version = digest(scope,owner,String(mineNow?.nonce ?? ""));
    const allow = self.auto_group ? "ready" : "agree";
    if (!input) {
      if(stopped && mineNow?.answer!==allow)return {status:"unavailable",version:""};
      const status = mineNow?.answer === "decline" ? "declined" : mineNow?.answer === allow ? "ready" :
        self.auto_group ? "idle" : "confirm";
      return {status,version};
    }
    if (stopped && input.decision===allow)denied();
    if (input.version !== version) stale();
    const answer = input.decision;
    if (typeof answer !== "string" || (answer !== allow && answer !== "decline" && answer !== "withdraw")) denied();
    if (answer === "withdraw" && mineNow?.answer !== allow) denied();
    initializeGroups(db);
    const nonce = randomUUID();
    db.prepare(`INSERT INTO br_group_choices(pair,owner,scope,answer,nonce) VALUES(?,?,?,?,?)
      ON CONFLICT(pair,owner) DO UPDATE SET scope=excluded.scope,answer=excluded.answer,nonce=excluded.nonce`)
      .run(matchId,owner,scope,answer,nonce);
    // A peer's settings must not change the caller's view of their own choice.
    if (answer === allow && !suppressionFilter(db,peer.owner,Date.now())(owner,peer,matchId) &&
        choice(db,matchId,peer.owner,scope)?.answer === (other.auto_group ? "ready" : "agree")) {
      return {status:"joined",version:"",room:createMatchedRoom(store,matchId,owner,peer.owner)};
    }
    return privacyGroup(store,owner,matchId);
  };
  return input ? store.runAtomicTransaction(check) : check();
}

export function matchedGroups(store: PlatformStore, owner: string) {
  const db = store.getDatabaseHandle();
  if (!store.inbox.enabled || !table(db,"br_group_rooms")) return [];
  return db.prepare(`SELECT g.room,t.title FROM br_group_rooms g
    JOIN im_threads t ON t.thread_id=g.room
    JOIN im_members m ON m.thread_id=g.room AND m.actor_id=?
    JOIN im_introduction_rooms i ON i.room=g.room AND m.actor_id IN (i.first_actor,i.second_actor)
    WHERE i.first_human_message IS NULL
    ORDER BY t.created_at DESC`).all(owner).map(r=>({room:String(r.room),title:String(r.title)}));
}
