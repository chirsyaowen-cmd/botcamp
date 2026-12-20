import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError, type VisitorQuestionTarget } from "@botcamp/contracts";
import type { memberProfile } from "./member-profile.js";
import type { PlatformStore } from "./platform-store.js";
import { specialistEngine } from "./specialist-execution.js";

type Profile = ReturnType<typeof memberProfile>;
type Work = Profile["works"][number];
type Credit = { work_id:string; agent_id:string; version:string };
export function initVisitorQuestions(db:DatabaseSync) {
  // The same built-in bot can represent many humans. Neither its IM thread
  // nor its inbox is an authority to read a visitor's questions.
  db.exec(`
    CREATE TABLE IF NOT EXISTS im_visitor_credits (
      owner_id TEXT NOT NULL, work_id TEXT NOT NULL, agent_id TEXT NOT NULL, version TEXT NOT NULL,
      PRIMARY KEY(owner_id,work_id));
    CREATE TABLE IF NOT EXISTS im_visitor_permissions (
      owner_id TEXT NOT NULL, peer_id TEXT NOT NULL, version TEXT NOT NULL, engine TEXT NOT NULL,
      PRIMARY KEY(owner_id,peer_id));
    CREATE TABLE IF NOT EXISTS im_visitor_threads (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, visitor_id TEXT NOT NULL, agent_id TEXT NOT NULL,
      work_id TEXT NOT NULL, target_id TEXT NOT NULL UNIQUE, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS im_visitor_inbox ON im_visitor_threads(owner_id,updated_at);
    CREATE TABLE IF NOT EXISTS im_visitor_turns (
      thread_id TEXT NOT NULL REFERENCES im_visitor_threads(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, visitor_id TEXT NOT NULL, client_id TEXT NOT NULL,
      question TEXT NOT NULL, answer TEXT NOT NULL,
      PRIMARY KEY(thread_id,seq), UNIQUE(visitor_id,client_id));
  `);
}

// Releasing a block or switching back must never revive queued requests.
export function rotateVisitorAccess(store:PlatformStore, owner:string, peer="", engine="") {
  if(!store.inbox.enabled)return;
  store.getDatabaseHandle().prepare(`INSERT INTO im_visitor_permissions(owner_id,peer_id,version,engine)
    VALUES(?,?,?,?) ON CONFLICT(owner_id,peer_id) DO UPDATE SET version=excluded.version, engine=excluded.engine`)
    .run(owner,peer,randomUUID(),engine);
}

function permission(store:PlatformStore,owner:string,peer="") {
  return store.getDatabaseHandle().prepare("SELECT version,engine FROM im_visitor_permissions WHERE owner_id=? AND peer_id=?")
    .get(owner,peer);
}
function credits(store:PlatformStore,owner:string) {
  const rows = store.getDatabaseHandle().prepare("SELECT work_id,agent_id,version FROM im_visitor_credits WHERE owner_id=?")
    .all(owner) as Credit[];
  return new Map(rows.map(row=>[row.work_id,row]));
}

export function visitorDenied():never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"无法访问这段问答，请检查作品、署名和 Agent 授权。");
}

function verifySource(store:PlatformStore,owner:string,agent:string,work:Work,source:unknown) {
  if(!source || typeof source!=="object")visitorDenied();
  const {task_id,artifact_id,revision}=source as Record<string,unknown>;
  if(typeof task_id!=="string" || typeof artifact_id!=="string" || typeof revision!=="number")visitorDenied();
  const task=store.assertCanReadWorkspaceTask(task_id,owner);
  const files=task.revision_history?.filter(v=>v.revision===revision).flatMap(v=>v.artifacts)
    .filter(a=>a.artifact_id===artifact_id && a.task_id===task_id && a.revision===revision);
  const content=files?.[0]?.content;
  if(task.requested_by.actor_id!==owner || task.assigned_bot.actor_id!==agent || files?.length!==1 ||
    !content || "data:text/plain;base64,"+Buffer.from(content).toString("base64")!==work.file)visitorDenied();
}

// Called inside the portfolio revision transaction. Only the owner can
// credit a work. Legacy edits don't silently sign replacement content.
export function saveVisitorAccess(store:PlatformStore,owner:string,input:Record<string,unknown>,
  works:Work[], publicExperience:string) {
  if(!store.inbox.enabled)return;
  const db=store.getDatabaseHandle();
  const prior=db.prepare("SELECT data FROM actor_portfolios WHERE actor=?").get(owner);
  const old=prior ? JSON.parse(String(prior.data)) as {works:Work[];hidden:string[];experience?:string} : undefined;
  const before=old && !old.hidden.includes("experience") ? old.experience : "";
  const grant=permission(store,owner)?.engine ?? "";
  const next=input.question_grant ?? grant;
  if(typeof next!=="string")visitorDenied();
  if(next!==grant && next && specialistEngine(store,owner).id!==next)visitorDenied();
  if(next!==grant || (before && !publicExperience.includes(before)))rotateVisitorAccess(store,owner,"",next);

  const existing=credits(store,owner);
  const raw=input.works as Record<string,unknown>[];
  const bot=store.projectReviews.main(owner);
  db.prepare("DELETE FROM im_visitor_credits WHERE owner_id=?").run(owner);
  const insert=db.prepare("INSERT INTO im_visitor_credits(owner_id,work_id,agent_id,version) VALUES(?,?,?,?)");
  for(const [index,w] of works.entries()) {
    const credit=existing.get(w.id);
    const item=raw[index];
    if(!item)visitorDenied();
    const priorWork=old?.works.find(row=>row.id===w.id);
    const same=priorWork && (["title","summary","file","url","filename"] as const).every(k=>w[k]===priorWork[k]);
    const agent=item.agent_id===undefined ? same && credit?.agent_id : item.agent_id;
    if(agent===undefined || agent===false || agent==="")continue;
    if(typeof agent!=="string" || works.filter(x=>x.id===w.id).length!==1 || w.id.startsWith("specialist_"))visitorDenied();
    const unchanged=same && credit?.agent_id===agent;
    if(!unchanged && agent!==bot?.actor_id)visitorDenied();
    if(item.credit_source!==undefined)verifySource(store,owner,agent,w,item.credit_source);
    insert.run(owner,w.id,agent,unchanged && priorWork.shared===w.shared ? credit.version : randomUUID());
  }
}

// Reuse the owner's policy and work index for a single mailbox request.
// Each visitor still gets a separate block check and authorization version.
export function questionDirectory(store:PlatformStore,owner:string,profile:Profile) {
  const bot=store.projectReviews.main(owner);
  const policy=permission(store,owner);
  const engine=specialistEngine(store,owner);
  const enabled=!!bot && bot.online_state!=="offline" && engine.available &&
    (engine.engine==="builtin" || !!engine.id && policy?.engine===engine.id);
  const links=credits(store,owner);
  const label=profile.name || (engine.engine==="builtin" ? "BotCamp" : "主助手");
  const ownerName=store.getActorById(owner)?.display_name;
  const signed=new Map<string,Work>();
  for(const w of profile.works)if(w.shared && links.has(w.id))signed.set(w.id,w);
  const binding=bot && permission(store,owner,bot.actor_id)?.version;
  function forVisitor(viewer:string) {
    if(viewer===owner || !enabled || !bot || !ownerName ||
      store.isBlockedEitherDirection(owner,viewer) || store.isBlockedEitherDirection(viewer,bot.actor_id))return;
    const agent_id=bot.actor_id;
    const versions=[policy?.version,permission(store,owner,viewer)?.version,
      permission(store,viewer,agent_id)?.version,binding];
    return (workId?:string):VisitorQuestionTarget|undefined=>{
      const work=workId && signed.get(workId);
      const link=work ? links.get(work.id) : undefined;
      if(workId && (!work || link?.agent_id!==agent_id))return;
      const target_id=createHash("sha256").update(JSON.stringify([owner,agent_id,viewer,versions,engine.id,
        workId||undefined,link?.version])).digest("hex");
      return {owner_id:owner,owner_name:ownerName,agent_id,agent_name:label,target_id,
        ...(work?{work_id:work.id,work_title:work.title}:{})};
    };
  }
  return {forVisitor,links,engine:{...engine,enabled,granted:!!policy?.engine,agent_id:bot?.actor_id}};
}

// Keep private proof IDs, model settings and delegation state out of
// publicly shared work objects and recommendation source fingerprints.
export function questionPortfolio(store:PlatformStore,viewer:string,owner:string,profile:Profile) {
  const {forVisitor,links,engine}=questionDirectory(store,owner,profile);
  const own=owner===viewer;
  const target=forVisitor(viewer);
  return {...profile,question_target:target?.(),
    ...(own ? {question_engine:engine} : {}),
    works:profile.works.map(w=>({...w,...(own ? {agent_id:links.get(w.id)?.agent_id} : {}),question_target:target?.(w.id)}))};
}
