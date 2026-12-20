import type { DatabaseSync } from "node:sqlite";
import { BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { noticeDefaults } from "../notice-time.js";
import { access, atomic } from "./store.js";
import { active, candidateSlate, savePairs } from "./recommend.js";
import type { BotRankIndex } from "./retrieval.js";
import { prechats } from "./prechat.js";
import { peerConsent } from "./prechat-grant.js";
import { expireSearches } from "./search.js";

const generations = new WeakMap<DatabaseSync, number>();
const day = 86_400_000;

// The catalogue revision is transactional and survives restarts. Its fingerprint
// changes with published details or expiry. Persist unfinished work; a restart
// only needs to compare the current catalogue with this checkpoint.
function queueChanges(db: DatabaseSync, now: number) {
  if (!generations.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS br_search_queue (
      intent TEXT PRIMARY KEY REFERENCES br_intents(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, checked INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS br_search_pending ON br_search_queue(checked,intent)`);
  }
  const revision = Number(db.prepare("SELECT revision FROM botrank_generation WHERE scope='rank:members'").get()?.revision ?? 0);
  if (revision === generations.get(db)) return;
  atomic(db, () => {
    db.prepare(`DELETE FROM br_search_queue WHERE NOT EXISTS (
      SELECT 1 FROM botrank_catalog c WHERE c.scope='rank:members' AND c.id=intent
      AND c.fingerprint=br_search_queue.fingerprint AND c.expires>?)`).run(now);
    // Queue reciprocal roles as well as the new/changed listing. The current
    // owner need not open their list (or even have a browser session).
    const affected = db.prepare(`SELECT DISTINCT c.domain,c.role FROM botrank_catalog c
      LEFT JOIN br_search_queue q ON q.intent=c.id WHERE c.scope='rank:members'
      AND c.expires>? AND q.intent IS NULL`).all(now);
    const wake = db.prepare(`UPDATE br_search_queue SET checked=-1 WHERE intent IN (
      SELECT id FROM botrank_catalog WHERE scope='rank:members' AND domain=? AND role=?)`);
    for (const { domain, role } of affected) {
      wake.run(String(domain), role === "demand" ? "supply" : role === "supply" ? "demand" : "buddy");
    }
    db.prepare(`INSERT OR IGNORE INTO br_search_queue(intent,fingerprint,checked)
      SELECT c.id,c.fingerprint,-1 FROM botrank_catalog c JOIN br_intents i ON c.id=i.id
      WHERE c.scope='rank:members' AND i.scope='members' AND i.status='active' AND i.expires>?`).run(now);
    // A CLI-only user may never have visited the settings screen.
    db.prepare(`INSERT OR IGNORE INTO im_notice_settings(owner,timezone,lead_minutes,brief_time,since)
      SELECT DISTINCT owner,?,CAST(? AS BIGINT),?,CAST(? AS BIGINT)
      FROM br_intents WHERE scope='members' AND status='active' AND expires>?`)
      .run(noticeDefaults.timezone, noticeDefaults.lead_minutes, noticeDefaults.brief_time, now, now);
  });
  generations.set(db, revision);
}

export function sweepSearches(store: PlatformStore, index: BotRankIndex, now: number) {
  const db = store.getDatabaseHandle();
  expireSearches(store, index, now);
  queueChanges(db, now);
  const today = Math.floor(now / day);
  // A bounded batch on each scheduler tick. The day comparison also catches
  // missed change events. No dependency on the interactive list's page size.
  const pending = db.prepare(`SELECT q.intent,i.owner FROM br_search_queue q JOIN br_intents i ON i.id=q.intent
    WHERE q.checked<? AND i.status='active' AND i.expires>? ORDER BY q.checked,q.intent LIMIT 128`).all(today, now);
  const failures:unknown[]=[];
  for (const job of pending) {
    const owner = String(job.owner), id = String(job.intent);
    try { atomic(db, () => {
      const grant = access(db, owner);
      let me;
      try { me = active(db, owner, grant, id); }
      catch (error) {
        if (!(error instanceof BotCampApiError && error.httpStatus === 404)) throw error;
      }
      if (me) {
        const candidates = candidateSlate(db, index, me, grant, now)
          .filter(({ card }) => !card.external && !card.negotiationId);
        savePairs(db, id, grant.scope, candidates);
        const view={intentId:id,intents:[],cards:candidates.map(c=>c.card)};
        if(peerConsent(db,id))prechats(store).discover(owner,view,undefined,now);
        store.notices.matches(owner,view,now);
      }
      db.prepare("UPDATE br_search_queue SET checked=? WHERE intent=?").run(today, id);
    }); } catch (error) {
      // Keep the failed item pending. Do not starve other owners or prevent
      // the scheduler from delivering notices already eligible on this tick.
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Unable to refresh some searches");
}
