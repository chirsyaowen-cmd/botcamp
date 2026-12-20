import { randomUUID } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import { computeNextScheduleRunAt, isValidIanaTimeZone, type PlatformStore } from "./platform-store.js";
import { deliveryScope, deliverSchedule, notifySchedule } from "./schedule-delivery.js";
import { scheduleOptions, scheduleAssistantKey, checkSource, checkSnapshot, readScheduleSource, generateSchedule } from "./schedule-source.js";

export interface SchedulePlan {
  title:string; instruction:string; cadence_kind:"daily"|"weekdays"|"weekly"; weekday:number|null;
  run_time_local:string; timezone:string; bot_handle:string;
  source:"group"|"github"|"tasks"|"matches"; source_id:string; target:string;
  end_at:string; grant_until:string; purpose:"meeting"|"report";
}
type Row={
  schedule_id:string; owner:string; plan:string; version:number; revision:string; main:string; assistant:string;
  scope:string; state:"draft"|"active"|"paused"|"ended"; next_run_at:string|null; last_fingerprint:string|null;
  cursor:number; reason:string;
};
type Run={
  run_id:string; schedule_id:string; owner:string; slot:string; revision:string; trigger_kind:"test_run"|"scheduled";
  stage:string; result:string; external:string; executor:string; attempts:number; retry_at:number;
  summary_zh:string; tokens_used:number; created_at:string; suggestion:string; receipt:string; fingerprint_after:string; since_ms:number; until_ms:number; facts:number;
};
const joined=`SELECT m.*,s.next_run_at,s.last_fingerprint FROM managed_schedules m
  JOIN platform_bot_schedules s USING(schedule_id)`;
const runs=`SELECT r.*,h.trigger_kind,h.summary_zh,h.tokens_used,h.created_at,h.fingerprint_after
  FROM managed_schedule_runs r JOIN platform_bot_schedule_runs h USING(run_id)`;
function invalid(message:string,status=400):never {
  throw new BotCampApiError(status===404?API_ERROR_CODES.NOT_FOUND:API_ERROR_CODES.VALIDATION_FAILED,status,message);
}
function parsePlan(value:unknown):SchedulePlan {
  if(!value||typeof value!=="object")invalid("请确认任务内容。");
  const p=value as SchedulePlan;
  const str=(s:string,max:number)=>typeof s==="string"&&s.length<=max&&s.trim()===s;
  if(!str(p.title,120)||!p.title||!str(p.instruction,2000)||!p.instruction||
    !str(p.bot_handle,128)||!p.bot_handle||!str(p.source_id,250)||!str(p.target,160)||
    !str(p.timezone,100)||!isValidIanaTimeZone(p.timezone)||!str(p.run_time_local,5)||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.run_time_local)||!["daily","weekly","weekdays"].includes(p.cadence_kind)||
    (p.cadence_kind==="weekly"?!Number.isInteger(p.weekday)||Number(p.weekday)<0||Number(p.weekday)>6:p.weekday!==null)||
    !["group","github","tasks","matches"].includes(p.source)||!["meeting","report"].includes(p.purpose)||
    (p.source==="github"&&!/^[\w.-]+\/[\w.-]+$/.test(p.source_id))||
    (p.source==="group"&&!p.source_id)||(!["group","github"].includes(p.source)&&p.source_id)||
    ![p.end_at,p.grant_until].every(t=>str(t,30)&&(!t||Number.isFinite(Date.parse(t))&&t===new Date(t).toISOString())))
    invalid("请核对任务、来源、执行助手和时间。");
  if(p.target&&p.source!=="github"&&(p.source!=="group"||p.target!==p.source_id))
    invalid("私人资料不可外发，群内进展只能发回原群。");
  const {title,instruction,cadence_kind,weekday,run_time_local,timezone,bot_handle,source,source_id,target,end_at,grant_until,purpose}=p;
  return {title,instruction,cadence_kind,weekday,run_time_local,timezone,bot_handle,source,source_id,target,end_at,grant_until,purpose};
}
const planFor=(row:Row)=>JSON.parse(row.plan) as SchedulePlan;
function next(p:SchedulePlan,fromMs:number){
  const time=computeNextScheduleRunAt({status:"active",cadenceKind:p.cadence_kind,runTimeLocal:p.run_time_local,
    timezone:p.timezone,weekday:p.weekday,intervalHours:null,intervalMinutes:null,cronExpr:null,fromMs});
  if(!time)invalid("无法计算下一次时间。");
  return time;
}
const errorText=(e:unknown)=>e instanceof Error&&/[\u4e00-\u9fff]/.test(e.message)?e.message.slice(0,120):"服务不可用，请核对权限和执行回执。";
const requestId=(value:unknown)=>{
  if(typeof value!=="string"||!/^[-\w:.]{1,120}$/.test(value))invalid("缺少请求标识。");
  return value;
};

// Keep the schedule, cadence and history in the existing tables. The extension
// binds consent to an immutable revision and gives each due slot a durable claim.
export class ManagedSchedules {
  private readonly store:PlatformStore;
  driver?:CloudLlmDriver;
  private get db(){return this.store.getDatabaseHandle();}
  constructor(store:PlatformStore){
    this.store=store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS managed_schedules(
        schedule_id TEXT PRIMARY KEY REFERENCES platform_bot_schedules(schedule_id) ON DELETE CASCADE,
        owner TEXT NOT NULL, request TEXT NOT NULL, plan TEXT NOT NULL, version INTEGER NOT NULL,
        revision TEXT NOT NULL, main TEXT NOT NULL, assistant TEXT NOT NULL, scope TEXT NOT NULL,
        state TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
        UNIQUE(owner,request));
      CREATE TABLE IF NOT EXISTS managed_draft_requests(
        owner TEXT NOT NULL, request TEXT NOT NULL, schedule_id TEXT NOT NULL,
        PRIMARY KEY(owner,request));
      CREATE TABLE IF NOT EXISTS managed_schedule_runs(
        run_id TEXT PRIMARY KEY REFERENCES platform_bot_schedule_runs(run_id) ON DELETE CASCADE,
        schedule_id TEXT NOT NULL REFERENCES managed_schedules(schedule_id) ON DELETE CASCADE,
        owner TEXT NOT NULL, revision TEXT NOT NULL, slot TEXT NOT NULL, identity TEXT NOT NULL,
        facts INTEGER NOT NULL DEFAULT 0, since_ms INTEGER NOT NULL DEFAULT 0, until_ms INTEGER NOT NULL DEFAULT 0,
        stage TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
        result TEXT NOT NULL DEFAULT '', external TEXT NOT NULL DEFAULT '', executor TEXT NOT NULL DEFAULT '',
        suggestion TEXT NOT NULL DEFAULT '', receipt TEXT NOT NULL DEFAULT '', notice TEXT NOT NULL DEFAULT '',
        UNIQUE(schedule_id,identity));
      CREATE INDEX IF NOT EXISTS managed_recovery ON managed_schedule_runs(stage,retry_at);
      CREATE TABLE IF NOT EXISTS managed_schedule_confirmations(
        owner TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE);
      INSERT OR IGNORE INTO managed_schedule_confirmations(owner)
        SELECT owner FROM managed_schedules WHERE state IN ('active','paused')
        UNION SELECT r.owner FROM managed_schedule_runs r
          JOIN platform_bot_schedule_runs h USING(run_id) WHERE h.trigger_kind='scheduled';
    `);
  }
  has(id:string){
    return !!this.db.prepare("SELECT 1 FROM managed_schedules WHERE schedule_id=?").get(id);
  }
  private row(owner:string,id:string){
    const row=this.db.prepare(joined+" WHERE m.owner=? AND m.schedule_id=?").get(owner,id) as Row|undefined;
    if(!row)invalid("定时任务不存在或无权访问。",404);
    return row;
  }
  private view(row:Row){
    return {schedule_id:row.schedule_id,version:row.version,plan:planFor(row),status:row.state,
      next_run_at:row.state==="draft"?next(planFor(row),Date.now()):row.next_run_at,reason:row.reason};
  }
  // First use survives deletion or a new draft. This is never a grant to run a schedule.
  hasConfirmed(owner:string){
    return !!this.db.prepare("SELECT 1 FROM managed_schedule_confirmations WHERE owner=?").get(owner);
  }
  list(owner:string){
    const rows=this.db.prepare(joined+" WHERE m.owner=? ORDER BY s.updated_at DESC").all(owner) as unknown as Row[];
    return {items:rows.map(r=>this.view(r)),options:scheduleOptions(this.store,owner),has_confirmed:this.hasConfirmed(owner)};
  }
  history(owner:string,id:string,limit=20,offset=0,runId?:string|null){
    this.row(owner,id);
    const rows=this.db.prepare(runs+" WHERE r.owner=? AND r.schedule_id=? AND (? IS NULL OR r.run_id=?) "+
      "ORDER BY h.created_at DESC,h.rowid DESC LIMIT ? OFFSET ?").all(owner,id,runId??null,runId??null,limit+1,offset) as unknown as Run[];
    return {items:rows.slice(0,limit).map(r=>this.runView(r)),has_more:rows.length>limit,next_offset:offset+limit};
  }
  private runView(r:Run){
    const {run_id,slot,trigger_kind,stage,summary_zh,result,executor,tokens_used,created_at,suggestion,receipt,attempts}=r;
    return {run_id,slot,trigger_kind,stage,summary_zh,result,executor,tokens_used,created_at,suggestion,receipt,attempts};
  }
  private assertAssistant(row:Row){
    const p=planFor(row);
    checkSource(this.store,row.owner,p);
    if(scheduleAssistantKey(this.store,row.owner,p)!==row.assistant||
       this.store.projectReviews.main(row.owner)?.actor_id!==row.main)invalid("助手或设备已变化，请重新确认。");
  }
  private quota(owner:string){
    const space="personal:"+owner;
    for(const a of this.store.ledger.listBillingAccountsForActor(owner)){
      if(a.owner_actor_id!==owner||a.account_kind!=="personal"||a.domain_space_id!==space)continue;
      try{
        this.store.ledger.resolveBillingAttribution({actorId:owner,resourceDomain:"personal",domainSpaceId:space,
          billingMode:"platform_metered",billingAccountId:a.billing_account_id,checkQuota:true});
      }catch{invalid("账户额度不足或不可用，请检查计费账户。",402);}
    }
  }
  private save(row:Row,state:Row["state"],p:SchedulePlan,due:string|null,reason=""){
    this.db.prepare("UPDATE managed_schedules SET state=?,plan=?,version=version+1,reason=?,scope=? WHERE schedule_id=?")
      .run(state,JSON.stringify(p),reason,p.target?row.scope:"",row.schedule_id);
    this.db.prepare("UPDATE platform_bot_schedules SET status=?,next_run_at=?,updated_at=? WHERE schedule_id=?")
      .run(state==="active"?"active":"paused",due,new Date().toISOString(),row.schedule_id);
  }
  // The audience can become eligible again before an outstanding retry.
  // Revoke delivery at the block itself, preserving private work and history.
  revokeGroupTarget(room:string){
    const rows=this.db.prepare(joined+` WHERE m.scope<>'' AND m.state<>'ended' AND
      m.owner IN (SELECT actor_id FROM im_members WHERE thread_id=?)`).all(room) as unknown as Row[];
    for(const row of rows){
      const plan=planFor(row);
      if(plan.target!==room)continue;
      this.save(row,row.state,{...plan,target:"",grant_until:""},row.next_run_at,
        "接收群权限已变化，已停止外发。");
      // Keep completed work in private history. Outstanding group deliveries
      // must not trigger a new DM when they settle privately after an unblock.
      this.db.prepare(`UPDATE managed_schedule_runs SET external='',notice='revoked'
        WHERE schedule_id=? AND (notice='pending' OR stage IN
          ('queued','reading','generating','ready','sending','retry_read','retry_send'))`).run(row.schedule_id);
    }
  }
  private draft(owner:string,id:string|null,input:Record<string,unknown>){
    const request=requestId(input["request_id"]);
    const p=parsePlan(input["plan"]);
    const existing=this.db.prepare(joined+" WHERE m.owner=? AND m.request=?").get(owner,request) as Row|undefined;
    if(existing){
      if((id&&existing.schedule_id!==id)||existing.plan!==JSON.stringify(p))invalid("请求内容已变化。",409);
      return existing;
    }
    if(this.db.prepare("SELECT 1 FROM managed_draft_requests WHERE owner=? AND request=?").get(owner,request))
      invalid("已处理过这次请求，请刷新定时任务。",409);
    const current=id?this.row(owner,id):null;
    if(current&&(current.version!==input["version"]||current.state==="ended"))invalid("任务状态已变化，请重新打开。",409);
    checkSource(this.store,owner,p);
    const main=this.store.projectReviews.main(owner);
    // A specialist profile has no IM identity. Track its version in the
    // private plan and let the current main agent own the underlying DM.
    const bot=p.bot_handle.startsWith("specialist:")?main:this.store.resolveActorByHandle(p.bot_handle);
    if(!main||!bot||bot.kind!=="bot")invalid("请选择可用的助手。");
    const assistant=scheduleAssistantKey(this.store,owner,p);
    const scope=p.target?deliveryScope(this.store,owner,p.target,main.actor_id):"";
    const revision=randomUUID();
    if(current){
      const old=planFor(current);
      const same=p.source===old.source&&p.source_id===old.source_id;
      this.save(current,"draft",p,null);
      this.db.prepare(`UPDATE managed_schedules SET request=?,revision=?,main=?,assistant=?,scope=?,cursor=? WHERE schedule_id=?`)
        .run(request,revision,main.actor_id,assistant,scope,same?current.cursor:0,current.schedule_id);
      this.db.prepare(`UPDATE platform_bot_schedules SET title=?,instruction=?,bot_actor_id=?,bot_handle=?,cadence_kind=?,
        weekday=?,timezone=?,run_time_local=?,last_fingerprint=?,dry_run_passed=0 WHERE schedule_id=?`)
        .run(p.title,p.instruction,bot.actor_id,bot.handle,p.cadence_kind,p.weekday,p.timezone,p.run_time_local,same?current.last_fingerprint:null,current.schedule_id);
      return this.row(owner,current.schedule_id);
    }
    const dm=this.store.createOrGetDirectThread(owner,main.handle).thread;
    const schedule=this.store.createBotSchedule({ownerActorId:owner,botHandle:bot.handle,targetThreadId:dm.thread_id,
      title:p.title,instruction:p.instruction,cadenceKind:p.cadence_kind,weekday:p.weekday,timezone:p.timezone,runTimeLocal:p.run_time_local});
    this.db.prepare(`INSERT INTO managed_schedules(schedule_id,owner,request,plan,version,revision,main,assistant,scope,state)
      VALUES(?,?,?,?,1,?,?,?,?,'draft')`).run(schedule.schedule_id,owner,request,JSON.stringify(p),revision,main.actor_id,assistant,scope);
    return this.row(owner,schedule.schedule_id);
  }
  async action(owner:string,id:string|null,input:Record<string,unknown>){
    const action=input["action"];
    if(this.store.getActorById(owner)?.kind!=="human")invalid("请本人操作。",403);
    if(action==="draft")return {schedule:this.store.runAtomicTransaction(()=>{
      const row=this.draft(owner,id,input);
      this.db.prepare("INSERT OR IGNORE INTO managed_draft_requests VALUES(?,?,?)")
        .run(owner,requestId(input["request_id"]),row.schedule_id);
      return this.view(row);
    })};
    if(!id)invalid("请选择定时任务。");
    if(action==="trial"){
      const rid=this.store.runAtomicTransaction(()=>{
        const row=this.row(owner,id);
        if(input["read"]!==true||row.version!==input["version"]||row.state==="ended")invalid("请核对本次读取权限及任务版本。");
        const key="trial:"+requestId(input["request_id"]);
        const replay=this.db.prepare("SELECT run_id,revision FROM managed_schedule_runs WHERE schedule_id=? AND identity=?")
          .get(id,key);
        if(replay&&replay["revision"]!==row.revision)invalid("试跑版本已变化。",409);
        if(replay)return String(replay["run_id"]);
        return this.claim(row,new Date().toISOString(),key,true);
      });
      await this.execute(rid,Date.now());
      const run=this.runView(this.run(rid));
      return {run,preview:run.result||run.summary_zh};
    }
    return this.store.runAtomicTransaction(()=>{
      const row=this.row(owner,id),p=planFor(row);
      if(action==="delete"){
        this.db.prepare("DELETE FROM platform_bot_schedules WHERE owner_actor_id=? AND schedule_id=?").run(owner,id);
        return {deleted:true,schedule_id:id};
      }
      if(input["version"]!==row.version||row.state==="ended")invalid("任务状态已变化，请重新打开。",409);
      if(action==="confirm"||action==="resume"){
        if(action==="confirm"?(row.state!=="draft"||input["confirmed"]!==true||input["read"]!==true||
          (!!p.target&&input["send"]!==true)):row.state!=="paused")invalid("请本人确认任务、读取及发送权限。");
        this.assertAssistant(row);
        const due=next(p,Date.now());
        if(p.end_at&&p.end_at<=due)invalid("任务将在下次执行前结束，请调整时间。");
        if(p.target&&(row.scope!==deliveryScope(this.store,owner,p.target,row.main)||p.grant_until&&p.grant_until<=due))
          invalid("群成员或授权期限已变化，请重新确认。");
        this.save(row,"active",p,due);
        if(action==="confirm")this.db.prepare("INSERT OR IGNORE INTO managed_schedule_confirmations(owner) VALUES(?)").run(owner);
      }else if(action==="revoke"){
        this.save(row,row.state,{...p,target:"",grant_until:""},row.next_run_at);
      }else if(action==="pause"&&row.state==="active"||action==="end"){
        this.save(row,action==="pause"?"paused":"ended",p,null);
        this.db.prepare("UPDATE managed_schedules SET revision=? WHERE schedule_id=?").run(randomUUID(),id);
      }else invalid("当前状态不支持此操作。");
      return {schedule:this.view(this.row(owner,id))};
    });
  }

  private run(id:string){
    const r=this.db.prepare(runs+" WHERE r.run_id=?").get(id) as Run|undefined;
    if(!r)invalid("执行已取消。",404);
    return r;
  }
  private claim(row:Row,slot:string,identity:string,trial=false){
    const id="run_"+randomUUID();
    this.db.prepare(`INSERT INTO platform_bot_schedule_runs(run_id,schedule_id,owner_actor_id,trigger_kind,
      outcome,summary_zh,created_at) VALUES(?,?,?,?,'failed','等待执行',?)`)
      .run(id,row.schedule_id,row.owner,trial?"test_run":"scheduled",new Date().toISOString());
    this.db.prepare(`INSERT INTO managed_schedule_runs(run_id,schedule_id,owner,revision,slot,identity,stage)
      VALUES(?,?,?,?,?,?,'queued')`).run(id,row.schedule_id,row.owner,row.revision,slot,identity);
    return id;
  }
  private update(r:Run,stage:string,summary:string,retry=0){
    const outcome=["private","sent","preview"].includes(stage)?"executed_succeeded":
      ["empty","skipped"].includes(stage)?"skipped_zero_token_precheck":"failed";
    this.db.prepare("UPDATE platform_bot_schedule_runs SET outcome=?,summary_zh=? WHERE run_id=?")
      .run(outcome,summary,r.run_id);
    this.db.prepare(`UPDATE managed_schedule_runs SET stage=?,retry_at=?,
      notice=CASE WHEN notice='revoked' THEN notice ELSE ? END WHERE run_id=?`)
      .run(stage,retry,r.trigger_kind==="scheduled"&&["sent","private","attention","uncertain"].includes(stage)?"pending":"",r.run_id);
  }
  // Match reports are private. They can wait for a retry both before their
  // private delivery and before its IM notification, across process restarts.
  private validSnapshot(r:Run,p:SchedulePlan,fingerprint=r.fingerprint_after,since=r.since_ms,until=r.until_ms){
    try{
      checkSnapshot(this.store,r.owner,p,fingerprint,since,until);
      return true;
    }catch(error){
      if(p.source!=="matches" || !(error instanceof BotCampApiError))throw error;
      this.update(r,"skipped","合作机会已变化，跳过本期");
      return false;
    }
  }
  private notify(){
    for(const r of this.db.prepare(runs+" WHERE r.notice='pending' LIMIT 50").all() as unknown as Run[]){
      try{
        this.store.runAtomicTransaction(()=>{
          if(!this.db.prepare("SELECT 1 FROM managed_schedule_runs WHERE run_id=? AND notice='pending'").get(r.run_id))return;
          const row=this.row(r.owner,r.schedule_id);
          const p=planFor(row);
          if(r.stage==="private" && p.source==="matches" && !this.validSnapshot(r,p))return;
          const prefix=p.title.slice(0,40)+" · "+r.summary_zh;
          const summary=[prefix,r.suggestion,r.result?"本期整理了 "+r.facts+" 条更新。":""].filter(Boolean).join("\n");
          const message=notifySchedule(this.store,r.owner,r.schedule_id,r.run_id,summary,r.run_id);
          this.db.prepare("UPDATE managed_schedule_runs SET notice=? WHERE run_id=?").run(message,r.run_id);
        });
      }catch{ /* A rolled-back notice can be delivered on the next tick with the same IM key. */ }
    }
  }
  private current(r:Run,now:number){
    const row=this.row(r.owner,r.schedule_id),p=planFor(row);
    if(r.stage==="skipped")return null;
    if(row.revision!==r.revision||row.state==="ended"||r.trigger_kind==="scheduled"&&row.state!=="active"||
       p.end_at&&Date.parse(p.end_at)<=now){
      this.update(r,"skipped","任务已暂停、修改或到期，未继续执行");
      return null;
    }
    if(r.trigger_kind==="scheduled"&&((p.purpose==="meeting"&&now-Date.parse(r.slot)>30*60_000)||
        next(p,Date.parse(r.slot))<=new Date(now).toISOString())){
      this.update(r,"skipped",p.purpose==="meeting"?"会前材料已过时，跳过本期":"已有更新一期，跳过过期任务");
      return null;
    }
    this.assertAssistant(row);
    return row;
  }
  private failure(id:string,error:unknown,now:number){
    this.store.runAtomicTransaction(()=>{
      const r=this.run(id);
      if(r.stage==="skipped")return;
      const e=error as {retryable?:boolean;uncertain?:boolean}|null;
      const sending=r.stage==="sending"||r.stage==="ready";
      if(!e?.uncertain&&e?.retryable&&r.attempts<3&&r.trigger_kind==="scheduled"){
        this.update(r,sending?"retry_send":"retry_read",errorText(error)+" 将自动重试",now+30_000*r.attempts);
      }else {
        if(e?.uncertain&&r.trigger_kind==="scheduled"){
          const row=this.row(r.owner,r.schedule_id);
          if(row.state==="active"&&row.revision===r.revision)this.save(row,"paused",planFor(row),null,"回执不明确，请先核对后再恢复。");
        }
        this.update(r,e?.uncertain?"uncertain":"attention",
        (sending?"报告已生成，未确认送达。":"")+errorText(error)+(e?.uncertain?" 请先核实，不会自动重做。":""));
      }
    });
  }
  private send(id:string,now:number){
    // Re-read the grant and the current audience inside the IM transaction.
    // The generation receipt was committed separately and survives a failed send.
    const acquired=this.store.runAtomicTransaction(()=>{
      const r=this.run(id);
      if(!["ready","retry_send"].includes(r.stage)||r.retry_at>now)return;
      this.db.prepare("UPDATE managed_schedule_runs SET attempts=attempts+1,stage='sending',retry_at=? WHERE run_id=?").run(now+180_000,id);
      return true;
    });
    if(!acquired)return;
    this.store.runAtomicTransaction(()=>{
      const r=this.run(id);
      if(r.stage!=="sending")return;
      const row=this.current(r,now);
      if(!row)return;
      const p=planFor(row);
      if(!p.target){
        if(p.source==="matches" && !this.validSnapshot(r,p))return;
        this.update(r,"private","已完成 · 仅本人可见");
        return;
      }
      let reason="";
      if(p.grant_until&&Date.parse(p.grant_until)<=now)reason="外发授权已过期";
      else {
        try{
          if(!row.scope||deliveryScope(this.store,row.owner,p.target,row.main)!==row.scope)reason="接收范围已变化";
        }catch{reason="接收群授权已失效";}
      }
      if(reason){
        this.save(row,row.state,{...p,target:"",grant_until:""},row.next_run_at,reason);
        this.update(r,"attention",reason+"，已停止外发，请重新确认。");
        return;
      }
      if(!r.external)invalid("缺少批准范围内的群报告，已停止发送。");
      checkSnapshot(this.store,row.owner,p,r.fingerprint_after,r.since_ms,r.until_ms);
      const receipt=deliverSchedule(this.store,row.owner,p.target,row.main,r.external,id);
      this.db.prepare("UPDATE managed_schedule_runs SET receipt=? WHERE run_id=?").run(receipt,id);
      this.db.prepare("UPDATE platform_bot_schedule_runs SET created_message_id=? WHERE run_id=?").run(receipt,id);
      this.update(r,"sent","已完成 · 已发送至群聊");
    });
  }
  private async execute(id:string,now:number){
    try{
      const run=this.run(id);
      if(["ready","retry_send"].includes(run.stage)){this.send(id,now);return;}
      // Persist the attempt before checking the source. An offline device can
      // fail this check before any read, and must count toward the retry cap.
      const claimed=this.store.runAtomicTransaction(()=>this.db.prepare(
        `UPDATE managed_schedule_runs SET attempts=attempts+1,stage='reading',retry_at=?
          WHERE run_id=? AND stage IN ('queued','retry_read') AND retry_at<=?`
      ).run(now+180_000,id,now).changes);
      if(!claimed)return;
      const row=this.store.runAtomicTransaction(()=>{
        const r=this.run(id);
        return r.stage==="reading"?this.current(r,now):null;
      });
      if(!row)return;
      const p=planFor(row);
      const trial=run.trigger_kind==="test_run";
      const since=!trial&&row.cursor?row.cursor:now-(p.cadence_kind==="weekly"?7:p.cadence_kind==="weekdays"?3:1)*86400_000;
      const started=Date.now();
      const input=await readScheduleSource(this.store,row.owner,p,since,now);
      const clock=()=>now+Math.max(0,Date.now()-started);
      const proceed=this.store.runAtomicTransaction(()=>{
        const r=this.run(id);
        if(r.stage!=="reading"||!this.current(r,clock()))return false;
        if(!input.lines.length||(!trial&&row.last_fingerprint===input.fingerprint)){
          this.update(r,"empty","无新内容");
          if(!trial)this.db.prepare("UPDATE managed_schedules SET cursor=? WHERE schedule_id=?").run(now,row.schedule_id);
          return false;
        }
        // A source may change while the read yields. Reject obsolete private
        // text before giving it to any model, even for an owner-only preview.
        if(!this.validSnapshot(r,p,input.fingerprint,since,now))return false;
        this.quota(row.owner);
        this.db.prepare("UPDATE managed_schedule_runs SET stage='generating',retry_at=? WHERE run_id=?").run(now+180_000,id);
        return true;
      });
      if(!proceed)return;
      // A crash after starting a metered operation leaves an uncertain receipt.
      // Only explicit, pre-execution failures may be retried.
      const current=(transfer=false)=>{
        const latest=this.run(id);
        if(latest.stage!=="generating"||!this.current(latest,clock()))return false;
        // A device may not claim the queued prompt until long after enqueue.
        // Recheck its source at transfer boundaries, outside the polling loop.
        if(transfer)checkSnapshot(this.store,row.owner,p,input.fingerprint,since,now);
        return true;
      };
      const output=await generateSchedule(this.store,row.owner,p,input.lines,id,this.driver,current);
      this.store.runAtomicTransaction(()=>{
        const r=this.run(id);
        if(r.stage!=="generating"||!this.current(r,clock()))return;
        if(!this.validSnapshot(r,p,input.fingerprint,since,now))return;
        this.db.prepare(`UPDATE managed_schedule_runs SET result=?,external=?,executor=?,suggestion=?,facts=?,since_ms=?,until_ms=?,attempts=0 WHERE run_id=?`)
          .run(output.result,trial||!planFor(this.row(row.owner,row.schedule_id)).target?"":output.external,output.executor,input.suggest??"",input.lines.length,since,now,id);
        this.db.prepare("UPDATE platform_bot_schedule_runs SET tokens_used=?,fingerprint_before=?,fingerprint_after=? WHERE run_id=?")
          .run(output.tokens,row.last_fingerprint,input.fingerprint,id);
        if(trial){
          this.db.prepare("UPDATE platform_bot_schedules SET dry_run_passed=1 WHERE schedule_id=?").run(row.schedule_id);
          this.update(r,"preview","仅本人试跑");
        }else{
          this.db.prepare("UPDATE managed_schedules SET cursor=? WHERE schedule_id=?").run(now,row.schedule_id);
          this.db.prepare("UPDATE platform_bot_schedules SET last_fingerprint=?,last_run_at=? WHERE schedule_id=?")
            .run(input.fingerprint,new Date(now).toISOString(),row.schedule_id);
          this.update(r,"ready","已生成，等待投递");
        }
      });
      if(!trial)this.send(id,clock());
    }catch(error){
      if(this.db.prepare("SELECT 1 FROM managed_schedule_runs WHERE run_id=?").get(id))this.failure(id,error,now);
    }
  }
  stopRunning(owner?:string){
    this.store.runAtomicTransaction(()=>{
      const active=this.db.prepare(runs+` WHERE r.stage IN ('queued','reading','generating','ready','sending','retry_read','retry_send')
        AND (? IS NULL OR r.owner=?)`).all(owner??null,owner??null) as unknown as Run[];
      for(const r of active)this.update(r,"skipped","已紧急停止，未继续执行");
    });
  }
  async tick(now=Date.now()){
    const iso=new Date(now).toISOString();
    const ids=this.store.runAtomicTransaction(()=>{
      for(const r of this.db.prepare(runs+" WHERE r.stage IN ('generating','reading','sending') AND r.retry_at<=?")
        .all(now) as unknown as Run[]){
        if(r.trigger_kind==="scheduled"&&r.stage==="reading"&&r.attempts<3)this.update(r,"retry_read","资料读取中断，正在重试");
        else if(r.stage==="sending")this.update(r,"retry_send","正在核对投递记录");
        else this.failure(r.run_id,Object.assign(new Error("执行中断，请核对回执和费用。"),{uncertain:true}),now);
      }
      const consumed=(id:string,slot:string)=>this.db.prepare(
        "SELECT 1 FROM managed_schedule_runs WHERE schedule_id=? AND identity=?").get(id,slot);
      for(const row of this.db.prepare(joined+" WHERE m.state IN ('active','paused')").all() as unknown as Row[]){
        const p=planFor(row);
        if(p.end_at&&p.end_at<=iso){
          this.save(row,"ended",p,null);
          if(row.next_run_at&&row.next_run_at<=iso&&!consumed(row.schedule_id,row.next_run_at)){
            const id=this.claim(row,row.next_run_at,row.next_run_at);
            this.update(this.run(id),"skipped","任务已到期，跳过本期");
          }
          continue;
        }
        if(!row.next_run_at||row.next_run_at>iso||row.state!=="active")continue;
        let slot=row.next_run_at;
        // Collapse old periods without ever running their work. Bound the
        // scan even for a device that has been offline for years.
        for(let n=0;n<32;n++){
          const following=next(p,Date.parse(slot));
          if(consumed(row.schedule_id,slot)){slot=following;if(slot>iso)break;continue;}
          const id=this.claim(row,slot,slot);
          if(following>iso){slot=following;break;}
          this.update(this.run(id),"skipped","已错过整期，仅补做仍有效的最近一期");
          slot=following;
        }
        this.db.prepare("UPDATE platform_bot_schedules SET next_run_at=? WHERE schedule_id=?").run(slot,row.schedule_id);
      }
      return this.db.prepare(`SELECT run_id FROM managed_schedule_runs WHERE identity NOT LIKE 'trial:%' AND stage IN ('queued','retry_read','ready','retry_send')
        AND retry_at<=? ORDER BY slot LIMIT 25`).all(now).map(r=>String(r["run_id"]));
    });
    await Promise.all(ids.map(async id=>{await this.execute(id,now);this.notify();}));
    this.notify();
    return ids.length;
  }
}
