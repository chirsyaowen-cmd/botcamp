import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError, isPostQuote, type ConfirmedPostInput } from "@botcamp/contracts";
import type { CliMemoryService } from "./cli-memory-service.js";
import type { PlatformStore } from "./platform-store.js";
import { postSourceAllowed, recentPostSources, type PostDraftSource } from "./post-draft-source.js";

type Source = Pick<PostDraftSource, "key" | "jobId" | "intentId" | "agentId" | "deviceId">;
type Quote = NonNullable<ConfirmedPostInput["draft_source"]>;
interface Row {
  owner: string; id: string; version: number; kind: "progress" | "recruit"; assistant: string;
  body: string; source: string; quote: string | null; post_id: string | null; discarded: number;
  preview_token: string | null; preview_author: string | null; preview_expires: number | null;
}

export function initPostDrafts(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS post_draft_reviews (
      job_id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS post_draft_grants ON post_draft_reviews(owner,revoked);
    CREATE TABLE IF NOT EXISTS private_post_drafts (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_key TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, assistant TEXT NOT NULL,
      created_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, body TEXT NOT NULL, quote TEXT,
      discarded INTEGER NOT NULL DEFAULT 0, post_id TEXT, preview_token TEXT, preview_author TEXT,
      preview_expires INTEGER, UNIQUE(owner,source_key)
    );
    CREATE INDEX IF NOT EXISTS pending_posts ON private_post_drafts(owner,discarded,post_id,created_at);
  `);
}

function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"当前无权使用这条草稿或来源。");
}
function invalid(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请核对草稿和操作。");
}
function stale(): never {
  throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION,409,"草稿、署名或预览已变化，请重新打开核对。");
}
function enabled(store: PlatformStore, owner: string) {
  return !!store.getDatabaseHandle().prepare("SELECT 1 FROM post_draft_reviews WHERE owner=? AND revoked=0 LIMIT 1").get(owner);
}
function authorized(store: PlatformStore, owner: string, source: Source) {
  const job = store.getDatabaseHandle().prepare(
    "SELECT 1 FROM post_draft_reviews WHERE owner=? AND job_id=? AND revoked=0").get(owner,source.jobId);
  return !!job && postSourceAllowed(store,owner,source);
}

// A newly authorized receipt can rebind an unpublished draft after revocation.
// Never overwrite user edits, reuse a preview or resurrect a discarded or published item.
export function collectPostDrafts(store: PlatformStore, owner: string) {
  if (!enabled(store,owner)) return;
  const insert=store.getDatabaseHandle().prepare(`INSERT INTO private_post_drafts
    (id,owner,source_key,source,kind,assistant,created_at,body) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(owner,source_key) DO UPDATE SET
      source=excluded.source,assistant=excluded.assistant,version=private_post_drafts.version+1,
      preview_token=NULL,preview_author=NULL,preview_expires=NULL
    WHERE private_post_drafts.post_id IS NULL AND private_post_drafts.discarded=0
      AND EXISTS (SELECT 1 FROM post_draft_reviews r WHERE r.owner=private_post_drafts.owner
        AND r.job_id=json_extract(private_post_drafts.source,'$.jobId') AND r.revoked=1)`);
  for (const item of recentPostSources(store,owner)) {
    const {key,jobId,intentId,deviceId,agentId}=item;
    const source={key,jobId,intentId,deviceId,agentId};
    if (!authorized(store,owner,source)) continue;
    insert.run("pd_"+randomUUID(),owner,key,JSON.stringify(source),item.kind,item.agentName,
      new Date(item.finishedAt).toISOString(),item.body);
  }
}

function readQuote(row: Row): Quote | null {
  return row.quote ? JSON.parse(row.quote) as Quote : null;
}

function view(store: PlatformStore, row: Row) {
  const {id,version,kind,body,assistant}=row;
  const quote=readQuote(row);
  if (!quote) return {id,version,kind,body,assistant,quote:null};
  // Never hand back an old copy of a task after its read permission has changed.
  try {
    store.resolvePostQuote(row.owner,quote);
    return {id,version,kind,body,assistant,quote};
  } catch (error) {
    if (!(error instanceof BotCampApiError)) throw error;
    return {id,version,kind,body,assistant,quote:null,quote_unavailable:true};
  }
}

function pending(store: PlatformStore, owner: string) {
  return (store.getDatabaseHandle().prepare(`SELECT * FROM private_post_drafts
    WHERE owner=? AND discarded=0 AND post_id IS NULL ORDER BY created_at DESC,id`).all(owner) as unknown as Row[])
    .filter(row=>authorized(store,owner,JSON.parse(row.source) as Source));
}

export function postDraftRequest(store: PlatformStore, owner: string, input: Record<string,unknown>,
  memory: CliMemoryService | undefined, assistant = false) {
  const db=store.getDatabaseHandle();
  const actor=store.getActorById(owner);
  if (actor?.kind!=="human") denied();
  const {kind,id,version,confirmed}=input;
  const keys=(...fields:string[])=>Object.keys(input).every(key=>key==="kind" || fields.includes(key));
  if (assistant) {
    if (!keys("main_id") || !input.main_id || store.projectReviews.main(owner)?.actor_id!==input.main_id ||
        (kind!=="collect" && kind!=="status") || !enabled(store,owner)) denied();
    if (kind==="collect") collectPostDrafts(store,owner);
    return {pending:pending(store,owner).length};
  }
  if (kind==="list" && keys()) {
    const active=enabled(store,owner);
    if (!active) return {enabled:false,items:[]};
    collectPostDrafts(store,owner);
    return {enabled:true,items:pending(store,owner).map(row=>view(store,row))};
  }
  if (kind==="review" && keys("family","confirmed")) {
    if (confirmed!==true || (input.family!=="codex" && input.family!=="claude")) invalid();
    if (!memory) throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION,503,"整理服务暂时不可用。");
    const family=input.family;
    return store.runAtomicTransaction(()=>{
      // A lost response must not enqueue another read of the same assistant's history.
      const pending=db.prepare(`SELECT j.job_id,j.status,j.oar_runtime_family FROM runner_bot_jobs j
        JOIN post_draft_reviews r ON r.job_id=j.job_id
        WHERE r.owner=? AND r.revoked=0 AND j.status IN ('queued','running','claimed') LIMIT 1`).get(owner);
      if (pending) {
        if (pending.oar_runtime_family!==family)
          throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION,409,"请先等当前助手完成整理。");
        return {enabled:true,status:pending.status,jobId:pending.job_id};
      }
      const result=memory.enqueuePulse({ownerActorId:owner,mode:"discover",cliFamily:family,oneShot:true});
      db.prepare("INSERT INTO post_draft_reviews(job_id,owner) VALUES(?,?)").run(result.job_id,owner);
      return {enabled:true,status:result.pulse_status,jobId:result.job_id};
    });
  }
  if (kind==="revoke" && keys("confirmed") && confirmed===true) {
    return store.runAtomicTransaction(()=>{
      db.prepare("UPDATE post_draft_reviews SET revoked=1 WHERE owner=?").run(owner);
      db.prepare(`UPDATE private_post_drafts SET preview_token=NULL,preview_author=NULL,preview_expires=NULL
        WHERE owner=? AND post_id IS NULL`).run(owner);
      const jobs=db.prepare(`SELECT j.job_id FROM runner_bot_jobs j JOIN post_draft_reviews r ON j.job_id=r.job_id
        WHERE r.owner=? AND j.status IN ('queued','claimed','running')`).all(owner);
      for (const job of jobs) store.requestStopRunnerJob({jobId:String(job.job_id),runnerOnline:false});
      return {enabled:false};
    });
  }
  if (typeof id!=="string" || !id || !Number.isSafeInteger(version)) invalid();
  return store.runAtomicTransaction(()=>{
    const row=db.prepare("SELECT * FROM private_post_drafts WHERE owner=? AND id=?").get(owner,id) as unknown as Row|undefined;
    if (!row || row.discarded || !authorized(store,owner,JSON.parse(row.source) as Source)) denied();
    if (row.version!==version) stale();
    if (kind==="publish") {
      if (!keys("id","version","token","confirmed") || confirmed!==true ||
          !row.preview_token || input.token!==row.preview_token) denied();
      if (row.post_id) {
        const post=store.getSocialPostById(row.post_id,owner);
        if (!post) denied();
        return {post,replayed:true};
      }
      if (row.preview_author!==actor.display_name || !row.preview_expires || row.preview_expires<Date.now()) stale();
      const artifact=store.resolvePostQuote(owner,readQuote(row));
      const post=store.createSocialPost({authorActorId:owner,body:copy(row),artifact,squareOnly:true,skipAutoPairing:true});
      const result=db.prepare(`UPDATE private_post_drafts SET post_id=?,quote=NULL,body=''
        WHERE owner=? AND id=? AND version=? AND preview_token=? AND post_id IS NULL AND discarded=0`)
        .run(post.post_id,owner,id,version,row.preview_token);
      if (result.changes!==1) stale();
      return {post,replayed:false};
    }
    if (row.post_id) stale();
    if (kind==="preview" && keys("id","version")) {
      const quote=store.resolvePostQuote(owner,readQuote(row));
      const token=randomUUID();
      const result=db.prepare(`UPDATE private_post_drafts SET preview_token=?,preview_author=?,preview_expires=?
        WHERE owner=? AND id=? AND version=? AND post_id IS NULL AND discarded=0`)
        .run(token,actor.display_name,Date.now()+15*60_000,owner,id,version);
      if (result.changes!==1) stale();
      return {preview:{id,version,author:actor.display_name,body:copy(row),quote:quote?.content??null,token}};
    }
    if (kind==="save" && keys("id","version","body","quote")) {
      const source=input.quote;
      if (!isPostQuote(source) || typeof input.body!=="string" || !input.body.trim() || input.body.trim().length>15900) invalid();
      store.resolvePostQuote(owner,source);
      const quote=source?JSON.stringify(source):null;
      const body=input.body.trim();
      const result=db.prepare(`UPDATE private_post_drafts SET body=?,quote=?,version=version+1,
        preview_token=NULL,preview_author=NULL,preview_expires=NULL
        WHERE owner=? AND id=? AND version=? AND post_id IS NULL AND discarded=0`).run(body,quote,owner,id,version);
      if (result.changes!==1) stale();
      return {item:view(store,{...row,body,quote,version:version+1})};
    }
    if (kind==="discard" && keys("id","version","confirmed") && confirmed===true) {
      const result=db.prepare(`UPDATE private_post_drafts SET discarded=1,quote=NULL,body='',
        preview_token=NULL,preview_author=NULL,preview_expires=NULL
        WHERE owner=? AND id=? AND version=? AND post_id IS NULL AND discarded=0`).run(owner,id,version);
      if (result.changes!==1) stale();
      return {discarded:true};
    }
    invalid();
  });
}

function copy(row: Row) {
  return row.body+"\n\n整理助手 · "+row.assistant;
}
