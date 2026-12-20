import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("enforces invitation, reply, membership and pin permissions on the platform",async()=>{
  const gateway=new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,
    allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try {
    const store=gateway.platformStore;
    store.inbox.enable();
    const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Test!Example184"});
    const a=user("firstuser"), b=user("seconduser"), c=user("thirduser");
    const first=a.actor.actor_id, second=b.actor.actor_id;
    const act=(id:string,action:string,more:Record<string,unknown>={})=>store.inboxAction(id,{action,...more});
    const dm=store.createOrGetDirectThread(first,b.actor.handle).thread.thread_id;
    const send=(senderActorId:string,clientMessageId:string)=>store.sendMessage({threadId:dm,senderActorId,body:"hi",clientMessageId});
    send(first,"once");
    expect(send(first,"once").deduplicated).toBe(true);
    expect(()=>send(first,"twice")).toThrow();
    expect(store.inbox.state(second).pending[dm]).toBe(first);
    send(second,"reply");
    send(first,"again");
    expect(store.inbox.state(second).pending[dm]).toBeUndefined();
    act(first,"request",{actor_id:second});
    expect(()=>act(first,"accept",{actor_id:second})).toThrow();
    act(second,"accept",{actor_id:first});
    const group={title:"team",members:[second,c.actor.actor_id],client_thread_id:"team1"};
    const {room}=act(first,"create",group) as {room:string};
    expect(act(first,"create",group)).toEqual({room});
    expect(store.getThreadSummaryForActor(room,second)).toBeDefined();
    expect(()=>store.getThreadSummaryForActor(room,c.actor.actor_id)).toThrow();
    expect(()=>store.addMembersToThread({actorId:first,threadId:room,handles:[c.actor.handle]})).toThrow();
    act(c.actor.actor_id,"agree",{thread_id:room});
    const m=store.sendMessage({threadId:room,senderActorId:second,body:"hello"}).message;
    const input={thread_id:room,message_id:m.message_id};
    act(first,"restrict",{...input,restricted:true});
    expect(()=>act(second,"pin",input)).toThrow();
    act(first,"pin",input);
    act(second,"hide",input);
    expect(store.inbox.state(first).settings[0]).toMatchObject({hidden:null});
    const {token}=act(first,"link",input) as {token:string};
    store.removeMemberFromThread({actorId:first,threadId:room,targetHandleOrActorId:second});
    expect(()=>act(second,"join",{token})).toThrow();
    expect(()=>act(second,"star",input)).toThrow();
    expect(store.inbox.state(second).settings).toHaveLength(0);
    for(const [session,status] of [[a.session_token,200],["invalid",401]] as const){
      const r=await gateway.dispatch({path:"/v1/platform/im/inbox",method:"GET",headers:{authorization:"Bearer "+session}});
      expect(r.status).toBe(status);
    }
  } finally {gateway.close();}
});

it("closes only a pending recipient's invitation, including old conversations after restart",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"direct-invitation-"));
  const start=()=>new BotCampApiGateway({platformDbPath:join(dir,"platform.sqlite"),autoSeedPlatform:false,
    allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  let gateway=start();
  try {
    const store=gateway.platformStore;
    const register=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Test-1234-Secret"});
    const a=register("sender"), b=register("recipient"), c=register("outsider");
    const first=a.actor.actor_id, second=b.actor.actor_id;
    const room=store.createOrGetDirectThread(first,b.actor.handle).thread.thread_id;
    const send={threadId:room,senderActorId:first,body:"hello",clientMessageId:"invite"};
    const messageId=store.sendMessage(send).message.message_id;
    store.inbox.enable();
    const action={action:"decline_direct",thread_id:room};
    const post=(token:string,path:string,body:object)=>gateway.dispatch({
      method:"POST",path:"/v1/platform/"+path,headers:{authorization:"Bearer "+token},body,
    });
    const decline=()=>store.inboxAction(second,action);
    expect(()=>store.inboxAction(first,action)).toThrow();
    expect(()=>store.inboxAction(c.actor.actor_id,action)).toThrow();
    expect(()=>store.inboxAction("act_bot_doc_writer",action)).toThrow();
    expect(()=>store.inboxAction(second,{...action,action:"decline"})).toThrow();
    const block={blocker_actor_id:second,blocked_actor_id:first};
    store.governance.blockActor(block);
    expect(store.inbox.state(second).pending).toEqual({});
    expect(decline).toThrow();
    store.governance.unblockActor(block);
    store.markThreadRead({threadId:room,actorId:second});
    store.toggleMessageReaction({actorId:second,messageId,emoji:"👍"});
    expect(store.inbox.state(second).pending[room]).toBe(first);
    const postId=store.createSocialPost({authorActorId:first,title:"example",body:"A public post about photography."}).post_id;
    const forward="social/posts/"+postId+"/forward";
    expect((await post(a.session_token,forward,{target_handle:b.actor.handle})).status).toBe(403);
    expect(()=>store.createBotPlaceholderMessage({threadId:room,botActorId:"act_bot_doc_writer",body:"reply"})).toThrow();
    // A failed write leaves the original invitation available for retry.
    expect(()=>store.runAtomicTransaction(()=>{decline();throw Error("rollback");})).toThrow("rollback");
    expect(store.inbox.state(second).pending[room]).toBe(first);
    const events:unknown[]=[];
    const stop=gateway.platformEvents.subscribe(second,e=>events.push(e));
    const result={thread_id:room,status:"declined"};
    expect(decline()).toEqual(result);
    expect(decline()).toEqual(result);
    for(const id of [first,second]){
      expect(store.inbox.state(id)).toMatchObject({pending:{},declined:{[room]:first},invites:[],contacts:[]});
      expect(store.inbox.state(id).pending[room]).toBeUndefined();
      expect(store.listBlockedActorsForActor(id)).toEqual([]);
    }
    expect(store.sendMessage(send).deduplicated).toBe(true);
    const upload={uploaderActorId:first,filename:"file.txt",contentBase64:"YWJj"};
    expect(()=>store.createUpload({...upload,threadId:room})).toThrow();
    const file=store.createUpload(upload);
    const messages="im/threads/"+room+"/messages";
    for (const body of [{body:"more"},{body:"more",forwarded_message_id:messageId},
      {body:"",attachments:[{kind:"file",title:file.filename,upload_id:file.upload_id}]}]){
      expect((await post(a.session_token,messages,body)).status).toBe(403);
    }
    expect(store.getUploadMetadataForActor(file.upload_id,first).thread_id).toBeNull();
    for(const target of [{thread_id:room},{target_handle:b.actor.handle}]){
      expect((await post(a.session_token,forward,target)).status).toBe(403);
    }
    expect(store.getSocialPostById(postId,first)?.forward_count).toBe(0);
    expect((await post(a.session_token,"im/threads/"+room+"/typing",{is_typing:true})).status).toBe(403);
    expect(()=>store.editMessage({actorId:first,messageId,body:"more"})).toThrow();
    expect(()=>store.toggleMessageReaction({actorId:first,messageId,emoji:"👍"})).toThrow();
    expect(()=>store.sendMessage({threadId:room,senderActorId:second,body:"late reply"})).toThrow();
    expect(store.listThreadMessages({threadId:room,viewerActorId:second}).messages.map(m=>m.body)).toEqual(["hello"]);
    expect(store.getThreadSummaryForActor(room,second).unread_count).toBe(0);
    stop();
    expect(events).toEqual([]);
    // Blocking later must never promote the sender's copy into recent chats.
    store.governance.blockActor(block);
    for (const id of [first,second]) {
      expect(store.inbox.state(id).declined[room]).toBe(first);
    }
    expect(decline).toThrow();
    store.governance.unblockActor(block);
    expect(decline()).toEqual(result);
    // Group and friend decisions are independent and the existing group stays writable.
    const {room:group}=store.inboxAction(first,{action:"create",title:"group",members:[second],
      client_thread_id:"shared-group"}) as {room:string};
    expect(()=>store.inboxAction(second,{...action,thread_id:group})).toThrow();
    store.inboxAction(second,{action:"agree",thread_id:group});
    store.sendMessage({threadId:group,senderActorId:first,body:"group message"});
    store.sendMessage({threadId:group,senderActorId:second,body:"group response"});
    store.inboxAction(first,{action:"request",actor_id:second});
    store.inboxAction(second,{action:"reject",actor_id:first});
    gateway.close();
    gateway=start();
    const again=gateway.platformStore;
    expect(again.inbox.enabled).toBe(true);
    expect(again.createOrGetDirectThread(first,b.actor.handle).thread.thread_id).toBe(room);
    expect(again.inboxAction(second,action)).toEqual(result);
    expect(()=>again.sendMessage({...send,clientMessageId:"after-restart"})).toThrow();
  } finally {
    gateway.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it("serializes concurrent decisions, without guessing the meaning of ordinary replies",async()=>{
  const gateway=new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,
    allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try {
    const store=gateway.platformStore;
    store.inbox.enable();
    const register=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Test-1234-Secret"});
    const a=register("race_sender");
    const first=a.actor.actor_id;
    for (const replyFirst of [false,true]){
      const b=register(replyFirst?"reply_first":"decline_first");
      const second=b.actor.actor_id;
      const room=store.createOrGetDirectThread(first,b.actor.handle).thread.thread_id;
      const post=(path:string,body:object)=>gateway.dispatch({
        method:"POST",path:"/v1/platform/im/"+path,headers:{authorization:"Bearer "+b.session_token},body,
      });
      const decline=()=>post("inbox",{action:"decline_direct",thread_id:room});
      expect((await decline()).status).toBe(403);
      const invite={threadId:room,senderActorId:first,body:"Hello"};
      store.sendMessage(invite);
      const reply=()=>post("threads/"+room+"/messages",{body:"谢谢，暂时不考虑。",client_message_id:"reply"});
      const results=await Promise.all(replyFirst?[reply(),decline()]:[decline(),reply()]);
      expect(results.filter(r=>r.status<300)).toHaveLength(1);
      expect(results.filter(r=>r.status===403)).toHaveLength(1);
      expect(store.inbox.state(second).pending[room]).toBeUndefined();
      expect(store.getThreadSummaryForActor(room,second).unread_count).toBe(0);
      if (replyFirst) {
        expect(store.inbox.state(second).declined[room]).toBeUndefined();
        expect(store.inbox.friends(first,second)).toBe(false);
        store.sendMessage(invite);
        store.sendMessage({...invite,senderActorId:second});
      } else {
        expect(store.inbox.state(second).declined[room]).toBe(first);
        expect(()=>store.sendMessage(invite)).toThrow();
      }
    }
    const friend=register("accepted_friend");
    store.inboxAction(first,{action:"request",actor_id:friend.actor.actor_id});
    store.inboxAction(friend.actor.actor_id,{action:"accept",actor_id:first});
    const threadId=store.createOrGetDirectThread(first,friend.actor.handle).thread.thread_id;
    store.sendMessage({threadId,senderActorId:first,body:"one"});
    store.sendMessage({threadId,senderActorId:first,body:"two"});
    expect(()=>store.inboxAction(friend.actor.actor_id,{action:"decline_direct",thread_id:threadId})).toThrow();
  } finally {gateway.close();}
});

it("keeps private portfolio fields and suspended matching outside discovery",async()=>{
  const gateway=new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try{
    const store=gateway.platformStore;
    store.inbox.enable();
    const register=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Only-test-123!"});
    const a=register("author"),b=register("viewer");
    async function call(token:string,path:string,body?:object,status=200){
      const r=await gateway.dispatch({path:"/v1/platform/"+path,method:body?"POST":"GET",headers:{authorization:"Bearer "+token},...(body?{body}:{})});
      expect(r.status,JSON.stringify(r.body)).toBe(status);
      return r.body as Record<string,unknown>;
    }
    const path="portfolio/"+a.actor.actor_id;
    const profile={revision:0,face:2,education:"private",hidden:["education"],records:[],works:[
      {title:"Private",summary:"private",id:"first-work"},{title:"Public",summary:"shown",id:"other-work",shared:true}]};
    await call(a.session_token,path,profile);
    await call(a.session_token,path,profile,409);
    await call(b.session_token,path,profile,403);
    const view=await call(b.session_token,path);
    expect(JSON.stringify(view)).not.toContain("private");
    expect(view["works"]).toHaveLength(1);
    const rank=(body:object)=>call(a.session_token,"botrank",body);
    const {draftId}=await rank({kind:"preview",text:"寻找一起拍片的伙伴",domain:"custom",role:"buddy"});
    await rank({kind:"publish",draftId,summary:"一起拍片",alias:"创作者",disclosed:[],confirmed:true});
    await rank({kind:"pause",intentId:draftId,confirmed:true});
    const paused=await rank({kind:"list"});
    expect(paused["intents"]).toHaveLength(0);
    expect(paused["paused"]).toHaveLength(1);
    await rank({kind:"resume",intentId:draftId,confirmed:true});
    expect((await rank({kind:"list"}))["intents"]).toHaveLength(1);
    const pair=store.exchangeRunnerPairCode({shortCode:store.createRunnerPairIntent({ownerActorId:a.actor.actor_id}).short_code});
    const disconnect={device_id:pair.device_id};
    await call(b.session_token,"runner/unpair",disconnect,403);
    await call(a.session_token,"runner/unpair",disconnect);
    expect(store.verifyPairedDeviceCredential(pair.credential_token)).toBeNull();
  }finally{gateway.close();}
});

it("updates group assistants atomically and retains the shared helper for other members",async()=>{
  const gateway = new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try {
    const store=gateway.platformStore;
    store.inbox.enable();
    const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Group-test-5432"});
    const owner=user("roomowner"), guest=user("roomguest");
    const me=owner.actor.actor_id, peer=guest.actor.actor_id;
    const {room}=store.inboxAction(me,{action:"create",title:"Test",members:[peer],client_thread_id:"example"}) as {room:string};
    store.inboxAction(peer,{action:"agree",thread_id:room});
    const result=await gateway.dispatch({method:"POST",path:"/v1/platform/bots",
      headers:{authorization:"Bearer "+guest.session_token},body:{display_name:"Assistant",bot_engine:"local_oar",
        oar_runtime_family:"codex",default_permission_profile:"read_only_probe"}});
    const id=(result.body as {bot:{actor_id:string}}).bot.actor_id;
    const members=()=>store.getThreadSummaryForActor(room,me).members.map(m=>m.actor_id);
    const helper="act_bot_doc_writer";
    expect(members()).toContain(helper);
    store.openDraftAgent(peer,id);
    expect(members()).toEqual(expect.arrayContaining([helper,id]));
    const target={threadId:room,actorId:me,targetHandleOrActorId:id};
    expect(()=>store.updateThreadMemberRole({...target,role:"admin"})).toThrow();
    expect(()=>store.removeMemberFromThread(target)).toThrow();
    store.openDraftAgent(peer,helper);
    expect(members()).not.toContain(id);
    store.openDraftAgent(peer,id);
    store.removeMemberFromThread({threadId:room,actorId:peer,targetHandleOrActorId:peer});
    expect(members()).not.toContain(id);
    expect(members()).toContain(helper);
  } finally {gateway.close();}
});

it("keeps personal stars independent from confirmed memories and rechecks the selected message", async () => {
  let modelCalls = 0;
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false,
    defaultBrowserPrincipalId: null, cloudLlmFetch: async () => { modelCalls++; throw Error("Unexpected inference"); },
  });
  try {
    const store = gateway.platformStore;
    store.inbox.enable();
    const register = (handle:string) => store.registerHumanAccount({handle,display_name:handle,password:"Example-13579!"});
    const a = register("sender"), b = register("reader"), outsider = register("stranger");
    const sender = a.actor.actor_id, reader = b.actor.actor_id;
    const {room} = store.inboxAction(sender,{action:"create",title:"Group",members:[reader],client_thread_id:"new"}) as {room:string};
    store.inboxAction(reader,{action:"agree",thread_id:room});
    const send = (body:string) => store.sendMessage({threadId:room,senderActorId:sender,body}).message;
    send("unselected context");
    const message = send("Bring the tripod");
    const star = (action:string) => store.inboxAction(reader,{action,thread_id:room,message_id:message.message_id});
    const call = async (session:string, body:object, status=200) => {
      const response = await gateway.dispatch({method:"POST",path:"/v1/platform/personal-agent",
        headers:{authorization:"Bearer "+session},body});
      expect(response.status,JSON.stringify(response.body)).toBe(status);
      return (response.body as {items:{id:string;version:number}[]}).items;
    };
    const token = b.session_token;
    const selected = {threadId:room,messageId:message.message_id,updatedAt:message.updated_at};
    const save = {kind:"save-message",...selected,confirmed:true};
    const read = {kind:"get-message",...selected};
    const stars = () => store.inbox.state(reader).stars;
    const before = store.getDatabaseHandle().prepare("SELECT COUNT(*) AS n FROM im_messages").get();
    star("star");
    star("star");
    expect(stars()).toEqual([message.message_id]);
    expect(store.inbox.state(sender).stars).toEqual([]);
    expect(await call(token,{kind:"list"})).toEqual([]);
    expect(await call(token,read)).toEqual([]);
    await call("invalid",save,401);
    await call(outsider.session_token,save,403);
    await call(token,{...save,confirmed:false},403);
    await call(token,{...save,scope:"matching"},400);
    await call(token,{...save,items:[{text:"other"}]},400);
    await call(token,{...save,updatedAt:"stale"},409);
    expect(await call(token,{kind:"list"})).toEqual([]);
    const records = await call(token,save);
    expect(records).toMatchObject([{text:message.body,kind:"need",scope:"private",basis:"explicit",evidence:{origin:"chat"}}]);
    expect(await call(token,save)).toEqual(records);
    expect(await call(a.session_token,read)).toEqual([]);
    expect(JSON.stringify(records)).not.toContain("unselected context");
    const record = records[0];
    if (!record) throw Error("Missing memory");
    const remove = {kind:"delete",id:record.id,version:record.version,confirmed:true};
    await call(a.session_token,remove,409);
    star("unstar");
    star("unstar");
    expect(stars()).toEqual([]);
    expect(await call(token,read)).toEqual(records);
    star("star");
    expect(await call(token,remove)).toEqual([]);
    expect(stars()).toEqual([message.message_id]);
    expect(store.getDatabaseHandle().prepare("SELECT COUNT(*) AS n FROM im_messages").get()).toEqual(before);
    expect(modelCalls).toBe(0);
    store.retractMessage({messageId:message.message_id,actorId:sender});
    expect(stars()).toEqual([]);
    expect(()=>star("star")).toThrow();
    await call(token,save,409);
    const second = send("New message");
    store.removeMemberFromThread({actorId:reader,threadId:room,targetHandleOrActorId:reader});
    await call(token,{...save,messageId:second.message_id,updatedAt:second.updated_at},403);
    expect(await call(token,{kind:"list"})).toEqual([]);
  } finally { gateway.close(); }
});

it("resolves only the current owner's readable starred text, including long messages",async()=>{
  const gateway=new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,
    allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try {
    const store=gateway.platformStore;
    store.inbox.enable();
    const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Only-test-123!"});
    const a=user("writer"),b=user("reader");
    const writer=a.actor.actor_id,reader=b.actor.actor_id;
    const {room}=store.inboxAction(writer,{action:"create",title:"Test",members:[reader],client_thread_id:"one"}) as {room:string};
    store.inboxAction(reader,{action:"agree",thread_id:room});
    const send=(body:string,replyToMessageId:string|null=null)=>store.sendMessage({threadId:room,senderActorId:writer,body,replyToMessageId}).message;
    const context=send("not selected");
    const text="line one\n"+"sample 🌿".repeat(80)+"\nlast line";
    const message=send(text,context.message_id);
    const ref={thread_id:room,message_id:message.message_id,updated_at:message.updated_at};
    const star=(action:string)=>store.inboxAction(reader,{action,...ref});
    const list={action:"list_starred_text"};
    const read={action:"read_starred_text",...ref};
    const api=async(token:string,body:object,status=200)=>{
      const r=await gateway.dispatch({method:"POST",path:"/v1/platform/im/inbox",headers:{authorization:"Bearer "+token},body});
      expect(r.status).toBe(status);
      return r.body;
    };
    star("star");
    expect(await api(b.session_token,list)).toEqual({items:[{...ref,preview:Array.from(text).slice(0,160).join("")}]});
    expect(await api(b.session_token,read)).toEqual({body:text});
    expect(store.inboxAction(reader,read)).toEqual({body:text});
    expect(await api(a.session_token,list)).toEqual({items:[]});
    await api(a.session_token,{...read,actor_id:reader},403);
    await api("invalid",read,401);
    await api(b.session_token,{...read,message_id:context.message_id},403);
    await api(b.session_token,{...read,thread_id:"other"},403);
    star("unstar");
    await api(b.session_token,read,403);
    star("star");
    const {message:edited}=store.editMessage({messageId:message.message_id,actorId:writer,body:"new text"});
    await api(b.session_token,read,403);
    const fresh={...read,updated_at:edited.updated_at};
    expect(await api(b.session_token,fresh)).toEqual({body:"new text"});
    store.retractMessage({messageId:message.message_id,actorId:writer});
    await api(b.session_token,fresh,403);
    expect(await api(b.session_token,list)).toEqual({items:[]});
    const next={thread_id:room,message_id:context.message_id,updated_at:context.updated_at};
    store.inboxAction(reader,{action:"star",...next});
    store.removeMemberFromThread({actorId:reader,threadId:room,targetHandleOrActorId:reader});
    expect(await api(b.session_token,list)).toEqual({items:[]});
    await api(b.session_token,{...read,...next},403);
  } finally {gateway.close();}
});

it("limits unavailable stars to owner-scoped handles and rechecks access before reuse", async () => {
  const gateway = new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,
    allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try {
    const store = gateway.platformStore;
    const db = store.getDatabaseHandle();
    db.exec("CREATE TABLE im_stars(actor TEXT NOT NULL, room TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(actor,message))");
    const user = (handle:string) => store.registerHumanAccount({handle,display_name:handle,password:"Example-13579!"});
    const a = user("hostuser"), b = user("guestuser");
    const owner = a.actor.actor_id, reader = b.actor.actor_id;
    store.inbox.enable();
    const {room} = store.inboxAction(owner,{action:"create",title:"Private",members:[reader],client_thread_id:"group"}) as {room:string};
    store.inboxAction(reader,{action:"agree",thread_id:room});
    const upload = store.createUpload({uploaderActorId:owner,threadId:room,filename:"route.txt",
      mimeType:"text/plain",contentBase64:Buffer.from("confidential route").toString("base64")});
    const attachments = [{kind:"file",title:upload.filename,upload_id:upload.upload_id}];
    const message = store.sendMessage({threadId:room,senderActorId:owner,body:"studio",attachments}).message;
    const input = {thread_id:room,message_id:message.message_id};
    db.prepare("INSERT INTO im_stars(actor,room,message) VALUES(?,?,?)").run(reader,room,message.message_id);
    store.inbox.enable();
    const post = async (token:string, body:object) => {
      const res = await gateway.dispatch({method:"POST",path:"/v1/platform/im/inbox",headers:{authorization:"Bearer "+token},body});
      expect(res.status).toBe(200);
      return res.body;
    };
    const list = (star_id?:string) => post(b.session_token,{action:"favorites",star_id});
    const initial = await list() as {items:{star_id:string}[]};
    const id = initial.items[0]?.star_id;
    if(!id)throw Error("missing star handle");
    expect(initial.items).toMatchObject([{status:"available",body:"studio",attachments:[{filename:"route.txt"}]}]);
    expect(await list(id)).toEqual(initial);
    store.inboxAction(owner,{action:"star",...input});
    expect(await post(a.session_token,{action:"favorites",star_id:id})).toEqual({items:[]});
    expect(await post(a.session_token,{action:"unstar",star_id:id})).toEqual({ok:true});
    const forbidden = {items:[{star_id:id,status:"forbidden"}]};
    const block = {blocker_actor_id:owner,blocked_actor_id:reader};
    store.governance.blockActor(block);
    expect(await list(id)).toEqual(forbidden);
    expect(store.inbox.state(reader).stars).toEqual([]);
    expect(()=>store.getUploadRawForActor(upload.upload_id,reader)).toThrow();
    expect(()=>store.sendMessage({threadId:room,senderActorId:reader,body:"reuse",attachments})).toThrow();
    store.governance.unblockActor(block);
    expect(await list()).toEqual(initial);
    expect(store.getUploadRawForActor(upload.upload_id,reader).data.toString()).toBe("confidential route");
    const second = store.sendMessage({threadId:room,senderActorId:owner,body:"second"}).message;
    store.inboxAction(reader,{action:"star",thread_id:room,message_id:second.message_id});
    store.retractMessage({messageId:second.message_id,actorId:owner});
    expect(await list()).toEqual({items:[{star_id:expect.any(String),status:"retracted"},...initial.items]});
    store.removeMemberFromThread({actorId:owner,threadId:room,targetHandleOrActorId:reader});
    expect(store.getMessageByIdForViewer(message.message_id,reader)).toBeNull();
    expect(()=>store.getUploadMetadataForActor(upload.upload_id,reader)).toThrow();
    expect(await list()).toEqual({items:[{star_id:expect.any(String),status:"forbidden"},...forbidden.items]});
    expect(await list(id)).toEqual(forbidden);
    for(let n=0;n<2;n++)expect(await post(b.session_token,{action:"unstar",star_id:id})).toEqual({ok:true});
    expect(await list(id)).toEqual({items:[]});
    store.inboxAction(reader,{action:"unstar",thread_id:room,message_id:second.message_id});
    expect(await list()).toEqual({items:[]});
    expect(store.inbox.state(owner).stars).toEqual([message.message_id]);
    expect(store.getMessageByIdForViewer(message.message_id,owner)?.body).toBe("studio");
  } finally {gateway.close();}
});

it("separates group history, new interactions and quiet delivery for a blocked pair", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
  try {
    const store = gateway.platformStore;
    store.inbox.enable();
    const register = (handle: string) =>
      store.registerHumanAccount({ handle, display_name: handle, password: "Groups-254-Aa" });
    const a = register("group_reader"), b = register("group_author"), c = register("group_member");
    const reader = a.actor.actor_id, author = b.actor.actor_id, member = c.actor.actor_id;
    const api = (token: string, path: string, body: object) => gateway.dispatch({
      path: "/v1/platform/" + path, method: "POST", body, headers: { authorization: "Bearer " + token },
    });
    const agents = [];
    for (const user of [a,b]) {
      const result = await api(user.session_token, "bots", {
        display_name: "Assistant", bot_engine: "local_oar", oar_runtime_family: "codex",
        default_permission_profile: "read_only_probe",
      });
      const bot = (result.body as { bot: { actor_id: string; handle: string } }).bot;
      store.openDraftAgent(user.actor.actor_id, bot.actor_id);
      agents.push(bot);
    }
    const pair = store.runAtomicTransaction(() => store.inbox.createIntroduction("pair", reader, author));
    const { room } = store.inboxAction(reader, {
      action: "create", title: "Project", members: [author,member], client_thread_id: "three",
    }) as {room: string};
    for (const actor of [author,member]) store.inboxAction(actor,{ action: "agree", thread_id: room });
    const summary = (threadId: string, actor = reader) => store.getThreadSummaryForActor(threadId,actor);
    expect(summary(pair).members.filter(m=>m.kind==="bot")).toHaveLength(2);
    const history = (threadId: string, viewerActorId: string) => store.listThreadMessages({ threadId,viewerActorId }).messages;
    const send = (senderActorId: string, body: string) => store.sendMessage({threadId:pair,senderActorId,body}).message;
    const left = send(reader,"first message");
    const right = send(author,"second message");
    const bot = agents[0];
    if (!bot) throw new Error("Missing bot");
    const placeholder = store.createBotPlaceholderMessage({threadId:pair,botActorId:bot.actor_id,body:"waiting"}).message;
    const job = store.enqueueRunnerBotJob({
      threadId:pair,botMessageId:placeholder.message_id,jobKind:"execute",botActorId:bot.actor_id,
      botHandle:bot.handle,prompt:"waiting",oarRuntimeFamily:"codex",permissionProfile:"read_only_probe",
    });
    const count = history(pair,reader).length;
    for (const threadId of [room,pair]) store.markThreadRead({threadId,actorId:reader});
    const block = { blocker_actor_id: reader, blocked_actor_id: author };
    store.governance.blockActor(block);
    expect(store.getRunnerBotJob(job.job_id).status).toBe("stopped");
    expect(() => history(pair,member)).toThrow();
    for (const [user,own] of [[a,left],[b,right]] as const) {
      const actorId = user.actor.actor_id;
      const path = "im/threads/" + pair;
      const post = (body:object) => api(user.session_token,path+"/messages",body);
      expect(summary(pair,actorId).is_read_only).toBe(true);
      expect(history(pair,actorId).map(m=>m.body)).toEqual(expect.arrayContaining([left.body,right.body]));
      expect((await post({body:"new"})).status).toBe(403);
      expect((await post({body:"reply",reply_to_message_id:own.message_id})).status).toBe(403);
      expect((await api(user.session_token,path+"/typing",{is_typing:true})).status).toBe(403);
      expect(() => store.toggleMessageReaction({actorId,messageId:own.message_id,emoji:"👍"})).toThrow();
      expect(() => store.editMessage({actorId,messageId:own.message_id,body:"edit"})).toThrow();
      expect(() => store.createUpload({threadId:pair,uploaderActorId:actorId,filename:"test.txt",contentBase64:"YQ=="})).toThrow();
      expect(() => store.inboxAction(actorId,{action:"pin",thread_id:pair,message_id:own.message_id})).toThrow();
    }
    for (const actor of agents) expect(() => send(actor.actor_id,"late work")).toThrow();
    expect(history(pair,reader)).toHaveLength(count);
    expect(summary(pair)).toMatchObject({unread_count:0,unread_alert_count:0});
    expect(() => store.createOrGetDirectThread(reader,b.actor.handle)).toThrow();
    expect(() => store.createOrGetDirectThread(author,a.actor.handle)).toThrow();

    const events: unknown[] = [];
    gateway.platformEvents.subscribe(reader, event=>{ if (event.type==="im.message.created") events.push(event.payload); });
    const before = gateway.platformEvents.getLatestSeq();
    const path = "im/threads/" + room + "/messages";
    const text = "@group_reader time has changed";
    const response = await api(b.session_token,path,{body:text});
    expect(response.status,JSON.stringify(response.body)).toBe(201);
    expect(events).toMatchObject([{silent:true,message:{body:text}}]);
    expect(gateway.platformEvents.getEventsSince(before,reader).map(e=>e.payload))
      .toContainEqual(expect.objectContaining({silent:true,message:expect.objectContaining({body:text})}));
    expect(summary(room)).toMatchObject({
      is_read_only:false,unread_count:1,unread_mention_count:0,unread_alert_count:0,last_message:{body:text},
    });
    const other = "@group_reader acknowledged";
    expect((await api(c.session_token,path,{body:other})).status).toBe(201);
    expect(summary(room)).toMatchObject({unread_count:2,unread_mention_count:1,unread_alert_count:1});
    const latest = store.listThreadMessages({threadId:room,viewerActorId:reader,limit:1});
    expect(latest.messages[0]?.body).toBe(other);
    expect(latest.has_older).toBe(true);
    const seq = latest.messages[0]?.seq;
    if (seq === undefined) throw new Error("Missing sequence");
    expect(store.listThreadMessages({threadId:room,viewerActorId:reader,beforeSeq:seq,limit:1}).messages[0]?.body).toBe(text);
    expect(store.listThreadMessages({threadId:room,viewerActorId:reader,afterSeq:seq-1}).has_older).toBe(true);
    expect(store.markThreadRead({threadId:room,actorId:reader,lastReadSeq:seq-2}).unread_count).toBe(2);
    store.removeMemberFromThread({threadId:room,actorId:member,targetHandleOrActorId:member});
    expect(() => history(room,member)).toThrow();
    expect(gateway.platformEvents.getEventsSince(before,member).filter(e=>e.type==="im.message.created")).toEqual([]);
    expect(summary(room).is_read_only).toBe(true);
    expect((await api(b.session_token,path,{body:"not delivered"})).status).toBe(403);
    store.governance.unblockActor(block);
    expect(gateway.platformEvents.getEventsSince(before,reader).map(e=>e.payload))
      .toContainEqual(expect.objectContaining({silent:true,message:expect.objectContaining({body:text})}));
    expect(summary(room)).toMatchObject({is_read_only:false,unread_count:2,unread_mention_count:1,unread_alert_count:1});
    store.updateMessageStreaming({messageId:placeholder.message_id,body:"late",streamingState:"final"});
    expect(history(pair,reader)).toHaveLength(count);
    expect(history(pair,reader).at(-1)?.body).toBe("waiting");
    expect(send(reader,"new consent").body).toBe("new consent");
  } finally {
    gateway.close();
  }
});
