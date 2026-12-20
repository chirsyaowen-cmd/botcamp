import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotRankIntent, BotRankPlan, BotRankWeights, RankCard, RankListing, RankView } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { visibleDiscovery } from "./peer-discovery.js";
import { peerFirst } from "./prechat-grant.js";
import { matchDrafts } from "../circle-rules.js";
import { rankContext } from "../storage/pg-runtime.js";
import { effectiveFacts, evaluatePair, fieldLabel } from "./constraints.js";
import { contactAllowed, contactToken } from "./contact-policy.js";
import { comparePlans } from "./market.js";
import { rankPair } from "./ranking.js";
import { directionFor, explicitDirection, suppressionFilter } from "./recommendation-rules.js";
import { currentIdentity } from "./privacy-policy.js";
import type { BotRankIndex } from "./retrieval.js";
import type { Introduction } from "./exchange.js";
import {
  access, blocked, capabilityOf, circleDraft, decode, digest, disclosedKeys, indexDocument,
  learning, pairKey, publicFacts, table, unavailable, type Access, type IntentRow,
} from "./store.js";

export function organizationName(db:DatabaseSync,owner:string,scope:string) {
  if(!scope.startsWith("circle:"))return;
  const org=db.prepare(`SELECT c.title FROM dist_circles c JOIN circle_policies p ON p.circle_id=c.circle_id
    WHERE c.creator_actor_id=? AND c.circle_id=? AND p.archived=0`).get(owner,scope.slice(7));
  if(org)return String(org.title);
}
function validAgent(db:DatabaseSync,row:IntentRow) {
  const {agentId,organizationName:name}=decode(row);
  if(name)return !agentId && name===organizationName(db,row.owner,row.scope);
  return !agentId || !!db.prepare("SELECT 1 FROM platform_actors WHERE actor_id=? AND kind='bot' AND owner_actor_id=?").get(agentId,row.owner);
}
export function active(db:DatabaseSync,owner:string,g:Access,id:string) {
  const row=db.prepare("SELECT * FROM br_intents WHERE id=? AND scope=? AND owner=? AND version=? AND status='active' AND expires>?")
    .get(id,g.scope,owner,g.version,Date.now()) as unknown as IntentRow|undefined;
  if(!row || !validAgent(db,row))unavailable();
  return row;
}

// Custom listings have no mandatory topic. When two expressly stated activities
// conflict, a listing for one must not fill a vacancy for the other. Do not infer
// a conflict from a broad domain or from the other party's undisclosed text.
function explicitActivity(direction:ReturnType<typeof directionFor>) {
  return direction && explicitDirection(direction.label)?.key===direction.key ? direction.key : undefined;
}
function conflicts(activity:string|undefined,peer:IntentRow) {
  const other=activity && explicitDirection(peer.summary)?.key;
  return !!other && other!==activity;
}

// Starting a new approach requires a fresh check. Reading an existing
// negotiation only requires resolveMatch's original, bilateral access checks.
function excludedByRule(db:DatabaseSync,mine:IntentRow,peer:IntentRow,since?:number,now=Date.now()) {
  const direction=directionFor(mine,db);
  return suppressionFilter(db,mine.owner,now,since)(peer.owner,direction?.key,[mine,peer]) || conflicts(explicitActivity(direction),peer);
}
export function assertAllowed(db:DatabaseSync,mine:IntentRow,peer:IntentRow,since?:number,now=Date.now()) {
  if(excludedByRule(db,mine,peer,since,now))unavailable();
}
export function resolveMatch(db:DatabaseSync,owner:string,g:Access,id:string) {
  const rows=db.prepare(`SELECT i.* FROM br_matches m JOIN br_intents i ON i.id IN (m.a,m.b)
    WHERE m.id=? AND m.scope=? AND i.scope=m.scope AND i.status='active' AND i.version=? AND i.expires>?`)
    .all(id,g.scope,g.version,Date.now()) as unknown as IntentRow[];
  const mine=rows.find(r=>r.owner===owner),peer=rows.find(r=>r.owner!==owner);
  if(!mine || !peer || !validAgent(db,mine) || !validAgent(db,peer) || blocked(db,owner,peer.owner,g.scope))unavailable();
  access(db,peer.owner,g.circle,true);
  const left=decode(mine),right=decode(peer);
  const decision=evaluatePair(left,right);
  if(decision.status==="VIOLATED")unavailable();
  if(left.profileIdentity)mine.alias=currentIdentity(db,mine.owner).name;
  if(right.profileIdentity)peer.alias=currentIdentity(db,peer.owner).name;
  return {mine,peer,decision};
}
// A matching role, place or date alone does not establish the subject.
// A contact policy can separately attest a mutually agreed topic.
const subjects = ["skill","activity","product","industry","capability"].map(fieldLabel);
export function sharedSubject({mine,peer,decision}:ReturnType<typeof resolveMatch>, topic=false) {
  const a=decode(mine), b=decode(peer);
  if (!!a.profileIdentity!==!!b.profileIdentity || a.domain!==b.domain || !decision.satisfied.includes(fieldLabel("role"))) return false;
  return topic || subjects.some(label=>decision.satisfied.includes(label)) ||
    a.needs.some(need=>b.offers.includes(need)) || b.needs.some(need=>a.offers.includes(need));
}

// Only evaluate the delivery predicate in the recipient's row-security
// context. An authorized, active peer listing supplies both actor and scope.
// The sender's recommendation and response do not reveal that decision.
function acceptsPrompt(db:DatabaseSync,owner:string,peer:IntentRow,matchId:string) {
  return rankContext(db,peer.owner,peer.scope,()=>!suppressionFilter(db,peer.owner,Date.now())(owner,peer,matchId));
}
export function questions(db:DatabaseSync,matchId:string,recipient:string,labels:string[],automated?:{owner:string;peer:IntentRow}) {
  if(automated && !acceptsPrompt(db,automated.owner,automated.peer,matchId))return;
  const insert=db.prepare("INSERT OR IGNORE INTO br_questions(match_id,recipient,label,created) VALUES(?,?,?,?)");
  for(const label of labels.slice(0,6))insert.run(matchId,recipient,label,Date.now());
}
export function project(row:IntentRow):RankListing {
  const {domain,role,autonomy,organizationName,profileIdentity}=decode(row);
  return {intentId:row.id,domain,role,autonomy,...(profileIdentity?{managed:true}:{}),
    ...(organizationName?{organizationName}:{}),summary:row.summary,alias:row.alias,disclosed:disclosedKeys(row),expiresAt:row.expires};
}
export function subjectFor(candidate:BotRankIntent,person:string,listing:string,scope:string) {
  if(candidate.organizationName)return {subjectKind:"organization" as const,peerId:"org:"+digest(scope)};
  return candidate.domain==="agent" && candidate.role==="supply" ?
    {subjectKind:"agent" as const,peerId:candidate.agentId??"service:"+digest(person,listing)}:
    {subjectKind:"human" as const,peerId:person};
}
export function taskFor(supplier:BotRankIntent) {
  return supplier.domain==="agent"?String(supplier.facts.capability??"").slice(0,96):"";
}
// A text edit replaces the listing id, but it does not create a new
// opportunity or clear feedback. A fresh search has no prior lineage.
// Before a candidate has made the slate it has no br_matches row yet.
// Use the same roots then as we do for issued cards and delivery receipts.
export function opportunityKey(db:DatabaseSync,match:string|readonly [IntentRow,IntentRow]) {
  if(typeof match!=="string"){
    const [a,b]=match;
    if(a.scope!=="members" || (!a.previous && !b.previous))return pairKey(a.scope,a.id,b.id);
    const root=db.prepare("SELECT root FROM br_prechat_revisions WHERE intent=?");
    return pairKey(a.scope,String(root.get(a.id)?.root??a.id),String(root.get(b.id)?.root??b.id));
  }
  const pair=db.prepare(`SELECT COALESCE(l.root,m.a) AS a,COALESCE(r.root,m.b) AS b
    FROM br_matches m LEFT JOIN br_prechat_revisions l ON l.intent=m.a
    LEFT JOIN br_prechat_revisions r ON r.intent=m.b WHERE m.id=? AND m.scope='members'`).get(match);
  return pair?pairKey("members",String(pair.a),String(pair.b)):match;
}

export function hasMatchRoom(db:DatabaseSync,matchId:string) {
  return table(db,"br_group_rooms") && !!db.prepare("SELECT 1 FROM br_group_rooms WHERE pair=?").get(matchId);
}

// Only the two listings that led to a room have finished matching. Edits
// retain the original pair, while a fresh search gets an independent root.
// Load the grouped peers once per slate, before deduplication by participant.
function groupedPeers(db:DatabaseSync,mine:IntentRow) {
  if(mine.scope!=="members" || !table(db,"br_group_rooms"))return ()=>false;
  const root=db.prepare("SELECT root FROM br_prechat_revisions WHERE intent=?");
  const original=(row:IntentRow)=>row.previous ? String(root.get(row.id)?.root??row.id) : row.id;
  const me=original(mine);
  const rows=db.prepare(`WITH revisions AS (
      SELECT id FROM br_intents WHERE id=?
      UNION ALL SELECT intent FROM br_prechat_revisions WHERE root=?
    ), partners AS (
      SELECT b AS peer FROM br_matches m JOIN br_group_rooms g ON g.pair=m.id WHERE a IN (SELECT id FROM revisions)
      UNION ALL
      SELECT a AS peer FROM br_matches m JOIN br_group_rooms g ON g.pair=m.id WHERE b IN (SELECT id FROM revisions)
    ) SELECT COALESCE(r.root,p.peer) AS peer FROM partners p
      LEFT JOIN br_prechat_revisions r ON r.intent=p.peer`).all(me,me);
  const peers=new Set(rows.map(r=>String(r.peer)));
  return (peer:IntentRow)=>peers.size>0 && peers.has(original(peer));
}

function hiddenEarlier(db:DatabaseSync,mine:IntentRow,peer:IntentRow) {
  if(mine.scope!=="members" || (!mine.previous && !peer.previous))return false;
  const root=db.prepare("SELECT root FROM br_prechat_revisions WHERE intent=?");
  const a=String(root.get(mine.id)?.root??mine.id),b=String(root.get(peer.id)?.root??peer.id);
  const last=db.prepare(`SELECT e.kind,e.at FROM botrank_events e
    JOIN botrank_recommendations r ON r.id=e.recommendation
    LEFT JOIN br_prechat_revisions u ON u.intent=r.intent
    LEFT JOIN br_prechat_revisions v ON v.intent=r.candidate
    WHERE e.viewer=? AND e.scope='members' AND e.source='human' AND e.kind<>'viewed'
    AND COALESCE(u.root,r.intent)=? AND COALESCE(v.root,r.candidate)=?
    ORDER BY e.at DESC,e.rowid DESC LIMIT 1`);
  return [last.get(mine.owner,a,b),last.get(peer.owner,b,a)].some(event=>
    event?.kind==="mismatch" || (event?.kind==="later" && Date.now()-Number(event.at)<7*86_400_000));
}

// Feedback can change after the sweep, even after delivery. Consult both
// parties again without producing a new exposure.
export function hiddenOpportunity(db:DatabaseSync,mine:IntentRow,peer:IntentRow,matchId:string) {
  return excludedByRule(db,mine,peer) || hiddenFeedback(db,mine,peer,matchId);
}
export function hiddenFeedback(db:DatabaseSync,mine:IntentRow,peer:IntentRow,matchId:string) {
  const a=decode(mine), b=decode(peer), scope=mine.scope;
  const context={scope,matchId,domain:a.domain,task:taskFor(a.role==="supply"?a:b)};
  return hiddenEarlier(db,mine,peer) || learning(db).signals([
    {...context,viewerId:mine.owner,...subjectFor(b,peer.owner,peer.id,scope)},
    {...context,viewerId:peer.owner,...subjectFor(a,mine.owner,mine.id,scope)},
  ]).some(s=>s.hidden);
}

function planFor(card:RankCard,mine:BotRankIntent,reliability?:number):BotRankPlan {
  const p=card.facts.unit_price??card.facts.call_cost;
  const amount=card.facts.price_basis==="total" ? 1 : mine.facts.quantity??1;
  const currency=card.facts.currency;
  const cents=typeof p==="number" && typeof amount==="number" ? Math.round(p*100*amount) : NaN;
  const days=card.facts.delivery_days;
  const priced=Number.isSafeInteger(cents) && cents>=0 && typeof currency==="string" && /^[A-Z]{3}$/.test(currency)
    && (card.facts.price_basis!==undefined || card.facts.call_cost!==undefined);
  return {id:card.matchId,status:card.status,...(priced?{costMinor:cents,currency}:{}),
    ...(reliability===undefined?{}:{risk:1-reliability,verified:["risk" as const]}),
    ...(typeof days==="number" && days>=0 && days<=1e6?{deliveryDays:days}:{})};
}

// The input is bounded by 160 retrieval hits and 100 existing conversations.
// Revalidate all candidates in one statement against the current authorities,
// including creators who changed, revoked agents and both block directions.
function visibleCandidates(db:DatabaseSync, owner:string, grant:Access, ids:string[], now:number) {
  type Candidate=IntentRow & {display_name:string;avatar_hue:number};
  if(!ids.length)return new Map<string,Candidate>();
  const args:(string|number)[]=[...ids,owner,grant.scope,grant.version,now];
  const filters=[
    "i.id IN ("+ids.map(()=>"?").join(",")+")",
    "i.owner<>? AND i.scope=? AND i.version=? AND i.expires>? AND i.status='active'",
    `(json_extract(i.structured,'$.agentId') IS NULL OR EXISTS (
      SELECT 1 FROM platform_actors bot WHERE bot.actor_id=json_extract(i.structured,'$.agentId')
        AND bot.kind='bot' AND bot.owner_actor_id=i.owner))`,
  ];
  if(grant.circle){
    filters.push(`EXISTS (SELECT 1 FROM dist_circle_members m LEFT JOIN circle_sanctions s
      ON s.actor_id=m.actor_id AND s.circle_id=m.circle_id WHERE m.actor_id=i.owner AND m.circle_id=?
      AND COALESCE(s.muted,0)=0 AND COALESCE(s.removed,0)=0)`);
    filters.push(`(json_extract(i.structured,'$.organizationName') IS NULL OR
      (json_extract(i.structured,'$.agentId') IS NULL AND EXISTS (
        SELECT 1 FROM dist_circles c JOIN circle_policies p ON p.circle_id=c.circle_id
        WHERE c.creator_actor_id=i.owner AND c.circle_id=? AND p.archived=0
          AND c.title=json_extract(i.structured,'$.organizationName'))))`);
    args.push(grant.circle,grant.circle);
  } else filters.push("json_extract(i.structured,'$.organizationName') IS NULL");
  if(table(db,"bc_actor_blocks")){
    filters.push(`NOT EXISTS (SELECT 1 FROM bc_actor_blocks b
      WHERE (b.blocker_actor_id=? AND b.blocked_actor_id=i.owner)
        OR (b.blocker_actor_id=i.owner AND b.blocked_actor_id=?))`);
    args.push(owner,owner);
  }
  if(table(db,"v55_discovery_feedback")){
    // A V55 mode is only meaningful on a V55 opportunity. A BotRank
    // document without a mode cannot match a legacy direction refusal.
    filters.push(`NOT EXISTS (SELECT 1 FROM v55_discovery_feedback f
      WHERE f.until_ms>? AND (f.reason='block' OR (f.circle_id=? AND f.reason='busy'))
        AND ((f.owner=? AND f.peer=i.owner) OR (f.owner=i.owner AND f.peer=?)))`);
    args.push(now,grant.circle??"",owner,owner);
  }
  const rows=db.prepare(`SELECT i.*,a.display_name,a.avatar_hue FROM br_intents i JOIN platform_actors a ON a.actor_id=i.owner
    AND a.kind='human' WHERE ${filters.join(" AND ")}`).all(...args) as unknown as Candidate[];
  return new Map(rows.map(row=>[row.id,row]));
}

// Private digest links and visible cards use the same stable pair. Recording a
// pair alone neither exposes a card nor starts a conversation.
export function savePairs(db:DatabaseSync,id:string,scope:string,local:{row:IntentRow;card:RankCard}[]) {
  if(!local.length)return;
  db.prepare("INSERT OR IGNORE INTO br_matches(id,scope,a,b) VALUES "+
    local.map(()=>"(?,?,?,?)").join(",")).run(...local.flatMap(({row,card})=>[card.matchId,scope,...[id,row.id].sort()]));
}

// One insert per relation and one inbox read for the final page. Preserve
// existing negotiations and deduplicate questions using their primary keys.
function saveMatches(db: DatabaseSync, owner:string, id:string, scope:string,
  slate: {row:IntentRow;card:RankCard}[]) {
  const local=slate.filter(item=>!item.card.external);
  if(!local.length)return;
  savePairs(db,id,scope,local);
  for(const {row,card} of local){
    if(card.status!=="UNKNOWN")continue;
    const token=contactToken(db,card.matchId,owner,row.owner);
    if(token)card.contactToken=token;
  }
  const inbox=new Map<string,string[]>();
  for(const {card} of local){
    card.questions=[];
    inbox.set(card.matchId,card.questions);
  }
  for(const row of db.prepare("SELECT match_id,label FROM br_questions WHERE recipient=? AND match_id IN ("+
    local.map(()=>"?").join(",")+") ORDER BY label").all(owner,...inbox.keys())){
    inbox.get(String(row.match_id))?.push(String(row.label));
  }
}

// Only the initial authorized publication can proactively ask questions.
// Ranking and refreshes (including delegated calls) never contact a peer.
export function clarifyPublished(db:DatabaseSync, owner:string, grant:Access, cards:RankCard[]) {
  const suppressed=suppressionFilter(db,owner,Date.now());
  for(const card of cards){
    if(card.external || card.managed || card.status!=="UNKNOWN")continue;
    const {mine,peer,decision}=resolveMatch(db,owner,grant,card.matchId);
    if(decision.status==="UNKNOWN" && decode(mine).autonomy!=="none" && !suppressed(peer.owner,mine,card.matchId) && contactAllowed(db,mine,peer)
        && !db.prepare("SELECT 1 FROM br_prechat_grants WHERE intent IN (?,?)").get(mine.id,peer.id))
      questions(db,card.matchId,peer.owner,decision.missing,{owner,peer});
  }
}

// Compute a slate without writing questions, recommendation exposures or
// messages. Background matching and visible results use identical policies.
export function candidateSlate(db:DatabaseSync,index:BotRankIndex,me:IntentRow,g:Access,now:number,
  filter?:(row:IntentRow)=>boolean,out?:RankView) {
  const {id,owner}=me,scope=g.scope,ledger=learning(db),mine=decode(me);
  const direction=directionFor(me,db);
  const activity=explicitActivity(direction);
  const suppressed=suppressionFilter(db,owner,now);
  const candidates=new Map(index.search(indexDocument(me),160,now).map(h=>[h.id,h.score]));
  const pinned=db.prepare(`SELECT m.id,m.a,m.b,m.negotiation FROM br_matches m WHERE
    (a=? OR b=?) AND (negotiation IS NOT NULL OR EXISTS (SELECT 1 FROM br_questions q WHERE q.match_id=m.id))
    ORDER BY m.rowid DESC LIMIT 100`).all(id,id);
  const opened=new Map<string,string>();
  for(const pair of pinned){
    const other=String(pair.a===id?pair.b:pair.a);
    if(!candidates.has(other))candidates.set(other,0);
    if(pair.negotiation)opened.set(other,String(pair.negotiation));
  }
  const grouped=groupedPeers(db,me);
  const selectedRows=visibleCandidates(db,owner,g,[...candidates.keys()],now);
  const peers:{row:IntentRow;similarity:number;external:boolean}[]=[];
  for(const [candidateId,similarity] of candidates){
    const row=selectedRows.get(candidateId);
    if(!row || grouped(row) || (filter && !filter(row)))continue;
    if(!opened.has(row.id) && (suppressed(row.owner,direction?.key,[me,row]) || conflicts(activity,row)))continue;
    if(g.policy){
      const other=decode(row);
      const tolerance=mine.domain==="sport" && other.domain==="sport" ?
        Math.min(Number(mine.facts.level_gap??0.5),Number(other.facts.level_gap??0.5)):undefined;
      if(!matchDrafts(circleDraft(me,g.policy),circleDraft(row,g.policy),g.policy,undefined,tolerance))continue;
    }
    peers.push({row,similarity,external:false});
  }
  if(!filter && g.policy?.botRank?.allowExchange!==false)for(const r of db.prepare("SELECT doc FROM br_exchange WHERE owner=? AND scope=? AND revoked=0 AND expires>? ORDER BY rowid DESC LIMIT 50").all(owner,scope,now)){
    const doc=JSON.parse(String(r.doc)) as Introduction;
    if(doc.domain!==mine.domain)continue;
    const external:BotRankIntent={...mine,goal:doc.summary,role:doc.role,facts:doc.facts,disclosure:"scope",actorId:digest(doc.issuer),
      constraints:[],preferences:[],tiers:[],windows:[],missing:["external"],offers:[],needs:[],evidence:[],autonomy:"none",expiresAt:doc.expiresAt};
    delete external.agentId;
    delete external.organizationName;
    peers.push({external:true,similarity:0,row:{...me,id:"intro_"+digest(doc.issuer,doc.id),alias:doc.alias,owner:digest(doc.issuer),summary:doc.summary,
      structured:JSON.stringify(external),disclosed:JSON.stringify(Object.keys(doc.facts)),expires:doc.expiresAt,capability:""}});
  }
  const compatible=peers.flatMap(({row,similarity,external})=>{
    const matchId=pairKey(scope,id,row.id),other=decode(row);
    const supplier=mine.role==="supply"?mine:other;
    const task=taskFor(supplier);
    const ctx={viewerId:owner,...subjectFor(other,row.owner,row.id,scope),scope,domain:mine.domain,matchId,intentId:id,task};
    const eligibility=evaluatePair(mine,other,now);
    if(eligibility.status==="VIOLATED")return [];
    const leftInput={...ctx,...(mine.agentId?{agentId:mine.agentId}:{})};
    const rightInput={...ctx,viewerId:row.owner,...subjectFor(mine,owner,me.id,scope),intentId:row.id,
      ...(other.agentId?{agentId:other.agentId}:{})};
    return [{row,similarity,external,other,ctx,matchId,leftInput,rightInput}];
  });
  const signals=ledger.signals(compatible.flatMap(({leftInput,rightInput})=>[leftInput,rightInput]));
  const rescore=ledger.makeRescorer(owner,scope);
  const scored=compatible.flatMap(({row,similarity,external,other,ctx,matchId},position)=>{
    const left=signals[2*position],right=signals[2*position+1];
    if(!left || !right || ((left.hidden || right.hidden || (!external && hiddenEarlier(db,me,row))) && !opened.has(row.id)))return [];
    const pair=rankPair(mine,other,{now,left,right,similarity,...(g.policy?.botRank?.strategy?{strategy:g.policy.botRank.strategy}:{})});
    if(pair.status==="VIOLATED")return [];
    const features={base:pair.score,similarity,affinity:left.affinity,preference:left.preference,reputation:left.reputation,
      bilateral:Math.min(pair.buyerUtility,pair.sellerUtility),coverage:pair.satisfied.length/Math.max(1,pair.satisfied.length+pair.missing.length)};
    const model=rescore(pair.score,features);
    const status=pair.status,score=model.score;
    const reasons=[mine.role==="buddy"?"双方都在找搭档":"双方供需互补"];
    const profile=capabilityOf(row);
    if(profile)reasons.push(profile.verified?"已核对对方提供的能力证明":"工作经历由对方提供，尚未核验");
    const facts=publicFacts(row);
    const effective=effectiveFacts(other,mine);
    if(Object.hasOwn(facts,"unit_price") && effective.unit_price!==undefined)facts.unit_price=effective.unit_price;
    const negotiationId=opened.get(row.id);
    const card:RankCard={matchId,recommendationId:"",status,score:Math.round(score*100),alias:row.alias,summary:row.summary,facts,
      satisfied:pair.satisfied,missing:external?["外部介绍，需另行核对双方条件"]:pair.missing,reasons,samples:left.samples,
      next:external?"请通过原介绍渠道核对":status==="UNKNOWN"?"先核对缺失条件":negotiationId?"查看协商进度":"可以发起协商"};
    if(!external && (mine.profileIdentity||other.profileIdentity)){
      card.managed=true;
      card.next="双方核对预聊授权后可沟通";
      const current=selectedRows.get(row.id);
      if(other.profileIdentity && current){
        card.alias=current.display_name;
        if(mine.profileIdentity)card.peer={id:row.owner,name:current.display_name,hue:current.avatar_hue};
      }
    }
    if(other.organizationName)card.organizationName=other.organizationName;
    if(profile){
      // A specifically submitted proof can support matching without making
      // the underlying project, dates, duties or evaluation public.
      const {projectId:_id,...safe}=profile;
      card.capability=profile.source==="local" ? safe : {
        source:profile.source, verified:profile.verified, name:profile.name, confidence:profile.confidence,
        contribution:"participant", context:"", responsibility:"", completedAt:"", tools:[], result:"",
      };
    }
    if(negotiationId)card.negotiationId=negotiationId;
    if(!external && ctx.subjectKind==="human"){
      card.canGiveFeedback=true;
      if(direction)card.direction=direction.label;
    }
    if(external)card.external=true;
    return [{row,card,score,status,features,model,ctx,reliability:left.reliabilityLower}];
  });
  scored.sort((a,b)=>Number(!!b.card.negotiationId)-Number(!!a.card.negotiationId)||
    Number(a.status==="UNKNOWN")-Number(b.status==="UNKNOWN")||b.score-a.score||a.card.matchId.localeCompare(b.card.matchId));
  // Re-read the rules inside this transaction just before selecting the
  // slate and writing questions. History never competes for a slot, creates
  // an impression or enqueues another prompt.
  const excluded=suppressionFilter(db,owner,Date.now());
  const eligible=scored.filter(({row,card})=>{
    if(card.external || (!excluded(row.owner,direction?.key,[me,row]) && !conflicts(activity,row)))return true;
    if(out && card.negotiationId)(out.history??=[]).push(card);
    return false;
  });
  const seen=new Set<string>();
  return eligible.filter(c=>{
    if(seen.has(c.row.owner)&&!c.card.negotiationId)return false;
    seen.add(c.row.owner);return true;
  }).slice(0,24);
}

// A hidden candidate is usable only by the authenticated discovery worker.
// Keep it out of serialized views, recommendation history and impression logs.
const outreach = new WeakMap<RankView,RankView>();
export function discoverySlate(view:RankView) {
  return outreach.get(view)??view;
}

export function recommendations(store:PlatformStore,index:BotRankIndex,owner:string,g:Access,
  selected?:string,weights?:BotRankWeights,filter?:(row:IntentRow)=>boolean,delegated=false):RankView {
  const db=store.getDatabaseHandle();
  // A filtered slate is an internal grant recheck at introduction/resumption,
  // never a user impression. Contact still requires the caller's own recheck.
  if(filter && selected){
    const me=active(db,owner,g,selected);
    const slate=candidateSlate(db,index,me,g,Date.now(),filter);
    savePairs(db,selected,g.scope,slate);
    return {intentId:selected,intents:[],cards:slate.map(c=>c.card)};
  }
  const now=Date.now(),ledger=learning(db),scope=g.scope,requestId=randomUUID();
  const intents=(db.prepare(`SELECT * FROM br_intents WHERE owner=? AND scope=? AND version=? AND status='active'
    AND expires>? ORDER BY created DESC,rowid DESC LIMIT 100`).all(owner,scope,g.version,now) as unknown as IntentRow[]).map(project);
  const id=selected??intents[0]?.intentId;
  const out:RankView={intents,cards:[],learning:ledger.consent(owner,scope)};
  if(!id || g.policy?.autoMatch===false)return out;
  const me=active(db,owner,g,id);
  const mine=decode(me);
  out.intentId=id;
  let slate=candidateSlate(db,index,me,g,now,undefined,out);
  if(scope==="members" && peerFirst(db,id)){
    const local=slate.filter(({card})=>!card.external);
    savePairs(db,id,scope,local);
    if(!delegated)outreach.set(out,{intentId:id,intents:[],cards:local.map(c=>c.card)});
    delete out.history;
    slate=local.filter(({row,card})=>{
      const discovery=visibleDiscovery(store,me,row,card.matchId,delegated);
      if(!discovery)return false;
      // The impression log is not revocable. Resolve words only on evidence
      // reads, never copy them into the learning ledger.
      card.reasons=["双方已实际交流"];
      card.missing=discovery.pending;
      card.next="查看这次预聊的发现";
      return true;
    });
  }
  const ordered=ledger.explore(owner,scope,requestId,slate,r=>r.score,r=>r.status);
  saveMatches(db,owner,id,scope,ordered.map(item=>item.row));
  const references=ledger.recordRecommendations(ordered.map(({row:item,propensity},position)=>{
    const {row,card,ctx,features,model}=item;
    return {...model,...ctx,peerOwnerId:row.owner,candidateId:row.id,requestId,features,propensity,position:position+1,
      reason:card.reasons.join(" · "),expiresAt:Math.min(row.expires,me.expires),
      ...(card.negotiationId?{negotiationId:card.negotiationId}:{})};
  }));
  const plans:BotRankPlan[]=[];
  for(const [position,{row:{card,reliability}}] of ordered.entries()){
    card.recommendationId=references[position]??unavailable();
    out.cards.push(card);
    if(mine.role==="demand" && !card.external){
      const plan=planFor(card,mine,reliability);
      if(plan.deliveryDays!==undefined || plan.costMinor!==undefined || plan.risk!==undefined)plans.push(plan);
    }
  }
  if(plans.length>1){
    // Do not treat a quote per box, per item, or per hour as interchangeable.
    const bases=new Set(out.cards.filter(c=>!c.external && c.status==="SATISFIED" &&
      (c.facts.unit_price!==undefined || c.facts.call_cost!==undefined)).map(c=>c.facts.price_basis??"call"));
    const comparable=bases.size>1?plans.map(({costMinor:_cost,currency:_currency,...plan})=>plan):plans;
    out.comparison=comparePlans(comparable,weights);
  }
  return out;
}
