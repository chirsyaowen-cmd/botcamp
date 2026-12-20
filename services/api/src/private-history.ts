import type { DatabaseSync } from "node:sqlite";
import { collaborationFor } from "./a2a/v55-projects.js";
import { digest, table } from "./botrank/store.js";
import type { CollaborationRecord } from "./collaboration-records.js";
import type { PlatformStore } from "./platform-store.js";

// Stored separately from the work projection. A link confers no access to a
// record, and is never included in the profile or in work-sharing fingerprints.
export function privateWorkLinks(db: DatabaseSync, owner: string): Map<string, string> {
  if (!table(db, "actor_portfolios")) return new Map();
  const row = db.prepare("SELECT json_extract(data,'$.privateLinks') AS links FROM actor_portfolios WHERE actor=?").get(owner);
  return new Map(row?.links ? JSON.parse(String(row.links)) : []);
}

const duties = new Map([
  ["individual", "由我负责"], ["team", "由团队完成"],
  ["agent", "由助手独立完成"], ["participant", "我参与了这项工作"],
]);

function certificates(store: PlatformStore, owner: string, chatRecords: CollaborationRecord[]) {
  const db = store.getDatabaseHandle();
  if (!table(db, "br_attestations") || !table(db, "botrank_negotiations")) return [];
  const room = table(db, "br_group_rooms") && db.prepare("SELECT room FROM br_group_rooms WHERE pair=?");
  // A signed receipt has its own lifetime. Losing an IM grant removes that
  // path and all attribution from it, not the independently held certificate.
  const rows = db.prepare(`SELECT a.id, a.skill, a.contribution, a.completed, a.issuer, a.match_id,
      json_extract(n.session_json,'$.deliveries[0]') AS first_delivery,
      json_extract(n.session_json,'$.deliveries[1]') AS second_delivery
    FROM br_attestations a JOIN botrank_negotiations n ON n.match_id=a.match_id
    WHERE a.subject=? AND ((n.first_owner=a.subject AND n.second_owner=a.issuer)
      OR (n.second_owner=a.subject AND n.first_owner=a.issuer))
      AND json_extract(n.session_json,'$.state')='completed'
      AND json_extract(n.session_json,'$.receiptHash')=a.receipt`).all(owner);
  const records: CollaborationRecord[] = [];
  for (const row of rows) {
    const date = String(row.completed), peer = String(row.issuer), skill = String(row.skill);
    const role = duties.get(String(row.contribution));
    if (!role || Date.parse(date) !== Math.max(Date.parse(String(row.first_delivery)), Date.parse(String(row.second_delivery))) ||
        store.isBlockedEitherDirection(owner, peer)) continue;
    // Never infer an identity from an alias or a similar title. Only collapse
    // a receipt into one unambiguous item in its own matched conversation.
    const thread = room && room.get(String(row.match_id))?.room;
    const matches = thread ? chatRecords.filter(r => r.chat === thread && r.actorId === peer &&
      [r.title, r.contribution, r.partnerWork].some(s => s.toLowerCase().includes(skill.toLowerCase()))) : [];
    if (matches.length === 1) continue;
    records.push({
      id: digest("credential", owner, String(row.id)), partnerKey: digest("credential-peer", owner, String(row.match_id)),
      partner: "", title: skill, date, contribution: "履约证明 · " + role, partnerWork: "",
    });
  }
  return records;
}

export function historicalCollaborations(store: PlatformStore, owner: string, current: CollaborationRecord[]) {
  const db = store.getDatabaseHandle();
  const rooms = table(db, "v55_rooms") && table(db, "v55_revisions") ? collaborationFor(store).privateHistory(owner) : [];
  const records = [...current, ...rooms, ...certificates(store, owner, current)];
  const links = privateWorkLinks(db, owner);
  return records.map(record => {
    const workId = links.get(record.id);
    return workId ? { ...record, workId } : record;
  });
}
