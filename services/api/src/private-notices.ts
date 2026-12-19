import { activeItem, timingDefaults, reminderPlan, briefingMinute, hhmm, observeStart, reminderAt, timingDetails, timingTurn, newTiming, type Timing } from "@botcamp/contracts";
import { timingAdvice, timingPrompt, type TimingInference, readTiming,saveTiming,applySettings } from "./agent-timing.js";
import { randomUUID } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError, type RankView, type ReconnectStatus } from "@botcamp/contracts";
import { assertAllowed, hasMatchRoom, hiddenFeedback, opportunityKey, resolveMatch } from "./botrank/recommend.js";
import { reconnect } from "./botrank/reconnect.js";
import { visibleDiscovery } from "./botrank/peer-discovery.js";
import { searchLink, searchPrompts, stillLooking, type SearchLink } from "./botrank/search-notices.js";
import { closingTime, coreFit, explainPriority, upcomingBrief, type Priority } from "./botrank/opportunity-notice.js";
import { access, digest, matchedImWrite, table } from "./botrank/store.js";
import { migrateWatches, resolveChange } from "./botrank/watch.js";
import { classify, deadline, noticeDefaults, wallTime } from "./notice-time.js";
import { isValidIanaTimeZone, type PlatformMessageView, type PlatformStore } from "./platform-store.js";

type Settings = typeof noticeDefaults;
type Item = {
  owner:string; source:string; room:string; main:string; version:string;
  kind:"meeting"|"promise"|"deadline"|"progress"|"match"|"task"|"search"|"change"|"reconnect";
  due:number|null; state:string; created:number;
};
type Link = Partial<SearchLink> & {label:string; thread_id?:string; message_id?:string; match_id?:string; intent_id?:string; task_thread_id?:string};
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
      CREATE TABLE IF NOT EXISTS im_notice_policy(
        owner TEXT PRIMARY KEY REFERENCES im_notice_settings(owner) ON DELETE CASCADE, policy TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS im_notice_override(
        owner TEXT, source TEXT, lead INTEGER, smart INTEGER, PRIMARY KEY(owner,source),
        FOREIGN KEY(owner,source) REFERENCES im_notice_items(owner,source) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS im_notice_inference(
        job TEXT PRIMARY KEY REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE, owner TEXT, source TEXT,
        due INTEGER, FOREIGN KEY(owner,source) REFERENCES im_notice_items(owner,source) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS im_notice_delivery(
        owner TEXT REFERENCES im_notice_settings(owner) ON DELETE CASCADE, slot TEXT, message TEXT UNIQUE,
        sources TEXT, due INTEGER, PRIMARY KEY(owner,slot));
      CREATE TABLE IF NOT EXISTS im_notice_priority(
        owner TEXT, source TEXT, closing INTEGER, next_brief INTEGER NOT NULL, valuable INTEGER NOT NULL,
        PRIMARY KEY(owner,source),
        FOREIGN KEY(owner,source) REFERENCES im_notice_items(owner,source) ON DELETE CASCADE);
    `);
    migrateWatches(this.db);
  }

  settings(owner:string,input?:Record<string,unknown>):Settings {
    const stored=this.db.prepare("SELECT timezone,lead_minutes,brief_time FROM im_notice_settings WHERE owner=?")
      .get(owner) as Settings|undefined;
    const config=stored??noticeDefaults;
    if(!input)return config;
    const policy=readTiming(this.db,owner,config,Date.now());
    if(stored && input["initialize"]===true)return this.display(config,policy);
    if(Object.keys(input).some(key=>!["timezone","lead_minutes","brief_time","initialize"].includes(key)))
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请检查提醒设置。");
    const {timezone,lead_minutes,brief_time}={...noticeDefaults,...stored,...input};
    if(typeof timezone!=="string" || !isValidIanaTimeZone(timezone) || !Number.isInteger(lead_minutes) ||
      lead_minutes<1 || lead_minutes>1440 || typeof brief_time!=="string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(brief_time))
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请检查时区、提前分钟数和简报时间。");
    this.db.prepare(`INSERT INTO im_notice_settings VALUES(?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET
      timezone=excluded.timezone,lead_minutes=excluded.lead_minutes,brief_time=excluded.brief_time`)
      .run(owner,timezone.trim(),lead_minutes,brief_time,Date.now());
    if(config.timezone!==timezone.trim())policy.starts={};
    applySettings(policy,input);
    saveTiming(this.db,owner,policy);
    return this.display({timezone:timezone.trim(),lead_minutes,brief_time},policy);
  }

  private display(config:Settings,s:Timing){
    return {...config,lead_minutes:s.leads.meeting??s.habits?.meeting??noticeDefaults.lead_minutes,
      brief_time:hhmm(briefingMinute(s,""))};
  }

  current(owner:string){
    const settings=this.settings(owner);
    return this.display(settings,readTiming(this.db,owner,settings,Date.now()));
  }

  hasMeeting(owner:string){
    return !!this.db.prepare("SELECT 1 FROM im_notice_items WHERE owner=? AND state='open' AND kind='meeting' AND due>?")
      .get(owner,Date.now());
  }

  needsEstimate(owner:string,thread:string,client:string,text:string){
    if(this.db.prepare("SELECT 1 FROM im_messages WHERE thread_id=? AND sender_actor_id=? AND client_message_id=?")
      .get(thread,owner,client))return false;
    const now=Date.now();
    const s=readTiming(this.db,owner,this.settings(owner),now);
    timingTurn(s,text,now,"candidate");
    const item=s.items[0];
    return !!item && item.at===undefined && item.lead===undefined &&
      s.leads[item.kind]===undefined && s.habits?.[item.kind]===undefined;
  }

  queueEstimate(m:PlatformMessageView,reply:string){
    const owner=m.sender.actor_id;
    const bot=this.store.projectReviews.main(owner);
    const row=this.db.prepare("SELECT due FROM im_notice_items WHERE owner=? AND source=?").get(owner,m.message_id);
    if(!row || bot?.bot_engine!=="local_oar" || !bot.oar_runtime_family)return;
    const job=this.store.enqueueRunnerBotJob({
      threadId:m.thread_id,botMessageId:reply,botActorId:bot.actor_id,botHandle:bot.handle,
      ownerActorId:owner,oarRuntimeFamily:bot.oar_runtime_family,permissionProfile:"read_only_probe",
      mainReceipt:"",prompt:timingPrompt+"\n"+JSON.stringify({text:m.body})
    });
    this.db.prepare("INSERT INTO im_notice_inference VALUES(?,?,?,?)").run(job.job_id,owner,m.message_id,Number(row["due"]));
  }

  inference(job:string){
    return this.db.prepare(`SELECT i.* FROM im_notice_inference j JOIN im_notice_items i
      ON i.owner=j.owner AND i.source=j.source WHERE j.job=?`).get(job) as Item|undefined;
  }

  validEstimate(job:string,i:Item){
    return i.state==="open" && Number(i.due)>Date.now() && !!this.db.prepare(`SELECT 1 FROM im_notice_inference
      WHERE job=? AND due=?`).get(job,i.due) && !!this.resolve(i);
  }

  finishEstimate(job:string,output:string){
    const row=this.inference(job);
    if(!row)return;
    const link=this.resolve(row);
    if(!link || !this.validEstimate(job,row))return "事项已变化，未调整提醒。";
    const s=readTiming(this.db,row.owner,this.settings(row.owner),Date.now());
    const item=this.project(row,link);
    if(this.db.prepare("SELECT 1 FROM im_notice_delivery WHERE owner=? AND slot=?")
      .get(row.owner,row.source+":"+String(row.due)))return "已提醒，不会重复发送。";
    const advice=timingAdvice(output);
    if(advice && item.lead===undefined && s.leads[item.kind]===undefined && s.habits?.[item.kind]===undefined){
      if(advice.kind!==item.kind){
        this.db.prepare("UPDATE im_notice_items SET kind=? WHERE owner=? AND source=?")
          .run(advice.kind==="meeting"?"meeting":"promise",row.owner,row.source);
        item.kind=advice.kind;
        item.title=timingDetails(item.kind,link.label).title;
      }
      item.smart=advice.minutes;
      this.db.prepare(`INSERT INTO im_notice_override VALUES(?,?,NULL,?)
        ON CONFLICT(owner,source) DO UPDATE SET smart=excluded.smart`).run(row.owner,row.source,item.smart);
    }
    return (advice?"已安排。":"已按现有设置安排。")+reminderPlan(s,item,Date.now())+"。";
  }

  private project(i:Item,link:Link){
    const kind=i.kind==="meeting"?"meeting":"delivery";
    const override=this.db.prepare("SELECT lead,smart FROM im_notice_override WHERE owner=? AND source=?").get(i.owner,i.source);
    const result:Timing["items"][number]={id:i.source,kind,due:Number(i.due),...timingDetails(kind,link.label)};
    if(override && override["lead"]!==null)result.lead=Number(override["lead"]);
    if(override && override["smart"]!==null)result.smart=Number(override["smart"]);
    return result;
  }

  // Project only currently authorized commitments. Keep a single source of truth
  // for their deadlines, completion state and idempotent delivery slots.
  private turn(m:PlatformMessageView,main:string,now:number,inference?:TimingInference){
    const owner=m.sender.actor_id;
    const s=readTiming(this.db,owner,this.settings(owner),now);
    const day=wallTime(now,s.zone).day;
    const first=s.starts[day]===undefined;
    observeStart(s,now);
    if(first && s.starts[day]!==undefined)saveTiming(this.db,owner,s);
    if(!/提醒|简报|晨报|开工|上班|工作|提前|准时|智能|点|时|[:：]|天|周|星期|改|取消|完成|发完|交完|开完/u.test(m.body))return;
    const rows=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
      AND due>? ORDER BY due`).all(owner,main,now) as unknown as Item[];
    const delivered=this.db.prepare("SELECT 1 FROM im_notice_delivery WHERE owner=? AND slot=?");
    for(const row of rows){
      const link=this.resolve(row);
      if(!link)continue;
      const item=this.project(row,link);
      if(delivered.get(owner,row.source+":"+String(row.due)))item.sent=item.due;
      s.items.push(item);
    }
    const before=s.items;
    const advice=inference==="runner"?undefined:inference;
    const answer=timingTurn(s,m.body,now,m.message_id,!!delivered.get(owner,"brief:"+day),advice);
    if(!answer)return;
    for(const old of before){
      if(!s.items.some(i=>i.id===old.id))
        this.db.prepare("UPDATE im_notice_items SET state=? WHERE owner=? AND source=?")
          .run(m.body.includes("取消")?"cancelled":"done",owner,old.id);
    }
    for(const item of s.items){
      if(before.includes(item))continue;
      if(item.id===m.message_id)
        this.add(owner,main,item.kind==="meeting"?"meeting":"promise",item.id,m.thread_id,m.updated_at,now,item.due);
      else this.db.prepare("UPDATE im_notice_items SET due=? WHERE owner=? AND source=?").run(item.due,owner,item.id);
      const lead=item.at===undefined?item.lead:(item.due-item.at)/60000;
      if(lead!==undefined||advice)this.db.prepare(`INSERT INTO im_notice_override VALUES(?,?,?,?)
        ON CONFLICT(owner,source) DO UPDATE SET lead=excluded.lead`).run(owner,item.id,lead??null,advice?.minutes??null);
    }
    saveTiming(this.db,owner,s);
    return answer;
  }

  private add(owner:string,main:string,kind:Item["kind"],source:string,room:string,version:string,created:number,due:number|null=null){
    this.db.prepare("INSERT OR IGNORE INTO im_notice_items VALUES(?,?,?,?,?,?,?,'open',?)")
      .run(owner,source,room,main,version,kind,due,created);
  }

  change(owner:string,main:string,watch:string,version:string){
    this.add(owner,main,"change","change:"+digest(owner,watch,version),watch,version,Date.now());
  }

  // Invalidate the pending delivery inside the original transaction, even
  // when the block or pause is lifted before the next scheduler tick.
  blocked(a:string,b:string){
    for(const [owner,peer] of [[a,b],[b,a]] as const){
      this.db.prepare(`UPDATE im_notice_items SET state='unavailable'
        WHERE owner=? AND state='open' AND kind='progress'
        AND source IN (SELECT message_id FROM im_messages WHERE sender_actor_id=?)`).run(owner,peer);
      if(table(this.db,"br_matches"))this.db.prepare(`UPDATE im_notice_items SET state='unavailable'
        WHERE owner=? AND state='open' AND kind IN ('match','reconnect') AND COALESCE(NULLIF(room,''),substr(source,7)) IN
        (SELECT m.id FROM br_matches m JOIN br_intents i ON i.id IN (m.a,m.b) WHERE i.owner=?)`).run(owner,peer);
    }
  }

  pauseSearch(id:string){
    // Pausing one active search invalidates both participants' pending
    // deliveries. A request-scoped UPDATE alone would silently affect no rows.
    const listing=this.db.prepare("SELECT owner FROM br_intents WHERE id=? AND scope='members' AND status='active'").get(id);
    if(!listing)return;
    matchedImWrite(this.db,[String(listing.owner)],()=>{
      this.db.prepare(`UPDATE im_notice_items SET state='unavailable' WHERE state='open' AND kind IN ('match','reconnect')
        AND COALESCE(NULLIF(room,''),substr(source,7)) IN
        (SELECT id FROM br_matches WHERE a=? OR b=?)`).run(id,id);
      return undefined;
    });
  }

  // Visible results and background discovery share a stable per-pair key.
  // Never use a per-display recommendation id as a notification key.
  matches(owner:string,view:Pick<RankView,"intentId"|"intents"> & {
    cards:Pick<RankView["cards"][number],"external"|"negotiationId"|"matchId">[]
  },now=Date.now()){
    if(!view.intentId || !view.cards.length || !this.db.prepare("SELECT 1 FROM im_notice_settings WHERE owner=?").get(owner))return;
    const main=this.store.projectReviews.main(owner);
    if(!main)return;
    const record=this.db.prepare(`INSERT INTO im_notice_items VALUES(?,?,?,?,?,'match',NULL,'open',?)
      ON CONFLICT(owner,source) DO UPDATE SET room=excluded.room,main=excluded.main,version=excluded.version,
        state='open',created=excluded.created WHERE im_notice_items.state IN ('open','unavailable')
        AND (COALESCE(NULLIF(im_notice_items.room,''),substr(im_notice_items.source,7))<>excluded.room
          OR im_notice_items.main<>excluded.main)`);
    for(const c of view.cards)if(!c.external&&!c.negotiationId){
      const source="match:"+opportunityKey(this.db,c.matchId);
      const prior=this.db.prepare("SELECT created,state FROM im_notice_items WHERE owner=? AND source=?").get(owner,source);
      if(prior?.state==="sent")continue;
      const created=Number(prior?.created??now);
      const current=this.opportunity(owner,{source,room:c.matchId,version:view.intentId,created});
      if(!current)continue;
      // Request-scoped PostgreSQL permits the owner to read this queue but
      // only the server can append. Keep the visibility checks above in the
      // recipient's context and scope the IM write to this one resolved pair.
      const intentId=view.intentId;
      const write=()=>{
        record.run(owner,source,c.matchId,main.actor_id,intentId,now);
        // The discovery worker passes only a match id. Resolve exactly the
        // authorized partner, never an unverified card or display name.
        if(!this.db.prepare(`SELECT 1 FROM im_collaborations WHERE owner=? AND main=? AND peer=? LIMIT 1`)
          .get(owner,main.actor_id,current.peer.owner))return undefined;
        if(!this.db.prepare("SELECT 1 FROM im_notice_items WHERE owner=? AND source=? AND room=? AND state='open'")
          .get(owner,source,c.matchId))return undefined;
        const partner=reconnect(this.store,owner,main.actor_id,c.matchId);
        if(partner && partner.link.intent_id===intentId){
          this.add(owner,main.actor_id,"reconnect",partner.source,c.matchId,partner.record,now);
        }
        return undefined;
      };
      if(this.db.isTransaction)matchedImWrite(this.db,[owner],write);
      else write();
    }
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
    const now=Date.parse(m.updated_at), zone=this.settings(owner).timezone;
    const check= newTiming(zone);
    timingTurn(check,m.body,now,m.message_id);
    const direct=this.db.prepare("SELECT 1 FROM im_threads WHERE thread_id=? AND thread_kind='direct'").get(m.thread_id);
    const planned=direct && check.items[0];
    const event=planned?{kind:planned.kind==="meeting"?"meeting":"promise",due:planned.due}:classify(m.body,now,zone);
    if(planned && (planned.at!==undefined || planned.lead!==undefined)){
      this.db.prepare(`INSERT INTO im_notice_override VALUES(?,?,?,NULL)
        ON CONFLICT(owner,source) DO UPDATE SET lead=excluded.lead,smart=NULL`)
        .run(owner,m.message_id,(planned.due-reminderAt(check,planned))/60000);
    }
    if(event && row["main"]===this.store.projectReviews.main(owner)?.actor_id && this.members(m.thread_id,owner,String(row["main"])))
      this.db.prepare("UPDATE im_notice_items SET version=?,kind=?,due=? WHERE owner=? AND source=?")
        .run(m.updated_at,event.kind,event.due,owner,m.message_id);
    else this.db.prepare("UPDATE im_notice_items SET state='cancelled' WHERE owner=? AND source=?").run(owner,m.message_id);
  }

  // Runs inside the existing IM insert transaction, after deduplication.
  observe(m:PlatformMessageView,direct:boolean,inference?:TimingInference){
    if(m.sender.kind!=="human" || m.message_kind!=="text" || !m.body.trim())return;
    const owner=m.sender.actor_id, room=m.thread_id, text=m.body.trim(), now=Date.parse(m.created_at);
    if(!direct && !/点|[:：]|天|周|星期|今日|月|取消|推迟|改到|已|发了|发过了|完成了|提交了|交了|交稿/u.test(text))return;
    let config=this.db.prepare("SELECT timezone FROM im_notice_settings WHERE owner=?").get(owner);
    if(!config && direct){
      const agent=this.store.projectReviews.main(owner)?.actor_id;
      if(agent && this.members(room,owner,agent))config={timezone:this.settings(owner,{}).timezone};
    }
    if(!config && this.store.inbox.enabled && this.store.inbox.managed(room) && classify(text,now,noticeDefaults.timezone)){
      config={timezone:this.settings(owner,{}).timezone};
    }
    const main=config && this.store.projectReviews.main(owner)?.actor_id;
    if(!config || !main || !this.members(room,owner,main)){
      if(!direct)this.progress(m,now);
      return;
    }
    if(direct){
      const still=stillLooking(this.store,main,m);
      if(still)return still;
    }
    const zone=String(config["timezone"]);
    const change=/^(?:会议|设计会|脚本|稿件|这件事|我)?((?:已(?:经)?)?(?:发了|发过了|完成了|提交了|交了)|已完成|已提交|取消了?|改到.+|推迟到.+)[。！!]?$/u.exec(text);
    if(direct && !m.reply_to && !change){
      const answer=this.turn(m,main,now,inference);
      if(answer)return answer;
    }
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
      if(!direct){
        const check=newTiming(zone);
        timingTurn(check,text,now,m.message_id);
        const item=check.items[0];
        if(item && (item.lead!==undefined || item.at!==undefined) && item.due===timed.due)
          this.db.prepare("INSERT INTO im_notice_override VALUES(?,?,?,NULL)")
            .run(owner,item.id,(item.due-reminderAt(check,item))/60000);
      }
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

  // Briefings and scheduled reports consume the same queue. Once withheld,
  // an old card must not be delivered on expiry or after an undo.
  private opportunity(owner:string,item:Pick<Item,"source"|"room"|"version"|"created">,history=false) {
    const id=item.room || item.source.slice(6);
    try {
      const {mine,peer,decision}=resolveMatch(this.db,owner,access(this.db,owner),id);
      if(mine.id!==item.version || this.db.prepare("SELECT negotiation FROM br_matches WHERE id=?").get(id)?.["negotiation"])return;
      // Previously delivered messages keep their history under the same
      // intent, membership and block checks as before.
      if(!history){
        assertAllowed(this.db,mine,peer,Number(item.created));
        if(hasMatchRoom(this.db,id))return;
      }
      if(hiddenFeedback(this.db,mine,peer,id))return;
      const discovery=visibleDiscovery(this.store,mine,peer,id);
      if(discovery===null)return;
      if(discovery && history)assertAllowed(this.db,mine,peer,Number(item.created));
      return {id,mine,peer,decision,discovery};
    }catch(error){if(error instanceof BotCampApiError)return;throw error;}
  }

  matchForNotice(owner:string,item:Pick<Item,"source"|"room"|"version"|"created">,history=false) {
    const result=this.opportunity(owner,item,history);
    if(!result)return;
    const {id,mine,peer,decision,discovery}=result;
    const reason=decision.satisfied.filter(k=>k!=="供需角色").join("、");
    return {id,intentId:mine.id,alias:peer.alias,summary:peer.summary,
      reason:discovery?discovery.reason+discovery.pending.join("、")+"。":
        reason?reason+"相符":"与你的「"+short(mine.summary)+"」方向相符"};
  }

  private resolve(i:Item):Link|undefined {
    const {owner,main,room,source}=i;
    if(this.store.projectReviews.main(owner)?.actor_id!==main)return;
    if(i.kind==="search")return searchLink(this.store,i);
    if(i.kind==="reconnect"){
      // This is an owner-only projection, never a direct invitation or a
      // grant to contact the peer. Hide pending items once a room exists.
      if(i.state!=="sent" && hasMatchRoom(this.db,room))return;
      const link=reconnect(this.store,owner,main,room,i.version,i.state==="sent"?undefined:Number(i.created))?.link;
      if(!link || i.state!=="sent")return link;
      const priority=this.db.prepare("SELECT closing,next_brief,valuable FROM im_notice_priority WHERE owner=? AND source=?")
        .get(owner,source) as Priority|undefined;
      if(!priority)return link;
      const current=this.opportunity(owner,{...i,version:link.intent_id});
      if(!current)return;
      const why=explainPriority(priority,this.settings(owner).timezone,closingTime(this.store,current),coreFit(this.store,current));
      return {...link,label:link.label+why};
    }
    if(i.kind==="change")return resolveChange(this.store,owner,room,i.version,
      i.state==="sent"?undefined:Number(i.created));
    if(i.kind==="match"){
      const match=this.matchForNotice(owner,i,i.state==="sent");
      if(!match)return;
      // An introduction and an earlier collaboration share one receipt.
      // Never copy the finding into the queue, IM text or public match.
      if(i.state==="sent"){
        const related=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND room=? AND main=?
          AND kind='reconnect' AND state='sent'`).get(owner,match.id,main) as Item|undefined;
        const partner=related && this.resolve(related);
        if(partner)return partner;
      }
      return {match_id:match.id,intent_id:match.intentId,label:match.alias+" · "+short(match.summary)+"。"+match.reason};
    }
    if(!this.members(room,owner,main))return;
    if(i.kind==="task"){
      const task=this.db.prepare(`SELECT COALESCE(NULLIF((SELECT title FROM im_threads WHERE thread_id=workspace_tasks.thread_id),''),title) AS title
        FROM workspace_tasks WHERE task_id=? AND requested_by_actor_id=? AND thread_id=?
        AND revision=? AND status='delivered'`).get(source.split(":")[1]??"",owner,room,i.version);
      if(task)return {task_thread_id:room,label:"《"+short(String(task["title"]))+"》已交稿，可以核对新版。"};
      return;
    }
    const m=this.store.getMessageByIdForViewer(source,owner);
    if(!m || m.is_retracted || m.updated_at!==i.version || m.thread_id!==room ||
        this.store.isBlockedEitherDirection(main,m.sender.actor_id) || this.store.isBlockedEitherDirection(owner,m.sender.actor_id))return;
    return {thread_id:room,message_id:source,label:short(m.body)+(i.kind==="progress"?" · 可查看项目最新讨论":"")};
  }

  view(owner:string,id:string,created:string){
    const d=this.db.prepare("SELECT slot,sources,due FROM im_notice_delivery WHERE owner=? AND message=?").get(owner,id);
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
    if(item.kind==="reconnect"){
      const notice:PrivateNotice={kind:item.kind,date:at.day,time:at.time,actionable:false,
        links:[{...link,label:"查看智能匹配"}]};
      return {body:link.label,notice};
    }
    if(item.kind==="match" && d["slot"]===item.source){
      const priority=this.db.prepare("SELECT closing,next_brief,valuable FROM im_notice_priority WHERE owner=? AND source=?")
        .get(owner,item.source) as Priority|undefined;
      const current=this.opportunity(owner,item);
      if(!priority || !current)return {body:"来源已不可用"};
      const why=explainPriority(priority,zone,closingTime(this.store,current),coreFit(this.store,current));
      const notice:PrivateNotice={kind:"match",date:at.day,time:at.time,actionable:false,
        links:[{...link,label:"查看原推荐 · "+current.peer.alias}]};
      return {body:(current.discovery?link.label:current.peer.alias+" · "+short(current.peer.summary)+"。")+why,notice};
    }
    if(item.kind==="change"){
      const notice:PrivateNotice={kind:"change",date:at.day,time:at.time,actionable:false,
        links:link.match_id?[{...link,label:"查看当前推荐"}]:[]};
      return {body:link.label,notice};
    }
    const notice:PrivateNotice={kind:timed?item.kind:"brief",date:at.day,time:at.time,
      links:entries.map(e=>e.link),actionable:timed && item.state==="open" && item.due===d["due"]};
    if(!timed)return {body:briefLabel+" · "+entries.length+" 条更新",notice};
    if(item.kind==="search")return {body:"找人进展",notice:{...notice,actionable:false}};
    if(!notice.actionable)return {body:item.state==="done"?"已完成":item.state==="cancelled"?"已取消":"已改期"};
    if(Number(d["due"])+60000<=Date.now())return {body:"约定时间已过"};
    const due=wallTime(Number(d["due"]),zone);
    const when=(at.day===due.day?"":due.day+" ")+due.time;
    const body=item.kind==="meeting"?"会议将在 "+when+" 开始。":
      "约定时间是 "+when+"。"+(/发给|发出|发送|发你/u.test(link.label)?"已经发了吗？":"这件事已经完成了吗？");
    return {body,notice};
  }

  // A selected match does not grant a DM listing, access to raw history,
  // or the ability to trigger a delivery.
  reconnectStatus(owner:string,matchId:string):ReconnectStatus|undefined{
    const item=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND room=?
      AND kind='reconnect' AND state IN ('open','sent')`).get(owner,matchId) as Item|undefined;
    if(!item)return;
    const link=this.resolve(item);
    if(!link?.intent_id)return;
    return {match_id:matchId,intent_id:link.intent_id,body:link.label,state:item.state==="sent"?"sent":"queued"};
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
    const settings=this.settings(owner);
    const {timezone}=settings;
    const policy=readTiming(this.db,owner,settings,now);
    const at=wallTime(now,timezone);
    const brief_time=hhmm(briefingMinute(policy,at.day));
    const exists=(slot:string)=>this.db.prepare("SELECT 1 FROM im_notice_delivery WHERE owner=? AND slot=?").get(owner,slot);
    const linked=new Map<string,Item>();
    const deliver=(slot:string,items:Item[],due:number|null)=>{
      const id="msg_notice_"+randomUUID().replaceAll("-","");
      this.db.prepare("INSERT INTO im_notice_delivery VALUES(?,?,?,?,?)")
        .run(owner,slot,id,JSON.stringify(items.map(i=>i.source)),due);
      for(const item of items){
        const partner=item.kind==="match" && linked.get(item.room);
        if(partner)this.db.prepare("UPDATE im_notice_items SET state='sent' WHERE owner=? AND source=?")
          .run(owner,partner.source);
      }
      send(main,id,slot.startsWith("brief:")?briefLabel:reminderLabel,now);
      sent.push(id);
    };
    // Change receipts and the generic private IM message commit together.
    // Never mix them into a daily digest or a reschedulable commitment.
    const changes=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
      AND kind='change' ORDER BY created`).all(owner,main) as unknown as Item[];
    for(const change of changes){
      const allowed=!!this.resolve(change);
      if(allowed && !exists(change.source))deliver(change.source,[change],null);
      this.db.prepare("UPDATE im_notice_items SET state=? WHERE owner=? AND source=?")
        .run(allowed?"sent":"unavailable",owner,change.source);
    }
    const pending=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
      AND due>? AND due<=? ORDER BY due`).all(owner,main,now-60000,now+(timingDefaults.maxLeadDays+1)*86400000) as unknown as Item[];
    for(const i of pending){
      const slot=i.source+":"+String(i.due);
      if(exists(slot))continue;
      const link=this.resolve(i);
      if(!link)continue;
      const item=this.project(i,link);
      if(activeItem(policy,item,now) && reminderAt(policy,item)<=now)deliver(slot,[i],i.due);
    }
    const day="brief:"+at.day;
    // Spring-forward can skip the configured minute. Use the first available check.
    const cutoff=at.time>=brief_time && !exists(day)?deadline("今天"+brief_time,now,timezone)??now:undefined;
    const since=Number(this.db.prepare("SELECT since FROM im_notice_settings WHERE owner=?").get(owner)?.["since"]);
    const briefing=cutoff!==undefined && since<=cutoff;
    // A newly published deadline, changed schedule or newly authorized
    // evidence may promote a queued opportunity. Commit the decision, slot
    // and private IM together, before selecting ordinary digest entries.
    const matches=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
      AND kind='match' ORDER BY created,source`).all(owner,main) as unknown as Item[];
    const finish=this.db.prepare("UPDATE im_notice_items SET state=? WHERE owner=? AND source=?");
    // An identified collaborator is another reason for one delivery, not
    // a second chance to send a withheld or previously delivered match.
    const partners=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
      AND kind='reconnect'`).all(owner,main) as unknown as Item[];
    const byMatch=new Map(partners.map(p=>[p.room,p]));
    let next:number|undefined;
    for(const item of matches){
      const current=this.opportunity(owner,item);
      if(!current){
        finish.run("unavailable",owner,item.source);
        continue;
      }
      const partner=byMatch.get(current.id);
      let selected=item;
      if(partner && this.resolve(partner)){
        if(current.discovery){
          // A prior collaboration cannot promote a conversation-first
          // finding. Keep its normal priority or daily briefing schedule.
          linked.set(current.id,partner);
          byMatch.delete(current.id);
        }else selected=partner;
      }
      const closing=closingTime(this.store,current);
      const fit=coreFit(this.store,current);
      if(!fit && closing===undefined && selected===item)continue;
      const planned=briefing && item.created<=cutoff ? now :
        next??=upcomingBrief(policy,now,date=>!!exists("brief:"+date));
      const urgent=closing!==undefined && planned!==undefined && closing<=planned;
      if(selected===item && (planned===undefined || (!urgent && !fit)))continue;
      if(!exists(item.source) && !exists(selected.source)){
        if(planned!==undefined && (urgent || fit)){
          this.db.prepare("INSERT INTO im_notice_priority VALUES(?,?,?,?,?)")
            .run(owner,selected.source,urgent?closing:null,planned,Number(!!fit));
        }
        deliver(selected.source,[selected],null);
      }
      finish.run("sent",owner,item.source);
      if(selected!==item){
        finish.run("sent",owner,selected.source);
        byMatch.delete(current.id);
      }
    }
    for(const item of byMatch.values())finish.run("unavailable",owner,item.source);
    for(const q of searchPrompts(this.store,owner,main,now,policy,briefing?cutoff:undefined)){
      if(exists(q.source))continue;
      const item:Item={...q,owner,main,kind:"search",state:"open",due:null};
      if(!this.resolve(item))continue;
      this.add(owner,main,item.kind,item.source,item.room,item.version,item.created);
      if(!q.brief){
        deliver(q.source,[item],now);
        this.db.prepare("UPDATE im_notice_items SET state='sent' WHERE owner=? AND source=?").run(owner,q.source);
      }
    }
    if(briefing){
      this.collect(owner,main,since-1,cutoff);
      const rows=this.db.prepare(`SELECT * FROM im_notice_items WHERE owner=? AND main=? AND state='open'
        AND due IS NULL AND kind NOT IN ('change','reconnect') AND created<=? ORDER BY created`).all(owner,main,cutoff) as unknown as Item[];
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
