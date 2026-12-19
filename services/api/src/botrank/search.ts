import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { RankAction, RankListing, RankView, SearchEnd, SearchStatus } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { clean, invalid } from "../circle-rules.js";
import { keys } from "./market-validation.js";
import { parseIntent } from "./intent.js";
import { matchingSource, sourceFor } from "./personal.js";
import { botRankFor } from "./service.js";
import { closeIntroductions } from "../privacy.js";
import { prechats } from "./prechat.js";
import { clearGrant } from "./prechat-grant.js";
import { project } from "./recommend.js";
import type { BotRankIndex } from "./retrieval.js";
import { searchCandidates } from "./search-context.js";
import { atomic, decode, indexDocument, stale, stopUnsigned, unavailable, withdraw, type IntentRow } from "./store.js";

const day = 86_400_000;
// The rank index requires a finite, sortable upper bound. Only the explicit
// long_term flag denotes an open search, never a date inferred from old rows.
const openEnd = 253402300799000;
type Action = Extract<RankAction, {kind:"search"}>;
type SearchRow = IntentRow & {created:number};
type State = {
  revision:number; longTerm:boolean; lastDecision:number; keepDeadline:boolean;
  deadline:number; endReason?:SearchEnd; closedCount:number; versioned:boolean;
};

export function searchWindow(input:{longTerm?:boolean;expiresAt?:number},now:number) {
  if(input.longTerm!==undefined && typeof input.longTerm!=="boolean") invalid("请确认寻找期限。");
  if(input.longTerm===true){
    if(input.expiresAt!==undefined)invalid("长期寻找不能同时设置截止时间。");
    return openEnd;
  }
  const end=input.expiresAt===undefined && input.longTerm===undefined ? now+30*day : input.expiresAt;
  if(end===undefined || !Number.isSafeInteger(end) || end<now+1000 || end>=openEnd)
    invalid("请确认有效的未来截止时间。");
  return end;
}

export function beginSearch(db:DatabaseSync,row:IntentRow,explicit:boolean,longTerm:boolean,deadline:number,now:number) {
  db.prepare(`INSERT INTO br_searches(intent,long_term,deadline,grant_until,last_decision,versioned)
    VALUES(?,?,?,?,?,?)`).run(row.id,Number(longTerm),deadline,Math.min(row.expires,now+90*day),now,Number(explicit));
}

export function searchState(db:DatabaseSync,row:IntentRow):State {
  const s=db.prepare("SELECT * FROM br_searches WHERE intent=?").get(row.id);
  return {revision:Number(s?.revision??1),longTerm:!!s?.long_term,deadline:Number(s?.deadline??row.expires),
    lastDecision:Number(s?.last_decision??(row as SearchRow).created),keepDeadline:!!s?.keep_deadline,
    versioned:!!s?.versioned,closedCount:Number(s?.closed_count??0),
    ...(s?.end_reason?{endReason:s.end_reason as SearchEnd}:{})};
}

function init(db:DatabaseSync,row:IntentRow) {
  db.prepare(`INSERT OR IGNORE INTO br_searches(intent,deadline,grant_until,last_decision)
    SELECT id,expires,expires,created FROM br_intents WHERE id=?`).run(row.id);
}

// Legacy clients can still operate on legacy listings until a versioned
// deadline is chosen. Once upgraded, every mutation must name the revision.
export function checkRevision(db:DatabaseSync,row:IntentRow,revision?:number) {
  const state=searchState(db,row);
  if((revision!==undefined||state.versioned)&&revision!==state.revision)
    stale("需求已更新，请刷新后再确认。");
  return state;
}
export function changePause(db:DatabaseSync,row:IntentRow,revision?:number) {
  init(db,row);
  const state=checkRevision(db,row,revision);
  if(state.endReason||row.expires<=Date.now())stale();
  if(!db.prepare(`UPDATE br_searches SET revision=revision+1,last_decision=? WHERE intent=? AND revision=? AND end_reason=''`)
    .run(Date.now(),row.id,state.revision).changes)stale();
}

function read(db:DatabaseSync,owner:string,id:string) {
  const row=db.prepare(`SELECT * FROM br_intents WHERE id=? AND owner=? AND scope='members' AND version=1
    AND status IN ('active','draft') AND fingerprint<>''`).get(id,owner) as unknown as SearchRow|undefined;
  if(!row)unavailable();
  const ref=sourceFor(db,owner,id);
  if(ref)matchingSource(db,owner,ref,undefined);
  return row;
}

function statusOf(row:IntentRow,s:State):SearchStatus {
  const end=s.endReason??(row.expires<=Date.now()?"expired":undefined);
  return {intentId:row.id,revision:s.revision+Number(!!end&&!s.endReason),longTerm:s.longTerm,...(s.longTerm?{}:{expiresAt:s.deadline}),
    status:end?"ended":row.status==="active"?"matching":"paused",...(end?{endReason:end}:{})};
}
export function searchStatus(store:PlatformStore,owner:string,id:string):RankView {
  const db=store.getDatabaseHandle(),row=read(db,owner,id);
  return {intents:[],cards:[],searchStatus:statusOf(row,searchState(db,row))};
}

export function projectSearches(db:DatabaseSync,items:RankListing[]) {
  if(!items.length)return;
  const rows=db.prepare("SELECT * FROM br_searches WHERE intent IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(items.map(i=>i.intentId)));
  const byId=new Map(rows.map(r=>[r.intent,r]));
  for(const item of items){
    const s=byId.get(item.intentId);
    item.revision=Number(s?.revision??1);
    item.longTerm=!!s?.long_term;
  }
}

export function searchHistory(store:PlatformStore,owner:string):RankView {
  const db=store.getDatabaseHandle();
  const rows=db.prepare(`SELECT i.* FROM br_intents i WHERE i.owner=? AND i.scope='members' AND i.version=1
    AND i.status IN ('active','draft') AND i.fingerprint<>''
    AND NOT EXISTS(SELECT 1 FROM br_personal_links l LEFT JOIN br_personal p ON p.id=l.memory
      WHERE l.intent=i.id AND (p.id IS NULL OR p.version<>l.version OR p.expires<=?))
    ORDER BY i.created DESC,i.id`).all(owner,Date.now()) as unknown as SearchRow[];
  const intents:RankListing[]=[],paused:RankListing[]=[],ended:RankListing[]=[];
  for(const row of rows){
    const state=searchState(db,row),status=statusOf(row,state);
    const bound=!!row.capability||!!sourceFor(db,owner,row.id);
    const item:RankListing={...project(row),revision:status.revision,longTerm:state.longTerm,
      expiresAt:state.deadline,...(bound?{personalBound:true}:{})};
    if(status.endReason)ended.push({...item,endReason:status.endReason,closedCount:state.closedCount,autonomy:"none"});
    else if(status.status==="paused")paused.push(item);
    else intents.push({...item,candidates:searchCandidates(store,owner,row.id)});
  }
  return {cards:[],intents,paused,ended};
}

function finish(store:PlatformStore,index:BotRankIndex,row:IntentRow,state:State,reason:SearchEnd,now:number,matchId="") {
  const db=store.getDatabaseHandle();
  init(db,row);
  // Claim the decision before dispatch. The authorization itself stays
  // unchanged through the last send, all inside the same transaction.
  const claim=db.prepare(`UPDATE br_searches SET revision=revision+1 WHERE intent=? AND revision=? AND end_reason=''`)
    .run(row.id,state.revision);
  if(!claim.changes)stale();
  const sent=reason==="found"?prechats(store).resolveSearch(row.owner,row.id,matchId)
    +closeIntroductions(store,row.owner,row.id,matchId):0;
  botRankFor(store).introductions.stopIntent(row.id);
  stopUnsigned(db,row.id);
  clearGrant(db,row.id);
  prechats(store).changed(row.id,"revoked");
  index.remove("rank:"+row.scope,row.id);
  db.prepare(`UPDATE br_privacy SET chat=0,auto_group=0,revision=revision+1,project='',ceiling='',notes='' WHERE intent=?`).run(row.id);
  db.prepare(`UPDATE br_searches SET end_reason=?,closed_count=?,selected_match=?,last_decision=? WHERE intent=?`)
    .run(reason,sent,matchId,now,row.id);
  // Keep only the approved summary and the minimum fields needed to
  // identify its original publication. Never revive the old terms or grants.
  const {domain,role}=decode(row);
  db.prepare(`UPDATE br_intents SET status='draft',expires=?,structured=?,form='{}',disclosed='[]'
    WHERE id=?`).run(Math.min(now,row.expires),JSON.stringify({domain,role,autonomy:"none"}),row.id);
  return sent;
}

export function clearExpiredGrants(store:PlatformStore,now:number,owner?:string) {
  const db=store.getDatabaseHandle();
  atomic(db,()=>{
    // SQLite extracts JSON true as 1, while the PostgreSQL adapter returns text.
    const expired=db.prepare(`SELECT s.intent FROM br_searches s JOIN br_intents i ON i.id=s.intent
      LEFT JOIN br_privacy p ON p.intent=i.id LEFT JOIN br_prechat_grants g ON g.intent=i.id
      LEFT JOIN br_intro_grants j ON j.intent=i.id
      WHERE s.grant_until<=? AND s.end_reason='' AND (p.chat=1 OR p.auto_group=1 OR g.autonomy<>'none'
        OR CAST(json_extract(j.policy,'$.prechat') AS TEXT) IN ('1','true')
        OR CAST(json_extract(j.policy,'$.autoGroup') AS TEXT) IN ('1','true'))
      ${owner?"AND i.owner=?":"LIMIT 100"}`).all(now,...(owner?[owner]:[]));
    for(const hit of expired){
      const id=String(hit.intent);
      db.prepare("UPDATE br_privacy SET chat=0,auto_group=0,revision=revision+1 WHERE intent=?").run(id);
      botRankFor(store).introductions.stopIntent(id);
      clearGrant(db,id);
      prechats(store).changed(id,"revoked");
    }
  });
}

export function expireSearches(store:PlatformStore,index:BotRankIndex,now:number,owner?:string) {
  const db=store.getDatabaseHandle();
  atomic(db,()=>{
    if(!owner)clearExpiredGrants(store,now);
    const rows=db.prepare(`SELECT i.* FROM br_intents i LEFT JOIN br_searches s ON i.id=s.intent
      WHERE i.status IN ('active','draft') AND i.fingerprint<>'' AND i.scope='members' AND i.expires<=?
      AND COALESCE(s.end_reason,'')='' ${owner?"AND i.owner=?":"ORDER BY i.expires LIMIT 100"}`)
      .all(now,...(owner?[owner]:[])) as unknown as SearchRow[];
    for(const row of rows){
      if(sourceFor(db,row.owner,row.id)||row.capability)withdraw(db,index,row);
      else finish(store,index,row,searchState(db,row),"expired",now);
    }
  });
}

function restart(db:DatabaseSync,row:IntentRow,a:Action,now:number):RankView {
  const requestId=clean(a.requestId,128,"本次请求");
  const old=db.prepare("SELECT original,draft FROM br_search_restarts WHERE owner=? AND request_id=?").get(row.owner,requestId);
  if(old){
    if(old.original!==row.id)stale();
    const id=String(old.draft);
    const copy=db.prepare("SELECT * FROM br_intents WHERE id=? AND owner=?").get(id,row.owner) as unknown as SearchRow|undefined;
    if(!copy||copy.expires<=now||copy.status==="withdrawn")stale("这份草稿已取消或过期。");
    if(copy.fingerprint)return {cards:[],intents:[],intentId:id,notice:"已经确认，请查看我的意图。"};
    return {cards:[],intents:[],draftId:id,draft:decode(copy)};
  }
  const draftId=randomUUID();
  const draft=parseIntent(row.summary,{actorId:row.owner,role:decode(row).role});
  db.prepare(`INSERT INTO br_intents(id,owner,scope,version,status,expires,structured,created)
    VALUES(?,?,'members',1,'draft',?,?,?)`).run(draftId,row.owner,now+30*60000,JSON.stringify(draft),now);
  db.prepare("INSERT INTO br_search_restarts(owner,request_id,original,draft) VALUES(?,?,?,?)")
    .run(row.owner,requestId,row.id,draftId);
  return {intents:[],cards:[],draftId,draft,notice:"请核对新日期、预算和披露范围。预聊与建群需分别授权。"};
}

export function decideSearch(store:PlatformStore,index:BotRankIndex,owner:string,a:Action):RankView {
  const db=store.getDatabaseHandle(),now=Date.now(),id=clean(a.intentId,128,"意图");
  const extra=a.op==="time"?["longTerm","expiresAt"]:a.op==="restart"?["requestId"]:a.op==="found"?["matchId"]:[];
  keys(a,["kind","op","intentId","confirmed","revision",...extra]);
  if(a.op==="cancel"){
    const result=db.prepare(`DELETE FROM br_intents WHERE id=? AND owner=? AND status='draft' AND fingerprint=''
      AND EXISTS (SELECT 1 FROM br_search_restarts WHERE draft=? AND owner=?)`).run(id,owner,id,owner);
    if(!result.changes)unavailable();
    return {cards:[],intents:[],notice:"已取消，原记录保留。"};
  }
  if(a.op==="restart")expireSearches(store,index,now,owner);
  const row=read(db,owner,id);
  init(db,row);
  const state=searchState(db,row);
  if(a.revision!==state.revision)stale("需求已更新，请刷新后再确认。");
  const source=sourceFor(db,owner,id);
  if(a.op==="restart"){
    if(!state.endReason||source||row.capability)stale("请从本人已结束的需求重新发起。");
    return restart(db,row,a,now);
  }
  if(row.status!=="active"||row.expires<=now||state.endReason)stale("这条需求已暂停或结束。");
  if(a.op==="found"||a.op==="stop"){
    const matchId=a.op==="found"?clean(a.matchId,128,"请核实人选"):"";
    if(a.op==="found"&&!searchCandidates(store,owner,id).some(c=>c.matchId===matchId))stale("人选已变化，请重新核实。");
    const count=finish(store,index,row,state,a.op==="found"?"found":"stopped",now,matchId);
    return {...searchStatus(store,owner,id),notice:a.op==="found"?
      "已确认找到，主 Agent 已礼貌结束 "+count+" 段预聊。":"已停止寻找，没有发送结束消息。"};
  }
  if(a.op!=="time"&&a.op!=="continue"&&a.op!=="keep")invalid("请核对寻找操作。");
  if(a.op==="keep"&&state.longTerm)invalid("这条需求没有截止时间。");
  const update=a.op==="time";
  if(update && a.longTerm!==true && a.expiresAt===undefined)invalid("请确认新的截止时间。");
  const deadline=update?searchWindow(a,now):state.deadline;
  const longTerm=update?!!a.longTerm:state.longTerm;
  const expires=source?Math.min(deadline,matchingSource(db,owner,source,undefined,true).expiresAt):deadline;
  const result=db.prepare(`UPDATE br_searches SET revision=revision+1,versioned=1,deadline=?,long_term=?,last_decision=?,
    grant_until=MIN(grant_until,?),keep_deadline=? WHERE intent=? AND revision=? AND end_reason=''`)
    .run(deadline,Number(longTerm),now,expires,Number(a.op==="keep"||(!update&&state.keepDeadline)),id,state.revision);
  if(!result.changes)stale();
  if(update){
    row.expires=expires;
    row.structured=JSON.stringify({...decode(row),expiresAt:expires});
    db.prepare("UPDATE br_intents SET expires=?,structured=? WHERE id=?").run(expires,row.structured,id);
    index.put(indexDocument(row));
  }
  return {...searchStatus(store,owner,id),notice:update?"已更新寻找期限。":a.op==="keep"?"将按原定时间停止。":"继续按原计划寻找。"};
}
