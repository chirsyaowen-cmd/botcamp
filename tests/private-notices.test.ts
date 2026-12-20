import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {newTiming} from "../packages/contracts/src/index.js";
import {upcomingBrief} from "../services/api/src/botrank/opportunity-notice.js";
import type {RankView} from "../packages/contracts/src/index.js";
import {BotCampApiGateway,type PlatformMessageView} from "../services/api/src/index.js";
import {classify,deadline,wallTime} from "../services/api/src/notice-time.js";

let gateway:BotCampApiGateway;
let root:string;
afterEach(()=>{
  gateway?.close();
  vi.useRealTimers();
  if(root)rmSync(root,{recursive:true,force:true});
});
function setup(){
  root=mkdtempSync(join(tmpdir(),"personal-"));
  vi.useFakeTimers({toFake:["Date"]});
  const at=(hour:string,day=10)=>Date.parse("2026-06-"+day+"T"+hour+":00+08:00");
  vi.setSystemTime(at("08:00"));
  const start=()=>{
    gateway=new BotCampApiGateway({platformDbPath:join(root,"account.sqlite"),autoSeedPlatform:false,
      allowDevImpersonation:false,defaultBrowserPrincipalId:null});
    gateway.platformStore.inbox.enable();
  };
  start();
  const store=gateway.platformStore;
  const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Pass!Example891"});
  const a=user("notice_a"),b=user("notice_b");
  const owner=a.actor.actor_id,other=b.actor.actor_id;
  for(const id of [owner,other])store.notices.settings(id,{timezone:"Asia/Shanghai"});
  const {room}=store.inboxAction(other,{action:"create",title:"team",members:[owner],client_thread_id:"team"}) as {room:string};
  store.inboxAction(owner,{action:"agree",thread_id:room});
  const dm=store.createOrGetDirectThread(owner,"doc_helper").thread.thread_id;
  const send=(body:string,id:string,threadId=room,senderActorId=owner,replyToMessageId?:string)=>
    gateway.platformStore.sendMessage({body,threadId,senderActorId,clientMessageId:id,replyToMessageId:replyToMessageId??null}).message;
  const messages=(threadId=dm,viewerActorId=owner)=>gateway.platformStore.listThreadMessages({threadId,viewerActorId}).messages;
  const notices=()=>messages().filter(m=>m.message_id.startsWith("msg_notice_"));
  const tick=async(hour:string,day=10)=>{vi.setSystemTime(at(hour,day));await gateway.tickDueBotSchedules(Date.now());};
  const api=async(path:string,body?:unknown,token=a.session_token)=>gateway.dispatch({method:body?"POST":"GET",path:"/v1/platform/"+path,
    headers:{authorization:"Bearer "+token,"content-type":"application/json"},...(body?{body}:{})});
  return {start,send,notices,messages,tick,owner,other,dm,room,api,b};
}

it("sends one private daily digest and independent reminders, rechecks access on replay",async()=>{
  const {start,send,notices,messages,tick,owner,other,dm,room,api,b}=setup();
  send("我今天上午10点和设计师开会","meeting");
  send("我今天上午10点和设计师开会","meeting");
  send("今天之内把宣传片脚本发给陈默","script");
  send("如果我今天10点开会","maybe");
  send("陈默说我今天10点开会","someone");
  send("我今天10点提交其他报告","peer",room,other);
  send("进展：已经画好两版名片","update",room,other);
  send("进展：已经画好两版名片","update",room,other);
  await tick("08:59");
  expect(notices()).toHaveLength(0);
  await tick("09:00");
  expect(notices().map(m=>m.notice?.links.length)).toEqual([1]);
  await tick("09:44");
  expect(notices()).toHaveLength(1);
  await tick("09:45");
  const meeting=notices()[1];
  if(!meeting)throw Error("missing meeting");
  expect(meeting.body).toContain("10:00");
  expect(meeting.created_at).toBe("2026-06-10T01:45:00.000Z");
  expect(meeting.sender.actor_id).toBe("act_bot_doc_writer");
  expect((await api("im/threads/"+dm+"/messages",undefined,b.session_token)).status).toBe(403);
  expect(gateway.platformStore.getMessageByIdForViewer(meeting.message_id,other)).toBeNull();
  expect(messages(room).filter(m=>m.message_kind!=="system")).toHaveLength(6);
  gateway.close();start();
  await tick("09:46");
  expect(notices()).toHaveLength(2);
  await tick("23:44");
  expect(notices().at(-1)?.body).toContain("已经发了吗");
  const body={body:"已经发了",main_agent:true,client_message_id:"done"};
  for(let i=0;i<2;i++)expect((await api("im/threads/"+dm+"/messages",body)).status).toBeLessThan(300);
  expect(notices().at(-1)?.body).toBe("已完成");
  await tick("09:01",11);
  expect(notices()).toHaveLength(3);
  gateway.platformStore.removeMemberFromThread({actorId:other,threadId:room,targetHandleOrActorId:owner});
  const result=await api("im/threads/"+dm+"/messages");
  expect(JSON.stringify(result.body)).not.toMatch(/设计师|名片|陈默/);
});

it("changes only the referenced commitment, skips expired, cancelled, completed and revoked items",async()=>{
  const {send,tick,notices,dm,room,other,owner}=setup();
  const first=send("我今天10点开会","one");
  send("改到明天","two",room,owner,first.message_id);
  const cancelled=send("我今天10:00前提交材料","three");
  send("取消了","four",room,owner,cancelled.message_id);
  const done=send("我今天10点前发给你","five");
  send("已经发了","six",room,owner,done.message_id);
  send("我今天9点开会","lost");
  await tick("09:45");
  expect(notices()).toHaveLength(0);
  await tick("09:45",11);
  expect(notices()).toHaveLength(1);
  send("改到明天","move",dm);
  await tick("09:46",11);
  expect(notices()[0]?.body).toBe("已改期");
  await tick("09:45",12);
  expect(notices()).toHaveLength(2);
  send("取消了","cancel",dm);
  send("我明天10点开会","revoke");
  gateway.platformStore.removeMemberFromThread({actorId:other,threadId:room,targetHandleOrActorId:owner});
  await tick("09:45",13);
  expect(notices()).toHaveLength(2);
});

it("rolls back a failed delivery and retries in the configured local window",async()=>{
  const {api,send,notices,tick,dm}=setup();
  expect((await api("im/notice-settings",{lead_minutes:0})).status).toBe(400);
  expect((await api("im/notice-settings",{timezone:"UTC",lead_minutes:30,brief_time:"01:10"})).status).toBe(200);
  send("我今天2点前提交报告","test");
  send("进展：更新了目录","progress");
  await tick("09:09");
  expect(notices()).toHaveLength(0);
  await tick("09:10");
  expect(notices()[0]?.notice?.time).toBe("01:10");
  const db=gateway.platformStore.getDatabaseHandle();
  db.exec("CREATE TRIGGER fail_delivery BEFORE INSERT ON im_messages WHEN NEW.message_id LIKE 'msg_notice_%' BEGIN SELECT RAISE(ABORT,'failed'); END;");
  await expect(tick("09:30")).rejects.toThrow("failed");
  db.exec("DROP TRIGGER fail_delivery");
  await tick("09:31");
  await tick("09:31");
  const history=(await api("im/threads/"+dm+"/messages")).body as {messages:PlatformMessageView[]};
  expect(history.messages.filter(m=>m.notice)).toHaveLength(2);
  expect(notices()[1]?.notice?.time).toBe("01:31");
});

it("uses calendar days and rejects non-commitments and DST gaps",()=>{
  const zone="America/New_York";
  const now=Date.parse("2026-03-07T20:00:00Z");
  expect(deadline("明天02:30",now,zone)).toBeUndefined();
  expect(wallTime(deadline("明天10:00",now,zone)??0,zone)).toEqual({day:"2026-03-08",time:"10:00"});
  expect(classify("周五前把宣传片脚本发给你",now,zone)?.kind).toBe("promise");
  expect(classify("今天上午10点和设计师开会",now,zone)).toBeUndefined();
  expect(classify("明天上午10点和设计师开会",now,zone)?.kind).toBe("meeting");
  expect(classify("项目明天18:00截止",now,zone)?.kind).toBe("deadline");
  for(const s of ["今天陈默提交报告","明天他把稿子发给我","我请陈默明天发给你","他今天18点交稿","如果我明天开会","我听说明天10点开会","我明天10点开会吗？"])
    expect(classify(s,now,zone)).toBeUndefined();
});

it("combines two existing opportunities and one progress update, hiding withdrawn matches",async()=>{
  const {api,b,send,tick,notices}=setup();
  const c=gateway.platformStore.registerHumanAccount({handle:"third_person",display_name:"third",password:"Pass!Example891"});
  const text="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
  let paused="";
  for(const [alias,token] of [["tennis_one",undefined],["tennis_two",b.session_token],["tennis_three",c.session_token]] as const){
    const {draftId}=(await api("botrank",{kind:"preview",text,domain:"sport",role:"buddy"},token)).body as {draftId:string};
    expect((await api("botrank",{kind:"publish",draftId,summary:text,alias,disclosed:[],confirmed:true},token)).status).toBe(200);
    if(token===b.session_token)paused=draftId;
  }
  for(let n=0;n<2;n++)expect((await api("botrank",{kind:"list"})).status).toBe(200);
  send("工作进展：名片已更新","work");
  await tick("09:00");
  expect(notices()).toHaveLength(1);
  expect(notices()[0]?.notice?.links).toHaveLength(3);
  expect((await api("botrank",{kind:"pause",intentId:paused,confirmed:true},b.session_token)).status).toBe(200);
  expect(notices()[0]?.notice?.links).toHaveLength(2);
  await tick("09:00",11);
  expect(notices()).toHaveLength(1);
});

it("rechecks each queued match on restart and never backfills a withheld direction after restoration",async()=>{
  const {api,b,tick,notices,start,owner}=setup();
  const c=gateway.platformStore.registerHumanAccount({handle:"notice_c",display_name:"artist",password:randomUUID()});
  const rank=async(body:unknown,token?:string)=>{
    const response=await api("botrank",body,token);
    expect(response.status,JSON.stringify(response.body)).toBe(200);
    return response.body as RankView;
  };
  const matches=async(text:string)=>{
    let intentId:string|undefined;
    for(const [alias,token] of [["producer",undefined],["editor",b.session_token],["artist",c.session_token]] as const){
      const {draftId}=await rank({kind:"preview",text,domain:"custom",role:"buddy"},token);
      await rank({kind:"publish",draftId,summary:text,alias,disclosed:[],confirmed:true},token);
      if(!token)intentId=draftId;
    }
    const {cards}=await rank({kind:"list",intentId});
    expect(cards.map(c=>c.alias).sort()).toEqual(["artist","editor"]);
    return cards;
  };
  const video=await matches("一起拍视频");
  const community=await matches("交流社区运营");
  const target=video.find(c=>c.alias==="editor");
  const queue=()=>gateway.platformStore.getDatabaseHandle().prepare(
    "SELECT source,state FROM im_notice_items WHERE owner=? AND kind='match'").all(owner);
  expect(queue()).toHaveLength(4);
  await tick("08:15");
  const {feedbackReceipt}=await rank({kind:"feedbackSet",scope:"direction",
    recommendationId:target?.recommendationId,requestId:"owner-direction"});
  gateway.close();start();
  await tick("08:30");
  await rank({kind:"feedbackRestore",id:feedbackReceipt?.id,requestId:"restore-direction"});
  await tick("09:00");
  expect(notices()).toHaveLength(1);
  const wanted=[...community,...video.filter(c=>c!==target)].map(c=>c.matchId).sort();
  expect(notices()[0]?.notice?.links.map(l=>l.match_id).sort()).toEqual(wanted);
  expect(queue()).toContainEqual({source:"match:"+target?.matchId,state:"unavailable"});
  await rank({kind:"feedbackSet",scope:"person",recommendationId:target?.recommendationId,requestId:"person-after-delivery"});
  expect(notices()[0]?.notice?.links.map(l=>l.match_id).sort()).toEqual(wanted);
  await tick("09:00",11);
  expect(notices()).toHaveLength(1);
});

it("updates an edited appointment without reviving a finished one and keeps peers private",async()=>{
  const {send,room,owner,other,notices,tick,api,b}=setup();
  const source=send("我今天10点开会","edit");
  await tick("08:30");
  gateway.platformStore.editMessage({messageId:source.message_id,actorId:owner,body:"我今天11点开会"});
  send("我今天10点开会","peer",room,other);
  await tick("09:45");
  expect(notices()).toHaveLength(0);
  await tick("10:45");
  expect(notices()[0]?.body).toContain("11:00");
  expect((await api("im/notice-settings",undefined,"invalid")).status).toBe(401);
  await api("im/notice-settings",{lead_minutes:45},b.session_token);
  expect((await api("im/notice-settings")).body).toMatchObject({lead_minutes:15});
});

it("drops a stale queue entry when the scheduler sleeps through the entire pause",async()=>{
  const {api,b,tick,notices}=setup();
  const text="一起拍视频";
  for(const [alias,token] of [["maker_a",undefined],["maker_b",b.session_token]] as const){
    const {draftId}=(await api("botrank",{kind:"preview",text,domain:"custom",role:"buddy"},token)).body as RankView;
    expect((await api("botrank",{kind:"publish",draftId,summary:text,alias,disclosed:[],confirmed:true},token)).status).toBe(200);
  }
  const list=async()=>((await api("botrank",{kind:"list"})).body as RankView).cards;
  const [card]=await list();
  expect((await api("botrank",{
    kind:"feedbackSet",scope:"pause",recommendationId:card?.recommendationId,requestId:"pause-before-sleep",
  })).status).toBe(200);
  await tick("09:00",17);
  expect(notices()).toHaveLength(0);
  expect(await list()).toMatchObject([{matchId:card?.matchId}]);
});

it("accepts the same private turn through the shared agent route and never creates work",async()=>{
  const {api,tick,notices,owner}=setup();
  const main_id=gateway.platformStore.projectReviews.main(owner)?.actor_id;
  const turn=(body:string)=>api("im/main-agent/turn",{main_id,body,client_message_id:body==="已经发了"?"done":"promise"});
  expect((await turn("我今天10点前把脚本发给陈默")).status).toBe(200);
  await tick("09:45");
  expect(notices()[0]?.body).toContain("已经发了吗");
  expect((await turn("已经发了")).status).toBe(200);
  expect(notices()[0]?.body).toBe("已完成");
  expect(gateway.platformStore.getDatabaseHandle().prepare("SELECT * FROM workspace_tasks").all()).toHaveLength(0);
});

it("plans the next available local digest across one-day exceptions, DST gaps and delivered dates",()=>{
  const policy=newTiming("America/New_York");
  policy.brief=9*60;
  policy.once={day:"2026-03-08",minute:150};
  const now=Date.parse("2026-03-07T20:00:00Z");
  expect(upcomingBrief(policy,now,()=>false)).toBe(Date.parse("2026-03-08T07:00:00Z"));
  expect(upcomingBrief(policy,now,day=>day==="2026-03-08")).toBe(Date.parse("2026-03-09T13:00:00Z"));
  policy.once={day:"2026-03-07",minute:16*60};
  expect(upcomingBrief(policy,now,()=>false)).toBe(Date.parse("2026-03-07T21:00:00Z"));
  expect(upcomingBrief(policy,now,day=>day==="2026-03-07")).toBe(Date.parse("2026-03-08T13:00:00Z"));
});
