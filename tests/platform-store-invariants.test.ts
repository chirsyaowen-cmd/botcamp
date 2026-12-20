import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { initPlatformSchema } from "../services/api/src/platform/schema.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

function schedule(store: PlatformStore) {
  const owner = store.resolveActorByHandle("alice");
  if (!owner) throw new Error("missing seeded owner");
  const entry = store.createBotSchedule({
    ownerActorId: owner.actor_id,
    botHandle: "doc_helper",
    title: "Daily handoff",
    instruction: "Summarize the team's notes.",
    cadenceKind: "interval_hours",
    intervalMinutes: 30,
    precheckMode: "skip_if_unchanged",
    enabled: true,
  });
  if (!entry.next_run_at) throw new Error("missing initial deadline");
  return {
    key: { ownerActorId: owner.actor_id, scheduleId: entry.schedule_id },
    deadline: Date.parse(entry.next_run_at),
  };
}

describe("Platform storage invariants", () => {
  it("keeps trial permissions and zero-token prechecks across runner modes", () => {
    const store = new PlatformStore();
    try {
      const { key, deadline } = schedule(store);
      const other = { ...key, ownerActorId: "other" };
      expect(() => store.listBotScheduleRuns(other)).toThrow();
      expect(() => store.runBotScheduleTestRun(other)).toThrow();
      expect(() => store.prepareBotScheduleTestRun(other)).toThrow();
      expect(store.listBotScheduleRuns(key).total).toBe(0);
      const trial = store.runBotScheduleTestRun(key);
      expect(trial.run).toMatchObject({ trigger_kind: "test_run", outcome: "executed_succeeded" });
      expect(trial.run.created_task_id).toBe(trial.task?.task_id);
      expect(trial.run.created_message_id).toBe(trial.bot_message?.message_id);
      expect(store.claimDueBotSchedules(deadline - 1)).toHaveLength(0);
      expect(store.claimDueBotSchedules(deadline)).toMatchObject([{
        kind: "skipped",
        result: {
          run: { outcome: "skipped_zero_token_precheck", tokens_used: 0, trigger_kind: "scheduled" },
          task: null, bot_message: null,
        },
      }]);
      expect(store.runDueBotSchedules(deadline)).toHaveLength(0);
      expect(store.runBotScheduleTestRun({ ...key, forceRun: true }).run.outcome).toBe("executed_succeeded");
      expect(store.listBotScheduleRuns(key).total).toBe(3);
    } finally {
      store.close();
    }
  });

  it("rolls back a failed built-in claim and persists a single failure before retrying", () => {
    const store = new PlatformStore();
    try {
      const { key, deadline } = schedule(store);
      const tasks = () => store.getDatabaseHandle().prepare("SELECT count(*) AS n FROM workspace_tasks").get();
      const before = tasks();
      const delivery = vi.spyOn(store, "completeWorkspaceTaskDelivery").mockImplementationOnce(() => {
        throw new Error("simulated delivery failure");
      });
      expect(store.runDueBotSchedules(deadline)).toHaveLength(0);
      expect(delivery).toHaveBeenCalledTimes(1);
      expect(tasks()).toEqual(before);
      expect(store.claimDueBotSchedules(deadline)).toHaveLength(0);
      expect(store.listBotScheduleRuns(key).items).toMatchObject([{
        outcome: "failed", tokens_used: 0, created_task_id: null, created_message_id: null,
      }]);
      const retry = store.runDueBotSchedules(deadline + 30 * 60_000);
      expect(retry).toMatchObject([{ run: { trigger_kind: "scheduled", outcome: "executed_succeeded" } }]);
      expect(store.listBotScheduleRuns(key).total).toBe(2);
    } finally {
      store.close();
    }
  });

  it("rebuilds paged search without lost or duplicate results, including upload excerpts", () => {
    const dir = mkdtempSync(join(tmpdir(), "botcamp-index-"));
    const dbPath = join(dir, "data.sqlite");
    let store = new PlatformStore({ dbPath });
    try {
      const owner = store.resolveActorByHandle("alice");
      if (!owner) throw new Error("missing owner");
      const thread = store.createOrGetDirectThread(owner.actor_id, "doc_helper").thread;
      const db = store.getDatabaseHandle();
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO platform_uploads (
        upload_id, uploader_actor_id, filename, mime_type, byte_length, sha256, text_excerpt, data_base64, created_at
      ) VALUES ('ref', ?, 'doc.txt', 'text/plain', 0, '', 'privateexcerpt', '', ?)`).run(owner.actor_id, now);
      const insert = db.prepare(`INSERT INTO im_messages (
        message_id, thread_id, seq, sender_actor_id, body, attachments_json, streaming_state, retracted_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'pageprobe', ?, ?, ?, ?, ?)`);
      store.runAtomicTransaction(() => {
        for (let i = 0; i < 520; i++) {
          insert.run(`pageprobe_${String(i).padStart(3, "0")}`, thread.thread_id, 50_000 + i, owner.actor_id,
            i % 2 === 0 ? '[{"upload_id":"ref"}]' : "[]", i === 511 ? "streaming" : "final",
            i === 512 ? now : null, now, now);
        }
        db.exec("DELETE FROM platform_meta WHERE meta_key = 'fts_unigram_v14_migrated'");
      });

      for (const mode of ["migrate", "open", "backfill"]) {
        if (mode === "backfill") store.getDatabaseHandle().exec("DELETE FROM im_messages_fts");
        store.close();
        store = new PlatformStore({ dbPath, autoSeed: false });
        const count = store.getDatabaseHandle().prepare(
          "SELECT COUNT(*) AS n, COUNT(DISTINCT message_id) AS ids FROM im_messages_fts WHERE im_messages_fts MATCH ?",
        );
        expect(count.get("pageprobe")).toEqual({ n: 518, ids: 518 });
        expect(count.get("privateexcerpt")).toEqual({ n: 259, ids: 259 });
      }
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates creation and edits consistently and clears just the previous timing mode", () => {
    const store = new PlatformStore();
    try {
      const { key } = schedule(store);
      const creation = { ownerActorId: key.ownerActorId, botHandle: "doc_helper", title: "daily" };
      for (const timing of [
        { cadenceKind: "weekly", weekday: 7 },
        { runTimeLocal: "24:00" },
        { intervalHours: 1, intervalMinutes: 5 },
        { intervalMinutes: 525_601 },
        { cronExpr: "0 9 * * *", weekday: 3 },
        { timezone: "Invalid/Timezone" },
      ] as const) {
        expect(() => store.createBotSchedule({ ...creation, ...timing })).toThrow();
        expect(() => store.updateBotSchedule({ ...key, ...timing })).toThrow();
      }
      const cron = store.updateBotSchedule({ ...key, cronExpr: "0 9 * * 2" });
      expect(cron.interval_minutes).toBeNull();
      const renamed = store.updateBotSchedule({ ...key, title: "Weekly handoff" });
      expect(renamed.cron_expr).toBe("0 9 * * 2");
      expect(renamed.next_run_at).toBe(cron.next_run_at);
      const weekly = store.updateBotSchedule({ ...key, cadenceKind: "weekly", weekday: 2 });
      expect(weekly.cron_expr).toBeNull();
      expect(weekly.weekday).toBe(2);
      const periodic = store.updateBotSchedule({ ...key, intervalHours: 6 });
      expect(periodic.interval_hours).toBe(6);
      expect(periodic.weekday).toBeNull();
      expect(() => store.updateBotSchedule({ ...key, intervalHours: null })).toThrow();
      const paused = store.updateBotSchedule({ ...key, enabled: false });
      expect(paused.next_run_at).toBeNull();
      expect(store.runDueBotSchedules(Date.now() + 86400_000)).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("rolls back a failed legacy CHECK migration, restores PRAGMAs and preserves extension columns and triggers", () => {
    const db = new DatabaseSync(":memory:");
    const source = new DatabaseSync(":memory:");
    try {
      initPlatformSchema(source);
      const ddl = source.prepare("SELECT sql FROM sqlite_master WHERE name = 'platform_actors'").get()?.sql;
      if (typeof ddl !== "string") throw new Error("missing actors DDL");
      db.exec(ddl.replace("length(trim(oar_runtime_family)) > 0", "oar_runtime_family IN ('antigravity', 'claude', 'codex')"));
      db.exec(`
        ALTER TABLE platform_actors ADD COLUMN "extra label" TEXT;
        INSERT INTO platform_actors
          (actor_id, handle, display_name, kind, oar_runtime_family, created_at, updated_at, "extra label")
        VALUES ('old', 'local', 'Local', 'bot', 'codex', '2025', '2025', 'preserved');
        CREATE INDEX extra_label ON platform_actors("extra label");
        CREATE TABLE history (entry TEXT);
        CREATE TRIGGER update_actor AFTER UPDATE ON platform_actors
        BEGIN
          INSERT INTO history VALUES (new.actor_id);
        END;
      `);
      const exec = db.exec.bind(db);
      const writer = vi.spyOn(db, "exec").mockImplementation(sql => {
        exec(sql);
        if (sql.includes("DROP TABLE platform_actors;")) throw new Error("interrupted migration");
      });
      expect(() => initPlatformSchema(db)).toThrow("interrupted migration");
      writer.mockRestore();
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(db.prepare("PRAGMA legacy_alter_table").get()).toEqual({ legacy_alter_table: 0 });
      expect(db.prepare("SELECT actor_id FROM platform_actors").get()).toEqual({ actor_id: "old" });
      expect(() => db.exec("UPDATE platform_actors SET oar_runtime_family = 'additional'")).toThrow();
      initPlatformSchema(db);
      initPlatformSchema(db);
      db.exec("UPDATE platform_actors SET oar_runtime_family = 'additional'");
      expect(db.prepare('SELECT "extra label" AS value FROM platform_actors INDEXED BY extra_label').get())
        .toEqual({ value: "preserved" });
      expect(db.prepare("SELECT entry FROM history").all()).toEqual([{ entry: "old" }]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
      source.close();
    }
  });

});
