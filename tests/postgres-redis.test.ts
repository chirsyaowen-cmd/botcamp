import { randomBytes, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { PlatformEventHub, type PlatformRealtimeEvent } from "../services/api/src/platform-events.js";
import { RedisInvalidationBus, redisBusFromEnv } from "../services/api/src/storage/redis-bus.js";
import { openPostgres, pgNative } from "../services/api/src/storage/postgres.js";
import { LearningStore } from "../services/api/src/botrank/learning.js";

const binary = process.env.BOTCAMP_TEST_REDIS_SERVER;
const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function eventually(f: () => boolean, timeout = 4_000) {
  const end = Date.now() + timeout;
  while (!f() && Date.now() < end) await sleep(20);
  expect(f()).toBe(true);
}

function postgres() {
  if (!url) throw Error("Test-only local PostgreSQL required");
  const uri = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(uri.hostname)
    || (uri.search && (!uri.searchParams.get("host")?.startsWith("/") ||
      [...uri.searchParams.keys()].length !== 1))) throw Error("A local test server is required");
  const schema = "test_wake_" + randomBytes(10).toString("hex");
  const db = openPostgres({ url, schema, createSchema: "exclusive" });
  cleanup.push(() => {
    try { pgNative(db, "DROP SCHEMA " + schema + " CASCADE"); } finally { db.close(); }
  });
  return { url, schema, db };
}

/** Never attach to a configured Redis. Use a fresh child, password, loopback port and private data directory. */
async function fixture() {
  if (!binary) throw Error("Missing path to a test redis-server binary");
  const serverBinary = binary;
  const root = mkdtempSync(join(tmpdir(), "botcamp-wake-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const reserve = createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const addr = reserve.address();
  if (!addr || typeof addr === "string") throw Error("No port");
  const port = String(addr.port);
  await new Promise<void>(done => reserve.close(() => done()));
  const password = randomBytes(16).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const args = ["--port", port, "--bind", "127.0.0.1", "--save", "", "--appendonly", "no",
    "--requirepass", password, "--dir", root, "--daemonize", "no"];
  const env = { PATH: "/usr/bin:/bin", LD_LIBRARY_PATH: resolve(dirname(binary), "../lib/x86_64-linux-gnu") };
  async function start() {
    const redis = spawn(serverBinary, args, { cwd: root, env });
    let log = "";
    redis.stdout.setEncoding("utf8").on("data", chunk => { log += String(chunk); });
    let failed = false;
    redis.on("error", () => { failed = true; });
    const stop = async () => {
      if (redis.exitCode !== null || redis.signalCode || failed) return;
      const end = once(redis, "exit");
      redis.kill("SIGTERM");
      await end;
    };
    cleanup.push(stop);
    await eventually(() => failed || log.includes("Ready to accept connections"));
    if (failed) throw Error("Could not start a local Redis server");
    return stop;
  }
  const stop = await start();
  const endpoint = "redis://:" + password + "@127.0.0.1:" + port;
  const bus = (namespace = "scope", key = secret) => {
    const instance = redisBusFromEnv({ BOTCAMP_REDIS_URL: endpoint, BOTCAMP_REDIS_NAMESPACE: namespace,
      BOTCAMP_REDIS_SECRET: key });
    if (!instance) throw Error("Bus not initialized");
    cleanup.push(() => instance.close());
    return instance;
  };
  function cli(...command: string[]): ChildProcess {
    const child = spawn(join(dirname(serverBinary), "redis-cli"), ["--raw", "-h", "127.0.0.1", "-p", port, ...command],
      { env: { ...env, REDISCLI_AUTH: password }, cwd: root });
    cleanup.push(() => { child.kill(); });
    return child;
  }
  return { bus, stop, start, root, cli };
}

it("does not resolve live configuration implicitly and rejects partial settings without reporting secrets", () => {
  expect(redisBusFromEnv({})).toBeUndefined();
  const options = { url: "redis://:sensitive@127.0.0.1:1", namespace: "local", secret: randomUUID() };
  for (const bad of [{ namespace: "" }, { url: "http://sensitive.example" }, { secret: "sensitive" }]) {
    expect(() => new RedisInvalidationBus({ ...options, ...bad })).toThrowError(/^Invalid Redis invalidation settings/);
  }
});

it.skipIf(!binary)("relays only encrypted wakeups with live thread and audience checks, rejecting replays", async () => {
  const { bus, cli } = await fixture();
  const pub = bus(), sub = bus(), wrong = bus("scope", randomUUID()), other = bus("other");
  const origin = new PlatformEventHub({ nodeId: "node-a", externalBus: pub });
  let allowed = true;
  const peer = new PlatformEventHub({ nodeId: "node-b", externalBus: sub,
    canAccessThread: (tid, actor) => allowed && tid === "secret-thread" && actor === "recipient",
    isBlockedBetween: (actor, sender) => actor === "recipient" && sender === "blocked" });
  cleanup.push(() => { origin.close(); peer.close(); });
  const remote: PlatformRealtimeEvent[] = [], local: PlatformRealtimeEvent[] = [], unauthorized: unknown[] = [];
  origin.subscribe("recipient", e => local.push(e));
  peer.subscribe("recipient", e => remote.push(e));
  peer.subscribe("outsider", e => unauthorized.push(e));
  wrong.subscribe(e => unauthorized.push(e));
  other.subscribe(e => unauthorized.push(e));
  expect(await Promise.all([pub.ready(), sub.ready(), wrong.ready(), other.ready()])).toEqual([true, true, true, true]);
  const channel = "botcamp:invalidate:v1:scope";
  let raw = "";
  cli("SUBSCRIBE", channel).stdout?.on("data", chunk => { raw += String(chunk); });
  await eventually(() => raw.includes(channel));
  const send = (senderActorId = "factory") => origin.publish({ type: "im.message.created",
    senderActorId, targetActorIds: ["recipient", "outsider"], threadId: "secret-thread",
    payload: { body: "private-invoice" }, transformForSubscriber: () => ({ body: "private-price" }) });
  for (let i = 0; i < 20; i++) send();
  await eventually(() => remote.length === 1 && raw.includes("message"));
  expect(local).toHaveLength(20);
  expect(remote[0]).toMatchObject({ type: "sync.applied", payload: {}, actor_handle: null });
  expect(JSON.stringify(remote) + raw).not.toMatch(/private-invoice|private-price|secret-thread|recipient|factory/);
  expect(pub.status.published).toBe(1);
  const packet = raw.trim().split("\n").at(-1);
  if (!packet) throw Error("Missing encrypted wakeup");
  cli("PUBLISH", channel, packet);
  cli("PUBLISH", channel, "malformed");
  await eventually(() => sub.status.dropped >= 2);
  send("blocked");
  await eventually(() => sub.status.received >= 2);
  allowed = false;
  send();
  await eventually(() => sub.status.received >= 3);
  expect(remote).toHaveLength(1);
  expect(unauthorized).toEqual([]);
  expect(wrong.status.received).toBe(0);
  expect(other.status.received).toBe(0);
  expect(peer.getEventsSince(0, "recipient")).toEqual([]);
}, 20_000);

it.skipIf(!binary)("preserves local delivery while disconnected and resubscribes after a fresh Redis restart", async () => {
  const { bus, start, stop } = await fixture();
  const pub = bus(), sub = bus();
  expect(await pub.ready()).toBe(true);
  expect(await sub.ready()).toBe(true);
  const remote: unknown[] = [], local: unknown[] = [];
  const origin = new PlatformEventHub({ nodeId: "node-1", externalBus: pub });
  cleanup.push(() => origin.close());
  sub.subscribe(e => remote.push(e));
  const peer = new PlatformEventHub({ nodeId: "node-2", externalBus: sub });
  cleanup.push(() => peer.close());
  const received: PlatformRealtimeEvent[] = [];
  peer.subscribe("observer", e => received.push(e));
  origin.subscribe("observer", e => local.push(e));
  const post = () => origin.publish({ type: "social.post.created", payload: { title: "public" } });
  post();
  await eventually(() => remote.length === 1);
  await stop();
  await eventually(() => !pub.status.ready && !sub.status.ready);
  post();
  expect(local).toHaveLength(2);
  expect(pub.status.pending).toBe(0);
  await start();
  expect(await pub.ready(5_000)).toBe(true);
  expect(await sub.ready(5_000)).toBe(true);
  // A missed pub/sub interval should wake the browser without a new write.
  expect(received.slice(-2)).toMatchObject([
    { type: "sync.applied", payload: {}, actor_handle: null },
    { type: "region.updated", payload: {}, actor_handle: null },
  ]);
  expect(sub.status.published).toBe(0);
  expect(JSON.stringify(received)).not.toContain("public");
  post();
  await eventually(() => remote.length === 2);
  expect(pub.status.reconnects).toBeGreaterThan(0);
  sub.close();
  sub.close();
  post();
  await sleep(200);
  expect(remote).toHaveLength(2);
}, 20_000);

it.skipIf(!url)("batches mixed-scope recommendation writes, duplicates, grants and decayed credibility on PostgreSQL", () => {
  const { db } = postgres();
  const ledger = new LearningStore(db);
  const rows = Array.from({ length: 180 }, (_, i) => ({
    viewerId: i % 2 ? "owner" : "another", scope: "circle:" + i % 2, matchId: "pair" + i,
    subjectKind: "agent" as const, peerId: "agent" + i, peerOwnerId: "holder" + i,
    task: "translate", domain: "agent", intentId: "demand", candidateId: "supply" + i,
    requestId: "slate", features: { base: 0.7 }, position: i + 1, reason: "public",
  }));
  const last = rows.at(-1);
  if (!last) throw Error("No input");
  ledger.setConsent(last.viewerId, last.scope, true);
  const ids = ledger.recordRecommendations(rows);
  expect(new Set(ids).size).toBe(rows.length);
  expect(ledger.recordRecommendations(rows)).toEqual(ids);
  const id = ids.at(-1);
  if (!id) throw Error("No recommendation");
  ledger.recordFeedback(last.viewerId, id, "useful");
  ledger.outcome({ ...last, evidenceId: "verified", kind: "delivered" });
  const readings = ledger.signals(rows);
  expect(readings.slice(0, -1).every(item => item.samples === 0 && item.preference === 0.5)).toBe(true);
  expect(readings.at(-1)?.affinity).toBeGreaterThan(0.5);
  expect(readings.at(-1)?.reliabilityLower).toBeCloseTo(ledger.posterior(last, "reliability").interval[0], 5);
  ledger.revoke(last.viewerId, last.scope);
  expect(ledger.signals(rows).every(item => item.samples === 0)).toBe(true);
}, 30_000);

it.skipIf(!url || !binary)("wakes a second gateway's live HTTP SSE subscriber and re-reads the committed post through PostgreSQL", async () => {
  const { url, schema } = postgres();
  const { bus, root, stop } = await fixture();
  const node = async (id: string) => {
    const externalEventBus = bus();
    const gateway = new BotCampApiGateway({
      deploymentMode: "saas", cleanWorkspaceBootstrap: true, autoSeedPlatform: false, allowDevImpersonation: false,
      postgres: { url, schema, createSchema: false, blobDirectory: join(root, "blobs") }, externalEventBus, nodeId: id,
    });
    const server = gateway.createNodeHttpServer();
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      gateway.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("No listener");
    expect(await externalEventBus.ready()).toBe(true);
    return { gateway, bus: externalEventBus, api: "http://127.0.0.1:" + addr.port + "/v1/platform" };
  };
  const a = await node("sender"), b = await node("receiver");
  const register = (handle: string) => a.gateway.platformStore.registerHumanAccount({
    handle, display_name: handle, password: randomUUID() + "xW!",
  });
  const writer = register("wake_author"), reader = register("wake_reader");
  const auth = (token: string) => ({ authorization: "Bearer " + token });
  const abort = new AbortController();
  cleanup.push(() => abort.abort());
  const stream = await fetch(b.api + "/events", { headers: auth(reader.session_token), signal: abort.signal });
  expect(stream.status).toBe(200);
  if (!stream.body) throw Error("No SSE stream");
  const readerStream = stream.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  const waitFor = async (name: string) => {
    const deadline = setTimeout(() => abort.abort(), 6_000);
    try {
      while (!body.includes("event: " + name)) {
        const part = await readerStream.read();
        if (part.done) throw Error("SSE stream closed before " + name);
        body += decoder.decode(part.value);
      }
    } finally { clearTimeout(deadline); }
  };
  await waitFor("connected");
  const post = async (title: string) => {
    const response = await fetch(a.api + "/social/posts", { method: "POST",
      headers: { ...auth(writer.session_token), "content-type": "application/json" },
      body: JSON.stringify({ title, body: "周六一起到杭州滨江参加网球练习赛，招募单打球友。" }) });
    expect(response.status, (await response.text()).slice(0, 120)).toBe(201);
  };
  const feed = async () => {
    const response = await fetch(b.api + "/social/feed", { headers: auth(reader.session_token) });
    expect(response.status).toBe(200);
    return response.text();
  };
  await post("第一次跨节点更新");
  await waitFor("sync.applied");
  expect(body).not.toMatch(/第一次跨节点更新|wake_author|滨江/);
  expect(await feed()).toContain("第一次跨节点更新");
  await stop();
  await eventually(() => !a.bus.status.ready && !b.bus.status.ready);
  await post("停用通知仍可读取");
  expect(await feed()).toContain("停用通知仍可读取");
  abort.abort();
}, 60_000);

it.skipIf(!binary)("can start without Redis, bounds queues and splits large private audiences without widening them", async () => {
  const { stop, start, bus } = await fixture();
  await stop();
  const pub = bus(), sub = bus();
  expect(await pub.ready(150)).toBe(false);
  await start();
  expect(await pub.ready(6_000)).toBe(true);
  expect(await sub.ready(6_000)).toBe(true);
  const hub = new PlatformEventHub({ nodeId: "A", externalBus: pub });
  const peer = new PlatformEventHub({ nodeId: "B", externalBus: sub });
  cleanup.push(() => { hub.close(); peer.close(); });
  const viewer: string[] = [], outsider: string[] = [];
  peer.subscribe("person100", e => viewer.push(e.type));
  peer.subscribe("outside", e => outsider.push(e.type));
  hub.publish({ type: "im.typing", targetActorIds: ["outside"], payload: {} });
  hub.publish({ type: "workspace.task.updated", targetActorIds: null, payload: {} });
  hub.publish({ type: "workspace.task.updated", targetActorIds: [], payload: {} });
  const targets = Array.from({ length: 3_000 }, (_, i) => "person" + i);
  hub.publish({ type: "region.updated", targetActorIds: [...targets, ...targets], payload: {} });
  await eventually(() => sub.status.received >= Math.ceil(targets.length / 512));
  expect(viewer).toEqual(["region.updated"]);
  expect(outsider).toEqual([]);
  for (let i = 0; i < 500; i++) {
    hub.publish({ type: "sync.applied", targetActorIds: ["target" + i], payload: {} });
  }
  expect(pub.status.pending).toBe(256);
  expect(pub.status.dropped).toBeGreaterThanOrEqual(244);
  pub.close();
  expect(pub.status.pending).toBe(0);
}, 20_000);
