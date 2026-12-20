import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ForwardArtifactInput } from "../packages/contracts/src/index.js";
import { forwardArtifact } from "../services/api/src/forward-artifact.js";
import { BotCampApiGateway, type PlatformMessageView } from "../services/api/src/index.js";

let dir: string;
let gateway: BotCampApiGateway;
const open = () => new BotCampApiGateway({
  platformDbPath: join(dir, "messages.sqlite"), autoSeedPlatform: false,
  allowDevImpersonation: false, defaultBrowserPrincipalId: null,
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "forward-artifact-"));
  gateway = open();
  gateway.platformStore.inbox.enable();
});
afterEach(() => {
  gateway.close();
  rmSync(dir, {recursive: true, force: true});
});

const path = "/v1/platform/im/forward-artifact";
function required<T>(value: T | null | undefined): T {
  if (value == null) throw Error("Missing fixture data");
  return value;
}

function user(handle: string) {
  const {actor, session_token} = gateway.platformStore.registerHumanAccount({handle, display_name: handle, password: randomUUID()});
  async function call(url: string, body: object | null, expected: number) {
    const result = await gateway.dispatch({
      path: url, method: body ? "POST" : "GET", headers: {authorization: "Bearer " + session_token},
      ...(body ? {body} : {}),
    });
    expect(result.status, String((result.body as {error?: {message: string}}).error?.message)).toBe(expected);
    return result.body;
  }
  return {
    id: actor.actor_id, handle, call,
    send: (input: object, status = 201) => call(path, input, status) as Promise<{message: PlatformMessageView; deduplicated: boolean}>,
    messages: (threadId: string) => gateway.platformStore.listThreadMessages({threadId, viewerActorId: actor.actor_id}).messages
      .filter(m => m.message_kind !== "system"),
  };
}

const longText = "  /task @doc_helper " + "example\n".repeat(45) + "tail-marker\n";
const binary = ["cover.png", "film.mp4", "record.pdf"];
const bytes = (filename: string, rev: number) => Buffer.from(filename + "\0contents-" + rev);
function fixture() {
  const owner = user("originator"), peer = user("recipient"), other = user("observer");
  const store = gateway.platformStore;
  const me = owner.id;
  const bot = required(store.projectReviews.main(me));
  const source = store.createOrGetDirectThread(me, bot.handle, {clientThreadId: "original", title: "private-title"}).thread.thread_id;
  const dm = store.createOrGetDirectThread(me, peer.handle).thread.thread_id;
  store.inboxAction(me, {action: "request", actor_id: peer.id});
  store.inboxAction(peer.id, {action: "accept", actor_id: me});
  const {room} = store.inboxAction(me, {
    action: "create", members: [peer.id], title: "team", client_thread_id: randomUUID(),
  }) as {room: string};
  const taskId = store.createWorkspaceTask({
    requestedByActorId: me, assignedBotActorId: bot.actor_id, threadId: source,
    title: "private-title", goal: "private-goal", status: "running",
  }).task_id;
  function deliver(revision: number) {
    if (revision > 1) store.beginWorkspaceTaskRevision({
      taskId, actorId: me, feedback: "private-revision", skipInsertingUserMessage: true,
    });
    return store.completeWorkspaceTaskDelivery({
      taskId, expectedRevision: revision, summary: "private-summary", artifacts: [
        {filename: "private-name.md", language: "markdown", content: revision === 3 ? longText : "private-version-" + revision},
        {filename: "notes.csv", language: "csv", content: "private-notes-" + revision},
        ...binary.map(name => ({filename: "private-dir/" + name, language: "binary", content: "private-placeholder",
          content_base64: bytes(name, revision).toString("base64"), base_content_base64: "private-base"})),
        {filename: "long.txt", language: "text", content: "text".repeat(5000) + "end"},
      ],
    }).task;
  }
  for (let n = 1; n <= 5; n++) deliver(n);
  const task = store.getWorkspaceTask(taskId);
  const choose = (name = "private-name.md", revision = 3, thread = dm): ForwardArtifactInput => ({
    sender_actor_id: me, task_id: taskId, thread_id: thread, revision, confirmed: true, client_message_id: randomUUID(),
    artifact_id: required(task.revision_history?.find(v => v.revision === revision)?.artifacts.find(a => a.filename.endsWith(name))).artifact_id,
  });
  return {owner, peer, other, store, me, dm, room, source, taskId, choose, deliver, main_id: bot.actor_id};
}

it("delivers one exact historical body without commands, tasks, notifications or alternate versions", async () => {
  const {owner, peer, other, dm, room, source, taskId, choose, store, deliver, main_id} = fixture();
  const input = choose();
  const assistant = (status: number, patch = {}) => owner.call(path + "/assistant", {...input, main_id, ...patch}, status);
  await assistant(403);
  await owner.send({...input, confirmed: false}, 403);
  await owner.send({...input, body: "substitution"}, 400);
  await owner.send({...input, revision: 4}, 409);
  await owner.send({...input, artifact_id: "missing"}, 409);
  await owner.send({...input, thread_id: source}, 403);
  await other.send(input, 403);
  await peer.send({...input, sender_actor_id: peer.id}, 403);
  expect(peer.messages(dm)).toEqual([]);
  const before = store.getWorkspaceTask(taskId);
  const sent = await Promise.all([owner.send(input), owner.send(input)]);
  expect(sent.map(r => r.deduplicated).sort()).toEqual([false, true]);
  const message = required(sent[0]).message;
  expect(required(sent[1]).message.message_id).toBe(message.message_id);
  expect(peer.messages(dm)).toMatchObject([{body: longText, task_card: null, attachments: [], commands: [], mentions: [],
    forwarded_message: null, forwarded_post: null, reply_to: null}]);
  expect(peer.messages(room)).toHaveLength(0);
  for (const secret of ["private-", source, taskId, input.artifact_id, input.client_message_id]) {
    expect(JSON.stringify(peer.messages(dm))).not.toContain(secret);
  }
  await peer.call("/v1/platform/workspace/tasks/" + taskId, null, 403);
  expect(() => peer.messages(source)).toThrow();
  expect(() => other.messages(dm)).toThrow();
  expect(store.searchPlatform({viewerActorId: peer.id, query: "private-notes"}).messages).toHaveLength(0);
  expect(store.searchPlatform({viewerActorId: other.id, query: "tail-marker"}).messages).toHaveLength(0);
  expect(await assistant(200)).toEqual({message_id: message.message_id, thread_id: dm, deduplicated: true});
  await assistant(403, {main_id: "other"});
  await assistant(403, {revision: 5});
  await owner.send({...input, thread_id: room}, 409);
  await owner.send(choose("private-name.md", 3, room));
  expect(peer.messages(room)).toMatchObject([{body: longText}]);
  expect(store.getWorkspaceTask(taskId)).toEqual(before);
  deliver(6);
  gateway.close();
  gateway = open();
  expect((await owner.send(input)).message.body).toBe(longText);
  expect(peer.messages(dm)).toHaveLength(1);
  gateway.platformStore.retractMessage({actorId: owner.id, messageId: message.message_id});
  await owner.send(input, 409);
  await assistant(409);
  expect(peer.messages(dm)).toMatchObject([{is_retracted: true, body: ""}]);
});

it("copies only the selected bytes into a destination-owned upload and rechecks originals on retries", async () => {
  const {owner, peer, other, dm, store, choose} = fixture();
  const db = store.getDatabaseHandle();
  const count = () => Number(db.prepare("SELECT COUNT(*) AS n FROM platform_uploads").get()?.n);
  const initial = count();
  for (const [i, name] of [...binary, "notes.csv", "long.txt"].entries()) {
    const revision = name === "notes.csv" ? 5 : 3;
    const input = choose(name, revision);
    const result = await owner.send(input);
    const message = required(peer.messages(dm).at(-1));
    expect(message.attachments).toHaveLength(1);
    const attachment = required(message.attachments[0]);
    expect(attachment.filename).toBe(name);
    expect(attachment.mime_type).toBe(["image/png", "video/mp4", "application/pdf", "text/csv; charset=utf-8",
      "text/plain; charset=utf-8"][i]);
    expect(JSON.stringify(message)).not.toMatch(/private-(?:dir|base|title|summary|placeholder|version)/);
    const expected = name === "notes.csv" ? Buffer.from("private-notes-5") :
      name === "long.txt" ? Buffer.from("text".repeat(5000) + "end") : bytes(name, 3);
    expect(await peer.call(required(attachment.url), null, 200)).toEqual(expected);
    await other.call(required(attachment.url), null, 403);
    expect((await owner.send(input)).message.message_id).toBe(result.message.message_id);
    expect(count()).toBe(initial + i + 1);
    expect(peer.messages(dm)).toHaveLength(i + 1);
    db.prepare("DELETE FROM workspace_artifacts WHERE artifact_id=?").run(input.artifact_id);
    await owner.send(input, 409);
    await owner.send({...input, client_message_id: randomUUID()}, 409);
    expect(await peer.call(required(attachment.url), null, 200)).toEqual(expected);
  }
});

it("enforces invitation, block and membership rules at the time of delivery without leaking uploads", async () => {
  const {owner, peer, other, store, me, dm, room, choose} = fixture();
  const next = (target: string) => choose("film.mp4", 3, target);
  const stranger = store.createOrGetDirectThread(me, other.handle).thread.thread_id;
  const pending = next(stranger);
  await owner.send(pending, 403);
  store.sendMessage({senderActorId: me, threadId: stranger, body: "hello"});
  await owner.send(pending, 403);
  const decline = {action:"decline_direct", thread_id:stranger};
  await other.call("/v1/platform/im/inbox", decline, 200);
  await owner.send(pending, 403);
  await owner.send(choose("private-name.md", 3, stranger), 403);
  expect(other.messages(stranger).map(m=>m.body)).toEqual(["hello"]);
  const direct = next(dm), group = next(room);
  await peer.call("/v1/platform/blocks", {blocked_actor_id: me}, 201);
  await owner.send(direct, 403);
  await owner.send(group, 403);
  expect(store.getDatabaseHandle().prepare("SELECT COUNT(*) AS n FROM platform_uploads").get()?.n).toBe(0);
  expect(peer.messages(room)).toHaveLength(0);
  store.governance.unblockActor({blocker_actor_id: peer.id, blocked_actor_id: me});
  store.inboxAction(me, {action: "invite", members: [other.id], thread_id: room});
  store.inboxAction(other.id, {action: "agree", thread_id: room});
  await peer.call("/v1/platform/blocks", {blocked_actor_id: me}, 201);
  const events: unknown[] = [];
  gateway.platformEvents.subscribe(peer.id, event => {
    if (event.type === "im.message.created") events.push(event.payload);
  });
  const before = gateway.platformEvents.getLatestSeq();
  const {message} = await owner.send(group);
  expect((await owner.send(group)).deduplicated).toBe(true);
  expect(other.messages(room)).toHaveLength(1);
  expect(peer.messages(room).map(m=>m.message_id)).toEqual([message.message_id]);
  expect(events).toMatchObject([{silent:true,message:{message_id:message.message_id}}]);
  expect(gateway.platformEvents.getEventsSince(before,peer.id).filter(e=>e.type==="im.message.created")
    .map(e=>e.payload)).toMatchObject([{silent:true,message:{message_id:message.message_id}}]);
  expect(store.getThreadSummaryForActor(room,peer.id)).toMatchObject({is_read_only:false,unread_alert_count:0});
  const file = required(message.attachments[0]?.url);
  expect(await other.call(file, null, 200)).toEqual(bytes("film.mp4", 3));
  await peer.call(file, null, 403);
  const waiting = next(room);
  store.updateThreadMemberRole({threadId: room, actorId: me, targetHandleOrActorId: other.id, role: "owner"});
  store.removeMemberFromThread({threadId: room, actorId: me, targetHandleOrActorId: me});
  await owner.send(waiting, 403);
  await owner.send(group, 403);
  expect(other.messages(room)).toHaveLength(1);
});

it("rolls back a failed file copy, preserves shared bytes and rechecks grants before retrying", async () => {
  const {owner, peer, store, dm, me, main_id} = fixture();
  const task = store.createWorkspaceTask({
    requestedByActorId: me, assignedBotActorId: main_id, threadId: null,
    title: "Document", goal: "Assemble", status: "running",
  });
  const data = bytes("archive", 1);
  const delivery = store.completeWorkspaceTaskDelivery({
    taskId: task.task_id, expectedRevision: 1, summary: "done",
    artifacts: [{filename: "archive.pdf", language: "binary", content: "", content_base64: data.toString("base64")}],
  }).task;
  const input = {
    sender_actor_id: peer.id, thread_id: dm, task_id: task.task_id, revision: 1, confirmed: true,
    artifact_id: required(delivery.artifacts[0]).artifact_id, client_message_id: randomUUID(),
  };
  const grants = "/v1/platform/ledger/grants";
  const grant = async (scope: string) => (await owner.call(grants, {
    resource_kind: "task", resource_id: task.task_id, grantee_actor_id: peer.id, scope,
  }, 201) as {grant: {grant_id: string}}).grant.grant_id;
  const revoke = (id: string) => owner.call(grants + "/" + id + "/revoke", {}, 200);
  const read = await grant("read");
  await peer.send(input, 403);
  await revoke(read);
  const execute = await grant("execute");
  const db = store.getDatabaseHandle();
  const blobs = () => readdirSync(dir, {recursive: true, encoding: "utf8"}).filter(name => name.toString().endsWith(".blob"));
  const fail = (clientId: string) => {
    db.exec(`CREATE TRIGGER interrupt_forward BEFORE INSERT ON im_messages
      WHEN NEW.message_kind='forward' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    try {
      expect(() => forwardArtifact(store, peer.id, {...input, client_message_id: clientId}, false)).toThrow("interrupted");
    } finally {
      db.exec("DROP TRIGGER interrupt_forward");
    }
  };
  fail(input.client_message_id);
  expect(blobs()).toEqual([]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM platform_uploads").get()?.n).toBe(0);
  expect(owner.messages(dm)).toEqual([]);
  const sent = await peer.send(input);
  const url = required(sent.message.attachments[0]?.url);
  fail(randomUUID());
  expect(blobs()).toHaveLength(1);
  expect(await owner.call(url, null, 200)).toEqual(data);
  await revoke(execute);
  await peer.send(input, 403);
  await peer.send({...input, client_message_id: randomUUID()}, 403);
  await peer.call(path + "/assistant", {...input, main_id}, 403);
  expect(owner.messages(dm)).toHaveLength(1);
});

it("keeps group history searchable without exposing blocked attachment excerpts or counts", async () => {
  const {owner, peer, other, store, me, room, choose} = fixture();
  store.inboxAction(me, {action: "invite", members: [other.id], thread_id: room});
  store.inboxAction(other.id, {action: "agree", thread_id: room});
  const {message} = await owner.send(choose("notes.csv", 3, room));
  const search = (viewerActorId: string, query: string) =>
    store.searchPlatform({viewerActorId, query, threadId: room, scope: "messages", limit: 1});
  await peer.call("/v1/platform/blocks", {blocked_actor_id: me}, 201);
  await peer.call(required(message.attachments[0]?.url), null, 403);
  expect(peer.messages(room)).toMatchObject([{message_id: message.message_id}]);
  expect(search(peer.id, "notes")).toMatchObject({
    counts: {messages: 1}, messages: [{message_id: message.message_id}],
  });
  for (const query of ["private", "priv", "notes private"]) {
    expect(search(peer.id, query)).toMatchObject({counts: {messages: 0, total: 0}, messages: []});
    expect(search(other.id, query)).toMatchObject({
      counts: {messages: 1}, messages: [{message_id: message.message_id}],
    });
  }
  store.governance.unblockActor({blocker_actor_id: peer.id, blocked_actor_id: me});
  expect(search(peer.id, "private").messages[0]?.snippet).toContain("private-notes-3");
});
