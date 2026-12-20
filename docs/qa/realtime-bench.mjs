// Node 24. Process-local subscription benchmark, NOT a network capacity estimate.
// Optional path selects an extracted implementation for before/after comparisons.
import { log } from "node:console";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";

const { PlatformEventHub } = await import(process.argv[2]
  ? pathToFileURL(resolve(process.argv[2])).href
  : new URL("../../services/api/src/platform-events.ts", import.meta.url).href);
const ms = n => Number(n.toFixed(4));
const samples = 1000;
for (const size of [1000, 10_000, 100_000]) {
  const hub = new PlatformEventHub({ maxSubscribersTotal: size });
  let delivered = 0, incorrect = 0, broadcast = 0;
  const start = performance.now();
  try {
    for (let i = 0; i < size; i++) {
      const actor = String(i);
      hub.subscribe(actor, event => {
        if (event.type === "profile.updated") broadcast++;
        else if (event.payload.actor !== actor) incorrect++;
        else delivered++;
      });
    }
    const subscribeMs = ms(performance.now() - start);
    const durations = [];
    const cpu = process.cpuUsage();
    const begin = performance.now();
    for (let i = 0; i < samples; i++) {
      const actor = String((i * 7919) % size);
      const stamp = performance.now();
      hub.publish({ type: "im.message.created", targetActorIds: [actor], payload: { actor } });
      durations.push(performance.now() - stamp);
    }
    const submitted = performance.now();
    const waitFor = async condition => {
      while (!condition()) {
        assert(performance.now() - submitted < 30_000, "delivery did not finish");
        await setImmediate();
      }
    };
    await waitFor(() => delivered >= samples);
    const finished = performance.now();
    const usage = process.cpuUsage(cpu);
    durations.sort((a, b) => a - b);
    hub.publish({ type: "profile.updated", payload: {} });
    await waitFor(() => broadcast >= size);
    assert.equal(delivered, samples);
    assert.equal(incorrect, 0);
    assert.equal(broadcast, size);
    const percentile = p => ms(durations[Math.ceil(samples * p) - 1]);
    log(JSON.stringify({
      node: process.version, size, subscribeMs, delivered, incorrect, broadcast,
      submitMs: { p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) },
      targetedTotalMs: ms(finished - begin), targetedCpuMs: ms((usage.user + usage.system) / 1000),
      broadcastTotalMs: ms(performance.now() - finished), peakRssKiB: process.resourceUsage().maxRSS,
    }));
  } finally { hub.close(); }
}
