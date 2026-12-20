import { BotCampApiError, type Timing } from "@botcamp/contracts";
import type { PlatformMessageView, PlatformStore } from "../platform-store.js";
import { active } from "./recommend.js";
import { searchState } from "./search.js";
import { settlementHint } from "./search-context.js";
import { access, table, type IntentRow } from "./store.js";

const day = 86_400_000;
type Question = "deadline" | "review" | "settled";
export type SearchLink = {
  label:string; intent_id:string; search:Question; revision:number;
  expires_at?:number; match_id?:string; alias?:string;
};
type Pending = {
  source:string; room:string; version:string; created:number; brief:boolean;
};

// A first-person reply adjusts only when to check in. It cannot start or
// resume a search, change its expiry, or extend an outbound permission.
export function stillLooking(store:PlatformStore, main:string, m:PlatformMessageView) {
  const text=m.body.trim().replace(/[。！!]+$/u,"");
  const reply=/^(?:我)?(?:目前|现在)?(?:还在找|还在寻找|继续寻找|继续找)(?:一?[名位个])?([\p{L}\d]{2,32})?$/u.exec(text)
    ?? /^([\p{L}\d]{2,32})[，,]?(?:我)?(?:还在找|还在寻找)$/u.exec(text);
  if(!reply)return;
  const db=store.getDatabaseHandle(),owner=m.sender.actor_id;
  if(!table(db,"br_intents"))return;
  const ref=m.reply_to?.message_id;
  const matches=db.prepare(`SELECT * FROM br_intents WHERE owner=? AND scope='members' AND status='active'
    AND expires>?`).all(owner,Date.now()) as unknown as IntentRow[];
  const rows=matches.filter(row=>{
    if(reply[1] && !row.summary.includes(reply[1]))return false;
    const state=searchState(db,row);
    if(!state.longTerm || state.endReason)return false;
    if(!ref)return true;
    return !!db.prepare(`SELECT 1 FROM im_notice_delivery d JOIN json_each(d.sources) j ON 1=1
      JOIN im_notice_items i ON i.source=j.value AND i.owner=d.owner
      WHERE d.message=? AND d.owner=? AND i.kind='search' AND i.room=? AND i.version=? AND i.main=?`)
      .get(ref,owner,row.id,String(state.revision),main);
  });
  if(rows.length!==1 || !rows[0])return "请告诉我要继续留意哪条长期需求。现有安排保持不变。";
  const row=rows[0];
  // Persist only a pointer; the original private turn must remain accessible.
  db.prepare(`INSERT INTO im_notice_items VALUES(?,?,?,?,?,'search',NULL,'observed',?)
    ON CONFLICT(owner,source) DO UPDATE SET room=excluded.room,main=excluded.main,
    version=excluded.version,created=excluded.created`)
    .run(owner,"still:"+row.id,m.thread_id,main,m.message_id,Date.parse(m.created_at));
  return "好的，我会按原来的范围继续留意，近期不再问这条需求。";
}

function recent(store:PlatformStore, owner:string, main:string, id:string) {
  const db=store.getDatabaseHandle();
  const r=db.prepare(`SELECT i.created FROM im_notice_items i
    JOIN im_messages m ON m.thread_id=i.room AND m.message_id=i.version AND m.sender_actor_id=i.owner
    JOIN im_members a ON a.thread_id=m.thread_id AND a.actor_id=i.main
    JOIN im_members b ON b.thread_id=m.thread_id AND b.actor_id=i.owner
    WHERE i.owner=? AND i.main=? AND i.source=? AND m.edited_at IS NULL AND m.retracted_at IS NULL`)
    .get(owner,main,"still:"+id);
  return Number(r?.created ?? 0);
}

// Hiring and project commitments merit earlier check-ins than open-ended
// networking. Clock ticks and daily matching are never evidence of interest.
function interval(summary:string) {
  const weeks=/招聘|合伙|入职|合作项目|co.?founder|recruit/iu.test(summary) ? 4 :
    /认识|同行|交流|结识|network/iu.test(summary) ? 10 : 6;
  return weeks * 7 * day;
}

export function searchPrompts(store:PlatformStore,owner:string,main:string,now:number,policy:Timing,cutoff?:number) {
  const db=store.getDatabaseHandle();
  const prompts:Pending[]=[];
  if(!table(db,"br_intents"))return prompts;
  const groups=table(db,"br_group_rooms");
  const inGroup=groups ? ` OR EXISTS (SELECT 1 FROM br_matches p JOIN br_group_rooms r ON r.pair=p.id
    WHERE p.a=i.id OR p.b=i.id)` : "";
  const rows=db.prepare(`SELECT i.* FROM br_intents i WHERE i.owner=? AND i.scope='members' AND i.status='active'
    AND i.expires>? AND (i.expires<=? OR ?=1${inGroup})`)
    .all(owner,now,now+day,Number(cutoff!==undefined)) as unknown as IntentRow[];
  for(const row of rows){
    const {revision,longTerm,lastDecision,keepDeadline,endReason}=searchState(db,row);
    if(endReason)continue;
    const version=String(revision);
    const question=(type:Question,created:number,key="")=>{
      prompts.push({room:row.id,version,created,brief:type==="review",
        source:["search",type,row.id,version,key].join(":")});
    };
    const since=longTerm?Math.max(lastDecision,recent(store,owner,main,row.id)):lastDecision;
    if(groups){
      const hint=settlementHint(store,owner,row.id,since);
      if(hint)question("settled",now,hint.linkId);
    }
    if(!longTerm){
      const minutes=policy.leads.delivery??policy.habits?.delivery;
      const lead=minutes===undefined?Math.min(day,Math.max(60_000,(row.expires-lastDecision)/8)):minutes*60_000;
      if(!keepDeadline && row.expires-now<=lead)question("deadline",now);
    }else if(cutoff!==undefined){
      const prior=db.prepare(`SELECT MAX(created) AS at FROM im_notice_items
        WHERE owner=? AND room=? AND source LIKE 'search:review:%' AND state IN ('open','sent')`).get(owner,row.id);
      const due=Math.max(since,Number(prior?.at??0))+interval(row.summary);
      if(due<=cutoff)question("review",cutoff,String(due));
    }
  }
  return prompts;
}

// The notification stores no summary, name, deadline or group text. Re-read
// both the owner's listing and the source of a possible agreement on every view.
export function searchLink(store:PlatformStore,item:{
  owner:string;main:string;room:string;source:string;version:string;created:number;
}):SearchLink|undefined {
  const db=store.getDatabaseHandle(), {owner,main,room:id}=item;
  try {
    const row=active(db,owner,access(db,owner),id);
    const {revision,longTerm,lastDecision,keepDeadline,endReason}=searchState(db,row);
    if(String(revision)!==item.version || endReason)return;
    const base={intent_id:id,revision,...(longTerm?{}:{expires_at:row.expires})};
    const [,type,,,key]=item.source.split(":");
    const summary=Array.from(row.summary).slice(0,56).join("")+(row.summary.length>56?"…":"");
    if(type==="deadline" && !longTerm && !keepDeadline)
      return {...base,search:type,label:"「"+summary+"」快到截止时间了，要延长寻找时间吗？"};
    const since=Math.max(lastDecision,recent(store,owner,main,id));
    if(type==="review" && longTerm && since+interval(row.summary)<=item.created)
      return {...base,search:type,label:"「"+summary+"」还要继续寻找吗？"};
    if(type==="settled"){
      const hint=settlementHint(store,owner,id,since);
      if(hint && hint.linkId===key)
        return {...base,search:type,match_id:hint.matchId,alias:hint.alias,
          label:"看起来你和"+hint.alias+"谈妥了。「"+summary+"」还要继续寻找吗？"};
    }
  } catch(error) { if(!(error instanceof BotCampApiError))throw error; }
}
