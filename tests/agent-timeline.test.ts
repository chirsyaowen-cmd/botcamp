import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AgentTimeline } from "../services/api/src/agent-timeline.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

const main = "act_bot_doc_writer";
let store: PlatformStore;
let root: string;

afterEach(() => {
  store?.close();
  rmSync(root, {recursive: true, force: true});
});

function fixture() {
  root = mkdtempSync(join(tmpdir(), "bc-timeline-"));
  const open = () => { store = new PlatformStore({dbPath: join(root, "test.db"), autoSeed: false}); };
  open();
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "TestCollab!2026",
  }).actor.actor_id;
  const owner = register("author");
  const other = register("another");
  const timeline = (viewer = owner) => new AgentTimeline(store, viewer, main);
  const room = (key: string, actor = owner) => store.createOrGetDirectThread(actor, "doc_helper",
    {title: "写作", clientThreadId: key}).thread.thread_id;
  const send = (threadId: string, body: string, senderActorId = owner) =>
    store.sendMessage({threadId, body, senderActorId}).message.message_id;
  const restart = () => { store.close(); open(); return timeline(); };
  return {owner, other, timeline, room, send, restart};
}

it("shows a paged archive and legacy private work without including similarly named shared rooms", () => {
  const {owner, room, send, timeline} = fixture();
  const group = (members: string[]) => store.createGroupThread({creatorActorId: owner,
    title: "写作", description: "personal-task-v1", memberHandles: members}).thread.thread_id;
  const legacy = group(["doc_helper"]);
  const old = send(legacy, "第一次起草");
  const task = store.createWorkspaceTask({threadId: legacy, messageId: old, title: "写作", goal: "起草",
    assignedBotActorId: main, requestedByActorId: owner, status: "delivered",
    artifacts: [{filename: "draft.md", language: "markdown", content: "原稿"}]});
  const shared = group(["doc_helper", "another"]);
  const excluded = send(shared, "群内讨论");
  const personal = room("new");
  room("empty");
  const first = send(personal, "第一条");
  store.runAtomicTransaction(() => {
    for (let i = 0; i < 300; i++) send(personal, "记录 " + i);
  });
  const archive = timeline();
  const {rooms} = archive.read();
  expect(rooms.map(r => r.thread.thread_id)).toEqual([personal, legacy]);
  expect(rooms[0]?.messages).toHaveLength(301);
  expect(rooms[0]?.messages[0]?.message_id).toBe(first);
  expect(rooms[1]?.draft?.task_id).toBe(task.task_id);
  expect(rooms[1]?.has_delivery).toBe(true);
  expect(rooms[1]?.messages.map(m => m.message_id)).toEqual([old]);
  expect(() => archive.move(excluded, personal)).toThrow();
  expect(() => archive.move(first, shared)).toThrow();
});

it("counts only the owner's delivered tasks, even when a later attempt fails in that room", () => {
  const {owner, other, room, send, timeline, restart} = fixture();
  const first = room("first");
  const add = (status: "queued" | "failed" | "delivered") => store.createWorkspaceTask({
    threadId: first, messageId: send(first, status), title: "撰稿", goal: "写作", status,
    requestedByActorId: owner, assignedBotActorId: main,
  });
  send(first, "讨论");
  add("queued");
  add("failed");
  expect(timeline().read().rooms[0]?.has_delivery).toBe(false);
  add("delivered");
  expect(timeline().read().rooms[0]?.has_delivery).toBe(true);
  add("failed");
  expect(restart().read().rooms[0]?.has_delivery).toBe(true);
  expect(timeline(other).read().rooms).toEqual([]);
});

it("persists corrections for daily and task messages without changing execution history or upload scope", () => {
  const {owner, room, send, timeline, restart} = fixture();
  const first = room("a"), second = room("b");
  const dm = store.createOrGetDirectThread(owner, "doc_helper").thread.thread_id;
  const daily = send(dm, "补充一条要求");
  send(second, "另一件事");
  const upload = store.createUpload({uploaderActorId: owner, filename: "notes.txt",
    contentBase64: Buffer.from("仅供原任务使用").toString("base64")});
  const archive = timeline();
  archive.checkUploads([upload], first);
  const sent = store.sendMessage({threadId: first, senderActorId: owner, body: "附注", attachments: [upload]});
  const message = sent.message.message_id;
  const task = store.createWorkspaceTask({threadId: first, messageId: message, title: "记录", goal: "注释",
    requestedByActorId: owner, assignedBotActorId: main, status: "delivered", permissionProfile: "read_only_probe",
    artifacts: [{filename: "notes.md", language: "markdown", content: "初稿"}]});
  archive.move(daily, first);
  archive.move(message, second);
  const restored = restart();
  const {rooms, moves} = restored.read();
  expect(moves).toEqual({[daily]: first, [message]: second});
  expect(rooms.find(r => r.thread.thread_id === second)?.messages.map(m => m.body)).toEqual(["另一件事"]);
  expect(store.getWorkspaceTask(task.task_id)).toEqual(task);
  expect(store.getMessageByIdForViewer(message, owner)?.thread_id).toBe(first);
  restored.checkUploads([upload], first);
  expect(() => restored.checkUploads([upload], second)).toThrow();
  expect(() => restored.checkUploads([{...upload, content: "伪造正文"}], first)).toThrow();
  expect(() => restored.move(message, dm)).toThrow();
  restored.move(message, null);
  expect(restored.read().moves).toEqual({[daily]: first, [message]: null});
  store.retractMessage({messageId: daily, actorId: owner});
  expect(restored.read().moves).toEqual({[message]: null});
  expect(() => restored.move(daily, second)).toThrow();
});

it("does not expose linked cards from another task or replay after private membership changes", () => {
  const {owner, room, send, timeline} = fixture();
  const target = room("a");
  const messageId = send(target, "写作需求");
  const task = store.createWorkspaceTask({threadId: target, messageId, title: "稿件", goal: "起草",
    assignedBotActorId: main, requestedByActorId: owner, status: "delivered",
    artifacts: [{filename: "draft.md", language: "markdown", content: "另一项任务的私密原稿"}]});
  const threadId = store.createGroupThread({creatorActorId: owner, title: "旧记录",
    description: "personal-task-v1", memberHandles: ["doc_helper"]}).thread.thread_id;
  store.sendMessage({threadId, senderActorId: owner, body: "关联任务", taskId: task.task_id});
  const archive = timeline();
  const legacy = archive.read().rooms.find(r => r.thread.thread_id === threadId);
  expect(legacy?.messages[0]?.task_card).toBeNull();
  expect(JSON.stringify(legacy)).not.toContain("另一项任务的私密原稿");
  archive.remember("existing", {}, {kind: "legacy", thread_id: threadId});
  archive.move(messageId, threadId);
  store.addMembersToThread({actorId: owner, threadId, handles: ["another"]});
  expect(archive.read().moves).toEqual({});
  expect(archive.read().rooms.map(r => r.thread.thread_id)).toEqual([target]);
  expect(() => archive.recall("existing", {})).toThrow();
});

it("keeps identical client ids isolated and rechecks the current main before replay", () => {
  const {owner, other, room, send, timeline, restart} = fixture();
  store.inbox.enable();
  const first = room("one"), second = room("two"), foreign = room("one", other);
  const mine = send(first, "在写稿");
  const theirs = send(foreign, "其他账号的消息", other);
  const file = store.createUpload({uploaderActorId: other, filename: "private.txt",
    contentBase64: Buffer.from("私有资料").toString("base64")});
  const view = timeline();
  expect(() => view.checkUploads([file], first)).toThrow();
  expect(() => view.move(theirs, first)).toThrow();
  expect(() => view.move(mine, foreign)).toThrow();
  expect(() => new AgentTimeline(store, main, main)).toThrow();
  expect(JSON.stringify(view.read())).not.toContain("其他账号的消息");
  const request = {body: "不要额外保存原文", client_message_id: "same-id"};
  const route = {kind: "draft", thread_id: first};
  view.remember("same-id", request, {...route, body: request.body});
  view.remember("same-id", request, route);
  expect(() => view.remember("same-id", request, {...route, thread_id: second})).toThrow("请求编号");
  expect(timeline(other).recall("same-id", request)).toBeNull();
  expect(JSON.stringify(store.getDatabaseHandle().prepare("SELECT * FROM im_agent_routes").all()))
    .not.toContain(request.body);
  const restored = restart();
  store.inbox.enable();
  expect(restored.recall("same-id", {client_message_id: "same-id", body: request.body})).toEqual(route);
  expect(() => restored.recall("same-id", {...request, body: "不同内容"})).toThrow("请求编号");
  const replacement = store.createBotActor({ownerActorId: owner, handle: "reviewer",
    displayName: "核对", botEngine: "local_oar", oarRuntimeFamily: "codex"});
  store.openDraftAgent(owner, replacement.actor_id);
  expect(() => restored.recall("same-id", request)).toThrow();
  expect(() => restored.read()).toThrow();
  const current = new AgentTimeline(store, owner, replacement.actor_id);
  expect(current.read().rooms[0]?.thread.thread_id).toBe(first);
  expect(() => current.checkUploads([], first)).toThrow();
  expect(current.recall("same-id", request)).toBeNull();
});
