import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import * as delivery from "../services/api/src/schedule-delivery.js";

let gateway: BotCampApiGateway;
let dir: string;
const due = Date.parse("2026-06-12T17:00:00+08:00");
const main = "act_bot_doc_writer";

function open() {
  gateway = new BotCampApiGateway({
    platformDbPath: join(dir, "group.sqlite"), autoSeedPlatform: false,
    allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
}

beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(due-60_000);
  dir = mkdtempSync(join(tmpdir(), "blocked-queue-"));
  open();
});
afterEach(() => {
  vi.restoreAllMocks();
  gateway.close();
  vi.useRealTimers();
  rmSync(dir, {recursive:true,force:true});
});

function setup(extraMember=false) {
  const store = gateway.platformStore;
  const register = (handle:string) => store.registerHumanAccount({
    handle, display_name:handle, password:randomUUID(),
  }).actor;
  const owner = register("report_owner"), peer = register("report_peer");
  const other = extraMember ? register("report_reader") : undefined;
  const room = store.createGroupThread({
    creatorActorId:owner.actor_id, title:"Team", clientThreadId:randomUUID(),
    memberHandles:[peer.handle, "doc_helper", "data_helper", ...(other?[other.handle]:[])],
  }).thread.thread_id;
  const dm = store.createOrGetDirectThread(owner.actor_id,"doc_helper").thread.thread_id;
  const block = {blocker_actor_id:peer.actor_id, blocked_actor_id:owner.actor_id};
  const messages = (threadId:string) => gateway.platformStore.listThreadMessages({
    threadId, viewerActorId:owner.actor_id,
  }).messages.filter(m=>m.message_kind!=="system").map(m=>m.body);
  const runner = (threadId:string) => store.enqueueRunnerBotJob({
    threadId, ownerActorId:owner.actor_id, botActorId:main, botHandle:"doc_helper",
    prompt:"群周报", permissionProfile:"read_only_probe", oarRuntimeFamily:"codex",
  }).job_id;
  const plan = {
    title:"本周进展", instruction:"整理本周进展", cadence_kind:"weekly", weekday:5,
    timezone:"Asia/Shanghai", run_time_local:"17:00", bot_handle:"doc_helper", purpose:"report",
    source:"group", source_id:room, target:room, grant_until:"", end_at:"",
  };
  const draft = () => store.managedSchedules.action(owner.actor_id,null,{
    action:"draft", plan, request_id:randomUUID(),
  });
  const activate = async () => {
    await draft();
    const [schedule] = store.managedSchedules.list(owner.actor_id).items;
    if (!schedule) throw Error("Expected a draft schedule");
    await store.managedSchedules.action(owner.actor_id,schedule.schedule_id,{
      action:"confirm", confirmed:true, read:true, send:true, version:schedule.version,
    });
    return schedule.schedule_id;
  };
  return {store,owner,peer,other,room,dm,block,runner,messages,draft,activate};
}

it("revokes queued reports and grants before a retry, without an owner notice or replay after restart", async () => {
  const {store,owner,peer,room,dm,block,messages,draft,activate} = setup();
  const id = await activate();
  for (const actor of [owner,peer]) store.sendMessage({
    senderActorId:actor.actor_id, threadId:room, body:"项目进展：完成导出功能 "+actor.handle,
  });
  const history = () => gateway.platformStore.managedSchedules.history(owner.actor_id,id).items;
  const before = messages(room);
  expect(before).toHaveLength(2);
  const send = vi.spyOn(delivery,"deliverSchedule").mockImplementationOnce(()=>{
    throw Object.assign(new Error("消息服务忙"),{retryable:true});
  });
  vi.setSystemTime(due);
  await store.managedSchedules.tick(due);
  expect(history()).toMatchObject([{stage:"retry_send"}]);
  store.governance.blockActor(block);
  expect(store.getDatabaseHandle().prepare(
    "SELECT external,notice FROM managed_schedule_runs WHERE schedule_id=?",
  ).get(id)).toMatchObject({external:"",notice:"revoked"});
  expect(()=>delivery.deliverSchedule(store,owner.actor_id,room,main,"周报","forged")).toThrow();
  await expect(draft()).rejects.toThrow();
  expect(store.managedSchedules.list(owner.actor_id).items).toMatchObject([
    {status:"active",plan:{target:"",grant_until:""}},
  ]);
  store.governance.unblockActor(block);
  gateway.close();
  open();
  vi.setSystemTime(due+60_000);
  await gateway.platformStore.managedSchedules.tick();
  expect(history()).toMatchObject([{stage:"private",result:expect.stringContaining("完成导出功能")}]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(messages(room)).toEqual(before);
  expect(messages(dm)).toEqual([]);
});

it("cancels the two-person group's assistant jobs when a third human leaves, preserving unrelated queues", async () => {
  const {store,owner,other,room,dm,block,runner,messages,activate} = setup(true);
  await activate();
  const queued = runner(room), claimed = runner(room), outside = runner(dm);
  const db = store.getDatabaseHandle();
  db.prepare("UPDATE runner_bot_jobs SET status='claimed' WHERE job_id=?").run(claimed);
  const stream = store.createBotPlaceholderMessage({
    threadId:room, botActorId:main, body:"旧消息", streamingState:"streaming",
  }).message;
  store.governance.blockActor(block);
  expect(store.getRunnerBotJob(queued).status).toBe("queued");
  expect(store.managedSchedules.list(owner.actor_id).items[0]?.status).toBe("active");
  if (!other) throw Error("Expected a third human member");
  store.removeMemberFromThread({
    actorId:other.actor_id, threadId:room, targetHandleOrActorId:other.actor_id,
  });
  expect(store.getRunnerBotJob(queued).status).toBe("stopped");
  expect(store.getRunnerBotJob(claimed).status).toBe("stop_requested");
  expect(store.getRunnerBotJob(outside).status).toBe("queued");
  expect(store.getMessageByIdForViewer(stream.message_id,owner.actor_id)?.streaming_state).toBe("error");
  expect(()=>runner(room)).toThrow();
  expect(()=>store.createBotPlaceholderMessage({threadId:room,botActorId:main,body:"代发"})).toThrow();
  store.governance.unblockActor(block);
  expect(store.updateMessageStreaming({
    messageId:stream.message_id, streamingState:"final", body:"过期回复",
  })).toMatchObject({message:{body:"旧消息",streaming_state:"error"},memberActorIds:[]});
  vi.setSystemTime(due);
  await store.managedSchedules.tick();
  expect(store.managedSchedules.list(owner.actor_id).items[0]).toMatchObject({
    status:"active",plan:{target:"",grant_until:""},
  });
  expect(messages(room)).toEqual(["旧消息"]);
  expect(messages(dm)).toEqual([]);
});
