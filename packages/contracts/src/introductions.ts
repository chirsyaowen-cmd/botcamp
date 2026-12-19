/** Only the owner can grant these permissions. An omitted deadline has no implied duration. */
export interface IntroductionGrant {
  topic:string;
  prechat:boolean;
  autoGroup:boolean;
  available:boolean;
  willing:boolean;
  confirmBy?:number;
}
export interface IntroductionRecord {
  recommendationStopped?:true;
  id:string;
  matchId:string;
  intentId:string;
  peer:{id:string;name:string};
  reason:string;
  expiresAt?:number;
  state:"ask"|"agreed"|"declined"|"withdrawn"|"expired"|"grouped";
  revision:number;
  room?:string;
  /** Only for an existing room, relative to the requesting owner. */
  newMatch?:boolean;
  messages:{mine:boolean;agent:boolean;body:string;at:string}[];
}
export interface IntroductionView {
  paused:boolean;
  unreadNewMatches:number;
  resumeAt?:number;
  suggestion?:string;
  grants:Record<string,IntroductionGrant & {revision:number}>;
  records:IntroductionRecord[];
}
export type IntroductionAction = {kind:"introductions"} & (
  | {op:"list"|"advance";intentId?:string}
  | {op:"grant";intentId:string;revision:number;grant:IntroductionGrant;confirmed:true}
  | {op:"decide";id:string;choice:"agree"|"decline"|"withdraw";revision:number;confirmed:true}
  | {op:"pause"|"resume";until?:number;clientId:string;confirmed:true}
);

// A quoted message, a question and a hypothetical are never instructions.
export function introductionCommand(body: string) {
  const command = body.normalize("NFKC").trim().replace(/[!。.]$/, "").replace(/\s+/gu, "");
  if (/^这周先别介绍(?:新人)?$/u.test(command)) return "week";
  if (/^(?:最近别给我介绍人|暂停认识新人)$/u.test(command)) return "pause";
  if (/^(?:可以继续介绍了|恢复认识新人)$/u.test(command)) return "resume";
  return undefined;
}
