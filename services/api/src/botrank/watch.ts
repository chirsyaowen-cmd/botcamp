import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { evidenceChat } from "../privacy.js";
import { rankContext } from "../storage/pg-runtime.js";
import { evaluatePair } from "./constraints.js";
import { contactAllowed, takenOver } from "./contact-policy.js";
import { currentConditions, summaryConditions } from "./condition-sources.js";
import { BotRankNegotiations } from "./negotiation.js";
import { visibleDiscovery } from "./peer-discovery.js";
import { prechats } from "./prechat.js";
import { currentIdentity, profileConsent } from "./privacy-policy.js";
import { active, assertAllowed, resolveMatch } from "./recommend.js";
import { access, blocked, decode, denied, digest, matchedImWrite, pairKey, table, unavailable } from "./store.js";

type Watch = {
  id:string; owner:string; mine:string; peer:string; other:string; scope:string; match_id:string;
  favorite:number; delegation:string; basis:string;
};
type Fact = { key:string; value:string; label:string; version?:string };
type Basis = Record<string,{ value:string; revision:string; spoken:boolean; published?:string }>;
type Change = [string,string][];

// A presentation ID can change on every refresh. The watch follows only an
// authenticated replacement of this particular peer listing, never a name.
export function migrateWatches(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS br_watches(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES im_notice_settings(owner) ON DELETE CASCADE,
    mine TEXT NOT NULL, peer TEXT NOT NULL, other TEXT NOT NULL, scope TEXT NOT NULL, match_id TEXT NOT NULL,
    favorite INTEGER NOT NULL, delegation TEXT NOT NULL, basis TEXT NOT NULL, UNIQUE(owner,mine,peer));
    CREATE INDEX IF NOT EXISTS br_watches_peer ON br_watches(peer);
    CREATE INDEX IF NOT EXISTS br_watches_pair ON br_watches(match_id);`);
}

// Replacing a listing must not reset the original conversation's expiry.
// The receipt authorizes only notifications for this opportunity.
function delegationKey(store:PlatformStore,w:Watch,grant=false) {
  const main=store.projectReviews.main(w.owner);
  if(!main)return "";
  const db=store.getDatabaseHandle();
  const mine=profileConsent(db,{owner:w.owner,id:w.mine,scope:w.scope});
  const peer=profileConsent(db,{owner:w.other,id:w.peer,scope:w.scope});
  let until=w.delegation?(JSON.parse(w.delegation) as {until:number}).until:0;
  if(db.prepare("SELECT 1 FROM br_prechats WHERE id=?").get(w.match_id)){
    const expires=prechats(store).watchUntil(w.owner,w.match_id);
    if(expires<=Date.now())return "";
    if(grant)until=expires;
    if(until<=Date.now())return "";
    // A revised, still-authorized answer from the peer can be precisely the
    // change the owner requested. Changing the owner's own mandate invalidates it.
    const own=db.prepare("SELECT version FROM br_prechat_grants WHERE intent=?").get(w.mine);
    return JSON.stringify({until,key:digest(main.actor_id,w.mine,String(mine?.revision),String(own?.version),w.peer)});
  }
  // A replacement may already be off the slate. Verify its current contact
  // grants independently, including holds still awaiting the resumption worker.
  try{
    const circle=w.scope==="members"?undefined:w.scope.slice(7);
    const local=active(db,w.owner,access(db,w.owner,circle),w.mine);
    const remote=active(db,w.other,access(db,w.other,circle,true),w.peer);
    if(!contactAllowed(db,local,remote) || takenOver(db,w.match_id,w.owner))return "";
  }catch(error){
    if(error instanceof BotCampApiError)return "";
    throw error;
  }
  if(mine || peer){
    if(!mine?.chat || !peer?.chat || (table(db,"prechat_controls") && db.prepare(
      "SELECT 1 FROM prechat_controls WHERE match_id=? AND owner=? AND takeover=1").get(w.match_id,w.owner)))return "";
    if(grant)until=evidenceChat(store,w.owner,w.match_id,true)?.expires??0;
  }else if(grant){
    const talk=new BotRankNegotiations(db).act(
      {actorId:w.owner,peerId:w.other,matchId:w.match_id,human:false},{op:"view"});
    until=Date.parse(talk.expiresAt);
  }
  if(!(until>Date.now()))return "";
  return JSON.stringify({until,key:digest(main.actor_id,w.mine,String(mine?.revision),w.peer,String(peer?.revision))});
}

// A new schedule may make the pair ineligible before a new match is created.
// Check both live listings independently. No ranking run, question or substitute
// match is created here. Never show a new peer detail on a failed match.
function snapshot(store:PlatformStore,w:Watch,since?:number) {
  try {
    const db=store.getDatabaseHandle();
    const circle=w.scope==="members"?undefined:w.scope.slice(7);
    const g=access(db,w.owner,circle);
    if(g.scope!==w.scope || g.policy?.autoMatch===false || blocked(db,w.owner,w.other,w.scope))return;
    const mine=active(db,w.owner,g,w.mine);
    const peer=active(db,w.other,access(db,w.other,circle,true),w.peer);
    // A new peer listing can be outside the slate. A withheld person or
    // direction must still suppress delivery, even after an intervening undo.
    if(since!==undefined)assertAllowed(db,mine,peer,since);
    const left=decode(mine),right=decode(peer);
    const conflict=evaluatePair(left,right).status==="VIOLATED";
    const paired=!conflict && !!db.prepare("SELECT 1 FROM br_matches WHERE id=? AND scope=?").get(w.match_id,w.scope);
    if(paired)resolveMatch(db,w.owner,g,w.match_id);
    if(visibleDiscovery(store,mine,peer,w.match_id)===null)return;
    const facts=new Map<string,Fact>();
    for(const fact of summaryConditions(peer.summary))facts.set(fact.key,fact);
    const published=new Map(facts);
    if(paired)for(const fact of currentConditions(store,w.owner,w.match_id,false,circle))facts.set(fact.key,fact);
    const name=left.profileIdentity && right.profileIdentity?currentIdentity(db,w.other).name:
      right.profileIdentity?"对方":peer.alias;
    return {facts,published,name,paired,mine,peer,request:mine.summary.slice(0,42)};
  }catch(e){
    if(e instanceof BotCampApiError)return;
    throw e;
  }
}

// Store hashes, not a copy of a private message. Equal statements and a change
// of speaker alone do not constitute a new change. Withdrawing a message may
// invalidate an old event, but must never send a reminder about the fallback.
function observe(store:PlatformStore,w:Watch,reset=false) {
  const current=snapshot(store,w);
  if(!current)return;
  const previous=JSON.parse(w.basis) as Basis;
  const next:Basis={};
  const changes:Change=[];
  for(const [key,fact] of current.facts){
    const value=digest(key,fact.value);
    const prior=previous[key];
    const summary=current.published.get(key);
    const unchanged=prior?.value===value && (!reset || prior.spoken===!!fact.version);
    const revision=unchanged?prior.revision:digest(w.peer,key,value,fact.version??"");
    next[key]={value,revision,spoken:!!fact.version,...(summary?{published:digest(key,summary.value)}:{})};
    // An expired conversation or a policy edit can reveal a previously
    // superseded public summary. That is not a new public statement.
    if(!reset && prior && prior.value!==value && (fact.version || prior.published!==value))
      changes.push([key,revision]);
  }
  const db=store.getDatabaseHandle();
  db.prepare("UPDATE br_watches SET basis=? WHERE id=?").run(JSON.stringify(next),w.id);
  if(changes.length && (w.favorite || (w.delegation && w.delegation===delegationKey(store,w)))){
    // The event normally originates in the sender's transaction. Only
    // evaluate the interested recipient's policy in that recipient's scope.
    rankContext(db,w.owner,w.scope,()=>{
      try{assertAllowed(db,current.mine,current.peer);}
      catch(error){if(error instanceof BotCampApiError)return;throw error;}
      const main=store.projectReviews.main(w.owner);
      if(main)matchedImWrite(db,[w.owner],()=>{
        store.notices.change(w.owner,main.actor_id,w.id,JSON.stringify(changes));
        return undefined;
      },w.scope);
    });
  }
}

// Called synchronously inside the authenticated rank/prechat transaction.
// Only a completed, explicitly requested delegation sets the second flag.
export function watchState(store:PlatformStore,owner:string,matchId:string,
  patch?:{favorite?:boolean;delegated?:boolean},circleId?:string) {
  const db=store.getDatabaseHandle();
  const g=access(db,owner,circleId);
  const {mine,peer}=resolveMatch(db,owner,g,matchId);
  if(patch?.favorite || patch?.delegated)assertAllowed(db,mine,peer);
  const saved=db.prepare("SELECT * FROM br_watches WHERE owner=? AND mine=? AND peer=?")
    .get(owner,mine.id,peer.id) as Watch|undefined;
  if(!saved && !patch)return {favorite:false,delegated:false};
  const w:Watch=saved??{id:randomUUID(),owner,mine:mine.id,peer:peer.id,other:peer.owner,
    scope:g.scope,match_id:matchId,favorite:0,delegation:"",basis:"{}"};
  const key=patch?.delegated || w.delegation?delegationKey(store,w,patch?.delegated):"";
  const favorite=patch?.favorite??!!w.favorite;
  const delegated=patch?.delegated??(!!key && w.delegation===key);
  if(patch){
    if(delegated && !key)denied();
    if(!favorite && !delegated){
      db.prepare("DELETE FROM br_watches WHERE id=? AND owner=?").run(w.id,owner);
    }else{
      // PostgreSQL allows the request to read settings but only the server
      // can initialize the owner's private inbox for this confirmed match.
      if(!saved)matchedImWrite(db,[owner],()=>{
        store.notices.settings(owner,{initialize:true});
        return undefined;
      },g.scope);
      db.prepare(`INSERT INTO br_watches(id,owner,mine,peer,other,scope,match_id,favorite,delegation,basis)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,mine,peer) DO UPDATE SET
        favorite=excluded.favorite,delegation=excluded.delegation`)
        .run(w.id,owner,w.mine,w.peer,w.other,w.scope,matchId,Number(favorite),delegated?key:"",w.basis);
      if(!saved)observe(store,w,true);
    }
  }
  return {favorite,delegated};
}

export function observeMatch(store:PlatformStore,matchId:string,retracted=false) {
  const rows=store.getDatabaseHandle().prepare("SELECT * FROM br_watches WHERE match_id=?")
    .all(matchId) as unknown as Watch[];
  for(const w of rows)observe(store,w,retracted);
}

// Check the old grant before withdraw() erases it. A new publication starts at
// revision 1, which must not revive a previously revoked delegation.
export function prepareWatchReplacement(store:PlatformStore,previousId:string) {
  const db=store.getDatabaseHandle();
  const rows=db.prepare("SELECT * FROM br_watches WHERE peer=? AND delegation<>''")
    .all(previousId) as unknown as Watch[];
  for(const w of rows){
    if(w.delegation!==delegationKey(store,w) || !snapshot(store,w))
      db.prepare("UPDATE br_watches SET delegation='' WHERE id=?").run(w.id);
  }
}

export function replaceWatchIntent(store:PlatformStore,previousId:string,nextId:string) {
  const db=store.getDatabaseHandle();
  const rows=db.prepare("SELECT * FROM br_watches WHERE peer=?").all(previousId) as unknown as Watch[];
  for(const w of rows){
    if(!db.prepare("SELECT 1 FROM br_intents WHERE id=? AND previous=? AND owner=? AND scope=? AND status='active'")
      .get(nextId,previousId,w.other,w.scope))unavailable();
    w.peer=nextId;
    w.match_id=pairKey(w.scope,w.mine,nextId);
    // This preserves interest in public changes only. No prechat messages,
    // sharing grants or mandate to send a new message are copied.
    if(w.delegation)w.delegation=delegationKey(store,w);
    db.prepare("UPDATE br_watches SET peer=?,match_id=?,delegation=? WHERE id=? AND peer=?")
      .run(nextId,w.match_id,w.delegation,w.id,previousId);
    observe(store,w);
  }
}

export function resolveChange(store:PlatformStore,owner:string,id:string,version:string,since?:number) {
  const db=store.getDatabaseHandle();
  const w=db.prepare("SELECT * FROM br_watches WHERE owner=? AND id=?").get(owner,id) as Watch|undefined;
  if(!w || (!w.favorite && (!w.delegation || w.delegation!==delegationKey(store,w))))return;
  const current=snapshot(store,w,since);
  if(!current)return;
  const basis=JSON.parse(w.basis) as Basis;
  const changed=JSON.parse(version) as Change;
  const labels:string[]=[];
  for(const [key,revision] of changed){
    const fact=current.facts.get(key),record=basis[key];
    if(!fact || !record || record.revision!==revision || record.spoken!==!!fact.version ||
        record.value!==digest(key,fact.value))return;
    labels.push(fact.label);
  }
  const what=changed.some(([key])=>key==="schedule")?"档期":"合作条件";
  if(!current.paired)return {label:"「"+current.request+"」的"+what+"有变化，原推荐已不可用。需要我帮你找其他人吗？"};
  return {label:current.name+"的"+what+"有变化 · "+labels.join("，")+"。需要我帮你找其他人吗？",
    match_id:w.match_id,intent_id:w.mine};
}
