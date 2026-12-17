import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { BotRankIndex } from "../services/api/src/botrank/retrieval.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { readScheduleSource } from "../services/api/src/schedule-source.js";
import { selectedCandidate } from "../services/api/src/botrank/search-context.js";
import { introductionPause } from "../services/api/src/privacy-group.js";

const day=86_400_000, hour=3_600_000;
const epoch=Date.parse("2026-06-10T08:00:00+08:00");
let gateway:BotCampApiGateway;
let root:string;
afterEach(()=>{
  gateway?.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  if(root)rmSync(root,{recursive:true,force:true});
});

function fixture(){
  vi.useFakeTimers({toFake:["Date","setInterval","clearInterval"]});
  vi.setSystemTime(epoch);
  root=mkdtempSync(join(tmpdir(),"br-check-"));
  const open=()=>{
    gateway=new BotCampApiGateway({platformDbPath:join(root,"a.sqlite"),autoSeedPlatform:false,
      allowDevImpersonation:false,cleanWorkspaceBootstrap:true});
    gateway.platformStore.inbox.enable();
  };
  open();
  const restart=()=>{gateway.close();open();};
  const store=()=>gateway.platformStore;
  const db=()=>store().getDatabaseHandle();
  const tick=async(elapsed:number)=>{
    vi.setSystemTime(epoch+elapsed);
    await gateway.tickDueBotSchedules(Date.now());
  };
  function user(handle:string){
    const {actor}=store().registerHumanAccount({handle,display_name:handle,password:randomUUID()+"Aa!"});
    const id=actor.actor_id;
    const config=(input:Record<string,unknown>)=>store().notices.settings(id,input);
    config({timezone:"Asia/Shanghai",lead_minutes:60,brief_time:"09:00"});
    const dm=store().createOrGetDirectThread(id,"doc_helper").thread.thread_id;
    const messages=()=>store().listThreadMessages({threadId:dm,viewerActorId:id}).messages
      .filter(m=>m.message_id.startsWith("msg_notice_"));
    const send=(body:object)=>botRankFor(store()).request(id,body);
    async function publish(summary:string,window:object,skill="alpha",supply=false,extra:object={}) {
      const details=supply ? {role:"supply",fields:{skill}} :
        {role:"demand",constraints:[{op:"eq",field:"skill",value:skill}]};
      const {draftId}=await send({kind:"preview",text:summary,domain:"custom",...details});
      const {intentId}=await send({kind:"publish",draftId,alias:handle,summary,disclosed:[],confirmed:true,...window,...extra});
      if(!intentId)throw Error("Not published");
      return intentId;
    }
    const status=async(intentId:string)=>(await send({kind:"search",op:"status",intentId})).searchStatus;
    return {id,config,dm,messages,send,publish,status};
  }
  const a=user("search_a"),b=user("search_b"),c=user("search_c");
  return {a,b,c,store,db,restart,tick};
}

it("schedules a deadline without matches, rechecks the version and never resumes an expired pause",async()=>{
  const {a,b,store,restart,tick}=fixture();
  const intentId=await a.publish("寻找摄影师，周六上午十点拍摄",{expiresAt:epoch+2*hour});
  const partner=await a.publish("长期寻找技术合伙人",{longTerm:true},"beta");
  await tick(hour-1);
  expect(a.messages()).toHaveLength(0);
  await tick(hour);
  const first=a.messages()[0];
  expect(first?.notice).toMatchObject({kind:"search",actionable:false,
    links:[{search:"deadline",intent_id:intentId,revision:1,expires_at:epoch+2*hour}]});
  expect(store().getMessageByIdForViewer(first?.message_id??"",b.id)).toBeNull();
  const revise={kind:"search",op:"time",intentId,confirmed:true,revision:1,expiresAt:epoch+5*hour};
  await a.send(revise);
  await expect(a.send(revise)).rejects.toMatchObject({httpStatus:409});
  expect(a.messages()[0]?.notice).toBeUndefined();
  restart();
  a.config({timezone:"America/Los_Angeles"});
  await tick(2*hour);
  expect(a.messages()).toHaveLength(1);
  await tick(4*hour);
  const updated=a.messages()[1];
  expect(updated?.notice).toMatchObject({date:"2026-06-09",time:"21:00",links:[{revision:2,expires_at:epoch+5*hour}]});
  await a.send({kind:"search",op:"keep",intentId,revision:2,confirmed:true});
  await tick(4*hour+10_000);
  expect(a.messages()).toHaveLength(2);
  expect(a.messages()[1]?.notice).toBeUndefined();
  await a.send({kind:"pause",intentId,revision:3,confirmed:true});
  await tick(5*hour);
  await expect(a.send({kind:"resume",intentId,revision:4,confirmed:true})).rejects.toThrow();
  expect(await a.status(intentId)).toMatchObject({status:"ended",endReason:"expired"});
  expect(await a.status(partner)).toMatchObject({status:"matching",longTerm:true});
  expect(b.messages()).toEqual([]);
});

it("reviews distinct long searches in one digest, defers a recent reply, and keeps matching past day 90",async()=>{
  const {a,b,store,restart,tick}=fixture();
  const first=await a.publish("长期寻找技术合伙人",{longTerm:true});
  const second=await a.publish("长期寻找市场合伙人",{longTerm:true},"beta");
  const third=await a.publish("长期寻找项目合伙人",{longTerm:true},"third");
  const old=await a.publish("旧需求",{},"legacy");
  await tick(27*day);
  store().sendMessage({threadId:a.dm,senderActorId:a.id,clientMessageId:randomUUID(),
    body:"技术合伙人还在找",mainAgentTurn:true});
  await tick(28*day+hour);
  const brief=a.messages()[0];
  expect(brief?.notice?.kind).toBe("brief");
  expect(brief?.notice?.links.map(l=>l.intent_id).sort()).toEqual([second,third].sort());
  expect(brief?.notice?.links.every(l=>l.search==="review")).toBe(true);
  restart();
  await tick(28*day+2*hour);
  await tick(30*day+hour);
  expect(a.messages()).toHaveLength(1);
  expect(await a.status(old)).toMatchObject({status:"ended",endReason:"expired"});
  await tick(91*day);
  expect(await a.status(first)).toMatchObject({status:"matching",longTerm:true});
  await b.publish("技术合伙人可合作",{longTerm:true},"alpha",true);
  await tick(91*day+hour);
  const links=a.messages().at(-1)?.notice?.links??[];
  expect(links.some(l=>l.intent_id===first && l.search==="review")).toBe(true);
  expect(links.filter(l=>l.match_id).map(l=>l.intent_id)).toEqual([first]);
});

it("discovers both sides offline without exposures or questions; missed work is repaired once and respects feedback",async()=>{
  const {a,b,c,db,store,tick,restart}=fixture();
  const intentId=await a.publish("项目甲",{longTerm:true},"alpha");
  const paused=await a.publish("项目乙",{longTerm:true},"beta");
  await a.send({kind:"pause",intentId:paused,revision:1,confirmed:true});
  introductionPause(store(),a.id,{op:"pauseIntroductions",revision:0,confirmed:true});
  await tick(1_000);
  await b.publish("候选人一",{longTerm:true},"alpha",true);
  await c.publish("候选人二",{longTerm:true},"beta",true);
  const count=(name:string)=>Number(db().prepare("SELECT COUNT(*) AS n FROM "+name).get()?.n);
  const sideEffects=()=>["botrank_recommendations","br_questions","br_prechats","botrank_events"].map(count);
  const entries=(owner:string)=>db().prepare("SELECT * FROM im_notice_items WHERE owner=? AND kind='match'").all(owner);
  const before=sideEffects();
  await tick(20_000);
  expect(entries(a.id)).toMatchObject([{version:intentId}]);
  expect(entries(b.id)).toHaveLength(1);
  expect(entries(c.id)).toHaveLength(0);
  expect(sideEffects()).toEqual(before);
  await tick(hour);
  expect(a.messages()[0]?.notice?.links).toHaveLength(1);
  await a.send({kind:"resume",intentId:paused,revision:2,confirmed:true});
  const lost=vi.spyOn(BotRankIndex.prototype,"search").mockReturnValue([]);
  await tick(2*hour);
  lost.mockRestore();
  await tick(3*hour);
  expect(entries(a.id)).toHaveLength(1);
  restart();
  await tick(day+hour);
  await tick(day+hour);
  expect(entries(a.id)).toHaveLength(2);
  expect(a.messages()).toHaveLength(2);
  expect(a.messages()[1]?.notice?.links).toMatchObject([{intent_id:paused}]);
  const card=(await a.send({kind:"list",intentId})).cards[0];
  if(!card)throw Error("missing card");
  await a.send({kind:"feedback",feedback:"mismatch",recommendationId:card.recommendationId});
  expect(a.messages()[0]?.notice).toBeUndefined();
  await tick(2*day+hour);
  expect(a.messages()).toHaveLength(2);
  expect((await a.send({kind:"list",intentId})).cards).toEqual([]);
});

it("scans confirmed searches beyond the first page and rolls back a failed digest",async()=>{
  const {a,b,db,tick}=fixture();
  const first=await a.publish("最早确认的项目",{longTerm:true},"old");
  for(let i=0;i<102;i++)await a.publish("项目"+i,{longTerm:true},"later"+i);
  await b.publish("新加入的伙伴",{longTerm:true},"old",true);
  await tick(5_000);
  expect(db().prepare(`SELECT count(*) AS n FROM br_search_queue WHERE checked>=0`).get()?.n).toBe(104);
  db().exec(`CREATE TRIGGER reject_digest BEFORE INSERT ON im_messages
    WHEN NEW.message_id LIKE 'msg_notice_%' BEGIN SELECT RAISE(ABORT,'failed'); END;`);
  await expect(tick(hour)).rejects.toThrow();
  expect(a.messages()).toHaveLength(0);
  db().exec("DROP TRIGGER reject_digest");
  await tick(hour+5_000);
  expect(a.messages()[0]?.notice?.links).toMatchObject([{intent_id:first}]);
  expect(a.messages()).toHaveLength(1);
});

it("keeps a single opportunity across edits and does not reset human feedback",async()=>{
  const {a,b,tick}=fixture();
  const intentId=await a.publish("在找伙伴",{longTerm:true});
  let listing=await b.publish("可以参与",{longTerm:true},"alpha",true);
  async function revise(summary:string) {
    const {draftId}=await b.send({kind:"preview",text:summary,domain:"custom",role:"supply",
      fields:{skill:"alpha"},previousId:listing});
    const edited=await b.send({kind:"publish",draftId,summary,alias:"search_b",disclosed:[],
      previousSearchRevision:1,longTerm:true,confirmed:true});
    if(!edited.intentId)throw Error("Missing edited listing");
    listing=edited.intentId;
  }
  await tick(15_000);
  await revise("周六可以参与");
  await tick(45_000);
  await tick(hour);
  const digest=a.messages()[0]?.notice;
  expect(digest?.links).toMatchObject([{label:expect.stringContaining("周六可以参与")}]);
  await revise("周日可以参与");
  await tick(day+hour);
  expect(a.messages()).toHaveLength(1);
  const card=(await a.send({kind:"list",intentId})).cards[0];
  if(!card)throw Error("missing card");
  await a.send({kind:"feedback",feedback:"mismatch",recommendationId:card.recommendationId});
  await revise("下周可以参与");
  await tick(2*day+hour);
  expect(a.messages()).toHaveLength(1);
  expect((await a.send({kind:"list",intentId})).cards).toEqual([]);
});

it("rechecks feedback for edited and legacy match sources without reviving a withheld digest",async()=>{
  const {a,b,c,tick,store,db,restart}=fixture();
  const prior=await b.publish("一起拍视频",{longTerm:true},"alpha",true);
  const summary="周六一起拍视频";
  const {draftId}=await b.send({kind:"preview",text:summary,domain:"custom",role:"supply",
    fields:{skill:"alpha"},previousId:prior});
  await b.send({kind:"publish",draftId,summary,alias:"search_b",disclosed:[],
    previousSearchRevision:1,longTerm:true,confirmed:true});
  await c.publish("周日一起拍视频",{longTerm:true},"alpha",true);
  const intentId=await a.publish("一起拍视频",{longTerm:true});
  await tick(15_000);
  const cards=(await a.send({kind:"list",intentId})).cards;
  const changed=cards.find(card=>card.alias==="search_b");
  const legacy=cards.find(card=>card.alias==="search_c");
  if(!changed || !legacy)throw Error("Missing candidate");
  const queue=()=>db().prepare("SELECT source,room,state FROM im_notice_items WHERE owner=? AND kind='match'").all(a.id);
  const revised=queue().find(item=>item.room===changed.matchId);
  expect(revised?.source).not.toBe("match:"+changed.matchId);
  expect(db().prepare("SELECT id FROM br_matches WHERE id=?").get(String(revised?.source).slice(6))).toBeUndefined();
  db().prepare("UPDATE im_notice_items SET room='' WHERE source=? AND owner=?").run("match:"+legacy.matchId,a.id);
  const report=async()=> (await readScheduleSource(store(),a.id,{
    title:"合作机会",instruction:"整理合作机会",source:"matches",source_id:"",target:"",purpose:"report",
    cadence_kind:"daily",weekday:null,run_time_local:"09:00",timezone:"Asia/Shanghai",bot_handle:"doc_helper",
    end_at:"",grant_until:"",
  },epoch-1,Date.now())).lines;
  expect((await report()).sort()).toEqual(["search_b · 周六一起拍视频","search_c · 周日一起拍视频"]);
  const {feedbackReceipt}=await a.send({kind:"feedbackSet",scope:"direction",
    recommendationId:changed.recommendationId,requestId:randomUUID()});
  restart();
  await tick(20_000);
  expect(()=>selectedCandidate(store(),a.id,intentId,changed.matchId)).toThrow();
  expect(await report()).toEqual(["search_c · 周日一起拍视频"]);
  await a.send({kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:randomUUID()});
  await tick(hour);
  expect(a.messages()[0]?.notice?.links).toMatchObject([{match_id:legacy.matchId}]);
  expect(selectedCandidate(store(),a.id,intentId,changed.matchId).owner).toBe(b.id);
  await tick(day+hour);
  expect(a.messages()).toHaveLength(1);
  expect(queue()).toContainEqual({source:revised?.source,room:changed.matchId,state:"unavailable"});
  expect(await report()).toEqual(["search_c · 周日一起拍视频"]);
});

it("delivers a watched condition change and search deadline separately without repeating the opportunity",async()=>{
  const {a,b,c,tick,store,restart}=fixture();
  const expiry=2*hour+120_000;
  const intentId=await a.publish("周六剪宣传片",{expiresAt:epoch+expiry});
  const previousId=await b.publish("可以剪宣传片，周六有空",{longTerm:true},"alpha",true);
  await tick(hour);
  const matchId=a.messages()[0]?.notice?.links[0]?.match_id;
  if(!matchId)throw Error("Missing digest opportunity");
  const evidence=await a.send({kind:"evidence",matchId});
  expect(evidence.evidence).toMatchObject({status:"available",favorite:false,delegated:false});
  await a.send({kind:"favorite",matchId,enabled:true,confirmed:true});
  await tick(hour+60_000);
  const summary="可以剪宣传片，周六没空";
  const {draftId}=await b.send({kind:"preview",text:summary,domain:"custom",role:"supply",
    fields:{skill:"alpha"},previousId});
  await b.send({kind:"publish",draftId,summary,alias:"search_b",disclosed:[],
    previousSearchRevision:1,longTerm:true,confirmed:true});
  restart();
  await tick(expiry-hour);
  await tick(expiry-hour+5_000);
  const notices=a.messages();
  expect(notices).toHaveLength(3);
  const changed=notices.find(m=>m.notice?.kind==="change");
  const changedId=changed?.notice?.links[0]?.match_id;
  expect(changedId).toBeTruthy();
  expect(changedId).not.toBe(matchId);
  expect(changed?.body).toContain("档期");
  expect(notices.find(m=>m.notice?.kind==="search")?.notice?.links).toMatchObject([{search:"deadline",intent_id:intentId}]);
  expect((await a.send({kind:"evidence",matchId:changedId})).evidence)
    .toMatchObject({status:"available",favorite:true,delegated:false});
  expect(store().getMessageByIdForViewer(changed?.message_id??"",c.id)).toBeNull();
  await tick(expiry);
  expect(a.messages().every(m=>!m.notice)).toBe(true);
  await tick(day+hour);
  expect(a.messages()).toHaveLength(3);
});
