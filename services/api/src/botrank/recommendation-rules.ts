import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotCampApiError, type RankView, type RecommendationFeedbackAction, type RecommendationRule } from "@botcamp/contracts";
import { clean, invalid } from "../circle-rules.js";
import { opportunityKey, resolveMatch } from "./recommend.js";
import { access, atomic, decode, digest, learning, lockPersonalOwner, stale, table, unavailable, type IntentRow } from "./store.js";

// The deployed rules table accepts only person, pause and keyed scopes.
// Reserve a distinct key namespace for a pair of searches. It can never be
// an activity key and old installations cannot mistake it for a person rule.
const opportunityPrefix = "opportunity:";
const week = 7 * 86_400_000;
type Direction = {key:string; label:string};
type RuleRow = {
  id:string; name:string; scope:RecommendationRule["scope"]; source:RecommendationRule["source"];
  direction_key:string; started_at:number; until_ms:number|null; restored_at:number|null; direction_label:string;
};

// These are activities, not industries. Do not equate editing, generating,
// discussing and shooting video, or running and discussing a community.
const activities: [RegExp,string,string][] = [
  [/(?:拍摄?|合拍|录制)(?:一[个条支部])?(?:短视频|视频|短片|宣传片)|(?:短?视频|短片)拍摄/u,"video:shoot","一起拍视频"],
  [/(?:剪辑?|后期制作)(?:短?视频|短片)|(?:短?视频|短片)剪辑/u,"video:edit","剪辑视频"],
  [/(?:聊聊?|探讨|交流|请教|分享|讨论)(?:一下|关于)?社[区群]运营|社[区群]运营(?:交流|经验分享)/u,"community:exchange","交流社区运营"],
  [/(?:共建|一起运营|共同运营)社[区群]/u,"community:operate","一起运营社区"],
  [/(?:录制?|合录)(?:一期)?播客/u,"podcast:record","一起录播客"],
];
const normalized = (s:string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
function knownActivity(text:string):Direction|undefined {
  const value=normalized(text);
  const found=activities.filter(([pattern])=>pattern.test(value));
  if(found.length!==1 || !found[0] || /(?:不要|不想|不再|不考虑|拒绝|不做|无需|不含).{0,5}(?:拍|剪|交流|聊|录)/u.test(value))return;
  const [,key,label]=found[0];
  return {key,label};
}

// Custom activities require an explicit, owner-confirmed label. Keep
// unrelated qualifiers, the rest of the listing and its ID out of the key.
function namedActivity(raw:string):Direction|undefined {
  const label=raw.trim();
  const value=normalized(label);
  if(value.length<3 || label.length>60 || /[、,，或/]|^(?:其他合作|合作方向|不限方向|任何合作|各种合作)$/u.test(value))return;
  const known=knownActivity(label);
  if(known)return known;
  if(activities.some(([pattern])=>pattern.test(value)))return;
  return {key:"activity:"+digest(value),label};
}
export function explicitDirection(text:string):Direction|undefined {
  const fields=text.normalize("NFKC").split(/(?:^|[\s,。;!])合作方向\s*:/u);
  if(fields.length===1)return knownActivity(text);
  if(fields.length!==2)return;
  return namedActivity(fields[1]?.split(/[。;!\n]/u)[0]??"");
}

// Prefer an explicit activity field or the confirmed, normalized action and
// object. Older listings have no saved key. A vague free-text goal may still
// receive person-level feedback but must never become a domain-wide exclusion.
export function directionFor(mine:IntentRow,db?:DatabaseSync):Direction|undefined {
  const intent=decode(mine);
  if(intent.collaborationDirection)return intent.collaborationDirection;
  const {facts,domain,role}=intent;
  const field=facts["合作方向"]??facts.direction;
  if(typeof field==="string" && field.trim())return namedActivity(field);
  const explicit=explicitDirection(mine.summary);
  if(explicit || /合作方向\s*[:：]/u.test(mine.summary))return explicit;
  // Only a mutually reviewable buddy topic denotes an exchange. Do not
  // interpret a general business domain as an activity.
  if(db && domain==="custom" && role==="buddy" && table(db,"br_intro_grants")){
    const policy=db.prepare("SELECT policy FROM br_intro_grants WHERE intent=? AND owner=? AND version=? AND fingerprint=?")
      .get(mine.id,mine.owner,mine.version,mine.fingerprint);
    if(policy){
      const {topic}=JSON.parse(String(policy.policy)) as {topic:string};
      if(topic)return knownActivity(topic)??namedActivity("交流"+topic);
    }
  }
  const topic={sport:"activity",trade:"product",talent:"skill",agent:"capability",investment:"",custom:""}[domain];
  const value=facts[topic];
  if(!topic || typeof value!=="string" || !value || value==="none")return;
  const verb=domain==="sport"?"一起参与":role==="supply"?"提供":"寻找";
  return {key:[domain,role,topic,normalized(value)].join(":"),label:verb+" · "+value};
}

export function migrateFeedback(db:DatabaseSync) {
  atomic(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS br_recommendation_rules(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      peer TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      name TEXT NOT NULL, profile_identity INTEGER NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('pause','person','direction')),
      direction_key TEXT NOT NULL, direction_label TEXT NOT NULL, started_at INTEGER NOT NULL,
      until_ms INTEGER, restored_at INTEGER, source TEXT NOT NULL,
      CHECK(owner<>peer), CHECK((scope='direction')=(direction_key<>'')),
      CHECK((scope='pause')=(until_ms IS NOT NULL)));
    CREATE INDEX IF NOT EXISTS br_rules_owner ON br_recommendation_rules(owner,peer,scope,direction_key,restored_at);
    CREATE TABLE IF NOT EXISTS br_recommendation_receipts(
      owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      rule_id TEXT NOT NULL REFERENCES br_recommendation_rules(id) ON DELETE CASCADE,
      PRIMARY KEY(owner,request_id));`));
}

// For queued deliveries the interval starts at enqueue time. A stale item
// cannot be revived by a restore. Fresh recommendations check only "now".
export function suppressionFilter(db:DatabaseSync,owner:string,now:number,since?:number) {
  const peers=new Map<string,Set<string>>();
  const skipped=new Set<string>();
  if(table(db,"br_recommendation_rules")){
    const start=since??now;
    const rows=db.prepare(`SELECT peer,direction_key FROM br_recommendation_rules
      WHERE owner=? AND started_at<=? AND (until_ms IS NULL OR until_ms>?)
      AND (restored_at IS NULL OR restored_at${since===undefined?">":">="}?)`).all(owner,now,start,start);
    for(const row of rows){
      const id=String(row.peer), keys=peers.get(id)??new Set<string>();
      const key=String(row.direction_key);
      if(key.startsWith(opportunityPrefix))skipped.add(id);
      keys.add(key);
      peers.set(id,keys);
    }
  }
  function suppressed(peer:string,mine?:IntentRow|string,match?:string|readonly [IntentRow,IntentRow]) {
    const keys=peers.get(peer);
    if(!keys)return false;
    if(keys.has(""))return true;
    if(match && skipped.has(peer) && keys.has(opportunityPrefix+opportunityKey(db,match)))return true;
    const key=typeof mine==="string"?mine:mine && directionFor(mine,db)?.key;
    return !!key && keys.has(key);
  }
  return Object.assign(suppressed,{active:peers.size>0});
}

function project(row:RuleRow,now:number):RecommendationRule {
  const scope=row.direction_key.startsWith(opportunityPrefix)?"opportunity":row.scope;
  return {id:row.id,name:row.name,scope,source:row.source,startedAt:row.started_at,
    active:row.restored_at===null && (row.until_ms===null||row.until_ms>now),
    ...(row.until_ms===null?{}:{until:row.until_ms}),
    ...(row.direction_label?{direction:row.direction_label}:{})};
}
export function feedbackRuleOwners(db:DatabaseSync,owner:string) {
  const rows=db.prepare(`SELECT id,peer FROM br_recommendation_rules WHERE owner=?
    AND restored_at IS NULL AND (until_ms IS NULL OR until_ms>?)`).all(owner,Date.now());
  return new Map(rows.map(row=>[String(row.id),String(row.peer)]));
}

// Legacy listings keep their alias. Only profile-backed matches follow a
// display-name change. Never expose the underlying actor ID with the rule.
const readRules=`SELECT r.id,r.scope,r.source,r.started_at,r.until_ms,r.restored_at,r.direction_key,r.direction_label,
  CASE WHEN r.profile_identity=1 THEN a.display_name ELSE r.name END AS name
  FROM br_recommendation_rules r JOIN platform_actors a ON a.actor_id=r.peer WHERE r.owner=?`;
export function feedbackRules(db:DatabaseSync,owner:string) {
  const now=Date.now();
  const rows=db.prepare(`${readRules}
    AND restored_at IS NULL AND (until_ms IS NULL OR until_ms>?) ORDER BY started_at DESC,id`)
    .all(owner,now) as unknown as RuleRow[];
  // Resolve titles only from impressions the owner can still inspect. A
  // withdrawal or block must not leave a copy of another person's text here.
  const summaries=new Map<string,string>();
  if(rows.some(r=>r.direction_key.startsWith(opportunityPrefix))){
    for(const card of feedbackCandidates(db,owner,true)){
      if(card.opportunity)summaries.set(opportunityPrefix+card.opportunity,card.summary);
    }
  }
  return rows.map(row=>{
    const rule=project(row,now);
    const summary=summaries.get(row.direction_key);
    if(summary && summary!==rule.direction)rule.opportunitySummary=summary;
    return rule;
  });
}

function response(db:DatabaseSync,owner:string,id?:string):RankView {
  const view:RankView={intents:[],cards:[],feedbackRules:feedbackRules(db,owner)};
  if(id){
    const row=db.prepare(readRules+" AND r.id=?").get(owner,id);
    if(!row)unavailable();
    view.feedbackReceipt=view.feedbackRules?.find(r=>r.id===id)??project(row as unknown as RuleRow,Date.now());
  }
  return view;
}

function replay(db:DatabaseSync,owner:string,requestId:string,fingerprint:string) {
  const prior=db.prepare("SELECT fingerprint,rule_id FROM br_recommendation_receipts WHERE owner=? AND request_id=?")
    .get(owner,requestId);
  if(!prior)return;
  if(prior.fingerprint!==fingerprint)stale("请求编号已用于其他操作，请核对当前设置。");
  return response(db,owner,String(prior.rule_id));
}
export function feedbackReplay(db:DatabaseSync,owner:string,requestId:string,body:string) {
  return replay(db,owner,requestId,digest("agent",body));
}

// Only resolve people from this viewer's own still-authorized impressions.
// Collapse successive reloads, never distinct participants with the same name.
export function feedbackCandidates(db:DatabaseSync,owner:string,skippedOnly=false) {
  const result:{peer:string;name:string;summary:string;recommendationId:string;direction?:string;opportunity?:string}[]=[];
  const grant=access(db,owner);
  const relevant=skippedOnly?`AND EXISTS (SELECT 1 FROM br_recommendation_rules r
    WHERE r.owner=e.viewer AND r.peer=e.peer AND r.restored_at IS NULL AND r.direction_key LIKE 'opportunity:%')`:"";
  const rows=db.prepare(`SELECT id,match_id,candidate,intent,peer FROM (
    SELECT id,match_id,candidate,intent,peer,row_number() OVER (PARTITION BY match_id ORDER BY exposed DESC,id) AS n
    FROM botrank_recommendations e WHERE viewer=? AND subject='human' AND scope='members' AND expires>? ${relevant}
  ) AS visible WHERE n=1`).all(owner,Date.now());
  for(const row of rows){
    try{
      const {mine,peer}=resolveMatch(db,owner,grant,String(row.match_id));
      if(mine.id!==row.intent || peer.id!==row.candidate || peer.owner!==row.peer)continue;
      const direction=directionFor(mine,db)?.label;
      result.push({peer:peer.owner,name:peer.alias,summary:peer.summary,recommendationId:String(row.id),
        ...(skippedOnly?{opportunity:opportunityKey(db,[mine,peer])}:{}),...(direction?{direction}:{})});
    }catch(error){
      if(!(error instanceof BotCampApiError) || (error.httpStatus!==403 && error.httpStatus!==404))throw error;
    }
  }
  return result;
}

export function feedbackTarget(db:DatabaseSync,owner:string,recommendationId:string) {
  const trace=learning(db).trace(owner,clean(recommendationId,128,"推荐"));
  if(!trace || (trace.scope!=="members" && !trace.scope.startsWith("circle:")))unavailable();
  const grant=access(db,owner,trace.scope==="members"?undefined:trace.scope.slice(7));
  const {mine,peer}=resolveMatch(db,owner,grant,trace.matchId);
  const other=decode(peer);
  if(mine.id!==trace.intentId || peer.id!==trace.candidateId || other.organizationName ||
     (other.domain==="agent" && other.role==="supply"))unavailable();
  return {mine,peer,other};
}

function setRule(db:DatabaseSync,owner:string,action:Extract<RecommendationFeedbackAction,{kind:"feedbackSet"}>,
  source:RecommendationRule["source"],now:number) {
  const {scope}=action;
  if(!["pause","person","direction","opportunity"].includes(scope))invalid("请核对反馈范围。");
  const {mine,peer,other}=feedbackTarget(db,owner,action.recommendationId);
  const skip=scope==="opportunity";
  const storedScope=skip?"direction":scope;
  const direction=skip||scope==="direction"?directionFor(mine,db):undefined;
  if(scope==="direction" && !direction)invalid("请先明确这条意图的合作方向。");
  const key=skip?opportunityPrefix+opportunityKey(db,[mine,peer]):direction?.key??"";
  const existing=db.prepare(`SELECT id FROM br_recommendation_rules WHERE owner=? AND peer=?
    AND scope=? AND direction_key=? AND restored_at IS NULL AND (until_ms IS NULL OR until_ms>?)`)
    .get(owner,peer.owner,storedScope,key,now);
  if(existing)return String(existing.id);
  const id=randomUUID();
  db.prepare(`INSERT INTO br_recommendation_rules
    (id,owner,peer,name,profile_identity,scope,direction_key,direction_label,started_at,until_ms,source)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,owner,peer.owner,peer.alias,Number(!!other.profileIdentity),storedScope,key,direction?.label??(skip?mine.summary.slice(0,60):""),now,scope==="pause"?now+week:null,source);
  return id;
}

// Called inside the same authenticated owner transaction by cards and private
// turns. Store the request fingerprint and rule ID, never the private command.
export function applyFeedback(db:DatabaseSync,owner:string,action:RecommendationFeedbackAction,body?:string):RankView {
  const allowed=action.kind==="feedbackSet"?["scope","recommendationId","requestId"]:
    action.kind==="feedbackRestore"?["id","requestId"]:[];
  if(Object.keys(action).some(k=>k!=="kind" && k!=="circleId" && !allowed.includes(k)))invalid("请核对反馈参数。");
  if(action.kind==="feedbackList")return response(db,owner);
  lockPersonalOwner(db,owner);
  const requestId=clean(action.requestId,160,"请求编号");
  const fingerprint=body!==undefined?digest("agent",body):action.kind==="feedbackSet"?
    digest(action.kind,action.scope,action.recommendationId):digest(action.kind,action.id);
  const prior=replay(db,owner,requestId,fingerprint);
  if(prior)return prior;
  const now=Date.now();
  let id:string;
  if(action.kind==="feedbackRestore"){
    id=clean(action.id,128,"反馈编号");
    const rule=db.prepare("SELECT id FROM br_recommendation_rules WHERE owner=? AND id=?").get(owner,id);
    if(!rule)unavailable();
    db.prepare("UPDATE br_recommendation_rules SET restored_at=? WHERE owner=? AND id=? AND restored_at IS NULL")
      .run(now,owner,id);
  }else id=setRule(db,owner,action,body===undefined?"card":"agent",now);
  db.prepare("INSERT INTO br_recommendation_receipts(owner,request_id,fingerprint,rule_id) VALUES(?,?,?,?)")
    .run(owner,requestId,fingerprint,id);
  return response(db,owner,id);
}
