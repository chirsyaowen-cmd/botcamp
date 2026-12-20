/** Private, normalized intent. Persist under the owner's access control; never return
 * another party's raw intent, prices or evidence with a recommendation. */
export type BotRankDomain = "trade" | "talent" | "sport" | "investment" | "agent" | "custom";
export type BotRankRole = "demand" | "supply" | "buddy";
export type BotRankValue = number | boolean | string;
export type BotRankFacts = Record<string, BotRankValue>;
export type BotRankStatus = "SATISFIED" | "VIOLATED" | "UNKNOWN";

export interface BotRankEvidence {
  field: string;
  source: "explicit" | "agent" | "history" | "third_party" | "verified";
  quote: string;
  /** UTF-16 offset in the original goal. Structured fields have no text offset. */
  offset?: number;
  confidence: number;
  confirmed: boolean;
}

export type BotRankPredicate =
  | {op: "eq" | "gt" | "gte" | "lt" | "lte"; field: string; value: BotRankValue}
  | {op: "between"; field: string; low: number; high: number; openLow?: boolean; openHigh?: boolean}
  | {op: "in"; field: string; values: BotRankValue[]};
export type BotRankConstraint =
  | BotRankPredicate
  | {op: "and" | "or"; items: BotRankConstraint[]}
  | {op: "not"; item: BotRankConstraint}
  | {op: "if"; when: BotRankConstraint; then: BotRankConstraint; otherwise?: BotRankConstraint};
export interface BotRankPreference {
  rule: BotRankConstraint;
  weight: number;
}

/** Intervals are half-open. Absolute intervals use Unix milliseconds, weekly
 * intervals use minutes from Monday in the specified UTC offset. */
export interface BotRankWindow {
  kind: "absolute" | "weekly";
  start: number;
  end: number;
  offsetMinutes: number;
  week?: number;
}
export interface BotRankPriceTier {
  minimum: number;
  unitPrice: number;
  currency: string;
  basis: string;
}
export interface BotRankCapability {
  name: string;
  contribution: "individual" | "team" | "agent" | "participant";
  verified: boolean;
}
export interface BotRankIntent {
  /** Server-normalized activity of a confirmed listing. */
  collaborationDirection?: {key:string; label:string};
  /** Only set by the server on explicitly confirmed, profile-based listings. */
  profileIdentity?: true;
  domain: BotRankDomain;
  role: BotRankRole;
  actorId?: string;
  agentId?: string;
  /** Managed circle issuer, displayed only for explicit organizational offers. */
  organizationName?: string;
  goal: string;
  offers: string[];
  needs: string[];
  /** Facts are claims about this party, not automatically verified attributes. */
  facts: BotRankFacts;
  /** Every constraint is evaluated against the counterparty, AND by default. */
  constraints: BotRankConstraint[];
  preferences: BotRankPreference[];
  windows: BotRankWindow[];
  tiers: BotRankPriceTier[];
  evidence: BotRankEvidence[];
  missing: string[];
  expiresAt?: number;
  confirmed: boolean;
  disclosure: "private" | "scope" | "public";
  autonomy: "none" | "clarify" | "propose";
}
export interface BotRankDecision {
  status: BotRankStatus;
  /** Value-free labels only. A caller may further redact for private policies. */
  satisfied: string[];
  missing: string[];
  conflicts: string[];
}
