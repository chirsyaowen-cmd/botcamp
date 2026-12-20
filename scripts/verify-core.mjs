// Exercise an extracted, trusted portable build, with no access to a configured
// installation, model provider, or remote database. The client uses only HTTP.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createInterface } from "node:readline";
import { clearTimeout, setTimeout } from "node:timers";
import { setTimeout as wait } from "node:timers/promises";

const [, , root, workers = "16", samples = "1000"] = process.argv;
const concurrency = Number(workers), requests = Number(samples);
if (!root || process.argv.length > 5 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 128 ||
    !Number.isInteger(requests) || requests < Math.max(10, concurrency) || requests > 100_000) {
  throw new Error("Usage: node scripts/verify-core.mjs <extracted directory> [concurrency 1-128] [mixed HTTP requests 10-100000, >= concurrency]");
}
const seconds = Number(process.env.BOTCAMP_SOAK_SECONDS ?? 0);
assert.ok(Number.isInteger(seconds) && seconds>=0 && seconds<=72*3600, "Expected 0 to 259200 soak seconds");
const launcher = resolve(root, "bin/botcamp");
assert.ok(statSync(launcher).isFile());
const directory = mkdtempSync(join(tmpdir(), "botcamp-core-"));
let base;
const round = value => Math.round(value * 100) / 100;
const report = { concurrency, requests, storage: "SQLite", transport: "loopback HTTP" };

async function serve(run) {
  const start = performance.now();
  const child = spawn("/bin/bash", [launcher, "server", "--host", "127.0.0.1", "--port", "0", "--data-dir", directory], {
    cwd: directory, stdio: ["ignore", "pipe", "inherit"],
    env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory, BOTCAMP_DISABLE_RUNNER: "1" },
  });
  const closed = once(child, "close");
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30_000);
  try {
    base = undefined;
    const output = createInterface({ input: child.stdout });
    for await (const line of output) {
      if (!line.includes("botcamp_api_started")) continue;
      base = JSON.parse(line).url;
      break;
    }
    child.stdout.resume();
    clearTimeout(timeout);
    assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/, "No loopback server");
    const ready = await api(undefined, "/readyz");
    assert.ok(ready.ready && ready.db_ok);
    assert.ok(statSync(join(directory, "platform.sqlite")).isFile());
    (report.startupMs ??= []).push(round(performance.now() - start));
    await run();
  } finally {
    clearTimeout(timeout);
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
    try {
      assert.deepEqual(await closed, [0, null], "Server did not shut down cleanly");
    } finally {
      clearTimeout(kill);
    }
  }
}

async function api(token, path, body, expected = 200, key) {
  const response = await globalThis.fetch(base + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: globalThis.AbortSignal.timeout(20_000),
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!(Array.isArray(expected) ? expected.includes(response.status) : response.status === expected)) {
    throw new Error(`${path} (${body?.kind ?? ""}) returned ${response.status}, expected ${expected}`);
  }
  return data;
}

const platform = "/v1/platform/";
const hub = platform + "circle-hub", sync = platform + "memory-sync", personal = platform + "personal-agent";
const ranking = platform + "botrank", talks = platform + "a2a/negotiations";
const inbox = "/v1/memory-sync/inbox";
const text = "杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内";
const packet = {
  format: "botcamp.sync", version: 1, source: "doubao", coverage: "current",
  items: [{ op: "add", basis: "explicit", kind: "need", text, quote: text }],
};

async function register(handle) {
  const { session_token } = await api(undefined, platform + "auth/register", {
    handle, display_name: handle, password: randomUUID() + "!Aa1",
  }, 201);
  assert.ok(session_token);
  return session_token;
}

async function verifyMatching(owner, peer, doubles, guest) {
  const created = await api(owner, hub, {
    kind: "create", confirmed: true, name: "周六杭州网球", description: "约球",
    policy: {
      template: "buddy", city: "杭州", region: "only", admission: "open", tags: ["网球"], rules: "文明交流",
      kinds: ["buddy"], fields: [{ name: "活动", required: true, match: "exact" }], autoMatch: true, moderate: false,
    },
  });
  const circleId = created.circle.id;
  assert.ok(circleId);
  for (const member of [peer, doubles]) await api(member, hub, { kind: "join", confirmed: true, circleId });
  const list = { kind: "list", circleId };
  await api(guest, ranking, list, 403);
  const { writeKey } = await api(owner, sync, { kind: "issue", source: "doubao", circleId, days: 1, confirmed: true });
  assert.ok(writeKey);
  await api(writeKey, inbox, { ...packet, source: "chatgpt" }, 403);
  const receipts = await Promise.all(Array.from({ length: 6 }, () => api(writeKey, inbox, packet, 202)));
  for (const receipt of receipts) assert.deepEqual(receipt, { status: "pending_owner_review" });
  const { pending } = await api(owner, sync, list);
  assert.equal(pending.length, 1);
  assert.deepEqual((await api(owner, personal, list)).items, []);
  assert.deepEqual((await api(owner, sync, { kind: "list" })).pending, []);
  const accept = { kind: "decide", circleId, decision: "accept", id: pending[0].id, confirmed: true };
  await api(peer, sync, accept, 409);
  await api(owner, sync, accept);
  await api(owner, sync, accept, 409);
  await api(owner, sync, { kind: "revoke", source: "doubao", circleId, confirmed: true });
  await api(writeKey, inbox, packet, 403);
  const row = (await api(owner, personal, list)).items[0];
  assert.equal(row.scope, "private");
  assert.equal(row.text, text);
  assert.deepEqual((await api(peer, personal, list)).items, []);
  const reference = ({ id, version }) => ({ id, version });
  const preview = { kind: "preview", circleId, text, personalRef: reference(row) };
  await api(owner, ranking, preview, 403);
  const update = (item, scope) => api(owner, personal, {
    kind: "replace", circleId, confirmed: true, ...reference(item), item: { ...item, scope },
  });
  const granted = (await update(row, "matching")).items[0];
  const publish = async (token, alias, input) => {
    const { draftId } = await api(token, ranking, { kind: "preview", circleId, ...input });
    assert.ok(draftId);
    const view = await api(token, ranking, {
      kind: "publish", circleId, confirmed: true, alias, draftId, summary: "周六打球", disclosed: ["city"],
    });
    assert.ok(view.intentId);
    return view;
  };
  await publish(peer, "单打球友", { text: "杭州周六上午网球3.5级，只打单打，水平差0.5以内" });
  await publish(doubles, "双打球友", { text: "杭州周六上午网球3.5级，只打双打，水平差0.5以内" });
  const { cards, intents } = await publish(owner, "发起人", { text, personalRef: reference(granted) });
  assert.equal(intents[0].personalBound, true);
  assert.deepEqual(cards.map(c => [c.alias, c.status]), [["单打球友", "SATISFIED"]]);
  const { matchId, recommendationId } = cards[0];
  assert.ok(matchId && recommendationId);
  const peerView = await api(peer, ranking, list);
  assert.equal(peerView.cards[0].matchId, matchId);
  assert.ok(!JSON.stringify(peerView).includes(row.id));
  assert.deepEqual((await api(owner, ranking, { kind: "list" })).cards, []);
  await api(owner, ranking, { kind: "feedback", circleId, feedback: "useful", recommendationId });
  const trace = await api(owner, ranking, { kind: "trace", circleId, recommendationId });
  assert.equal(trace.trace.matchId, matchId);
  assert.ok(trace.trace.events.some(event => event.by === "human"));
  return {
    async rank() {
      const view = await api(owner, ranking, list);
      assert.deepEqual(view.cards.map(c => c.matchId), [matchId]);
    },
    async archive() {
      const items = (await api(owner, personal, list)).items;
      assert.equal(items.length, 1);
      assert.equal(items[0].text, text);
      assert.equal(items[0].scope, "matching");
    },
    async circle() {
      const view = await api(peer, hub, { kind: "view", circleId });
      assert.equal(view.circle.id, circleId);
    },
    async revoke() {
      await update(granted, "private");
      assert.deepEqual((await api(owner, ranking, list)).intents, []);
      assert.deepEqual((await api(peer, ranking, list)).cards, []);
      await api(owner, hub, { kind: "remove", circleId, handle: "core_peer", confirmed: true });
      await api(peer, ranking, list, 403);
    },
  };
}

async function verifyA2A(buyer, seller, guest) {
  // Negotiation runs entirely on the server. No model or Runner pairing.
  const bot = async (owner, handle) => (await api(owner, platform + "bots", {
    handle, display_name: handle, bot_engine: "builtin", role_title: "协作顾问",
  }, [200, 201])).bot.handle;
  const delegate = await bot(buyer, "core_delegate");
  const gatekeeper = await bot(seller, "core_gatekeeper");
  await api(seller, platform + "commercial/rules", {
    category: "min_price_floor", title: "内部报价", visibility: "internal_guardrail_only", enabled: true,
    clause_text: "内部价格要求 SELLER_INTERNAL", effect: { min_price_minor: 85_000, currency: "CNY" },
  }, [200, 201]);
  const negotiate = days => api(buyer, talks, {
    delegate_bot_handle: delegate, target_host_handle: "core_peer", target_bot_handle: gatekeeper,
    topic_title: "团队网球课程采购", public_brief: "周六上午杭州单打进阶培训，含球场。",
    public_scope_items: ["单打陪练", "场地预约"], target_delivery_days: days,
    public_initial_budget: { amount_minor: 96_000, currency: "CNY" },
    private_max_budget_ceiling: { amount_minor: 138_000, currency: "CNY" },
    private_non_disclosable_notes: "BUYER_INTERNAL", max_turns: 4, auto_run_to_conclusion: true,
  }, 201);
  const urgent = (await negotiate(7)).session;
  assert.equal(urgent.terminal_outcome, "escalate_to_human");
  assert.equal(urgent.my_conclusion_card.agreed_offer, null);
  const { session } = await negotiate(30);
  assert.equal(session.state, "awaiting_owners");
  assert.equal(session.terminal_outcome, "matched");
  assert.ok(session.turns_used >= 2 && session.turns_used <= 4);
  assert.ok(!JSON.stringify(session).includes("SELLER_INTERNAL"));
  const path = talks + "/" + session.session_id;
  const hash = session.my_conclusion_card.shared_terms_sha256;
  assert.ok(hash);
  await api(guest, path, undefined, [403, 404]);
  const check = async state => {
    const view = (await api(seller, path)).session;
    assert.equal(view.my_conclusion_card.shared_terms_sha256, hash);
    assert.equal(view.state, state);
    assert.ok(!JSON.stringify(view).includes("BUYER_INTERNAL"));
  };
  await check("awaiting_owners");
  for (const actor of [buyer, seller]) await api(actor, path + "/decision", { decision: "accept", note: "同意课程范围" });
  return () => check("closed");
}

// Both recipients receive a marker in a second thread. This bounds the live
// stream check by a delivered event rather than a fixed wait for silence.
async function verifyRealtime(owner, peer, guest, messages) {
  const route = platform + "im/threads";
  const { thread } = await api(owner, route, {
    thread_kind: "group", title: "共同通知", member_handles: ["core_peer", "core_guest"],
  }, 201);
  const readers = [];
  try {
    for (const token of [peer, guest]) {
      const stream = await globalThis.fetch(base + platform + "events", {
        headers: { authorization: "Bearer " + token }, redirect: "error", signal: globalThis.AbortSignal.timeout(10_000),
      });
      assert.equal(stream.status, 200);
      readers.push(stream.body.getReader());
    }
    const post = () => api(owner, messages, { body: "球场门牌" }, 201, "core_private");
    const [first, replay] = await Promise.all([post(), post()]);
    assert.equal(first.message.message_id, replay.message.message_id);
    const end = await api(owner, route + "/" + thread.thread_id + "/messages", { body: "开赛时间" }, 201);
    for (const [index, reader] of readers.entries()) {
      let raw = "";
      const decoder = new globalThis.TextDecoder();
      while (!raw.includes(end.message.message_id)) {
        const part = await reader.read();
        assert.equal(part.done, false);
        raw += decoder.decode(part.value, { stream: true });
      }
      const received = raw.split("\n").filter(line => line.startsWith("data: ") && line.includes(first.message.message_id))
        .map(line => JSON.parse(line.slice(6))).filter(event => event.type === "im.message.created");
      if (index === 0) {
        assert.equal(received.length, 1);
        assert.equal(received[0].payload.message.body, "球场门牌");
      } else {
        assert.ok(!raw.includes(first.message.message_id) && !raw.includes("球场门牌"));
      }
    }
  } finally {
    await Promise.all(readers.map(reader => reader.cancel()));
  }
}

async function stress(operations) {
  const names = Object.keys(operations);
  const latencies = [];
  let failures = 0, firstFailure;
  let cursor = 0;
  const start = performance.now();
  async function worker() {
    while (cursor < requests) {
      const i = cursor++;
      const op = names[i % names.length];
      const before = performance.now();
      try {
        await operations[op](Math.floor(i / names.length));
      } catch (error) {
        failures++;
        firstFailure ??= { op, error };
      }
      latencies.push(performance.now() - before);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsed = performance.now() - start;
  latencies.sort((a, b) => a - b);
  const quantile = q => round(latencies[Math.ceil(q * requests) - 1]);
  const metrics = {
    requests: latencies.length, failures, errorRate: failures / requests,
    durationMs: round(elapsed), requestsPerSecond: round(requests * 1000 / elapsed),
    latencyMs: { p50: quantile(0.50), p95: quantile(0.95), p99: quantile(0.99), max: quantile(1) },
  };
  if (firstFailure) {
    process.stderr.write(JSON.stringify({ ...metrics, firstFailedOperation: firstFailure.op }) + "\n");
    throw firstFailure.error;
  }
  return metrics;
}

// Keep one process, database, peer stream and authenticated sessions alive for
// the whole interval. Session expiry, dropped data or a stalled stream fail the run.
async function soak(peer, operations, offset, ids) {
  const controller = new globalThis.AbortController();
  const stream = await globalThis.fetch(base + platform + "events", {
    headers: { authorization: "Bearer " + peer }, redirect: "error", signal: controller.signal,
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new globalThis.TextDecoder();
  let remaining = "";
  async function nextMessage() {
    for (;;) {
      const newline = remaining.indexOf("\n");
      if (newline === -1) {
        const chunk = await reader.read();
        assert.ok(!chunk.done, "Lost persistent SSE connection");
        remaining += decoder.decode(chunk.value, { stream: true });
        assert.ok(remaining.length < 4 * 1024 * 1024);
        continue;
      }
      const line = remaining.slice(0, newline);
      remaining = remaining.slice(newline + 1);
      if (!line.startsWith("data: ")) continue;
      const event = JSON.parse(line.slice(6));
      if (event.type === "im.message.created") return event.payload.message;
    }
  }

  const snapshots = [], durations = [];
  const start = performance.now();
  async function observe(tick) {
    const response = await globalThis.fetch(base + "/metrics", {
      redirect:"error", signal:globalThis.AbortSignal.timeout(10_000),
    });
    assert.ok(response.ok);
    const metrics = new Map((await response.text()).split("\n").map(line=>line.split(" ")));
    const read = key => {
      const value = Number(metrics.get("botcamp_" + key));
      assert.ok(Number.isFinite(value), "Missing metric " + key);
      return value;
    };
    const row = {
      tick, elapsedMs:round(performance.now() - start), rss:read("process_rss_bytes"),
      database:read("sqlite_db_bytes"), wal:read("sqlite_wal_bytes"),
      subscribers:read("sse_subscribers_active"), dropped:read("sse_dropped_slow_total"),
      overload:read("http_overload_total"),
    };
    assert.equal(row.subscribers,1);
    assert.equal(row.dropped,0);
    assert.equal(row.overload,0);
    snapshots.push(row);
    process.stderr.write(JSON.stringify(row) + "\n");
  }
  try {
    await observe(0);
    for (let tick=0; tick<seconds; tick++) {
      const index = offset + tick;
      const began = performance.now();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        const [message] = await Promise.all([nextMessage(), ...Object.values(operations).map(run => run(index))]);
        assert.equal(message.body, "约球消息 " + index);
        assert.equal(message.message_id, ids.get(message.body));
      } finally {
        clearTimeout(timer);
      }
      durations.push(performance.now()-began);
      const due = start + 1000*(tick+1);
      if (performance.now()<due) await wait(due-performance.now());
      if ((tick+1)%60===0 || tick+1===seconds) await observe(tick+1);
    }
    durations.sort((a,b)=>a-b);
    const quantile = p => round(durations[Math.ceil(seconds*p)-1]);
    return {
      seconds, elapsedMs:round(performance.now()-start), delivered:durations.length,
      requests:seconds*Object.keys(operations).length, snapshots,
      batchMs:{p50:quantile(.5),p95:quantile(.95),p99:quantile(.99),max:quantile(1)},
    };
  } finally {
    controller.abort();
    await reader.cancel().catch(()=>{});
  }
}

async function exercise() {
  const owner = await register("core_owner"), peer = await register("core_peer");
  const doubles = await register("core_doubles"), guest = await register("core_guest");
  const scope = await verifyMatching(owner, peer, doubles, guest);
  const a2a = await verifyA2A(owner, peer, guest);
  await a2a();

  const route = platform + "im/threads";
  const { thread } = await api(owner, route, {
    thread_kind: "group", title: "周六约球", member_handles: ["core_peer"],
  }, 201);
  const messages = route + "/" + thread.thread_id + "/messages";
  await api(guest, messages, undefined, 403);
  await verifyRealtime(owner, peer, guest, messages);
  report.realtime = "deduplicated and scoped";
  const ids = new Map();
  async function send(index) {
    const body = "约球消息 " + index;
    const { message } = await api(index % 2 ? owner : peer, messages, { body }, 201, "core_send_" + index);
    assert.ok(message.message_id);
    assert.equal(message.body, body);
    if (ids.has(body)) assert.equal(message.message_id, ids.get(body));
    ids.set(body, message.message_id);
  }
  const operations = { send, replay: send, a2a, rank: scope.rank, archive: scope.archive, circle: scope.circle };
  report.operations = Object.keys(operations);
  report.stress = await stress(operations);
  report.uniqueMessages = Math.ceil(requests / report.operations.length);
  if (seconds) {
    report.soak = await soak(peer, operations, report.uniqueMessages, ids);
    report.uniqueMessages += seconds;
  }
  assert.equal(ids.size, report.uniqueMessages);
  assert.equal(new Set(ids.values()).size, ids.size);
  return async () => {
    for (const actor of [owner, peer]) {
      const expected = new Map(ids);
      let seq = 0;
      for (;;) {
        const page = (await api(actor, messages + "?limit=300&after_seq=" + seq)).messages;
        for (const item of page) {
          assert.ok(item.seq > seq);
          seq = item.seq;
          if (!item.body.startsWith("约球消息 ")) continue;
          assert.equal(expected.get(item.body), item.message_id, "Missing or duplicate persisted message");
          expected.delete(item.body);
        }
        if (page.length < 300) break;
      }
      assert.equal(expected.size, 0);
    }
    await a2a();
    await scope.rank();
    await scope.archive();
    await scope.revoke();
    await api(owner, platform + "auth/logout", {});
    await api(owner, messages, undefined, 401);
  };
}

try {
  let recover;
  await serve(async () => { recover = await exercise(); });
  await serve(recover);
  report.databaseBytes = statSync(join(directory, "platform.sqlite")).size;
  process.stdout.write(JSON.stringify({ ...report, restartAndRevocation: "passed" }) + "\n");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
