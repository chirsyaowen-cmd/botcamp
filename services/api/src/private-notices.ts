import { randomUUID } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError, type RankView } from "@botcamp/contracts";
import { resolveMatch } from "./botrank/recommend.js";
import { access } from "./botrank/store.js";
import { classify, deadline, noticeDefaults, wallTime } from "./notice-time.js";
import { isValidIanaTimeZone, type PlatformMessageView, type PlatformStore } from "./platform-store.js";

type Settings = typeof noticeDefaults;
type Item = {
  owner:string; source:string; room:string; main:string; version:string;
  kind:"meeting"|"promise"|"deadline"|"progress"|"match"|"task";
  due:number|null; state:string; created:number;
};
type Link = {label:string; thread_id?:string; message_id?:string; match_id?:string; intent_id?:string; task_thread_id?:string};
export type PrivateNotice = {kind:Item["kind"]|"brief"; date:string; time:string; links:Link[]; actionable:boolean};
type Send = (main:string,id:string,body:string,now:number)=>void;
const briefLabel="每日简报";
const reminderLabel="私人提醒";
const short=(text:string)=>text.length>76?text.slice(0,75)+"…":text;

// The searchable message, forward previews and event log contain only a generic
// label. Resolve the private projection for the owner on every authenticated read.
export class PrivateNotices {
  private readonly store:PlatformStore;
  private get db(){return this.store.getDatabaseHandle();}
  constructor(store:PlatformStore){
    this.store=store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_notice_settings(
        owner TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        timezone TEXT NOT NULL, lead_minutes INTEGER NOT NULL, brief_time TEXT NOT NULL, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS im_notice_items(
        owner TEXT REFERENCES im_notice_settings(owner) ON DELETE CASCADE, source TEXT, room TEXT, main TEXT,
        version TEXT, kind TEXT, due INTEGER, state TEXT, created INTEGER, PRIMARY KEY(owner,source));
      CREATE INDEX IF NOT EXISTS im_notice_pending ON im_notice_items(owner,state,due);
      CREATE TABLE IF NOT EXISTS im_notice_delivery(
        owner TEXT REFERENCES im_notice_settings(owner) ON DELETE CASCADE, slot TEXT, message TEXT UNIQUE,
        sources TEXT, due INTEGER, PRIMARY KEY(owner,slot));
    `);
  }

  settings(owner:string,input?:Record<string,unknown>):Settings {
    const stored=this.db.prepare("SELECT timezone,lead_minutes,brief_time FROM im_notice_settings WHERE owner=?")
      .get(owner) as Settings|undefined;
    if(!input || (stored && input["initialize"]===true))return stored??noticeDefaults;
    if(Object.keys(input).some(key=>!["timezone","lead_minutes","brief_time","initialize"].includes(key)))
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请检查提醒设置。");
    const {timezone,lead_minutes,brief_time}={...noticeDefaults,...stored,...input};
    if(typeof timezone!=="string" || !isValidIanaTimeZone(timezone) || !Number.isInteger(lead_minutes) ||
      lead_minutes<1 || lead_minutes>1440 || typeof brief_time!=="string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(brief_time))
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请检查时区、提前分钟数和简报时间。");
    this.db.prepare(`INSERT INTO im_notice_settings VALUES(?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET
      timezone=excluded.timezone,lead_minutes=excluded.lead_minutes,brief_time=excluded.brief_time`)
      .run(owner,timezone.trim(),lead_minutes,brief_time,Date.now());
    return {timezone:timezone.trim(),lead_minutes,brief_time};
  }

  private add(owner:string,main:string,kind:Item["kind"],source:string,room:string,version:string,created:number,due:number|null=null){
    this.db.prepare("INSERT OR IGNORE INTO im_notice_items VALUES(?,?,?,?,?,?,?,'open',?)")
      .run(owner,source,room,main,version,kind,due,created);
  }

  // Record only cards already returned by an authorized list. Scheduling must
  // never initiate a search, negotiate or create an intent.
  matches(owner:string,view:RankView){
    if(!view.intentId || !view.cards.length || !this.db.prepare("SELECT 1 FROM im_notice_settings WHERE owner=?").get(owner))return;
    const main=this.store.projectReviews.main(owner);
    if(main)for(const c of view.cards)if(!c.external&&!c.negotiationId)
      this.add(owner,main.actor_id,"match","match:"+c.matchId,"",view.intentId,Date.now());
  }

  private members(room:string,owner:string,main:string){
    return !!this.db.prepare("SELECT 1 FROM im_members WHERE thread_id=? AND actor_id IN (?,?) GROUP BY thread_id HAVING count(*)=2")
      .get(room,owner,main);
  }

  edited(m:PlatformMessageView){
    const owner=m.sender.actor_id;
    const row=this.db.prepare("SELECT main FROM im_notice_items WHERE owner=? AND source=? AND state='open' AND due IS NOT NULL")
      .get(owner,m.message_id);
    if(!row)return;
    const event=classify(m.body,Date.parse(m.updated_at),this.settings(owner).timezone);
    if(event && row["main"]===this.store.projectReviews.main(owner)?.actor_id && this.members(m.thread_id,owner,String(row["main"])))
      this.db.prepare("UPDATE im_notice_items SET version=?,kind=?,due=? WHERE owner=? AND source=?")
        .run(m.updated_at,event.kind,event.due,owner,m.message_id);
    else this.db.prepare("UPDATE im_notice_items SET state='cancelled' WHERE owner=? AND source=?").run(owner,m.message_id);
  }

  // Runs inside the existing IM insert transaction, after deduplication.
  observe(m:PlatformMessageView,direct:boolean){
    if(m.sender.kind!=="human" || m.message_kind!=="text" || !m.body.trim())return;
    const owner=m.sender.actor_id, room=m.thread_id, text=m.body.trim(), now=Date.parse(m.created_at);
    if(!/点|[:：]|天|周|星期|今日|月|取消|推迟|改到|已|发了|发过了|完成了|提交了|交了|交稿/u.test(text))return;
    let config=this.db.prepare("SELECT timezone FROM im_notice_settings WHERE owner=?").get(owner);
    if(!config && this.store.inbox.enabled && this.store.inbox.managed(room) && classify(text,now,noticeDefaults.timezone)){
      config={timezone:this.settings(owner,{}).timezone};
    }
    const main=config && this.store.projectReviews.main(owner)?.actor_id;
    if(!config || !main || !this.members(room,owner,main)){
      if(!direct)this.progress(m,now);
      return;
    }
    const zone=String(config["timezone"]);
    const change=/^(?:会议|设计会|脚本|稿件|这件事|我)?((?:已(?:经)?)?(?:发了|发过了|完成了|提交了|交了)|已完成|已提交|取消了?|改到.+|推迟到.+)[。！!]?$/u.exec(text);
    if(change){
      let candidates:Item[]=[];
      const ref=m.reply_to?.message_id;
      if(direct){
        const linked=ref??this.db.prepare("SELECT message_id FROM im_messages WHERE thread_id=? AND seq=?").get(room,m.seq-1)?.["message_id"];
        candidates=this.db.prepare(`SELECT i.* FROM im_notice_delivery d JOIN im_notice_items i
          ON i.owner=d.owner AND i.source=json_extract(d.sources,'$[0]') AND i.due=d.due
          WHERE d.message=? AND d.owner=? AND i.state='open' AND i.main=?`).all(String(linked),owner,main) as unknown as Item[];
      }
      if(!candidates.length && !ref?.startsWith("msg_notice_")){
        candidates=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND room=? AND state='open'
          AND due>? AND (? IS NULL OR source=?)`).all(owner,main,room,now,ref??null,ref??null) as unknown as Item[];
      }
      if(/^(?:会议|设计会)/u.test(text))candidates=candidates.filter(i=>i.kind==="meeting");
      if(/^(?:脚本|稿件)|发了|发过/u.test(text))candidates=candidates.filter(i=>i.kind!=="meeting");
      const item=candidates.length===1?candidates[0]:undefined;
      if(!item?.due || !this.resolve(item))return direct?"请在对应的提醒下回复，我还没有修改任何事项。":undefined;
      const moved=/改到|推迟到/u.test(text);
      const due=moved?deadline(text,now,zone,item.due):item.due;
      if(!due || (moved && (due<=now || due===item.due)))return direct?"请回复新的日期和时间。":undefined;
      const state=moved?"open":text.includes("取消")?"cancelled":"done";
      this.db.prepare("UPDATE im_notice_items SET state=?,due=? WHERE owner=? AND source=?").run(state,due,owner,item.source);
      if(direct){
        const at=wallTime(due,zone);
        return moved?"已改到 "+at.day+" "+at.time+"。":"已记录，不再提醒这件事。";
      }
      return;
    }
    const timed=classify(text,now,zone);
    if(timed){
      this.add(owner,main,timed.kind,m.message_id,room,m.updated_at,now,timed.due);
      return direct?"已记下，到时只在这里提醒你。":undefined;
    }
    if(!direct)this.progress(m,now);
  }

  private progress(m:PlatformMessageView,now:number){
    const room=m.thread_id, owner=m.sender.actor_id, text=m.body.trim();
    if(/^(?:工作)?进展[：:]|已上线|已更新|初稿已|新版本已|已交付/u.test(text)){
      for(const row of this.db.prepare(`SELECT owner FROM im_notice_settings JOIN im_members ON actor_id=owner WHERE thread_id=?`).all(room)){
        const id=String(row["owner"]), bot=this.store.projectReviews.main(id)?.actor_id;
        if(bot && this.members(room,id,bot) && !this.store.isBlockedEitherDirection(id,owner))
          this.add(id,bot,"progress",m.message_id,room,m.updated_at,now);
      }
    }
  }

  private resolve(i:Item):Link|undefined {
    const {owner,main,room,source}=i;
    if(this.store.projectReviews.main(owner)?.actor_id!==main)return;
    if(i.kind==="match"){
      const id=source.slice(6);
      try {
        const {mine,peer,decision}=resolveMatch(this.db,owner,access(this.db,owner),id);
        if(mine.id!==i.version || this.db.prepare("SELECT negotiation FROM br_matches WHERE id=?").get(id)?.["negotiation"])return;
        const reason=decision.satisfied[0]??("与你的「"+short(mine.summary)+"」方向相符");
        return {match_id:id,intent_id:mine.id,label:peer.alias+" · "+short(peer.summary)+"。"+reason};
      }catch(error){if(error instanceof BotCampApiError)return;throw error;}
    }
    if(!this.members(room,owner,main))return;
    if(i.kind==="task"){
      const task=this.db.prepare(`SELECT title FROM workspace_tasks WHERE task_id=? AND requested_by_actor_id=? AND thread_id=?
        AND revision=? AND status='delivered'`).get(source.split(":")[1]??"",owner,room,i.version);
      if(task)return {task_thread_id:room,label:"《"+short(String(task["title"]))+"》已交稿，可以核对新版。"};
      return;
    }
    const m=this.store.getMessageByIdForViewer(source,owner);
    if(!m || m.is_retracted || m.updated_at!==i.version || m.thread_id!==room ||
        this.store.isBlockedEitherDirection(main,m.sender.actor_id))return;
    return {thread_id:room,message_id:source,label:short(m.body)+(i.kind==="progress"?" · 可查看项目最新讨论":"")};
  }

  view(owner:string,id:string,created:string){
    const d=this.db.prepare("SELECT sources,due FROM im_notice_delivery WHERE owner=? AND message=?").get(owner,id);
    if(!d)return;
    const sources=JSON.parse(String(d["sources"])) as string[];
    const entries=sources.flatMap(key=>{
      const item=this.db.prepare("SELECT * FROM im_notice_items WHERE owner=? AND source=?").get(owner,key) as Item|undefined;
      if(!item)return [];
      const link=this.resolve(item);
      return link?[{item,link}]:[];
    });
    const first=entries[0];
    if(!first)return {body:"来源已不可用"};
    const zone=this.settings(owner).timezone;
    const at=wallTime(Date.parse(created),zone);
    const timed=!!d["due"];
    const {item,link}=first;
    const notice:PrivateNotice={kind:timed?item.kind:"brief",date:at.day,time:at.time,
      links:entries.map(e=>e.link),actionable:timed && item.state==="open" && item.due===d["due"]};
    if(!timed)return {body:briefLabel+" · "+entries.length+" 条更新",notice};
    if(!notice.actionable)return {body:item.state==="done"?"已完成":item.state==="cancelled"?"已取消":"已改期"};
    if(Number(d["due"])<=Date.now())return {body:"约定时间已过"};
    const due=wallTime(Number(d["due"]),zone);
    const when=(at.day===due.day?"":due.day+" ")+due.time;
    const body=item.kind==="meeting"?"会议将在 "+when+" 开始。":
      "约定时间是 "+when+"。"+(/发给|发出|发送|发你/u.test(link.label)?"已经发了吗？":"这件事已经完成了吗？");
    return {body,notice};
  }

  private collect(owner:string,main:string,since:number,until:number){
    const end=new Date(until).toISOString();
    const start=new Date(since).toISOString();
    for(const t of this.store.campTaskProgress(owner,{main,start,end}).rows){
      this.add(owner,main,"task","task:"+String(t["task_id"])+":"+String(t["revision"]),String(t["thread_id"]),
        String(t["revision"]),Date.parse(String(t["updated_at"])));
    }
  }

  owners(){
    return this.db.prepare("SELECT owner FROM im_notice_settings").all().map(r=>String(r["owner"]));
  }

  tick(owner:string,now:number,send:Send){
    const main=this.store.projectReviews.main(owner)?.actor_id;
    const sent:string[]=[];
    if(!main)return sent;
    const {timezone,lead_minutes,brief_time}=this.settings(owner);
    const at=wallTime(now,timezone);
    const exists=(slot:string)=>this.db.prepare("SELECT 1 FROM im_notice_delivery WHERE owner=? AND slot=?").get(owner,slot);
    const deliver=(slot:string,items:Item[],due:number|null)=>{
      const id="msg_notice_"+randomUUID().replaceAll("-","");
      this.db.prepare("INSERT INTO im_notice_delivery VALUES(?,?,?,?,?)")
        .run(owner,slot,id,JSON.stringify(items.map(i=>i.source)),due);
      send(main,id,due?reminderLabel:briefLabel,now);
      sent.push(id);
    };
    const pending=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
      AND due>? AND due<=? ORDER BY due`).all(owner,main,now,now+lead_minutes*60000) as unknown as Item[];
    for(const i of pending){
      const slot=i.source+":"+String(i.due);
      if(!exists(slot) && this.resolve(i))deliver(slot,[i],i.due);
    }
    const day="brief:"+at.day;
    if(at.time>=brief_time && !exists(day)){
      const cutoff=deadline("今天"+brief_time,now,timezone);
      if(!cutoff)return sent;
      const since=Number(this.db.prepare("SELECT since FROM im_notice_settings WHERE owner=?").get(owner)?.["since"]);
      if(since>cutoff)return sent;
      this.collect(owner,main,since,cutoff);
      const rows=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
        AND due IS NULL AND created<=? ORDER BY created`).all(owner,main,cutoff) as unknown as Item[];
      const items:Item[]=[];
      for(const row of rows){
        if(this.resolve(row))items.push(row);
        else this.db.prepare("UPDATE im_notice_items SET state='unavailable' WHERE owner=? AND source=?").run(owner,row.source);
        if(items.length===12)break;
      }
      if(items.length){
        deliver(day,items,null);
        for(const i of items)this.db.prepare("UPDATE im_notice_items SET state='sent' WHERE owner=? AND source=?").run(owner,i.source);
      }
      this.db.prepare("UPDATE im_notice_settings SET since=? WHERE owner=?").run(cutoff+1,owner);
    }
    return sent;
  }
}
