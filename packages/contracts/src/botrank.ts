import type { PrechatAction, PrechatGrant, PrechatStatus, PrechatView } from "./botrank-prechat.js";
import type { IntroductionAction, IntroductionGrant, IntroductionView } from "./introductions.js";
import type { CollaborationFields } from "./collaboration-suggestion.js";
import type { BotRankConstraint, BotRankFacts, BotRankIntent, BotRankPreference, BotRankDomain, BotRankRole } from "./botrank-intent.js";
import type { BotRankAllocation, BotRankComparison, BotRankMarketInput, BotRankNegotiationAction, BotRankNegotiationView, BotRankWeights } from "./botrank-market.js";
import type { RankFeedback, RankTrace } from "./botrank-learning.js";
import type { PersonalRef } from "./personal-agent.js";
import type { CapabilityProfile } from "./botrank-capability.js";

/** The authenticated viewer is implicit. Only the server resolves a card to a person. */
export type RecommendationScope = "opportunity" | "pause" | "direction" | "person";
export type RecommendationFeedbackAction =
  | {kind:"feedbackList"}
  | {kind:"feedbackSet";scope:RecommendationScope;recommendationId:string;requestId:string}
  | {kind:"feedbackRestore";id:string;requestId:string};
export interface RecommendationRule {
  id: string;
  name: string;
  scope: RecommendationScope;
  direction?: string;
  /** Present only while an impression for this specific opportunity is still readable. */
  opportunitySummary?: string;
  startedAt: number;
  until?: number;
  active: boolean;
  source: "card" | "agent";
}

export interface RankReference { recommendationId: string; matchId: string }
/** Explicit, owner-only approval. None of these values belong in a RankView. */
export interface RankPrivacy {
  chat: boolean;
  group: boolean;
  project: string;
  ceiling: string;
  notes: string;
}
export interface RankCard extends RankReference {
  canGiveFeedback?: true;
  direction?: string;
  /** At least one side uses separate grants, so legacy negotiation is unavailable. */
  managed?: true;
  /** A profile link requires both participants to opt into current identity. */
  peer?: {id:string;name:string;hue:number};
  contactToken?:string;
  organizationName?: string;
  alias: string;
  summary: string;
  facts: BotRankFacts;
  capability?: CapabilityProfile;
  status: "SATISFIED" | "UNKNOWN";
  satisfied: string[];
  missing: string[];
  reasons: string[];
  next: string;
  samples: number;
  score: number;
  /** Only present if a short-lived signed introduction was imported. */
  external?: boolean;
  negotiationId?: string;
  prechatId?: string;
  questions?: string[];
}
export type SearchEnd = "expired" | "stopped" | "found";
export interface SearchStatus {
  intentId: string;
  revision: number;
  longTerm: boolean;
  expiresAt?: number;
  status: "matching" | "paused" | "ended";
  endReason?: SearchEnd;
}
export interface RankListing {
  peerFirst?: boolean;
  revision?: number;
  longTerm?: boolean;
  endReason?: SearchEnd;
  closedCount?: number;
  candidates?: {matchId:string;alias:string;summary:string}[];
  prechat?: PrechatGrant;
  grantVersion?: number;
  managed?: true;
  personalBound?: true;
  organizationName?: string;
  intentId: string;
  summary: string;
  alias: string;
  domain: BotRankDomain;
  role: BotRankRole;
  expiresAt: number;
  autonomy: BotRankIntent["autonomy"];
  disclosed: string[];
}
/** A reference can only be resolved again by its authorized viewer for this match. */
export interface RecommendationSource {
  sourceId: string;
  kind: "statement" | "profile" | "work" | "prechat" | "negotiation";
  condition: string;
  version: string;
  label: string;
  speaker: "human" | "agent";
  author: string;
  confirmed?: boolean;
  messageId?: string;
  round?: number;
  metric?: string;
}
export interface RecommendationEvidence {
  status: "available" | "unavailable";
  favorite: boolean;
  delegated: boolean;
  reason: string;
  pending: string[];
  sources: RecommendationSource[];
  inference?: { text:string; unknown:string; sourceIds:string[] };
  source?: RecommendationSource & {
    text:string; preview?:string; image?:string; url?:string; file?:string; filename?:string;
    profile?: { name:string; bio:string; face:number; doing:string; seek:string; career:string; education:string; experience:string };
  };
}
export interface RankView {
  searchStatus?: SearchStatus;
  ended?: RankListing[];
  preChats?: PrechatView[];
  preChat?: PrechatView;
  prechatStatus?: PrechatStatus;
  introductions?: IntroductionView;
  introductionPrompts?: {id:string;peer:{id:string;name:string};reason:string}[];
  evidence?: RecommendationEvidence;
  circleId?: string;
  intents: RankListing[];
  paused?: RankListing[];
  cards: RankCard[];
  history?: RankCard[];
  feedbackRules?: RecommendationRule[];
  feedbackReceipt?: RecommendationRule;
  learning?: boolean;
  draft?: BotRankIntent;
  draftCapability?: CapabilityProfile;
  draftId?: string;
  intentId?: string;
  negotiation?: BotRankNegotiationView;
  sample?: {sent:boolean;received:boolean;role:"supply"|"demand"};
  agreements?: { matchId:string; scope:string; state:"confirmed"|"completed"; completedByMe:boolean; at:string; issued?:{skill:string;contribution:CapabilityProfile["contribution"]} }[];
  credentials?: CapabilityProfile[];
  comparison?: BotRankComparison;
  allocation?: BotRankAllocation;
  trace?: RankTrace;
  envelope?: string;
  issuer?: string;
  notice?: string;
  localModel?: boolean;
  cloudModel?: boolean;
}

export type RankAction = {circleId?:string} & (
  | RecommendationFeedbackAction
  | PrechatAction
  | {kind:"searchHistory"}
  | {kind:"search";op:"status"|"time"|"continue"|"keep"|"stop"|"found"|"restart"|"cancel";intentId:string;
      revision?:number;confirmed?:true;expiresAt?:number;longTerm?:boolean;matchId?:string;requestId?:string}
  | {kind:"prechatGrant";intentId:string;version:number;previousRevision?:number;privacy?:RankPrivacy;autonomy:BotRankIntent["autonomy"];prechat?:PrechatGrant;confirmed:true}
  | IntroductionAction
  | {kind:"list";intentId?:string;readOnly?:boolean;weights?:BotRankWeights}
  | {kind:"preview";text:string;personalRef?:PersonalRef;agentId?:string;organization?:true;domain?:BotRankDomain;role?:BotRankRole;previousId?:string;fields?:Record<string,string>;
      constraints?:BotRankConstraint[];preferences?:BotRankPreference[];model?:"local"|"cloud";confirmed?:true;capability?:CapabilityProfile}
  | {kind:"publish";longTerm?:boolean;previousSearchRevision?:number;previousIntroductionRevision?:number;introduction?:IntroductionGrant;prechat?:PrechatGrant;previousGrantVersion?:number;draftId:string;summary:string;alias?:string;privacy?:RankPrivacy;
      /** Required when replacing a profile-based listing. Use the revision shown to the approving owner. */
      previousRevision?:number;disclosed:string[];expiresAt?:number;autonomy?:BotRankIntent["autonomy"];confirmed:true}
  | {kind:"suggestion";longTerm?:boolean;expiresAt?:number;introduction?:IntroductionGrant;prechat?:PrechatGrant;autonomy?:BotRankIntent["autonomy"];id:string;confirmed:true;decision:"dismiss"|"confirm";fields?:Omit<CollaborationFields,"alias"> & {alias?:string};privacy?:RankPrivacy}
  | {kind:"pause"|"resume";revision?:number;intentId:string;confirmed:true}
  | {kind:"withdraw";revision?:number;intentId:string;confirmed:true}
  | {kind:"consent";enabled:boolean;confirmed:true}
  | {kind:"evidence";matchId:string;recommendationId?:string;sourceId?:string}
  | {kind:"watchPrechat";matchId:string;confirmed:true}
  | {kind:"favorite";matchId:string;recommendationId?:string;enabled:boolean;confirmed:true}
  | {kind:"feedback";recommendationId:string;feedback:RankFeedback}
  | {kind:"trace";recommendationId:string}
  | {kind:"negotiate";matchId:string;action:BotRankNegotiationAction;confirmed?:true}
  | {kind:"ask";contactToken?:string;matchId:string;confirmed:true}
  | {kind:"arrange";matchIds:string[];capacity:number}
  | {kind:"sample";matchId:string;op:"view"|"sent"|"received";confirmed?:true}
  | {kind:"agreements"}
  | {kind:"agreement";matchId:string;action:BotRankNegotiationAction;confirmed?:true}
  | {kind:"attest";matchId:string;skill:string;contribution:CapabilityProfile["contribution"];confirmed:true}
  | {kind:"revokeAttestation";matchId:string;confirmed:true}
  | {kind:"credentials"}
  | {kind:"allocate";input:BotRankMarketInput}
  | {kind:"identity"}
  | {kind:"export";intentId:string;audience:string;confirmed:true}
  | {kind:"revokeExport";intentId:string;audience:string;confirmed:true}
  | {kind:"import";issuer:string;envelope:string;confirmed:true}
);
