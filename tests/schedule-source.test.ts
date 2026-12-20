import { specialistService } from "../services/api/src/specialists.js";
import { specialistEngine } from "../services/api/src/specialist-execution.js";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { SchedulePlan } from "../services/api/src/managed-schedules.js";
import { checkSnapshot, checkSource, generateSchedule, readScheduleSource, scheduleAssistantKey, scheduleOptions }
  from "../services/api/src/schedule-source.js";

let gateway: BotCampApiGateway;
afterEach(() => {
  gateway?.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.now();
  const cloud = vi.fn(async (_input: unknown, _init?: RequestInit) => {
    const data = JSON.stringify({ choices: [{ delta: { content: "private-model-result" } }] });
    return new Response("data: " + data + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false,
    defaultBrowserPrincipalId: null, cloudLlmFetch: cloud,
  });
  const store = gateway.platformStore;
  const register = (handle:string) => store.registerHumanAccount({
    handle, display_name:handle, password:"Example-Report-829",
  });
  const a = register("report_owner"), b = register("report_peer");
  const owner = a.actor.actor_id, peer = b.actor.actor_id;
  expect(scheduleOptions(store, owner).assistants[0]?.handle).toBe("doc_helper");
  store.inbox.enable();
  const {room} = store.inboxAction(peer, {
    action:"create", title:"team", members:[owner], client_thread_id:"team",
  }) as {room:string};
  store.inboxAction(owner, { action:"agree", thread_id:room });
  const plan:SchedulePlan = {
    source:"group", source_id:room, target:room, bot_handle:"doc_helper", title:"my-private-title",
    instruction:"my-private-instruction", cadence_kind:"weekly", weekday:5, run_time_local:"17:00",
    timezone:"Asia/Shanghai", end_at:"", grant_until:"", purpose:"report",
  };
  const read = (p:SchedulePlan=plan) => readScheduleSource(store,owner,p,now-1000,now);
  return {store, owner, peer, room, plan, now, read, cloud, session:a.session_token, otherSession:b.session_token};
}

it("reads current source text under membership, excludes private context and its own previous posts", async () => {
  const {store, owner, peer, room, plan, read, now} = setup();
  expect(scheduleOptions(store,owner).groups).toContainEqual({id:room,name:"team"});
  const dm=store.createOrGetDirectThread(owner,"doc_helper").thread.thread_id;
  store.sendMessage({threadId:dm,senderActorId:owner,body:"private-chat"});
  store.sendMessage({threadId:room,senderActorId:"act_bot_doc_writer",body:"previous report"});
  const m=store.sendMessage({threadId:room,senderActorId:peer,body:"obsolete"}).message;
  store.retractMessage({messageId:m.message_id,actorId:peer});
  expect((await read()).lines).toEqual([]);
  const update=store.sendMessage({threadId:room,senderActorId:owner,body:"已找到设计师"}).message;
  const snapshot=await read();
  expect(snapshot.lines).toEqual(["已找到设计师"]);
  expect(snapshot.suggest).toContain("未确认前");
  const report=await generateSchedule(store,owner,plan,snapshot.lines,"run");
  expect(report.external).toContain("已找到设计师");
  expect(report.external).not.toContain("private");
  expect(report.executor).toBe("doc_helper");
  const recheck=()=>checkSnapshot(store,owner,plan,snapshot.fingerprint,now-1000,now);
  recheck();
  store.retractMessage({messageId:update.message_id,actorId:owner});
  expect(recheck).toThrow(/撤回/);
  await expect(read({...plan,target:"different-room"})).rejects.toThrow();
  await expect(read({...plan,source:"tasks",source_id:""})).rejects.toThrow();
  await expect(read({...plan,source:"matches",target:"",source_id:""})).rejects.toThrow(/意图/);
  store.removeMemberFromThread({threadId:room,actorId:peer,targetHandleOrActorId:owner});
  await expect(read()).rejects.toThrow();
  expect(()=>checkSource(store,owner,plan)).toThrow();
});

it("checks GitHub itself on a silent group and distinguishes no changes, failures and revoked access", async () => {
  const {read,plan} = setup();
  const gh:SchedulePlan={...plan,source:"github",source_id:"example/repo"};
  const fetch=vi.spyOn(globalThis,"fetch")
    .mockResolvedValueOnce(Response.json([{sha:"a123456789",commit:{message:"fix: important\nprivate body"}}]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(new Response(null,{status:403}))
    .mockRejectedValueOnce(new Error("offline"));
  await expect(read({...gh,source_id:"../invalid"})).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect((await read(gh)).lines).toEqual(["a123456 · fix: important"]);
  expect(fetch.mock.calls[0]?.[0]).toMatch(/^https:\/\/api.github.com\/repos\/example\/repo\/commits\?/);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({redirect:"error",credentials:"omit"});
  expect((await read(gh)).lines).toEqual([]);
  await expect(read(gh)).rejects.toMatchObject({retryable:true});
  await expect(read(gh)).rejects.toThrow(/不可访问/);
  await expect(read(gh)).rejects.toMatchObject({retryable:true});
});

it("waits for a real paired-device receipt, refuses offline and revoked devices", async () => {
  const {store, owner, peer, plan} = setup();
  const bot=store.createBotActor({ownerActorId:owner,displayName:"tester",botEngine:"local_oar",oarRuntimeFamily:"codex"});
  const p={...plan,bot_handle:bot.handle};
  const generate=()=>generateSchedule(store,owner,p,["shared source"],"local");
  expect(scheduleOptions(store,peer).assistants.map(a=>a.handle)).not.toContain(bot.handle);
  await expect(generate()).rejects.toThrow(/配对/);
  const {short_code}=store.createRunnerPairIntent({ownerActorId:owner});
  const {device_id}=store.exchangeRunnerPairCode({shortCode:short_code});
  expect(scheduleAssistantKey(store,owner,p)).toBeTruthy();
  await expect(generate()).rejects.toMatchObject({retryable:true});
  store.v55Execution.notePoll(device_id);
  const pending=generate();
  const job=store.claimNextRunnerBotJob(device_id,owner,false,true).job;
  if(!job)throw new Error("no scheduled job");
  expect(job).toMatchObject({permission_profile:"read_only_probe",source_project_dir:null,thread_id:null});
  expect(job.prompt).toContain("shared source");
  store.completeRunnerJob({jobId:job.job_id,leaseEpoch:job.lease_epoch,assistantText:"private runner answer"});
  const response=await pending;
  expect(response.result).toBe("private runner answer");
  expect(response.external).not.toContain("private");
  store.revokePairedDeviceCredential({deviceId:device_id});
  expect(()=>scheduleAssistantKey(store,owner,p)).toThrow(/配对/);
});

it("uses only the chosen provider and never republishes a cloud response or retries uncertain charges", async () => {
  const {store, owner, plan, cloud, session} = setup();
  const patched=await gateway.dispatch({method:"PATCH",path:"/v1/platform/ai/providers/prov_openai",
    headers:{authorization:"Bearer "+session},body:{api_key:"sk-test-report-key"}});
  expect(patched.status).toBe(200);
  const bot=store.createBotActor({ownerActorId:owner,displayName:"cloud",botEngine:"cloud_api",
    cloudProviderId:"prov_openai",cloudModel:"example-model"});
  const p={...plan,bot_handle:bot.handle};
  const generate=(id:string)=>generateSchedule(store,owner,p,["shared source"],id,gateway.cloudLlmDriver);
  const response=await generate("cloud");
  expect(response.result).toBe("private-model-result");
  expect(response.external).toContain("shared source");
  expect(response.external).not.toContain("private");
  expect(cloud).toHaveBeenCalledTimes(1);
  cloud.mockRejectedValueOnce(new Error("timeout"));
  await expect(generate("cloud-2")).rejects.toMatchObject({uncertain:true});
  expect(cloud).toHaveBeenCalledTimes(2);
});

it("collects only the owner's own private deliveries and rechecks confirmed matches without new searches", async () => {
  const {store,owner,peer,read,plan,session,otherSession,now}=setup();
  for(const id of [peer,owner]){
    const title=id===owner?"own delivery":"other delivery";
    const {thread}=store.createOrGetDirectThread(id,"doc_helper",{clientThreadId:"private_"+id,title});
    store.createWorkspaceTask({threadId:thread.thread_id,title,goal:title,requestedByActorId:id,
      assignedBotActorId:"act_bot_doc_writer",status:"delivered"});
    store.notices.settings(id,{timezone:"Asia/Shanghai"});
  }
  const p:SchedulePlan={...plan,source:"tasks",source_id:"",target:""};
  const deliveries=await read(p);
  expect(deliveries.lines).toEqual([expect.stringContaining("own delivery")]);
  expect((await generateSchedule(store,owner,p,deliveries.lines,"private")).external).toBe("");
  async function rank(token:string,body:unknown){
    const response=await gateway.dispatch({method:"POST",path:"/v1/platform/botrank",body,
      headers:{authorization:"Bearer "+token,"content-type":"application/json"}});
    expect(response.status).toBe(200);
    return response.body as {draftId:string};
  }
  let otherIntent="";
  const text="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
  for(const token of [session,otherSession]){
    const {draftId}=await rank(token,{kind:"preview",text,domain:"sport",role:"buddy"});
    const alias=token===session?"player_one":"player_two";
    await rank(token,{kind:"publish",draftId,summary:text,alias,disclosed:[],confirmed:true});
    if(token===otherSession)otherIntent=draftId;
  }
  const matching:SchedulePlan={...p,source:"matches"};
  expect((await read(matching)).lines).toEqual([]);
  await rank(session,{kind:"list"});
  const snapshot=await read(matching);
  expect(snapshot.lines).toEqual([expect.stringContaining("player_two")]);
  await rank(otherSession,{kind:"pause",intentId:otherIntent,confirmed:true});
  expect(()=>checkSnapshot(store,owner,matching,snapshot.fingerprint,now-1000,now)).toThrow();
});

it("uses only enabled specialist methods for private results and invalidates a changed version", async () => {
  const {store,owner,peer,plan}=setup();
  const service=specialistService(store,owner,gateway.cloudLlmDriver,()=>true);
  const request={action:"save",name:"周报助手",description:"private instructions",confirmed:true,enabled:true,
    methods:["简洁短句，风险优先"],references:["private note"],examples:["private example"],memories:[]};
  const save=async (fields:Record<string,unknown>)=>(await service.request({...request,...fields}) as
    {assistant:{id:string;version:number}}).assistant;
  const {id,version}=await save({client_id:"profile1"});
  const p={...plan,bot_handle:"specialist:"+id};
  const has=(actor:string)=>scheduleOptions(store,actor).assistants.some(a=>a.handle===p.bot_handle);
  expect(has(owner)).toBe(true);
  expect(has(peer)).toBe(false);
  const identity=()=>scheduleAssistantKey(store,owner,p);
  const first=identity();
  const issue=()=>generateSchedule(store,owner,p,["完成甲","风险乙","完成丙","完成丁"],"special");
  const report=await issue();
  expect(report.executor).toBe(p.bot_handle);
  expect(report.result).toMatch(/风险乙.*\n.*完成甲/);
  expect(report.result).not.toMatch(/private|完成丁/);
  expect(report.external).toContain("完成丁");
  expect(report.external).not.toMatch(/private|风险优先/);
  const updated=await save({id,version,client_id:"profile2",methods:["统计"]});
  expect(identity()).not.toBe(first);
  await save({id,version:updated.version,client_id:"profile3",enabled:false});
  expect(has(owner)).toBe(false);
  await expect(issue()).rejects.toThrow(/停用/);
});

it("drops a specialist's in-flight cloud reply after revocation and sends no chat history to the model", async () => {
  const {store,owner,cloud,plan}=setup();
  const provider=store.createCloudProvider({createdByActorId:owner,displayName:"Test",protocol:"openai_compatible",
    baseUrl:"https://model.example.com/v1",defaultModel:"example",apiKey:"test-secret-value"});
  const bot=store.createBotActor({ownerActorId:owner,displayName:"author",botEngine:"cloud_api",
    cloudProviderId:provider.provider_id,systemPrompt:"private bot rules"});
  store.openDraftAgent(owner,bot.actor_id);
  const service=specialistService(store,owner,gateway.cloudLlmDriver,()=>true);
  const request={action:"save",name:"周报助手",description:"private instructions",confirmed:true,enabled:true,
    methods:["简洁短句"],references:["private note"],examples:["private example"],memories:[],
    engineId:specialistEngine(store,owner).id};
  const {assistant}=await service.request({...request,client_id:"profile4"}) as {assistant:{id:string;version:number}};
  const p={...plan,bot_handle:"specialist:"+assistant.id,target:"",instruction:"整理周报"};
  const issue=()=>generateSchedule(store,owner,p,["approved facts"],"special",gateway.cloudLlmDriver);
  expect((await issue()).result).toBe("private-model-result");
  const body=String(cloud.mock.calls[0]?.[1]?.body);
  expect(body).toContain("approved facts");
  expect(body).not.toContain("private");
  cloud.mockImplementationOnce(async()=>{
    await service.request({...request,id:assistant.id,version:assistant.version,enabled:false,client_id:"profile5"});
    return Response.json({choices:[{message:{content:"late response"}}]});
  });
  await expect(issue()).rejects.toThrow(/授权/);
  expect(cloud).toHaveBeenCalledTimes(2);
});
