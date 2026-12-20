import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { TimelineRoom } from "../services/api/src/agent-timeline.js";

it("keeps old private group drafts editable after restart and rechecks membership before replay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-legacy-"));
  const open = () => new BotCampApiGateway({
    platformDbPath:join(dir, "tasks.sqlite"), allowDevImpersonation:false, defaultBrowserPrincipalId:null,
    autoSeedPlatform:false, cleanWorkspaceBootstrap:false,
  });
  let gateway = open();
  try {
    const account = (handle:string) => gateway.platformStore.registerHumanAccount({
      handle, display_name:handle, password:randomUUID(),
    });
    const mine = account("legacy_owner");
    const peer = account("legacy_guest");
    async function post<T>(path:string, body:object, status = 200, token = mine.session_token) {
      const result = await gateway.dispatch({method:"POST", path:"/v1/platform/" + path,
        headers:{authorization:"Bearer " + token, "content-type":"application/json"}, body});
      expect(result.status, JSON.stringify(result.body)).toBe(status);
      return result.body as T;
    }
    const main_id = "act_bot_doc_writer";
    const timeline = "im/main-agent/timeline", turn = "im/main-agent/turn";
    const read = async () => {
      await gateway.botOrchestrator.waitForIdle();
      return (await post<{rooms: TimelineRoom[]}>(timeline, {main_id, action:"read"})).rooms;
    };

    // Create and revise using the original group workflow without any new routing metadata.
    const {thread:{thread_id}} = await post<{thread:{thread_id:string}}>("im/threads", {
      thread_kind:"group", title:"宣传片口播", description:"personal-task-v1", member_handles:["doc_helper"],
    }, 201);
    await post("im/threads/" + thread_id + "/messages", {
      body:"@doc_helper /task 写一篇宣传片口播", client_message_id:"legacy-original",
    }, 201);
    await gateway.botOrchestrator.waitForIdle();
    const first = gateway.platformStore.listWorkspaceTasks().find(t => t.thread_id === thread_id);
    if (!first || !first.artifacts[0]) throw Error("Missing original delivery");
    const task_id = first.task_id;
    await post("workspace/tasks/" + task_id + "/revise", {feedback:"把结尾换成“开机了！”"});
    await gateway.botOrchestrator.waitForIdle();
    const previous = gateway.platformStore.getWorkspaceTask(task_id);
    expect(previous).toMatchObject({revision:2, status:"delivered"});
    expect(previous.artifacts[0]?.content).toContain("开机了！");
    gateway.close();
    gateway = open();
    gateway.platformStore.inbox.enable();

    const rooms = await read();
    expect(rooms).toHaveLength(1);
    const original = rooms[0]?.messages.find(m => m.sender.actor_id === main_id && m.task_card?.task_id === task_id);
    if (!original) throw Error("Missing legacy message");
    expect(original.draft_activity).toBeUndefined();
    expect(rooms[0]?.draft?.revision_history).toEqual(previous.revision_history);
    const quote = {main_id, task_thread_id:thread_id, reply_to_message_id:original.message_id,
      client_message_id:"legacy-quote", body:"把结尾缩短",
      draft_source:{task_id, artifact_id:first.artifacts[0].artifact_id, revision:1, expected_revision:2}};
    await post(turn, quote, 403, peer.session_token);
    for (const invalid of [{expected_revision:1}, {artifact_id:"other-artifact"}]) {
      await post(turn, {...quote, client_message_id:randomUUID(), draft_source:{...quote.draft_source, ...invalid}}, 409);
    }
    await post(turn, quote);
    await post(turn, quote);
    const [updated] = await read();
    expect(updated?.draft).toMatchObject({task_id, thread_id, revision:3, status:"delivered"});
    expect(updated?.draft?.revision_history?.slice(0, 2)).toEqual(previous.revision_history);
    expect(updated?.draft?.revision_history?.[2]?.source_revision).toBe(1);
    const edited = updated?.draft?.artifacts[0]?.content ?? "";
    expect(edited).not.toContain("开机了！");
    expect(edited.length).toBeLessThan(first.artifacts[0].content.length);
    expect(updated?.messages.filter(m => m.body === quote.body)).toHaveLength(1);

    const follow = {main_id, client_message_id:"legacy-natural", body:"把昨天口播第一版的结尾换成“周五再见！”"};
    await post(turn, follow);
    const [continued] = await read();
    expect(continued?.draft).toMatchObject({task_id, thread_id, revision:4, status:"delivered"});
    expect(continued?.draft?.artifacts[0]?.content).toContain("周五再见！");
    expect(continued?.draft?.revision_history?.[3]?.source_revision).toBe(1);

    gateway.platformStore.addMembersToThread({actorId:mine.actor.actor_id, threadId:thread_id, handles:[peer.actor.handle]});
    expect(await read()).toEqual([]);
    await post(timeline, {main_id, action:"read", thread_id}, 403);
    await post(turn, quote, 403);
    await post(turn, follow, 403);
    await post(turn, {...quote, client_message_id:"legacy-shared", draft_source:{...quote.draft_source, expected_revision:4}}, 403);
    expect(gateway.platformStore.getWorkspaceTask(task_id).revision).toBe(4);
  } finally {
    gateway.close();
    rmSync(dir, {recursive:true, force:true});
  }
});
