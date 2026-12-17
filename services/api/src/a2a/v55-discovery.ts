import { scoredLegacy } from "../botrank/bridge.js";
import { explicitDirection, suppressionFilter } from "../botrank/recommendation-rules.js";
import { learning } from "../botrank/store.js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type V55DiscoveryParty,
  type V55DiscoveryView,
  type V55Feedback,
  type V55Identity,
  type V55Intent,
  type V55Mode,
  type V55Opportunity,
  type V55PublicIntent,
} from "@botcamp/contracts";
import {
  canRecommend, compatibleModes, hasRestriction, invalid, methods, parseIntent,
  resourceTokens, runRuleCheck, sharedResources, type V55Terms,
} from "./v55-discovery-rules.js";

interface IntentRow {
  id: string;
  owner: string;
  payload: string;
  expires: number;
  recipient: string;
  policy: string;
  tokens: string;
}

interface Entry {
  owner: string;
  recipient: string;
  policy: string;
  intent: V55Intent;
  tokens: V55Terms;
}

interface Pair {
  id: string;
  a: string;
  b: string;
  a_owner: string;
  b_owner: string;
  circle_id: string;
  mode: V55Mode;
  status: V55Opportunity["status"];
  updated: string;
  score: number;
}

type Stage = Exclude<V55Identity, "alias">;

interface ResolvedOpportunity {
  readonly peerOwnerId: string;
  readonly opportunity: V55Opportunity;
  readonly peerOpportunity: V55Opportunity;
}

function notFound(): never {
  throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "当前合作机会不可用，请刷新后重试。");
}

function conflict(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, message);
}

const DAY = 86400000;
const RANK_LIMIT = 200;
const PRECHAT_LIMIT = 3;
const LEVEL = { public: 0, recommendation: 1, invitation: 2, accepted: 3, alias: 4 };

function readEntry(row: IntentRow): Entry {
  return {
    owner: row.owner,
    recipient: row.recipient,
    policy: row.policy,
    intent: JSON.parse(row.payload) as V55Intent,
    tokens: JSON.parse(row.tokens) as V55Terms,
  };
}

/** All mutations including mutual quota reservations are atomic, also inside a caller's transaction. */
export class V55Discovery {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly statements = new Map<string, StatementSync>();
  private readonly salt: string;
  private readonly knownTables = new Set<string>();
  private ranked = 0;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    learning(db);
    this.now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS v55_discovery_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS v55_discovery_intents (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, payload TEXT NOT NULL,
        expires INTEGER NOT NULL, recipient TEXT NOT NULL, policy TEXT NOT NULL, tokens TEXT NOT NULL,
        audience TEXT NOT NULL, updated TEXT NOT NULL, fingerprint TEXT NOT NULL,
        circle_id TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS v55_intents_owner ON v55_discovery_intents(owner, fingerprint);
      CREATE INDEX IF NOT EXISTS v55_intents_expiry ON v55_discovery_intents(expires);
      CREATE INDEX IF NOT EXISTS v55_intents_public ON v55_discovery_intents(audience, updated DESC, id);
      CREATE TABLE IF NOT EXISTS v55_discovery_terms (
        side TEXT NOT NULL, token TEXT NOT NULL, intent TEXT NOT NULL,
        recommendable INTEGER NOT NULL, circle_id TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (side, token, intent)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS v55_terms_intent ON v55_discovery_terms(intent);
      CREATE TABLE IF NOT EXISTS v55_discovery_pairs (
        id TEXT PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL, a_owner TEXT NOT NULL,
        b_owner TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
        score INTEGER NOT NULL, updated TEXT NOT NULL, circle_id TEXT NOT NULL DEFAULT '', UNIQUE (a, b, mode)
      );
      CREATE INDEX IF NOT EXISTS v55_pairs_b ON v55_discovery_pairs(b);
      CREATE INDEX IF NOT EXISTS v55_pairs_owner_a ON v55_discovery_pairs(a_owner, b_owner);
      CREATE INDEX IF NOT EXISTS v55_pairs_owner_b ON v55_discovery_pairs(b_owner, a_owner);
      CREATE TABLE IF NOT EXISTS v55_discovery_quota (
        day INTEGER NOT NULL, owner TEXT NOT NULL, pair TEXT NOT NULL,
        PRIMARY KEY (day, owner, pair)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS v55_discovery_retry (
        id TEXT PRIMARY KEY, due INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS v55_retry_due ON v55_discovery_retry(due);
      CREATE TRIGGER IF NOT EXISTS v55_pair_forget_retry AFTER DELETE ON v55_discovery_pairs BEGIN
        DELETE FROM v55_discovery_retry WHERE id=OLD.id;
      END;
      CREATE TABLE IF NOT EXISTS v55_discovery_feedback (
        owner TEXT NOT NULL, peer TEXT NOT NULL, reason TEXT NOT NULL, mode TEXT NOT NULL,
        until_ms INTEGER NOT NULL, circle_id TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (owner, peer, reason, mode, circle_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS v55_busy_due ON v55_discovery_feedback(until_ms) WHERE reason='busy';
    `);
    this.sql("INSERT OR IGNORE INTO v55_discovery_meta VALUES ('salt', ?)").run(randomBytes(32).toString("hex"));
    this.salt = String(this.sql("SELECT value FROM v55_discovery_meta WHERE name='salt'").get()?.value);
    if (!this.sql("SELECT 1 FROM pragma_table_info('v55_discovery_intents') WHERE name='circle_id'").get()) {
      this.upgradeCircles();
    }
    if (!this.sql("SELECT 1 FROM pragma_table_info('v55_discovery_terms') WHERE name='recommendable'").get()) {
      this.upgradeTerms();
    }
    db.exec(`CREATE INDEX IF NOT EXISTS v55_recommendable_terms ON v55_discovery_terms(circle_id, side, token, intent)
        WHERE recommendable=1;
      CREATE INDEX IF NOT EXISTS v55_feed ON v55_discovery_intents(circle_id, audience, updated DESC, id);
      CREATE INDEX IF NOT EXISTS v55_scope_owner ON v55_discovery_intents(circle_id, owner);
      CREATE INDEX IF NOT EXISTS v55_scope_a ON v55_discovery_pairs(circle_id, a_owner);
      CREATE INDEX IF NOT EXISTS v55_scope_b ON v55_discovery_pairs(circle_id, b_owner);`);
    this.installScopeCleanup();
  }

  // Membership can change through governance or sync, outside collaboration routes.
  // Keep the author's own intent editable and accepted rooms intact. Removing a pair
  // also drops its pending retry via v55_pair_forget_retry.
  private installScopeCleanup(): void {
    if (this.table("dist_circle_members")) {
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS v55_member_exit AFTER DELETE ON dist_circle_members BEGIN
        DELETE FROM v55_discovery_pairs WHERE circle_id=OLD.circle_id
          AND (a_owner=OLD.actor_id OR b_owner=OLD.actor_id);
        DELETE FROM v55_discovery_terms WHERE intent IN (
          SELECT id FROM v55_discovery_intents WHERE circle_id=OLD.circle_id
            AND (owner=OLD.actor_id OR recipient=OLD.actor_id));
        UPDATE v55_discovery_intents SET policy='', fingerprint=id WHERE circle_id=OLD.circle_id
          AND (owner=OLD.actor_id OR recipient=OLD.actor_id);
      END;`);
    }
    if (this.table("circle_policies")) {
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS v55_policy_change
        AFTER UPDATE OF version, archived ON circle_policies
        WHEN OLD.version<>NEW.version OR OLD.archived<>NEW.archived BEGIN
          DELETE FROM v55_discovery_pairs WHERE circle_id=OLD.circle_id;
          DELETE FROM v55_discovery_terms WHERE circle_id=OLD.circle_id;
          UPDATE v55_discovery_intents SET policy='', fingerprint=id WHERE circle_id=OLD.circle_id;
        END;`);
    }
  }

  // Only a previously confirmed circle audience may become a scoped intent.
  // Preserve valid source IDs for pending invitations. The delete trigger cancels
  // old cross-scope retries without refunding the daily verification budget.
  private upgradeCircles(): void {
    this.atomic(() => {
      this.db.exec(`
        ALTER TABLE v55_discovery_intents ADD COLUMN circle_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE v55_discovery_terms ADD COLUMN circle_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE v55_discovery_pairs ADD COLUMN circle_id TEXT NOT NULL DEFAULT '';
        UPDATE v55_discovery_intents SET circle_id=json_extract(payload,'$.sharing.target'),
          payload=json_set(payload,'$.circleId',json_extract(payload,'$.sharing.target'))
          WHERE audience='circle';
        UPDATE v55_discovery_terms AS t SET circle_id=i.circle_id FROM v55_discovery_intents i
          WHERE t.intent=i.id AND i.circle_id<>'';
        UPDATE v55_discovery_pairs AS p SET circle_id=i.circle_id FROM v55_discovery_intents i
          WHERE p.a=i.id AND i.circle_id<>'';
        DELETE FROM v55_discovery_pairs AS p WHERE NOT EXISTS (
          SELECT 1 FROM v55_discovery_intents i WHERE i.id=p.b AND i.circle_id=p.circle_id);
        DROP INDEX IF EXISTS v55_recommendable_terms;

        ALTER TABLE v55_discovery_feedback RENAME TO v55_feedback_legacy;
        CREATE TABLE v55_discovery_feedback (
          owner TEXT NOT NULL, peer TEXT NOT NULL, reason TEXT NOT NULL, mode TEXT NOT NULL,
          until_ms INTEGER NOT NULL, circle_id TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (owner, peer, reason, mode, circle_id)
        ) WITHOUT ROWID;
        INSERT INTO v55_discovery_feedback(owner,peer,reason,mode,until_ms,circle_id)
          SELECT owner,peer,reason,mode,until_ms,'' FROM v55_feedback_legacy;
        -- Old pauses and dismissals had no recorded origin. Respect them in all
        -- the author's existing scopes, without carrying them to new circles.
        INSERT OR IGNORE INTO v55_discovery_feedback
          SELECT f.owner,f.peer,f.reason,f.mode,f.until_ms,i.circle_id FROM v55_feedback_legacy f JOIN v55_discovery_intents i ON i.owner=f.owner
          WHERE f.reason<>'block' AND i.circle_id<>'';
        DROP TABLE v55_feedback_legacy;
        CREATE INDEX v55_busy_due ON v55_discovery_feedback(until_ms) WHERE reason='busy';
      `);
      if (this.table("v55_rooms")) {
        this.db.exec(`UPDATE v55_rooms AS r SET state=json_set(state,'$.circleId',p.circle_id)
          FROM v55_discovery_pairs p WHERE r.source=p.id AND p.circle_id<>''`);
      }
    });
  }

  private sql(query: string): StatementSync {
    const existing = this.statements.get(query);
    if (existing) return existing;
    const statement = this.db.prepare(query);
    this.statements.set(query, statement);
    return statement;
  }

  private atomic<T>(body: () => T): T {
    this.db.exec("SAVEPOINT v55_discovery");
    try {
      const result = body();
      this.db.exec("RELEASE v55_discovery");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK TO v55_discovery; RELEASE v55_discovery");
      throw error;
    }
  }

  private key(...parts: string[]): string {
    return createHmac("sha256", this.salt).update(JSON.stringify(parts)).digest("base64url");
  }

  private table(name: string): boolean {
    if (this.knownTables.has(name)) return true;
    if (!this.sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)) return false;
    this.knownTables.add(name);
    return true;
  }

  private removeIndexes(id: string): void {
    this.sql("DELETE FROM v55_discovery_terms WHERE intent=?").run(id);
    this.sql("DELETE FROM v55_discovery_pairs WHERE a=? OR b=?").run(id, id);
  }

  private indexTerms(intent: V55Intent): V55Terms {
    const tokens = { needs: resourceTokens(intent.needs, "needs"), offers: resourceTokens(intent.offers, "offers") };
    const eligible = Number(canRecommend(intent) && tokens.needs.length > 0 && tokens.offers.length > 0);
    const insert = this.sql("INSERT INTO v55_discovery_terms (side,token,intent,recommendable,circle_id) VALUES (?,?,?,?,?)");
    for (const side of ["needs", "offers"] as const) {
      for (const token of tokens[side]) insert.run(side, token, intent.intentId, eligible, intent.circleId ?? "");
    }
    return tokens;
  }

  // Rebuild derived data once for databases that predate the eligibility flag.
  // Preserve valid invitation IDs and never spend quota again on an old check.
  private upgradeTerms(): void {
    this.atomic(() => {
      this.db.exec(`DELETE FROM v55_discovery_terms;
        ALTER TABLE v55_discovery_terms ADD COLUMN recommendable INTEGER NOT NULL DEFAULT 0`);
      const now = this.now();
      this.prune(now);
      for (const row of this.sql("SELECT payload FROM v55_discovery_intents").all()) {
        const intent = JSON.parse(String(row.payload)) as V55Intent;
        this.sql("UPDATE v55_discovery_intents SET tokens=? WHERE id=?")
          .run(JSON.stringify(this.indexTerms(intent)), intent.intentId);
      }
      for (const row of this.sql("SELECT * FROM v55_discovery_pairs").all()) {
        const pair = row as unknown as Pair;
        const a = this.entry(pair.a, now);
        const b = this.entry(pair.b, now);
        if (!a || !b) continue;
        const { needs, offers } = sharedResources(a.intent, b.intent, a.tokens, b.tokens);
        const modes = compatibleModes(a.intent, b.intent, [...needs, ...offers]);
        if (!needs.length || !offers.length || !modes.includes(pair.mode)) {
          this.sql("DELETE FROM v55_discovery_pairs WHERE id=?").run(pair.id);
        } else if (pair.status !== "unchecked" && a.intent.sharing.prechat && b.intent.sharing.prechat) {
          const status = runRuleCheck(a.intent, b.intent, pair.mode);
          if (status !== pair.status) this.sql("UPDATE v55_discovery_pairs SET status=? WHERE id=?").run(status, pair.id);
        }
      }
    });
  }

  private prune(now: number): void {
    const expired = this.sql("SELECT id FROM v55_discovery_intents WHERE expires<=?").all(now);
    for (const row of expired) this.removeIndexes(String(row.id));
    if (expired.length) this.sql("DELETE FROM v55_discovery_intents WHERE expires<=?").run(now);
    this.sql("DELETE FROM v55_discovery_quota WHERE day<?").run(Math.floor(now / DAY));
  }

  private entry(id: string, now: number): Entry | null {
    const row = this.sql("SELECT * FROM v55_discovery_intents WHERE id=? AND expires>?")
      .get(id, now) as unknown as IntentRow | undefined;
    return row ? readEntry(row) : null;
  }

  /** Membership and policies are always read from the current server, including on replay. */
  private circlePolicy(circleId: string, owner: string, readOnly = false): string {
    if (!this.table("dist_circles") || !this.table("dist_circle_members")) return "";
    const row = this.sql(`SELECT c.manifesto, c.steward_rules_zh, c.steward_blacklist_json,
      c.steward_custom_blacklist_json, m.joined_at FROM dist_circles c
      JOIN dist_circle_members m ON m.circle_id=c.circle_id
      WHERE c.circle_id=? AND m.actor_id=?`).get(circleId, owner);
    if (!row) return "";
    const policy = this.table("circle_policies") &&
      this.sql("SELECT archived,version FROM circle_policies WHERE circle_id=?").get(circleId);
    if (!policy) return this.key("policy", JSON.stringify(row));
    if (policy.archived) return "";
    if (this.table("circle_sanctions")) {
      const penalty = this.sql("SELECT muted,removed FROM circle_sanctions WHERE circle_id=? AND actor_id=?")
        .get(circleId, owner);
      if (penalty?.removed || (penalty?.muted && !readOnly)) return "";
    }
    return this.key("policy", JSON.stringify(row), String(policy.version));
  }

  assertCircle(owner: string, circleId: string): void {
    if (!circleId || !this.circlePolicy(circleId, owner, true)) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "当前账号不能访问该圈子。");
    }
  }

  private grantPolicy(circleId: string, owner: string, recipient: string): string {
    const author = this.circlePolicy(circleId, owner);
    if (!recipient || !author) return author;
    const receiver = this.circlePolicy(circleId, recipient, true);
    return receiver ? this.key("direct", author, receiver) : "";
  }

  private permits(side: Entry, peer: string): boolean {
    const { sharing, circleId } = side.intent;
    if (!canRecommend(side.intent)) return false;
    if (sharing.audience === "person" && side.recipient !== peer) return false;
    if (sharing.audience === "circle" && (!circleId || sharing.target !== circleId)) return false;
    return !circleId || (!!side.policy && this.grantPolicy(circleId, side.owner, side.recipient) === side.policy);
  }

  private excluded(a: string, b: string, now: number, circle: string, mode: V55Mode | "" = ""): boolean {
    if (a === b) return true;
    if (this.table("bc_actor_blocks") &&
        this.sql(`SELECT 1 FROM bc_actor_blocks WHERE
          (blocker_actor_id=? AND blocked_actor_id=?) OR
          (blocker_actor_id=? AND blocked_actor_id=?) LIMIT 1`).get(a, b, b, a)) return true;
    return Boolean(this.sql(`SELECT 1 FROM v55_discovery_feedback
      WHERE ((owner=? AND peer=?) OR (owner=? AND peer=?))
      AND (reason='block' OR circle_id=?) AND (mode='' OR mode=?) AND until_ms>? LIMIT 1`)
      .get(a, b, b, a, circle, mode, now));
  }

  private bilateral(a: Entry, b: Entry): boolean {
    return a.intent.circleId === b.intent.circleId && this.permits(a, b.owner) && this.permits(b, a.owner);
  }

  save(ownerId: string, raw: unknown, scope?: string): V55Intent {
    const now = this.now();
    const input = parseIntent(raw, now);
    if (!ownerId) notFound();
    if (scope !== undefined && scope !== input.circleId) invalid("请选择本圈的合作目标。");
    return this.atomic(() => {
      this.ranked = 0;
      this.prune(now);
      const existing = input.intentId ? this.entry(input.intentId, now) : null;
      if (input.intentId && (!existing || existing.owner !== ownerId)) notFound();
      if (existing && existing.intent.version !== input.version) conflict("目标已经更新，请重新核对分享范围。");
      if (existing && input.circleId !== existing.intent.circleId) {
        conflict("已有目标不可跨圈移动。请在新圈预览并另行发布。");
      }
      const { audience, target, expiresAt } = input.sharing;
      let recipient = "";
      let policy = "";
      if (audience === "person") {
        const actor = this.table("platform_actors") && target
          ? this.sql("SELECT actor_id FROM platform_actors WHERE LOWER(handle)=LOWER(?) AND kind='human'").get(target) : undefined;
        if (!actor || actor.actor_id === ownerId) invalid("请选择其他用户的账号。");
        recipient = String(actor.actor_id);
      }
      if (input.circleId) {
        policy = this.grantPolicy(input.circleId, ownerId, recipient);
        if (!policy) invalid("请确认圈子、成员身份和发言权限。");
      }
      // A legacy circle audience already included the confirmed circle in target.
      const fingerprint = this.key("intent", recipient, policy,
        JSON.stringify({ ...input, version: undefined, intentId: undefined,
          circleId: audience === "circle" ? undefined : input.circleId }));
      const duplicate = this.sql(`SELECT id, payload FROM v55_discovery_intents
        WHERE owner=? AND fingerprint=? LIMIT 1`).get(ownerId, fingerprint);
      if (duplicate && (!existing || duplicate.id === input.intentId)) {
        return JSON.parse(String(duplicate.payload)) as V55Intent;
      }
      const id = input.intentId ?? randomUUID();
      const intent: V55Intent = {
        ...input, intentId: id, version: (existing?.intent.version ?? 0) + 1,
        grantVersion: (existing?.intent.grantVersion ?? 0) + 1,
        ...(audience === "matching"
          ? { sharingNotice: "仅建立匹配索引，不向任何人展示。允许对方查看供需后才会推荐合作机会。" }
          : !input.sharing.relay.includes("needs") || !input.sharing.relay.includes("offers")
            ? { sharingNotice: "未同时允许对方查看供需，此目标不会生成双向推荐。" } : {}),
        updatedAt: new Date(now).toISOString(),
      };
      if (existing) this.removeIndexes(id);
      const tokens = this.indexTerms(intent);
      this.sql(`INSERT INTO v55_discovery_intents
        (id,owner,payload,expires,recipient,policy,tokens,audience,updated,fingerprint,circle_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, expires=excluded.expires,
        recipient=excluded.recipient, policy=excluded.policy, tokens=excluded.tokens,
        audience=excluded.audience, updated=excluded.updated, fingerprint=excluded.fingerprint`)
        .run(id, ownerId, JSON.stringify(intent), Date.parse(expiresAt), recipient, policy,
          JSON.stringify(tokens), audience, intent.updatedAt, fingerprint, intent.circleId ?? "");
      if (canRecommend(intent) && tokens.needs.length && tokens.offers.length) {
        this.discover({ owner: ownerId, recipient, policy, tokens, intent }, now);
      }
      return intent;
    });
  }

  remove(ownerId: string, intentId: string, scope?: string): { removed: boolean } {
    return this.atomic(() => {
      if (scope !== undefined && this.entry(intentId, this.now())?.intent.circleId !== scope) notFound();
      const result = this.sql("DELETE FROM v55_discovery_intents WHERE id=? AND owner=?").run(intentId, ownerId);
      if (!result.changes) notFound();
      this.removeIndexes(intentId);
      return { removed: true };
    });
  }

  // Two covering-index probes per token rotate around the new intent's random key.
  // A hot channel cannot consume all slots ahead of less common directions.
  private candidates(current: Entry): Set<string> {
    const ids = new Set<string>();
    const { needs, offers } = current.tokens;
    const circle = current.intent.circleId ?? "";
    const perToken = Math.max(1, Math.floor(RANK_LIMIT / (needs.length + offers.length)));
    const pivot = current.intent.version === 1 ? current.intent.intentId : randomUUID();
    for (const [side, tokens] of [["offers", needs], ["needs", offers]] as const) {
      for (const token of tokens) {
        const first = this.sql(`SELECT intent FROM v55_discovery_terms
          WHERE recommendable=1 AND circle_id=? AND side=? AND token=? AND intent>? ORDER BY intent LIMIT ?`).all(circle, side, token, pivot, perToken);
        const last = first.length === perToken ? [] :
          this.sql(`SELECT intent FROM v55_discovery_terms
            WHERE recommendable=1 AND circle_id=? AND side=? AND token=? AND intent<? ORDER BY intent LIMIT ?`)
            .all(circle, side, token, pivot, perToken - first.length);
        for (const row of [...first, ...last]) {
          if (row.intent === current.intent.intentId) continue;
          ids.add(String(row.intent));
          if (ids.size === RANK_LIMIT) return ids;
        }
      }
    }
    return ids;
  }

  private discover(current: Entry, now: number, resumedPeers?: readonly string[]): number {
    const candidates: { peer: Entry; mode: V55Mode; score: number }[] = [];
    search: for (const id of resumedPeers ?? this.candidates(current)) {
      const peer = this.entry(id, now);
      if (!peer || peer.owner === current.owner || !this.bilateral(current, peer)) continue;
      const { needs: incoming, offers: outgoing } = sharedResources(current.intent, peer.intent, current.tokens, peer.tokens);
      if (!incoming.length || !outgoing.length) continue;
      const score = Math.min(incoming.length, outgoing.length) * 4 +
        Number(Boolean(current.intent.availability && peer.intent.availability)) +
        Number(Boolean(current.intent.proof && peer.intent.proof));
      for (const mode of compatibleModes(current.intent, peer.intent, [...incoming, ...outgoing])) {
        if (this.excluded(current.owner, peer.owner, now, current.intent.circleId ?? "", mode)) continue;
        // Unchanged cards survive a pause, including checks already in the retry queue.
        if (resumedPeers && this.sql(`SELECT 1 FROM v55_discovery_pairs
          WHERE ((a=? AND b=?) OR (a=? AND b=?)) AND mode=?`)
          .get(current.intent.intentId, id, id, current.intent.intentId, mode)) continue;
        candidates.push({ peer, mode, score });
        if (candidates.length === RANK_LIMIT) break search;
      }
    }
    this.ranked = candidates.length;
    candidates.sort((a, b) => b.score - a.score);
    const seen = new Set<string>();
    const selected = new Set<V55Mode>();
    let checked = 0;
    // Give each eligible approach one slot before filling up from the remaining ranking.
    for (const distinct of [true, false]) {
      for (const { peer, mode, score } of candidates) {
        if (distinct && selected.has(mode)) continue;
        const key = JSON.stringify([resumedPeers ? peer.intent.intentId : peer.owner, mode]);
        if (seen.has(key)) continue;
        seen.add(key);
        selected.add(mode);
        const id = randomUUID();
        const status = this.reserveAndCheck(current, peer, id, now, mode);
        if (status !== "unchecked") checked++;
        this.sql("INSERT INTO v55_discovery_pairs VALUES (?,?,?,?,?,?,?,?,?,?)").run(
          id, current.intent.intentId, peer.intent.intentId, current.owner, peer.owner, mode, status,
          score, new Date(now).toISOString(), current.intent.circleId ?? "",
        );
        if (seen.size >= 12) return checked;
      }
    }
    return checked;
  }

  private reserveAndCheck(a: Entry, b: Entry, id: string, now: number, mode: V55Mode): Pair["status"] {
    if (!a.intent.sharing.prechat || !b.intent.sharing.prechat) return "unchecked";
    // A rules check consumes both participants' prechat quotas. Keep
    // the pair for independent listing and later review, but do not spend
    // either quota on a suppressed match, even on a scheduled retry.
    if (suppressionFilter(this.db, a.owner, now)(b.owner, explicitDirection(a.intent.goal)?.key) ||
        suppressionFilter(this.db, b.owner, now)(a.owner, explicitDirection(b.intent.goal)?.key)) return "unchecked";
    const day = Math.floor(now / DAY);
    for (const owner of [a.owner, b.owner]) {
      const count = this.sql("SELECT count(*) AS n FROM v55_discovery_quota WHERE day=? AND owner=?")
        .get(day, owner);
      if (Number(count?.n) >= PRECHAT_LIMIT) {
        this.sql("INSERT OR REPLACE INTO v55_discovery_retry VALUES (?,?)").run(id, (day + 1) * DAY);
        return "unchecked";
      }
    }
    this.sql("DELETE FROM v55_discovery_retry WHERE id=?").run(id);
    this.sql("INSERT INTO v55_discovery_quota VALUES (?,?,?),(?,?,?)")
      .run(day, a.owner, id, day, b.owner, id);
    return runRuleCheck(a.intent, b.intent, mode);
  }

  private resumePaused(now: number, limit: number): number {
    const due = this.sql(`SELECT owner,peer,circle_id FROM v55_discovery_feedback
      WHERE reason='busy' AND until_ms<=? ORDER BY until_ms LIMIT ?`).all(now, limit);
    let checked = 0;
    for (const row of due) {
      const owner = String(row.owner);
      const peer = String(row.peer);
      const circle = String(row.circle_id);
      this.sql("DELETE FROM v55_discovery_feedback WHERE reason='busy' AND owner=? AND peer=? AND circle_id=? AND until_ms<=?")
        .run(owner, peer, circle, now);
      if (this.excluded(owner, peer, now, circle)) continue;
      // Only reconsider this relationship. Searching hot topics again could miss
      // the paused partner and charge uninvolved accounts for duplicate checks.
      const peers = this.sql("SELECT id FROM v55_discovery_intents WHERE owner=? AND circle_id=? AND expires>?")
        .all(peer, circle, now).map(item => String(item.id));
      const own = this.sql("SELECT * FROM v55_discovery_intents WHERE owner=? AND circle_id=? AND expires>?").all(owner, circle, now);
      for (const item of own) {
        const current = readEntry(item as unknown as IntentRow);
        if (canRecommend(current.intent)) checked += this.discover(current, now, peers);
      }
    }
    return checked;
  }

  /** Called by maintenance, never by invitation preview. Each attempt rechecks both grants. */
  resumeDue(limit = 60): number {
    const now = this.now();
    if (!Number.isInteger(limit) || limit <= 0 || limit > 200) invalid("批次大小必须在 1 到 200 之间。");
    if (!this.sql("SELECT 1 FROM v55_discovery_retry WHERE due<=? LIMIT 1").get(now) &&
        !this.sql("SELECT 1 FROM v55_discovery_feedback WHERE reason='busy' AND until_ms<=? LIMIT 1").get(now) &&
        !this.sql("SELECT 1 FROM v55_discovery_intents WHERE expires<=? LIMIT 1").get(now)) return 0;
    return this.atomic(() => {
      this.prune(now);
      const rows = this.sql(`SELECT p.* FROM v55_discovery_retry q JOIN v55_discovery_pairs p ON p.id=q.id
        WHERE q.due<=? ORDER BY q.due LIMIT ?`).all(now, limit);
      let completed = 0;
      for (const row of rows) {
        const pair = row as unknown as Pair;
        this.sql("DELETE FROM v55_discovery_retry WHERE id=?").run(pair.id);
        const entries = this.current(pair.a_owner, pair, now);
        if (!entries || pair.status !== "unchecked") continue;
        const result = this.reserveAndCheck(entries.mine, entries.peer, pair.id, now, pair.mode);
        if (result === "unchecked") continue;
        this.sql("UPDATE v55_discovery_pairs SET status=?,updated=? WHERE id=?")
          .run(result, new Date(now).toISOString(), pair.id);
        completed++;
      }
      return completed + this.resumePaused(now, limit);
    });
  }

  private project(entry: Entry, stage: Stage | "public"): V55DiscoveryParty {
    const source = entry.intent;
    const { identity, relay } = source.sharing;
    const name = LEVEL[identity] <= LEVEL[stage] && this.table("platform_actors")
      ? this.sql("SELECT display_name FROM platform_actors WHERE actor_id=? AND kind='human'")
        .get(entry.owner)?.display_name
      : null;
    return {
      alias: source.alias,
      ...(typeof name === "string" ? { displayName: name } : {}),
      goal: relay.includes("goal") ? source.goal : "",
      offers: relay.includes("offers") ? source.offers : [],
      needs: relay.includes("needs") ? source.needs : [],
      availability: relay.includes("availability") ? source.availability : "",
      proof: relay.includes("proof") ? source.proof ?? "" : "",
      modes: source.modes,
      term: source.term,
    };
  }

  private opportunity(pair: Pair, mine: Entry, peer: Entry, ownStage: Stage, peerStage: Stage): V55Opportunity {
    const verified = pair.status === "verified";
    const unchecked = pair.status === "unchecked";
    // Keep explicit limits in the authorized field alongside the matched work.
    const shared = sharedResources(mine.intent, peer.intent, mine.tokens, peer.tokens);
    const projectParty = (source: Entry, target: Entry, stage: Stage) => {
      const visible = this.project(source, stage);
      const relevant = (labels: readonly string[], direction: "offers" | "needs") => {
        const opposite = direction === "offers" ? "needs" : "offers";
        const tokens = shared[source === mine ? direction : opposite];
        const common = labels.map(label => ({
          label, keys: resourceTokens([label], direction, target.intent[opposite]).filter(key => tokens.includes(key)),
        })).filter(item => item.keys.length);
        const focused = common.filter(item =>
          compatibleModes(source.intent, target.intent, item.keys).includes(pair.mode));
        const matched = focused.length ? focused : common;
        return labels.filter(label => hasRestriction(label) || matched.some(item => item.label === label));
      };
      return {
        ...visible, offers: relevant(visible.offers, "offers"),
        needs: relevant(visible.needs, "needs"),
      };
    };
    const mineView = projectParty(mine, peer, ownStage);
    const peerView = projectParty(peer, mine, peerStage);
    const checks = verified
      ? ["双方声明的资源与需求互补", "双方接受这种合作方式和投入期限", "规则已核对时间条件，具体日期仍需商定"]
      : [];
    const questions = verified ? ["确认第一份成果的具体分工和日期"] :
      unchecked ? ["等待双方授权或下一次可用的核对名额"] :
        ["请核对自己的时间安排及授权范围，双方信息完整且时间相容后再试"];
    return {
      ...(pair.circle_id ? { circleId: pair.circle_id } : {}),
      opportunityId: pair.id,
      intentId: mine.intent.intentId,
      // Legacy circle targets already contribute their ID to the key. Preserve
      // those keys so private partner notes continue to work after migration.
      peerKey: this.key("partner", mine.owner, peer.owner, peer.intent.alias,
        peer.intent.sharing.audience, peer.intent.sharing.target ?? "",
        mine.intent.alias, mine.intent.sharing.audience, mine.intent.sharing.target ?? "",
        ...(pair.circle_id && mine.intent.sharing.audience !== "circle" &&
          peer.intent.sharing.audience !== "circle" ? [pair.circle_id] : [])),
      mode: pair.mode,
      ...methods[pair.mode],
      mine: mineView, peer: peerView, status: pair.status, checks, questions,
      method: "rules", rounds: unchecked ? 0 : 2,
      modelCalls: 0, costMinor: 0, updatedAt: pair.updated,
    };
  }

  private current(owner: string, pair: Pair, now: number): { mine: Entry; peer: Entry } | null {
    if (!owner || (pair.a_owner !== owner && pair.b_owner !== owner)) return null;
    const a = this.entry(pair.a, now);
    const b = this.entry(pair.b, now);
    if (!a || !b || a.owner !== pair.a_owner || b.owner !== pair.b_owner ||
        (a.intent.circleId ?? "") !== pair.circle_id || !this.bilateral(a, b) ||
        this.excluded(a.owner, b.owner, now, pair.circle_id, pair.mode)) return null;
    return a.owner === owner ? { mine: a, peer: b } : { mine: b, peer: a };
  }

  private lookup(owner: string, id: string, now: number): { pair: Pair; mine: Entry; peer: Entry } {
    const pair = this.sql("SELECT * FROM v55_discovery_pairs WHERE id=?").get(id) as unknown as Pair | undefined;
    if (!pair) notFound();
    const entries = this.current(owner, pair, now);
    if (!entries) notFound();
    return { pair, ...entries };
  }

  canRead(owner:string,id:string,circle:string) {
    const pair=this.sql("SELECT * FROM v55_discovery_pairs WHERE id=? AND circle_id=?").get(id,circle) as unknown as Pair|undefined;
    return !!pair && !!this.current(owner,pair,this.now());
  }

  /** Internal resolver. Pass the original inviter as owner at every stage. Never serialize its envelope. */
  resolve(ownerId: string, opportunityId: string, stage: Stage = "recommendation"): ResolvedOpportunity {
    const { pair, mine, peer } = this.lookup(ownerId, opportunityId, this.now());
    if (pair.status !== "verified") conflict("请先由双方助手核对合作条件。");
    const receiverStage = stage === "accepted" ? stage : "recommendation";
    const visible=this.opportunity(pair,mine,peer,stage,receiverStage);
    const impression=this.sql("SELECT id FROM botrank_recommendations WHERE viewer=? AND match_id=? AND domain='opportunity' AND candidate=? ORDER BY exposed DESC,rowid DESC LIMIT 1")
      .get(ownerId,pair.id,visible.peerKey);
    return {
      peerOwnerId: peer.owner,
      opportunity: impression ? {...visible,botrank:{recommendationId:String(impression.id),matchId:pair.id}}:visible,
      peerOpportunity: this.opportunity(pair, peer, mine, receiverStage, stage),
    };
  }

  feedback(ownerId: string, opportunityId: string, action: V55Feedback, scope?: string): { ok: true } {
    return this.atomic(() => {
      const now = this.now();
      this.prune(now);
      const { pair, mine, peer } = this.lookup(ownerId, opportunityId, now);
      if (scope !== undefined && pair.circle_id !== scope) notFound();
      if (action === "check") {
        if (pair.status === "unchecked") {
          const status = this.reserveAndCheck(mine, peer, pair.id, now, pair.mode);
          if (status === "unchecked") conflict("尚未获得双方核对授权，或今日核对名额已用完。");
          this.sql("UPDATE v55_discovery_pairs SET status=?,updated=? WHERE id=?")
            .run(status, new Date(now).toISOString(), pair.id);
        }
        return { ok: true };
      }
      if (action !== "direction" && action !== "busy" && action !== "block") invalid("不支持此反馈。");
      const mode = action === "direction" ? pair.mode : "";
      const until = action === "busy" ? now + 7 * DAY : Number.MAX_SAFE_INTEGER;
      this.sql("INSERT OR REPLACE INTO v55_discovery_feedback VALUES (?,?,?,?,?,?)")
        .run(ownerId, peer.owner, action, mode, until, action === "block" ? "" : pair.circle_id);
      // A temporary pause suppresses existing results without losing their verification.
      if (action === "busy") {
        this.sql(`UPDATE v55_discovery_retry SET due=MAX(due, ?) WHERE id IN (
          SELECT id FROM v55_discovery_pairs WHERE
            ((a_owner=? AND b_owner=?) OR (a_owner=? AND b_owner=?)) AND circle_id=?
        )`).run(until, ownerId, peer.owner, peer.owner, ownerId, pair.circle_id);
      } else {
        this.sql(`DELETE FROM v55_discovery_pairs WHERE
          ((a_owner=? AND b_owner=?) OR (a_owner=? AND b_owner=?))
          AND (?='block' OR (circle_id=? AND mode=?))`)
          .run(ownerId, peer.owner, peer.owner, ownerId, action, pair.circle_id, mode);
      }
      return { ok: true };
    });
  }

  // A null scope explicitly selects uncategorized intents. No scope is the
  // owner's aggregate view used by direct legacy callers, never by the API.
  list(ownerId: string, options: { cursor?: string | null; limit?: number; circleId?: string | null } = {}): V55DiscoveryView {
    const now = this.now();
    const { circleId } = options;
    if (typeof circleId === "string") this.assertCircle(ownerId, circleId);
    const scope = circleId === undefined ? null : circleId ?? "";
    const scopeQuery = scope === null ? "" : "AND circle_id=?";
    const scopeArgs = scope === null ? [] : [scope];
    const encode = (position: number) => position + "." + this.key("page", ownerId, JSON.stringify(scope), String(position));
    let offset = 0;
    if (options.cursor) {
      const match = /^(\d{1,8})\./.exec(options.cursor);
      if (!match || encode(Number(match[1])) !== options.cursor) invalid("分页标识无效，请刷新当前圈子。");
      offset = Number(match[1]);
    }
    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid("每页可读取 1 到 100 条。");
    return this.atomic(() => {
      this.prune(now);
      const intents = this.sql(`SELECT payload,policy,recipient FROM v55_discovery_intents
        WHERE owner=? ${scopeQuery} ORDER BY updated DESC,id`)
        .all(ownerId, ...scopeArgs).map(row => {
          const item = JSON.parse(String(row.payload)) as V55Intent;
          if (item.circleId && (!row.policy || row.policy !== this.grantPolicy(item.circleId, ownerId, String(row.recipient)))) {
            return { ...item, sharingNotice: "分享已暂停。请核对圈规和成员权限，重新确认后再发布。" };
          }
          return item;
        });
      const opportunities: V55Opportunity[] = [];
      const suppressed = suppressionFilter(this.db, ownerId, now);
      const ranked = new Map<string,NonNullable<ReturnType<typeof scoredLegacy>>>();
      const seen = new Set<string>();
      // Keep a different eligible method in the first three results when available.
      const pairs = this.sql(`SELECT * FROM v55_discovery_pairs
        WHERE (a_owner=? OR b_owner=?) ${scopeQuery}
        ORDER BY (status='verified') DESC, updated DESC, score DESC, id`);
      const uniqueModes = new Set<V55Mode>();
      for (const row of pairs.iterate(ownerId, ownerId, ...scopeArgs)) {
        const pair = row as unknown as Pair;
        const entries = this.current(ownerId, pair, now);
        if (!entries) continue;
        const { mine, peer } = entries;
        if (suppressed(peer.owner, explicitDirection(mine.intent.goal)?.key)) continue;
        const view = this.opportunity(pair, mine, peer, "recommendation", "recommendation");
        const key = view.peerKey + ":" + view.mode;
        if (seen.has(key)) continue;
        const scorer=scoredLegacy(this.db,{viewerId:ownerId,peerId:peer.owner,scope:pair.circle_id?"circle:"+pair.circle_id:"members",
          domain:"opportunity",intentId:view.intentId,candidateId:view.peerKey,matchId:pair.id,
          base:Math.min(1,pair.score/100),reason:view.title});
        if(!scorer)continue;
        ranked.set(pair.id,scorer);
        seen.add(key);
        opportunities.push(view);
        uniqueModes.add(view.mode);
        if (opportunities.length > offset + limit && (uniqueModes.size > 1 || opportunities.length >= 100)) break;
      }
      opportunities.sort((a,b)=>Number(b.status==="verified")-Number(a.status==="verified") ||
        (ranked.get(b.opportunityId)?.score??0)-(ranked.get(a.opportunityId)?.score??0));
      const different = opportunities.findIndex(view =>
        view.mode !== opportunities[0]?.mode && view.status === "verified",
      );
      if (different >= 3) {
        const alternative = opportunities[different];
        if (alternative) {
          opportunities.splice(different, 1);
          opportunities.splice(2, 0, alternative);
        }
      }
      const publicIntents: V55PublicIntent[] = [];
      const publicRows = this.sql(`SELECT * FROM v55_discovery_intents WHERE circle_id=? AND audience='public' AND owner<>?
        ORDER BY updated DESC,id`);
      for (const row of publicRows.iterate(circleId ?? "", ownerId)) {
        const entry = readEntry(row as unknown as IntentRow);
        if (!entry.intent.sharing.relay.length || this.excluded(ownerId, entry.owner, now, circleId ?? "")) continue;
        if (circleId && (!entry.policy || this.circlePolicy(circleId, entry.owner) !== entry.policy)) continue;
        publicIntents.push({
          ...(circleId ? { circleId } : {}),
          ...this.project(entry, "public"),
          publicId: this.key("public", entry.intent.intentId, String(entry.intent.version)),
          updatedAt: entry.intent.updatedAt,
        });
        if (publicIntents.length > offset + limit) break;
      }
      const end = offset + limit;
      return {
        ...(circleId ? { circleId } : {}),
        intents,
        opportunities: opportunities.slice(offset, end).map((v,index)=>({
          ...v,botrank:(ranked.get(v.opportunityId)??notFound()).reference(offset+index+1),
        })),
        publicIntents: publicIntents.slice(offset, end),
        nextCursor: opportunities.length > end || publicIntents.length > end ? encode(end) : null,
        checkedAt: opportunities.find(view => view.status !== "unchecked")?.updatedAt ?? null,
      };
    });
  }

  metrics() {
    return {
      intents: Number(this.sql("SELECT count(*) AS n FROM v55_discovery_intents").get()?.n),
      opportunities: Number(this.sql("SELECT count(*) AS n FROM v55_discovery_pairs").get()?.n),
      lastRanked: this.ranked,
      prechatParticipants: Number(this.sql("SELECT count(*) AS n FROM v55_discovery_quota WHERE day=?")
        .get(Math.floor(this.now() / DAY))?.n),
      modelCalls: 0, costMinor: 0,
    };
  }
}
