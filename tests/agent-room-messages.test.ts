import { afterEach, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";

const bot = "act_bot_doc_writer";
let store: PlatformStore;

afterEach(() => {
  vi.restoreAllMocks();
  store?.close();
});

function setup() {
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "Test-Example-1234",
  }).actor.actor_id;
  const owner = register("author");
  const peer = register("reader");
  const threadId = store.createOrGetDirectThread(owner, "doc_helper", {
    clientThreadId: "one", title: "写作",
  }).thread.thread_id;
  const legacy = () => store.createGroupThread({
    creatorActorId: owner, title: "旧任务", description: "personal-task-v1", memberHandles: ["doc_helper"],
  }).thread.thread_id;
  const draft = (id: string, requester: string, text: string) => store.createWorkspaceTask({
    threadId: id, requestedByActorId: requester, assignedBotActorId: bot,
    title: "草稿", goal: "写作", status: "delivered",
    artifacts: [{ filename: "draft.md", language: "markdown", content: text }],
  });
  const read = (id = threadId, viewerActorId = owner) => store.listAgentRoomMessages({ threadId: id, viewerActorId });
  return { owner, peer, threadId, legacy, draft, read };
}

it("loads a single owner task projection across pages while preserving the IM rendering", () => {
  const { owner, threadId, draft, read } = setup();
  const task = draft(threadId, owner, "原稿");
  const linked = (body: string) => store.sendMessage({ threadId, senderActorId: owner, body, taskId: task.task_id });
  linked("第一页");
  store.runAtomicTransaction(() => {
    for (let i = 0; i < 300; i++) store.sendMessage({ threadId, senderActorId: owner, body: String(i) });
  });
  linked("第二页");
  const withdrawn = store.sendMessage({ threadId, senderActorId: owner, body: "已撤回的内容" }).message;
  store.retractMessage({ messageId: withdrawn.message_id, actorId: owner });

  const query = { threadId, viewerActorId: owner, limit: 300 };
  const recent = store.listThreadMessages(query);
  const [first] = recent.messages;
  if (!recent.has_older || !first) throw new Error("Expected two message pages");
  const older = store.listThreadMessages({ ...query, beforeSeq: first.seq });
  const list = vi.spyOn(store, "listWorkspaceTasks");
  const lookup = vi.spyOn(store, "getWorkspaceTaskOrNull");
  const result = read();
  expect(list).toHaveBeenCalledTimes(1);
  expect(lookup).not.toHaveBeenCalled();
  expect(result.thread).toEqual(recent.thread);
  expect(result.messages).toEqual([...older.messages, ...recent.messages]);
  expect(result.tasks).toEqual(recent.tasks);
  expect(result.messages.filter(m => m.task_card)).toHaveLength(2);
  for (const message of result.messages) if (message.task_card) expect(message.task_card).toBe(result.tasks[0]);
  expect(result.messages.at(-1)).toMatchObject({ is_retracted: true });
  expect(result.messages.at(-1)?.body).not.toContain("已撤回的内容");

  store.updateWorkspaceTask(task.task_id, { summary: "新摘要" });
  expect(read().messages[0]?.task_card?.summary).toBe("新摘要");
});

it("does not hydrate a different room's task or another requester's work in a legacy room", () => {
  const { owner, peer, threadId, legacy, draft, read } = setup();
  const room = legacy();
  const otherRoom = draft(threadId, owner, "另一房间的稿件");
  const otherOwner = draft(room, peer, "他人稿件");
  for (const task of [otherRoom, otherOwner]) {
    store.sendMessage({ threadId: room, senderActorId: owner, body: "旧链接", taskId: task.task_id });
  }
  const lookup = vi.spyOn(store, "getWorkspaceTaskOrNull");
  const result = read(room);
  expect(lookup).not.toHaveBeenCalled();
  expect(result.tasks).toEqual([]);
  expect(result.messages.filter(m => m.body === "旧链接")).toMatchObject([{ task_card: null }, { task_card: null }]);
  expect(JSON.stringify(result)).not.toMatch(/另一房间的稿件|他人稿件/u);
});

it("rechecks actual membership and private task eligibility on every read", () => {
  const { owner, peer, threadId, legacy, read } = setup();
  const dm = store.createOrGetDirectThread(owner, "doc_helper").thread.thread_id;
  expect(() => read(dm)).toThrow();
  expect(() => read(threadId, peer)).toThrow();
  expect(() => read(threadId, bot)).toThrow();
  const room = legacy();
  expect(read(room).thread.thread_id).toBe(room);
  store.addMembersToThread({ actorId: owner, threadId: room, handles: ["reader"] });
  expect(() => read(room)).toThrow();
  expect(() => read(room, peer)).toThrow();
  expect(read().thread.thread_id).toBe(threadId);
  store.governance.blockActor({ blocker_actor_id: owner, blocked_actor_id: bot });
  expect(() => read()).toThrow();
});
