import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";

function room() {
  const gateway=new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,
    allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  const store=gateway.platformStore;
  store.inbox.enable();
  const register=(handle:string,display_name:string)=>
    store.registerHumanAccount({handle,display_name,password:"Test-account-1234!"}).actor.actor_id;
  const a=register("author","Compiler"), b=register("director","Editor"), c=register("designer","Editor");
  const create=(key:string)=>{
    const result=store.inboxAction(a,{action:"create",title:"剪辑",members:[b,c],client_thread_id:key}) as {room:string};
    for (const id of [b,c]) store.inboxAction(id,{action:"agree",thread_id:result.room});
    return result.room;
  };
  const threadId=create("first");
  const send=(senderActorId:string,body:string,params:Partial<Parameters<typeof store.sendMessage>[0]>={})=>
    store.sendMessage({senderActorId,threadId,body,...params}).message;
  const history=(owner=a)=>store.collaborationEvents.list(owner);
  return {gateway,store,a,b,c,send,threadId,history,create};
}

it("requires two linked first-hand results and retains only authorized IM source references",()=>{
  const {gateway,store,a,b,c,send,threadId,history}=room();
  try {
    send(a,"周五在线上碰头。");
    send(b,"约好了，下午三点。");
    const flow=send(a,"我整理了短片的演示顺序，预算上限九千元。");
    const line="我按你的演示流程排好了分镜，第一镜是产品登录。";
    for (const body of [
      "建议改一下分镜。","别人提供的分镜已经发过了。","我们一起做过这组分镜。",
      "他说：“"+line+"”","转发："+line,"我还没排好分镜。","我打算排好分镜。",
      "这是别人整理的演示顺序：先登录，再退出。","我设计了一个无关的网站首页。"
    ]) send(c,body,{replyToMessageId:flow.message_id});
    send(c,line,{forwardedMessageId:flow.message_id,replyToMessageId:flow.message_id,messageKind:"text"});
    expect(history()).toEqual([]);
    const revision=send(b,line,{clientMessageId:"camera"});
    const db=store.getDatabaseHandle();
    const row=db.prepare("SELECT * FROM im_collaborations WHERE owner=?").get(a);
    expect(row?.peer).toBe(b);
    expect(JSON.stringify(row)).not.toMatch(/短片|分镜|预算/);
    send(b,line,{clientMessageId:"camera"});
    send(a,"项目取消，决定暂时不拍了。");
    expect(history()).toMatchObject([{id:row?.id,actorId:b,partner:"Editor",title:"短片",chat:threadId}]);
    expect(history()[0]?.contribution).toContain("演示顺序");
    expect(history()[0]?.contribution).not.toContain("预算");
    expect(history()[0]?.partnerWork).toContain("分镜");
    expect(history(b)[0]?.id).not.toEqual(row?.id);
    expect(history(b)[0]?.partnerWork).toEqual(history()[0]?.contribution);
    expect(history(c)).toEqual([]);
    store.editMessage({messageId:revision.message_id,actorId:b,body:"我按你的演示流程重新排好了分镜，第一镜改成了注册。"});
    expect(history()).toMatchObject([{id:row?.id,partnerWork:expect.stringContaining("注册")}]);
    const extra=send(a,"我把开场改成了注册和登录。");
    expect(history()).toMatchObject([{id:row?.id,contribution:expect.stringContaining("开场")}]);
    store.retractMessage({messageId:extra.message_id,actorId:a});
    expect(history()[0]?.contribution).not.toContain("开场");
    store.retractMessage({messageId:flow.message_id,actorId:a});
    store.runAtomicTransaction(()=>store.collaborationEvents.observe(revision));
    expect(history()).toEqual([]);
    expect(history(b)).toEqual([]);
  } finally {gateway.close();}
});

it("keeps unrelated work, same-name actors and distinct conversations separate",()=>{
  const {gateway,store,a,b,c,send,threadId,history,create}=room();
  try {
    const flow=send(a,"我完成了 Acme 短片的拍摄方案。");
    send(b,"我画好了分镜。",{replyToMessageId:flow.message_id});
    send(a,"我完成了 Acme 网站的页面设计稿。");
    send(b,"我按你的设计稿实现了网站首页。");
    const second=create("another");
    const drawing=send(a,"我画好了 Acme 网站的线框图。",{threadId:second});
    send(c,"我实现了首页。",{threadId:second,replyToMessageId:drawing.message_id});
    const records=history();
    expect(records).toHaveLength(3);
    expect(new Set(records.map(r=>r.partnerKey)).size).toBe(2);
    expect(new Set(records.map(r=>r.title)).size).toBe(2);
    store.governance.blockActor({blocker_actor_id:b,blocked_actor_id:a});
    expect(history()).toMatchObject([{actorId:c}]);
    expect(history(b)).toHaveLength(0);
    store.governance.unblockActor({blocker_actor_id:b,blocked_actor_id:a});
    expect(history()).toHaveLength(3);
    store.removeMemberFromThread({threadId,actorId:b,targetHandleOrActorId:b});
    expect(history()).toMatchObject([{actorId:c}]);
    expect(history(b)).toHaveLength(0);
    store.inboxAction(a,{action:"invite",thread_id:threadId,members:[b]});
    store.inboxAction(b,{action:"agree",thread_id:threadId});
    expect(history(b)).toHaveLength(0);
  } finally {gateway.close();}
});

it("does not select an author among competing inputs without a reliable link",()=>{
  const {gateway,store,a,b,c,send,history}=room();
  try {
    send(a,"我提交了《采购进度》的数据。");
    const source=send(c,"我提交了《采购进度》的数据。");
    const done="我根据你的数据写好了《采购进度》的分析报告。";
    send(b,done);
    expect(history(b)).toEqual([]);
    const response=send(b,done,{replyToMessageId:source.message_id});
    expect(history(b)).toMatchObject([{actorId:c,title:"采购进度"}]);
    expect(history()).toEqual([]);
    store.editMessage({messageId:response.message_id,actorId:b,body:"我明天打算写分析报告。"});
    store.runAtomicTransaction(()=>store.collaborationEvents.observe(response));
    expect(history(b)).toEqual([]);
    expect(history(c)).toEqual([]);
  } finally {gateway.close();}
});

it("does not restore an old grant on switching back to a shared assistant",()=>{
  const {gateway,store,a,b,c,send,history}=room();
  try {
    send(a,"我画好了 A 官网的设计稿。");
    send(b,"我根据你的设计稿完成了 A 官网首页。");
    const list=()=>store.collaborationEvents.list(a,true);
    const original=history();
    expect(list()).toHaveLength(1);
    const pending=send(a,"我画好了 B 官网的设计稿。");
    const bot=store.createBotActor({ownerActorId:a,displayName:"Assistant",botEngine:"local_oar",oarRuntimeFamily:"codex"});
    store.openDraftAgent(a,bot.actor_id);
    expect(list()).toEqual([]);
    store.openDraftAgent(a,"act_bot_doc_writer");
    expect(list()).toEqual([]);
    expect(history()).toEqual(original);
    send(c,"我完成了 B 官网首页。",{replyToMessageId:pending.message_id});
    expect(history()).toEqual(original);
    const newer=send(a,"我完成了第二支短片的脚本。");
    send(b,"我排好了第二支短片分镜。",{replyToMessageId:newer.message_id});
    expect(history()).toHaveLength(2);
    expect(list()).toMatchObject([{title:"第二支短片"}]);
  } finally {gateway.close();}
});

it("rejects unverified attributions and keeps different jobs of the same kind separate",()=>{
  const {gateway,a,b,c,send,history}=room();
  try {
    const first=send(a,"我整理好了第一支短片的流程，电话是 13712345678。");
    for (const body of [
      "我按你的演示流程提交了同事画的分镜。","我发了别人做的分镜。","我看你排好了分镜。",
      "我把你做好的分镜发到群里了。","我按你的演示流程排好了分镜就发给你。",
      "我看到同事按流程排好了分镜。","我和同事排好了分镜。","我觉得按流程排好分镜会更好。",
      "我明天按流程排好分镜。","我按流程排好了分镜的设想是这样的。","我排好了分镜密码是 abcdefgh。"
    ]) send(c,body,{replyToMessageId:first.message_id});
    expect(history()).toEqual([]);
    send(b,"我按你的流程排好了第一支短片的分镜。");
    send(a,"我整理好了第二支短片的流程。");
    send(b,"我按你的流程排好了第二支短片的分镜。");
    expect(history().map(row=>row.title).sort()).toEqual(["第一支短片","第二支短片"].sort());
    expect(JSON.stringify(history())).not.toMatch(/电话|13712345678/);
  } finally {gateway.close();}
});

it("recognizes an attributed outline followed by a storyboard, without requiring a reply button",()=>{
  const {gateway,a,b,send,history}=room();
  try {
    send(a,"这是我整理的宣传片演示顺序：先登录，再建群。");
    send(b,"我据此排好了分镜。");
    expect(history()).toMatchObject([{title:"宣传片",actorId:b,partnerWork:expect.stringContaining("分镜")}]);
  } finally {gateway.close();}
});
