/** Advisory allocation. A missing or undecided compatibility is never an assignable edge. */
export interface BotRankVertex {
  readonly id: string;
  readonly capacity?: number;
}

export interface BotRankEdge {
  readonly left: string;
  readonly right: string;
  readonly status: "SATISFIED" | "UNKNOWN" | "VIOLATED";
  /** Maximum units on this arc. The default of 1 prevents duplicate assignments. */
  readonly capacity?: number;
  /** Utility per unit. Stable preferences fall back to these individual scores only. */
  readonly leftUtility?: number;
  readonly rightUtility?: number;
  readonly weight?: number;
}

export interface BotRankMarketInput {
  readonly mode: "cardinality" | "weight" | "capacity" | "stable";
  readonly left: readonly BotRankVertex[];
  readonly right: readonly BotRankVertex[];
  readonly edges: readonly BotRankEdge[];
}

export interface BotRankAllocation {
  readonly assignments: readonly { left: string; right: string; units: number }[];
  readonly units: number;
  readonly totalWeight: number;
}

export type BotRankObjective = "costMinor" | "deliveryDays" | "quality" | "risk" | "reliability";
export type BotRankWeights = Partial<Record<BotRankObjective, number>>;

export interface BotRankPlan {
  readonly id: string;
  readonly status: BotRankEdge["status"];
  readonly costMinor?: number;
  readonly currency?: string;
  readonly deliveryDays?: number;
  /** Normalized scores, from 0 to 1. Unverified qualities cannot establish dominance. */
  readonly quality?: number;
  readonly risk?: number;
  readonly reliability?: number;
  readonly verified?: readonly ("quality" | "risk" | "reliability")[];
}
export interface BotRankComparison {
  readonly frontier: readonly string[];
  readonly dominated: readonly string[];
  readonly pending: readonly string[];
  readonly choices: readonly {
    readonly id: string;
    readonly reasons: readonly ("balanced" | "cheapest" | "fastest" | "safest")[];
    /** Comparable deltas relative to the balanced plan, omitted for missing data. */
    readonly extraCostMinor?: number;
    readonly extraDays?: number;
  }[];
}

export interface BotRankTerms {
  readonly scope: string;
  /** Price per unit, integer hundredths. The supported currencies have two minor digits. */
  readonly priceMinor?: number;
  readonly currency?: "CNY" | "USD" | "EUR" | "GBP";
  readonly quantity?: number;
  readonly unit?: string;
  readonly deliveryDays?: number;
  readonly quality?: string;
  readonly payment?: string;
  readonly afterSales?: string;
  readonly termDays?: number;
  readonly agentCostMinor?: number;
}

export interface BotRankPrivatePolicy {
  readonly currency?: BotRankTerms["currency"];
  readonly minPriceMinor?: number;
  readonly maxPriceMinor?: number;
  readonly minQuantity?: number;
  readonly maxQuantity?: number;
  readonly maxDeliveryDays?: number;
  readonly maxAgentCostMinor?: number;
  readonly required?: Partial<Pick<BotRankTerms, "scope" | "quality" | "payment" | "afterSales" | "unit" | "termDays">>;
  /** No automatic publication except for these exact, human-approved alternatives. */
  readonly alternatives?: readonly BotRankTerms[];
  readonly resource?: {
    readonly key: string;
    readonly capacity: number;
    readonly meter: "slot" | "quantity";
  };
}

export type BotRankNegotiationAction =
  | { readonly op: "view" }
  | { readonly op: "open"; readonly maxRounds?: number; readonly tokenBudget?: number; readonly ttlSeconds?: number }
  | { readonly op: "policy"; readonly version: number; readonly policy: BotRankPrivatePolicy }
  | { readonly op: "offer"; readonly version: number; readonly formal: boolean; readonly proposals: readonly BotRankTerms[] }
  | { readonly op: "delegate" | "stop" | "takeover" | "handback"; readonly version: number }
  | { readonly op: "confirm" | "complete"; readonly version: number; readonly hash: string };

export interface BotRankNegotiationView {
  readonly negotiationId: string;
  readonly matchId: string;
  readonly version: number;
  readonly state: "open" | "stopped" | "expired" | "confirmed" | "completed";
  readonly expiresAt: string;
  readonly maxRounds: number;
  readonly tokenBudget: number;
  /** Deterministic payload quota. The built-in negotiator invokes no LLM. */
  readonly budgetUsed: number;
  readonly rounds: readonly {
    readonly round: number;
    readonly mine: boolean;
    readonly source: "human" | "agent";
    readonly formal: boolean;
    readonly at: string;
    readonly proposals: readonly { readonly hash: string; readonly terms: BotRankTerms }[];
  }[];
  readonly confirmedByMe: boolean;
  readonly confirmedByPeer: boolean;
  readonly completedByMe: boolean;
  readonly completedByPeer: boolean;
  readonly selectedHash?: string;
  readonly receiptHash?: string;
  /** Visible to the owning human only. */
  readonly myPolicy?: BotRankPrivatePolicy;
  readonly takenOver?: true;
}
