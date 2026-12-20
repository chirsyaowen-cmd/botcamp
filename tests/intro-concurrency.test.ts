import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { IntroductionRecord, RankView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

async function listen(platformDbPath: string) {
  const api = new BotCampApiGateway({
    platformDbPath, autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
  const server = api.createNodeHttpServer();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections();
    api.close();
  }
  cleanup.push(close);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No HTTP port");
  const url = "http://127.0.0.1:" + address.port + "/v1/platform/";
  const post = (token: string, body: object, route = "botrank") => fetch(url + route, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  async function send(token: string, body: object, status = 200) {
    const response = await post(token, body);
    const view = await response.json() as RankView;
    expect(response.status, JSON.stringify(view).slice(0, 200)).toBe(status);
    return view;
  }
  async function current(token: string) {
    const { introductions } = await send(token, { kind: "introductions", op: "list" });
    expect(introductions?.records).toHaveLength(1);
    const row = introductions?.records[0];
    if (!row) throw Error("Missing introduction");
    return row;
  }
  return { store: api.platformStore, server, close, post, send, current };
}

function decision({ id, revision }: IntroductionRecord, choice = "agree") {
  return { kind: "introductions", op: "decide", id, revision, choice, confirmed: true };
}

// Keep a real manual group and invitation in the same database throughout.
// Count all other groups as well as the mapping to detect orphaned threads.
async function setup(profile = false) {
  const root = mkdtempSync(join(tmpdir(), "bc-intro-race-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "test.sqlite");
  const left = await listen(path);
  const { store } = left;
  store.inbox.enable();
  const account = (handle: string) =>
    store.registerHumanAccount({ handle, display_name: handle, password: randomUUID() + "aA!" });
  const a = account("april_intro"), b = account("ben_intro"), c = account("chris_intro");
  const { room: manual } = store.inboxAction(a.actor.actor_id, {
    action: "create", title: "Manual", members: [c.actor.actor_id], client_thread_id: randomUUID(),
  }) as {room: string};
  const first = a.session_token, second = b.session_token;
  for (const [token, summary] of [[first, "想交流社区冷启动经验"], [second, "分享摄影社区冷启动经验"]] as const) {
    const { draftId } = await left.send(token, { kind: "preview", text: summary, role: "buddy", domain: "custom" });
    await left.send(token, { kind: "publish", draftId, summary, alias: "交流伙伴", confirmed: true, disclosed: [],
      ...(profile ? { privacy: { chat: true, group: false, project: "private", notes: "internal", ceiling: "hidden" } } : {}),
      introduction: { topic: "社区冷启动", prechat: true, autoGroup: false, willing: true, available: true } });
  }
  const right = await listen(path);
  const mine = await left.current(first), peer = await right.current(second);
  expect(peer).toMatchObject({ id: mine.id, state: "ask" });
  expect(mine.state).toBe("ask");
  function check(node: typeof left, room?: string) {
    const db = node.store.getDatabaseHandle();
    expect(db.prepare("SELECT thread_id FROM im_threads WHERE thread_kind='group' AND thread_id<>?").all(manual))
      .toEqual(room ? [{ thread_id: room }] : []);
    expect(db.prepare("SELECT room FROM im_room_policy WHERE room<>?").all(manual)).toEqual(room ? [{ room }] : []);
    expect(db.prepare("SELECT opportunity,room FROM im_introduction_rooms").all())
      .toEqual(room ? [{ opportunity: mine.id, room }] : []);
    expect(db.prepare("SELECT id,room FROM br_intro_pairs").all()).toEqual([{ id: mine.id, room: room ?? null }]);
    expect(db.prepare("SELECT pair,room FROM br_group_rooms").all()).toEqual(room ? [{ pair: mine.matchId, room }] : []);
    expect(db.prepare("SELECT room,recipient FROM im_invitations").all())
      .toEqual([{ room: manual, recipient: c.actor.actor_id }]);
    if (room) {
      for (const self of [a, b]) {
        const actor = self.actor.actor_id;
        expect(node.store.getThreadSummaryForActor(room, actor).members.map(m => m.actor_id).sort())
          .toEqual([a.actor.actor_id, b.actor.actor_id, "act_bot_doc_writer"].sort());
        expect(node.store.inbox.state(actor).settings.find(s => s.room === room)?.new_match).toBe(true);
      }
      expect(db.prepare("SELECT COUNT(*) AS n FROM im_messages WHERE thread_id=?").get(room)).toEqual({ n: 1 });
    }
  }
  return { path, left, right, first, second, mine, peer, check };
}

it("serializes simultaneous decisions and duplicate clicks over two HTTP servers sharing a SQLite file", async () => {
  const { left, right, first, second, mine, peer, check } = await setup();
  const receipts = await Promise.all([
    left.send(first, decision(mine)), right.send(second, decision(peer)),
    right.send(first, decision(mine)), left.send(second, decision(peer)),
  ]);
  const { room } = await right.current(first);
  expect(room).toBeTruthy();
  expect(await left.current(second)).toMatchObject({ room, state: "grouped", revision: peer.revision + 1 });
  for (const receipt of receipts) {
    const record = receipt.introductions?.records[0];
    expect(record?.revision).toBe(1);
    if (record?.room) expect(record.room).toBe(room);
  }
  await Promise.all([left, right].map(node => node.send(first, { kind: "introductions", op: "advance" })));
  check(left, room);
  check(right, room);
});

it("shares a single opportunity across the profile chat and matching endpoints", async () => {
  const { left, right, first, second, mine, peer, check } = await setup(true);
  const matchId = mine.matchId;
  const view = await right.post(second, { op: "view", matchId }, "privacy");
  expect(view.status).toBe(200);
  const { group } = await view.json() as { group: { version: string; status: string } };
  expect(group.status).toBe("confirm");
  const accept = { op: "group", matchId, version: group.version, decision: "agree", confirmed: true };
  const [response] = await Promise.all([
    right.post(second, accept, "privacy"), left.send(first, decision(mine)),
  ]);
  expect(response.status).toBe(200);
  await response.json();
  const { room } = await right.current(second);
  expect(room).toBeTruthy();
  const retry = await left.post(second, accept, "privacy");
  expect(await retry.json()).toMatchObject({ room, status: "joined" });
  await right.send(second, decision(peer));
  expect(await left.current(first)).toMatchObject({ room, state: "grouped" });
  check(left, room);
});

it("never acknowledges withdrawal if the other acceptance already committed the group", async () => {
  const { left, right, first, second, mine, peer, check } = await setup();
  await left.send(first, decision(mine));
  const agreed = await left.current(first);
  const [withdrawal] = await Promise.all([
    left.post(first, decision(agreed, "withdraw")), right.send(second, decision(peer)),
  ]);
  await withdrawal.json();
  const me = await right.current(first), them = await left.current(second);
  if (withdrawal.ok) {
    expect(me.state).toBe("withdrawn");
    expect(them.state).toBe("agreed");
    await left.send(first, decision(mine), 409);
    await right.send(second, decision(peer));
    check(left);
  } else {
    expect(withdrawal.status).toBe(409);
    expect(me.room).toBeTruthy();
    expect(them.room).toBe(me.room);
    check(left, me.room);
  }
});

it("rolls back both the last vote and IM writes, then recovers a lost HTTP receipt after restart", async () => {
  const { path, left, right, first, second, mine, peer, check } = await setup();
  await left.send(first, decision(mine));
  const db = left.store.getDatabaseHandle();
  db.exec(`CREATE TRIGGER fail_mapping BEFORE UPDATE OF room ON br_intro_pairs WHEN NEW.room IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'failed final link'); END;`);
  const accept = decision(peer);
  await right.send(second, accept, 500);
  check(left);
  expect(await left.current(second)).toEqual(peer);
  expect((await right.current(first)).state).toBe("agreed");
  db.exec("DROP TRIGGER fail_mapping");

  // Drop the socket at the response boundary, after dispatch has committed.
  let status = 0;
  right.server.prependOnceListener("request", (_request, response) => {
    response.end = () => {
      status = response.statusCode;
      return response.destroy();
    };
  });
  await expect(right.post(second, accept)).rejects.toThrow();
  expect(status).toBe(200);
  const { room } = await left.current(first);
  expect(room).toBeTruthy();
  check(left, room);
  left.close();
  right.close();
  const reopened = await listen(path);
  expect(await reopened.current(second)).toMatchObject({ room, state: "grouped" });
  const retry = await reopened.send(second, accept);
  expect(retry.introductions?.records[0]?.room).toBe(room);
  check(reopened, room);
});
