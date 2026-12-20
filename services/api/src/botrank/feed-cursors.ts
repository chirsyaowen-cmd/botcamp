import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { isPostgres, pgNative } from "../storage/postgres.js";

const FEED_CURSOR_SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const MAX_FEED_CURSOR_SNAPSHOTS = 500;

interface FeedCursorSnapshotEntry {
  readonly viewerActorId: string;
  readonly filterKey: string;
  readonly orderedIds: readonly string[];
  readonly expiresAtMs: number;
}

export function encodeFeedCursor(payload: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeFeedCursor(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Invalid feed pagination cursor.",
    );
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(trimmed, "base64url").toString("utf8"),
    ) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new Error("Cursor must be an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Invalid feed pagination cursor.",
    );
  }
}

/** Bound ranked result order to the viewer and normalized search.
 * PostgreSQL shares snapshots across instances. SQLite uses an instance-local
 * cache. Re-reading a snapshot never bypasses current post visibility checks. */
export class FeedCursors {
  private readonly db: DatabaseSync;
  private readonly feedCursorSnapshots = new Map<
    string,
    FeedCursorSnapshotEntry
  >();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  clear(): void {
    this.feedCursorSnapshots.clear();
  }

  save(params: {
    readonly viewerActorId: string;
    readonly filterKey: string;
    readonly orderedIds: readonly string[];
    readonly nowMs?: number;
  }): string {
    const nowMs = params.nowMs ?? Date.now();
    for (const [key, entry] of this.feedCursorSnapshots) {
      if (entry.expiresAtMs <= nowMs) {
        this.feedCursorSnapshots.delete(key);
      } else {
        break;
      }
    }
    while (this.feedCursorSnapshots.size >= MAX_FEED_CURSOR_SNAPSHOTS) {
      const oldestKey = this.feedCursorSnapshots.keys().next().value;
      if (oldestKey === undefined) break;
      this.feedCursorSnapshots.delete(oldestKey);
    }
    const sid = `fs_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    if (isPostgres(this.db)) {
      pgNative(this.db,`WITH expired AS (
          DELETE FROM __bc_feed_snapshot WHERE expires<=$1 OR id IN (
            SELECT id FROM __bc_feed_snapshot ORDER BY expires DESC,id OFFSET $2))
        INSERT INTO __bc_feed_snapshot(id,owner,filter_key,ids,expires) VALUES ($3,$4,$5,$6,$7)`,
        [nowMs,MAX_FEED_CURSOR_SNAPSHOTS-1,sid,params.viewerActorId,params.filterKey,
          JSON.stringify(params.orderedIds),nowMs+FEED_CURSOR_SNAPSHOT_TTL_MS]);
      return sid;
    }
    this.feedCursorSnapshots.set(sid, {
      viewerActorId: params.viewerActorId,
      filterKey: params.filterKey,
      orderedIds: Object.freeze([...params.orderedIds]),
      expiresAtMs: nowMs + FEED_CURSOR_SNAPSHOT_TTL_MS,
    });
    return sid;
  }

  get(params: {
    readonly sid: string;
    readonly viewerActorId: string;
    readonly filterKey: string;
    readonly nowMs?: number;
  }): FeedCursorSnapshotEntry | null {
    const nowMs = params.nowMs ?? Date.now();
    if (isPostgres(this.db)) {
      const row=pgNative(this.db,`SELECT ids,expires FROM __bc_feed_snapshot
        WHERE id=$1 AND owner=$2 AND filter_key=$3 AND expires>$4`,
        [params.sid,params.viewerActorId,params.filterKey,nowMs]).rows[0];
      return row ? {viewerActorId:params.viewerActorId,filterKey:params.filterKey,
        orderedIds:Object.freeze(JSON.parse(String(row.ids)) as string[]),expiresAtMs:Number(row.expires)} : null;
    }
    const entry = this.feedCursorSnapshots.get(params.sid);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= nowMs) {
      this.feedCursorSnapshots.delete(params.sid);
      return null;
    }
    if (
      entry.viewerActorId !== params.viewerActorId ||
      entry.filterKey !== params.filterKey
    ) {
      return null;
    }
    return entry;
  }
}
