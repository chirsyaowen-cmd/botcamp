import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolveMatch } from "./botrank/recommend.js";
import { access, denied, digest, stale, table, unavailable } from "./botrank/store.js";
import { invalid } from "./circle-rules.js";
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
    db.exec(`CREATE TABLE IF NOT EXISTS br_introduction_pause (
      owner TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      paused INTEGER NOT NULL, ends INTEGER, revision INTEGER NOT NULL)`);
    const current = pauseState(db, owner);
    if (current.revision !== input.revision) stale();
    const updated = db.prepare(`INSERT INTO br_introduction_pause(owner,paused,ends,revision)
      VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET paused=excluded.paused,ends=excluded.ends,
        revision=excluded.revision WHERE br_introduction_pause.revision=?`)
      .run(owner, Number(pause), typeof ends === "string" ? Date.parse(ends) : null,
        current.revision + 1, current.revision);
    if (!updated.changes) stale();
    if (pause) db.prepare(`UPDATE br_privacy SET revision=revision+1 WHERE intent IN
      (SELECT id FROM br_intents WHERE owner=? AND status='active')`).run(owner);
    return pauseState(db, owner);
  });
}

function initialize(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS br_group_choices (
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

// Keep all group membership, invitations and assistant selection in SocialInbox.
// A fresh server-generated creation key cannot be preclaimed by a client.
function createRoom(store: PlatformStore, matchId: string, owner: string, peer: string) {
  const db = store.getDatabaseHandle();
  const a = store.getActorById(owner), b = store.getActorById(peer);
  if (!a || !b || a.kind !== "human" || b.kind !== "human") unavailable();
  const title = Array.from(a.display_name).slice(0,16).join("") + " · " +
    Array.from(b.display_name).slice(0,16).join("");
  const result = store.inboxAction(owner, {
    action:"create", title, members:[peer], client_thread_id:randomUUID()
  });
  if (!("room" in result) || !result.room) unavailable();
  const room = result.room;
  // Existing friends have already joined. Others accept only the invitation
  // created inside this transaction, after both people have consented.
  if (db.prepare("SELECT 1 FROM im_invitations WHERE room=? AND sender=? AND recipient=?").get(room,owner,peer))
    store.inboxAction(peer,{action:"agree",thread_id:room});
  store.getThreadSummaryForActor(room,peer);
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
    if (!store.inbox.enabled || pauseState(db,owner).paused || pauseState(db,peer.owner).paused) {
      if (input) denied();
      return {status:"unavailable",version:""};
    }
    const scope = digest(matchId,...[mine.id + ":" + String(self.revision),peer.id + ":" + String(other.revision)].sort());
    const mineNow = choice(db,matchId,owner,scope);
    const version = digest(scope,owner,String(mineNow?.nonce ?? ""));
    const allow = self.auto_group ? "ready" : "agree";
    if (!input) {
      const status = mineNow?.answer === "decline" ? "declined" : mineNow?.answer === allow ? "ready" :
        self.auto_group ? "idle" : "confirm";
      return {status,version};
    }
    if (input.version !== version) stale();
    const answer = input.decision;
    if (typeof answer !== "string" || (answer !== allow && answer !== "decline" && answer !== "withdraw")) denied();
    if (answer === "withdraw" && mineNow?.answer !== allow) denied();
    initialize(db);
    const nonce = randomUUID();
    db.prepare(`INSERT INTO br_group_choices(pair,owner,scope,answer,nonce) VALUES(?,?,?,?,?)
      ON CONFLICT(pair,owner) DO UPDATE SET scope=excluded.scope,answer=excluded.answer,nonce=excluded.nonce`)
      .run(matchId,owner,scope,answer,nonce);
    if (answer === allow &&
        choice(db,matchId,peer.owner,scope)?.answer === (other.auto_group ? "ready" : "agree")) {
      return {status:"joined",version:"",room:createRoom(store,matchId,owner,peer.owner)};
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
    JOIN br_group_choices c ON c.pair=g.pair AND c.owner=m.actor_id
    WHERE NOT EXISTS (SELECT 1 FROM im_messages i JOIN platform_actors a ON a.actor_id=i.sender_actor_id
      WHERE i.thread_id=g.room AND i.message_kind<>'system' AND a.kind='human')
    ORDER BY t.created_at DESC`).all(owner).map(r=>({room:String(r.room),title:String(r.title)}));
}
