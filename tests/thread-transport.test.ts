import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  BotCampApiGateway,
  type AuthSessionResult,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
} from "../services/api/src/index.js";
import {
  InMemorySharedEventBus,
  PlatformEventHub,
  type ExternalEventEnvelope,
} from "../services/api/src/platform-events.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (cleanup.length) cleanup.pop()?.();
});

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "botcamp-transport-"));
  const bus = new InMemorySharedEventBus();
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }), () => bus.close());
  function gateway() {
    const api = new BotCampApiGateway({
      platformDbPath: join(folder, "store.sqlite"),
      externalEventBus: bus,
      autoSeedPlatform: true,
    });
    cleanup.push(() => api.close());
    return api;
  }
  const api = gateway();
  async function login(handle: string): Promise<AuthSessionResult> {
    const res = await api.dispatch({ method: "POST", path: "/v1/platform/auth/login", body: { handle } });
    expect(res.status).toBe(200);
    return res.body as AuthSessionResult;
  }
  function request(user: AuthSessionResult, path: string, body: object, method: "POST" | "DELETE" = "POST") {
    return api.dispatch({
      method, path: "/v1/platform" + path, body,
      headers: { authorization: "Bearer " + user.session_token },
    });
  }
  return { api, bus, gateway, login, request };
}

function collect(hub: PlatformEventHub, user: AuthSessionResult): PlatformRealtimeEvent[] {
  const events: PlatformRealtimeEvent[] = [];
  cleanup.push(hub.subscribe(user.actor.actor_id, event => events.push(event)));
  return events;
}

function messages(events: readonly PlatformRealtimeEvent[]) {
  return events.filter(e => e.type === "im.message.created")
    .map(e => (e.payload as { message: PlatformMessageView }).message);
}

it("projects a reply for each viewer locally and on a peer, checks membership again on replay", async () => {
  const { api, bus, login, request, gateway } = fixture();
  const alice = await login("alice");
  const bob = await login("bob");
  const maya = await login("maya");
  const room = await request(alice, "/im/threads", {
    thread_kind: "group", title: "周六球友", member_handles: ["bob", "maya"],
  });
  expect(room.status).toBe(201);
  const route = "/im/threads/" + (room.body as { thread: { thread_id: string } }).thread.thread_id;
  expect((await request(maya, "/blocks", { blocked_handle: "bob" })).status).toBe(201);
  const peer = gateway();
  const local = collect(api.platformEvents, maya);
  const remote = collect(peer.platformEvents, maya);
  const visible = collect(peer.platformEvents, alice);
  const root = await request(bob, route + "/messages", { body: "@maya 共同群内的消息" });
  expect(root.status).toBe(201);
  const { message: parent } = root.body as { message: PlatformMessageView };
  // Blocking silences a shared group while membership still grants its history.
  for (const events of [local, remote]) {
    expect(events.filter(e => e.type === "im.message.created")).toMatchObject([
      { payload: { silent: true, message: { message_id: parent.message_id, body: parent.body } } },
    ]);
    events.length = 0;
  }
  const cursor = peer.platformEvents.getLatestSeq();
  const envelopes: ExternalEventEnvelope[] = [];
  const signalOnly = new PlatformEventHub({ externalBus: bus });
  cleanup.push(() => signalOnly.close());
  const notifications = collect(signalOnly, maya);
  cleanup.push(bus.subscribe(e => envelopes.push(e)));
  const send = () => request(alice, route + "/messages", {
    body: "我周六上午有空", reply_to_message_id: parent.message_id, client_message_id: "saturday-reply",
  });
  const responses = await Promise.all(Array.from({ length: 6 }, send));
  expect(responses.every(res => res.status === 201)).toBe(true);
  const { message } = responses[0]?.body as { message: PlatformMessageView };
  expect(message.reply_to?.body_preview).toBe(parent.body);
  expect(messages(visible).at(-1)?.reply_to?.body_preview).toBe(parent.body);
  for (const events of [local, remote, peer.platformEvents.getEventsSince(cursor, maya.actor.actor_id)]) {
    expect(messages(events)).toMatchObject([{ message_id: message.message_id, reply_to: { body_preview: parent.body } }]);
    expect(events.filter(e => e.type === "im.thread.updated")).toHaveLength(1);
  }
  expect(envelopes.filter(e => e.projected_message_id === message.message_id)).toHaveLength(1);
  expect(JSON.stringify(envelopes)).not.toContain(parent.body);
  expect(JSON.stringify(envelopes)).not.toContain(message.body);
  expect(notifications.filter(e => e.type === "sync.applied")).toMatchObject([{ payload: {} }]);
  expect(JSON.stringify(notifications)).not.toContain(parent.body);
  expect(messages(notifications)).toHaveLength(0);
  expect((await request(alice, route + "/members/maya", {}, "DELETE")).status).toBe(200);
  for (const hub of [api.platformEvents, peer.platformEvents]) {
    const replay = hub.getEventsSince(0, maya.actor.actor_id);
    expect(messages(replay)).toHaveLength(0);
    expect(JSON.stringify(replay)).not.toContain(parent.body);
    expect(JSON.stringify(replay)).not.toContain(message.body);
  }
});

it("delivers inquiries and bot conversations once, leaving bot replies outside the human dispatch hook", async () => {
  const { api, login, request } = fixture();
  const alice = await login("alice");
  const events = collect(api.platformEvents, alice);
  const turns = vi.spyOn(api.botOrchestrator, "onHumanThreadMessage");
  const inquire = () => request(alice, "/profiles/bob/inquire", {
    initial_message: "想了解你的工作安排", client_message_id: "same-inquiry",
  });
  expect([200, 201]).toContain((await inquire()).status);
  expect((await inquire()).status).toBe(200);
  await api.botOrchestrator.waitForIdle();
  expect(turns).toHaveBeenCalledTimes(1);
  expect(messages(events).filter(m => m.body === "想了解你的工作安排")).toHaveLength(1);
  const dm = await request(alice, "/im/threads", { thread_kind: "direct", target_handle: "doc_helper" });
  expect([200, 201]).toContain(dm.status);
  const threadId = (dm.body as { thread: { thread_id: string } }).thread.thread_id;
  events.length = 0;
  const send = () => request(alice, "/im/threads/" + threadId + "/messages", {
    body: "/help", client_message_id: "same-help",
  });
  expect((await send()).status).toBe(201);
  expect((await send()).status).toBe(201);
  await api.botOrchestrator.waitForIdle();
  expect(turns).toHaveBeenCalledTimes(2);
  const delivered = messages(events);
  expect(delivered.map(m => m.sender.kind)).toEqual(["human", "bot"]);
  expect(delivered[1]?.reply_to?.message_id).toBe(delivered[0]?.message_id);
  expect(events.filter(e => e.type === "im.thread.updated").map(e => e.payload))
    .toMatchObject([{ reason: "new_message" }, { reason: "bot_reply" }]);
});

it("skips a frame when a membership lookup cannot authorize it", () => {
  const events = new PlatformEventHub({ canAccessThread: () => { throw new Error("store closed"); } });
  cleanup.push(() => events.close());
  const seen: PlatformRealtimeEvent[] = [];
  events.subscribe("member", event => seen.push(event));
  events.publish({ type: "im.message.created", threadId: "private", targetActorIds: ["member"], payload: {} });
  expect(seen).toHaveLength(0);
  expect(events.getEventsSince(0, "member")).toHaveLength(0);
});

it("does not replay a stale message, edit or pin after a different gateway retracts it offline", async () => {
  const { api, login, request, gateway } = fixture();
  const owner = await login("alice");
  const reader = await login("bob");
  const peer = gateway();
  const room = await request(owner, "/im/threads", {
    thread_kind: "group", title: "群聊", member_handles: ["bob"],
  });
  expect(room.status).toBe(201);
  const threadId = (room.body as {thread:{thread_id:string}}).thread.thread_id;
  const route = "/im/threads/" + threadId;
  const create = await request(owner, route + "/messages", {body:"earlier text from another node"});
  const {message} = create.body as {message:PlatformMessageView};
  const edit = await api.dispatch({
    method:"PATCH", path:"/v1/platform/im/messages/" + message.message_id,
    headers:{authorization:"Bearer " + owner.session_token}, body:{body:"last version of this text"},
  });
  expect(edit.status).toBe(200);
  expect((await request(owner, route + "/pin-message", {message_id:message.message_id})).status).toBe(200);
  const replay = () => JSON.stringify(api.platformEvents.getEventsSince(0, reader.actor.actor_id));
  expect(replay()).toContain("last version of this text");
  // A Redis notification can be lost, or carry only a sync hint with no ID.
  peer.platformStore.retractMessage({actorId:owner.actor.actor_id, messageId:message.message_id});
  expect(replay()).not.toMatch(/earlier text from another node|last version of this text/u);
  expect((await request(owner, route + "/messages", {body:"still available"})).status).toBe(201);
  expect(replay()).toContain("still available");
});

it("rechecks workspace task membership before replaying an earlier full task snapshot", async () => {
  const { api, login, request, gateway } = fixture();
  const owner = await login("alice");
  const member = await login("bob");
  const peer = gateway();
  const room = await request(owner, "/im/threads", {
    thread_kind: "group", title: "评审", member_handles: ["bob", "maya"],
  });
  expect(room.status).toBe(201);
  const threadId = (room.body as {thread:{thread_id:string}}).thread.thread_id;
  const store = api.platformStore;
  const task = store.createWorkspaceTask({
    threadId, requestedByActorId:owner.actor.actor_id, assignedBotActorId:store.ensureGuideBotRow().actor_id,
    title:"内部评审", goal:"private team deliverable", status:"delivered",
  });
  api.platformEvents.publish({
    type:"workspace.task.updated", targetActorIds:store.getTaskEventTargetActorIds(task),
    payload:{action:"delivered", task},
  });
  const replay = (hub:PlatformEventHub, user:AuthSessionResult) => JSON.stringify(hub.getEventsSince(0, user.actor.actor_id));
  const snapshot = async () => {
    const result = await api.dispatch({
      method:"GET", path:"/v1/platform/events?since=0", headers:{authorization:"Bearer " + member.session_token},
    });
    expect(result.status).toBe(200);
    return String(result.body);
  };
  expect(await snapshot()).toContain(task.goal);
  for (const hub of [api.platformEvents, peer.platformEvents]) expect(replay(hub,member)).toContain(task.goal);
  expect((await request(owner, "/im/threads/" + threadId + "/members/bob", {}, "DELETE")).status).toBe(200);
  expect(() => store.assertCanReadWorkspaceTask(task.task_id, member.actor.actor_id)).toThrow();
  expect(await snapshot()).not.toContain(task.goal);
  for (const hub of [api.platformEvents, peer.platformEvents]) {
    expect(replay(hub,member)).not.toContain(task.goal);
    expect(replay(hub,owner)).toContain(task.goal);
  }
});
