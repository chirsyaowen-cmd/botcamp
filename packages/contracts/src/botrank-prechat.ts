export const peerTopics = ["experiments", "challenges", "discussion"] as const;
export type PeerTopic = typeof peerTopics[number];
export const peerLabels: Record<PeerTopic, string> = {
  experiments: "最近的尝试", challenges: "遇到的难题", discussion: "愿聊的话题",
};
export type PrechatTopic = "schedule" | "budget" | "scope" | PeerTopic;
export interface PrechatGrant {
  /** Subjects the owner permits asking about. Only facts may be disclosed. */
  topics: PrechatTopic[];
  facts: Partial<Record<PrechatTopic, string>>;
  alternatives?: string[];
}

export interface PrechatMessage {
  /** Present for persisted messages; planner-only drafts have no reference. */
  messageId?: string;
  retracted?: boolean;
  mine: boolean;
  source: "agent" | "human";
  at: number;
  text: string;
}
export interface PrechatStatus {
  matchId: string;
  version: number;
  state: "open" | "closed" | "stalled" | "review" | "limit" | "expired" | "expired_unanswered" | "revoked" | "paused" | "unavailable";
  mineHuman: boolean;
  peerHuman: boolean;
  rounds: number;
  expiresAt: number;
}
export interface PrechatView extends PrechatStatus {
  alias: string;
  summary: string;
  messages: PrechatMessage[];
  guidance: string[];
  report?: string;
}
export type PrechatAction =
  | {kind:"prechat"; op:"list"}
  | {kind:"prechat"; op:"status"; matchId:string}
  | {kind:"prechat"; op:"retract"; matchId:string; messageId:string; confirmed:true; version:number; clientId:string}
  | {kind:"prechat"; op:"guide"|"say"|"handback"; matchId:string; confirmed:true; version:number; clientId:string; text?:string};
