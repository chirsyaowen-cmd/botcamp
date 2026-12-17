import { expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { deliverSchedule, deliveryScope, notifySchedule } from "../services/api/src/schedule-delivery.js";

it("keeps schedule summaries in the main DM and binds a single plain-text delivery to the authorized group", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
  try {
    const store = gateway.platformStore;
    store.inbox.enable();
    const register = (handle: string) =>
      store.registerHumanAccount({ handle, display_name: handle, password: "Test-Example-1234" });
    const a = register("schedule_owner"), b = register("schedule_reader");
    const owner = a.actor.actor_id, peer = b.actor.actor_id, main = "act_bot_doc_writer";
    const { room } = store.inboxAction(peer, {
      action: "create", title: "Test", members: [owner], client_thread_id: "schedule-group",
    }) as { room: string };
    const scope = () => deliveryScope(store, owner, room, main);
    const body = "本周已上线两项改动。";
    const send = (content = body, key = "week1") => deliverSchedule(store, owner, room, main, content, key);
    expect(() => send()).toThrow();
    store.inboxAction(owner, { action: "agree", thread_id: room });
    const audience = scope();
    const dm = store.createOrGetDirectThread(owner, "doc_helper").thread.thread_id;
    const messages = (threadId: string, viewerActorId: string) => store.listThreadMessages({ threadId, viewerActorId })
      .messages.filter(m => m.message_kind !== "system");
    const summary = () => notifySchedule(store, owner, "s1", "r1", "私人摘要", "week1");
    expect(summary()).toBe(summary());
    expect(messages(dm, owner)).toMatchObject([{
      sender: { actor_id: main }, body: "私人摘要\n[定时任务:s1:r1]", attachments: [], task_card: null,
    }]);
    expect(() => messages(dm, peer)).toThrow();
    expect(() => deliverSchedule(store, owner, dm, main, body, "no-direct")).toThrow();
    expect(() => deliverSchedule(store, owner, room, peer, body, "no-peer")).toThrow();
    expect(() => send("私人链接 #agent/schedules/s1", "no-link")).toThrow();
    expect(messages(room, peer)).toEqual([]);
    const block = { blocker_actor_id: peer, blocked_actor_id: owner };
    store.governance.blockActor(block);
    expect(() => send()).toThrow(/权限/);
    store.governance.unblockActor(block);
    expect(() => store.runAtomicTransaction(() => {
      send();
      throw Error("rollback");
    })).toThrow(/rollback/);
    expect(messages(room, peer)).toEqual([]);
    expect(send()).toBe(send());
    expect(() => send("changed")).toThrow();
    expect(messages(room, peer)).toMatchObject([{
      sender: { actor_id: main }, body, attachments: [], task_card: null, commands: [], mentions: [],
      forwarded_message: null, forwarded_post: null, reply_to: null,
    }]);
    send("项目 @doc_helper\n/stop 任务", "week2");
    expect(messages(room, peer)[1]).toMatchObject({ commands: [], mentions: [] });
    const helper = await gateway.dispatch({
      method: "POST", path: "/v1/platform/bots", headers: { authorization: "Bearer " + a.session_token },
      body: { display_name: "Helper", bot_engine: "local_oar", oar_runtime_family: "codex", default_permission_profile: "read_only_probe" },
    });
    store.openDraftAgent(owner, (helper.body as { bot: { actor_id: string } }).bot.actor_id);
    expect(() => send(body, "week3")).toThrow(/主 Agent/);
    store.openDraftAgent(owner, main);
    expect(scope()).toBe(audience);
    const c = register("schedule_new_reader");
    store.inboxAction(peer, { action: "invite", thread_id: room, members: [c.actor.actor_id] });
    store.inboxAction(c.actor.actor_id, { action: "agree", thread_id: room });
    expect(scope()).not.toBe(audience);
    store.removeMemberFromThread({ actorId: peer, threadId: room, targetHandleOrActorId: owner });
    expect(() => send(body, "week3")).toThrow();
    expect(messages(room, peer)).toHaveLength(2);
    expect(messages(dm, owner)).toHaveLength(1);
  } finally {
    gateway.close();
  }
});

it("distinguishes retryable SQLite contention from uncertain delivery", () => {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
  try {
    const store = gateway.platformStore;
    store.inbox.enable();
    const { actor } = store.registerHumanAccount({
      handle: "testdelivery", display_name: "Delivery", password: "Test-Example-1234",
    });
    const notify = () => notifySchedule(store, actor.actor_id, "s1", "r1", "收件回执", "week1");
    vi.spyOn(store, "sendMessage")
      .mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { errcode: 5 }); })
      .mockImplementationOnce(() => { throw new Error("unknown"); });
    expect(notify).toThrow(expect.objectContaining({ retryable: true }));
    expect(notify).toThrow(expect.objectContaining({ uncertain: true }));
    expect(notify()).toBe(notify());
  } finally {
    vi.restoreAllMocks();
    gateway.close();
  }
});
