import { BotCampApiError, type BotRankTerms } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { evidenceChat } from "../privacy.js";
import { contactAllowed, takenOver } from "./contact-policy.js";
import { normalizeCity, parseWindows } from "./intent-language.js";
import { BotRankNegotiations } from "./negotiation.js";
import { prechats } from "./prechat.js";
import { assertAllowed, resolveMatch } from "./recommend.js";
import { access, decode, digest, table } from "./store.js";

interface Condition {
  key: "schedule" | "price" | "scope" | "delivery";
  value: string;
  label: string;
}

export type ConditionSource = Condition & {
  speaker: "human" | "agent";
  version: string;
  text: string;
  confirmed: boolean;
} & (
  | { kind: "prechat"; messageId: string; round?: never }
  | { kind: "negotiation"; messageId?: never; round: number; terms: BotRankTerms }
);

const slot = /^(?:我|本人)?(?:确认|确定|改成|改为|改到|现在)?((?:本|这|下)?(?:星期|礼拜|周)[一二三四五六日天末]|本周|这周|下周|今天|明天|后天)(上午|中午|下午|晚上|早上|全天)?(?:我)?(?:已经|现在|确定|确实|都|还|仍然|还是)?(有空|有时间|没空|没有空|没时间|没有时间|不再有空|档期已满|档期满|能接活|可以接活|可接活|不能接活|接不了活)了?$/u;
const amount = /^(?:我的?|本人)?(?:确认)?(报价|预算|价格)(?:为|是|改为|调整为|[:：])?(\d{1,9}(?:\.\d{1,2})?)元$/u;
const prefix = "目前可确认的条件是「";
const suffix = "」。其他细节还需本人确认。";
export function termsReply(summary:string) {
  return prefix+summary+suffix;
}

// Match complete affirmative or negative statements conservatively. A date in
// a question, a third-party quotation or a request is never a confirmation.
export function statementConditions(text: string, agent=false): Condition[] {
  // The sender and the message ID have already been authenticated. Extract
  // only the part actually sent in the assistant's structured terms response.
  if (agent) {
    if (!text.startsWith(prefix) || !text.endsWith(suffix)) return [];
    text=text.slice(prefix.length,-suffix.length);
  }
  const result = new Map<string, Condition>();
  for (const sentence of text.normalize("NFKC").split(/[。!;\n]/u)) {
    if (/[?「」“”"]|如果|假如|要是|转述|听说|说[,：:]|他说|她说|对方说|举例|例如|不确定|可能|也许|未确认|还没确认/u.test(sentence)) continue;
    for (const part of sentence.split(",").map(s => s.replace(/\s/gu,""))) {
      const city = normalizeCity(part);
      const match = slot.exec(city!==part && part.startsWith(city) ? part.slice(city.length) : part);
      if (match?.[1] && match[3]) {
        const day = match[1].replace(/星期|礼拜/u,"周").replace("这周","本周").replace("周天","周日");
        const when = day + (match[2] ?? "");
        const value = match[3];
        const availability = /接.*活/u.test(value)
          ? (/不能|不了/u.test(value) ? "不能接活" : "能接活")
          : (/^有/u.test(value) ? "有空" : "没空");
        // Being available and agreeing to take a job are distinct claims.
        const key = availability.endsWith("接活") ? "scope" : "schedule";
        result.set(key, {key, value:when+availability, label:when+availability});
      }
      const price = amount.exec(part);
      if (price?.[1] && price[2]) {
        const label = price[1]+Number(price[2])+" 元";
        result.set("price", {key:"price", value:label, label});
      }
    }
  }
  return [...result.values()];
}

// A published time window can change even when the listing contains no
// explicit answer to a question. Never use this fallback for a statement.
export function summaryConditions(summary: string): Condition[] {
  const conditions = statementConditions(summary);
  if (!conditions.some(c => c.key==="schedule")) {
    const times = parseWindows(summary);
    if (times.length) conditions.push({key:"schedule", value:JSON.stringify(times), label:summary});
  }
  return conditions;
}

// The automatic channel sends a single labelled fact followed by a question
// or a qualification. An alternative proposal starts with a different line;
// neither its contents nor a question can be promoted to an answer.
export function automaticConditions(text:string, source:"human"|"agent"):Condition[] {
  if(source==="human")return statementConditions(text);
  const lines=text.split("\n");
  if(lines.length!==2 || !lines[0])return [];
  const schedule="档期与交期：", budget="预算与报价：";
  if(lines[0].startsWith(schedule))
    return statementConditions(lines[0].slice(schedule.length)).filter(c=>c.key==="schedule");
  if(lines[0].startsWith(budget)){
    const fact=lines[0].slice(budget.length);
    if(/^\d{1,9}(?:\.\d{1,2})?\s*元$/u.test(fact))return [{key:"price",value:fact.replace(/\s/g,""),label:fact}];
    return statementConditions(fact).filter(c=>c.key==="price");
  }
  return [];
}

function automatic(store:PlatformStore,owner:string,matchId:string,delegated:boolean):ConditionSource[] {
  const messages=prechats(store).evidence(owner,matchId,delegated);
  const seen=new Set<string>();
  const result:ConditionSource[]=[];
  for(const msg of messages.slice().reverse()){
    if(msg.mine || !msg.messageId)continue;
    const facts=automaticConditions(msg.text,msg.source);
    for(const key of msg.fields){
      if(seen.has(key))continue;
      seen.add(key);
      const fact=facts.find(c=>c.key===key);
      if(!fact || msg.retracted)continue;
      result.push({...fact,kind:"prechat",messageId:msg.messageId,text:msg.text,confirmed:true,
        speaker:msg.source,version:digest(matchId,msg.messageId,key,msg.source,msg.text)});
    }
    if(msg.fields.includes("schedule"))seen.add("scope");
  }
  return result;
}

function prechat(store: PlatformStore, owner: string, matchId: string, delegated: boolean) {
  const db = store.getDatabaseHandle();
  if (!table(db,"prechat_conditions")) return [];
  const chat = evidenceChat(store,owner,matchId,delegated);
  if (!chat?.authority) return [];
  const visible = new Map(chat.messages.map(m => [m.id,m]));
  // An automatic answer repeats the published summary. A later repetition
  // cannot undo what the owner has since said or withdrawn in this match.
  const rows = db.prepare(`SELECT m.id,m.seq,c.field FROM prechat_conditions c
    JOIN prechat_messages m ON m.id=c.message_id
    WHERE m.match_id=? AND m.sender=? AND c.authority=? AND m.permission IS NULL AND m.token IS NULL
    ORDER BY m.agent ASC,m.seq DESC`).all(matchId,chat.peer.id,chat.authority);
  const seen = new Set<string>();
  const out: ConditionSource[] = [];
  for (const row of rows) {
    const key = String(row.field);
    if (seen.has(key)) continue;
    seen.add(key);
    const msg = visible.get(String(row.id));
    if (!msg || msg.sender!==chat.peer.id || !("text" in msg) || "retracted" in msg) continue;
    const fact = statementConditions(msg.text,msg.agent).find(c => c.key===key);
    if (!fact) continue;
    out.push({...fact,kind:"prechat",messageId:msg.id,text:msg.text,confirmed:true,
      speaker:msg.agent ? "agent" : "human",
      version:digest(matchId,msg.id,String(row.seq),key,chat.authority,msg.text)});
  }
  return out;
}

function offerConditions(terms: BotRankTerms): Condition[] {
  const out = statementConditions(terms.scope).filter(c => c.key!=="price" || terms.priceMinor===undefined);
  if (!out.length) out.push({key:"scope", value:terms.scope, label:terms.scope});
  if (terms.priceMinor!==undefined && terms.currency) {
    const price = terms.priceMinor/100+" "+terms.currency+(terms.unit ? "/"+terms.unit : "");
    out.push({key:"price", value:price, label:"报价 "+price});
  }
  if (terms.deliveryDays!==undefined) {
    out.push({key:"delivery", value:String(terms.deliveryDays), label:"交期 "+terms.deliveryDays+" 天"});
  }
  return out;
}

export function currentConditions(store: PlatformStore, owner: string, matchId: string, delegated=false,
  circleId?: string): ConditionSource[] {
  const db = store.getDatabaseHandle();
  try {
    const g = access(db,owner,circleId);
    const {mine,peer,decision} = resolveMatch(db,owner,g,matchId);
    assertAllowed(db,mine,peer);
    if (table(db,"br_prechats") && db.prepare("SELECT 1 FROM br_prechats WHERE id=?").get(matchId))
      return automatic(store,owner,matchId,delegated);
    if (decode(mine).profileIdentity || decode(peer).profileIdentity)
      return prechat(store,owner,matchId,delegated);
    // Legacy transcripts remain in the archive during a contact hold. Do
    // not project them into recommendations or a delegated evidence read.
    if (decision.status!=="SATISFIED" || !contactAllowed(db,mine,peer) ||
        (delegated && takenOver(db,matchId,owner)) ||
        !db.prepare("SELECT 1 FROM br_matches WHERE id=? AND negotiation IS NOT NULL").get(matchId)) return [];
    const view = new BotRankNegotiations(db).act({actorId:owner,peerId:peer.owner,matchId,human:false},{op:"view"});
    if (view.state==="expired" || view.state==="stopped") return [];
    const round = view.rounds.findLast(r => !r.mine);
    if (!round) return [];
    // An offer is only a proposal, even if either party approved the package.
    return round.proposals.flatMap(({terms,hash}) => offerConditions(terms).map(fact => ({
      ...fact, kind:"negotiation" as const, round:round.round, speaker:round.source,
      text:Object.keys(terms).length===1 ? terms.scope : JSON.stringify(terms), terms,
      confirmed:false, version:digest(matchId,view.negotiationId,String(round.round),hash,fact.key)
    })));
  } catch (e) {
    if (e instanceof BotCampApiError && (e.httpStatus===403 || e.httpStatus===404)) return [];
    throw e;
  }
}
