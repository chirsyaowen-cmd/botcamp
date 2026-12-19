import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { V55Action, V55Home, V55IntentInput } from "../packages/contracts/src/index.js";
import { LocalBotJobWorker } from "../apps/runner/src/bot-job-worker.js";
import { BotCampApiGateway, type RunnerBotJobView } from "../services/api/src/index.js";
import { ownerRecords } from "../services/api/src/collaboration-records.js";

let gw: BotCampApiGateway;
const endpoint = "/v1/platform/collaboration";
const day = 86_400_000;
afterEach(() => { gw?.close(); vi.useRealTimers(); });

function setup() {
  vi.useFakeTimers({toFake:["Date"]});
  gw = new BotCampApiGateway({deploymentMode:"saas", cleanWorkspaceBootstrap:true,
    autoSeedPlatform:false, allowDevImpersonation:false });
  const store = gw.platformStore;
  const person = (handle: string) => {
    const {actor, session_token} = store.registerHumanAccount({
      handle, display_name:handle, password:"V55-test-local!2026",
    });
    const ownerActorId = actor.actor_id;
    const botId = store.createBotActor({ ownerActorId, displayName:handle+"助手", botEngine:"local_oar",
      oarRuntimeFamily:"codex", a2aCardVisibility:"private", systemPrompt:"PRIVATE_LOCAL" }).actor_id;
    const pair = store.createRunnerPairIntent({ownerActorId});
    const device = store.exchangeRunnerPairCode({shortCode:pair.short_code});
    const headers = {authorization:"Bearer " + session_token};
    const runner = {"x-device-credential":device.credential_token};
    const request = async (body?: V55Action, status=200) => {
      const res = await gw.dispatch({ method:body ? "POST" : "GET", path:endpoint, headers,
        ...(body ? {body}:{}),
      });
      expect(res.status, JSON.stringify(res.body).slice(0,500)).toBe(status);
      return res.body as V55Home;
    };
    const claim = async () => {
      const res = await gw.dispatch({method:"POST", path:"/v1/runner/jobs/claim", headers:runner,
        body:{v55_text_only:true}});
      expect(res.status).toBe(200);
      return (res.body as {job: RunnerBotJobView | null}).job;
    };
    const execute = async (text: string) => {
      const job = await claim();
      if (!job) throw new Error("Missing step");
      expect(job.job_kind).toBe("v55_text");
      expect(job.prompt).not.toContain("PRIVATE_LOCAL");
      expect(job.owner_actor_id).toBe(ownerActorId);
      expect(job.claimed_by_device_id).toBe(device.device_id);
      const res = await gw.dispatch({method:"POST",path:`/v1/runner/jobs/${job.job_id}/complete`,
        headers:{...runner, "x-task-grant-token":job.task_grant_token ?? ""}, body:{assistant_text:text, lease_epoch:job.lease_epoch, artifacts:[], has_source_changes:false}});
      expect(res.status, JSON.stringify(res.body).slice(0,400)).toBe(200);
      return job.prompt;
    };
    // Real Runner polling and HTTP handlers. Only the device-local model is replaced by a fixture.
    const responses: string[] = [];
    const prompts: string[] = [];
    const worker = new LocalBotJobWorker({
      apiUrl:"https://test.invalid", deviceCredential:device.credential_token,
      defaultSourceProjectDir:"/not-mounted", env:{}, v55TextSettings:{localModel:"test", localPort:"9921"},
      fetchImpl:async (url,init) => {
        const path = new URL(String(url));
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (path.origin === "http://127.0.0.1:9921") {
          expect(path.pathname).toBe("/v1/chat/completions");
          expect(new Headers(init?.headers).get("authorization")).toBeNull();
          prompts.push(JSON.stringify(body));
          const text = responses.shift();
          if (!text) throw new Error("unexpected model call");
          return Response.json({choices:[{finish_reason:"stop",message:{role:"assistant",content:text}}]});
        }
        if (path.origin !== "https://test.invalid") throw new Error("unexpected destination");
        const result = await gw.dispatch({
          method:init?.method === "GET" ? "GET" : "POST", path:path.pathname, body,
          headers:Object.fromEntries(new Headers(init?.headers).entries()),
        });
        return Response.json(result.body,{status:result.status});
      },
    });
    const run = async (answer:string) => {
      responses.push(answer);
      expect((await worker.pollOnce()).status).toBe("completed");
    };
    return { request, claim, execute, run, prompts, handle, ownerActorId, selection:{botId,deviceId:device.device_id,provider:"codex" as const} };
  };
  const a = person("v55_creator");
  const b = person("v55_peer");
  const intent = (host:boolean, lifetime = 15 * day):V55IntentInput => ({
    alias:host ? "产品方" : "活动方", goal:host ? "增长" : "实操课",
    offers:host ? ["试用产品"] : ["社群成员"], needs:host ? ["试用团队"] : ["实操课题"],
    availability:"本周", term:"either", modes:["workshop"], confirmed:true,
    proof:"仅匹配用的资料",
    sharing:{audience:"members", relay:["goal","offers","needs","availability"], identity:"alias",
      prechat:true, expiresAt:new Date(Date.now()+lifetime).toISOString()},
  });
  async function invite(hostLifetime?: number, guestLifetime?: number) {
    await a.request({kind:"save",intent:intent(true,hostLifetime)});
    const listing = await b.request({kind:"save",intent:intent(false,guestLifetime)});
    const match = listing.discovery.opportunities[0];
    expect(match?.status).toBe("verified");
    if (!match) throw new Error("No reciprocal offer");
    const sent = await a.request({kind:"invite",opportunityId:match.opportunityId,text:"一起做一次工作坊"});
    const id = sent.projects[0]?.id;
    if (!id) throw new Error("No invitation");
    return id;
  }
  async function room() {
    const projectId = await invite();
    await b.request({kind:"accept",projectId});
    await a.request({kind:"message",projectId,text:"@青禾 @海星 请写活动手册"});
    return projectId;
  }
  function tick() {
    vi.setSystemTime(Date.now()+5000);
    gw.runMaintenanceSweep();
  }
  return {a,b,person,room,invite,intent,tick};
}

describe("V55 two-party collaboration through the gateway", () => {
  it("keeps identical project aliases separate, with only authorized drafts on each side", async () => {
    const {a,b,person,room,tick,intent} = setup();
    const second = person("v55_other");
    const projectId = await room();
    const history = (who:typeof a) => ownerRecords(gw.platformStore,who.ownerActorId);
    const finish = async (peer:typeof a,id:string,text:string) => {
      for (const user of [a,peer]) await user.request({kind:"grant",projectId:id,round:1,...user.selection});
      await a.execute("双方各写一页");
      tick();
      await a.execute("体验指南。后续说明不写入协作记录。");
      await peer.execute(text+"，联系人 help@example.com");
      tick();
      await a.execute("手册");
      tick();
      await peer.execute("复核意见");
      tick();
      const hash = (await peer.request()).projects[0]?.artifact?.hash;
      if (!hash) throw Error("Missing joint revision");
      const draft = history(peer)[0];
      expect(draft).toMatchObject({partner:"产品方",contribution:expect.stringContaining(text),
        partnerWork:expect.stringContaining("体验指南")});
      for (const user of [a,peer]) await user.request({kind:"approve",projectId:id,round:1,hash});
      expect(history(peer)).toMatchObject([{id:draft?.id}]);
    };
    expect(history(a)).toEqual([]);
    await finish(b,projectId,"第一份报名表");
    expect(history(second)).toEqual([]);
    expect(ownerRecords(gw.platformStore,a.ownerActorId,true)).toEqual([]);
    const [first] = history(a);
    expect(first).toMatchObject({partner:"活动方",title:expect.stringContaining("活动手册")});
    expect(first?.id).not.toEqual(history(b)[0]?.id);
    const match=(await second.request({kind:"save",intent:intent(false)})).discovery.opportunities[0];
    if(!match)throw Error("Missing second opportunity");
    const invited = await a.request({kind:"invite",opportunityId:match.opportunityId,text:"另一期"});
    const other = invited.projects.find(p=>p.phase==="invited")?.id;
    if(!other)throw Error("Missing second project");
    await second.request({kind:"accept",projectId:other});
    await a.request({kind:"message",projectId:other,text:"@青禾 @海星 制作手册"});
    await finish(second,other,"第二份报名表");
    const both = history(a);
    expect(both.map(r=>r.partner)).toEqual(["活动方","活动方"]);
    expect(new Set(both.map(r=>r.partnerKey)).size).toBe(2);
    for (const secret of [b.ownerActorId,second.ownerActorId,b.handle,second.handle,"复核意见","后续说明","help@example.com"]) {
      expect(JSON.stringify(both)).not.toContain(secret);
    }
    gw.platformStore.governance.blockActor({blocker_actor_id:b.ownerActorId,blocked_actor_id:a.ownerActorId});
    expect(history(b)).toEqual([]);
    expect(history(a)).toMatchObject([{partnerWork:expect.stringContaining("第二份报名表")}]);
  });

  it("shares only the proposal, then binds both devices, drafts, review and acceptance to one revision", async () => {
    const {a,b,person,room,tick} = setup();
    const projectId = await room();
    const stranger = person("v55_stranger");
    expect((await stranger.request()).projects).toEqual([]);
    await stranger.request({kind:"message",projectId,text:"hello"},403);
    const round = 1;
    const grant = {kind:"grant",projectId,round} as const;
    await a.request({...grant,...b.selection},403);
    await a.request({...grant,...a.selection});
    expect(await a.claim()).toBeNull();
    const guestView = (await b.request()).projects[0];
    for (const v of [a.handle, a.ownerActorId, a.selection.botId, a.selection.deviceId, "仅匹配用的资料"]) {
      expect(JSON.stringify(guestView)).not.toContain(v);
    }
    expect(guestView?.peerGranted).toBe(true);
    await b.request({...grant,...b.selection});
    expect(await b.claim()).toBeNull();
    expect(await a.execute("青禾写体验任务，海星写报名流程。")).toContain("请写活动手册");
    tick();
    expect(await b.execute("招募五支团队")).toContain("海星写报名流程");
    tick();
    expect((await a.request()).projects[0]?.phase).toBe("writing");
    await a.execute("分组试用协作工具");
    tick();
    const text = "工作坊方案 · 招募五支团队，分组试用协作工具";
    const merge = await a.execute(text);
    expect(merge).toContain("招募五支团队");
    expect(merge).toContain("分组试用协作工具");
    tick();
    expect(await b.execute("请补充可选日期")).toContain(text);
    tick();
    const host = (await a.request()).projects[0];
    const hash = createHash("sha256").update(text).digest("hex");
    expect(host?.artifact).toMatchObject({hash,text,review:"请补充可选日期",version:1});
    expect(new Set(host?.artifact?.contributions.map(c=>c.receipt)).size).toBe(2);
    const vote = {kind:"approve",projectId,hash,round} as const;
    await a.request({...vote,hash:"stale"},409);
    await a.request(vote);
    expect((await a.request(vote)).projects[0]?.phase).toBe("review");
    expect((await b.request(vote)).projects[0]?.phase).toBe("delivered");
    const last = (await a.request()).projects[0];
    expect(last?.artifact).toEqual((await b.request()).projects[0]?.artifact);
    expect(last?.myGrant).toBeNull();
    expect(last?.deliveredAt).toBeTruthy();
  });


  it("uses both actual Runner workers, reopens a rejected draft and clears all votes on v2", async () => {
    const {a,b,room,tick} = setup();
    const projectId = await room();
    await a.request({kind:"message",projectId,text:"不要发送给模型的群聊记录"});
    const build = async (round:number) => {
      for (const user of [a,b]) {
        await user.request({kind:"grant",projectId,round,...user.selection,provider:"local"});
      }
      await a.run("青禾起草体验流程，海星准备报名。");
      tick();
      await Promise.all([a.run("协作体验"),b.run("社群报名")]);
      tick();
      await a.run("活动计划第" + round + "版 · 协作体验与社群报名");
      tick();
      await b.run("复核意见 · 时间待定");
      tick();
      const project = (await a.request()).projects[0];
      if (!project?.artifact) throw new Error("revision missing");
      return project.artifact;
    };
    const v1 = await build(1);
    await a.request({kind:"approve",projectId,round:1,hash:v1.hash});
    await b.request({kind:"revise",projectId,round:1,hash:v1.hash});
    await a.request({kind:"message",projectId,text:"@青禾 @海星 请补充时间安排"});
    const v2 = await build(2);
    expect(v2).toMatchObject({version:2,mineAccepted:false,peerAccepted:false});
    expect(v2.hash).not.toBe(v1.hash);
    await a.request({kind:"approve",projectId,round:2,hash:v1.hash},409);
    const latest = (await b.request()).projects[0];
    expect(latest?.previous[0]?.text).toBe(v1.text);
    expect(a.prompts).toHaveLength(6);
    expect(b.prompts).toHaveLength(4);
    expect(b.prompts[2]).toContain(v1.text);
    expect(a.prompts[3]).toContain(v1.review);
    expect(a.prompts[5]).toContain(v1.review);
    expect(b.prompts[3]).toContain(v1.review);
    expect([...a.prompts,...b.prompts].join("")).not.toMatch(/PRIVATE_LOCAL|不要发送给模型|仅匹配用/);

    const vote = {kind:"approve",projectId,round:2,hash:v2.hash} as const;
    await a.request(vote);
    await b.request(vote);
    const message = {kind:"message",projectId} as const;
    expect((await a.request({...message,text:"@青禾 谢谢"})).projects[0]?.phase).toBe("delivered");
    const next = (await b.request({...message,text:"＠青禾 @海星 安排第二期"})).projects[0];
    expect(next).toMatchObject({
      phase:"proposal",round:3,plan:"",myGrant:null,peerGranted:false,artifact:null,deliveredAt:null,
    });
    expect(next?.previous.map(v => v.hash)).toEqual([v2.hash,v1.hash]);
    const history = () => ownerRecords(gw.platformStore,a.ownerActorId);
    const before = history();
    expect(before).toMatchObject([{title:expect.stringContaining("补充时间安排")}]);
    expect(before[0]?.title).not.toContain("第二期");
    await a.request(vote,409);
    await b.request({kind:"grant",projectId,round:2,...b.selection},409);
    expect(await a.claim()).toBeNull();
    const v3 = await build(3);
    expect(history()).toMatchObject([{id:before[0]?.id,title:expect.stringContaining("第二期")}]);
    expect(v3).toMatchObject({version:3,mineAccepted:false,peerAccepted:false});
    expect((await b.request()).projects[0]?.previous.map(v => v.hash)).toEqual([v2.hash,v1.hash]);
  });

  it("completes maximum-length steps and preserves both full drafts when JSON exceeds the Runner limit", async () => {
    const {a,b,room,tick} = setup();
    const projectId = await room();
    for (const user of [a,b]) await user.request({kind:"grant",projectId,round:1,...user.selection});
    const plan = "策".repeat(12_000);
    const first = "甲".repeat(32_000);
    const second = '乙"\\\n'.repeat(7_999) + "尾段保留";
    const merged = "合".repeat(32_000);
    const review = "审".repeat(32_000);
    await a.execute(plan);
    tick();
    expect(await a.execute(first)).toContain(plan);
    await b.execute(second);
    tick();
    const prompt = await a.execute(merged);
    expect(prompt.length).toBeLessThanOrEqual(64_000);
    const context = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
    expect(context.目标).toContain("请写活动手册");
    expect(context.参考稿[0]).toContain("中段已省略");
    expect(context.参考稿[1]).toContain("尾段保留");
    tick();
    expect(await b.execute(review)).toContain(merged);
    tick();
    const project = (await a.request()).projects[0];
    expect(project?.phase).toBe("review");
    expect(project?.artifact).toMatchObject({text:merged, review, contributions:[{text:first},{text:second}]});
    expect(project?.messages.some(m => m.from === "system" && m.text.includes("省略中段"))).toBe(true);
  });

  it.each(["plan","draftA","draftB","merge","review","none"])("applies an explicit per-step cap to %s without truncating text",async oversize=>{
    const {a,b,invite,tick}=setup();
    const projectId=await invite();
    await b.request({kind:"accept",projectId});
    await a.request({kind:"message",projectId,text:"@青禾 @海星 请写活动手册。分工、草稿、合并、复核每步不超过180字。"});
    for (const user of [a,b]) await user.request({kind:"grant",projectId,round:1,...user.selection});
    const exact="🪴".repeat(180);
    const submit=async (who:typeof a,step:string)=>{
      const prompt=await who.execute(exact+(step===oversize?"字":""));
      expect(prompt).toContain("本步最多 180 字");
      expect(prompt).not.toMatch(/限 (800|3000|5000|1000) 字/);
    };
    await submit(a,"plan");
    tick();
    if(oversize!=="plan"){
      await submit(a,"draftA");
      await submit(b,"draftB");
      tick();
      if(!oversize.startsWith("draft")){
        await submit(a,"merge");
        tick();
        if(oversize!=="merge"){
          await submit(b,"review");
          tick();
        }
      }
    }
    const project=(await b.request()).projects[0];
    if(oversize==="none"){
      expect(project?.phase).toBe("review");
      expect(project?.artifact?.text).toBe(exact);
    }else{
      expect(project?.phase).toBe("stopped");
      expect(project?.messages.at(-1)?.text).toContain("180 字");
      expect(project?.artifact).toBeNull();
      expect(await a.claim()).toBeNull();
      expect(await b.claim()).toBeNull();
    }
  });

  it.each(["不要求每步不超过180字。","请解释“每步不超过180字”。","每步不超过180字。改为每步不超过300字。","请写指南，其中每步不超过180字。"])("keeps quoted or ambiguous limits as context %s",async text=>{
    const {a,b,invite}=setup();
    const projectId=await invite();
    await b.request({kind:"accept",projectId});
    await a.request({kind:"message",projectId,text:"@青禾 @海星 写简章。"+text});
    for (const user of [a,b]) await user.request({kind:"grant",projectId,round:1,...user.selection});
    expect((await a.claim())?.prompt).toContain("限 800 字");
  });

  it("rejects an oversized plan before scheduling either draft", async () => {
    const {a,b,room,tick} = setup();
    const projectId = await room();
    for (const user of [a,b]) await user.request({kind:"grant",projectId,round:1,...user.selection});
    await a.execute("策".repeat(12_001));
    tick();
    expect((await b.request()).projects[0]?.phase).toBe("stopped");
    expect(await a.claim()).toBeNull();
    expect(await b.claim()).toBeNull();
  });

  it.each([[30_000, day], [day, 30_000]])("expires an invitation with the first intent (%i ms, %i ms)", async (host, guest) => {
    const {a,b,invite} = setup();
    const projectId = await invite(host,guest);
    const expires = Date.now() + 30_000;
    for (const user of [a,b]) {
      expect((await user.request()).projects[0]?.inviteExpiresAt).toBe(new Date(expires).toISOString());
    }
    vi.setSystemTime(expires);
    await b.request({kind:"accept",projectId},409);
    expect((await b.request()).projects).toEqual([]);
  });

  it("replaces an expired invitation on an identical retry before the next sweep", async () => {
    const {a,b,invite} = setup();
    const oldId = await invite();
    const first = (await a.request()).projects[0];
    if (!first) throw new Error("No invitation");
    const retry = {kind:"invite",opportunityId:first.opportunityId,text:first.invitation} as const;
    expect((await a.request(retry)).projects[0]?.id).toBe(oldId);
    expect(Date.parse(first.inviteExpiresAt)).toBe(Date.now() + 7 * day);
    vi.setSystemTime(Date.parse(first.inviteExpiresAt));
    const resent = await a.request(retry);
    const newId = resent.projects[0]?.id;
    if (!newId) throw new Error("No replacement invitation");
    expect(newId).not.toBe(oldId);
    expect((await b.request()).projects.map(p => p.id)).toEqual([newId]);
    await b.request({kind:"accept",projectId:oldId},403);
    expect((await b.request({kind:"accept",projectId:newId})).projects[0]?.phase).toBe("chat");
  });

  it("checks sources beyond the first discovery page, including revocation after acceptance", async () => {
    const {a,b,room,intent} = setup();
    const projectId = await room();
    // Space the new opportunities across daily pre-chat quotas.
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(Date.now() + day / 3);
      await b.request({kind:"save",intent:{...intent(false),alias:"活动方" + i}});
    }
    const home = await a.request();
    const project = home.projects[0];
    expect(project).toMatchObject({id:projectId,sourceAvailable:true});
    expect(home.discovery.nextCursor).toBeTruthy();
    expect(home.discovery.opportunities.map(o => o.opportunityId)).not.toContain(project?.opportunityId);
    const intentId = home.discovery.intents[0]?.intentId;
    if (!intentId) throw new Error("Missing source intent");
    await a.request({kind:"remove",intentId});
    for (const user of [a,b]) {
      expect((await user.request()).projects[0]).toMatchObject({id:projectId,sourceAvailable:false});
    }
  });

  it("rechecks privacy on accept and holds the door shut after an intent is removed",async()=>{
    const {a,b,invite}=setup();
    const projectId = await invite();
    await a.request({kind:"accept",projectId},403);
    await b.request({kind:"withdraw",projectId},403);
    const intentId = (await a.request()).discovery.intents[0]?.intentId;
    if (!intentId) throw new Error("missing intent");
    await a.request({kind:"remove",intentId});
    expect((await b.request()).projects).toEqual([]);
    await b.request({kind:"accept",projectId},409);
  });

  it("cancels a running step, rejects its late response, and requires fresh bilateral approval",async()=>{
    const {a,b,room,tick}=setup();
    const projectId = await room();
    const grant = {kind:"grant",projectId,round:1} as const;
    await a.request({...grant,...a.selection});
    await b.request({...grant,...b.selection});
    const pending = await a.claim();
    if (!pending) throw new Error("missing task");
    await b.request({kind:"stop",projectId,round:1});
    expect(()=>gw.platformStore.completeRunnerJob({
      jobId:pending.job_id,leaseEpoch:pending.lease_epoch,assistantText:"late",
    })).toThrow();
    await b.request({kind:"message",projectId,text:"@青禾 @海星 改一版"});
    await a.request({...grant,...a.selection},409);
    await b.request({...grant,round:2,...b.selection});
    vi.setSystemTime(Date.now()+86401_000);
    tick();
    const stopped = (await a.request()).projects[0];
    expect(stopped?.phase).toBe("stopped");
    expect(stopped?.peerGranted).toBe(false);
    expect(await a.claim()).toBeNull();
  });
});
