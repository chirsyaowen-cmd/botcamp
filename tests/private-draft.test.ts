import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import {
  BotCampApiGateway, type PlatformMessageView, type PlatformRealtimeEvent,
  type PublicActorView, type PlatformThreadSummary,
} from "../services/api/src/index.js";

let gateway: BotCampApiGateway;
afterEach(() => gateway.close());

type Sent = { message: PlatformMessageView };
type Thread = { thread: PlatformThreadSummary };
type Session = { session_token: string; actor: PublicActorView };

async function setup() {
  const inputs: string[] = [];
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", allowDevImpersonation: false, defaultBrowserPrincipalId: null,
    cleanWorkspaceBootstrap: true, autoSeedPlatform: true,
    cloudLlmFetch: async (_, init) => {
      inputs.push(String(init?.body));
      const content = inputs.length === 1
        ? "仅内部说明<draft>第一版 @writer /help</draft>私下建议"
        : "<draft>第二版</draft>";
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } });
    },
  });
  const client = (session?: Session) => async <T>(
    path: string, body?: unknown, status?: number, method: "GET" | "POST" | "PATCH" | "DELETE" = body ? "POST" : "GET",
  ) => {
    const result = await gateway.dispatch({
      method, path: "/v1/platform/" + path, headers: session ? { authorization: "Bearer " + session.session_token } : {},
      ...(body ? { body } : {}),
    });
    if (status) expect(result.status, path).toBe(status);
    else expect(result.status, path).toBeLessThan(300);
    return result.body as T;
  };
  const guest = client();
  const password = randomUUID();
  const mine = await guest<Session>("auth/register", { handle: "author", display_name: "作者", password });
  const peer = await guest<Session>("auth/register", { handle: "chenmo", display_name: "陈默", password });
  const me = client(mine);
  const chen = client(peer);
  await me("ai/providers/prov_openai", { api_key: "sk-test-private-draft-key" }, 200, "PATCH");
  const { bot } = await me<{ bot: PublicActorView }>("bots", {
    handle: "writer", display_name: "写作助手", bot_engine: "cloud_api",
    cloud_provider_id: "prov_openai", cloud_model: "gpt-4o-mini",
  });
  const { thread } = await chen<Thread>("im/threads", {
    thread_kind: "group", title: "口播", member_handles: ["author"],
  });
  const group = "im/threads/" + thread.thread_id;
  await chen(group + "/messages", { body: "不能读取的群记录" });
  const material = "产品介绍".repeat(50) + "结尾 @another /status";
  const { message } = await chen<Sent>(group + "/messages", { body: material });
  const events: PlatformRealtimeEvent[] = [];
  gateway.platformEvents.subscribe(peer.actor.actor_id, event => events.push(event));
  const agent = { bot_actor_id: bot.actor_id };
  const { thread: direct } = await me<Thread>("im/draft-agent", agent);
  const dm = "im/threads/" + direct.thread_id;
  const reference = { ...agent, source_thread_id: thread.thread_id, source_updated_at: message.updated_at };
  const draft = {
    private_draft: reference, forwarded_message_id: message.message_id, client_message_id: randomUUID(), body: "帮我口语化",
  };
  const reply = async (id: string) => {
    await gateway.botOrchestrator.waitForIdle();
    const { messages } = await me<{ messages: PlatformMessageView[] }>(dm + "/messages");
    const answer = messages.find(m => m.reply_to?.message_id === id);
    expect(answer?.streaming_state, JSON.stringify(answer)).toBe("final");
    return answer?.message_id;
  };
  return { me, chen, group, dm, reference, draft, agent, material, inputs, events, reply,
    login: async () => client(await guest<Session>("auth/login", { handle: "author", password })) };
}

it("keeps two versions in one DM, deduplicates retries and transfers only the chosen body", async () => {
  const { me, chen, group, dm, draft, agent, reference, material, inputs, events, reply, login } = await setup();
  const before = await chen(group + "/messages");
  const [first, retry] = await Promise.all([
    me<Sent>(dm + "/messages", draft), me<Sent>(dm + "/messages", draft),
  ]);
  expect(retry.message.message_id).toBe(first.message.message_id);
  const id = await reply(first.message.message_id);
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toContain(material);
  expect(inputs[0]).not.toContain("不能读取的群记录");
  const second = await me<Sent>(dm + "/messages", {
    ...draft, body: "缩短一些", client_message_id: randomUUID(), reply_to_message_id: id,
  });
  await reply(second.message.message_id);
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toContain("第一版");
  const version = await me<{ body: string }>(dm + "/draft-body", {
    ...reference, forwarded_message_id: draft.forwarded_message_id, reply_id: id,
  });
  expect(version.body).toBe("第一版 ＠writer ／help");
  expect(await chen(group + "/messages")).toEqual(before);
  expect(events).toEqual([]);
  const final = await me<Sent>(group + "/messages", { body: version.body + " 编辑", reviewed_group_draft: true });
  expect(final.message.sender.handle).toBe("author");
  expect(events.filter(e => e.type === "im.message.created")).toHaveLength(1);
  const again = await login();
  const opened = await again<Thread>("im/draft-agent", agent);
  expect("im/threads/" + opened.thread.thread_id).toBe(dm);
  expect((await again<{ messages: PlatformMessageView[] }>(dm + "/messages")).messages).toHaveLength(4);
  await me(group + "/members", { handle: "writer" });
  await chen(group, { bot_mode: "smart" }, 200, "PATCH");
  await me(group + "/messages", { body: "本人定稿", reviewed_group_draft: true });
  await gateway.botOrchestrator.waitForIdle();
  expect(inputs).toHaveLength(2);
  await me(group + "/messages", { body: "@writer 公开问题" });
  await gateway.botOrchestrator.waitForIdle();
  expect(inputs).toHaveLength(3);
});

it("rejects forged destinations, foreign agents, revoked sources and ledger replay after retraction", async () => {
  const { me, chen, group, dm, agent, draft, inputs, reference, reply } = await setup();
  await chen("im/draft-agent", agent, 403);
  await chen(dm + "/messages", undefined, 403);
  await me(group + "/messages", draft, 403);
  await me(dm + "/messages", { ...draft, private_draft: { ...reference, source_thread_id: dm.split("/").at(-1) } }, 403);
  const sent = await me<Sent>(dm + "/messages", draft);
  const id = await reply(sent.message.message_id);
  await chen("im/messages/" + draft.forwarded_message_id + "/retract", {});
  await me(dm + "/messages", draft, 404);
  await me(dm + "/draft-body", { ...reference, forwarded_message_id: draft.forwarded_message_id, reply_id: id }, 404);
  await chen(group + "/members/author", {}, 200, "DELETE");
  await me(dm + "/messages", draft, 403);
  expect(inputs).toHaveLength(1);
});

it("rejects a second source, stale version, blocked sender and changed main agent", async () => {
  const { me, chen, group, dm, draft, reference, reply, inputs } = await setup();
  const sent = await me<Sent>(dm + "/messages", draft);
  const id = await reply(sent.message.message_id);
  const { message } = await chen<Sent>(group + "/messages", { body: "另一条" });
  await me(dm + "/draft-body", { ...reference, forwarded_message_id: message.message_id,
    source_updated_at: message.updated_at, reply_id: id }, 400);
  await me(dm + "/messages", { ...draft, client_message_id: randomUUID(),
    private_draft: { ...reference, source_updated_at: "stale" } }, 404);
  await me("moderation/block", { blocked_handle: "chenmo" });
  await me(dm + "/messages", draft, 404);
  await me("moderation/block/chenmo", {}, 200, "DELETE");
  const { bot } = await me<{ bot: PublicActorView }>("bots", {
    handle: "another", display_name: "第二助手", bot_engine: "cloud_api",
    cloud_provider_id: "prov_openai", cloud_model: "gpt-4o-mini",
  });
  await me("im/draft-agent", { bot_actor_id: bot.actor_id });
  await me(dm + "/messages", draft, 403);
  expect(inputs).toHaveLength(1);
});
