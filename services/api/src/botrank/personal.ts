import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { scopedSuggestions } from "./memory-learning.js";
import { isPersonalSelection, maskMemoryText, reviewMemory, type MemorySuggestion, type MemoryEvidence, type MemoryRevision, type MemoryCapture,
  memoryProviders, memoryIsConfidential, memoryTextKey, personalKinds, personalText, type PersonalAction, type PersonalEntry, type PersonalMemory,
  type PersonalRef, type PersonalView } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import { rankContext } from "../storage/pg-runtime.js";
import type { PlatformStore } from "../platform-store.js";
import type { BotRankIndex } from "./retrieval.js";
import { access, atomic, denied, digest, lockPersonalOwner, stale, withdraw, type IntentRow } from "./store.js";

type Row = {id:string; version:number; updated:number; expires:number; entry_json:string};
type Stored = PersonalEntry & Pick<PersonalMemory,"circleId"|"history"|"evidence"> & {adoptedId?:string};
type Event = MemoryRevision["event"];
const day=86_400_000;

// No archive, unselected quote or earlier wording goes into a revision.
// Imports are user statements. Only the server can resolve a receipt and
// even that does not certify a new skill.
function evidence(item:PersonalEntry,now:number,capture?:MemoryCapture,suggestion?:MemorySuggestion,
  fallback:MemoryEvidence["origin"]=item.source==="本人填写"?"manual":"summary"):MemoryEvidence {
  const origin=suggestion?.origin??capture?.origin??fallback;
  const comparison=capture?.comparison;
  const unanchored=origin==="legacy"||(origin==="summary"&&comparison!=="exact");
  const review=reviewMemory(unanchored?undefined:item.text,item.text);
  const verified=origin==="outcome";
  return {origin,...(comparison?{comparison}:{}),observedAt:suggestion?.observedAt??capture?.observedAt??now,confirmedAt:now,
    redactions:capture?.redactions??0,...(capture?.locator?{locator:capture.locator}:{}),verified,
    confidence:verified?1:Math.min(review.confidence,unanchored?0.2:item.basis==="explicit"?0.9:0.5),
    spans:review.evidence.slice(0,32)};
}
function readCapture(item:PersonalEntry,now:number):MemoryCapture|undefined {
  const c=item.capture;
  if(c===undefined)return;
  if(!c || c.reviewed!==true || item.scope!=="private")denied("请先核对内容并存为私有资料，再单独授权。");
  if(!["chat","manual","original","summary","transfer"].includes(c.origin) ||
    (c.comparison!==undefined && (c.origin!=="summary"||!["exact","edited"].includes(c.comparison))) ||
    (c.observedAt!==undefined&&(!Number.isSafeInteger(c.observedAt)||c.observedAt<1||c.observedAt>now+60_000)) ||
    (c.redactions!==undefined&&(!Number.isSafeInteger(c.redactions)||c.redactions<0||c.redactions>800)) ||
    (c.locator!==undefined&&(typeof c.locator!=="string"||!/^(?:p\d{1,8}(?:\+p\d{1,8})?|t\d{1,8}|c\d{1,8}:m\d{1,8}(?:\+m\d{1,8})?)$/u.test(c.locator))))
    invalid("请检查资料来源、时间与原话位置。");
  return c;
}
function decode(row:Row):PersonalMemory & {evidence:MemoryEvidence} {
  const {adoptedId:_,...item}=JSON.parse(row.entry_json) as Stored;
  return {...item,id:row.id,version:row.version,updatedAt:row.updated,expiresAt:row.expires,
    evidence:item.evidence??evidence(item,row.updated,undefined,undefined,"legacy"),
    history:item.history??[{version:row.version,at:row.updated,event:"legacy",scope:item.scope}]};
}
function revision(item:PersonalEntry,event:Event,now:number,previous?:PersonalMemory):MemoryRevision[] {
  return [...(previous?.history??[]).slice(-15),{event,version:(previous?.version??0)+1,at:now,scope:item.scope}];
}
function sanitize(item:PersonalEntry,previous?:PersonalMemory):PersonalEntry {
  if (!item || !personalKinds.includes(item.kind) ||
    !["explicit","inferred"].includes(item.basis) || !["matching","private"].includes(item.scope) ||
    !Number.isSafeInteger(item.days) || item.days < 1 || item.days > 365) invalid("请核对资料类型、依据、授权和有效期。");
  try {
    const text=personalText(item.text,800),source=personalText(item.source,40);
    // People must still be able to revoke older entries under stricter redaction rules.
    const revokeOnly=item.scope==="private"&&previous?.scope==="matching"&&previous.text===text&&
      previous.source===source&&previous.basis===item.basis&&previous.kind===item.kind&&previous.days===item.days;
    if(!revokeOnly&&(maskMemoryText(text)?.count!==0 || maskMemoryText(source)?.count!==0))throw Error();
    if(!revokeOnly&&item.capture&&memoryIsConfidential(text))throw Error();
    return {kind:item.kind,text,source,basis:item.basis,scope:item.scope,days:item.days};
  } catch { return invalid("请移除敏感信息，检查来源和正文长度。"); }
}
const fingerprint=(v:PersonalEntry,circle?:string)=>digest(...(circle?["circle",circle]:[]),
  v.kind,v.source.normalize("NFKC").toLowerCase(),memoryTextKey(v.text));

const providerNames = new Map(memoryProviders.flatMap(p=>[
  [memoryTextKey(p.name),p.name] as const,[p.id,p.name] as const,
]));
function provider(item:Stored) {
  // An unanchored summary is an independent claim, not corroborating evidence.
  const e=item.evidence;
  if (item.scope!=="private" || !e || e.redactions || item.text.includes("【已隐藏】")) return;
  const source=providerNames.get(memoryTextKey(item.source));
  if (source && (e.origin==="chat" || e.origin==="original" || (e.origin==="summary" && e.comparison==="exact")))
    return {source,origin:e.origin,observedAt:e.observedAt,confirmedAt:e.confirmedAt,...(e.locator?{locator:e.locator}:{})};
}

// In the existing owner transaction. Look up the finite set of assistant
// aliases using the existing scoped index, without migrating fingerprints.
// Never change a live grant, TTL, confidence, or the original statement.
function mergeSources(db:DatabaseSync,owner:string,circleId:string|undefined,items:Stored[],now:number) {
  type Group={item:Stored; row?:Row};
  const key=(item:Stored)=>fingerprint({...item,source:item.basis},circleId);
  const groups=new Map<string,Group>();
  const keys=items.filter(provider).flatMap(item=>Array.from(providerNames.keys(),source=>
    fingerprint({...item,source},circleId)));
  if (!keys.length) return {pending:items,linked:0};
  const previous=db.prepare(`SELECT ${columns} ${scopedRows}
    AND fingerprint IN (SELECT value FROM json_each(?)) ORDER BY updated DESC,id`)
    .all(owner,circleId??"",JSON.stringify(keys)) as Row[];
  for (const row of previous) {
    const item=JSON.parse(row.entry_json) as Stored;
    if (provider(item) && !groups.has(key(item))) groups.set(key(item),{item,row});
  }
  const changed=new Set<Group>();
  let linked=0;
  const pending=items.filter(item=>{
    const incoming=provider(item);
    if (!incoming) return true;
    const k=key(item), group=groups.get(k);
    if (!group) { groups.set(k,{item});return true; }
    const evidence=group.item.evidence;
    if (!evidence || provider(group.item)?.source===incoming.source ||
        evidence.alsoFrom?.some(s=>s.source===incoming.source)) return false;
    // A shorter source consent cannot be attached to a longer-lived entry.
    if ((group.row?.expires ?? now+group.item.days*day)>now+item.days*day) return true;
    (evidence.alsoFrom??=[]).push(incoming);
    linked++;
    if (group.row) changed.add(group);
    return false;
  });
  for (const {item,row} of changed) {
    if (!row) continue;
    item.history=revision(item,"linked",now,decode(row));
    if (db.prepare(`UPDATE br_personal SET version=version+1,updated=?,entry_json=?
      WHERE id=? AND version=? AND owner=?`).run(now,JSON.stringify(item),row.id,row.version,owner).changes!==1) stale();
  }
  return {pending,linked};
}

// Called in the same transaction as opting out. Suggestions cannot be
// matched. A separate human edit strips adoptedId and becomes a new statement.
export function forgetLearnedPreferences(db:DatabaseSync,owner:string,circle?:string) {
  lockPersonalOwner(db,owner);
  db.prepare(`DELETE FROM br_personal WHERE owner=?
    AND COALESCE(json_extract(entry_json,'$.circleId'),'')=?
    AND json_extract(entry_json,'$.adoptedId') IS NOT NULL
    AND json_extract(entry_json,'$.evidence.origin')='preference'`).run(owner,circle??"");
}
export function sourceFor(db:DatabaseSync,owner:string,intent:string):PersonalRef|undefined {
  const row=db.prepare("SELECT memory,version FROM br_personal_links WHERE owner=? AND intent=?").get(owner,intent);
  return row ? {id:String(row.memory),version:Number(row.version)} : undefined;
}
function entryFor(db:DatabaseSync,owner:string,ref:PersonalRef,circle?:string) {
  if (!ref || typeof ref.id!=="string" || ref.id.length>80 || !Number.isSafeInteger(ref.version)) invalid("请重新选择资料。");
  const row=db.prepare("SELECT * FROM br_personal WHERE owner=? AND id=? AND version=? AND expires>?")
    .get(owner,ref.id,ref.version,Date.now()) as Row|undefined;
  if(!row) stale("资料已过期、被撤回或已更新，请重新选择。");
  const result=decode(row);
  if(result.circleId!==circle)stale("这条资料不属于当前范围。");
  return result;
}
export function matchingSource(db:DatabaseSync,owner:string,ref:PersonalRef,circle:string|undefined,bind=false) {
  if(bind) lockPersonalOwner(db,owner);
  const source=entryFor(db,owner,ref,circle);
  if(source.scope!=="matching") denied("请先核对并允许将这条资料用于匹配。");
  return source;
}
function revoke(db:DatabaseSync,index:BotRankIndex,owner:string,ids:string[]) {
  // Keep per-intent withdrawal semantics (including stopping unsigned proposals).
  // Fetch links once, even when a large import expires together.
  const keys=JSON.stringify(ids);
  const intents=db.prepare(`SELECT i.* FROM br_personal_links p JOIN br_intents i ON i.id=p.intent
    WHERE p.owner=? AND i.owner=? AND p.memory IN (SELECT value FROM json_each(?))
      AND i.status IN ('draft','active')`).all(owner,owner,keys);
  for(const row of intents) withdraw(db,index,row as unknown as IntentRow);
  db.prepare("DELETE FROM br_personal_links WHERE owner=? AND memory IN (SELECT value FROM json_each(?))").run(owner,keys);
}
const withinScope = "WHERE owner=? AND COALESCE(json_extract(entry_json,'$.circleId'),'')=?";
const scopedRows = "FROM br_personal " + withinScope;
const orderedRows = scopedRows + " ORDER BY updated DESC,id";
const columns = "id,version,updated,expires,entry_json";

// Resolve one selected version in the same transaction as the private write.
// Never accept a client-supplied body, matching grant or wider project scope.
export function messageMemory(store:PlatformStore,index:BotRankIndex,owner:string,raw:object):PersonalView {
  const action=raw as Extract<PersonalAction,{kind:"get-message"|"save-message"}>;
  const {kind,threadId,messageId,updatedAt}=action;
  if ((kind!=="get-message" && kind!=="save-message") ||
      Object.keys(raw).some(k=>!["kind","threadId","messageId","updatedAt","confirmed"].includes(k)) ||
      ![threadId,messageId,updatedAt].every(s=>typeof s==="string" && s.length>0 && s.length<=160))
    invalid("只支持选中的群消息正文和本人私人记忆。");
  if (kind==="save-message" && action.confirmed!==true) denied("请本人确认本次操作。");
  const db=store.getDatabaseHandle();
  return atomic(db,()=>{
    if(store.getActorById(owner)?.kind!=="human" ||
       store.getThreadSummaryForActor(threadId,owner).thread_kind!=="group") denied();
    const message=store.getMessageByIdForViewer(messageId,owner);
    if(!message || store.isBlockedEitherDirection(owner,message.sender.actor_id) || message.thread_id!==threadId || message.is_retracted || message.message_kind==="system" ||
       message.streaming_state!=="final" || !message.body.trim() || message.updated_at!==updatedAt)
      stale("原消息已变更或不可用，请重新选择。");
    // Keep the binding opaque to other readers of the archive. Repeated
    // confirmations use the existing owner/fingerprint uniqueness constraint.
    const source="群消息 · "+digest(owner,threadId,messageId,updatedAt).slice(0,22);
    const text=message.body.trim();
    const request:PersonalAction=kind==="get-message"?{kind:"list"}:{
      kind:"save",confirmed:true,items:[{text,source,kind:"need",scope:"private",basis:"explicit",days:30,
        capture:{origin:"chat",reviewed:true}}]
    };
    const view=personalRequest(db,index,owner,request);
    const items=view.items.filter(m=>m.source===source && m.text===text && m.scope==="private" && m.evidence?.origin==="chat");
    if(kind==="save-message" && !items.length) stale("该记忆已变化，请在私人记忆中核对。");
    return {items,revision:digest(source,...items.map(m=>m.id+"-"+m.version))};
  });
}

export function personalRequest(db:DatabaseSync,index:BotRankIndex,owner:string,raw:unknown):PersonalView {
  if (!raw || typeof raw!=="object" || Array.isArray(raw) || JSON.stringify(raw).length>60000)
    invalid("无效的个人档案请求。");
  const a=raw as PersonalAction;
  if (a.kind==="get-message" || a.kind==="save-message") denied("需要先核对群消息的访问权限。");
  if (a.kind!=="list" && a.kind!=="suggestions" && a.confirmed!==true) denied("请本人确认本次操作。");
  const {circleId,ifRevision,known}=a;
  if(known!==undefined && (!ifRevision || !isPersonalSelection(known)))invalid("请重新选择档案版本。");
  if(ifRevision!==undefined && (typeof ifRevision!=="string" || !/^[A-Za-z0-9_-]{43}$/u.test(ifRevision)))
    invalid("请检查档案版本。");
  return atomic(db,()=>{
    lockPersonalOwner(db,owner);
    const grant=access(db,owner,circleId);
    return rankContext(db,owner,grant.scope,()=>run(grant));
  });
  function run(grant:ReturnType<typeof access>):PersonalView {
    const now=Date.now();
    const partition=circleId?{circleId}:{};
    const scope=[owner,circleId??""] as const;
    const remove=(ids:string[])=>{
      if(!ids.length)return;
      revoke(db,index,owner,ids);
      const result=db.prepare("DELETE FROM br_personal WHERE owner=? AND id IN (SELECT value FROM json_each(?))")
        .run(owner,JSON.stringify(ids));
      if(Number(result.changes)!==ids.length)stale();
    };
    remove(db.prepare("SELECT id FROM br_personal WHERE owner=? AND expires<=?").all(owner,now).map(row=>String(row.id)));
    const derived=db.prepare(`SELECT id,json_extract(entry_json,'$.adoptedId') AS suggestion
      ${scopedRows} AND json_extract(entry_json,'$.adoptedId') IS NOT NULL`).all(...scope);
    const sources=derived.length||a.kind==="adopt"?scopedSuggestions(db,owner,grant,now,true):[];
    if(derived.length){
      const valid=new Set(sources.map(s=>s.id));
      remove(derived.filter(row=>!valid.has(String(row.suggestion))).map(row=>String(row.id)));
    }
    // A supplied baseline controls projection only. Every response is based
    // on the current authorized rows after expiry and source validation.
    const keyOf=(r:PersonalRef)=>r.id+"-"+r.version;
    const revisionOf=(rows:PersonalRef[])=>digest(owner,grant.scope,...rows.map(keyOf));
    const before=a.kind==="clear" || (ifRevision && !known)
      ? db.prepare("SELECT id,version "+orderedRows).all(...scope) as PersonalRef[] : undefined;
    const baseline=known??before;
    const view=(mutated=false):PersonalView=>{
      if(baseline && ifRevision && ifRevision===revisionOf(baseline)){
        const base=ifRevision;
        if(!known && !mutated)return {...partition,revision:base,items:[],delta:{base}};
        // A single scoped read returns the current order and changed bodies,
        // even if another device edited the archive since the client's read.
        const rows=db.prepare(`SELECT id,version,updated,expires,
          CASE WHEN id || '-' || CAST(version AS TEXT) IN (SELECT value FROM json_each(?))
          THEN NULL ELSE entry_json END AS entry_json ${orderedRows}`)
          .all(JSON.stringify(baseline.map(keyOf)),...scope);
        const order=rows.map(row=>({id:String(row.id),version:Number(row.version)}));
        const revision=revisionOf(order);
        if(revision===base)return {...partition,revision,items:[],delta:{base}};
        const items=rows.flatMap(row=>row.entry_json===null?[]:[decode(row as Row)]);
        return {...partition,revision,items,delta:{base,order}};
      }
      const rows=db.prepare(`SELECT ${columns} ${orderedRows}`).all(...scope) as Row[];
      return {...partition,items:rows.map(decode),revision:revisionOf(rows)};
    };
    if(a.kind==="list")return view();
    if(a.kind==="suggestions"){
      const suggestions=scopedSuggestions(db,owner,grant,now);
      if(!suggestions.length)return {...view(),suggestions};
      const keys=suggestions.map(s=>fingerprint(s.item,circleId));
      const existing=new Set(db.prepare(`SELECT fingerprint ${scopedRows} AND fingerprint IN (SELECT value FROM json_each(?))`)
        .all(...scope,JSON.stringify(keys)).map(row=>String(row.fingerprint)));
      return {...view(),suggestions:suggestions.filter((_,i)=>!existing.has(String(keys[i])))};
    }
    if(a.kind==="save"||a.kind==="adopt"){
      const suggestion=a.kind==="adopt"?sources.find(s=>s.id===a.suggestionId):undefined;
      if(a.kind==="adopt"&&!suggestion)stale("来源已改变或不可用，请刷新建议。");
      const items=a.kind==="save"?a.items:suggestion?[suggestion.item]:[];
      if(!Array.isArray(items)||!items.length||items.length>30)invalid("请选择 1 至 30 条资料。");
      const prepared=items.map(rawItem=>{
        const item=sanitize(rawItem);
        const capture=readCapture(rawItem,now);
        const stored:Stored={...item,...partition,evidence:evidence(item,now,capture,suggestion),
          history:revision(item,suggestion?"adopted":"created",now),...(suggestion?{adoptedId:suggestion.id}:{})};
        return stored;
      });
      const {pending,linked}=mergeSources(db,owner,circleId,prepared,now);
      const values=pending.flatMap(item=>
        [randomUUID(),owner,now,now+item.days*day,JSON.stringify(item),fingerprint(item,circleId)]);
      const inserted=!pending.length?0:Number(db.prepare(`INSERT INTO br_personal(id,owner,version,updated,expires,entry_json,fingerprint)
        VALUES ${pending.map(()=>"(?,?,1,?,?,?,?)").join(",")} ON CONFLICT(owner,fingerprint) DO NOTHING`).run(...values).changes);
      const count=db.prepare("SELECT COUNT(*) AS n FROM br_personal WHERE owner=?").get(owner);
      if(Number(count?.n)>300)invalid("最多保留 300 条资料，请先清理旧资料。");
      return {...view(inserted>0||linked>0),notice:"新增 "+inserted+" 条，"+
        (linked?"合并 "+linked+" 个来源，":"")+"跳过 "+(items.length-inserted-linked)+" 条重复资料。"};
    }
    if(a.kind==="clear"){
      if(!before || a.revision!==revisionOf(before))stale();
      remove(before.map(row=>row.id));
    } else if(a.kind==="replace"||a.kind==="delete") {
      const row=entryFor(db,owner,a,circleId);
      if(a.kind==="delete")remove([row.id]);
      else {
        const item=sanitize(a.item,row);
        const capture=readCapture(a.item,now);
        const edited=item.text!==row.text || item.kind!==row.kind || item.source!==row.source ||
          item.basis!==row.basis || item.days!==row.days;
        const derived=row.evidence?.origin==="outcome"||row.evidence?.origin==="preference";
        if(derived&&item.text===row.text)denied("仅可将核对过的个人陈述用于匹配。");
        if(edited&&item.scope!=="private")denied("修改后须先保存为私有资料，再单独授权。");
        if(!edited&&item.scope===row.scope)return view();
        const key=fingerprint(item,circleId);
        if(db.prepare("SELECT 1 FROM br_personal WHERE owner=? AND fingerprint=? AND id<>?").get(owner,key,row.id))
          stale("已存在相同资料。");
        const event=edited?"edited":item.scope==="matching"?"granted":"revoked";
        const stored:Stored={...item,...partition,history:revision(item,event,now,row),
          // An unanchored summary remains low-confidence after a correction.
          evidence:edited?evidence(item,now,capture?.origin==="summary"&&!capture.comparison?capture:undefined,undefined,"edit"):row.evidence};
        revoke(db,index,owner,[row.id]);
        if(db.prepare(`UPDATE br_personal SET version=version+1,updated=?,expires=?,entry_json=?,fingerprint=?
          WHERE id=? AND version=? AND owner=?`).run(now,edited?now+item.days*day:row.expiresAt,
            JSON.stringify(stored),key,row.id,row.version,owner).changes!==1)stale();
      }
    } else invalid("未知档案操作。");
    return view(true);
  }
}
