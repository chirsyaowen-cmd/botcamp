import type { DatabaseSync } from "node:sqlite";
import { previewCapabilities, type MemorySuggestion } from "@botcamp/contracts";
import { rankContext } from "../storage/pg-runtime.js";
import { DAY } from "./reputation.js";
import { access, atomic, digest, table, type Access } from "./store.js";

const roles = new Map([
  ["individual", "由我负责"], ["team", "由团队完成"],
  ["agent", "由助手独立完成"], ["participant", "我参与了这项工作"],
]);
const interests = new Map([
  ["trade:demand", "采购与寻源"], ["trade:supply", "供货合作"],
  ["talent:demand", "招聘人才"], ["talent:supply", "求职机会"],
  ["investment:demand", "融资机会"], ["investment:supply", "投资项目"],
  ["sport:buddy", "运动搭子"], ["agent:demand", "委托助手执行任务"],
  ["agent:supply", "提供助手服务"],
]);

// Only project participation is established by the joint approval. Do not import
// room messages, artifact content, commercial terms or private strategies.
function projects(db: DatabaseSync, owner: string, grant: Access, now: number, limit: number): MemorySuggestion[] {
  if (!table(db, "v55_rooms") || !table(db, "v55_revisions")) return [];
  const rows = db.prepare(`SELECT r.id, v.version, v.digest,
      json_extract(r.state,'$.deliveredAt') AS delivered,
      json_extract(r.state,'$.approved') AS approvals
    FROM v55_rooms r JOIN v55_revisions v ON v.room_id=r.id
      AND CAST(v.version AS TEXT)=CAST(json_extract(r.state,'$.version') AS TEXT)
    WHERE (r.host=? OR r.guest=?) AND r.phase='delivered'
      AND json_extract(r.state,'$.phase')='delivered'
      AND COALESCE(json_extract(r.state,'$.circleId'),'')=?
      AND json_extract(r.state,'$.deliveredAt')>?
      AND v.digest=json_extract(v.body,'$.hash')
      AND NOT EXISTS (SELECT 1 FROM v55_revisions n WHERE n.room_id=r.id AND n.version>v.version)
    ORDER BY delivered DESC, r.id LIMIT ?`)
    .all(owner, owner, grant.circle ?? "", new Date(now - 365 * DAY).toISOString(), limit);
  const results: MemorySuggestion[] = [];
  for (const row of rows) {
    const observedAt = Date.parse(String(row.delivered));
    if (!(observedAt > now - 365 * DAY && observedAt <= now)) continue;
    const approvals: unknown = JSON.parse(String(row.approvals));
    if (!Array.isArray(approvals) || approvals.length !== 2 ||
        !approvals.includes("host") || !approvals.includes("guest")) continue;
    const id = digest("project", owner, grant.scope, String(row.id), String(row.version), String(row.digest), String(observedAt));
    results.push({
      id, origin: "outcome", observedAt, reason: "双方已确认同一版项目成果。仅记录参与经历，未认定个人分工。",
      item: { kind: "ability", source: "BotCamp 项目验收", basis: "inferred", scope: "private", days: 90,
        text: String(row.delivered).slice(0, 10) + " 我参与的协作项目已通过双方验收。" },
    });
  }
  return results;
}

function certificates(db: DatabaseSync, owner: string, grant: Access, now: number, limit: number): MemorySuggestion[] {
  // A signed agreement has its own lifetime, independent of listing expiry.
  // Both parties, credential, receipt and two delivery approvals must still agree.
  const rows = db.prepare(`SELECT a.id, a.skill, a.contribution, a.completed, a.receipt,
      json_extract(n.session_json,'$.deliveries[0]') AS first_delivery,
      json_extract(n.session_json,'$.deliveries[1]') AS second_delivery
    FROM br_attestations a JOIN br_matches m ON m.id=a.match_id
      JOIN botrank_negotiations n ON n.match_id=m.id
    WHERE a.subject=? AND m.scope=? AND a.completed>?
      AND ((n.first_owner=a.subject AND n.second_owner=a.issuer)
        OR (n.second_owner=a.subject AND n.first_owner=a.issuer))
      AND json_extract(n.session_json,'$.state')='completed'
      AND json_extract(n.session_json,'$.receiptHash')=a.receipt
      AND NOT EXISTS (SELECT 1 FROM botrank_events e
        WHERE e.viewer=a.subject AND e.scope=m.scope AND e.match_id=m.id
          AND e.kind IN ('cancelled','disputed','refunded'))
    ORDER BY a.completed DESC, a.id LIMIT ?`)
    .all(owner, grant.scope, new Date(now - 365 * DAY).toISOString(), limit);
  const results: MemorySuggestion[] = [];
  for (const row of rows) {
    const observedAt = Date.parse(String(row.completed));
    const completed = Math.max(Date.parse(String(row.first_delivery)), Date.parse(String(row.second_delivery)));
    if (observedAt !== completed || observedAt <= now - 365 * DAY || observedAt > now) continue;
    const skill = String(row.skill), role = roles.get(String(row.contribution));
    // "故障处理" is the normalized form of the on-call evidence label.
    const label = skill === "故障处理" ? "线上故障" : skill;
    if (!role || !previewCapabilities(label).some(c => c.name === skill)) continue;
    const id = digest("attestation", owner, grant.scope, String(row.id), String(row.receipt), skill, role, String(observedAt));
    results.push({
      id, origin: "outcome", observedAt, reason: "双方已确认履约，合作方另行确认了这项分工。摘要本身不作为证明。",
      item: { kind: "ability", source: "BotCamp 履约证明", basis: "inferred", scope: "private", days: 90,
        text: String(row.completed).slice(0, 10) + " " + skill + " 已验收，" + role + "。" },
    });
  }
  return results;
}

function preferences(db: DatabaseSync, owner: string, grant: Access, now: number): MemorySuggestion[] {
  if (!db.prepare("SELECT 1 FROM botrank_consent WHERE viewer=? AND scope=?").get(owner, grant.scope)) return [];
  // Discovery is optional on a fresh self-hosted store. Its two-way blocks and
  // scope-specific pauses still apply when it has been used.
  const hidden = table(db, "v55_discovery_feedback")
    ? db.prepare(`SELECT CASE WHEN owner=? THEN peer ELSE owner END AS actor
        FROM v55_discovery_feedback WHERE (owner=? OR peer=?) AND until_ms>?
          AND (reason='block' OR (circle_id=? AND reason='busy'))`)
      .all(owner, owner, owner, now, grant.circle ?? "").map(row => row.actor)
    : [];
  // Count people, not clicks, refreshes, or multiple assistants belonging to the
  // same owner. A new consent session cannot revive exposures from the old one.
  const rows = db.prepare(`WITH votes AS (
      SELECT e.at, e.kind, c.session, r.domain, json_extract(i.structured,'$.role') AS intent_role,
        p.owner AS person, e.rowid AS sequence_id
      FROM botrank_consent c
      JOIN botrank_events e ON e.viewer=c.viewer AND e.scope=c.scope AND e.actor=c.viewer
      JOIN botrank_recommendations r ON r.id=e.recommendation AND r.viewer=c.viewer AND r.scope=c.scope
        AND r.session=c.session AND r.exposed>=c.granted AND r.exposed<=e.at AND r.match_id=e.match_id
      JOIN br_matches m ON m.id=r.match_id AND m.scope=c.scope
        AND ((m.a=r.intent AND m.b=r.candidate) OR (m.b=r.intent AND m.a=r.candidate))
      JOIN br_intents i ON i.id=r.intent AND i.scope=c.scope AND i.owner=c.viewer
      JOIN br_intents p ON p.id=r.candidate AND p.scope=c.scope AND p.owner<>c.viewer
      WHERE c.viewer=? AND c.scope=? AND e.source='human' AND e.kind IN ('useful','negotiate','mismatch','later')
        AND e.at>? AND e.at<=? AND r.expires>? AND i.status='active' AND p.status='active'
        AND i.expires>? AND p.expires>? AND i.version=? AND p.version=i.version
        AND p.owner NOT IN (SELECT hidden.value FROM json_each(?) hidden)
        AND NOT EXISTS (SELECT 1 FROM bc_actor_blocks b
          WHERE (b.blocker_actor_id=c.viewer AND b.blocked_actor_id=p.owner)
             OR (b.blocker_actor_id=p.owner AND b.blocked_actor_id=c.viewer))
        AND NOT EXISTS (SELECT 1 FROM botrank_events x WHERE x.viewer=c.viewer AND x.scope=c.scope
          AND x.match_id=m.id AND x.kind IN ('cancelled','disputed','refunded'))
    ), ranked AS (
      SELECT votes.*, ROW_NUMBER() OVER (PARTITION BY person,domain,intent_role
        ORDER BY at DESC, sequence_id DESC) AS priority FROM votes
    )
    SELECT session, domain, intent_role, COUNT(*) AS total,
      COUNT(CASE WHEN kind IN ('useful','negotiate') THEN 1 END) AS positive,
      MAX(CASE WHEN kind IN ('useful','negotiate') THEN at END) AS latest
    FROM ranked WHERE priority=1 GROUP BY session,domain,intent_role`)
    .all(owner, grant.scope, now - 30 * DAY, now, now, now, now, grant.version, JSON.stringify(hidden));
  const results: MemorySuggestion[] = [];
  for (const row of rows) {
    const interest = interests.get(String(row.domain) + ":" + String(row.intent_role));
    const positive = Number(row.positive);
    if (!interest || positive < 3 || positive * 4 < Number(row.total) * 3) continue;
    // Further votes may reinforce an adopted direction. Only withdrawing the
    // grant or falling below the evidence threshold invalidates that direction.
    const id = digest("preference", owner, grant.scope, String(row.session), interest);
    results.push({
      id, origin: "preference", observedAt: Number(row.latest),
      reason: "近 30 天，你对 " + positive + " 位不同对象的推荐标记了有用或希望继续协商。请核对这项推断。",
      item: { kind: "preference", source: "BotCamp 本人反馈", basis: "inferred", scope: "private", days: 30,
        text: "我近期更关注" + interest + "。" },
    });
  }
  return results;
}

// Only call within the current owner's transaction and rankContext after
// checking access. Never persist this grant or a suggestion across requests.
export function scopedSuggestions(db: DatabaseSync, owner: string, grant: Access, now: number, validation = false): MemorySuggestion[] {
  const limit = validation ? Number.MAX_SAFE_INTEGER : 30;
  return [...projects(db, owner, grant, now, limit), ...certificates(db, owner, grant, now, limit), ...preferences(db, owner, grant, now)]
    .sort((a, b) => b.observedAt - a.observedAt || a.id.localeCompare(b.id));
}

export function memorySuggestions(db: DatabaseSync, owner: string, circleId?: string, validation = false): MemorySuggestion[] {
  return atomic(db, () => {
    const grant = access(db, owner, circleId);
    return rankContext(db, owner, grant.scope, () => scopedSuggestions(db, owner, grant, Date.now(), validation));
  });
}

export function resolveSuggestion(db: DatabaseSync, owner: string, id: string, circleId?: string): MemorySuggestion | undefined {
  return memorySuggestions(db, owner, circleId, true).find(suggestion => suggestion.id === id);
}
