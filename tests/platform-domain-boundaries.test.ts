import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createA2AHost, type A2ARuntimeHooks } from "../services/api/src/a2a/platform-host.js";
import { FeedCursors } from "../services/api/src/botrank/feed-cursors.js";
import { mergeCommercialRules } from "../services/api/src/platform/commercial-memory.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

describe("Platform domain boundaries", () => {
  it("resolves A2A authorization, runtime and memory on every request, including revocation", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const unused = () => { throw new Error("Unexpected action"); };
      const sessionLookup = vi.fn(() => null);
      let current: A2ARuntimeHooks = {};
      const host = createA2AHost(db, {
        deploymentMode: "private",
        getServerInstanceId: () => "local",
        resolveActorBySessionToken: sessionLookup,
        revokeTaskGrants: unused,
        enqueueRunnerBotJob: unused,
        draftCommercialProposal: unused,
        updateOwnerDealMilestone: unused,
      }, () => current);
      const request = { bearerToken: "test-local-session", headers: {}, method: "POST" };
      expect(host.resolveSessionActorId(request)).toBeNull();
      expect(host.isRunnerOnlineForOwner("alice")).toBe(false);
      current = {
        resolveSessionActorId: () => "alice",
        isRunnerOnlineForOwner: (owner) => owner === "alice",
        getCliMemoryPrivateText: (owner) => owner === "alice" ? "approved notes" : "",
      };
      expect(host.resolveSessionActorId(request)).toBe("alice");
      expect(host.isRunnerOnlineForOwner("alice")).toBe(true);
      expect(host.getCliMemoryPrivateText?.("alice")).toBe("approved notes");
      expect(host.getCliMemoryPrivateText?.("bob")).toBe("");
      current = { resolveSessionActorId: () => null };
      expect(host.resolveSessionActorId(request)).toBeNull();
      expect(sessionLookup).toHaveBeenCalledTimes(1);
      expect(host.isRunnerOnlineForOwner("alice")).toBe(false);
      expect(host.getCliMemoryPrivateText?.("alice")).toBe("");
    } finally {
      db.close();
    }
  });

  it("binds ranked cursor snapshots to one viewer, filter, lifetime and store", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const cursors = new FeedCursors(db);
      const ids = ["post-a", "post-b"];
      const filter = { viewerActorId: "alice", filterKey: "hz-tennis", nowMs: 100 };
      const sid = cursors.save({ ...filter, orderedIds: ids });
      ids.reverse();
      const request = { ...filter, sid };
      expect(cursors.get(request)?.orderedIds).toEqual(["post-a", "post-b"]);
      expect(cursors.get({ ...request, viewerActorId: "bob" })).toBeNull();
      expect(cursors.get({ ...request, filterKey: "sh-tennis" })).toBeNull();
      expect(new FeedCursors(db).get(request)).toBeNull();
      expect(cursors.get({ ...request, nowMs: 100 + 30 * 60_000 })).toBeNull();
      const second = cursors.save({ ...filter, orderedIds: ids });
      cursors.clear();
      expect(cursors.get({ ...filter, sid: second })).toBeNull();
    } finally {
      db.close();
    }
  });

  it("replaces duplicate managed memory blocks literally without altering personal notes", () => {
    const section = (price: string) => [
      "## 商业报价与合同红线", "<!-- BOTCAMP_COMMERCIAL_RULES_START -->",
      price, "<!-- BOTCAMP_COMMERCIAL_RULES_END -->",
    ].join("\n");
    const personal = "私人备注 __BOTCAMP_COMMERCIAL_BLOCK_PLACEHOLDER__";
    const index = "<!-- BOTCAMP_MEMORY_INDEX_START -->\n原始索引";
    const old = [personal, section("旧条款"), section("重复条款"), index].join("\n\n");
    const replacement = section("5$ & 10$，字面量 $&");
    const updated = mergeCommercialRules(old, replacement);
    expect(updated).toEqual([personal, replacement, index].join("\n\n") + "\n");
    expect(mergeCommercialRules(updated, replacement)).toEqual(updated);
    expect(mergeCommercialRules(updated, null)).toEqual(personal + "\n\n" + index + "\n");
  });

  it("rolls back the screening room and messages when the pairing receipt fails", () => {
    const store = new PlatformStore({ dbPath: ":memory:", autoSeed: true });
    try {
      const db = store.getDatabaseHandle();
      const circleIdOrSlug = "cir_hz_housing";
      const pairingId = "pair_seed_hz_binjiang_rent";
      const { pairing } = store.distribution.getPairingRowForConnect(circleIdOrSlug, pairingId);
      const connect = () => store.connectCirclePairing({ circleIdOrSlug, pairingId, actorId: pairing.actor_b_id });
      const counts = () => db.prepare(`SELECT
        (SELECT count(*) FROM screening_sessions) AS sessions,
        (SELECT count(*) FROM im_threads) AS rooms,
        (SELECT count(*) FROM im_messages) AS messages`).get();
      const before = counts();
      const mark = vi.spyOn(store.distribution, "markPairingConnected")
        .mockImplementationOnce(() => { throw new Error("receipt unavailable"); });
      expect(connect).toThrow("receipt unavailable");
      expect(counts()).toEqual(before);
      expect(connect().pairing.status).toBe("connected");
      expect(mark).toHaveBeenCalledTimes(2);
      expect(counts()).not.toEqual(before);
    } finally {
      store.close();
    }
  });
});
