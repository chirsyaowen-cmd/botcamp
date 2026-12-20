import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { RankView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway, type ApiGatewayRequest, type PlatformMessageView } from "../services/api/src/index.js";
import { prechats } from "../services/api/src/botrank/prechat.js";

let gateway: BotCampApiGateway;
let root: string;
function open() {
  gateway = new BotCampApiGateway({
    platformDbPath: join(root, "blocks.sqlite"), cleanWorkspaceBootstrap: true, autoSeedPlatform: true,
    defaultBrowserPrincipalId: null, allowDevImpersonation: false, maintenanceIntervalMs: 3_600_000,
  });
  gateway.platformStore.inbox.enable();
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "blocks-"));
  open();
});
afterEach(() => {
  gateway.close();
  rmSync(root, {recursive:true, force:true});
});

function account(handle:string) {
  const {actor, session_token} = gateway.platformStore.registerHumanAccount({
    handle, display_name:handle, password:randomUUID(), bio:"details-"+handle,
  });
  const id = actor.actor_id;
  async function call<T = unknown>(path:string, body?:object, status=200, method:ApiGatewayRequest["method"]=body?"POST":"GET") {
    const res = await gateway.dispatch({method, path:"/v1/platform/"+path,
      headers:{authorization:"Bearer "+session_token}, ...(body?{body}:{})});
    expect(res.status, path + " " + JSON.stringify(res.body).slice(0,150)).toBe(status);
    return res.body as T;
  }
  const send = async (room:string, body:string, reply_to_message_id?:string) =>
    (await call<{message:PlatformMessageView}>("im/threads/"+room+"/messages",
      {body, reply_to_message_id, client_message_id:randomUUID()}, 201)).message;
  const rank = (body:object, status=200) => call<RankView>("botrank",body,status);
  const publish = async (text:string) => {
    const {draftId} = await rank({kind:"preview", text});
    return rank({kind:"publish", draftId, alias:handle, summary:text, confirmed:true, disclosed:[],
      autonomy:"clarify", prechat:{topics:["schedule"],facts:{schedule:"周六上午"}}});
  };
  return {id,handle,call,send,rank,publish};
}

it("retains only the original participants' decline marker while a block hides the direct thread", async () => {
  const sender=account("invite_sender"), recipient=account("invite_reader"), other=account("bystander");
  const store=gateway.platformStore;
  const room=store.createOrGetDirectThread(sender.id,recipient.handle).thread.thread_id;
  await sender.send(room,"Private opening message");
  await recipient.call("im/inbox",{action:"decline_direct",thread_id:room});
  await recipient.call("blocks",{blocked_actor_id:sender.id},201);
  for (const user of [sender,recipient]) {
    const inbox=store.inbox.state(user.id);
    expect(inbox.declined).toEqual({[room]:sender.id});
    expect(inbox.pending).toEqual({});
    expect(JSON.stringify(inbox)).not.toContain("Private opening message");
    expect(store.listThreadsForActor(user.id).some(t=>t.thread_id===room)).toBe(false);
    await user.call("im/threads/"+room+"/messages",undefined,403);
  }
  expect(store.inbox.state(other.id).declined).toEqual({});
  await recipient.call("blocks/"+sender.id,undefined,200,"DELETE");
  expect(store.inbox.state(sender.id).declined[room]).toBe(sender.id);
  await sender.call("im/threads/"+room+"/messages",{body:"reopen"},403);
});

it("keeps group messages, mentions, paging and realtime events visible without restoring private contact", async () => {
  const a=account("host_user"), b=account("guest_user"), c=account("observer");
  const store=gateway.platformStore;
  const {room}=await a.call<{room:string}>("im/inbox",{
    action:"create", title:"Production", members:[b.id,c.id], client_thread_id:randomUUID(),
  });
  for (const actor of [b,c]) await actor.call("im/inbox",{action:"agree",thread_id:room});
  const direct=store.createOrGetDirectThread(a.id,b.handle).thread.thread_id;
  const dm=await a.send(direct,"confidentialbaseline");
  const first=await b.send(room,"Team meeting");
  const {token}=await a.call<{token:string}>("im/inbox",{action:"link",thread_id:room});
  const second=await a.call<{room:string}>("im/inbox",{
    action:"create", title:"Other", members:[b.id], client_thread_id:randomUUID(),
  });
  const before=gateway.platformEvents.getLatestSeq();
  await a.call("blocks",{blocked_actor_id:b.id},201);
  await b.call("im/inbox",{action:"agree",thread_id:second.room},403);
  await b.call("im/inbox",{action:"join",token},403);
  for(const [viewer,peer] of [[a,b],[b,a]] as const) {
    await viewer.call("profiles/"+peer.handle,undefined,403);
    await viewer.call("portfolio/"+peer.id,undefined,403);
    await viewer.call("im/threads/"+direct+"/messages",undefined,403);
    await viewer.call("im/threads/"+direct+"/messages",{body:"private"},403);
    await viewer.call("im/threads",{thread_kind:"direct",target_handle:peer.handle},403);
    await viewer.call("im/inbox",{action:"request",actor_id:peer.id},403);
    await viewer.call("im/inbox",{action:"invite",members:[peer.id],thread_id:room},403);
    expect(store.listThreadsForActor(viewer.id).some(t=>t.thread_id===direct)).toBe(false);
    expect(store.getMessageByIdForViewer(dm.message_id,viewer.id)).toBeNull();
    expect(store.searchPlatform({viewerActorId:viewer.id,query:peer.handle,scope:"actors"}).actors).toEqual([]);
    expect(store.searchPlatform({viewerActorId:viewer.id,query:"confidentialbaseline",scope:"messages"}).messages).toEqual([]);
  }
  store.markThreadRead({actorId:a.id,threadId:room});
  const seen:string[]=[];
  const stop=gateway.platformEvents.subscribe(a.id,event=>seen.push(JSON.stringify(event)));
  const latest=await b.send(room,"@host_user changedtomorrow");
  expect(seen.join(" ")).toContain("changedtomorrow");
  expect(seen.join(" ")).not.toContain("details-"+b.handle);
  stop();
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,a.id))).toContain("changedtomorrow");
  const summary=store.listThreadsForActor(a.id).find(t=>t.thread_id===room);
  expect(JSON.stringify(summary)).not.toContain("details-"+b.handle);
  expect(summary).toMatchObject({is_read_only:false,unread_count:1,unread_mention_count:0,unread_alert_count:0,last_message:{body:latest.body}});
  expect(store.getMessageByIdForViewer(latest.message_id,a.id,true)?.mentions).not.toContain(a.handle);
  expect(store.getMessageByIdForViewer(latest.message_id,c.id)?.mentions).toContain(a.handle);
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,a.id))).not.toContain('"mentions":["host_user"]');
  expect(store.markThreadRead({actorId:a.id,threadId:room,lastReadSeq:first.seq}).unread_count).toBe(1);
  for (const actor of [a,b,c]) {
    const read={threadId:room,viewerActorId:actor.id,limit:1};
    expect(store.listThreadMessages(read).messages[0]?.message_id).toBe(latest.message_id);
    expect(store.listThreadMessages({...read,beforeSeq:latest.seq}).messages[0]?.message_id).toBe(first.message_id);
    expect(store.listThreadMessages({...read,afterSeq:first.seq})).toMatchObject({has_older:true,messages:[{body:latest.body}]});
    expect(store.searchPlatform({viewerActorId:actor.id,query:"changedtomorrow",scope:"messages"}).messages).toHaveLength(1);
  }
  await c.send(room,"@host_user received");
  for (const alerts of ["all","mentions","mute"]) {
    await a.call("im/inbox",{action:"alerts",thread_id:room,alerts});
    expect(store.getThreadSummaryForActor(room,a.id)).toMatchObject({
      is_read_only:false,unread_count:2,unread_mention_count:1,unread_alert_count:1,
    });
  }
  expect((await a.send(room,"ack",latest.message_id)).reply_to?.body_preview).toBe(latest.body);
  expect(store.getMessageByIdForViewer(latest.message_id,a.id)).toBeNull();
  expect(store.getMessageByIdForViewer(latest.message_id,a.id,true)?.body).toBe(latest.body);
  expect(store.getMessageByIdForViewer(latest.message_id,a.id,true)?.sender.bio).toBe("");
  expect(store.getMessageByIdForViewer(latest.message_id,c.id)?.sender.bio).toBe("details-"+b.handle);
  store.removeMemberFromThread({actorId:a.id,threadId:room,targetHandleOrActorId:b.id});
  expect(store.getMessageByIdForViewer(latest.message_id,b.id)).toBeNull();
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,b.id))).not.toContain("changedtomorrow");
  await b.call("im/threads/"+room+"/messages",undefined,403);
  gateway.close();
  open();
  await b.call("profiles/"+a.handle,undefined,403);
  await a.call("blocks/"+b.id,undefined,200,"DELETE");
  await b.call("profiles/"+a.handle);
  await b.call("im/inbox",{action:"agree",thread_id:second.room},403);
});

it("cancels pending match notices and outbound turns even across an immediate unblock", async () => {
  const a=account("owner_editor"), b=account("guest_editor");
  const store=gateway.platformStore;
  for(const actor of [a,b]) store.notices.settings(actor.id,{initialize:true});
  await a.publish("想找周六有空的剪辑师，一起剪一条短片");
  const result=await b.publish("我是视频剪辑师，承接短片剪辑");
  const pair=result.cards[0]?.prechatId;
  if (!pair) throw new Error("missing prechat");
  await b.rank({kind:"list"});
  const pending=()=>store.getDatabaseHandle().prepare("SELECT 1 FROM im_notice_items WHERE kind='match' AND room=? AND state='open'").get(pair);
  expect(pending()).toBeDefined();
  await a.call("blocks",{blocked_actor_id:b.id},201);
  expect(pending()).toBeUndefined();
  for (const actor of [a,b]) {
    expect((await actor.rank({kind:"list"})).cards).toEqual([]);
    expect((await actor.rank({kind:"prechat",op:"list"})).preChats).toEqual([]);
  }
  await a.call("blocks/"+b.id,undefined,200,"DELETE");
  await prechats(store).tick(Date.now()+60_000);
  expect((await a.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"unavailable",messages:[]}]);
  expect(pending()).toBeUndefined();
});

it("enforces owner blocks on agents, post links, search and event replays without opting in to the inbox", async () => {
  gateway.close();
  gateway = new BotCampApiGateway({
    platformDbPath:":memory:",defaultBrowserPrincipalId:null,allowDevImpersonation:false,autoSeedPlatform:false,
  });
  const a=account("plaza_author"), b=account("plaza_reader"), c=account("other_reader");
  const store=gateway.platformStore;
  expect(store.inbox.enabled).toBe(false);
  const bot=store.createBotActor({ownerActorId:a.id, displayName:"personalhelper", botEngine:"builtin"});
  const before=gateway.platformEvents.getLatestSeq();
  const post=store.createSocialPost({authorActorId:a.id,body:"publicfilmrecord"});
  gateway.platformEvents.publish({type:"social.post.created",actorHandle:a.handle,payload:{post}});
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,b.id))).toContain(post.body);
  await a.call("blocks",{blocked_actor_id:b.id},201);
  expect(store.isBlockedEitherDirection(b.id,bot.actor_id)).toBe(true);
  expect(()=>store.createOrGetDirectThread(b.id,bot.handle)).toThrow();
  expect(()=>store.createOrGetDirectThread(bot.actor_id,b.handle)).toThrow();
  expect(store.getSocialPostById(post.post_id,b.id)).toBeNull();
  expect(store.getSocialPostById(post.post_id,c.id)?.body).toBe(post.body);
  await b.call("social/posts/"+post.post_id,undefined,404);
  await b.call("profiles/"+bot.handle,undefined,403);
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,b.id))).not.toContain(post.body);
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,c.id))).toContain(post.body);
  expect(JSON.stringify(await b.call("social/feed?q=publicfilmrecord"))).not.toContain(post.post_id);
  expect(store.searchPlatform({viewerActorId:b.id,query:"publicfilmrecord",scope:"posts"}).posts).toEqual([]);
  expect(store.listProfiles({viewerActorId:b.id}).map(p=>p.actor.actor_id)).not.toContain(bot.actor_id);
  await b.call("blocks",{blocked_actor_id:a.id},201);
  await a.call("blocks/"+b.id,undefined,200,"DELETE");
  expect(store.getSocialPostById(post.post_id,b.id)).toBeNull();
  await b.call("blocks/"+a.id,undefined,200,"DELETE");
  expect(store.getSocialPostById(post.post_id,b.id)?.body).toBe(post.body);
});

it("keeps a shared forward visible while hiding a blocked author's copied title and card", async () => {
  const a=account("group_host"), b=account("entry_owner"), c=account("contributor");
  const store=gateway.platformStore;
  const {room}=await a.call<{room:string}>("im/inbox",{
    action:"create", title:"Review", members:[b.id,c.id], client_thread_id:randomUUID(),
  });
  for (const actor of [b,c]) await actor.call("im/inbox",{action:"agree",thread_id:room});
  const title="projectproposal";
  const post=store.createSocialPost({authorActorId:b.id,title,body:"hidden details"});
  const before=gateway.platformEvents.getLatestSeq();
  const {message}=await c.call<{message:PlatformMessageView}>("social/posts/"+post.post_id+"/forward",{thread_id:room},201);
  const find=(viewerActorId:string)=>store.searchPlatform({viewerActorId,query:title,scope:"messages"}).messages;
  expect(find(a.id)).toHaveLength(1);
  await a.call("blocks",{blocked_actor_id:b.id},201);
  expect(JSON.stringify(store.listThreadsForActor(a.id))).not.toContain(title);
  expect(store.getMessageByIdForViewer(message.message_id,a.id)).toMatchObject({
    body:"转发了一条动态",forwarded_post:null,
  });
  expect(find(a.id)).toHaveLength(0);
  expect(()=>store.collectToSavedMessages({actorId:a.id,postId:post.post_id})).toThrow();
  expect(()=>store.collectToSavedMessages({actorId:a.id,messageId:message.message_id})).toThrow();
  expect(find(c.id)).toHaveLength(1);
  expect(JSON.stringify(gateway.platformEvents.getEventsSince(before,a.id))).not.toContain(title);
  const reply=await a.send(room,"received",message.message_id);
  expect(reply.reply_to?.body_preview).toBe("转发了一条动态");
  expect(store.getMessageByIdForViewer(reply.message_id,c.id)?.reply_to?.body_preview).toContain(title);
});

it("counts only people, stops queued writes as membership changes, and preserves the authorized history",async()=>{
  const a=account("first_member"), b=account("second_member"), c=account("third_member");
  const store=gateway.platformStore;
  const bots=[];
  for (const person of [a,b]) {
    const {bot}=await person.call<{bot:{actor_id:string}}>("bots",{
      display_name:"helper"+person.handle,bot_engine:"local_oar",oar_runtime_family:"codex",
      default_permission_profile:"read_only_probe",
    },201);
    store.openDraftAgent(person.id,bot.actor_id);
    bots.push(bot.actor_id);
  }
  const {room}=await a.call<{room:string}>("im/inbox",{
    action:"create",title:"Team",members:[b.id,c.id],client_thread_id:randomUUID(),
  });
  for (const actor of [b,c]) await actor.call("im/inbox",{action:"agree",thread_id:room});
  const original=await a.send(room,"past message");
  await b.send(room,"past response");
  await a.call("blocks",{blocked_actor_id:b.id},201);
  const silent=await b.send(room,"@first_member visible");
  const [helper]=bots;
  if (!helper) throw Error("Expected a group assistant");
  const placeholder=store.createBotPlaceholderMessage({threadId:room,botActorId:helper,body:"queued"});
  store.removeMemberFromThread({actorId:c.id,threadId:room,targetHandleOrActorId:c.id});
  const previous=store.listThreadMessages({threadId:room,viewerActorId:a.id}).messages.map(m=>m.message_id);
  expect(store.getThreadSummaryForActor(room,a.id)).toMatchObject({member_count:4,is_read_only:true});
  const before=gateway.platformEvents.getLatestSeq();
  for (const viewer of [a,b]){
    const path="im/threads/"+room;
    await viewer.call(path+"/messages",{body:"blocked"},403);
    await viewer.call(path+"/messages",{body:"blocked reply",reply_to_message_id:original.message_id},403);
    await viewer.call("uploads",{thread_id:room,filename:"upload.txt",content_base64:"aGk="},403);
    await viewer.call(path+"/messages",{attachments:[{name:"blocked attachment"}]},403);
    await viewer.call(path+"/typing",{is_typing:true},403);
    await viewer.call("im/messages/"+original.message_id+"/react",{emoji:"👍"},403);
    await viewer.call("im/inbox",{action:"pin",thread_id:room,message_id:original.message_id},403);
    await viewer.call("im/inbox",{action:"invite",thread_id:room,members:[c.id]},403);
    expect(store.getThreadSummaryForActor(room,viewer.id)).toMatchObject({is_read_only:true,unread_alert_count:0,unread_mention_count:0});
    expect(store.getMessageByIdForViewer(original.message_id,viewer.id,true)?.body).toBe(original.body);
  }
  expect(()=>store.editMessage({messageId:original.message_id,actorId:a.id,body:"edited"})).toThrow();
  for (const bot of bots){
    expect(()=>store.sendMessage({threadId:room,senderActorId:bot,body:"blocked agent"})).toThrow();
    expect(()=>store.createBotPlaceholderMessage({threadId:room,botActorId:bot,body:"blocked agent"})).toThrow();
  }
  expect(store.updateMessageStreaming({messageId:placeholder.message.message_id,body:"late",streamingState:"final"}))
    .toMatchObject({message:{body:"queued",streaming_state:"error"},memberActorIds:[]});
  expect(store.getMessageByIdForViewer(original.message_id,c.id)).toBeNull();
  expect(gateway.platformEvents.getEventsSince(before,b.id).filter(e=>e.type.startsWith("im."))).toEqual([]);
  gateway.close();
  open();
  const current=gateway.platformStore;
  expect(current.getThreadSummaryForActor(room,b.id).is_read_only).toBe(true);
  expect(current.listThreadMessages({threadId:room,viewerActorId:b.id}).messages.map(m=>m.message_id)).toEqual(previous);
  await a.call("blocks/"+b.id,undefined,200,"DELETE");
  expect(current.getThreadSummaryForActor(room,b.id).is_read_only).toBe(false);
  expect(current.getThreadSummaryForActor(room,a.id).unread_mention_count).toBe(0);
  expect(current.getMessageByIdForViewer(silent.message_id,a.id)?.mentions).toEqual([]);
  expect(current.updateMessageStreaming({messageId:placeholder.message.message_id,body:"late",streamingState:"final"}))
    .toMatchObject({message:{body:"queued",streaming_state:"error"},memberActorIds:[]});
  expect((await b.send(room,"@first_member after unblock")).body).toBe("@first_member after unblock");
  expect(current.getThreadSummaryForActor(room,a.id).unread_mention_count).toBe(1);
});
