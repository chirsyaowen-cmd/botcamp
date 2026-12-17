import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type {
  BotRankNegotiationAction, BotRankNegotiationView, BotRankPrivatePolicy, BotRankStatus, BotRankTerms,
} from "@botcamp/contracts";
import { canonicalJson, sha256Hex } from "../a2a/a2a-schema.js";
import { integer, invalid, label, record } from "./market-validation.js";
import { allowed, delegatedCounteroffer, validatePolicy, validateProposals } from "./negotiation-policy.js";

/** Trusted context, never read from a request body. The caller re-resolves the
 * match, audience, membership, revocation and delegation on every request. */
export interface NegotiationPrincipal {
  readonly actorId: string;
  readonly peerId: string;
  readonly matchId: string;
  readonly human: boolean;
  /** Trusted social exchange. Relay approved wording without inferring a price negotiation. */
  readonly socialExchange?: boolean;
  readonly checkTerms?: (terms: BotRankTerms) => BotRankStatus;
}

export const defaultRounds = 8;
export const defaultCommunicationBudget = 8192;
export const maxNegotiationSeconds = 604_800;

type Side = 0 | 1;
type Round = Omit<BotRankNegotiationView["rounds"][number], "mine"> & { side: Side };
type Approvals = [string | null, string | null];
interface Session {
  negotiationId: string;
  matchId: string;
  version: number;
  state: BotRankNegotiationView["state"];
  expiresAt: string;
  maxRounds: number;
  tokenBudget: number;
  budgetUsed: number;
  rounds: Round[];
  approvals: Approvals;
  deliveries: Approvals;
  selectedHash?: string;
  receiptHash?: string;
}
type Write = Exclude<BotRankNegotiationAction, { op: "open" | "view" }>;

function forbidden(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "本次操作未获授权。");
}
function conflict(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, message);
}
function lostUpdate(): never {
  throw new BotCampApiError(API_ERROR_CODES.STALE_EXECUTION_GENERATION, 409, "协商已有变更，请刷新后重新核对。");
}

export function takenOver(db: DatabaseSync, matchId: string, owner: string): boolean {
  return !!db.prepare("SELECT 1 FROM botrank_takeovers WHERE match_id=? AND actor_id=?").get(matchId, owner);
}

function project(session: Session, side: Side, privatePolicy?: BotRankPrivatePolicy): BotRankNegotiationView {
  const { rounds, approvals, deliveries, ...publicFields } = session;
  const peer: Side = side === 0 ? 1 : 0;
  return {
    ...publicFields,
    rounds: rounds.map(({ side: sender, ...r }) => ({ ...r, mine: sender === side })),
    confirmedByMe: Boolean(approvals[side]), confirmedByPeer: Boolean(approvals[peer]),
    completedByMe: Boolean(deliveries[side]), completedByPeer: Boolean(deliveries[peer]),
    ...(privatePolicy ? { myPolicy: privatePolicy } : {}),
  };
}

function clearApprovals(session: Session) {
  session.approvals = [null, null];
  delete session.selectedHash;
}

function send(
  session: Session, side: Side, source: Round["source"], formal: boolean,
  proposals: readonly BotRankTerms[], policy: BotRankPrivatePolicy, at: string,
) {
  validateProposals(proposals);
  if (typeof formal !== "boolean") invalid("请注明正式方案还是试探方案。");
  if (session.rounds.length >= session.maxRounds) conflict("已达协商轮次上限。");
  if (proposals.some(p => !allowed(p, policy))) conflict("方案未满足你设定的协商限制，请核对。");

  const normalized = proposals.map(canonicalJson).sort().join("\n");
  if (session.rounds.some(r => r.side === side && r.formal === formal &&
    r.proposals.map(p => canonicalJson(p.terms)).sort().join("\n") === normalized)) {
    conflict("已发送相同方案。");
  }
  // Count UTF-8 bytes as a conservative payload allowance. No provider is invoked.
  const cost = Buffer.byteLength(canonicalJson({ formal, proposals }));
  if (session.budgetUsed + cost > session.tokenBudget) conflict("已达本轮协商的通信预算。");
  session.budgetUsed += cost;
  const round = session.rounds.length + 1;
  session.rounds.push({
    round, source, side, formal, at,
    proposals: proposals.map(terms => ({
      terms, hash: sha256Hex(canonicalJson({ negotiationId: session.negotiationId, round, formal, terms })),
    })),
  });
  clearApprovals(session);
}

/** A separate table for private policies keeps them out of shared round history.
 * Capacity claims are consumed stock or active slots, not inferred reservations. */
export class BotRankNegotiations {
  private readonly db: DatabaseSync;
  private readonly clock: () => number;

  constructor(db: DatabaseSync, clock: () => number = Date.now) {
    this.db = db;
    this.clock = clock;
    db.exec(`
      CREATE TABLE IF NOT EXISTS botrank_negotiations (
        match_id TEXT PRIMARY KEY, negotiation_id TEXT UNIQUE NOT NULL,
        first_owner TEXT NOT NULL, second_owner TEXT NOT NULL,
        version INTEGER NOT NULL, session_json TEXT NOT NULL,
        CHECK(first_owner <> second_owner)
      );
      CREATE INDEX IF NOT EXISTS botrank_first_owner ON botrank_negotiations(first_owner);
      CREATE INDEX IF NOT EXISTS botrank_second_owner ON botrank_negotiations(second_owner);
      CREATE TABLE IF NOT EXISTS botrank_takeovers (
        match_id TEXT NOT NULL REFERENCES botrank_negotiations(match_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        PRIMARY KEY(match_id, actor_id)
      );
      CREATE TABLE IF NOT EXISTS botrank_private_policies (
        negotiation_id TEXT NOT NULL REFERENCES botrank_negotiations(negotiation_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL, policy_json TEXT NOT NULL,
        PRIMARY KEY(negotiation_id, actor_id)
      );
      CREATE TABLE IF NOT EXISTS botrank_capacity_claims (
        actor_id TEXT NOT NULL, resource_key TEXT NOT NULL, negotiation_id TEXT NOT NULL,
        capacity INTEGER NOT NULL CHECK(capacity > 0), units INTEGER NOT NULL CHECK(units BETWEEN 1 AND capacity),
        meter TEXT NOT NULL CHECK(meter IN ('slot','quantity')),
        PRIMARY KEY (actor_id, resource_key, negotiation_id)
      );
      CREATE INDEX IF NOT EXISTS botrank_capacity_by_session ON botrank_capacity_claims(negotiation_id);
    `);
  }

  private policy(sid: string, owner: string): BotRankPrivatePolicy | undefined {
    const row = this.db.prepare(
      "SELECT policy_json FROM botrank_private_policies WHERE negotiation_id=? AND actor_id=?",
    ).get(sid, owner);
    return row ? JSON.parse(String(row.policy_json)) as BotRankPrivatePolicy : undefined;
  }

  private setPolicy(sid: string, owner: string, policy: BotRankPrivatePolicy) {
    this.db.prepare(`INSERT INTO botrank_private_policies (negotiation_id,actor_id,policy_json)
      VALUES(?,?,?) ON CONFLICT(negotiation_id, actor_id) DO UPDATE SET policy_json=excluded.policy_json`)
      .run(sid, owner, canonicalJson(policy));
  }

  private reserve(owner: string, sid: string, terms: BotRankTerms, policy: BotRankPrivatePolicy) {
    if (!allowed(terms, policy)) conflict("本次方案仍需双方核对。");
    const slot = policy.resource;
    if (!slot) return;
    const units = slot.meter === "quantity" ? terms.quantity : 1;
    const key = slot.key.normalize("NFKC").toLowerCase().trim();
    const result = this.db.prepare(`
      INSERT INTO botrank_capacity_claims (actor_id,resource_key,negotiation_id,capacity,units,meter)
      SELECT ?,?,?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM botrank_capacity_claims WHERE actor_id=? AND resource_key=? AND (meter<>? OR capacity<>?)
      ) AND ? + (
        SELECT COALESCE(SUM(units),0) FROM botrank_capacity_claims WHERE actor_id=? AND resource_key=?
      ) <= ?
    `).run(owner, key, sid, slot.capacity, units ?? 0, slot.meter, owner, key, slot.meter,
      slot.capacity, units ?? 0, owner, key, slot.capacity);
    if (result.changes !== 1) conflict("可用容量已变更，请双方重新核对。");
  }

  private mutate(
    session: Session, principal: NegotiationPrincipal, side: Side, action: Write, at: string,
  ) {
    const { actorId, peerId } = principal;
    const sid = session.negotiationId;
    if (action.version !== session.version) lostUpdate();
    if (action.op === "complete") {
      if (session.state !== "confirmed" || session.selectedHash !== action.hash || session.deliveries[side]) {
        conflict("请核对待验收的正式方案。");
      }
      session.deliveries[side] = at;
      if (session.deliveries.every(Boolean)) {
        session.state = "completed";
        this.db.prepare("DELETE FROM botrank_capacity_claims WHERE negotiation_id=? AND meter='slot'").run(sid);
      }
      return;
    }
    if (session.state !== "open") conflict("协商已结束，不能继续修改。");
    const policy = this.policy(sid, actorId) ?? {};
    const takeOver = () => {
      this.db.prepare("INSERT OR IGNORE INTO botrank_takeovers(match_id, actor_id) VALUES (?,?)")
        .run(session.matchId, actorId);
      const { alternatives: _revoked, ...bounds } = policy;
      this.setPolicy(sid, actorId, bounds);
    };
    switch (action.op) {
      case "stop":
        clearApprovals(session);
        session.state = "stopped";
        return;
      case "takeover":
        takeOver();
        return;
      case "handback":
        if (!this.db.prepare("DELETE FROM botrank_takeovers WHERE match_id=? AND actor_id=?")
          .run(session.matchId, actorId).changes) forbidden();
        return;
      case "policy":
        validatePolicy(action.policy);
        this.setPolicy(sid, actorId, action.policy);
        clearApprovals(session);
        return;
      case "offer":
        send(session, side, "human", action.formal, action.proposals, policy, at);
        takeOver();
        return;
      case "delegate": {
        if (!policy.alternatives?.length || takenOver(this.db, session.matchId, actorId)) forbidden();
        const latest = session.rounds.at(-1);
        if (latest?.side === side || session.approvals.some(Boolean)) conflict("请等待对方回复或由本人接管。");
        const sent = new Set(session.rounds.filter(r => r.side === side).flatMap(r =>
          r.proposals.map(p => canonicalJson(p.terms))));
        // Human-authored drafts can clarify a missing condition. An assistant
        // may only relay an exact authorized term set that still clears both intents.
        const alternatives = policy.alternatives.filter(t =>
          !principal.checkTerms || principal.checkTerms(t) === "SATISFIED");
        const terms = delegatedCounteroffer({ ...policy, alternatives },
          principal.socialExchange ? [] : latest?.proposals.map(p => p.terms) ?? [], sent);
        if (!terms) conflict("没有可继续发送的已授权备选方案。");
        send(session, side, "agent", false, [terms], policy, at);
        return;
      }
      case "confirm": {
        const current = session.rounds.at(-1);
        const offer = current?.proposals.find(p => p.hash === action.hash);
        if (!offer || !current?.formal || (session.selectedHash && session.selectedHash !== action.hash)) {
          throw new BotCampApiError(API_ERROR_CODES.APPROVAL_BINDING_MISMATCH, 409, "请确认最新一轮中同一份正式方案。");
        }
        if (session.approvals[side]) conflict("本人已经确认这份方案。");
        if (!allowed(offer.terms, policy)) conflict("该方案未满足你设置的限制。");
        if (principal.checkTerms && principal.checkTerms(offer.terms) !== "SATISFIED") {
          conflict("仍有条件冲突或待核对，请先与对方澄清。");
        }
        session.approvals[side] = at;
        session.selectedHash = offer.hash;
        if (session.approvals.every(Boolean)) {
          // Both reservations and both approvals commit together or none do.
          this.reserve(actorId, sid, offer.terms, policy);
          this.reserve(peerId, sid, offer.terms, this.policy(sid, peerId) ?? {});
          session.state = "confirmed";
          session.receiptHash = sha256Hex(canonicalJson({
            negotiationId: sid, matchId: session.matchId, termsHash: offer.hash, approvals: session.approvals,
          }));
        }
        return;
      }
      default: invalid("未知的协商动作。");
    }
  }

  private dispatch(principal: NegotiationPrincipal, action: BotRankNegotiationAction): BotRankNegotiationView {
    const { actorId, peerId, matchId, human } = principal;
    const now = this.clock();
    if (action.op === "open") {
      const session: Session = {
        negotiationId: "neg_" + randomUUID(), matchId, state: "open", version: 1, rounds: [],
        maxRounds: action.maxRounds === undefined ? defaultRounds : integer(action.maxRounds, 1, 32, "轮次"),
        tokenBudget: action.tokenBudget === undefined ? defaultCommunicationBudget : integer(action.tokenBudget, 1, 100_000, "通信预算"),
        expiresAt: new Date(now + 1000 * (action.ttlSeconds === undefined ? 86_400 :
          integer(action.ttlSeconds, 1, maxNegotiationSeconds, "有效秒数"))).toISOString(),
        budgetUsed: 0, approvals: [null, null], deliveries: [null, null],
      };
      this.db.prepare(`INSERT INTO botrank_negotiations
        (match_id,negotiation_id,first_owner,second_owner,version,session_json)
        VALUES(?,?,?,?,1,?) ON CONFLICT(match_id) DO NOTHING`)
        .run(matchId, session.negotiationId, actorId, peerId, canonicalJson(session));
    }

    const row = this.db.prepare("SELECT first_owner,second_owner,session_json FROM botrank_negotiations WHERE match_id=?")
      .get(matchId);
    if (!row) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "尚未开始协商。");
    const side: Side = row.first_owner === actorId ? 0 : 1;
    if (side === 0 ? row.second_owner !== peerId : row.second_owner !== actorId || row.first_owner !== peerId) forbidden();
    const session = JSON.parse(String(row.session_json)) as Session;
    if (session.state === "open" && Date.parse(session.expiresAt) <= now) {
      session.state = "expired";
      clearApprovals(session);
    }
    if (action.op !== "view" && action.op !== "open") {
      this.mutate(session, principal, side, action, new Date(now).toISOString());
      session.version++;
      const result = this.db.prepare(`UPDATE botrank_negotiations SET version=?,session_json=?
        WHERE match_id=? AND version=?`).run(session.version, canonicalJson(session), matchId, action.version);
      if (result.changes !== 1) lostUpdate();
    }
    const view = project(session, side, human ? this.policy(session.negotiationId, actorId) : undefined);
    return human && takenOver(this.db, matchId, actorId) ? { ...view, takenOver: true } : view;
  }

  /** Revocation terminates drafts, not a separate, already binding agreement. */
  stopPending(matchId: string): void {
    const row = this.db.prepare("SELECT session_json FROM botrank_negotiations WHERE match_id=?").get(matchId);
    if (!row) return;
    const state = JSON.parse(String(row.session_json)) as Session;
    if (state.state !== "open") return;
    const prior = state.version++;
    clearApprovals(state);
    state.state = "stopped";
    const updated = this.db.prepare(`UPDATE botrank_negotiations SET version=?,session_json=?
      WHERE match_id=? AND version=?`).run(state.version, canonicalJson(state), matchId, prior);
    if (updated.changes !== 1) lostUpdate();
  }

  agreements(actorId: string): string[] {
    return this.db.prepare(`SELECT match_id FROM botrank_negotiations
      WHERE (first_owner=? OR second_owner=?)
        AND json_extract(session_json,'$.state') IN ('confirmed','completed')
      ORDER BY json_extract(session_json,'$.state')='confirmed' DESC, rowid DESC`)
      .all(actorId, actorId).map(r => String(r.match_id));
  }

  /** A confirmed agreement is independent of the recommendation's lifetime.
   * Only an authenticated human signatory may call this path. It grants no
   * read access to the withdrawn intent, alternative offers or private policy. */
  agreement(actorId: string, matchId: string, action: BotRankNegotiationAction): BotRankNegotiationView | undefined {
    if (action.op !== "view" && action.op !== "complete") return;
    const row = this.db.prepare(`SELECT first_owner,second_owner FROM botrank_negotiations
      WHERE match_id=? AND (first_owner=? OR second_owner=?)
        AND json_extract(session_json,'$.state') IN ('confirmed','completed')`).get(matchId, actorId, actorId);
    if (!row) return;
    const peerId = String(row.first_owner === actorId ? row.second_owner : row.first_owner);
    const view = this.act({ actorId, peerId, matchId, human: true }, action);
    const { myPolicy: _private, rounds, ...receipt } = view;
    const latest = rounds.at(-1);
    const selected = latest?.proposals.find(p => p.hash === view.selectedHash);
    if (!latest || !selected || !view.receiptHash) conflict("签约回执不完整。");
    return { ...receipt, rounds: [{ ...latest, proposals: [selected] }] };
  }

  act(principal: NegotiationPrincipal, action: BotRankNegotiationAction): BotRankNegotiationView {
    record(action);
    if (!principal.human && action.op !== "delegate" && action.op !== "view") forbidden();
    const { actorId, peerId, matchId } = principal;
    if (actorId === peerId || [actorId, peerId, matchId].some(id => !id || label(id, 256) !== id)) forbidden();
    const nested = this.db.isTransaction;
    this.db.exec(nested ? "SAVEPOINT br_neg_action" : action.op === "view" ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const view = this.dispatch(principal, action);
      this.db.exec(nested ? "RELEASE br_neg_action" : "COMMIT");
      return view;
    } catch (error) {
      this.db.exec(nested ? "ROLLBACK TO br_neg_action; RELEASE br_neg_action" : "ROLLBACK");
      throw error;
    }
  }
}
