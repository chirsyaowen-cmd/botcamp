// Run from the repository root after pnpm build. This uses no user data or network.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { timelineRequest } from "../../services/api/dist/agent-routing.js";
import { PlatformStore } from "../../services/api/dist/platform-store.js";

const store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
const main = "act_bot_doc_writer";

try {
  const owner = store.registerHumanAccount({
    handle: "test_perf", display_name: "Owner", password: randomUUID(),
  }).actor.actor_id;
  let last;
  store.runAtomicTransaction(() => {
    for (let i = 1; i <= 100; i++) {
      const threadId = store.createOrGetDirectThread(owner, "doc_helper", {
        title: "写作", clientThreadId: "trial-" + i,
      }).thread.thread_id;
      const messageId = store.sendMessage({
        threadId, body: "请撰写一封邀请函 " + i, senderActorId: owner,
      }).message.message_id;
      store.createWorkspaceTask({
        threadId, messageId, title: "邀请函", goal: "起草", assignedBotActorId: main,
        requestedByActorId: owner, status: "delivered",
        artifacts: [{ filename: "draft.md", language: "markdown", content: "x".repeat(2048) }],
      });
      last = threadId;
    }
  });

  function measure(tag, options) {
    const samples = [];
    let view, json;
    const input = { action: "read", main_id: main, ...options };
    for (let i = 0; i < 8; i++) {
      const start = performance.now();
      view = timelineRequest(store, owner, input);
      json = JSON.stringify(view);
      if (i > 0) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(JSON.stringify({
      tag, rooms: view.rooms?.length, unchanged: view.unchanged,
      read_and_serialize_median_ms: Number(samples[3].toFixed(2)), raw_bytes: Buffer.byteLength(json),
    }));
    return view;
  }

  const full = measure("full", {});
  const delegated = measure("delegated", { thread_id: last });
  const window = { limit: 8, compact: true };
  const first = measure("first", window);
  const refresh = measure("unchanged", { ...window, if_version: first.version });
  assert.equal(full.rooms.length, 100);
  assert.deepEqual(delegated.rooms.map(r => r.thread.thread_id), [last]);
  assert.deepEqual(first.rooms.map(r => r.thread), full.rooms.slice(0, 8).map(r => r.thread));
  assert.equal(first.has_more, true);
  assert.ok(first.version);
  assert.deepEqual(refresh, { unchanged: true, version: first.version });
} finally {
  store.close();
}
