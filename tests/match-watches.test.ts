import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { privacyRequest } from "../services/api/src/privacy.js";
import { watchState } from "../services/api/src/botrank/watch.js";
import { prechats } from "../services/api/src/botrank/prechat.js";

let store:PlatformStore, root:string, owner:string, peer:string, other:string, room:string;
const now=Date.parse("2026-07-10T08:00:00+08:00");
function open(){
  store=new PlatformStore({dbPath:join(root,"local.sqlite"),autoSeed:false});
  store.inbox.enable();
}
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),"watch-"));
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
  open();
  const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"MatchingTest-92!"}).actor.actor_id;
  owner=user("player_a");
  peer=user("player_b");
  other=user("player_c");
  room=store.createOrGetDirectThread(owner,"doc_helper").thread.thread_id;
});
afterEach(()=>{
  store?.close();
  vi.useRealTimers();
  rmSync(root,{recursive:true,force:true});
});

const privacy={chat:true,group:false,project:"",ceiling:"",notes:""};
const summary="杭州周六上午有空，网球3.5级，只打单打，水平差0.5以内";
async function publish(actor:string,text=summary,previousId?:string,legacy=false){
  const rank=botRankFor(store);
  const {draftId}=await rank.request(actor,{kind:"preview",text,domain:"sport",role:"buddy",previousId});
  return rank.request(actor,{kind:"publish",draftId,summary:text,disclosed:[],confirmed:true,
    alias:actor===owner?"A":"B",...(!legacy?{privacy,previousRevision:1}:{})});
}
async function setup(legacy=false){
  const {intentId}=await publish(owner,summary,undefined,legacy);
  const result=await publish(peer,summary,undefined,legacy);
  const matchId=result.cards[0]?.matchId,peerId=result.intentId;
  if(!matchId||!intentId||!peerId)throw Error("Missing match");
  return {matchId,intentId,peerId};
}
const send=(matchId:string,text="周六上午没空",clientId=text)=>privacyRequest(store,peer,
  {op:"say",matchId,clientId,text,confirmed:true});
const delegate=(matchId:string)=>privacyRequest(store,owner,
  {op:"ask",topic:"terms",delegate:true,matchId,confirmed:true,clientId:matchId});
const favorite=(matchId:string,enabled=true)=>botRankFor(store).request(owner,
  {kind:"favorite",matchId,enabled,confirmed:true});
const tick=()=>store.deliverPrivateNotices(owner,Date.now());
const messages=()=>store.listThreadMessages({threadId:room,viewerActorId:owner}).messages;
const changes=()=>messages().filter(m=>m.notice?.kind==="change");

it.each([[false,false,0],[true,false,1],[false,true,1],[true,true,1]] as const)(
  "uses only explicit interest, rolls back failed delivery and deduplicates on restart (star=%s, delegate=%s)",
  async(star,mandate,expected)=>{
    const {matchId,intentId}=await setup();
    privacyRequest(store,owner,{op:"view",matchId});
    if(star)await favorite(matchId);
    if(mandate)delegate(matchId);
    const rank=botRankFor(store);
    await rank.request(owner,{kind:"list",intentId});
    expect(watchState(store,owner,matchId)).toEqual({favorite:star,delegated:mandate});
    expect(()=>watchState(store,other,matchId)).toThrow();
    expect(()=>watchState(store,other,matchId,{favorite:true})).toThrow();
    expect(watchState(store,peer,matchId)).toEqual({favorite:false,delegated:false});
    send(matchId);
    send(matchId);
    if(expected){
      const db=store.getDatabaseHandle();
      db.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON im_messages
        WHEN NEW.message_id LIKE 'msg_notice_%' BEGIN SELECT RAISE(ABORT,'retry'); END;`);
      expect(tick).toThrow("retry");
      db.exec("DROP TRIGGER fail_insert");
    }
    store.close();open();
    tick();tick();
    expect(changes()).toHaveLength(expected);
    if(expected){
      const item=changes()[0];
      expect(item?.body).toContain("周六上午没空");
      expect(item?.notice).toMatchObject({actionable:false,links:[{match_id:matchId,intent_id:intentId}]});
      expect(store.getMessageByIdForViewer(String(item?.message_id),other)).toBeNull();
      expect(store.getMessageById(String(item?.message_id))?.body).not.toContain("没空");
      send(matchId,"周六上午没空。","wording");
      tick();
      expect(changes()).toHaveLength(1);
      const block={blocker_actor_id:peer,blocked_actor_id:owner};
      store.governance.blockActor(block);
      expect(JSON.stringify(messages())).not.toContain("没空");
    }
    store.close();open();
    expect(tick()).toHaveLength(0);
  }
);

it("distinguishes two requests for one peer and suppresses cancelled or revoked updates",async()=>{
  const {matchId,peerId}=await setup();
  const more=await publish(owner,summary+"，第二场");
  const another=more.cards[0]?.matchId;
  if(!another || another===matchId)throw Error("Missing other match");
  await favorite(matchId);
  await favorite(another);
  send(matchId);
  send(another,"周六上午没空","second");
  await favorite(another,false);
  privacyRequest(store,peer,{op:"configure",intentId:peerId,revision:1,privacy:{...privacy,chat:false},confirmed:true});
  expect(tick()).toHaveLength(0);
  expect(messages()).toHaveLength(0);
});

it("never sends retracted information or repeats an old reply on retry",async()=>{
  const {matchId}=await setup();
  await favorite(matchId);
  send(matchId);
  const view=privacyRequest(store,peer,{op:"view",matchId}) as {messages:{id:string}[]};
  privacyRequest(store,peer,{op:"retract",matchId,messageId:view.messages[0]?.id,confirmed:true});
  send(matchId);
  expect(tick()).toHaveLength(0);
  send(matchId,"周六上午没空","revision");
  expect(tick()).toHaveLength(1);
  const next=privacyRequest(store,peer,{op:"view",matchId}) as {messages:{id:string}[]};
  privacyRequest(store,peer,{op:"retract",matchId,messageId:next.messages.at(-1)?.id,confirmed:true});
  expect(JSON.stringify(messages())).not.toContain("没空");
});

it.each([true,false])("follows a revised listing off the slate without creating a new match (legacy=%s)",async legacy=>{
  const {matchId,peerId,intentId}=await setup(legacy);
  if(legacy){
    await botRankFor(store).request(owner,{kind:"negotiate",matchId,action:{op:"open"},confirmed:true});
    expect(watchState(store,owner,matchId).delegated).toBe(false);
    await favorite(matchId);
  }else delegate(matchId);
  const revised=await publish(peer,summary.replace("周六","周日"),peerId,legacy);
  expect(revised.cards).toHaveLength(0);
  expect(tick()).toHaveLength(1);
  expect(changes()[0]?.notice?.links).toEqual([]);
  expect(changes()[0]?.body).toContain("原推荐已不可用");
  expect(changes()[0]?.body).not.toContain("周日");
  expect((await botRankFor(store).request(owner,{kind:"list",intentId})).cards).toHaveLength(0);
  expect(tick()).toHaveLength(0);
});

it.each([true,false])("rechecks the prior delegation across privacy revisions before replacement (revoke=%s)",async revoke=>{
  const {matchId,peerId}=await setup();
  function configure(revision:number,chat:boolean) {
    privacyRequest(store,peer,{op:"configure",intentId:peerId,revision,confirmed:true,privacy:{...privacy,chat}});
  }
  configure(1,true);
  delegate(matchId);
  if(revoke)configure(2,false);
  const rank=botRankFor(store);
  const text=summary.replace("有空","没空");
  const {draftId}=await rank.request(peer,{kind:"preview",text,previousId:peerId,role:"buddy",domain:"sport"});
  const revised=await rank.request(peer,{kind:"publish",draftId,summary:text,confirmed:true,
    disclosed:[],previousRevision:revoke?3:2,privacy});
  const next=revised.cards[0]?.matchId;
  if(!next || next===matchId)throw Error("Missing new match");
  expect(watchState(store,owner,next)).toEqual({favorite:false,delegated:!revoke});
  expect(tick()).toHaveLength(revoke?0:1);
  if(!revoke)expect(changes()[0]?.notice?.links[0]?.match_id).toBe(next);
  expect(privacyRequest(store,owner,{op:"view",matchId:next})).toMatchObject({messages:[]});
});

it("does not leak or lose a pending event on rewording and unrelated retraction",async()=>{
  const {matchId,peerId}=await setup();
  await favorite(matchId);
  send(matchId);
  send(matchId,"周六上午没有时间","equivalent");
  send(matchId,"谢谢","aside");
  const chat=privacyRequest(store,peer,{op:"view",matchId}) as {messages:{id:string}[]};
  privacyRequest(store,peer,{op:"retract",matchId,messageId:chat.messages.at(-1)?.id,confirmed:true});
  expect(tick()).toHaveLength(1);
  expect(changes()[0]?.body).toContain("周六上午没空");
  await publish(peer,summary.replace("有空","没空"),peerId);
  expect(tick()).toHaveLength(0);
  expect(changes()).toHaveLength(1);
});

it("follows only a watched opportunity through wording edits and duplicate requests",async()=>{
  const {matchId,peerId}=await setup();
  await favorite(matchId);
  const rewritten=await publish(peer,summary.replace("有空","有时间"),peerId);
  const next=rewritten.cards[0]?.matchId;
  if(!next||next===matchId)throw Error("Missing revised match");
  expect(watchState(store,owner,next).favorite).toBe(true);
  expect(tick()).toHaveLength(0);
  const again=await publish(peer,summary.replace("有空","没有时间"),rewritten.intentId);
  await botRankFor(store).request(peer,{kind:"publish",draftId:again.intentId,
    summary:"stale replay",confirmed:true,disclosed:[],privacy});
  expect(tick()).toHaveLength(1);
  expect(changes()[0]?.body).toContain("周六上午没空");
  expect(tick()).toHaveLength(0);
});

it.each([true,false])("does not extend an expired chat on a new card or expose a stale statement (star=%s)",async star=>{
  const {matchId,peerId}=await setup();
  if(star)await favorite(matchId);
  else delegate(matchId);
  send(matchId);
  vi.setSystemTime(now+8*86_400_000);
  tick();
  expect(changes()).toHaveLength(0);
  expect(watchState(store,owner,matchId).delegated).toBe(false);
  if(!star){
    await publish(peer,summary.replace("周六","周日"),peerId);
    tick();
    expect(changes()).toHaveLength(0);
  }
});

it("observes a legacy delegation, not an opened negotiation or an unchanged quote",async()=>{
  const {matchId}=await setup(true);
  const act=(actor:string,action:unknown)=>botRankFor(store).request(actor,
    {kind:"negotiate",matchId,action,confirmed:true});
  await act(owner,{op:"open"});
  await act(owner,{op:"policy",version:1,policy:{alternatives:[{scope:"周六上午有空"}]}});
  expect(watchState(store,owner,matchId).delegated).toBe(false);
  await act(owner,{op:"delegate",version:2});
  expect(watchState(store,owner,matchId)).toEqual({favorite:false,delegated:true});
  await act(peer,{op:"offer",version:3,formal:false,proposals:[{scope:"周六上午没空"}]});
  expect(tick()).toHaveLength(1);
  expect(changes()[0]?.body).toContain("周六上午没空");
  await act(peer,{op:"offer",version:4,formal:false,proposals:[{scope:"周六上午没时间"}]});
  expect(tick()).toHaveLength(0);
  await act(peer,{op:"stop",version:5});
  expect(tick()).toHaveLength(0);
  expect(JSON.stringify(messages())).not.toContain("没空");
});

async function automaticPair(){
  const rank=botRankFor(store);
  const settings={privacy,autonomy:"clarify",prechat:{topics:["schedule"],facts:{schedule:"周六上午有空"}}};
  const offer=async(actor:string)=>{
    const {draftId}=await rank.request(actor,{kind:"preview",text:summary,domain:"sport",role:"buddy"});
    return rank.request(actor,{kind:"publish",draftId,summary,disclosed:[],confirmed:true,...settings});
  };
  await offer(owner);
  const posted=await offer(peer);
  const matchId=posted.cards[0]?.prechatId;
  if(!matchId || !posted.intentId)throw Error("Missing prechat");
  const read=async()=> (await botRankFor(store).request(owner,{kind:"prechat",op:"list"})).preChats?.[0];
  const watch={kind:"watchPrechat",matchId,confirmed:true};
  const say=async(text:string)=>botRankFor(store).request(peer,{kind:"prechat",op:"say",confirmed:true,
    matchId,text,version:(await read())?.version,clientId:text});
  return {read,watch,say,matchId,settings,peerId:posted.intentId};
}

it.each([[false,false,0],[true,false,1],[false,true,1],[true,true,1]] as const)(
  "requires explicit interest independently of automatic prechat (star=%s, delegate=%s)",
  async(star,mandate,expected)=>{
    const {matchId,read,watch,say}=await automaticPair();
    await prechats(store).tick(now+16_000);
    const before=await read();
    expect(before?.messages).toMatchObject([{mine:false,source:"agent",messageId:expect.any(String)}]);
    if(star)await favorite(matchId);
    const rank=botRankFor(store);
    await expect(rank.request(owner,watch,()=>true,true)).rejects.toThrow();
    await expect(rank.request(other,watch)).rejects.toThrow();
    if(mandate)await rank.request(owner,watch);
    expect(await read()).toEqual(before);
    expect(watchState(store,owner,matchId)).toEqual({favorite:star,delegated:mandate});
    await say("周六上午有空");
    expect(tick()).toHaveLength(0);
    await say("周六上午没空");
    const chat=await read();
    const messageId=chat?.messages.at(-1)?.messageId;
    expect(messageId).not.toEqual(before?.messages[0]?.messageId);
    const undo={kind:"prechat",op:"retract",matchId,confirmed:true,version:chat?.version,
      clientId:"retract",messageId};
    await expect(rank.request(owner,undo)).rejects.toThrow();
    store.close();open();
    expect(tick()).toHaveLength(expected);
    expect(changes()).toHaveLength(expected);
    if(expected)expect(changes()[0]?.body).toContain("周六上午没空");
    expect((await read())?.messages.at(-1)?.messageId).toEqual(messageId);
    await botRankFor(store).request(peer,undo);
    await botRankFor(store).request(peer,undo);
    expect((await read())?.messages.at(-1)).toMatchObject({messageId,retracted:true});
    expect(JSON.stringify(messages())).not.toContain("没空");
    expect(tick()).toHaveLength(0);
  }
);

it("drops an automatic change when the sender withdraws before delivery",async()=>{
  const {watch,say,peerId}=await automaticPair();
  await botRankFor(store).request(owner,watch);
  await say("周六上午没空");
  await botRankFor(store).request(peer,{kind:"prechatGrant",intentId:peerId,confirmed:true,version:1,autonomy:"none"});
  expect(tick()).toHaveLength(0);
  expect(messages().filter(m=>m.notice)).toEqual([]);
});

it("checks a contact hold before exposing the mandate or delivering an earlier reply",async()=>{
  const {matchId}=await setup();
  delegate(matchId);
  send(matchId);
  await botRankFor(store).request(peer,{kind:"introductions",op:"pause",confirmed:true,clientId:"hold",
    until:now+60_000});
  vi.setSystemTime(now+61_000);
  // The worker has not yet reselected the contact after the scheduled pause.
  expect(watchState(store,owner,matchId).delegated).toBe(false);
  expect(tick()).toHaveLength(0);
  expect(JSON.stringify(messages())).not.toContain("没空");
});

it("withholds a queued off-slate change even if the owner restores the person before delivery",async()=>{
  const {matchId,peerId,intentId}=await setup();
  const rank=botRankFor(store);
  const card=(await rank.request(owner,{kind:"list",intentId})).cards[0];
  await favorite(matchId);
  const revised=await publish(peer,summary.replace("周六","周日"),peerId);
  expect(revised.cards).toHaveLength(0);
  // Feedback still needs a live impression, so use a second opportunity
  // belonging to the same person for the person-level restriction.
  const another=(await publish(owner,summary.replace("周六","周日"))).cards[0];
  expect(another?.matchId).not.toEqual(card?.matchId);
  const feedback=await rank.request(owner,{kind:"feedbackSet",scope:"person",
    recommendationId:another?.recommendationId,requestId:"hide"});
  vi.setSystemTime(now+1);
  await rank.request(owner,{kind:"feedbackRestore",id:feedback.feedbackReceipt?.id,requestId:"restore"});
  expect(tick()).toHaveLength(0);
  expect(changes()).toHaveLength(0);
});

it("applies direction feedback to just the relevant request for the same peer",async()=>{
  await publish(peer);
  const first=(await publish(owner,summary+"，合作方向：体能训练")).cards[0];
  const second=(await publish(owner,summary+"，合作方向：比赛备战")).cards[0];
  if(!first || !second)throw Error("Missing match");
  expect(first.direction).not.toEqual(second.direction);
  await favorite(first.matchId);
  await favorite(second.matchId);
  send(first.matchId);
  send(second.matchId,"周六上午没空","another");
  await botRankFor(store).request(owner,{kind:"feedbackSet",scope:"direction",
    recommendationId:first.recommendationId,requestId:"hide-training"});
  expect(tick()).toHaveLength(1);
  expect(changes()[0]?.notice?.links[0]?.match_id).toBe(second.matchId);
});
