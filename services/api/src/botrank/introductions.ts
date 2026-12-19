import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BotCampApiError, introductionCommand, type IntroductionAction, type IntroductionGrant,
  type IntroductionRecord, type IntroductionView, type RankView,
} from "@botcamp/contracts";
import { clean, invalid } from "../circle-rules.js";
import { initializeGroups, createMatchedRoom } from "../privacy-group.js";
import { introduceProfiles, privacyRequest } from "../privacy.js";
import { deadline } from "../notice-time.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { profileConsent } from "./privacy-policy.js";
import { isPostgres, pgNative } from "../storage/postgres.js";
import { invalidateContactQueue, isPaused, takenOver } from "./contact-policy.js";
import { suppressionFilter } from "./recommendation-rules.js";
import { prechats } from "./prechat.js";
import { grantDeadline } from "./search-deadline.js";
import { clearGrant, peerConsent, peerFirst } from "./prechat-grant.js";
import { discoveryDelivered, peerDiscovery } from "./peer-discovery.js";
import { evaluatePair } from "./constraints.js";
import type { BotRankNegotiations } from "./negotiation.js";
import { matchingSource, sourceFor } from "./personal.js";
import { recommendations, resolveMatch, subjectFor, taskFor } from "./recommend.js";
import type { BotRankIndex } from "./retrieval.js";
import { access, atomic, blocked, decode, denied, digest, learning, matchedImWrite, stale, unavailable, type IntentRow } from "./store.js";

type Grant = IntroductionGrant & {revision:number};
type Side = {row:IntentRow;grant:Grant};
type Pair = {id:string;match_id:string;deadline:number|null;room:string|null};
type Choice = {owner:string;intent:string;revision:number;choice:"pending"|"agree"|"decline"|"withdraw"};
type RecordRow = Pair & Choice & {peer:string;reason:string};
type Candidate = {a:Side;b:Side;matchId:string;finding?:IntroductionRecord["peerDiscovery"]};

function validate(raw:IntroductionGrant): IntroductionGrant {
  if (!raw || typeof raw !== "object") invalid("请核对授权。");
  const {prechat,autoGroup,willing,available,confirmBy}=raw;
  if (![prechat,autoGroup,willing,available].every(v=>typeof v==="boolean")) invalid("请分别核对意愿、时间和授权。");
  const topic=raw.topic===""?"":clean(raw.topic,60,"交流主题").normalize("NFKC");
  if (confirmBy!==undefined && (!Number.isSafeInteger(confirmBy) || confirmBy<=Date.now() || confirmBy>8.64e15))
    invalid("请核对本次建群确认的截止时间。");
  return {topic,prechat,autoGroup,willing,available,...(confirmBy===undefined?{}:{confirmBy})};
}

function allowed(g:IntroductionGrant,now?:number) {
  return g.available && g.willing && (g.prechat || g.autoGroup) && (now===undefined || g.confirmBy===undefined || g.confirmBy>now);
}

// A conversation grant enables only a future per-opportunity decision.
export const peerIntroduction={topic:"",prechat:true,willing:true,available:false,autoGroup:false};

// Keep one row per participant so that a choice, its revision, even its
// existence as a response, never changes the other participant's projection.
export class Introductions {
  private readonly store:PlatformStore;
  private readonly db:DatabaseSync;
  private readonly index:BotRankIndex;
  private readonly talks:BotRankNegotiations;
  constructor(store:PlatformStore,index:BotRankIndex,talks:BotRankNegotiations) {
    this.store=store;
    this.db=store.getDatabaseHandle();
    this.index=index;
    this.talks=talks;
    initializeGroups(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS br_intro_grants (
        intent TEXT PRIMARY KEY REFERENCES br_intents(id) ON DELETE CASCADE, owner TEXT NOT NULL,
        version INTEGER NOT NULL, fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, policy TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS br_intro_owner ON br_intro_grants(owner);
      CREATE TABLE IF NOT EXISTS br_intro_pairs (
        id TEXT PRIMARY KEY, match_id TEXT NOT NULL UNIQUE, created INTEGER NOT NULL,
        deadline INTEGER, room TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS br_intro_choices (
        pair TEXT NOT NULL REFERENCES br_intro_pairs(id) ON DELETE CASCADE, owner TEXT NOT NULL,
        intent TEXT NOT NULL, peer TEXT NOT NULL, reason TEXT NOT NULL,
        choice TEXT NOT NULL DEFAULT 'pending', revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(pair,owner), CHECK(owner<>peer));
      CREATE INDEX IF NOT EXISTS br_intro_person ON br_intro_choices(owner,intent);
      CREATE TABLE IF NOT EXISTS br_intro_receipts (
        owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        client_id TEXT NOT NULL, command TEXT NOT NULL, reply TEXT NOT NULL, PRIMARY KEY(owner,client_id));
    `);
  }

  private grants(owner:string) {
    const rows=this.db.prepare(`SELECT g.* FROM br_intro_grants g JOIN br_intents i ON i.id=g.intent
      WHERE g.owner=? AND i.owner=g.owner AND i.scope='members' AND i.status IN ('active','draft')
      AND i.version=g.version AND i.fingerprint=g.fingerprint AND i.expires>?`).all(owner,Date.now());
    return Object.fromEntries(rows.map(r=>[String(r.intent),{...JSON.parse(String(r.policy)),revision:Number(r.revision)} as Grant]));
  }

  // A listing correction has a new ID. Never match by title, account or category.
  start(owner:string,intent:string,grant:IntroductionGrant) {
    const current=this.db.prepare("SELECT chat,auto_group FROM br_privacy WHERE intent=?").get(intent);
    if (current && (!!current.chat!==grant?.prechat || !!current.auto_group!==grant?.autoGroup)) denied();
    this.setGrant(owner,intent,0,grant,false,true);
  }

  usesGrants(a:string,b:string) {
    return !!this.db.prepare("SELECT 1 FROM br_intro_grants WHERE intent IN (?,?)").get(a,b);
  }

  // A change from the disclosure editor is a revision of the same authority.
  privacyChanged(owner:string,intent:string,p:{chat:boolean;group:boolean}) {
    const current=this.grants(owner)[intent];
    if (!current) return;
    this.setGrant(owner,intent,current.revision,{...current,prechat:p.chat,autoGroup:p.group},true);
  }

  prechatChanged(owner:string,intent:string,enabled:boolean) {
    const g=this.grants(owner)[intent];
    if (!g) {
      if (enabled && peerConsent(this.db,intent)) this.start(owner,intent,peerIntroduction);
      return;
    }
    // Disclosure revisions can change even when the yes/no flags are
    // identical. A new exchange must not reuse either person's old approval.
    if (enabled && peerFirst(this.db,intent)) this.invalidatePeerApprovals(owner,intent);
    const p=this.db.prepare("SELECT chat,auto_group FROM br_privacy WHERE intent=?").get(intent);
    this.privacyChanged(owner,intent,p ? {chat:!!p.chat,group:!!p.auto_group} : {chat:enabled,group:g.autoGroup});
  }

  private setGrant(owner:string,intent:string,revision:number,grant:IntroductionGrant,fromPrivacy=false,publishing=false) {
    const row=this.db.prepare(`SELECT * FROM br_intents WHERE id=? AND owner=? AND scope='members'
      AND status IN ('active','draft') AND fingerprint<>'' AND expires>?`).get(intent,owner,Date.now()) as unknown as IntentRow|undefined;
    if (!row || row.version!==access(this.db,owner,undefined,true).version) unavailable();
    const g=fromPrivacy ? grant : validate(grant);
    const old=this.grants(owner)[intent];
    const conversational=peerFirst(this.db,intent);
    // A peer exchange is never a standing grant to form groups. An old
    // permission editor cannot convert it into one or revive a revoked grant.
    if (conversational && (g.autoGroup || g.available || g.topic || g.confirmBy!==undefined ||
        (g.prechat && (!g.willing || !peerConsent(this.db,intent))))) denied();
    // Existing profile-based listings can opt in by reviewing and republishing
    // the intent with its current privacy revision. A stale device cannot
    // bootstrap a new policy over a more recent revocation.
    if (!old && !publishing && decode(row).profileIdentity) denied();
    const policy=JSON.stringify({...g,revision:undefined});
    if ((old?.revision??0)!==revision) {
      if (old && old.revision===revision+1 && JSON.stringify({...old,revision:undefined})===policy) return;
      stale();
    }
    if (old && JSON.stringify({...old,revision:undefined})===policy) return;
    if (old && old.topic!==g.topic) stale("变更交流主题请编辑意图，重新确认匹配条件。");
    if (row.status!=="active" && (g.autoGroup || g.prechat)) denied();
    const saved=this.db.prepare(`INSERT INTO br_intro_grants(intent,owner,version,fingerprint,revision,policy)
      VALUES(?,?,?,?,?,?) ON CONFLICT(intent) DO UPDATE SET revision=excluded.revision,policy=excluded.policy
      WHERE br_intro_grants.owner=excluded.owner AND br_intro_grants.revision=?`)
      .run(intent,owner,row.version,row.fingerprint,revision+1,policy,revision);
    if (!saved.changes) stale();
    if (!fromPrivacy && (g.prechat || g.autoGroup) && grantDeadline(this.db,intent)<=Date.now()){
      if(old?.prechat || old?.autoGroup)stale("授权已到期，请重新核对。");
      this.db.prepare("UPDATE br_searches SET grant_until=? WHERE intent=? AND end_reason=''")
        .run(Math.min(row.expires,Date.now()+90*86400000),intent);
    }
    if (decode(row).profileIdentity && !fromPrivacy && old) {
      // An explicit update supersedes stale permission editors on other devices.
      this.db.prepare(`UPDATE br_privacy SET chat=?,auto_group=?,revision=revision+1
        WHERE intent=?`)
        .run(Number(g.prechat),Number(g.autoGroup),intent);
    }
    if (old) {
      // Revocation invalidates any in-flight prechat plan. Re-enabling a
      // checkbox alone can never restore reviewed topics or the old device.
      if (!g.prechat && clearGrant(this.db,intent)) prechats(this.store).changed(intent,"revoked");
      else if (!conversational && (!g.available || !g.willing)) prechats(this.store).changed(intent,"paused");
      invalidateContactQueue(this.db,owner,intent);
      // Either participant may shorten confirmation. Never extend, reopen
      // or silently remove the deadline of an existing opportunity.
      if (g.confirmBy!==undefined) this.db.prepare(`UPDATE br_intro_pairs SET deadline=?
        WHERE room IS NULL AND (deadline IS NULL OR deadline>?) AND id IN
        (SELECT pair FROM br_intro_choices WHERE owner=? AND intent=?)`)
        .run(g.confirmBy,g.confirmBy,owner,intent);
      // Changing availability or withdrawing authority cancels old one-off
      // approvals. Neither an old click nor a later re-enable can restore them.
      const cancel=!allowed(g,Date.now()) || (old.autoGroup && !g.autoGroup);
      this.db.prepare(`UPDATE br_intro_choices SET revision=revision+1,
        choice=CASE WHEN ?=1 AND choice='agree' THEN 'withdraw' ELSE choice END
        WHERE owner=? AND intent=? AND pair IN (SELECT id FROM br_intro_pairs WHERE room IS NULL)`)
        .run(Number(cancel),owner,intent);
    }
    if (row.status==="active" && allowed(g,Date.now()) && (!fromPrivacy || old?.autoGroup!==g.autoGroup || old?.prechat!==g.prechat)) this.advance(owner,intent,true);
  }

  stopIntent(id:string) {
    const row=this.db.prepare("SELECT owner,policy FROM br_intro_grants WHERE intent=?").get(id);
    if (!row) return;
    const policy={...JSON.parse(String(row.policy)),prechat:false,autoGroup:false};
    this.db.prepare("UPDATE br_intro_grants SET policy=?, revision=revision+1 WHERE intent=?").run(JSON.stringify(policy),id);
    this.db.prepare(`UPDATE br_intro_choices SET choice='withdraw',revision=revision+1
      WHERE intent=? AND choice<>'decline' AND pair IN (SELECT id FROM br_intro_pairs WHERE room IS NULL)`).run(id);
    invalidateContactQueue(this.db,String(row.owner),id);
  }

  private side(row:IntentRow):Side|undefined {
    if(grantDeadline(this.db,row.id)<=Date.now())return;
    const saved=this.db.prepare(`SELECT policy,revision FROM br_intro_grants
      WHERE intent=? AND owner=? AND fingerprint=? AND version=?`).get(row.id,row.owner,row.fingerprint,row.version);
    if (!saved) return;
    const grant={...JSON.parse(String(saved.policy)),revision:Number(saved.revision)} as Grant;
    if (decode(row).profileIdentity) {
      const p=profileConsent(this.db,row);
      if (!p || grant.prechat!==!!p.chat || grant.autoGroup!==!!p.auto_group) return;
    }
    return {row,grant};
  }

  private compatibleSides(a:Side,b:Side,now?:number) {
    if (a.grant.topic!==b.grant.topic || !allowed(a.grant,now) || !allowed(b.grant,now)) return false;
    // A shared, explicitly reviewed topic is a real constraint for a social
    // exchange. Do not waive any other missing field or conflicting requirement.
    const left=decode(a.row),right=decode(b.row);
    if (a.grant.topic && left.domain==="custom" && right.domain==="custom" && left.role==="buddy" && right.role==="buddy"
        && !left.constraints.length && !right.constraints.length) {
      left.constraints.push({op:"eq",field:"exchangeTopic",value:a.grant.topic});
      right.facts.exchangeTopic=b.grant.topic;
    }
    return evaluatePair(left,right,now).status==="SATISFIED";
  }

  compatible(mine:IntentRow,peer:IntentRow) {
    const a=this.side(mine),b=this.side(peer);
    return !!a && !!b && this.compatibleSides(a,b);
  }

  private finding(mine:IntentRow,peer:IntentRow,matchId:string,delegated:boolean):IntroductionRecord["peerDiscovery"] {
    const received=peerDiscovery(this.store,mine,peer,matchId,delegated);
    if (delegated && !received) return;
    // Both participants may decide independently, even if only one brought
    // a concrete detail to the exchange. Never expose either person's choice.
    const evidence=received || rankContext(this.db,peer.owner,peer.scope,()=>
      peerDiscovery(this.store,peer,mine,matchId));
    if (!evidence) return;
    const {messageId,text,speaker}=evidence;
    const reason=received ? received.reason+received.pending.join("，")+"。" :
      `你${speaker==="agent"?"的 Agent":""}在预聊里提到「${text}」。是否愿意就此与对方交流，由你决定。`;
    return {messageId,text,speaker,reason,mine:!received,
      delivered:!!received && discoveryDelivered(this.db,mine.owner,matchId)};
  }

  private eligible(owner:string,matchId:string,now:number,delegated=false):Candidate|undefined {
    try {
      const {mine,peer}=resolveMatch(this.db,owner,access(this.db,owner,undefined,true),matchId);
      const a=this.side(mine),b=this.side(peer);
      if (!a || !b) return;
      const conversational=peerFirst(this.db,mine.id) || peerFirst(this.db,peer.id);
      if (conversational) {
        if ([a,b].some(s=>!s.grant.willing || !s.grant.prechat || s.grant.autoGroup ||
            !peerConsent(this.db,s.row.id))) return;
      } else if (!this.compatibleSides(a,b,now)) return;
      if (!!decode(mine).profileIdentity!==!!decode(peer).profileIdentity) return;
      for (const [row,other] of [[mine,peer],[peer,mine]] as const) {
        if (isPaused(this.db,row.owner) || grantDeadline(this.db,row.id)<=now || row.expires<=now || !decode(row).confirmed) return;
        // Check each member's own source in their row-security context. A
        // stale source may throw and be handled below, so restore the context
        // by rolling back this savepoint before handling that denial.
        if (atomic(this.db,()=>rankContext(this.db,row.owner,row.scope,()=>{
          if (suppressionFilter(this.db,row.owner,now)(other.owner,row,matchId)) return true;
          const source=sourceFor(this.db,row.owner,row.id);
          if (source) matchingSource(this.db,row.owner,source,undefined,true);
          return false;
        }))) return;
        const target=decode(other);
        const signal=learning(this.db).signal({scope:"members",viewerId:row.owner,matchId,intentId:row.id,
          domain:target.domain,task:taskFor(target),...subjectFor(target,other.owner,other.id,"members")});
        if (signal.hidden) return;
      }
      const main=this.store.projectReviews.main(mine.owner), otherMain=this.store.projectReviews.main(peer.owner);
      if (!main || !otherMain || this.store.isBlockedEitherDirection(main.actor_id,mine.owner) ||
        this.store.isBlockedEitherDirection(otherMain.actor_id,peer.owner) ||
        this.store.isBlockedEitherDirection(main.actor_id,peer.owner) ||
        this.store.isBlockedEitherDirection(otherMain.actor_id,mine.owner) ||
        this.store.isBlockedEitherDirection(main.actor_id,otherMain.actor_id)) return;
      if (!conversational) return {a,b,matchId};
      const finding=this.finding(mine,peer,matchId,delegated);
      if (finding) return {a,b,matchId,finding};
    } catch (e) {
      // Revoked sources, removed matches and blocks are private. The caller's
      // own decision is still recorded with exactly the same acknowledgement.
      if (e instanceof BotCampApiError && [403,404,409].includes(e.httpStatus)) return;
      throw e;
    }
  }

  private prechat({a,b,matchId}:Candidate) {
    // A reviewed topic grant (including its revocation tombstone) belongs
    // to the ordinary scheduled prechat service. Never start another channel.
    if (this.db.prepare("SELECT 1 FROM br_prechat_grants WHERE intent IN (?,?)").get(a.row.id,b.row.id)) return;
    if (decode(a.row).profileIdentity) {
      if (a.grant.prechat && b.grant.prechat) introduceProfiles(this.store,a.row.owner,matchId);
      return;
    }
    if (!a.grant.prechat || !b.grant.prechat ||
        this.db.prepare("SELECT 1 FROM botrank_negotiations WHERE match_id=?").get(matchId)) return;
    if ([a,b].some(s=>takenOver(this.db,matchId,s.row.owner) || !this.store.projectReviews.main(s.row.owner))) return;
    // The only automatic proposal is the reviewed, public listing text.
    // No private memory, advice, drafts or hidden fields enter this channel.
    const principal=(from:Side,to:Side)=>({actorId:from.row.owner,peerId:to.row.owner,matchId,human:true,socialExchange:true});
    let session=this.talks.act(principal(a,b),{op:"open"});
    for (const [from,to] of [[a,b],[b,a]] as const) {
      const p=principal(from,to);
      session=this.talks.act(p,{op:"policy",version:session.version,policy:{alternatives:[{scope:from.row.summary}]}});
      session=this.talks.act({...p,human:false},{op:"delegate",version:session.version});
    }
    this.db.prepare("UPDATE br_matches SET negotiation=? WHERE id=?").run(session.negotiationId,matchId);
  }

  private pair(matchId:string) {
    return this.db.prepare("SELECT * FROM br_intro_pairs WHERE match_id=?").get(matchId) as unknown as Pair|undefined;
  }

  private invalidatePeerApprovals(owner:string,intent="",matchId="") {
    this.db.prepare(`UPDATE br_intro_choices SET revision=revision+1,
      choice=CASE WHEN choice='agree' THEN 'withdraw' ELSE choice END WHERE pair IN (
        SELECT p.id FROM br_intro_pairs p JOIN br_intro_choices c ON c.pair=p.id
        JOIN br_prechat_grants g ON g.intent=c.intent
        WHERE p.room IS NULL AND c.owner=? AND g.peer_first=1
          AND (?='' OR c.intent=?) AND (?='' OR p.match_id=?))`).run(owner,intent,intent,matchId,matchId);
  }

  // Called inside the transcript transaction, after a real send or retraction.
  // A subsequent disclosure must never revive consent to a withdrawn source.
  onPeerExchange(owner:string,matchId:string,retracted=false) {
    if (!this.store.inbox.enabled) return;
    const chat=this.db.prepare(`SELECT first_intent FROM br_prechats
      WHERE id=? AND ? IN (first_owner,second_owner)`).get(matchId,owner);
    if (!chat || !peerFirst(this.db,String(chat.first_intent))) return;
    if (retracted) return this.invalidatePeerApprovals(owner,"",matchId);
    if (this.pair(matchId)) return;
    const now=Date.now();
    const candidate=this.eligible(owner,matchId,now);
    if (candidate?.finding) this.begin(candidate,now);
  }

  private begin(candidate:Candidate,now:number) {
    const {a,b,matchId}=candidate;
    const ends=[a.grant.confirmBy,b.grant.confirmBy].filter((t):t is number=>t!==undefined);
    const id=randomUUID();
    if (!this.db.prepare(`INSERT INTO br_intro_pairs(id,match_id,created,deadline)
      VALUES(?,?,?,?) ON CONFLICT(match_id) DO NOTHING`).run(id,matchId,now,ends.length?Math.min(...ends):null).changes) return;
    if (!candidate.finding) this.prechat(candidate);
    for (const [self,peer] of [[a,b],[b,a]] as const) {
      const common=self.grant.topic ? `你们都想聊「${self.grant.topic}」。` : "双方的合作条件相符。";
      // Store neither a revocable quote nor a cached recommendation.
      const reason=candidate.finding ? "" : `${common}对方提到「${peer.row.summary}」。你的需求是「${self.row.summary}」。`;
      this.db.prepare("INSERT INTO br_intro_choices(pair,owner,intent,peer,reason) VALUES(?,?,?,?,?)")
        .run(id,self.row.owner,self.row.id,peer.row.owner,reason);
    }
  }

  private connect(owner:string,matchId:string,now:number) {
    // A receipt is never the lock. Serialize on the canonical opportunity, then
    // re-read both grants and both choices inside the ordinary IM transaction.
    if (isPostgres(this.db)) pgNative(this.db,"SELECT id FROM br_intro_pairs WHERE match_id=$1 FOR UPDATE",[matchId]);
    const pair=this.pair(matchId);
    if (!pair || pair.room || (pair.deadline!==null && pair.deadline<=now)) return;
    const candidate=this.eligible(owner,matchId,now);
    if (!candidate) return;
    const {a,b}=candidate;
    for (const {row,grant} of [a,b]) {
      const own=this.db.prepare("SELECT choice FROM br_intro_choices WHERE pair=? AND owner=? AND intent=?")
        .get(pair.id,row.owner,row.id);
      if (!own || !(own.choice==="agree" || (own.choice==="pending" && grant.autoGroup))) return;
    }
    prechats(this.store).stopMatch(owner,matchId);
    // Both current grants and choices have been checked under the pair lock.
    const room=matchedImWrite(this.db,[owner],()=>
      createMatchedRoom(this.store,matchId,a.row.owner,b.row.owner,pair.id));
    if (!this.db.prepare("UPDATE br_intro_pairs SET room=? WHERE id=? AND room IS NULL").run(room,pair.id).changes) stale();
  }

  // Rank again after a pause. Never drain a saved queue. In particular, the
  // private answer on a different account must not affect which card is next.
  private advance(owner:string,intent?:string,recheck=false,now=Date.now()) {
    if (isPaused(this.db,owner) || !this.store.inbox.enabled) return;
    const scope=access(this.db,owner,undefined,true);
    const grants=this.grants(owner);
    const slate:RankView["cards"]=[];
    for (const row of this.db.prepare(`SELECT g.intent FROM br_intro_grants g JOIN br_intents i ON i.id=g.intent
      WHERE g.owner=? AND i.status='active' AND i.expires>? ORDER BY i.created DESC`).all(owner,now)) {
      const id=String(row.intent),grant=grants[id];
      if ((intent && id!==intent) || !grant || !allowed(grant,now)) continue;
      const matchFilter=(peer:IntentRow)=>{
        const other=this.side(peer);
        return !!other && allowed(other.grant,now) && other.grant.topic===grant.topic;
      };
      for (const card of recommendations(this.store,this.index,owner,scope,id,undefined,matchFilter).cards) {
        if (!card.external) slate.push(card);
      }
    }
    for (const card of slate.sort((a,b)=>b.score-a.score || a.matchId.localeCompare(b.matchId))) {
      const {matchId}=card;
      if (this.db.prepare("SELECT 1 FROM br_group_rooms WHERE pair=?").get(matchId)) continue;
      const pair=this.pair(matchId);
      if (pair && (!recheck || pair.room || (pair.deadline!==null && pair.deadline<=now))) continue;
      const candidate=this.eligible(owner,matchId,now);
      if (!candidate) continue;
      if (!pair) this.begin(candidate,now);
      this.connect(owner,matchId,Math.max(now,Date.now()));
      // An explicit next step may select one deferred prechat. Do not
      // reactivate other candidates when the recommendations are refreshed.
      if (!recheck) prechats(this.store).discover(owner,{
        intentId:candidate.a.row.id,intents:[],cards:[card],
      },matchId,now);
      return matchId;
    }
  }

  private records(owner:string) {
    return this.db.prepare(`SELECT p.*,c.owner,c.intent,c.peer,c.choice,c.revision,c.reason
      FROM br_intro_choices c JOIN br_intro_pairs p ON p.id=c.pair
      WHERE c.owner=? ORDER BY p.created DESC,p.id`).all(owner) as unknown as RecordRow[];
  }

  // Do not remove a transcript, a previous choice or an existing room.
  // Only the owner sees that a pending introduction is no longer actionable.
  private withheld(item:RecordRow,now=Date.now()) {
    if(item.room)return false;
    const mine=this.db.prepare("SELECT * FROM br_intents WHERE id=? AND owner=?")
      .get(item.intent,item.owner) as unknown as IntentRow|undefined;
    return !!mine && suppressionFilter(this.db,item.owner,now)(item.peer,mine,item.match_id);
  }

  private decide(owner:string,action:Extract<IntroductionAction,{op:"decide"}>) {
    const id=clean(action.id,128,"确认记录");
    const {choice,revision}=action;
    if (!["agree","decline","withdraw"].includes(choice) || !Number.isSafeInteger(revision)) invalid("请核对选择。");
    const item=this.records(owner).find(r=>r.id===id);
    if (!item) unavailable();
    const grant=this.grants(owner)[item.intent];
    if(!grant && choice==="agree" && !item.room)denied();
    if (item.choice===choice && item.revision===revision+1) return;
    if (item.room || item.revision!==revision || item.choice==="decline" ||
        (item.deadline!==null && item.deadline<=Date.now())) stale();
    if (choice==="agree") {
      const now=Date.now();
      if (peerFirst(this.db,item.intent)) {
        if (!this.eligible(owner,item.match_id,now)?.finding) denied();
      } else if (this.withheld(item) || grantDeadline(this.db,item.intent)<=now || !grant || !allowed(grant,now) || isPaused(this.db,owner)) denied();
    }
    if (choice==="withdraw" && !(item.choice==="agree" || (item.choice==="pending" && grant?.autoGroup))) stale();
    if (!this.db.prepare(`UPDATE br_intro_choices SET choice=?,revision=revision+1
      WHERE pair=? AND owner=? AND revision=?`).run(choice,id,owner,revision).changes) stale();
    if (choice==="agree") this.connect(owner,item.match_id,Date.now());
  }

  // The previous privacy endpoint uses a per-owner opaque version. Use this
  // opportunity's own revision for it as well, never the other answer.
  groupView(owner:string,matchId:string,input?:Record<string,unknown>):
    {status:"confirm"|"ready"|"declined"|"joined"|"unavailable";version:string;room?:string} {
    const row=this.records(owner).find(r=>r.match_id===matchId);
    if (!row || (row.deadline!==null && row.deadline<=Date.now())) {
      if(input) denied();
      return {status:"unavailable",version:""};
    }
    if(row.room)return {status:"joined",version:"",room:row.room};
    if (peerFirst(this.db,row.intent) && !this.eligible(owner,matchId,Date.now())?.finding) {
      if (input) denied();
      return {status:"unavailable",version:""};
    }
    const version=digest(row.id,owner,String(row.revision));
    if(input) {
      if (input.version!==version) stale();
      const choice=input.decision;
      if (choice!=="agree" && choice!=="withdraw" && choice!=="decline") denied();
      this.decide(owner,{kind:"introductions",op:"decide",choice,id:row.id,revision:row.revision,confirmed:true});
      return this.groupView(owner,matchId);
    }
    const ready=row.choice==="agree" || (row.choice==="pending" && this.grants(owner)[row.intent]?.autoGroup);
    if (!ready && this.withheld(row)) return {status:"unavailable",version:""};
    return {status:row.choice==="decline"?"declined":ready?"ready":"confirm",version};
  }

  private pause(owner:string) {
    return this.db.prepare("SELECT ends AS until_ms FROM br_introduction_pause WHERE owner=? AND paused=1").get(owner);
  }

  changePause(owner:string,pause:boolean,until?:number,expectedRevision?:number) {
    const previous=this.db.prepare("SELECT paused,revision FROM br_introduction_pause WHERE owner=?").get(owner);
    const revision=Number(previous?.revision??0);
    if (expectedRevision!==undefined && revision!==expectedRevision) stale();
    const updated=this.db.prepare(`INSERT INTO br_introduction_pause(owner,paused,ends,revision)
      VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET paused=excluded.paused,ends=excluded.ends,
        revision=excluded.revision WHERE br_introduction_pause.revision=?`)
      .run(owner,Number(pause),pause?until??null:null,revision+1,revision);
    if (!updated.changes) stale();
    if (pause) {
      if (!previous?.paused) prechats(this.store).pauseOwner(owner);
      this.invalidatePeerApprovals(owner);
      this.db.prepare(`UPDATE br_privacy SET revision=revision+1 WHERE intent IN
        (SELECT id FROM br_intents WHERE owner=? AND status='active')`).run(owner);
      invalidateContactQueue(this.db,owner);
    } else if (previous?.paused) {
      invalidateContactQueue(this.db,owner);
      const now=Date.now();
      const chosen=this.advance(owner,undefined,true,now);
      prechats(this.store).resumeOwner(owner,now,!chosen,this.index,chosen);
    }
  }

  private command(owner:string,clientId:string,command:"week"|"pause"|"resume",until?:number) {
    const id=clean(clientId,160,"请求编号");
    const key=digest(command,String(until));
    const prior=this.db.prepare("SELECT command,reply FROM br_intro_receipts WHERE owner=? AND client_id=?").get(owner,id);
    if (prior) {
      if (prior.command!==key) stale();
      return String(prior.reply);
    }
    const now=Date.now();
    let reply:string;
    if (command==="resume") {
      this.changePause(owner,false);
      reply="已恢复认识新人。我会先核对最新意愿和档期，优先介绍合适的人。";
    } else {
      if (command==="week") {
        until=deadline("下周一0:00",now,this.store.notices.current(owner).timezone);
        if (!until) invalid("请核对时区。");
      }
      if (until!==undefined && (!Number.isSafeInteger(until) || until<=now || until>8.64e15)) invalid("请核对恢复时间。");
      this.changePause(owner,true,until);
      reply="已暂停认识新人。我会继续留意人选，暂停预聊和建群。"+
        (command==="week"?"下周一自动恢复。":until?"到时自动恢复。":"等你说「可以继续介绍了」再恢复。");
    }
    this.db.prepare("INSERT INTO br_intro_receipts VALUES(?,?,?,?)").run(owner,id,key,reply);
    return reply;
  }

  turn(owner:string,body:string,clientId:string) {
    const action=introductionCommand(body);
    if (!action) return;
    return this.store.runAtomicTransaction(()=>rankContext(this.db,owner,"members",()=>{
      access(this.db,owner,undefined,true);
      return this.command(owner,clientId,action);
    }));
  }

  tick(now=Date.now()) {
    // Claim each due wake-up in its own transaction. A failed group write rolls
    // back the wake-up too. Closed confirmations are projected by deadline,
    // never converted to a negative reply by this worker.
    for (const row of this.db.prepare("SELECT owner FROM br_introduction_pause WHERE paused=1 AND ends<=?").all(now)) {
      const owner=String(row.owner);
      this.store.runAtomicTransaction(()=>rankContext(this.db,owner,"members",()=>{
        const current=this.pause(owner);
        if (current?.until_ms!=null && Number(current.until_ms)<=now &&
            this.db.prepare("UPDATE br_introduction_pause SET paused=0,ends=NULL,revision=revision+1 WHERE owner=? AND paused=1 AND ends<=?").run(owner,now).changes) {
          invalidateContactQueue(this.db,owner);
          const chosen=this.advance(owner,undefined,true,now);
          prechats(this.store).resumeOwner(owner,now,!chosen,this.index,chosen);
        }
      }));
    }
  }

  private project(owner:string,delegated:boolean):IntroductionView {
    const now=Date.now();
    const pause=this.pause(owner);
    const grants=this.grants(owner);
    const records:IntroductionRecord[]=[];
    const {rooms,unread}=this.store.inbox.newIntroductions(owner);
    let transcripts:RankView["preChats"];
    for (const r of this.records(owner)) {
      if (blocked(this.db,owner,r.peer,"members")) continue;
      const actor=this.store.getActorById(r.peer);
      if (!actor || (r.room && !this.db.prepare("SELECT 1 FROM im_members WHERE thread_id=? AND actor_id=?").get(r.room,owner))) continue;
      const g=grants[r.intent];
      const conversational=peerFirst(this.db,r.intent);
      const finding=conversational && !r.room ? this.eligible(owner,r.match_id,now,delegated)?.finding : undefined;
      if (conversational && !r.room && !finding) continue;
      // Older pseudonymous listings never authorize exposing a real profile
      // to the other side or to a delegated client before mutual consent.
      const peerRow=this.db.prepare(`SELECT i.* FROM br_intents i JOIN br_intro_choices c ON c.intent=i.id
        WHERE c.owner=? AND c.pair=?`).get(r.peer,r.id) as unknown as IntentRow|undefined;
      if (!peerRow) continue;
      const peer=r.room || decode(peerRow).profileIdentity ? {id:r.peer,name:actor.display_name} :
        {id:"",name:peerRow.alias};
      const retired=peerRow.status!=="active" || peerRow.expires<=now || !g ||
        Math.min(grantDeadline(this.db,r.intent),grantDeadline(this.db,peerRow.id))<=now;
      const state=r.room?"grouped":(r.deadline!==null && r.deadline<=now) || retired?"expired":
        r.choice==="decline"?"declined":r.choice==="withdraw"?"withdrawn":
        r.choice==="agree" || g.autoGroup?"agreed":"ask";
      const messages:IntroductionRecord["messages"]=[];
      if (!delegated && this.db.prepare("SELECT 1 FROM br_prechats WHERE id=?").get(r.match_id)) {
        transcripts??=prechats(this.store).request(owner,{kind:"prechat",op:"list"},false).preChats??[];
        const transcript=transcripts.find(t=>t.matchId===r.match_id);
        for (const m of transcript?.messages??[]) messages.push({
          mine:m.mine,agent:m.source==="agent",body:m.text,at:new Date(m.at).toISOString(),
          ...(conversational && m.messageId?{messageId:m.messageId}:{}),
        });
      }
      if (!delegated && !conversational && this.db.prepare("SELECT 1 FROM br_privacy WHERE intent=?").get(r.intent)) {
        // Re-evaluate disclosure and file grants at read time. Never cache
        // the contents of a private grant in group metadata or the transcript.
        try {
          const view=privacyRequest(this.store,owner,{op:"view",matchId:r.match_id}) as {
            messages:{sender:string;agent:boolean;text?:string;created:number}[]};
          for (const m of view.messages) if (m.text) {
            messages.push({mine:m.sender===owner,agent:m.agent,body:m.text,at:new Date(m.created).toISOString()});
          }
        } catch(e) {
          if (!(e instanceof BotCampApiError) || ![403,404,409].includes(e.httpStatus)) throw e;
        }
      } else if (!delegated && !conversational && this.db.prepare("SELECT 1 FROM botrank_negotiations WHERE match_id=?").get(r.match_id)) {
        const view=this.talks.act({actorId:owner,peerId:r.peer,matchId:r.match_id,human:false},{op:"view"});
        for (const round of view.rounds) for (const p of round.proposals) {
          messages.push({mine:round.mine,agent:round.source==="agent",body:p.terms.scope,at:round.at});
        }
      }
      messages.sort((a,b)=>a.at.localeCompare(b.at));
      records.push({id:r.id,matchId:r.match_id,intentId:r.intent,revision:r.revision,state,
        peer,reason:retired?"原匹配已失效。":finding?.reason ?? (conversational?"双方已同意认识。":r.reason),
        ...(finding?{peerDiscovery:finding}:{}),messages,...(this.withheld(r,now)?{recommendationStopped:true}:{}),
        ...(r.deadline!==null?{expiresAt:r.deadline}:{}),...(r.room?{room:r.room,newMatch:rooms.has(r.room)}:{})});
    }
    return {paused:!!pause,grants,records,unreadNewMatches:unread,...(pause?.until_ms?{resumeAt:Number(pause.until_ms)}:{}),
      ...(!pause && unread ? {suggestion:`你还有 ${unread} 个新匹配没看。要不要暂停认识新人？`}:{})};
  }

  request(owner:string,a:IntroductionAction,delegated:boolean):RankView {
    if (!this.db.isTransaction) denied();
    if (a.op!=="list" && a.op!=="advance" && (delegated || !("confirmed" in a) || a.confirmed!==true)) denied();
    if (delegated && Object.keys(a).some(k=>!["kind","op","intentId"].includes(k))) denied();
    switch (a.op) {
      case "list": break;
      case "advance":
        this.advance(owner,a.intentId===undefined?undefined:clean(a.intentId,128,"意图"));
        break;
      case "grant": this.setGrant(owner,clean(a.intentId,128,"意图"),a.revision,a.grant); break;
      case "decide": this.decide(owner,a); break;
      case "pause": case "resume": this.command(owner,a.clientId,a.op,a.until); break;
      default: denied();
    }
    const view=this.project(owner,delegated);
    if ((a.op==="list" || a.op==="advance") && a.intentId!==undefined) {
      const id=clean(a.intentId,128,"意图");
      view.records=view.records.filter(r=>r.intentId===id);
      const grant=view.grants[id];
      view.grants=grant && Object.hasOwn(view.grants,id)?{[id]:grant}:{};
    }
    if (delegated) return {cards:[],intents:[],introductionPrompts:view.records
      .filter(r=>r.state==="ask" && !r.recommendationStopped && (!r.peerDiscovery || r.peerDiscovery.delivered))
      .map(({id,peer,reason})=>({id,peer,reason}))};
    return {cards:[],intents:[],introductions:view};
  }
}
