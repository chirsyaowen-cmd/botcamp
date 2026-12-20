import type { DatabaseSync } from "node:sqlite";
import { isPostgres } from "./postgres.js";

// Only opaque validators live here. Never keep an authorized room, prompt or
// file across requests. SQLite counts local writes and externally committed
// changes separately. Other database engines always re-project the page.
interface Checkpoint { stamp: string; version: string; until: number }
const checkpoints = new WeakMap<DatabaseSync, Map<string, Checkpoint>>();

function stamp(db: DatabaseSync) {
  const external = db.prepare("PRAGMA data_version").get()?.data_version;
  const local = db.prepare("SELECT total_changes() AS writes").get()?.writes;
  return typeof external === "number" && typeof local === "number" ? external + "/" + local : null;
}

export function timelineCheckpoint(db: DatabaseSync, scope: string, version: string | undefined) {
  if (db.isTransaction || isPostgres(db)) return;
  const before = stamp(db);
  if (before === null) return;
  const entries = checkpoints.get(db) ?? new Map<string, Checkpoint>();
  const prior = entries.get(scope);
  return {
    unchanged: prior && prior.stamp === before && prior.version === version && prior.until > Date.now(),
    remember(next: string) {
      // A concurrent change while materializing a page rules out the shortcut.
      if (stamp(db) !== before) return;
      entries.delete(scope);
      if (entries.size >= 128) entries.delete(entries.keys().next().value ?? "");
      entries.set(scope, {version: next, stamp: before, until: Date.now() + 30_000});
      checkpoints.set(db, entries);
    },
  };
}
