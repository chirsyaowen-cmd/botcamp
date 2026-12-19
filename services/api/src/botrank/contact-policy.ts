import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { IntroductionGrant } from "@botcamp/contracts";
import { digest, stale, type IntentRow } from "./store.js";
import { grantDeadline } from "./search-deadline.js";
import { canonicalJson } from "../a2a/a2a-schema.js";

export function initContactPolicy(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS br_contact_epochs(
    owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
    intent TEXT NOT NULL, nonce TEXT NOT NULL, PRIMARY KEY(owner,intent))`);
}

// The resumption worker removes this row only after taking responsibility
// for fresh selection. A timed-out pause is never permission to flush a queue.
export function isPaused(db:DatabaseSync, owner:string):boolean {
  return !!db.prepare("SELECT 1 FROM br_introduction_pause WHERE owner=? AND paused=1").get(owner);
}

function grantFor(db:DatabaseSync, intent:IntentRow):IntroductionGrant|undefined {
  const row=db.prepare("SELECT owner,version,fingerprint,policy FROM br_intro_grants WHERE intent=?").get(intent.id);
  if(!row)return;
  if(row.owner!==intent.owner || row.version!==intent.version || row.fingerprint!==intent.fingerprint)stale();
  return JSON.parse(String(row.policy)) as IntroductionGrant;
}

function permitted(grant:IntroductionGrant) {
  return grant.prechat===true && grant.willing===true && grant.available===true;
}

export function grantedPrechat(db:DatabaseSync, intent:IntentRow):boolean|undefined {
  if (grantDeadline(db,intent.id)<=Date.now()) return false;
  const grant=grantFor(db,intent);
  return grant && permitted(grant);
}

export function contactAllowed(db:DatabaseSync, mine:IntentRow, peer:IntentRow, channel:"standard"|"peer-prechat"="standard"):boolean {
  if(isPaused(db,mine.owner) || isPaused(db,peer.owner))return false;
  if(Math.min(grantDeadline(db,mine.id),grantDeadline(db,peer.id))<=Date.now())return false;
  const a=grantFor(db,mine),b=grantFor(db,peer);
  // Only the scoped prechat worker can request this channel. Availability
  // for a live meeting is independent from permission to ask asynchronously.
  if (channel==="peer-prechat") return !!(a?.prechat && b?.prechat && a.willing && b.willing && !a.autoGroup && !b.autoGroup);
  if(!a && !b)return true;
  return !!(a && b && a.topic===b.topic && permitted(a) && permitted(b));
}

// A missing-field request has no negotiation version. Bind it to the current
// generation of BOTH parties without exposing owner IDs or private policy.
export function contactToken(db:DatabaseSync, matchId:string, owner:string, peer:string) {
  const epochs=db.prepare(`SELECT e.nonce FROM br_contact_epochs e JOIN br_matches m ON m.id=?
    WHERE e.owner IN (?,?) AND e.intent IN ('',m.a,m.b) ORDER BY e.owner,e.intent`).all(matchId,owner,peer);
  return epochs.length ? digest(matchId,owner,...epochs.map(row=>String(row.nonce))) : undefined;
}

export { takenOver } from "./negotiation.js";

// Called in the same transaction as a pause. Invalidate pending versions,
// including pinned mobile grants, without erasing sent turns or takeover.
export function invalidateContactQueue(db:DatabaseSync, owner:string, intent="") {
  db.prepare(`INSERT INTO br_contact_epochs(owner,intent,nonce) VALUES(?,?,?)
    ON CONFLICT(owner,intent) DO UPDATE SET nonce=excluded.nonce`).run(owner,intent,randomUUID());
  const open=db.prepare(`SELECT match_id,negotiation_id,version,session_json FROM botrank_negotiations
    WHERE (first_owner=? OR second_owner=?) AND json_extract(session_json,'$.state')='open'
      AND (?='' OR match_id IN (SELECT id FROM br_matches WHERE a=? OR b=?))`).all(owner,owner,intent,intent,intent);
  for(const row of open){
    const session=JSON.parse(String(row.session_json)) as {version:number};
    session.version++;
    const changed=db.prepare(`UPDATE botrank_negotiations SET version=?,session_json=?
      WHERE match_id=? AND version=?`).run(session.version,canonicalJson(session),String(row.match_id),Number(row.version));
    if(changed.changes!==1)stale();
    // A fresh read of the version must not re-arm old delegated alternatives.
    for(const policy of db.prepare(`SELECT actor_id,policy_json FROM botrank_private_policies
      WHERE negotiation_id=?`).all(String(row.negotiation_id))){
      const {alternatives,...limits}=JSON.parse(String(policy.policy_json));
      if(alternatives)db.prepare(`UPDATE botrank_private_policies SET policy_json=?
        WHERE negotiation_id=? AND actor_id=?`).run(canonicalJson(limits),String(row.negotiation_id),String(policy.actor_id));
    }
  }
}
