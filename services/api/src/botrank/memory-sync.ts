import {randomBytes, randomUUID} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {
  memoryProviderNames, memoryTextKey, syncSources, checkMemorySyncAction, isSyncWriteKey, parseMemorySync, reviewSyncItem,
  type MemorySyncAction, type MemorySyncView, type PersonalAction, type PersonalEntry,
  type SyncDraft, type SyncItem, type SyncPacket, type SyncSource,
} from "@botcamp/contracts";
import {invalid} from "../circle-rules.js";
import {rankContext} from "../storage/pg-runtime.js";
import {personalRequest} from "./personal.js";
import type {BotRankIndex} from "./retrieval.js";
import {access, atomic, denied, digest, lockPersonalOwner, stale, table} from "./store.js";

const day = 86_400_000;
const receipt = Object.freeze({status:"pending_owner_review"} as const);
type Inbox = {db:DatabaseSync; owner:string; scope:string; now:number};
type Decision = Extract<MemorySyncAction,{kind:"decide"}>;

function readPacket(raw:unknown):SyncPacket {
  try { return parseMemorySync(raw); }
  catch { return invalid("请检查同步格式、时间范围和敏感信息。"); }
}

// The lock is shared with archive edits and circle departures. A valid
// capability is checked again under the lock, never just at HTTP ingress.
function inScope<T>(db:DatabaseSync,owner:string,circle:string|undefined,fn:(inbox:Inbox)=>T) {
  lockPersonalOwner(db,owner);
  const {scope}=access(db,owner,circle);
  const now=Date.now();
  return rankContext(db,owner,scope,()=>{
    db.prepare("DELETE FROM br_sync_inbox WHERE owner=? AND scope=? AND expires<=?").run(owner,scope,now);
    return fn({db,owner,scope,now});
  });
}

export function sweepMemorySync(db:DatabaseSync,now=Date.now()) {
  // SQLite upgrades lazily on first use of BotRank.
  if (!table(db,"br_sync_inbox")) return;
  atomic(db,()=>{
    db.prepare("DELETE FROM br_sync_inbox WHERE expires<=?").run(now);
    db.prepare("UPDATE br_sync_sources SET key_hash=NULL,key_expires=NULL WHERE key_expires<=?").run(now);
  });
}

function fingerprint(owner:string,scope:string,source:SyncSource,item:SyncItem) {
  // Coverage, timestamps and transport are not part of the claim. Replaying
  // the same claim via a Shortcut and manually must not duplicate the draft.
  return digest(owner,scope,source,item.op,item.kind,item.basis,
    memoryTextKey(item.text),memoryTextKey(item.previous??""),memoryTextKey(item.quote));
}

function stage({db,owner,scope,now}:Inbox,packet:SyncPacket,channel:SyncDraft["channel"]) {
  const {source,coverage}=packet;
  const insert=db.prepare(`INSERT INTO br_sync_inbox(id,owner,scope,source,fingerprint,received,expires,payload)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner,scope,source,fingerprint) DO NOTHING`);
  let added=0;
  for (const item of packet.items) {
    const draft:SyncDraft={id:randomUUID(),source,coverage,channel,item,receivedAt:now,expiresAt:now+7*day};
    added+=Number(insert.run(draft.id,owner,scope,source,fingerprint(owner,scope,source,item),
      now,draft.expiresAt,JSON.stringify(draft)).changes);
  }
  if (added) {
    const count=db.prepare("SELECT count(*) AS n FROM br_sync_inbox WHERE owner=? AND scope=? AND payload IS NOT NULL")
      .get(owner,scope);
    if (Number(count?.n)>60) stale("请本人先处理待核对箱中的草稿。");
  }
  db.prepare(`INSERT INTO br_sync_sources(owner,scope,source,received,coverage) VALUES(?,?,?,?,?)
    ON CONFLICT(owner,scope,source) DO UPDATE SET received=excluded.received,coverage=excluded.coverage`)
    .run(owner,scope,source,now,coverage);
  return receipt;
}

/** OAuth/MCP can only supply a packet. No access to queue contents or decisions. */
export function submitMemorySync(db:DatabaseSync,owner:string,circle:string|undefined,raw:unknown,alive:()=>boolean) {
  if (!alive()) denied();
  return atomic(db,()=>{
    const result=inScope(db,owner,circle,inbox=>stage(inbox,readPacket(raw),"mcp"));
    // Restored backend context is required to re-resolve the grant.
    if (!alive()) denied();
    return result;
  });
}

/** The connector never supplies a target account, circle, or archive operation. */
export function receiveMemorySync(db:DatabaseSync,key:string,raw:unknown) {
  if (!isSyncWriteKey(key)) denied();
  const hash=digest("memory-sync",key);
  const binding=db.prepare("SELECT owner,scope FROM br_sync_sources WHERE key_hash=? AND key_expires>?")
    .get(hash,Date.now());
  if (!binding) denied();
  const owner=String(binding.owner),scope=String(binding.scope);
  const circle=scope==="members"?undefined:scope.slice("circle:".length);
  if (!raw || typeof raw!=="object" || Array.isArray(raw)) invalid("请提交完整的同步数据包。");
  const packet=readPacket(raw);
  return atomic(db,()=>inScope(db,owner,circle,inbox=>{
    if (inbox.scope!==scope || !db.prepare(`SELECT 1 FROM br_sync_sources
      WHERE owner=? AND scope=? AND source=? AND key_hash=? AND key_expires>?`)
      .get(owner,scope,packet.source,hash,inbox.now)) denied();
    return stage(inbox,packet,"connector");
  }));
}

function view({db,owner,scope,now}:Inbox):MemorySyncView {
  const rows=db.prepare("SELECT source,coverage,received,key_expires FROM br_sync_sources WHERE owner=? AND scope=?")
    .all(owner,scope);
  const pending=db.prepare(`SELECT payload FROM br_sync_inbox WHERE owner=? AND scope=? AND payload IS NOT NULL
    AND expires>? ORDER BY received DESC,id`).all(owner,scope,now).map(row=>JSON.parse(String(row.payload)) as SyncDraft);
  return {pending,sources:syncSources.map(source=>{
    const row=rows.find(r=>r.source===source);
    return {source,...(row?.received!=null?{coverage:row.coverage as SyncPacket["coverage"],receivedAt:Number(row.received)}:{}),
      ...(Number(row?.key_expires)>now?{connectionExpiresAt:Number(row?.key_expires)}:{})};
  })};
}

// Derive the entire archive action here. In particular, never spread model
// fields into an archive mutation or infer the target by fuzzy matching.
function archiveAction(draft:SyncDraft,a:Decision):PersonalAction {
  const {item,source}=draft;
  const common={confirmed:true as const,...(a.circleId?{circleId:a.circleId}:{})};
  if (item.op==="add" && a.target!==undefined) invalid("新增草稿不应指定旧资料。");
  if (a.text!==undefined && item.op==="retire")
    invalid("请核对修改内容。");
  const text=a.text??item.text;
  if (reviewSyncItem({...item,text}).status==="mismatch") invalid("摘要与引文存在冲突，请对照原话修改。");
  const entry:PersonalEntry={kind:item.kind,text,source:memoryProviderNames[source],
    basis:item.basis,scope:"private",days:30,
    capture:{origin:"summary",observedAt:draft.receivedAt,reviewed:true}};
  if (item.op==="add") return {...common,kind:"save",items:[entry]};
  if (!a.target) invalid("请选择要更正或撤回的资料。");
  const ref={id:a.target.id,version:a.target.version};
  return item.op==="update" ? {...common,...ref,kind:"replace",item:entry} : {...common,...ref,kind:"delete"};
}

function decide({db,owner,scope,now}:Inbox,index:BotRankIndex,a:Decision) {
  const row=db.prepare("SELECT payload FROM br_sync_inbox WHERE owner=? AND scope=? AND id=? AND expires>?")
    .get(owner,scope,a.id,now);
  if (!row?.payload) stale();
  if (a.decision==="accept") {
    const action=archiveAction(JSON.parse(String(row.payload)) as SyncDraft,a);
    personalRequest(db,index,owner,action);
  }
  // Keep the deduplication key until its original expiry. Neither the quote
  // nor previous wording is retained in a receipt or in revision history.
  if (db.prepare("UPDATE br_sync_inbox SET payload=NULL WHERE owner=? AND scope=? AND id=? AND payload IS NOT NULL")
    .run(owner,scope,a.id).changes!==1) stale();
}

export function memorySyncRequest(db:DatabaseSync,index:BotRankIndex,owner:string,raw:unknown):MemorySyncView {
  if (raw && typeof raw==="object") {
    const kind=Object.getOwnPropertyDescriptor(raw,"kind")?.value;
    if (typeof kind==="string" && kind!=="list" && Object.getOwnPropertyDescriptor(raw,"confirmed")?.value!==true)
      denied("请本人确认本次操作。");
  }
  let a:MemorySyncAction;
  try { a=checkMemorySyncAction(raw); }
  catch { return invalid("请检查同步请求内容与格式。"); }
  return atomic(db,()=>inScope(db,owner,a.circleId,inbox=>{
    const {scope,now}=inbox;
    switch (a.kind) {
      case "list": break;
      case "submit": stage(inbox,a.packet,"manual"); break;
      case "decide": decide(inbox,index,a); break;
      case "clear":
        db.prepare("UPDATE br_sync_inbox SET payload=NULL WHERE owner=? AND scope=? AND payload IS NOT NULL").run(owner,scope);
        break;
      case "issue":
      case "revoke": {
        if (a.kind==="revoke") {
          db.prepare("UPDATE br_sync_sources SET key_hash=NULL,key_expires=NULL WHERE owner=? AND scope=? AND source=?")
            .run(owner,scope,a.source);
          break;
        }
        const writeKey="bcsync_"+randomBytes(32).toString("base64url");
        db.prepare(`INSERT INTO br_sync_sources(owner,scope,source,key_hash,key_expires) VALUES(?,?,?,?,?)
          ON CONFLICT(owner,scope,source) DO UPDATE SET key_hash=excluded.key_hash,key_expires=excluded.key_expires`)
          .run(owner,scope,a.source,digest("memory-sync",writeKey),now+a.days*day);
        return {...view(inbox),writeKey};
      }
    }
    return view(inbox);
  }));
}
