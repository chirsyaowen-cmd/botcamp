import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BotCampApiGateway, type PlatformMessageView, type WorkspaceTaskView } from "../services/api/src/index.js";

let dir: string;
let gateway: BotCampApiGateway;
let responseText = "";
const requests: string[] = [];
function open(beforeReply?: (input: string) => void) {
  return new BotCampApiGateway({
    cloudLlmFetch: async (_, init) => {
      requests.push(String(init?.body));
      beforeReply?.(String(init?.body));
      const chunk = (content: string) => "data: " + JSON.stringify({choices: [{delta: {content}}]}) + "\n\n";
      return new Response(chunk(responseText.slice(0, 2)) + chunk(responseText.slice(2)) + "data: [DONE]\n\n",
        {headers: {"content-type":"text/event-stream"}});
    },
    platformDbPath: join(dir, "drafts.sqlite"),
    allowDevImpersonation: false,
    cleanWorkspaceBootstrap: true,
    autoSeedPlatform: true,
  });
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "draft-versions-"));
  gateway = open();
});
afterEach(() => {
  gateway.close();
  rmSync(dir, { recursive: true, force: true });
});

function account(handle: string) {
  const { actor, session_token } = gateway.platformStore.registerHumanAccount({
    handle, display_name: handle, password: randomUUID(),
  });
  async function request<T>(path: string, body?: Record<string, unknown>, status = 200, patch = false) {
    const result = await gateway.dispatch({
      method: patch ? "PATCH" : body ? "POST" : "GET", path: "/v1/platform/" + path,
      headers: { authorization: "Bearer " + session_token },
      ...(body ? { body } : {}),
    });
    expect(result.status).toBe(status);
    return result.body as T;
  }
  return { id: actor.actor_id, request };
}

function comparison(task: WorkspaceTaskView, left: number, right: number) {
  const id = (revision: number) => {
    const file = task.revision_history?.find(s => s.revision === revision)?.artifacts[0];
    if (!file) throw new Error("Missing snapshot");
    return file.artifact_id;
  };
  return "workspace/tasks/" + task.task_id + "/compare?" + new URLSearchParams({
    from_artifact_id: id(left), to_artifact_id: id(right),
  }).toString();
}

it("keeps five complete drafts after restart and checks the live task grant on every read", async () => {
  const owner = account("draft_owner");
  const peer = account("draft_reader");
  const { thread } = await owner.request<{thread: {thread_id: string}}>("im/threads", {
    thread_kind: "group", title: "面试邀请", member_handles: ["doc_helper", "data_helper"],
  }, 201);
  await owner.request("im/threads/" + thread.thread_id + "/messages", {
    body: "@doc_helper /task 请写一封不超过80字的面试邀请邮件，邀请李明周五上午10点参加杭州办公室的前端工程师面试，落款是招聘组。只要正文。",
  }, 201);
  await gateway.botOrchestrator.waitForIdle();
  const list = await owner.request<{ items: WorkspaceTaskView[] }>("workspace/tasks?thread_id=" + thread.thread_id);
  const first = list.items.find(t => t.thread_id === thread.thread_id);
  if (!first) throw new Error("Missing initial draft");
  const url = "workspace/tasks/" + first.task_id;
  const read = async () => (await owner.request<{task: WorkspaceTaskView}>(url)).task;
  const times = ["周五上午10点", "周五下午2点", "周五下午3点", "周五下午4点", "周五下午5点"];
  let third;
  for (const [index, time] of times.entries()) {
    if (index) {
      await owner.request(url + "/revise", {feedback: "面试时间改为" + time + "，删除旧时间。不要出现改稿记录。"});
      await gateway.botOrchestrator.waitForIdle();
    }
    const task = await read();
    expect(task.status).toBe("delivered");
    expect(task.artifacts[0]?.content).toContain(time);
    expect(task.revision_history).toHaveLength(index + 1);
    if (index === 2) third = task.revision_history?.[2];
  }
  gateway.close();
  gateway = open();
  const task = await read();
  expect(task.revision_history?.map(s => s.revision)).toEqual([1, 2, 3, 4, 5]);
  expect(task.revision_history?.[2]).toEqual(third);
  expect(task.revision_history?.map(s => s.source_revision)).toEqual([undefined, 1, 2, 3, 4]);
  const pair = comparison(task, 2, 4);
  await peer.request(pair, undefined, 403);
  await owner.request(comparison(task, 2, 2), undefined, 400);
  const diff = await owner.request<{unified_diff: string}>(pair);
  expect(diff).toMatchObject({
    from: {revision: 2, content: task.revision_history?.[1]?.artifacts[0]?.content},
    to: {revision: 4, content: task.revision_history?.[3]?.artifacts[0]?.content},
  });
  expect(diff.unified_diff).toContain("周五下午2点");
  expect(diff.unified_diff).toContain("周五下午4点");
  expect(diff.unified_diff).not.toContain("周五下午3点");
  expect(task.revision_history?.[2]?.artifacts[0]?.content).toContain(times[2]);
  expect(task.published_post_id).toBeNull();
  expect(task.apply_status).toBe("not_applicable");
  await peer.request(url, undefined, 403);
  const { grant } = await owner.request<{grant: {grant_id: string}}>("ledger/grants", {
    resource_kind: "task", resource_id: task.task_id, grantee_actor_id: peer.id, scope: "read",
  }, 201);
  const allowed = await peer.request<{task: WorkspaceTaskView}>(url);
  expect(allowed.task.revision_history).toEqual(task.revision_history);
  expect(await peer.request(pair)).toEqual(diff);
  await peer.request(url + "/rollback", {target_revision: 3}, 403);
  await owner.request("ledger/grants/" + grant.grant_id + "/revoke", {});
  await peer.request(url, undefined, 403);
  await peer.request(pair, undefined, 403);
  expect(await read()).toEqual(task);
});

it("ignores duplicate, stale and failed deliveries and scopes identical filenames to a task", async () => {
  const owner = account("draft_editor");
  const { bot } = await owner.request<{bot: {actor_id: string}}>("bots", {
    display_name: "编辑", bot_engine: "builtin",
  }, 201);
  const store = gateway.platformStore;
  const create = () => store.createWorkspaceTask({
    threadId: null, title: "标题", goal: "起草", requestedByActorId: owner.id,
    assignedBotActorId: bot.actor_id, status: "running",
  }).task_id;
  const deliver = (taskId: string, expectedRevision: number, content: string) =>
    store.completeWorkspaceTaskDelivery({
      taskId, expectedRevision, summary: content,
      artifacts: [{filename: "draft.md", language: "markdown", content, summary: content}],
    }).task;
  const a = create();
  const b = create();
  const first = deliver(a, 1, "原文");
  expect(deliver(a, 1, "重复")).toEqual(first);
  const other = deliver(b, 1, "另一份稿");
  expect(other.revision_history?.[0]?.artifacts[0]?.content).toBe("另一份稿");
  const revise = () => store.beginWorkspaceTaskRevision({
    taskId: a, actorId: owner.id, feedback: "润色", skipInsertingUserMessage: true,
  }).task;
  const pending = revise();
  expect(pending.revision_history).toEqual(first.revision_history);
  expect(deliver(a, 1, "迟到的第一版")).toEqual(pending);
  // Simulate a write failure after artifact insertion but before the task commits.
  const db = store.getDatabaseHandle();
  db.exec(`CREATE TEMP TRIGGER interrupt_save BEFORE UPDATE ON workspace_tasks
    WHEN NEW.status = 'delivered' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  expect(() => deliver(a, 2, "未提交的改稿")).toThrow("interrupted");
  db.exec("DROP TRIGGER interrupt_save");
  expect(store.getWorkspaceTask(a)).toEqual(pending);
  const second = deliver(a, 2, "改稿");
  expect(second.revision_history?.map(s => s.artifacts[0]?.content)).toEqual(["原文", "改稿"]);
  const foreign = comparison(second, 1, 2).replace(/to_artifact_id=.*/, "to_artifact_id=" + other.artifacts[0]?.artifact_id);
  const denied = await owner.request(foreign, undefined, 404);
  expect(JSON.stringify(denied)).not.toContain("另一份稿");
  expect(denied).toEqual(await owner.request(foreign.replace(/to_artifact_id=.*/, "to_artifact_id=missing"), undefined, 404));
  revise();
  const failed = store.failWorkspaceTask(a, "中断");
  expect(deliver(a, 3, "未完成")).toEqual(failed);
  expect(failed.revision_history).toEqual(second.revision_history);
  const chat = store.completeWorkspaceTaskDelivery({taskId: create(), summary: "你好"}).task;
  expect(chat.revision_history).toEqual([]);
});

it("keeps text-only deliveries and their original bylines in the same private task", async () => {
  const owner = account("draft_writer");
  await owner.request("ai/providers/prov_openai", {api_key: "sk-test-local"}, 200, true);
  const writer = gateway.platformStore.createBotActor({
    ownerActorId: owner.id, handle: "writer", displayName: "主笔",
    botEngine: "cloud_api", cloudProviderId: "prov_openai", cloudModel: "gpt-4o-mini",
  });
  await owner.request("im/draft-agent", {bot_actor_id: writer.actor_id});
  const openTask = async (key: string) => {
    const {thread} = await owner.request<{thread: {thread_id:string}}>("im/main-agent", {
      client_thread_id: key, title: "短片文案",
    });
    return thread.thread_id;
  };
  const original = await openTask("original");
  const separate = await openTask("other");
  const send = async (thread: string, body: string, text: string, key = randomUUID()) => {
    responseText = text;
    await owner.request("im/main-agent/turn", {
      main_id: writer.actor_id, task_thread_id: thread, client_message_id: key, body,
    });
    await gateway.botOrchestrator.waitForIdle();
  };
  const histories = async (thread: string) => {
    const {items} = await owner.request<{items: WorkspaceTaskView[]}>("workspace/tasks?thread_id=" + thread);
    return items.filter(t => t.revision_history?.length);
  };
  await send(original, "写一段短片开场", "雨停了。");
  await send(separate, "写一段短片开场", "另一篇。");
  await send(original, "再短一点", "雨停。");
  await send(original, "为什么这么写？", "为了节奏。");
  const key = randomUUID();
  await send(original, "改成问句", "雨停了吗？", key);
  await send(original, "改成问句", "重复交付", key);
  gateway.platformStore.updateMyProfile(writer.actor_id, {display_name:"新名字"});
  await send(original, "再改成陈述句", "雨已经停了。");
  await send(original, "把结尾改成感叹号", "雨已经停了！");
  gateway.close();
  gateway = open();
  const tasks = await histories(original);
  expect(tasks).toHaveLength(1);
  const latest = tasks[0];
  expect(latest?.revision).toBe(5);
  expect(latest?.revision_history?.map(s => s.artifacts[0]?.content))
    .toEqual(["雨停了。", "雨停。", "雨停了吗？", "雨已经停了。", "雨已经停了！"]);
  expect(latest?.revision_history?.map(s => s.byline))
    .toEqual(["主笔 起草", "主笔 改稿", "主笔 改稿", "新名字 改稿", "新名字 改稿"]);
  expect((await histories(separate))[0]?.artifacts[0]?.content).toBe("另一篇。");

  const path = "im/threads/" + original + "/messages";
  const read = async () => (await owner.request<{messages: PlatformMessageView[]}>(path)).messages;
  const messages = await read();
  const third = messages.find(m => m.draft_activity?.revision === 3 && m.task_card?.task_id === latest?.task_id);
  if (!third || !latest) throw new Error("Missing delivery receipt");
  expect(third.task_card?.revision).toBe(5);
  const draft = {task_id: latest.task_id, revision: 3, expected_revision: 5,
    artifact_id: latest.revision_history?.[2]?.artifacts[0]?.artifact_id};
  const edit = {
    body: "保留开头，把结尾缩短到一句", reply_to_message_id: third.message_id,
    draft_source: draft, client_message_id: randomUUID(), main_agent: true,
  };
  const reader = account("reader_only");
  const {grant} = await owner.request<{grant: {grant_id: string}}>("ledger/grants", {
    resource_kind: "task", resource_id: latest.task_id, grantee_actor_id: reader.id, scope: "read",
  }, 201);
  await reader.request(path, edit, 403);
  await owner.request("ledger/grants/" + grant.grant_id + "/revoke", {});
  await reader.request(path, edit, 403);
  await owner.request("im/threads/" + separate + "/messages", {...edit, client_message_id: randomUUID()}, 404);
  for (const wrong of [{revision: 5}, {task_id: "other"}, {artifact_id: "other"}, {expected_revision: 4}]) {
    await owner.request(path, {...edit, draft_source: {...draft, ...wrong}, client_message_id: randomUUID()}, 409);
  }
  expect(await read()).toHaveLength(messages.length);

  await owner.request(path, {...edit, body: "这一版多少字？", client_message_id: randomUUID()}, 201);
  expect((await read()).at(-1)?.body).toContain("V3 共 5 字");
  expect((await histories(original))[0]?.revision).toBe(5);
  responseText = "雨停了吗？走吧。";
  const before = requests.length;
  await owner.request(path, edit, 201);
  await owner.request(path, edit, 201);
  await gateway.botOrchestrator.waitForIdle();
  expect(requests).toHaveLength(before + 1);
  expect(requests.at(-1)).toContain("雨停了吗？");
  expect(requests.at(-1)).not.toContain("雨已经停了");
  expect(requests.at(-1)).not.toContain("另一篇");
  gateway.close();
  gateway = open();
  await owner.request(path, edit, 201);
  await owner.request(path, {...edit, client_message_id: randomUUID()}, 409);
  const sixth = (await histories(original))[0];
  expect(sixth?.revision).toBe(6);
  expect(sixth?.revision_history?.slice(0, 5)).toEqual(latest.revision_history);
  expect(sixth?.revision_history?.[5]).toMatchObject({source_revision: 3, byline: "新名字 改稿"});
  expect(sixth?.artifacts[0]?.content).toBe(responseText);
  expect(sixth?.previous_artifacts).toEqual(latest.revision_history?.[2]?.artifacts);
  expect((await read()).filter(m => m.body === edit.body).map(m => m.reply_to?.message_id)).toEqual([third.message_id]);
  expect((await histories(separate))[0]?.revision).toBe(1);
  await send(original, "再改短一点", "走吧。");
  const seventh = (await histories(original))[0];
  expect(seventh?.revision).toBe(7);
  expect(seventh?.previous_artifacts).toEqual(sixth?.artifacts);
  expect(seventh?.revision_history?.[5]?.source_revision).toBe(3);
  expect(seventh?.revision_history?.[6]?.source_revision).toBe(6);
  if (!seventh) throw new Error("Missing draft");
  expect(await owner.request(comparison(seventh, 3, 6))).toMatchObject({
    from: {revision: 3, content: "雨停了吗？"}, to: {revision: 6, content: "雨停了吗？走吧。"},
  });
  expect(await owner.request(comparison(seventh, 6, 5))).toMatchObject({
    from: {revision: 6, content: "雨停了吗？走吧。"}, to: {revision: 5, content: "雨已经停了！"},
  });
  expect((await histories(original))[0]).toEqual(seventh);
});

it("compares only corresponding files and preserves identical deliveries", async () => {
  const owner = account("several_files");
  const store = gateway.platformStore;
  const {bot} = await owner.request<{bot: {actor_id: string}}>("bots", {
    display_name: "Editor", bot_engine: "builtin",
  }, 201);
  const {task_id: taskId} = store.createWorkspaceTask({
    threadId: null, title: "Two drafts", goal: "Write", requestedByActorId: owner.id,
    assignedBotActorId: bot.actor_id, status: "running",
  });
  const deliver = (expectedRevision: number) => store.completeWorkspaceTaskDelivery({
    taskId, expectedRevision, summary: "Same text",
    artifacts: ["first.md", "second.md"].map(filename => ({
      filename, language: "markdown", content: filename, summary: filename,
    })),
  }).task;
  deliver(1);
  store.beginWorkspaceTaskRevision({
    taskId, actorId: owner.id, feedback: "Check", skipInsertingUserMessage: true,
  });
  const task = deliver(2);
  const left = task.revision_history?.[0]?.artifacts.find(a => a.filename === "first.md");
  const same = task.artifacts.find(a => a.filename === "first.md");
  const other = task.artifacts.find(a => a.filename === "second.md");
  if (!left || !same || !other) throw new Error("Missing files");
  const compare = (to: string) => store.compareWorkspaceDrafts(taskId, owner.id, left.artifact_id, to);
  expect(compare(same.artifact_id).unified_diff).toBeNull();
  expect(() => compare(other.artifact_id)).toThrow();
  expect(store.getWorkspaceTask(taskId)).toEqual(task);
});

it("revises a single historical text range once, preserving other files and rejecting stale or foreign anchors", async () => {
  const owner = account("editor");
  const reader = account("reader");
  const store = gateway.platformStore;
  const bot = store.createBotActor({ ownerActorId: owner.id, displayName: "Writer", handle: "writer", botEngine: "builtin" });
  const create = () => store.createWorkspaceTask({threadId: null, title: "Notes", goal: "Notes",
    requestedByActorId: owner.id, assignedBotActorId: bot.actor_id, status: "running"}).task_id;
  const taskId = create();
  const other = create();
  const phrase = "同一句。";
  const draft = (n: number) => "✉️" + n + "序".repeat(4100) + "\n" + phrase + "🌙" + phrase + "\n完" + n;
  const deliver = (id: string, n: number) => store.completeWorkspaceTaskDelivery({
    taskId: id, expectedRevision: n, summary: "notes", artifacts: [
      {filename: "test.md", language: "markdown", content: draft(n)},
      {filename: "second.txt", language: "text", content: "keep " + n},
    ],
  }).task;
  const foreign = deliver(other, 1);
  for (let n = 1; n <= 5; n++) {
    if (n > 1) store.beginWorkspaceTaskRevision({taskId, actorId: owner.id, feedback: "next"});
    deliver(taskId, n);
  }
  const previous = store.getWorkspaceTask(taskId);
  const third = previous.revision_history?.[2]?.artifacts[0];
  if (!third) throw Error("Missing draft");
  const start = draft(3).lastIndexOf(phrase);
  const selection = {artifact_id: third.artifact_id, source_revision: 3, expected_revision: 5,
    start, end: start + phrase.length, request_id: randomUUID()};
  const annotation = {artifact_filename: third.filename, anchor_kind: "text_quote", instruction: "改为「已改！」", excerpt: phrase, selection};
  const path = "workspace/tasks/" + taskId + "/revise";
  const body = {annotations: [annotation]};
  await reader.request(path, body, 403);
  const {grant} = await owner.request<{grant:{grant_id:string}}>("ledger/grants", {
    resource_kind:"task", resource_id:taskId, grantee_actor_id:reader.id, scope:"read",
  }, 201);
  await reader.request(path, body, 403);
  await owner.request("ledger/grants/" + grant.grant_id + "/revoke", {});
  await reader.request(path, body, 403);
  for (const patch of [{start: -1}, {start: start-1}, {end: start}, {source_revision: 8},
    {expected_revision: 4}, {artifact_id: foreign.artifacts[0]?.artifact_id}]) {
    await owner.request(path, {annotations: [{...annotation, selection: {...selection, ...patch}}]}, 409);
  }
  await owner.request(path, {annotations: [{...annotation, selection: {}}], feedback: "next"}, 400);
  await owner.request(path, {annotations: [annotation, annotation]}, 400);
  await owner.request(path, {...body, expected_revision: 4}, 409);
  for (const instruction of ["帮我复核这句", "不要复核"]) {
    await owner.request(path, {annotations: [{...annotation, instruction,
      selection: {...selection, request_id:randomUUID()}}]}, 400);
  }
  const question = await owner.request<{answer:string}>(path, {annotations: [
    {...annotation, instruction:"多少字？", selection:{...selection, request_id:randomUUID()}},
  ]});
  expect(question.answer).toContain("4 字");
  expect(store.getWorkspaceTask(taskId)).toEqual(previous);
  const edit = () => owner.request<{task: WorkspaceTaskView; replayed:boolean}>(path, body);
  const pair = await Promise.all([edit(), edit()]);
  expect(pair.filter(r => r.replayed)).toHaveLength(1);
  const sixth = store.getWorkspaceTask(taskId);
  expect(sixth.revision_history?.slice(0, 5)).toEqual(previous.revision_history);
  expect(sixth.revision_history?.[5]).toMatchObject({source_revision: 3, byline:"Writer 改稿"});
  expect(sixth.artifacts.map(a=>a.content)).toEqual([
    draft(3).slice(0,start) + "已改！" + draft(3).slice(selection.end), "keep 3",
  ]);
  expect(sixth.previous_artifacts[0]?.content).toBe(draft(3));
  expect(await owner.request(comparison(sixth, 3, 6))).toMatchObject({
    from: {revision: 3, content: draft(3)},
    to: {revision: 6, content: sixth.artifacts[0]?.content},
  });
  expect(sixth.revision).toBe(6);
  await owner.request(path, {annotations: [{...annotation, instruction: "改为「冲突」"}]}, 409);
  await owner.request(path, {annotations: [{...annotation, selection: {...selection, request_id: randomUUID()}}]}, 409);
  gateway.close();
  gateway = open();
  expect((await edit()).replayed).toBe(true);
  const span = {...selection, start: start-2, end: selection.end+2, expected_revision: 6, request_id: randomUUID()};
  const cross = draft(3).slice(span.start,span.end);
  const seventh = await owner.request<{task:WorkspaceTaskView}>(path, {annotations:[{...annotation, selection:span, excerpt:cross}]});
  expect(seventh.task.artifacts[0]?.content).toBe(draft(3).slice(0,span.start)+"已改！"+draft(3).slice(span.end));
});

it("checks the session and draft again after generation and never stores a partial response", async () => {
  gateway.close();
  let duringGeneration = () => {};
  let calls = 0;
  gateway = open(input => {
    expect(input).not.toContain("sensitive preface");
    calls++;
    duringGeneration();
  });
  const owner = account("owner");
  await owner.request("ai/providers/prov_openai", {api_key:"sk-test-local"}, 200, true);
  const store = gateway.platformStore;
  const bot = store.createBotActor({ownerActorId:owner.id, displayName:"Writer", handle:"writer",
    botEngine:"cloud_api", cloudProviderId:"prov_openai", cloudModel:"gpt-4o-mini"});
  await owner.request("im/draft-agent", {bot_actor_id:bot.actor_id});
  const {thread} = await owner.request<{thread:{thread_id:string}}>("im/main-agent", {client_thread_id:randomUUID(),title:"Task"});
  const taskId = store.createWorkspaceTask({threadId:thread.thread_id, title:"Draft", goal:"Notes",
    requestedByActorId:owner.id, assignedBotActorId:bot.actor_id, status:"running"}).task_id;
  const content = "sensitive preface\nold";
  const deliver = (n:number) => store.completeWorkspaceTaskDelivery({taskId, expectedRevision:n, summary:"note",
    artifacts:[{filename:"test.md", language:"markdown", content}]}).task;
  const first = deliver(1);
  const path = "workspace/tasks/" + taskId + "/revise";
  const selection = {source_revision:1, expected_revision:1, request_id:randomUUID(), artifact_id:first.artifacts[0]?.artifact_id,
    start:content.indexOf("old"), end:content.length};
  const request = (status:number, expected=1, id=selection.request_id, instruction="润色一下") =>
    owner.request(path, {annotations:[{artifact_filename:"test.md", anchor_kind:"text_quote", excerpt:"old",
      instruction, selection:{...selection, expected_revision:expected, request_id:id}}]},status);
  responseText = '{"replacement":';
  await request(502);
  expect(store.getWorkspaceTask(taskId)).toEqual(first);
  responseText = '{"answer":"原来的"}';
  await request(200,1,randomUUID(),"这是什么意思？");
  expect(store.getWorkspaceTask(taskId).revision).toBe(1);
  responseText = '{"replacement":"new"}';
  duringGeneration = () => {
    store.beginWorkspaceTaskRevision({taskId,actorId:owner.id,feedback:"another edit"});
    deliver(2);
  };
  await request(409);
  expect(store.getWorkspaceTask(taskId).revision).toBe(2);
  duringGeneration = () => { store.revokeAllSessionsForActor(owner.id); };
  await request(401,2,randomUUID());
  expect(store.getWorkspaceTask(taskId).revision).toBe(2);
  expect(calls).toBe(4);
});

it("publishes only the confirmed file as an independent post and rechecks authority on retry", async () => {
  const owner = account("post_writer");
  const reader = account("post_reader");
  const { bot } = await owner.request<{bot: {actor_id: string}}>("bots", {
    display_name: "编辑", bot_engine: "builtin",
  }, 201);
  const store = gateway.platformStore;
  const taskId = store.createWorkspaceTask({
    threadId: null, title: "hidden-title", goal: "hidden-goal", requestedByActorId: owner.id,
    assignedBotActorId: bot.actor_id, status: "running",
  }).task_id;
  const deliver = (revision: number, content: string) => store.completeWorkspaceTaskDelivery({
    taskId, expectedRevision: revision, summary: "hidden-summary",
    artifacts: [
      {filename: "hidden-name.md", language: "markdown", content, summary: "hidden-note"},
      {filename: "hidden-other.md", language: "markdown", content: "hidden-other", summary: "hidden-other"},
    ],
  }).task;
  const first = deliver(1, "selected text");
  const file = first.artifacts.find(a => a.content === "selected text");
  if (!file) throw new Error("Missing test delivery");
  store.beginWorkspaceTaskRevision({taskId, actorId: owner.id, feedback: "hidden-feedback", skipInsertingUserMessage: true});
  const before = deliver(2, "hidden-latest");
  const url = "workspace/tasks/" + taskId;
  await owner.request(url + "/publish-to-feed", {}, 409);
  const source = {task_id: taskId, artifact_id: file.artifact_id, revision: 1, content: file.content};
  const input = {author_actor_id: owner.id, confirmed: true, body: "What do you think?",
    client_post_id: randomUUID(), draft_source: source};
  const posts = "social/posts";
  for (const extra of [{confirmed:false},{artifact:file},{allow_template_reuse:true},{channel_thread_id:"x"}]) {
    await owner.request(posts, {...input,...extra}, 400);
  }
  for (const change of [{revision:2},{revision:99},{content:"substitution"},{artifact_id:"missing"}]) {
    await owner.request(posts, {...input,draft_source:{...source,...change}}, 409);
  }
  await reader.request(posts, input, 403);
  const foreign = {...input, author_actor_id: reader.id};
  await reader.request(posts, foreign, 403);
  const grant = async (scope: string) => (await owner.request<{grant:{grant_id:string}}>("ledger/grants", {
    resource_kind:"task", resource_id:taskId, grantee_actor_id:reader.id, scope,
  }, 201)).grant.grant_id;
  const revoke = (id: string) => owner.request("ledger/grants/" + id + "/revoke", {});
  const read = await grant("read");
  await reader.request(posts, foreign, 403);
  await revoke(read);
  const execute = await grant("execute");
  await reader.request(url);
  await revoke(execute);
  await reader.request(posts, foreign, 403);
  const send = () => owner.request<{post:{post_id:string}}>(posts, input, 201);
  const [{post}, retry] = await Promise.all([send(), send()]);
  expect(retry.post.post_id).toBe(post.post_id);
  await owner.request(posts, {...input,body:"different"}, 409);
  expect(store.getWorkspaceTask(taskId)).toEqual(before);
  await reader.request(url, undefined, 403);
  const detail = await reader.request(posts + "/" + post.post_id);
  expect(detail).toMatchObject({post:{
    body:input.body, source_task_id:null, reusable_template:null, channel:null, circle:null,
    artifact:{content:file.content, task_id:null, unified_diff:null},
  }});
  for (const value of ["hidden-", taskId, file.artifact_id]) expect(JSON.stringify(detail)).not.toContain(value);
  gateway.close();
  gateway = open();
  expect((await send()).post.post_id).toBe(post.post_id);
  gateway.platformStore.getDatabaseHandle().prepare("DELETE FROM workspace_artifacts WHERE artifact_id = ?").run(file.artifact_id);
  await owner.request(posts, {...input, client_post_id:randomUUID()}, 409);
  expect(await reader.request(posts + "/" + post.post_id)).toMatchObject({post:{artifact:{content:file.content}}});
});
