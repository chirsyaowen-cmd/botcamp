import { expect, it } from "vitest";
import { draftSession } from "./helpers/post-draft-session.js";
import { postSourceAllowed, recentPostSources } from "../services/api/src/post-draft-source.js";

it("uses only authorized completed CLI receipts, checks ownership and stops on source withdrawal", async () => {
  const {gateway,store,owner,peer,device,post,ask,complete,peek} = await draftSession();
  try {
    const path = "platform/post-drafts";
    const schedule = () => gateway.cliMemoryService.getOverview(owner.id).pulse_schedule;
    expect(schedule().enabled).toBe(false);
    const first = await ask();
    expect(first.status).toBe(200);
    expect(schedule()).toMatchObject({enabled:false,next_run_at:null});
    expect(recentPostSources(store,owner.id)).toEqual([]);
    const job = await complete();
    const candidates = recentPostSources(store,owner.id);
    expect(candidates.map(c=>c.body).sort()).toEqual(["动画已经完成。","阅读页正在招募体验者。","原型已经上线。"].sort());
    expect(candidates.every(c=>c.agentName==="Codex" && c.jobId===job.job_id)).toBe(true);
    expect(JSON.stringify(candidates)).not.toMatch(/NEVER_SHOW|alice@|token=|私有事项/);
    expect(recentPostSources(store,peer.id)).toEqual([]);
    const site = candidates.find(c=>c.intentId==="site");
    const film = candidates.find(c=>c.intentId==="film");
    const room = job.thread_id;
    if (!site || !film || !room) throw Error("Expected two sourced notes and a callback room");
    expect(postSourceAllowed(store,peer.id,film)).toBe(false);
    expect(postSourceAllowed(store,owner.id,{...site,deviceId:"wrong_device"})).toBe(false);
    expect(postSourceAllowed(store,owner.id,{...site,key:film.key})).toBe(false);
    expect(store.inbox.managed(room)).toBe(false);
    expect(()=>store.addMembersToThread({threadId:room,actorId:owner.id,handles:["review_peer"]})).toThrow();
    expect(()=>store.getThreadSummaryForActor(room,peer.id)).toThrow();
    // The callback itself collects drafts while the UI is closed.
    const stored = store.getDatabaseHandle().prepare("SELECT COUNT(*) AS n FROM private_post_drafts WHERE owner=?").get(owner.id);
    expect(stored?.n).toBe(3);
    const before = await peek();
    const configured = gateway.cliMemoryService.updatePulseSchedule({ownerActorId:owner.id,enabled:true,runTimeLocal:"14:30"});
    expect(configured.overview.pulse_schedule.enabled).toBe(true);
    expect((await ask()).status).toBe(200);
    await complete();
    expect(await peek()).toEqual(before);
    expect(schedule()).toMatchObject({enabled:true,run_time_local:"14:30"});
    const item = before.find(c=>c.kind==="recruit");
    if (!item) throw Error("Expected a reviewable draft");
    const preview = await post(path,{kind:"preview",id:item.id,version:item.version});
    expect(preview.status).toBe(200);
    for (const [id,body] of [["site",{status:"completed"}],["film",{summary:"动画已经完成，不公开。"}]] as const) {
      const updated = await gateway.dispatch({method:"PATCH",path:"/v1/platform/cli-memory/intents/"+id,
        headers:owner.headers,body});
      expect(updated.status).toBe(200);
    }
    expect(postSourceAllowed(store,owner.id,site)).toBe(false);
    expect(postSourceAllowed(store,owner.id,film)).toBe(false);
    const token = (preview.body as {preview:{token:string}}).preview.token;
    expect((await post(path,{kind:"publish",id:item.id,version:item.version,token,confirmed:true})).status).toBe(403);
    expect((await peek()).map(c=>c.body)).toEqual(["原型已经上线。"]);
    expect((await post("platform/runner/unpair",{device_id:device.device_id})).status).toBe(200);
    expect(await peek()).toEqual([]);
    expect(recentPostSources(store,owner.id)).toEqual([]);
  } finally {
    gateway.close();
  }
},30_000);

it("rechecks a context-only draft against subsequently withheld notes before publication",async()=>{
  const {gateway,owner,post,ask,complete,peek}=await draftSession();
  try {
    expect((await ask()).status).toBe(200);
    await complete();
    const item=(await peek()).find(d=>d.body.includes("原型"));
    if (!item) throw Error("Expected a context-only suggestion");
    const {id,version}=item;
    const path="platform/post-drafts";
    const preview=await post(path,{kind:"preview",id,version});
    const {token}=(preview.body as {preview:{token:string}}).preview;
    const update=await gateway.dispatch({method:"PATCH",path:"/v1/platform/cli-memory/intents/film",
      headers:owner.headers,body:{title:"原型已经上线",summary:"原型已经上线。不要公开。"}});
    expect(update.status).toBe(200);
    expect((await post(path,{kind:"publish",id,version,token,confirmed:true})).status).toBe(403);
    expect((await peek()).some(d=>d.id===id)).toBe(false);
  } finally { gateway.close(); }
},30_000);
