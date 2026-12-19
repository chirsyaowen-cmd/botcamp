import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { draftSession } from "./helpers/post-draft-session.js";

const route="platform/post-drafts";

it("binds one preview to one revision, author and authorized work receipt across clients",async()=>{
  const {gateway,store,owner,peer,post,ask,complete,peek}=await draftSession();
  const server=gateway.createNodeHttpServer();
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const address=server.address();
    if (!address || typeof address==="string") throw Error("Missing test port");
    const apiUrl="http://127.0.0.1:"+address.port;
    const cli=(input?:object,session=owner.token)=>runCollabCli(["post-drafts","--api-url",apiUrl,"--token",session,
      ...(input?["--json",JSON.stringify(input)]:[])]);
    const bridge=(kind:"collect"|"status",main_id="act_bot_doc_writer")=>new LocalReverseMcpBridge({
      apiUrl,collaboration:{sessionToken:owner.token,projectIds:[],personal:{postDrafts:{kind,main_id}}},
    });
    const invoke=(b:LocalReverseMcpBridge,args:object={},name="personal.post_drafts")=>b.handleMcpJsonRpcMessage({
      id:1,jsonrpc:"2.0",method:"tools/call",params:{name,arguments:args},
    });
    const forbidden={error:{data:{http_status:403}}};
    const scoped=bridge("collect");
    expect(await invoke(scoped)).toMatchObject(forbidden);
    expect((await post("platform/social/posts",{body:"旧客户端"})).status).toBe(400);
    expect((await post(route,{kind:"review",family:"codex",confirmed:false})).status).toBe(400);
    const firstReview=await ask();
    expect(firstReview.status).toBe(200);
    expect((await ask()).body).toEqual(firstReview.body);
    await complete();
    const original=await peek();
    expect(original).toHaveLength(3);
    expect(await cli()).toMatchObject({ok:true,data:{items:original}});
    expect(await cli(undefined,peer.token)).toMatchObject({ok:true,data:{items:[]}});
    expect(await invoke(scoped)).toMatchObject({result:{structuredContent:{pending:3}}});
    expect(await invoke(bridge("status","other"))).toMatchObject(forbidden);
    expect(await invoke(scoped,{confirmed:true})).toMatchObject(forbidden);
    expect(await invoke(scoped,{},"personal.publish_confirmed")).toMatchObject(forbidden);
    const selection=original.find(item=>item.body.includes("动画"));
    if (!selection) throw Error("Missing sample");
    const {id,version}=selection;
    const preview={kind:"preview",id,version};
    const first=await post(route,preview);
    expect(first.status).toBe(200);
    const old=(first.body as {preview:{token:string}}).preview.token;
    expect((await post(route,preview,peer.headers)).status).toBe(403);
    const edit={kind:"save",id,version,body:"短片的第一稿已完成。",quote:null};
    expect(await cli(edit)).toMatchObject({ok:true,data:{item:{version:2,body:edit.body}}});
    expect((await post(route,edit)).status).toBe(409);
    const publish={kind:"publish",id,version,token:old,confirmed:true};
    expect((await post(route,publish)).status).toBe(409);
    expect((await ask()).status).toBe(200);
    await complete();
    const current=await peek();
    expect(current).toHaveLength(3);
    expect(current.find(item=>item.id===id)).toMatchObject({body:edit.body,version:2});
    const fresh=await post(route,{...preview,version:2});
    const proof=(fresh.body as {preview:{token:string;body:string;author:string}}).preview;
    expect(proof).toMatchObject({body:edit.body+"\n\n整理助手 · Codex",author:owner.actor.display_name});
    const confirm={...publish,version:2,token:proof.token};
    for (const forged of [{...confirm,token:old},{...confirm,body:"替换"},{...confirm,confirmed:false}])
      expect((await post(route,forged)).status).toBe(403);
    expect((await post(route+"/assistant",confirm)).status).toBe(403);
    expect((await post(route,confirm,peer.headers)).status).toBe(403);
    expect((await post("platform/social/posts",{...confirm,body:proof.body})).status).toBe(400);
    const [sent,again]=await Promise.all([post(route,confirm),post(route,confirm)]);
    expect(sent.status).toBe(200);
    const {post:published}=sent.body as {post:{post_id:string;body:string}};
    expect(again.body).toMatchObject({post:published});
    expect(await cli(confirm)).toMatchObject({ok:true,data:{post:published,replayed:true}});
    expect(published.body).toBe(proof.body);
    expect(store.getSocialPostById(published.post_id,peer.id)?.body).toBe(proof.body);
    expect(JSON.stringify(published)).not.toMatch(/NEVER_SHOW|阅读页|原型|体验者|pd_|memory_markdown/);
    const other=original.find(item=>item.kind==="recruit");
    if (!other) throw Error("Missing second sample");
    expect((await post(route,{kind:"discard",id:other.id,version:other.version,confirmed:true})).status).toBe(200);
    expect((await ask()).status).toBe(200);
    await complete();
    expect(await peek()).toHaveLength(1);
    expect(await invoke(scoped)).toMatchObject({result:{structuredContent:{pending:1}}});
    expect(await cli({kind:"revoke",confirmed:true})).toMatchObject({ok:true,data:{enabled:false}});
    expect(await invoke(scoped)).toMatchObject(forbidden);
    expect(await peek()).toEqual([]);
    expect((await post(route,confirm)).status).toBe(403);
    expect(store.getSocialPostById(published.post_id,peer.id)?.body).toBe(proof.body);
    store.revokeSessionToken(owner.token);
    expect(await cli()).toMatchObject({ok:false,error:{code:"UNAUTHORIZED"}});
    expect(await invoke(scoped)).toMatchObject({error:{data:{http_status:401}}});
  } finally {
    server.close();
    gateway.close();
  }
},45_000);

it("checks access to the selected artifact at save, preview and delivery time",async()=>{
  const {gateway,store,owner,peer,post,ask,complete,peek,register}=await draftSession();
  try {
    const member=await register("draft_reader");
    const {room}=store.inboxAction(peer.id,{action:"create",title:"Creative",members:[owner.id,member.id],
      client_thread_id:randomUUID()}) as {room:string};
    for (const actor of [owner,member]) store.inboxAction(actor.id,{action:"agree",thread_id:room});
    store.updateThreadMemberRole({threadId:room,actorId:peer.id,targetHandleOrActorId:owner.id,role:"admin"});
    const task=store.createWorkspaceTask({threadId:room,title:"任务",goal:"交付",
      requestedByActorId:peer.id,assignedBotActorId:"act_bot_doc_writer",status:"delivered",
      artifacts:[{filename:"answer.md",language:"markdown",content:"selected quotation",summary:"private"}]});
    const file=task.artifacts[0];
    if (!file) throw Error("Missing file");
    expect((await ask()).status).toBe(200);
    await complete();
    const item=(await peek())[0];
    if (!item) throw Error("Missing draft");
    const quote={task_id:task.task_id,artifact_id:file.artifact_id,revision:1,content:file.content};
    const edit={kind:"save",id:item.id,version:item.version,body:item.body,quote};
    expect((await post(route,{...edit,quote:{...quote,content:"wrong"}})).status).toBe(409);
    expect((await post(route,edit)).status).toBe(200);
    const preview={kind:"preview",id:item.id,version:2};
    const result=await post(route,preview);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({preview:{quote:file.content}});
    const {token}=(result.body as {preview:{token:string}}).preview;
    const remove=await gateway.dispatch({method:"DELETE",path:"/v1/platform/im/threads/"+room+"/members/"+owner.actor.handle,
      headers:peer.headers,body:{}});
    expect(remove.status).toBe(200);
    expect((await post(route,preview)).status).toBe(403);
    expect((await post(route,{...preview,kind:"publish",confirmed:true,token})).status).toBe(403);
    expect(JSON.stringify(await peek())).not.toContain(file.content);
    expect((await post(route,{...edit,version:2,quote:null})).status).toBe(200);
  } finally { gateway.close(); }
},30_000);

it("does not accept queued work after revocation and reports an unavailable CLI",async()=>{
  const {gateway,owner,post,ask,peek,worker,device}=await draftSession();
  try {
    expect((await ask()).status).toBe(200);
    expect((await post(route,{kind:"revoke",confirmed:true})).status).toBe(200);
    expect((await post("runner/jobs/claim",{},worker)).body).toMatchObject({job:null});
    expect((await post("platform/runner/unpair",{device_id:device.device_id},owner.headers)).status).toBe(200);
    expect((await ask()).status).toBe(409);
    expect(await peek()).toEqual([]);
  } finally { gateway.close(); }
},30_000);

it.each(["revoke","unpair"])("requires a new authorized receipt to resume a saved draft after %s and invalidates its preview",async(mode)=>{
  const {gateway,post,ask,complete,peek,pairRunner,device}=await draftSession();
  try {
    expect((await ask()).status).toBe(200);
    await complete();
    const drafts=await peek();
    const saved=drafts.find(d=>d.body.includes("动画"));
    const removed=drafts.find(d=>d.kind==="recruit");
    if (!saved || !removed) throw Error("Missing review examples");
    const {id,version}=saved;
    const body="我为动画完成了第一版演示。";
    expect((await post(route,{kind:"save",id,version,body,quote:null})).status).toBe(200);
    const preview=await post(route,{kind:"preview",id,version:version+1});
    const {token}=(preview.body as {preview:{token:string}}).preview;
    expect((await post(route,{kind:"discard",id:removed.id,version:removed.version,confirmed:true})).status).toBe(200);
    if (mode==="unpair") {
      expect((await post("platform/runner/unpair",{device_id:device.device_id})).status).toBe(200);
    } else {
      expect((await post(route,{kind:"revoke",confirmed:true})).status).toBe(200);
    }
    expect(await peek()).toEqual([]);
    const replacement=mode==="unpair" ? await pairRunner() : undefined;
    expect(await peek()).toEqual([]);
    expect((await ask()).status).toBe(200);
    expect(await peek()).toEqual([]);
    await complete(replacement?.worker);
    const fresh=await peek();
    expect(fresh).toHaveLength(2);
    expect(fresh.find(d=>d.id===id)).toMatchObject({body,version:version+2});
    expect(fresh.some(d=>d.id===removed.id)).toBe(false);
    expect(await peek()).toEqual(fresh);
    const prior={kind:"publish",id,version:version+1,token,confirmed:true};
    expect((await post(route,prior)).status).toBe(409);
    expect((await post(route,{...prior,version:version+2})).status).toBe(403);
    expect((await post(route,{kind:"preview",id,version:version+2})).status).toBe(200);
  } finally { gateway.close(); }
},30_000);

it("uses the same block boundary for confirmed drafts, manual posts and event replay",async()=>{
  const {gateway,owner,peer,post,ask,complete,peek,register}=await draftSession();
  const stops:Array<()=>void>=[];
  try {
    const reader=await register("independent_reader");
    expect((await ask()).status).toBe(200);
    await complete();
    const item=(await peek()).find(row=>row.kind==="progress");
    if (!item) throw Error("Expected a completed item");
    const {id,version}=item;
    const preview=await post(route,{kind:"preview",id,version});
    const {token}=(preview.body as {preview:{token:string}}).preview;
    expect((await post("platform/blocks",{blocked_actor_id:peer.id})).status).toBe(201);
    const events=gateway.platformEvents;
    const since=events.getLatestSeq();
    function subscribe(actor:string) {
      const messages:string[]=[];
      stops.push(events.subscribe(actor,event=>messages.push(JSON.stringify(event))));
      return messages;
    }
    const fromOwner=subscribe(owner.id), fromPeer=subscribe(peer.id), publicStream=subscribe(reader.id);
    const input={kind:"publish",id,version,confirmed:true,token};
    const result=await post(route,input);
    expect(result.status).toBe(200);
    expect((await post(route,input)).body).toMatchObject({replayed:true});
    const manual=await post("platform/social/posts",{confirmed:true,author_actor_id:peer.id,client_post_id:randomUUID(),
      body:"Independent filming update",draft_source:null},peer.headers);
    expect(manual.status).toBe(201);
    const first=(result.body as {post:{post_id:string}}).post.post_id;
    const second=(manual.body as {post:{post_id:string}}).post.post_id;
    for (const [account,live,hidden] of [[owner,fromOwner,second],[peer,fromPeer,first]] as const) {
      expect(live.join(" ")).not.toContain(hidden);
      expect(JSON.stringify(events.getEventsSince(since,account.id))).not.toContain(hidden);
    }
    for (const key of [first,second]) {
      expect(publicStream.filter(row=>row.includes(key)&&row.includes("social.post.created"))).toHaveLength(1);
      expect(JSON.stringify(events.getEventsSince(since,reader.id))).toContain(key);
    }
    expect(publicStream.join(" ")).not.toMatch(/NEVER_SHOW|memory_markdown|pd_/);
  } finally {
    for (const stop of stops) stop();
    gateway.close();
  }
},30_000);
