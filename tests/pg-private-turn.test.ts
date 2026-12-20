import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { RunnerBotJobView } from "../services/api/src/platform-store.js";
import { openPostgres, pgNative } from "../services/api/src/storage/postgres.js";

const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function fixture() {
  if (!url || !["127.0.0.1","localhost","[::1]"].includes(new URL(url).hostname)) throw Error("Use an isolated PG server");
  const schema = "private_" + randomUUID().replaceAll("-","");
  const blobDirectory = mkdtempSync(join(tmpdir(),"private-turn-"));
  const db = openPostgres({url,schema,createSchema:"exclusive"});
  cleanup.push(() => {
    try { pgNative(db,"DROP SCHEMA " + schema + " CASCADE"); }
    finally { db.close(); rmSync(blobDirectory,{recursive:true,force:true}); }
  });
  const gateway = () => {
    const app = new BotCampApiGateway({deploymentMode:"saas",autoSeedPlatform:false,cleanWorkspaceBootstrap:true,
      allowDevImpersonation:false,postgres:{url,schema,createSchema:false,blobDirectory}});
    cleanup.push(() => app.closeAndDrain());
    return app;
  };
  const origin = gateway(), peer = gateway();
  const store = origin.platformStore;
  const owner = store.registerHumanAccount({handle:"author",display_name:"Author",password:randomUUID()}).actor.actor_id;
  const bot = store.createBotActor({ownerActorId:owner,displayName:"审阅",botEngine:"local_oar",oarRuntimeFamily:"codex"});
  const pair = () => store.exchangeRunnerPairCode({shortCode:store.createRunnerPairIntent({ownerActorId:owner}).short_code});
  const device = pair(), other = pair();
  const input = {ownerActorId:owner,botActorId:bot.actor_id,deviceId:device.device_id,prompt:"PRIVATE_INSTRUCTIONS",
    expiresAt:new Date(Date.now()+60_000).toISOString()};
  const call = (path: string, body?: object, target=device, app=peer) => app.dispatch({
    method:body ? "POST":"GET",path:"/v1/runner/jobs/"+path,
    headers:{"x-device-credential":target.credential_token},...(body ? {body} : {}),
  });
  const claim = async (target=device,app=peer) => {
    const result=await call("claim",{v55_text_only:true},target,app);
    expect(result.status,JSON.stringify(result.body)).toBe(200);
    return (result.body as {job:RunnerBotJobView|null}).job;
  };
  const queue = store.v55Execution;
  return {db,origin,peer,queue,device,other,input,call,claim,gateway};
}

it.runIf(url)("routes one private turn across gateways without publishing instructions, credentials or output",async()=>{
  const {db,origin,peer,queue,device,other,input,call,claim}=fixture();
  let checks=0;
  const {jobId,close}=queue.enqueuePrivateTurn(input,()=>{checks++;return true;});
  expect(peer.platformStore.getRunnerBotJob(jobId)).toMatchObject({prompt:"",status:"queued"});
  expect(JSON.stringify(origin.platformStore.listActiveRunnerBotJobs(input.ownerActorId))).not.toContain(input.prompt);
  expect(await claim(other)).toBeNull();
  expect(peer.platformStore.claimNextRunnerBotJob(device.device_id,input.ownerActorId,false,true).job).toBeNull();
  const jobs=await Promise.all([claim(),claim()]);
  expect(jobs.filter(Boolean)).toHaveLength(1);
  const job=jobs.find(Boolean);
  if (!job) throw Error("No claim");
  expect(job).toMatchObject({job_id:jobId,prompt:input.prompt,lease_epoch:1,target_device_id:device.device_id});
  expect(job.task_grant_token).toBeTruthy();
  expect(checks).toBeGreaterThan(1);
  const afterClaim=checks;
  expect((await call(jobId+"/status",undefined,other)).status).toBe(403);
  expect((await call(jobId+"/status",undefined,other,origin)).status).toBe(403);
  expect(checks).toBe(afterClaim);
  expect(()=>peer.platformStore.reportRunnerJobProgress({jobId,leaseEpoch:1,summary:"foreign"})).toThrow();
  expect(()=>peer.platformStore.failRunnerJob({jobId,leaseEpoch:1,errorMessage:"foreign"})).toThrow();
  expect((await call(jobId+"/status")).body).toMatchObject({status:"claimed",stop_requested:false});
  expect(checks).toBeGreaterThan(afterClaim);
  expect((await call(jobId+"/progress",{lease_epoch:0})).status).toBe(409);
  expect((await call(jobId+"/progress",{lease_epoch:1})).body).toMatchObject({accepted:true});
  expect(peer.platformStore.renewRunnerDeviceJobLeases({deviceId:device.device_id,activeJobs:[job]})).toBe(0);
  const receipt={assistant_text:"PRIVATE_REPLY",lease_epoch:1};
  expect((await call(jobId+"/complete",{...receipt,artifacts:[{}]})).status).toBe(422);
  const response=await call(jobId+"/complete",receipt);
  expect(response.body).toEqual({ok:true,replayed:false});
  expect((await call(jobId+"/complete",receipt)).body).toEqual({ok:true,replayed:true});
  expect(queue.read(jobId)).toMatchObject({status:"completed",text:receipt.assistant_text});
  expect(peer.platformStore.v55Execution.read(jobId).text).toBeNull();
  expect(pgNative(db,"SELECT prompt,output_text FROM runner_bot_jobs JOIN v55_execution_jobs USING(job_id) WHERE job_id=$1",
    [jobId]).rows[0]).toEqual({prompt:"",output_text:null});
  expect(pgNative(db,"SELECT * FROM __bc_private_turn").rows).toHaveLength(0);
  close();
  expect(queue.read(jobId).text).toBeNull();
},60000);

it.runIf(url)("rechecks the original live callback at claim, status and completion and leaves unrelated jobs available",async()=>{
  const {origin,peer,queue,device,input,call,claim}=fixture();
  let active=true;
  const denied=queue.enqueuePrivateTurn(input,()=>active);
  active=false;
  expect(await claim()).toBeNull();
  expect(queue.read(denied.jobId).status).toBe("canceled");
  denied.close();
  active=true;
  const running=queue.enqueuePrivateTurn(input,()=>active);
  const local=await claim(device,origin);
  expect(local?.job_id).toBe(running.jobId);
  active=false;
  expect((await call(running.jobId+"/status")).body).toMatchObject({stop_requested:true});
  expect((await call(running.jobId+"/stopped",{lease_epoch:1})).status).toBe(200);
  running.close();
  active=true;
  const late=queue.enqueuePrivateTurn(input,()=>active);
  expect((await claim())?.job_id).toBe(late.jobId);
  active=false;
  expect((await call(late.jobId+"/complete",{assistant_text:"late",lease_epoch:1})).status).toBe(409);
  expect(queue.read(late.jobId).text).toBeNull();
  late.close();
  const other=queue.enqueuePrivateTurn(input,()=>true);
  const normal=queue.enqueue({...input,executionKey:"ordinary-1",prompt:"normal"});
  expect((await claim())?.job_id).toBe(normal);
  expect((await claim())?.job_id).toBe(other.jobId);
  expect((await call(other.jobId+"/fail",{lease_epoch:1,error_message:"SENSITIVE"})).status).toBe(200);
  expect(peer.platformStore.getRunnerBotJob(other.jobId).error_message).not.toContain("SENSITIVE");
  other.close();
},60000);

it.runIf(url)("skips an offline origin without claiming, canceling or blocking work from a live gateway",async()=>{
  const {db,queue,peer,input,claim,gateway}=fixture();
  const offline=gateway();
  const prefix=offline.platformStore.v55Execution.privatePrefix;
  await offline.closeAndDrain();
  // Simulate a queued job left behind by an abrupt process exit. Its owner
  // key is no longer available and even a gateway restart cannot acquire it.
  const id=queue.enqueue({...input,executionKey:prefix+randomUUID()});
  const pending=claim();
  await expect.poll(()=>pgNative(db,"SELECT id FROM __bc_private_turn WHERE request IS NOT NULL").rows.length).toBe(1);
  const entry = JSON.stringify(pgNative(db,"SELECT * FROM __bc_private_turn").rows);
  for (const sensitive of [id,input.ownerActorId,input.deviceId,input.prompt]) expect(entry).not.toContain(sensitive);
  const ordinary=queue.enqueue({...input,executionKey:"ordinary-after-outage"});
  expect((await claim())?.job_id).toBe(ordinary);
  expect(await pending).toBeNull();
  expect(peer.platformStore.getRunnerBotJob(id)).toMatchObject({status:"queued",lease_epoch:0,prompt:""});
  expect(pgNative(db,"SELECT * FROM __bc_private_turn").rows).toHaveLength(0);
  const live=queue.enqueuePrivateTurn(input,()=>true);
  expect((await claim())?.job_id).toBe(live.jobId);
  live.close();
  pgNative(db,"UPDATE v55_execution_jobs SET expires_at='2000-01-01T00:00:00.000Z' WHERE job_id=$1",[id]);
  expect(await claim()).toBeNull();
  expect(peer.platformStore.getRunnerBotJob(id).status).toBe("stopped");
},60000);
