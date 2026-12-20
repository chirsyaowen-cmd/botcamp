import {createHash} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError, type BotRankIntent, type CapabilityProfile, type CirclePolicy } from "@botcamp/contracts";
import { isPostgres, pgNative } from "../storage/postgres.js";
import { clean, invalid, parseDraft, reviewDraft } from "../circle-rules.js";
import { BotRankNegotiations } from "./negotiation.js";
import { LearningStore } from "./learning.js";
import { BotRankIndex } from "./retrieval.js";

export function denied(message="当前授权不允许该操作。"):never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,message);
}
export function stale(message="内容已过期或已变更，请刷新后重试。"):never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,message);
}
export function unavailable():never {
  throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND,404,"当前内容不可用。");
}
export function atomic<T>(db:DatabaseSync,work:()=>T):T {
  db.exec("SAVEPOINT botrank_update");
  try {
    const result=work();
    db.exec("RELEASE botrank_update");
    return result;
  }catch(e){
    db.exec("ROLLBACK TO botrank_update; RELEASE botrank_update");
    throw e;
  }
}
// IM allocates rooms before either participant can be a member. Run only
// synchronous, server-selected writes for a checked match, never caller SQL.
// Restore the requesting scope on success and via the savepoint on failure.
export function matchedImWrite<T extends string|undefined>(db:DatabaseSync,participants:readonly string[],write:()=>T,scope="members"):T {
  if(!db.isTransaction)denied();
  if(!isPostgres(db))return write();
  const context=pgNative(db,`SELECT current_setting('botcamp.mode',true) AS mode,
    current_setting('botcamp.actor',true) AS actor,current_setting('botcamp.scope',true) AS scope`).rows[0];
  if(context?.mode==="backend")return write();
  if(context?.mode!=="request" || context.scope!==scope || !participants.includes(String(context.actor)))denied();
  return atomic(db,()=>{
    pgNative(db,"SET LOCAL botcamp.mode='backend'");
    const result=write();
    pgNative(db,"SET LOCAL botcamp.mode='request'");
    return result;
  });
}

export function digest(...keys:string[]) {
  return createHash("sha256").update(JSON.stringify(keys)).digest("base64url");
}
export const pairKey=(scope:string,a:string,b:string)=>"brm_"+digest(scope,...[a,b].sort());
export function table(db:DatabaseSync,name:string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

const stores=new WeakMap<DatabaseSync,LearningStore>();
export function learning(db:DatabaseSync) {
  let store=stores.get(db);
  if(!store){store=new LearningStore(db);stores.set(db,store);}
  return store;
}

export type Access={ scope:string; version:number; circle?:string; policy?:CirclePolicy; title?:string };
export function access(db:DatabaseSync,owner:string,circle?:string,write=false):Access{
  if(!db.prepare("SELECT 1 FROM platform_actors WHERE actor_id=? AND kind='human'").get(owner))denied();
  if(circle===undefined)return {scope:"members",version:1};
  if(clean(circle,128,"圈子")!==circle)invalid("请检查圈子编号。");
  const row=db.prepare(`SELECT p.version,p.policy_json,c.title,s.muted
    FROM dist_circle_members m JOIN circle_policies p ON m.circle_id=p.circle_id
    JOIN dist_circles c ON p.circle_id=c.circle_id
    LEFT JOIN circle_sanctions s ON s.circle_id=p.circle_id AND s.actor_id=m.actor_id
    WHERE m.actor_id=? AND p.circle_id=? AND p.archived=0 AND COALESCE(s.removed,0)=0`).get(owner,circle);
  if(!row || (write && row.muted))denied("请检查圈子成员身份和发言权限。");
  return {scope:"circle:"+circle,version:Number(row.version),circle,policy:JSON.parse(String(row.policy_json)) as CirclePolicy,title:String(row.title)};
}
export function blocked(db:DatabaseSync,a:string,b:string,scope:string) {
  if(table(db,"bc_actor_blocks") && db.prepare(`SELECT 1 FROM bc_actor_blocks WHERE
    (blocker_actor_id=? AND blocked_actor_id=?) OR (blocker_actor_id=? AND blocked_actor_id=?)`).get(a,b,b,a)) return true;
  return table(db,"v55_discovery_feedback") && !!db.prepare(`SELECT 1 FROM v55_discovery_feedback
    WHERE until_ms>? AND (reason='block' OR (circle_id=? AND reason='busy')) AND
    ((owner=? AND peer=?) OR (owner=? AND peer=?))`).get(Date.now(),scope.startsWith("circle:")?scope.slice(7):"",a,b,b,a);
}
export interface IntentRow {
  id:string;owner:string;scope:string;version:number;status:string;expires:number;structured:string;
  alias:string;summary:string;disclosed:string;capability:string;previous:string;form:string;fingerprint:string;
}
export const decode=(row:IntentRow)=>JSON.parse(row.structured) as BotRankIntent;
export const capabilityOf=(row:IntentRow)=>row.capability?JSON.parse(row.capability) as CapabilityProfile:undefined;
export const fieldsOf=(row:IntentRow)=>JSON.parse(row.form) as Record<string,string>;
export const disclosedKeys=(row:IntentRow)=>JSON.parse(row.disclosed) as string[];
const aliases:Record<string,string>={"品类":"product","数量":"quantity","起订量":"moq","活动":"activity","水平":"level","领域":"industry","轮次":"stage","目标市场":"market","岗位":"skill","交期":"delivery_days"};
export function circleDraft(row:IntentRow,policy:CirclePolicy) {
  const intent=decode(row),fields=fieldsOf(row);
  const text=(value:unknown)=>typeof value==="string"||typeof value==="number"?String(value):"";
  return parseDraft({kind:intent.role,city:text(intent.facts.city),title:row.summary.slice(0,90),
    body:row.summary,fields:Object.fromEntries(policy.fields.map(f=>[f.name,fields[f.name]??text(intent.facts[aliases[f.name]??f.name])]))},policy);
}
export function enforcePolicy(row:IntentRow,grant:Access) {
  if(!grant.policy)return;
  if(!grant.policy.autoMatch)denied("本圈尚未启用匹配。");
  const draft=circleDraft(row,grant.policy);
  const reason=reviewDraft({...draft,body:[row.alias,row.summary,row.capability,...Object.values(publicFacts(row))].join(" ")},grant.policy,grant.title??"");
  if(reason)denied("内容需要按圈规复核，请在圈子内发布。");
}
export function publicFacts(row:IntentRow){
  const {facts}=decode(row);
  return Object.fromEntries(disclosedKeys(row).filter(k=>Object.hasOwn(facts,k)).map(k=>[k,facts[k]??""]));
}
export function indexDocument(row:IntentRow){
  const i=decode(row);
  return {id:row.id,scope:"rank:"+row.scope,ownerId:row.owner,domain:i.domain,role:i.role,expiresAt:row.expires,
    text:[i.domain,row.summary,...Object.values(publicFacts(row))].join(" ").slice(0,8000)};
}
export function migrate(db:DatabaseSync) {
  atomic(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS br_versions(name TEXT PRIMARY KEY,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS br_intents(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      scope TEXT NOT NULL,version INTEGER NOT NULL,status TEXT NOT NULL CHECK (status IN ('draft','active','withdrawn')),
      expires INTEGER NOT NULL,structured TEXT NOT NULL,alias TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',
      disclosed TEXT NOT NULL DEFAULT '[]',capability TEXT NOT NULL DEFAULT '',previous TEXT NOT NULL DEFAULT '',
      form TEXT NOT NULL DEFAULT '{}',fingerprint TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS br_searches(
      intent TEXT PRIMARY KEY REFERENCES br_intents(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1, long_term INTEGER NOT NULL DEFAULT 0,
      deadline INTEGER NOT NULL, grant_until INTEGER NOT NULL, last_decision INTEGER NOT NULL,
      keep_deadline INTEGER NOT NULL DEFAULT 0, end_reason TEXT NOT NULL DEFAULT '',
      selected_match TEXT NOT NULL DEFAULT '', closed_count INTEGER NOT NULL DEFAULT 0,
      versioned INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS br_search_restarts(
      owner TEXT NOT NULL, request_id TEXT NOT NULL, original TEXT NOT NULL REFERENCES br_intents(id) ON DELETE CASCADE,
      draft TEXT NOT NULL UNIQUE, PRIMARY KEY(owner,request_id));
    CREATE INDEX IF NOT EXISTS br_restart_origin ON br_search_restarts(original);
    CREATE TABLE IF NOT EXISTS br_personal(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      version INTEGER NOT NULL,updated INTEGER NOT NULL,expires INTEGER NOT NULL,
      entry_json TEXT NOT NULL, fingerprint TEXT NOT NULL,UNIQUE(owner,fingerprint));
    CREATE TABLE IF NOT EXISTS br_privacy(
      intent TEXT PRIMARY KEY REFERENCES br_intents(id) ON DELETE CASCADE,
      chat INTEGER NOT NULL CHECK(chat IN (0,1)),auto_group INTEGER NOT NULL CHECK(auto_group IN (0,1)),
      project TEXT NOT NULL,ceiling TEXT NOT NULL,notes TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS br_preference_receipts(
      owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,memory TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(owner,request_id));
    CREATE INDEX IF NOT EXISTS br_personal_owner ON br_personal(owner,expires);
    CREATE INDEX IF NOT EXISTS br_personal_scope ON br_personal(
      owner,(COALESCE(json_extract(entry_json,'$.circleId'),'')),updated DESC,id,version);
    CREATE INDEX IF NOT EXISTS br_personal_adopted ON br_personal(
      owner,(COALESCE(json_extract(entry_json,'$.circleId'),'')))
      WHERE json_extract(entry_json,'$.adoptedId') IS NOT NULL;
    CREATE TABLE IF NOT EXISTS br_sync_sources(
      owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      scope TEXT NOT NULL,source TEXT NOT NULL,received INTEGER,coverage TEXT,
      key_hash TEXT UNIQUE,key_expires INTEGER,PRIMARY KEY(owner,scope,source));
    CREATE INDEX IF NOT EXISTS br_sync_keys ON br_sync_sources(key_expires) WHERE key_expires IS NOT NULL;
    CREATE TABLE IF NOT EXISTS br_sync_inbox(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      scope TEXT NOT NULL,source TEXT NOT NULL,fingerprint TEXT NOT NULL,
      received INTEGER NOT NULL,expires INTEGER NOT NULL,payload TEXT,
      UNIQUE(owner,scope,source,fingerprint));
    CREATE INDEX IF NOT EXISTS br_sync_expiry ON br_sync_inbox(expires);
    CREATE INDEX IF NOT EXISTS br_sync_pending ON br_sync_inbox(owner,scope,received,id) WHERE payload IS NOT NULL;
    CREATE TABLE IF NOT EXISTS br_personal_links(
      intent TEXT PRIMARY KEY REFERENCES br_intents(id) ON DELETE CASCADE,
      owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      memory TEXT NOT NULL REFERENCES br_personal(id) ON DELETE CASCADE,
      version INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS br_personal_source ON br_personal_links(owner,memory);
    CREATE INDEX IF NOT EXISTS br_owner ON br_intents(owner,scope,status,created DESC);
    CREATE INDEX IF NOT EXISTS br_expiry ON br_intents(expires);
    CREATE INDEX IF NOT EXISTS br_draft_expiry ON br_intents(expires) WHERE status='draft';
    CREATE UNIQUE INDEX IF NOT EXISTS br_unique ON br_intents(scope,owner,fingerprint) WHERE status='active';
    CREATE TABLE IF NOT EXISTS br_matches(
      id TEXT PRIMARY KEY,scope TEXT NOT NULL,a TEXT NOT NULL REFERENCES br_intents(id) ON DELETE CASCADE,
      b TEXT NOT NULL REFERENCES br_intents(id) ON DELETE CASCADE,negotiation TEXT, CHECK(a<>b));
    CREATE INDEX IF NOT EXISTS br_a ON br_matches(a);
    CREATE INDEX IF NOT EXISTS br_b ON br_matches(b);
    CREATE TABLE IF NOT EXISTS br_questions(
      match_id TEXT REFERENCES br_matches(id) ON DELETE CASCADE,recipient TEXT NOT NULL,
      label TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(match_id,recipient,label));
    CREATE TABLE IF NOT EXISTS br_identity(owner TEXT REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      scope TEXT,pub TEXT NOT NULL,priv TEXT NOT NULL,PRIMARY KEY(owner,scope));
    CREATE TABLE IF NOT EXISTS br_exchange(owner TEXT,scope TEXT,issuer TEXT,id TEXT,doc TEXT NOT NULL,
      expires INTEGER NOT NULL,revoked INTEGER NOT NULL,PRIMARY KEY(owner,scope,issuer,id),
      FOREIGN KEY(owner,scope) REFERENCES br_identity(owner,scope) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS br_outbox(intent TEXT REFERENCES br_intents(id) ON DELETE CASCADE,
      audience TEXT,ref TEXT NOT NULL,PRIMARY KEY(intent,audience));
    CREATE TABLE IF NOT EXISTS br_attestations(
      id TEXT PRIMARY KEY,match_id TEXT NOT NULL,issuer TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      subject TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,skill TEXT NOT NULL,contribution TEXT NOT NULL,
      receipt TEXT NOT NULL,completed TEXT NOT NULL,UNIQUE(issuer,match_id),CHECK(issuer<>subject));
    CREATE INDEX IF NOT EXISTS br_certificate_owner ON br_attestations(subject);
    INSERT OR IGNORE INTO br_versions(name,version) VALUES ('core',1);
  `));
}
export function stopUnsigned(db:DatabaseSync,id:string) {
  if(!table(db,"botrank_negotiations"))return;
  const rows=db.prepare("SELECT id FROM br_matches WHERE (a=? OR b=?) AND negotiation IS NOT NULL").all(id,id);
  if(!rows.length)return;
  const talks=new BotRankNegotiations(db);
  for(const m of rows)talks.stopPending(String(m.id));
}
// Personal-memory and credential revocations also withdraw bound listings.
// Invalidate conversations in the same transaction on every withdrawal path.
const withdrawalHandlers = new WeakMap<DatabaseSync, (intentId: string) => void>();
export function onWithdrawal(db: DatabaseSync, handler: (intentId: string) => void) {
  withdrawalHandlers.set(db, handler);
}
export function withdraw(db:DatabaseSync,index:BotRankIndex,row:IntentRow) {
  // Unconfirmed copies remain subject to withdrawal of their source.
  db.prepare(`DELETE FROM br_intents WHERE status='draft' AND fingerprint='' AND id IN
    (SELECT draft FROM br_search_restarts WHERE original=?)`).run(row.id);
  stopUnsigned(db,row.id);
  if (row.scope === "members") withdrawalHandlers.get(db)?.(row.id);
  index.remove("rank:"+row.scope,row.id);
  db.prepare(`UPDATE br_privacy SET revision=revision+1,chat=0,auto_group=0,
    project='',ceiling='',notes='' WHERE intent=?`).run(row.id);
  db.prepare(`UPDATE br_intents SET status='withdrawn', structured='{}',capability='',form='{}',disclosed='[]',
    summary='',alias='',fingerprint='' WHERE id=?`).run(row.id);
}
// Acquire before touching the owner's memory, intent or link rows. A single
// owner per operation avoids any multi-owner ordering requirement. Ordinary
// membership reads don't lock membership rows held by a concurrent departure.
export function lockPersonalOwner(db:DatabaseSync,owner:string) {
  if(isPostgres(db))pgNative(db,"SELECT pg_advisory_xact_lock(hashtextextended($1,83901))",[owner]);
}

export function leaveRankScope(db:DatabaseSync,circle:string,owner:string){
  // A pending import may have already checked membership. Serialize cleanup
  // with its commit, or a late insert would survive a leave and rejoin.
  lockPersonalOwner(db,owner);
  const scope="circle:"+circle;
  if(table(db,"br_intents")){
    const index=new BotRankIndex(db);
    for(const row of db.prepare("SELECT * FROM br_intents WHERE owner=? AND scope=?").all(owner,scope)){
      stopUnsigned(db,String(row.id));
      index.remove("rank:"+scope,String(row.id));
    }
    db.prepare("DELETE FROM br_intents WHERE owner=? AND scope=?").run(owner,scope);
    db.prepare("DELETE FROM br_identity WHERE owner=? AND scope=?").run(owner,scope);
    if(table(db,"br_sync_sources")){
      db.prepare("DELETE FROM br_sync_sources WHERE owner=? AND scope=?").run(owner,scope);
      db.prepare("DELETE FROM br_sync_inbox WHERE owner=? AND scope=?").run(owner,scope);
    }
    if(table(db,"br_personal")) db.prepare(
      "DELETE FROM br_personal WHERE owner=? AND json_extract(entry_json,'$.circleId')=?"
    ).run(owner,circle);
  }
  learning(db).revoke(owner,scope);
}
