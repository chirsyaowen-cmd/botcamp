import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import type { V55IntentInput } from "../packages/contracts/src/index.js";
import { V55Discovery } from "../services/api/src/a2a/v55-discovery.js";

// BOTCAMP_V55_SCALE=1 pnpm exec vitest run tests/v55-discovery-scale.test.ts
// Use BOTCAMP_V55_SCALE=100000 to exercise 500k intents on 100k distinct synthetic identities.
const scale = process.env["BOTCAMP_V55_SCALE"];
// Each participant has one hot-topic intent and four explicitly paired long-tail interests.
it("bounds reciprocal ranking and daily checks through hot topics, rare matches and repeated edits", () => {
  const accounts = scale === "100000" ? 100_000 : scale === "1" ? 10_000 : 240;
  const db = new DatabaseSync(":memory:");
  try {
    const service = new V55Discovery(db);
    const durations: number[] = [];
    const deadline = new Date(Date.now() + 7 * 86400000).toISOString();
    const publish = (owner: string, input: V55IntentInput) => {
      const before = performance.now();
      const value = service.save(owner, input);
      durations.push(performance.now() - before);
      return value;
    };
    for (let i = 0; i < accounts; i++) {
      for (let k = 0; k < 5; k++) {
        const tag = k === 0 ? "热门" : `冷门-${k}-${Math.floor(i / 2)}`;
        const odd = i % 2 === 1;
        publish("actor-" + i, {
          goal: "共同完成小型试做", alias: "伙伴" + i,
          offers: [tag + (odd ? "方案" : "渠道")],
          needs: [tag + (odd ? "渠道" : "方案")],
          modes: ["project"], term: "either", availability: "本周",
          sharing: { audience: "members", prechat: true, relay: ["offers", "needs", "availability"],
            expiresAt: deadline, identity: "alias" },
          confirmed: true,
        });
      }
    }
    const count = service.metrics();
    expect(count.intents).toBe(accounts * 5);
    expect(count.prechatParticipants).toBeLessThanOrEqual(accounts * 3);
    expect(count.modelCalls).toBe(0);
    const rareMatches = Number(db.prepare(`SELECT COUNT(*) AS n FROM v55_discovery_pairs p
      JOIN v55_discovery_intents i ON p.a=i.id WHERE i.payload LIKE '%冷门-%'`).get()?.n);
    expect(rareMatches).toBe(accounts * 2);
    const actor = "actor-" + (accounts - 1);
    let hot = service.list(actor).intents.find(intent => intent.needs[0]?.startsWith("热门"));
    if (!hot) throw new Error("Expected a hot-topic intent");
    for (let i = 0; i < 50; i++) {
      hot = publish(actor, { ...hot, goal: "修改合作目标 " + i });
      expect(service.metrics().lastRanked).toBeLessThanOrEqual(200);
    }
    expect(hot.version).toBe(51);
    const current = service.list(actor).opportunities;
    expect(current.length).toBeGreaterThan(1);
    expect(service.metrics().lastRanked).toBeGreaterThan(0);
    const p95 = durations.sort((a, b) => a - b)[Math.ceil(durations.length * 0.95) - 1] ?? Infinity;
    if (accounts >= 10_000) {
      const pages = Number(db.prepare("PRAGMA page_count").get()?.page_count);
      const bytes = Number(db.prepare("PRAGMA page_size").get()?.page_size);
      console.log({ accounts, ...count, rareMatches, lastHotRanked: service.metrics().lastRanked,
        edits: 50, p95Ms: p95, dbMiB: Math.round(pages * bytes / 1048576) });
    }
    expect(p95).toBeLessThan(5000);
  } finally {
    db.close();
  }
}, scale === "100000" ? 1_800_000 : 180_000);
