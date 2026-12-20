import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { peerTopics } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { memberProfile } from "../services/api/src/member-profile.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import { botRankFor } from "../services/api/src/botrank/service.js";

let gateway:BotCampApiGateway;
let root:string;
const epoch=Date.parse("2026-06-10T08:00:00Z");
const hour=3_600_000;
const trial="把组队提示改成标记常走的路线后，回复率从 25% 提升到 53%。";
afterEach(()=>{
  gateway?.close();
  vi.useRealTimers();
  if(root)rmSync(root,{recursive:true,force:true});
});

function setup(){
  vi.useFakeTimers({toFake:["Date","setInterval","clearInterval"]});
  vi.setSystemTime(epoch);
  root=mkdtempSync(join(tmpdir(),"discovery-"));
  function open(){
    gateway=new BotCampApiGateway({platformDbPath:join(root,"account.sqlite"),autoSeedPlatform:false,
      allowDevImpersonation:false,cleanWorkspaceBootstrap:true});
    gateway.platformStore.inbox.enable();
  }
  open();
  function restart(){gateway.close();open();}
  const store=()=>gateway.platformStore;
  const db=()=>store().getDatabaseHandle();
  async function tick(elapsed:number){
    vi.setSystemTime(epoch+elapsed);
    await prechats(store()).tick();
    await gateway.tickDueBotSchedules(Date.now());
  }
  function account(handle:string){
    const {actor}=store().registerHumanAccount({handle,display_name:handle,password:randomUUID()+"Az!"});
    const owner=actor.actor_id;
    store().notices.settings(owner,{timezone:"UTC",brief_time:"09:00"});
    const dm=store().createOrGetDirectThread(owner,"doc_helper").thread.thread_id;
    const notices=()=>store().listThreadMessages({threadId:dm,viewerActorId:owner}).messages
      .filter(m=>m.message_id.startsWith("msg_notice_"));
    const send=(input:object,delegated=false)=>botRankFor(store()).request(owner,input,()=>true,delegated);
    const publish=async(fact="",urgent=false,chat=true)=>{
      const summary="我在做骑行社区，想认识做骑行社区的同行";
      const {draftId}=await send({kind:"preview",text:summary,domain:"custom",role:"buddy"});
      const {intentId,cards}=await send({kind:"publish",draftId,summary,disclosed:[],confirmed:true,
        privacy:{chat,group:false,project:"",ceiling:"",notes:"不要透露内部数据"},
        expiresAt:epoch+(urgent?0.75:96)*hour,autonomy:chat?"clarify":"none",
        ...(chat?{prechat:{topics:peerTopics,facts:fact?{experiments:fact}:{}}}:{})});
      if(!intentId)throw Error("missing listing");
      if(chat)expect(cards).toEqual([]);
      return intentId;
    };
    const chat=async()=>{
      const messages=(await send({kind:"prechat",op:"list"})).preChats;
      if(!messages?.[0])throw Error("missing conversation");
      return messages[0];
    };
    const list=async(delegated=false)=>(await send({kind:"list"},delegated)).cards;
    const queued=()=>db().prepare("SELECT state FROM im_notice_items WHERE kind='match' AND owner=?").all(owner);
    return {owner,send,publish,chat,list,notices,queued};
  }
  return {a:account("route_first"),b:account("route_second"),c:account("route_third"),store,db,tick,restart};
}

it("uses the actual authorized reply for both card and digest, then removes all projections on retraction",async()=>{
  const {a,b,c,store,db,tick,restart}=setup();
  const first=await a.publish();
  await b.publish(trial);
  const {matchId}=await a.chat();
  expect(await a.list()).toEqual([]);
  expect(await a.list(true)).toEqual([]);
  await expect(a.send({kind:"evidence",matchId})).rejects.toMatchObject({httpStatus:404});
  await tick(10_000);
  expect((await a.chat()).messages).toHaveLength(1);
  expect(a.queued()).toHaveLength(0);
  expect((await a.send({kind:"searchHistory"})).intents[0]?.candidates).toEqual([]);
  expect(db().prepare("SELECT 1 FROM botrank_recommendations WHERE intent=?").all(first)).toEqual([]);
  restart();
  await tick(40_000);
  const received=(await a.chat()).messages.find(m=>!m.mine);
  expect(received?.text).toContain(trial);
  expect(a.queued()).toEqual([{state:"open"}]);
  expect(b.queued()).toEqual([]);
  expect(a.notices()).toEqual([]);
  const card=(await a.list())[0];
  if(!card)throw Error("missing recommendation");
  expect(card.matchId).toBe(matchId);
  expect((await a.list(true))[0]?.matchId).toBe(matchId);
  const request={kind:"evidence",matchId,recommendationId:card.recommendationId};
  const {evidence}=await a.send(request);
  expect(evidence?.reason).toContain(trial);
  const source=evidence?.sources.find(x=>x.condition==="discovery");
  expect(source).toMatchObject({kind:"prechat",speaker:"agent",messageId:received?.messageId});
  const detail={...request,sourceId:source?.sourceId};
  expect((await a.send(detail,true)).evidence?.source?.text).toBe(received?.text);
  await expect(c.send(detail)).rejects.toMatchObject({httpStatus:404});
  await tick(hour);
  const notice=a.notices()[0];
  expect(notice?.notice?.links[0]?.label).toContain(trial);
  expect(notice?.notice?.kind).toBe("brief");
  expect(store().getMessageByIdForViewer(notice?.message_id??"",c.owner)).toBeNull();
  for(const table of ["im_messages","im_notice_items","botrank_recommendations","br_intro_choices"]){
    expect(JSON.stringify(db().prepare("SELECT * FROM "+table).all())).not.toContain(trial);
  }
  restart();
  await tick(25*hour);
  expect(a.notices()).toHaveLength(1);
  const retract={kind:"prechat",op:"retract",matchId,messageId:received?.messageId,
    clientId:randomUUID(),confirmed:true,version:(await b.chat()).version};
  await b.send(retract);
  await b.send(retract);
  await expect(a.send(detail)).rejects.toMatchObject({httpStatus:404});
  await expect(a.send({kind:"trace",recommendationId:card.recommendationId})).rejects.toMatchObject({httpStatus:404});
  expect(await a.list()).toEqual([]);
  expect(a.notices()[0]?.notice).toBeUndefined();
  expect(JSON.stringify(a.notices())).not.toContain(trial);
});

it.each(["", "我也在做骑行社区，愿意一起交流。", "我也在做骑行社区，愿意继续聊聊大家的经验。",
  "暂时无法提供更多信息，感谢你的关注。","我暂时不能透露具体情况，欢迎交流。",trial])(
  "keeps absent, generic or public replies out of urgent notices: %s",async fact=>{
    const {a,b,store,tick}=setup();
    memberProfile(store(),b.owner,b.owner,{revision:0,hidden:[],works:[],face:0,doing:trial});
    await a.publish("",true);
    await b.publish(fact);
    await tick(10_000);
    await tick(40_000);
    await tick(80_000);
    expect((await a.chat()).messages).toHaveLength(fact?2:1);
    for(const user of [a,b]){
      expect(await user.list()).toEqual([]);
      expect(user.queued()).toEqual([]);
      expect(user.notices()).toEqual([]);
      expect((await user.send({kind:"introductions",op:"list"})).introductions?.records).toEqual([]);
    }
  });

it("delivers a new urgent finding once and hides it when permission is lost",async()=>{
  const {a,b,c,tick,restart}=setup();
  const detail="换成用户自己标记出发地点，发现有 15 组约到了同行者。";
  await a.publish("",true);
  const id=await b.publish(detail);
  await c.publish("",false,false);
  expect(await c.list()).toHaveLength(2);
  expect((await c.send({kind:"prechat",op:"list"})).preChats).toEqual([]);
  await tick(10_000);
  expect(a.queued()).toEqual([]);
  await tick(40_000);
  await tick(70_000);
  const matchId=(await a.chat()).matchId;
  expect(a.notices()).toMatchObject([{body:expect.stringContaining(detail),notice:{kind:"match",links:[{match_id:matchId}]}}]);
  restart();
  await a.list();
  await tick(90_000);
  expect(a.notices()).toHaveLength(1);
  await b.send({kind:"prechatGrant",version:1,intentId:id,confirmed:true,autonomy:"none"});
  expect(await a.list()).toEqual([]);
  await expect(a.send({kind:"evidence",matchId},true)).rejects.toMatchObject({httpStatus:404});
  expect(a.notices()[0]?.notice).toBeUndefined();
});

it("rechecks the profile and the private skip before delivering a queued discovery",async()=>{
  const {a,b,store,tick,restart}=setup();
  await a.publish();
  await b.publish(trial);
  await tick(10_000);
  await tick(40_000);
  const card=(await a.list())[0];
  if(!card)throw Error("missing recommendation");
  memberProfile(store(),b.owner,b.owner,{revision:0,hidden:[],works:[],face:0,career:trial});
  expect(await a.list()).toEqual([]);
  await expect(a.send({kind:"evidence",matchId:card.matchId})).rejects.toMatchObject({httpStatus:404});
  memberProfile(store(),b.owner,b.owner,{revision:1,hidden:["career"],works:[],face:0,career:trial});
  expect(await a.list()).toHaveLength(1);
  await a.send({kind:"feedbackSet",scope:"opportunity",recommendationId:card.recommendationId,requestId:randomUUID()});
  restart();
  await tick(hour);
  expect(a.notices()).toEqual([]);
  expect(await a.list()).toEqual([]);
  await expect(a.send({kind:"evidence",matchId:card.matchId})).rejects.toMatchObject({httpStatus:404});
});

it("attributes a later human answer, with no delegated reads after takeover",async()=>{
  const {a,b,tick}=setup();
  await b.publish();
  await a.publish();
  await tick(10_000);
  await tick(40_000);
  expect(await a.list()).toEqual([]);
  const {matchId,version}=await b.chat();
  await b.send({kind:"prechat",op:"say",text:"陌生队员见面后无法认出同伴，最难的是确认谁是领队。",matchId,version,
    confirmed:true,clientId:randomUUID()});
  const {evidence}=await a.send({kind:"evidence",matchId});
  expect(evidence?.sources.find(s=>s.condition==="discovery")).toMatchObject({speaker:"human"});
  expect(evidence?.reason).toContain("本人");
  expect(await a.list()).toHaveLength(1);
  expect(await b.list(true)).toEqual([]);
  await tick(hour);
  expect(a.notices()).toHaveLength(1);
});

it("drops pending suggestions when a participant asks to stop the exchange",async()=>{
  const {a,b,tick}=setup();
  await a.publish();
  await b.publish(trial);
  await tick(10_000);
  await tick(40_000);
  expect(a.queued()).toEqual([{state:"open"}]);
  const {matchId,version}=await b.chat();
  await b.send({kind:"prechat",op:"say",text:"请不要再联系我。",matchId,version,
    confirmed:true,clientId:randomUUID()});
  expect(await a.list()).toEqual([]);
  expect((await a.send({kind:"introductions",op:"list"})).introductions?.records).toEqual([]);
  await tick(hour);
  expect(a.notices()).toEqual([]);
});

it.each([false,true])("keeps collaboration history private until a relevant peer reply, urgent=%s",async urgent=>{
  const {a,b,c,tick,restart,store}=setup();
  const {room}=store().inboxAction(a.owner,{action:"create",title:"Studio",members:[b.owner,c.owner],
    client_thread_id:randomUUID()}) as {room:string};
  for(const u of [b,c])store().inboxAction(u.owner,{action:"agree",thread_id:room});
  const send=(senderActorId:string,body:string)=>store().sendMessage({threadId:room,senderActorId,body});
  send(c.owner,"建议把演示放在片头。");
  send(a.owner,"我整理好了宣传片的演示流程。");
  send(b.owner,"我按你的演示流程排好了宣传片分镜，第一镜是登录。");
  expect(store().collaborationEvents.list(a.owner)).toMatchObject([{actorId:b.owner}]);
  await a.publish("",urgent);
  const listing=await b.publish(trial);
  const {matchId}=await a.chat();
  const status=()=>store().notices.reconnectStatus(a.owner,matchId);
  await tick(10_000);
  expect(status()).toBeUndefined();
  expect(a.notices()).toEqual([]);
  expect(await a.list()).toEqual([]);
  await tick(40_000);
  const reply=(await a.chat()).messages.find(m=>!m.mine);
  expect(reply?.text).toContain(trial);
  if (!urgent) {
    expect(a.notices()).toEqual([]);
    await tick(hour);
  }
  expect(a.notices()).toHaveLength(1);
  const message=a.notices()[0];
  expect(message?.notice?.kind).toBe(urgent?"match":"brief");
  const visible=urgent?message?.body:message?.notice?.links[0]?.label;
  expect(visible).toContain(trial);
  expect(visible).toContain("宣传片分镜");
  expect(status()?.state).toBe("sent");
  expect(JSON.stringify(await a.list())).not.toContain("宣传片分镜");
  expect(JSON.stringify((await b.chat()).messages)).not.toContain("宣传片分镜");
  expect(store().notices.reconnectStatus(c.owner,matchId)).toBeUndefined();
  restart();
  await tick(urgent?90_000:hour+90_000);
  expect(a.notices()).toHaveLength(1);
  if (urgent) {
    await b.send({kind:"prechatGrant",version:1,intentId:listing,confirmed:true,autonomy:"none"});
  } else {
    await b.send({kind:"prechat",op:"retract",matchId,messageId:reply?.messageId,
      clientId:randomUUID(),confirmed:true,version:(await b.chat()).version});
  }
  expect(status()).toBeUndefined();
  expect(a.notices()[0]?.notice).toBeUndefined();
  expect(JSON.stringify(a.notices())).not.toMatch(/宣传片分镜|标记常走的路线/);
});
