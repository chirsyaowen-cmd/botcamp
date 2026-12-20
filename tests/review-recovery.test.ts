import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { ReviewRecovery } from "../services/api/src/review-recovery.js";

let store: PlatformStore;
let root: string;
afterEach(() => {
  store.close();
  rmSync(root, {recursive: true, force: true});
});

function fixture() {
  root = mkdtempSync(join(tmpdir(), "review-restart-"));
  const open = () => {
    store = new PlatformStore({dbPath: join(root, "store.db"), autoSeed: false});
    return new ReviewRecovery(store);
  };
  const recovery = open();
  const owner = store.registerHumanAccount({handle:"author",display_name:"作者",password:"Recovery-Test-932!"}).actor.actor_id;
  const bot = (handle: string) => store.createBotActor({ownerActorId:owner,handle,displayName:handle,
    botEngine:"local_oar",oarRuntimeFamily:"codex"});
  const main = bot("writer");
  const helper = bot("reviewer");
  const threadId = store.createOrGetDirectThread(owner, main.handle).thread.thread_id;
  const {message} = store.sendMessage({threadId,senderActorId:owner,body:"请核对功能"});
  const task = store.createWorkspaceTask({threadId, messageId:message.message_id, requestedByActorId:owner,
    assignedBotActorId:main.actor_id,title:"稿件",goal:message.body,status:"delivered"});
  const save = () => recovery.defer(task,message,{bot_id:helper.actor_id,device_id:"device",grant_id:"grant",
    scope_hash:"scope",excerpt_id:null,prompt:"question",job_id:null});
  save();
  const draft = store.createBotPlaceholderMessage({threadId,botActorId:main.actor_id,
    replyToMessageId:message.message_id,body:"初稿，尚未核实",streamingState:"final",taskId:task.task_id}).message;
  const dispatch = vi.fn(() => {
    const {review} = store.createWorkspaceTaskReview({taskId:task.task_id,reviewerBotActorId:helper.actor_id,
      triggeredBy:"auto_handoff",status:"queued"});
    return store.enqueueRunnerBotJob({taskId:task.task_id,threadId,botActorId:helper.actor_id,
      botHandle:helper.handle,ownerActorId:owner,targetDeviceId:"device",oarRuntimeFamily:"codex",
      permissionProfile:"read_only_probe",prompt:"question",reviewId:review.review_id});
  });
  const restart = () => {store.close(); return open();};
  return {recovery,owner,save,task,draft,dispatch,restart};
}

it("recovers once across restarts and persists one private reply for a committed receipt", () => {
  const {recovery,owner,save,draft,dispatch,restart} = fixture();
  save();
  recovery.reconcile(dispatch,{owner,device:"other"});
  expect(dispatch).not.toHaveBeenCalled();
  const resumed = restart();
  resumed.reconcile(dispatch);
  resumed.reconcile(dispatch);
  const job = dispatch.mock.results[0]?.value;
  expect(resumed.validJob(job)).toBe(true);
  store.getDatabaseHandle().prepare("UPDATE runner_bot_jobs SET status='completed' WHERE job_id=?").run(job.job_id);
  store.updateWorkspaceTaskReview({reviewId:job.review_id,status:"completed",summary:"功能已上线，日期未核实",verdict:"comment"});
  const notices = restart().reconcile(dispatch);
  expect(notices).toHaveLength(1);
  expect(notices[0]?.owner).toBe(owner);
  expect(notices[0]?.message.reply_to?.message_id).toBe(draft.message_id);
  expect(notices[0]?.message.body).toContain("日期未核实");
  expect(restart().reconcile(dispatch)).toHaveLength(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("does not repeat an uncertain execution after losing the Runner lease", () => {
  const {recovery,dispatch,restart} = fixture();
  recovery.reconcile(dispatch);
  store.getDatabaseHandle().exec("UPDATE runner_bot_jobs SET status='running', lease_epoch=1, lease_expires_at='2000-01-01T00:00:00.000Z'");
  store.sweepExpiredRunnerJobLeases();
  expect(restart().reconcile(dispatch)[0]?.message.body).toContain("未再次执行");
  expect(restart().reconcile(dispatch)).toHaveLength(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it.each(["accepted","stopped","stop_requested","failed","verification_required"])("leaves %s work alone", status => {
  const {recovery,dispatch,task} = fixture();
  store.getDatabaseHandle().prepare("UPDATE workspace_tasks SET status=? WHERE task_id=?").run(status,task.task_id);
  expect(recovery.reconcile(dispatch)).toHaveLength(0);
  expect(dispatch).not.toHaveBeenCalled();
});

it("rejects a changed draft before dispatch and after the queue is populated", () => {
  const {recovery,dispatch,draft} = fixture();
  recovery.reconcile(dispatch);
  store.updateMessageStreaming({messageId:draft.message_id,body:"全新文案",streamingState:"final"});
  expect(recovery.validJob(dispatch.mock.results[0]?.value)).toBe(false);
  expect(recovery.reconcile(dispatch)[0]?.message.body).toContain("新版尚未核实");
  expect(recovery.reconcile(dispatch)).toHaveLength(0);
});

it.each([false,true])("only the owner can cancel recovery (dispatched=%s)", queued => {
  const {recovery,dispatch,owner,task,restart} = fixture();
  if (queued) recovery.reconcile(dispatch);
  expect(recovery.cancel("other",task.task_id)).toBeNull();
  expect(recovery.cancel(owner,task.task_id)?.settled).toBe(true);
  expect(restart().reconcile(dispatch)).toHaveLength(0);
  expect(dispatch).toHaveBeenCalledTimes(queued ? 1 : 0);
  if (queued) expect(store.getRunnerBotJob(dispatch.mock.results[0]?.value.job_id).status).toBe("stopped");
});

it("compares the saved draft with the delivered body before allocating a read", () => {
  const {recovery,dispatch,draft,restart} = fixture();
  recovery.reconcile(() => "waiting");
  store.updateMessageStreaming({messageId:draft.message_id,body:"更新内容",streamingState:"final"});
  expect(restart().reconcile(dispatch)[0]?.message.body).toContain("新版尚未核实");
  expect(dispatch).not.toHaveBeenCalled();
});
