import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { extractFts5Tokens } from "@botcamp/content";
import { BotCampApiError, type PrechatAction, type PrechatMessage, type PrechatStatus, type PrechatView, type RankView } from "@botcamp/contracts";
import type { CloudLlmDriver } from "../cloud-llm-driver.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { profileConsent } from "./privacy-policy.js";
import { fieldLabel } from "./constraints.js";
import { automaticConditions } from "./condition-sources.js";
import { observeMatch, watchState } from "./watch.js";
import { invalid, keys, label } from "./market-validation.js";
import { defaultCommunicationBudget, defaultRounds } from "./negotiation.js";
import { contactStopped, planPrechat, prechatReport, type PrechatDecision, type PrechatInput } from "./prechat-agent.js";
import { authorizedGrant, getGrant, initGrants, isPeerGrant, peerConsent, peerFirst } from "./prechat-grant.js";
import { refreshPeerDiscovery } from "./peer-discovery.js";
import { botRankFor } from "./service.js";
import { prechatExpiry } from "./prechat-time.js";
import { hasMatchRoom, hiddenOpportunity, recommendations, resolveMatch } from "./recommend.js";
import { selectedCandidate } from "./search-context.js";
import { grantDeadline } from "./search-deadline.js";
import { suppressionFilter } from "./recommendation-rules.js";
import type { BotRankIndex } from "./retrieval.js";
import { contactAllowed, isPaused } from "./contact-policy.js";
import { access, atomic, blocked, decode, denied, digest, matchedImWrite, pairKey, stale, table, unavailable } from "./store.js";

type Side = 0 | 1;
type Pair<T> = [T,T];
interface Party {
  owner: string;
  intent: string;
  alias: string;
  summary: string;
  human: boolean;
}
interface Session {
  id: string;
  parties: Pair<Party>;
  version: number;
  state: PrechatStatus["state"];
  expires: number;
  turn: Side;
  rounds: number;
  bytes: number;
  due: number | null;
  queuedAt?: number;
  report?: string;
  peerFirst?: true;
  // Present only for an account-wide hold, never a paused listing. Only
  // the fact a turn was due survives, not the lease or generated answer.
  held?: { awaitingTurn: boolean };
}
const other = (side: Side) => side === 0 ? 1 : 0;
const messageId=(session:string,seq:number)=>"brp_"+digest(session,String(seq));
type Origin = PrechatMessage & {messageId:string; fields:string[]};
const nextTurn = 15_000;
export const farewellText = "感谢你的时间，这次需求已经解决了。希望以后有机会合作。";
export function claimFarewell(db:DatabaseSync,owner:string,id:string,agent:string,version:number) {
  return db.prepare(`INSERT INTO br_prechat_receipts(owner,client,fingerprint)
    VALUES(?,?,?) ON CONFLICT(owner,client) DO NOTHING`)
    .run(owner,"close:"+id,digest(agent,id,String(version),farewellText)).changes===1;
}
// Retrieval intentionally includes recent listings of the right role. Before
// contacting one, require evidence of the actual subject, even if timing,
// location or price happens to match. Other details may still be UNKNOWN.
const subjects = ["skill","activity","product","industry","capability"].map(fieldLabel);
// Retrieval also returns recent listings. For a peer conversation, require
// evidence in the two reviewed introductions, excluding generic question
// wording. Private guidance and disclosures cannot influence this decision.
function peerSubjects(summary:string) {
  const topic=summary.normalize("NFKC").toLowerCase()
    .replace(/(?:我|最近|现在|希望|想要?|很高兴|认识|几位|几个|一些|一起|了解|结识|寻找|找|同行|伙伴|朋友|同学|的人|大家|聊聊?|交流|分享|经验|尝试|在试|试过|什么|难题|遇到|话题|方向|做过|正在|在做|做|产品|项目|创业者|愿意|可以|试试|相关)/gu," ");
  return extractFts5Tokens(topic).filter(token=>token.length>1 && !/^(?:\d+|the|and|for|our|to|in|my|we|you|meet|with|are|work|working|on|about|discuss|people)$/u.test(token));
}
function hasSharedSubject(db:DatabaseSync, {mine,peer,decision}:ReturnType<typeof resolveMatch>) {
  const a=decode(mine), b=decode(peer);
  if (!!a.profileIdentity!==!!b.profileIdentity || a.domain!==b.domain || !decision.satisfied.includes(fieldLabel("role"))) return false;
  if (peerFirst(db,mine.id) || peerFirst(db,peer.id)) {
    if (!a.profileIdentity || a.domain!=="custom" || a.role!=="buddy" || b.role!=="buddy" ||
        !peerConsent(db,mine.id) || !peerConsent(db,peer.id) || !contactAllowed(db,mine,peer,"peer-prechat")) return false;
    const words=new Set(peerSubjects(mine.summary));
    return peerSubjects(peer.summary).some(token=>words.has(token));
  }
  if (!contactAllowed(db,mine,peer)) return false;
  // contactAllowed already verifies the two versioned policies agree.
  const topic=db.prepare("SELECT json_extract(policy,'$.topic') AS topic FROM br_intro_grants WHERE intent=?").get(mine.id);
  return !!topic?.topic || subjects.some(label=>decision.satisfied.includes(label)) ||
    a.needs.some(need=>b.offers.includes(need)) || b.needs.some(need=>a.offers.includes(need));
}

const instances = new WeakMap<PlatformStore,Prechats>();
export function prechats(store: PlatformStore) {
  let existing = instances.get(store);
  if (!existing) {
    existing = new Prechats(store);
    instances.set(store, existing);
  }
  return existing;
}

export function stopBlockedPrechats(store: PlatformStore, owner: string, peer: string) {
  if (table(store.getDatabaseHandle(), "br_prechats")) prechats(store).stopPair(owner,peer);
}

// The maintenance loop also runs on databases with no matching activity.
export function sweepPrechats(store: PlatformStore, now: number, driver: CloudLlmDriver) {
  if (!instances.has(store) && !table(store.getDatabaseHandle(), "br_prechats")) return;
  return prechats(store).tick(now, driver);
}

function schema(db: DatabaseSync) {
  initGrants(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS br_prechat_resumes(
      owner TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE, cutoff INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS br_prechat_revisions(intent TEXT PRIMARY KEY, root TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS br_prechat_root ON br_prechat_revisions(root);
    CREATE TABLE IF NOT EXISTS br_prechats(
      id TEXT PRIMARY KEY, first_intent TEXT NOT NULL, second_intent TEXT NOT NULL,
      first_owner TEXT NOT NULL, second_owner TEXT NOT NULL, version INTEGER NOT NULL,
      due INTEGER, expires INTEGER NOT NULL, state TEXT NOT NULL, updated INTEGER NOT NULL,
      lease TEXT, session_json TEXT NOT NULL, CHECK(first_owner<>second_owner));
    CREATE INDEX IF NOT EXISTS br_chat_first ON br_prechats(first_owner,updated);
    CREATE INDEX IF NOT EXISTS br_chat_second ON br_prechats(second_owner,updated);
    CREATE INDEX IF NOT EXISTS br_chat_due ON br_prechats(state,due);
    CREATE INDEX IF NOT EXISTS br_chat_expiry ON br_prechats(state,expires);
    CREATE TABLE IF NOT EXISTS br_prechat_messages(
      session TEXT NOT NULL REFERENCES br_prechats(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
      side INTEGER NOT NULL, source TEXT NOT NULL CHECK(source IN ('human','agent')),
      body TEXT NOT NULL, sent INTEGER NOT NULL, PRIMARY KEY(session,seq));
    CREATE TABLE IF NOT EXISTS br_prechat_origins(
      session TEXT NOT NULL, seq INTEGER NOT NULL, authority TEXT NOT NULL, fields TEXT NOT NULL,
      PRIMARY KEY(session,seq), FOREIGN KEY(session,seq) REFERENCES br_prechat_messages(session,seq) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS br_prechat_private(
      session TEXT NOT NULL REFERENCES br_prechats(id) ON DELETE CASCADE, owner TEXT NOT NULL,
      seq INTEGER NOT NULL, note TEXT NOT NULL, PRIMARY KEY(session,owner,seq));
    CREATE TABLE IF NOT EXISTS br_prechat_receipts(
      owner TEXT NOT NULL, client TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(owner,client));
  `);
}

class Prechats {
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;

  constructor(store: PlatformStore) {
    this.store = store;
    this.db = store.getDatabaseHandle();
    schema(this.db);
  }

  private read(id: string): Session {
    const row = this.db.prepare("SELECT session_json FROM br_prechats WHERE id=?").get(id);
    if (!row) unavailable();
    return JSON.parse(String(row.session_json)) as Session;
  }

  private save(c: Session) {
    const previous = c.version++;
    const saved = this.db.prepare(`UPDATE br_prechats SET version=?,state=?,expires=?,due=?,updated=?,session_json=?,lease=NULL
      WHERE id=? AND version=?`).run(c.version,c.state,c.expires,c.due,Date.now(),JSON.stringify(c),c.id,previous);
    if (!saved.changes) stale();
  }

  // Only a delivery decision crosses the participants' private contexts.
  // A rule that ended after this turn was queued still invalidates that turn.
  private withheld({mine,peer}:ReturnType<typeof resolveMatch>, now:number, since?:number) {
    const suppressed=(a:typeof mine,b:typeof mine)=>rankContext(this.db,a.owner,a.scope,
      ()=>suppressionFilter(this.db,a.owner,now,since)(b.owner,a,[a,b]));
    // An inbox history read can reach this check outside the rank transaction.
    // Scope both private reads together, including on a read-only projection.
    const check=()=>suppressed(mine,peer) || suppressed(peer,mine);
    return this.db.isTransaction ? check() : atomic(this.db,check);
  }

  private credentials(c: Session, automaticAt?:number, transcript=false) {
    const [first,second] = c.parties;
    const match = resolveMatch(this.db,first.owner,access(this.db,first.owner,undefined,true),c.id);
    if ((!transcript && hasMatchRoom(this.db,c.id)) || !hasSharedSubject(this.db,match)) denied();
    const {mine,peer}=match;
    if (mine.id!==first.intent || peer.id!==second.intent || second.owner!==peer.owner) denied();
    if (!!c.peerFirst!==peerFirst(this.db,mine.id)) denied();
    if (c.peerFirst && automaticAt===undefined &&
        (this.withheld(match,Date.now()) || hiddenOpportunity(this.db,mine,peer,c.id))) denied();
    if (automaticAt!==undefined && (this.withheld(match,automaticAt,c.queuedAt??(c.due??automaticAt)-nextTurn) ||
      hiddenOpportunity(this.db,mine,peer,c.id))) {
      // Cancel internal work without moving either inbox or invalidating
      // the version held by someone writing a manual reply.
      c.due=null;
      this.db.prepare(`UPDATE br_prechats SET due=NULL,lease=NULL,session_json=?
        WHERE id=? AND version=?`).run(JSON.stringify(c),c.id,c.version);
      return;
    }
    const grants = c.parties.map(p=>{
      const g = authorizedGrant(this.store,p.intent,p.owner);
      if (!g) denied();
      return g;
    });
    const [a,b]=grants;
    if (!a || !b || this.store.isBlockedEitherDirection(a.agentId,second.owner) ||
        this.store.isBlockedEitherDirection(b.agentId,first.owner) ||
        this.store.isBlockedEitherDirection(a.agentId,b.agentId)) denied();
    return grants;
  }

  // Editing a listing produces a new BotRank id. An old editor cannot grant
  // again after another device narrowed consent, nor can a change of alias
  // open a fresh eight-turn conversation with the same matched listing.
  replacing(intent: string, previous: string, expected?:number) {
    const grant=this.db.prepare("SELECT version FROM br_prechat_grants WHERE intent=?").get(previous);
    if (expected!==undefined && expected!==(grant?.version??0)) stale("预聊授权已改变，请重新核对意图。");
    this.db.prepare(`INSERT INTO br_prechat_revisions(intent,root)
      VALUES(?,COALESCE((SELECT root FROM br_prechat_revisions WHERE intent=?),?))`).run(intent,previous,previous);
  }

  private prior(a:string,b:string) {
    const root=(id:string)=>String(this.db.prepare("SELECT root FROM br_prechat_revisions WHERE intent=?").get(id)?.root??id);
    const first=root(a), second=root(b);
    return this.db.prepare(`SELECT c.id FROM br_prechats c
      LEFT JOIN br_prechat_revisions l ON c.first_intent=l.intent
      LEFT JOIN br_prechat_revisions r ON c.second_intent=r.intent
      WHERE COALESCE(l.root,c.first_intent) IN (?,?) AND COALESCE(r.root,c.second_intent) IN (?,?) LIMIT 1`)
      .get(first,second,first,second)?.id;
  }

  discover(owner: string, result: RankView, selected?:string, now=Date.now(), readOnly=false) {
    if (!result.intentId || !result.cards.length) return false;
    const local = authorizedGrant(this.store,result.intentId,owner);
    // Read the bounded slate once, including legacy rooms and existing
    // conversations that must remain visible after a grant has ended.
    const ids=result.cards.filter(card=>!card.external).map(card=>card.matchId);
    if(!ids.length)return false;
    const slots=ids.map(()=>"?").join(",");
    const grouped=new Set(table(this.db,"br_group_rooms") ? this.db.prepare(
      `SELECT pair FROM br_group_rooms WHERE pair IN (${slots})`).all(...ids).map(row=>row.pair) : []);
    const chats=new Set(this.db.prepare(
      `SELECT id FROM br_prechats WHERE id IN (${slots})`).all(...ids).map(row=>row.id));
    for (const card of result.cards) {
      if (card.external || grouped.has(card.matchId)) continue;
      if (card.negotiationId && !this.db.prepare(`SELECT 1 FROM botrank_negotiations
        WHERE match_id=? AND json_extract(session_json,'$.state') IN ('stopped','expired')`).get(card.matchId)) continue;
      const id = card.matchId;
      const existing=chats.has(id);
      if (existing) {
        card.prechatId=id;
        if (selected!==id) continue;
      }
      if (!local) continue;
      // Refreshes from either account must not restart the remaining backlog.
      // A newly published listing belongs to a new selection.
      if (!selected && this.db.prepare(`SELECT 1 FROM br_matches m
        JOIN br_intents a ON m.a=a.id JOIN br_intents b ON m.b=b.id
        JOIN br_prechat_resumes r ON r.owner IN (a.owner,b.owner)
        WHERE m.id=? AND a.created<=r.cutoff AND b.created<=r.cutoff`).get(id)) continue;
      // Never take over an existing manually initiated privacy exchange or
      // reset its speaker, history, disclosure prompts or delivery count.
      if (table(this.db,"prechat_messages") && this.db.prepare(
        "SELECT 1 FROM prechat_messages WHERE match_id=? LIMIT 1").get(id)) continue;
      if (table(this.db,"prechat_controls") && this.db.prepare(
        "SELECT 1 FROM prechat_controls WHERE match_id=? LIMIT 1").get(id)) continue;
      const match = resolveMatch(this.db,owner,access(this.db,owner),id);
      if (!hasSharedSubject(this.db,match)) continue;
      const {mine,peer}=match;
      if (!existing && (mine.previous || peer.previous)) {
        const history=this.prior(mine.id,peer.id);
        if (history) {
          card.prechatId=String(history);
          continue;
        }
      }
      if(readOnly)continue;
      const remote = authorizedGrant(this.store,peer.id,peer.owner);
      if (!remote || mine.id!==result.intentId) continue;
      if (this.withheld(match,now)) continue;
      const expires=Math.min(grantDeadline(this.db,mine.id),grantDeadline(this.db,peer.id),
        prechatExpiry(now,mine.summary+" "+(local.prechat.facts.schedule??""),mine.expires),
        prechatExpiry(now,peer.summary+" "+(remote.prechat.facts.schedule??""),peer.expires));
      if (expires<=now) continue;
      if (existing) {
        const c=this.read(id);
        if (c.state!=="paused" || !c.held) continue;
        c.expires=Math.min(c.expires,expires);
        if (c.expires<=now) {
          this.expire(c);
          continue;
        }
        c.state="open";
        c.due=c.held.awaitingTurn && !c.parties[c.turn].human ? now+nextTurn : null;
        delete c.held;
        this.save(c);
        return true;
      }
      const conversational=isPeerGrant(local.prechat);
      // When only one party approved an answer, let the question-only
      // participant open. Do not depend on publication or sweep order.
      const peerOpens=conversational ? Object.keys(local.prechat.facts).length>0 &&
        !Object.keys(remote.prechat.facts).length : decode(peer).role==="demand";
      const rows = peerOpens ? [peer,mine] : [mine,peer];
      const parties = rows.map(r=>({intent:r.id,owner:r.owner,alias:r.alias,summary:r.summary,human:false})) as Pair<Party>;
      const c: Session={id,parties,version:1,expires,state:"open",turn:0,rounds:0,bytes:0,queuedAt:now,due:now+5_000};
      if (conversational) c.peerFirst=true;
      this.db.prepare(`INSERT INTO br_prechats(id,first_intent,second_intent,first_owner,second_owner,
        version,due,expires,state,updated,session_json) VALUES(?,?,?,?,?,1,?,?,'open',?,?) ON CONFLICT(id) DO NOTHING`)
        .run(id,parties[0].intent,parties[1].intent,parties[0].owner,parties[1].owner,c.due,expires,now,JSON.stringify(c));
      card.prechatId=id;
      if (selected) return true;
    }
    return false;
  }

  // A changed grant cancels any in-flight decision. Never reset the original
  // clock, turn, takeover or budget. Revoked and stopped sessions stay closed.
  changed(intentId: string, reason: "grant"|"revoked"|"paused") {
    const rows=this.db.prepare(`SELECT id FROM br_prechats WHERE (first_intent=? OR second_intent=?)
      AND state IN ('open','review','stalled','limit','paused')`).all(intentId,intentId);
    for (const row of rows) {
      const c=this.read(String(row.id));
      if (c.state==="paused" && !c.held && reason!=="revoked") continue;
      if(c.report)delete c.report;
      if (reason==="grant") {
        const g=getGrant(this.db,intentId);
        if (g?.prechat.facts.schedule) c.expires=prechatExpiry(Date.now(),g.prechat.facts.schedule,c.expires);
        if (c.due!==null) c.due=Date.now()+nextTurn;
      } else {
        c.state=reason;
        c.due=null;
        delete c.held;
      }
      this.save(c);
    }
  }

  stopMatch(owner: string, id: string) {
    if (!this.db.prepare("SELECT 1 FROM br_prechats WHERE id=? AND state IN ('open','paused') AND (first_owner=? OR second_owner=?)")
      .get(id,owner,owner)) return;
    const c=this.read(id);
    c.state="unavailable";
    delete c.held;
    c.due=null;
    this.save(c);
  }

  pauseOwner(owner: string) {
    const rows=this.db.prepare(`SELECT id FROM br_prechats WHERE state IN ('open','review','stalled','limit')
      AND (first_owner=? OR second_owner=?)`).all(owner,owner);
    for (const row of rows) {
      const c=this.read(String(row.id));
      if (c.state==="open") {
        c.held={awaitingTurn:c.due!==null};
        c.state="paused";
        c.due=null;
      }
      this.save(c);
    }
  }

  // Service caller owns the pause transaction. A selection already made by
  // introductions also consumes this turn, even if the group was just joined.
  resumeOwner(owner:string, now:number, allowContact:boolean, index:BotRankIndex, chosen?:string) {
    if (isPaused(this.db,owner)) return;
    this.db.prepare(`INSERT INTO br_prechat_resumes(owner,cutoff) VALUES(?,?)
      ON CONFLICT(owner) DO UPDATE SET cutoff=excluded.cutoff`).run(owner,now);
    if ((!allowContact && !chosen) || (chosen && hasMatchRoom(this.db,chosen))) return;
    const scope=access(this.db,owner,undefined,true);
    const rows=this.db.prepare(`SELECT i.id FROM br_intents i JOIN br_prechat_grants g ON g.intent=i.id
      WHERE i.scope='members' AND i.owner=? AND i.status='active' AND i.version=? AND i.expires>?
        AND g.autonomy<>'none'`).all(owner,scope.version,now);
    const ranked=rows.flatMap(row=>{
      const intentId=String(row.id);
      if (!authorizedGrant(this.store,intentId,owner)) return [];
      // Filter before the recommender coalesces multiple listings by owner.
      return recommendations(this.store,index,owner,scope,intentId,undefined,
        peer=>(!chosen || pairKey(scope.scope,intentId,peer.id)===chosen) &&
          !!authorizedGrant(this.store,peer.id,peer.owner)).cards.map(card=>({intentId,card}));
    });
    for (const {intentId,card} of ranked.sort((a,b)=>b.card.score-a.card.score || a.card.matchId.localeCompare(b.card.matchId))) {
      if (this.discover(owner,{intentId,intents:[],cards:[card]},card.matchId,now)) break;
    }
  }

  stopPair(a: string, b: string) {
    const rows=this.db.prepare(`SELECT id FROM br_prechats WHERE state IN ('open','stalled','limit','review','paused')
      AND ((first_owner=? AND second_owner=?) OR (first_owner=? AND second_owner=?))`).all(a,b,b,a);
    for (const row of rows) {
      const c=this.read(String(row.id));
      c.state="unavailable";
      delete c.held;
      c.due=null;
      this.save(c);
    }
  }

  private messages(c: Session, side: Side, visibleOnly=false): PrechatMessage[] {
    const rows=visibleOnly && c.peerFirst ? this.db.prepare(`SELECT m.* FROM br_prechat_messages m
      LEFT JOIN br_prechat_origins o ON o.session=m.session AND o.seq=m.seq
      WHERE m.session=? AND (m.side=? OR o.authority=?) ORDER BY m.seq`).all(c.id,side,this.authorization(c).key) :
      this.db.prepare("SELECT * FROM br_prechat_messages WHERE session=? ORDER BY seq").all(c.id);
    return rows
      .map(r=>({messageId:messageId(c.id,Number(r.seq)),mine:r.side===side,source:r.source as PrechatMessage["source"],
        text:r.body?String(r.body):"消息已撤回",...(!r.body?{retracted:true}:{}),at:Number(r.sent)}));
  }

  private authorization(c:Session) {
    const versions=c.parties.flatMap(p=>[getGrant(this.db,p.intent)?.version,
      profileConsent(this.db,{id:p.intent,owner:p.owner,scope:"members"})?.revision]);
    return {key:digest(c.id,JSON.stringify(versions)),initial:versions.every(v=>v===1 || v===undefined)};
  }

  private authorized(owner:string,id:string,agent:boolean) {
    const c=this.read(id);
    const side=c.parties[0].owner===owner?0:1;
    if(c.parties[side].owner!==owner || (agent && c.parties[side].human) ||
       c.expires<=Date.now() || !["open","stalled","review","limit"].includes(c.state))denied();
    this.credentials(c);
    return {c,side} as const;
  }

  watch(owner:string,id:string) {
    this.authorized(owner,id,true);
    return watchState(this.store,owner,id,{delegated:true});
  }

  watchUntil(owner:string,id:string) {
    try {return this.authorized(owner,id,true).c.expires;}
    catch(error){
      if(error instanceof BotCampApiError && [403,404].includes(error.httpStatus))return 0;
      throw error;
    }
  }

  // This read neither advances the clock nor returns private guidance. The
  // sender and reference are resolved by the session's immutable sequence.
  evidence(owner:string,id:string,delegated:boolean):Origin[] {
    try {
      const {c,side}=this.authorized(owner,id,delegated);
      const grant=this.authorization(c);
      const rows=this.db.prepare(`SELECT m.*,o.authority,o.fields FROM br_prechat_messages m
        LEFT JOIN br_prechat_origins o ON o.session=m.session AND o.seq=m.seq
        WHERE m.session=? ORDER BY m.seq`).all(id);
      return rows.flatMap(row=>{
        // A pre-migration quote is reusable only on unmodified original grants.
        if(row.authority?row.authority!==grant.key:!grant.initial)return [];
        const source=row.source as PrechatMessage["source"],text=String(row.body);
        const fields=row.fields?JSON.parse(String(row.fields)) as string[]:automaticConditions(text,source).map(f=>f.key);
        return [{messageId:messageId(id,Number(row.seq)),mine:row.side===side,source,text,fields,at:Number(row.sent),
          ...(!text?{retracted:true}:{})}];
      });
    }catch(error){
      if(error instanceof BotCampApiError && [403,404].includes(error.httpStatus))return [];
      throw error;
    }
  }

  private notes(c: Session, side: Side) {
    return this.db.prepare("SELECT note FROM br_prechat_private WHERE session=? AND owner=? ORDER BY seq")
      .all(c.id,c.parties[side].owner).map(r=>String(r.note));
  }

  private status(c: Session, side: Side): PrechatStatus {
    return {matchId:c.id,version:c.version,state:c.state,expiresAt:c.expires,rounds:c.rounds,
      mineHuman:c.parties[side].human,peerHuman:c.parties[other(side)].human};
  }

  private view(c: Session, side: Side): PrechatView {
    const peer=c.parties[other(side)];
    let report=c.report;
    if (c.peerFirst) {
      // A participant may still retract their own message. Do not expose the
      // other person's words or a cached profile through an expired link.
      try {
        if (c.expires<=Date.now() || c.state==="revoked" || c.state==="paused") denied();
        this.credentials(c,undefined,true);
      } catch(error) {
        if (!(error instanceof BotCampApiError)) throw error;
        return {...this.status(c,side),state:c.state==="open"?"unavailable":c.state,alias:"同行",summary:"",
          messages:this.messages(c,side).filter(m=>m.mine),guidance:this.notes(c,side)};
      }
    }
    if(report && !["expired","expired_unanswered"].includes(c.state)){
      try {this.authorized(c.parties[side].owner,c.id,false);}
      catch(e){if(!(e instanceof BotCampApiError))throw e;report=undefined;}
    }
    return {...this.status(c,side),alias:peer.alias,summary:peer.summary,
      messages:this.messages(c,side,true),guidance:this.notes(c,side),...(report?{report}:{})};
  }

  private notify(c: Session, side: Side, body: string) {
    const owner=c.parties[side].owner;
    const bot=this.store.projectReviews.main(owner);
    if (!bot) denied();
    matchedImWrite(this.db,c.parties.map(p=>p.owner),()=>{
      const {thread,memberActorIds:members}=this.store.createOrGetDirectThread(owner,bot.handle);
      if (thread.thread_kind!=="direct" || thread.is_agent_task || members.length!==2 ||
        !members.includes(owner) || !members.includes(bot.actor_id)) denied();
      const alias=c.parties[other(side)].alias;
      this.store.sendMessage({threadId:thread.thread_id,senderActorId:bot.actor_id,
        body:alias+" · "+body+"\n请在「消息 → Agent 沟通中」查看。",excerptReceipt:true,
        clientMessageId:"prechat:"+digest(c.id,owner,String(c.version),body)});
      return undefined;
    });
  }

  private append(c: Session, side: Side, source: PrechatMessage["source"], text: string, now: number) {
    this.db.prepare("INSERT INTO br_prechat_messages(session,seq,side,source,body,sent) VALUES(?,?,?,?,?,?)")
      .run(c.id,c.version,side,source,text,now);
    this.db.prepare("INSERT INTO br_prechat_origins(session,seq,authority,fields) VALUES(?,?,?,?)")
      .run(c.id,c.version,this.authorization(c).key,JSON.stringify(automaticConditions(text,source).map(f=>f.key)));
    c.turn=other(side);
    c.due=c.state==="open" && !c.parties[c.turn].human ? now+nextTurn : null;
    c.queuedAt=now;
  }

  private observe(c:Session,side:Side,retracted=false) {
    observeMatch(this.store,c.id,retracted);
    if (!c.peerFirst) return;
    botRankFor(this.store).introductions.onPeerExchange(c.parties[side].owner,c.id,retracted);
    if (!retracted) refreshPeerDiscovery(this.store,c.id);
  }

  // The owner has confirmed a specific match. Run inside the same transaction
  // as the version check and retirement of the listing, while both grants can
  // still be verified. No asynchronous work can send a belated farewell.
  resolveSearch(owner: string, intentId: string, selectedMatchId: string) {
    const selected=selectedCandidate(this.store,owner,intentId,label(selectedMatchId,128));
    const rows=this.db.prepare(`SELECT id FROM br_prechats WHERE state='open' AND
      ((first_intent=? AND first_owner=?) OR (second_intent=? AND second_owner=?)) ORDER BY id`)
      .all(intentId,owner,intentId,owner);
    let sent=0;
    for (const row of rows) {
      const c=this.read(String(row.id));
      if (c.state!=="open") continue;
      if (c.expires<=Date.now()) {
        this.expire(c);
        continue;
      }
      const side=c.parties[0].owner===owner ? 0 : 1;
      if (c.parties[side].intent!==intentId || c.parties[side].owner!==owner) denied();
      if (c.parties[other(side)].owner!==selected.owner && this.farewell(c,side)) sent++;
      c.state="closed";
      c.due=null;
      this.save(c); // Fences a leased turn, even if no message was permitted.
    }
    return sent;
  }

  private farewell(c: Session, side: Side) {
    if (c.peerFirst) return false;
    const text=farewellText;
    const bytes=Buffer.byteLength(text);
    if (c.parties.some(p=>p.human) || c.rounds>=defaultRounds || c.bytes+bytes>defaultCommunicationBudget) return false;
    const history=this.messages(c,side);
    // An unsent opener is not a conversation. Do not initiate contact just
    // to say goodbye, or override a participant's request to stop.
    if (!history.some(m=>!m.retracted) || contactStopped(history,this.notes(c,side)) ||
        contactStopped(history,this.notes(c,other(side)))) return false;
    let grant;
    try { grant=this.credentials(c,Date.now())?.[side]; }
    catch (error) {
      if (error instanceof BotCampApiError) return false;
      throw error;
    }
    const now=Date.now();
    if (!grant || c.expires<=now) return false;
    if (!claimFarewell(this.db,c.parties[side].owner,c.id,grant.agentId,c.version)) return false;
    this.append(c,side,"agent",text,now);
    c.bytes+=bytes;
    c.rounds++;
    return true;
  }

  private expire(c: Session) {
    delete c.held;
    const speakers=this.db.prepare("SELECT DISTINCT side FROM br_prechat_messages WHERE session=?").all(c.id).length;
    c.state=speakers && (!c.peerFirst || speakers===1) ? "expired_unanswered" : "expired";
    c.report=c.state==="expired_unanswered" ? "到期未回复，预聊已结束。这不表示拒绝。" : speakers?"预聊已到期。":"预聊已到期，未发送消息。";
    c.due=null;
    this.save(c);
  }

  request(owner: string, a: PrechatAction, delegated: boolean): RankView {
    const out: RankView={intents:[],cards:[]};
    if (delegated && a.op!=="status") denied();
    if (a.op==="list") {
      const rows=this.db.prepare(`SELECT session_json FROM br_prechats WHERE first_owner=? OR second_owner=?
        ORDER BY updated DESC,id`).all(owner,owner);
      out.preChats=rows.flatMap(r=>{
        const c=JSON.parse(String(r.session_json)) as Session;
        const side=c.parties[0].owner===owner ? 0 : 1;
        if (blocked(this.db,owner,c.parties[other(side)].owner,"members")) return [];
        if ((c.state==="open" || c.held) && c.expires<=Date.now()) this.expire(c);
        return [this.view(c,side)];
      });
      return out;
    }
    const c=this.read(label(a.matchId,128));
    const side: Side=c.parties[0].owner===owner ? 0 : 1;
    const me=c.parties[side];
    if (me.owner!==owner || blocked(this.db,owner,c.parties[other(side)].owner,"members")) denied();
    const now=Date.now();
    if (a.op==="status") {
      if ((c.state==="open" || c.held) && c.expires<=now) this.expire(c);
      if (delegated) {
        if (c.expires<=now || (c.peerFirst && me.human) || !["open","stalled","limit","review"].includes(c.state)) denied();
        this.credentials(c);
      }
      return {...out,prechatStatus:this.status(c,side)};
    }
    if (a.confirmed!==true || !["guide","say","handback","retract"].includes(a.op)) denied();
    keys(a,["kind","op","confirmed","matchId","clientId","version",
      ...(a.op==="handback"?[]:[a.op==="retract"?"messageId":"text"])]);
    const client=label(a.clientId,128);
    if (client.startsWith("close:")) invalid("请使用新的发送编号。");
    const text=a.op==="handback" ? "" : a.op==="retract" ? label(a.messageId,128) : label(a.text,1000);
    const hash=digest(c.id,a.op,text,String(a.version));
    const receipt=this.db.prepare("SELECT fingerprint FROM br_prechat_receipts WHERE owner=? AND client=?").get(owner,client);
    if (receipt) {
      if (receipt.fingerprint!==hash) stale("该发送编号已用于别的内容。");
      return {...out,preChat:this.view(c,side)};
    }
    if (c.version!==a.version) stale("这段预聊已有更新，请核对后再发送。");
    if(a.op!=="retract"){
      if (c.expires<=now || (c.state!=="open" && !(a.op==="say" && ["review","stalled","limit"].includes(c.state)))) denied();
      this.credentials(c);
    }
    if(a.op==="retract"){
      const original=this.db.prepare("SELECT seq,body,source FROM br_prechat_messages WHERE session=? AND side=?")
        .all(c.id,side).find(r=>messageId(c.id,Number(r.seq))===text);
      if(!original?.body)unavailable();
      const seq=Number(original.seq);
      // Retain a field tombstone even for a message sent before this migration.
      this.db.prepare("INSERT OR IGNORE INTO br_prechat_origins(session,seq,authority,fields) VALUES(?,?,?,?)")
        .run(c.id,seq,this.authorization(c).key,JSON.stringify(automaticConditions(String(original.body),
          original.source as PrechatMessage["source"]).map(f=>f.key)));
      this.db.prepare("UPDATE br_prechat_messages SET body='' WHERE session=? AND seq=? AND side=?").run(c.id,seq,side);
      c.due=null;
      if(c.held)c.held.awaitingTurn=false;
      if(c.report)c.report="预聊记录已有撤回，请重新核对。";
    }else if (a.op==="say") {
      // Transcript, control change, notice and idempotency receipt commit together.
      this.append(c,side,"human",text,now);
      if (c.state!=="open") c.report="自动预聊已停止。"+prechatReport(this.evidence(owner,c.id,false));
      if (!me.human) {
        me.human=true;
        if (!c.peerFirst) this.notify(c,other(side),"已由本人接管，后续请留意发言身份。");
      }
    } else if (a.op==="handback" || /^这段(?:预聊)?(?:请)?你(?:接着|继续)(?:帮我)?聊[吧。！!]?$/u.test(text)) {
      if (!me.human || c.rounds>=defaultRounds) denied();
      me.human=false;
      if (c.turn===side) {
        c.queuedAt=now;
        c.due=now+nextTurn;
      }
    } else {
      if (me.human && !/不要|不许|不能|别|不交还/u.test(text) && /交还|接着聊|继续聊|继续代聊|接手/u.test(text))
        invalid("如要恢复这段预聊，请明确说「这段你接着帮我聊」或点「交还给 Agent」。");
      this.db.prepare("INSERT INTO br_prechat_private(session,owner,seq,note) VALUES(?,?,?,?)")
        .run(c.id,owner,c.version,text);
      // A note may invalidate generation, but never initiates a new turn.
      if (c.due!==null && c.turn===side) c.due=now+nextTurn;
    }
    this.save(c);
    if(a.op==="say" || a.op==="retract")this.observe(c,side,a.op==="retract");
    this.db.prepare("INSERT INTO br_prechat_receipts(owner,client,fingerprint) VALUES(?,?,?)").run(owner,client,hash);
    return {...out,preChat:this.view(c,side)};
  }

  private scoped<T>(owner:string, work:()=>T) {
    return this.store.runAtomicTransaction(()=>rankContext(this.db,owner,"members",work));
  }

  private finish(c:Session, decision:PrechatDecision, now:number) {
    const {text}=decision;
    const sender=c.turn;
    let sent=false;
    if (text) {
      const bytes=Buffer.byteLength(text);
      if (c.rounds>=defaultRounds || bytes+c.bytes>defaultCommunicationBudget) {
        c.state="limit";
      } else {
        this.append(c,c.turn,"agent",text,now);
        sent=true;
        c.bytes+=bytes;
        c.rounds++;
        if (c.rounds===defaultRounds) c.state="limit";
      }
    } else c.due=null; // No valid response. Only a new inbound message can prompt another turn.
    if (decision.state && c.state==="open") c.state=decision.state;
    if (c.state!=="open") {
      c.due=null;
      const reason=c.state==="limit" ? (c.rounds===defaultRounds?"预聊已达 8 轮。":"预聊通信量已达上限。") :
        c.state==="stalled"?"暂无新的可行方案，已停止自动协商。":"自动预聊已停止，请本人核对。";
      c.report=c.peerFirst?reason:reason+prechatReport(this.evidence(c.parties[0].owner,c.id,false));
      // Searchable IM notices cannot hold a copy of revocable quotes.
      if (!c.peerFirst) for (const side of [0,1] as const) this.notify(c,side,reason);
    }
    this.save(c);
    if(sent)this.observe(c,sender);
  }

  private async advance(id:string, owner:string, now:number, driver?:CloudLlmDriver) {
    const lease=randomUUID();
    const pending=this.scoped(owner,()=>{
      const c=this.read(id);
      if ((c.state==="open" || c.held) && c.expires<=now) return this.expire(c);
      if (c.state!=="open") return;
      if (c.due===null || c.due>now || c.parties[c.turn].human) return;
      let grants;
      try { grants=this.credentials(c,Math.max(now,Date.now())); }
      catch(error) {
        if (!(error instanceof BotCampApiError)) throw error;
        c.state="unavailable"; c.due=null;
        this.save(c);
        return;
      }
      if (!grants) return;
      // A crash before commit cannot deliver a message. Reclaim only after
      // the bounded planning window, fencing the former worker by its lease.
      const locked=this.db.prepare(`UPDATE br_prechats SET lease=?,due=?
        WHERE id=? AND version=? AND due<=? AND state='open'`).run(lease,now+90_000,id,c.version,now);
      if (!locked.changes) return;
      const history=this.messages(c,c.turn);
      if (history.at(-1)?.mine || c.rounds>=defaultRounds) return this.finish(c,{},now);
      const g=grants[c.turn];
      if (!g) denied();
      const input:PrechatInput={owner:c.parties[c.turn].owner,agentId:g.agentId,
        autonomy:g.autonomy,grant:g.prechat,history,guidance:this.notes(c,c.turn),allowed:()=>allowed()};
      return {input,version:c.version,versions:grants.map(x=>x.version)};
    });
    if (!pending) return;
    const current=()=>{
      if (!this.db.prepare("SELECT 1 FROM br_prechats WHERE id=? AND version=? AND lease=?")
        .get(id,pending.version,lease)) return;
      const c=this.read(id);
      if (c.state!=="open" || c.expires<=Math.max(Date.now(),now) || c.parties[c.turn].human ||
          c.rounds>=defaultRounds || c.parties[c.turn].owner!==pending.input.owner) return;
      let fresh;
      try { fresh=this.credentials(c,Math.max(now,Date.now())); }
      catch (error) {
        if (!(error instanceof BotCampApiError)) throw error;
        c.state="unavailable"; c.due=null;
        this.save(c);
        return;
      }
      if (fresh?.every((g,i)=>g.version===pending.versions[i])) return c;
    };
    const allowed=()=>{
      try { return !!this.scoped(owner,current); }
      catch { return false; }
    };
    // Do not hold a transaction while consulting the owner's selected engine.
    const answer=await planPrechat(this.store,pending.input,driver);
    this.scoped(owner,()=>{
      const c=current();
      if (c) this.finish(c,answer,Math.max(now,Date.now()));
    });
  }

  async tick(now=Date.now(), driver?:CloudLlmDriver):Promise<void> {
    const due=this.db.prepare(`SELECT id,first_owner FROM br_prechats
      WHERE (state='open' AND (expires<=? OR due<=?)) OR
        (state='paused' AND expires<=? AND json_extract(session_json,'$.held') IS NOT NULL)
      ORDER BY expires,due LIMIT 64`).all(now,now,now);
    await Promise.all(due.map(row=>this.advance(String(row.id),String(row.first_owner),now,driver)));
  }
}
