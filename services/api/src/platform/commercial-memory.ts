import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { sha256HexUtf8 } from "../bc-golden-paths.js";
import { isPostgres } from "../storage/postgres.js";
import { summarizeCommercialRuleEffectZh, type CommercialPricingRuleRow } from "./commercial-terms.js";
import { safeJsonParse } from "./values.js";

/** Replace just the managed block, leaving the caller's personal notes and index intact. */
export function mergeCommercialRules(baseMarkdown: string, renderedSection: string | null): string {
  const blockRegex =
    /(?:^|\r?\n(?:\r?\n)?)[ \t]*(?:##[ \t]+商业报价与合同红线[^\r\n]*\r?\n[ \t\r\n]*)?[ \t]*<!--\s*BOTCAMP_COMMERCIAL_RULES_START\s*-->[\s\S]*?<!--\s*BOTCAMP_COMMERCIAL_RULES_END\s*-->[ \t]*/giu;
  const stripAllBlocks = (src: string): string => {
    let cur = src;
    for (let pass = 0; pass < 8; pass += 1) {
      blockRegex.lastIndex = 0;
      if (!blockRegex.test(cur)) break;
      blockRegex.lastIndex = 0;
      cur = cur.replace(blockRegex, "\n\n");
    }
    return cur;
  };

  const first = blockRegex.exec(baseMarkdown);
  let nextMarkdown: string;
  if (!renderedSection) {
    nextMarkdown = stripAllBlocks(baseMarkdown)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (nextMarkdown.length > 0) {
      nextMarkdown = `${nextMarkdown}\n`;
    }
  } else if (first) {
    // Slice at the first actual marker. A user's notes may contain any text,
    // including literal placeholders and "$&" replacement patterns.
    const head = baseMarkdown.slice(0, first.index);
    const tail = stripAllBlocks(baseMarkdown.slice(first.index + first[0].length));
    const merged = [head, renderedSection, tail].join("\n\n");
    nextMarkdown = `${merged.replace(/\n{3,}/g, "\n\n").trim()}\n`;
  } else if (baseMarkdown.trim().length === 0) {
    nextMarkdown = `# 我的小本本 · MEMORY.md\n\n${renderedSection}\n`;
  } else {
    const idxPos = baseMarkdown.indexOf("<!-- BOTCAMP_MEMORY_INDEX_START -->");
    if (idxPos >= 0) {
      const head = baseMarkdown.slice(0, idxPos).trimEnd();
      const tail = baseMarkdown.slice(idxPos).trim();
      nextMarkdown = `${head}\n\n${renderedSection}\n\n${tail}\n`;
    } else {
      nextMarkdown = `${baseMarkdown.trimEnd()}\n\n${renderedSection}\n`;
    }
  }

  return nextMarkdown;
}

/** Authoritative pricing rules live in the database. A Runner may report its
 * path, but this mirror only ever writes the server's owner-specific path. */
export class CommercialMemory {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly blobStoreDir: string | null;

  constructor(db: DatabaseSync, dbPath: string, blobStoreDir: string | null) {
    this.db = db;
    this.dbPath = dbPath;
    this.blobStoreDir = blobStoreDir;
  }

  state(ownerActorId: string) {
    let memoryPath =
      this.resolveOwnerScopedDiskMemoryPath(ownerActorId) ??
      "~/.botcamp/MEMORY.md";
    let memorySha: string | null = null;
    let memorySynced = true;
    const hasCliTable =
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'platform_cli_memory_state'",
        )
        .get() !== undefined;
    if (hasCliTable) {
      this.ensureCliMemoryStateSyncColumn();
      const st = this.db
        .prepare(
          "SELECT memory_file_path, memory_markdown, commercial_rules_memory_synced FROM platform_cli_memory_state WHERE owner_actor_id = ?",
        )
        .get(ownerActorId) as
        | {
            readonly memory_file_path: string | null;
            readonly memory_markdown: string;
            readonly commercial_rules_memory_synced?: number;
          }
        | undefined;
      if (st) {
        if (st.memory_file_path && st.memory_file_path.trim().length > 0) {
          memoryPath = st.memory_file_path;
        }
        if (st.memory_markdown.length > 0) {
          memorySha = sha256HexUtf8(st.memory_markdown);
        }
        if (typeof st.commercial_rules_memory_synced === "number") {
          memorySynced = st.commercial_rules_memory_synced === 1;
        }
      }
    }
    return { memoryPath, memorySha, memorySynced };
  }

  private resolveOwnerScopedDiskMemoryPath(ownerActorId: string): string | null {
    const isDiskDb = !isPostgres(this.db) &&
      this.dbPath.trim().length > 0 && this.dbPath.trim() !== ":memory:";
    if (!isDiskDb && !isPostgres(this.db)) {
      return null;
    }
    const safeOwnerDir =
      ownerActorId.trim().replace(/[^A-Za-z0-9_-]/g, "_") || "owner";
    return path.join(
      isPostgres(this.db) && this.blobStoreDir ? this.blobStoreDir : path.dirname(path.resolve(this.dbPath)),
      "cli-memory",
      safeOwnerDir,
      "MEMORY.md",
    );
  }

  private atomicWriteMarkdownFile(filePath: string, markdown: string): boolean {
    try {
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      try {
        const existingStat = fs.lstatSync(filePath);
        if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
          return false;
        }
      } catch {
        // File does not exist yet — safe to create
      }
      const tmpFile = `${filePath}.tmp.${randomBytes(4).toString("hex")}`;
      fs.writeFileSync(tmpFile, markdown, "utf8");
      fs.renameSync(tmpFile, filePath);
      return true;
    } catch {
      return false;
    }
  }

  private ensureCliMemoryStateSyncColumn(): void {
    const cols = new Set(
      (
        this.db
          .prepare("PRAGMA table_info(platform_cli_memory_state)")
          .all() as { readonly name: string }[]
      ).map((c) => c.name),
    );
    if (!cols.has("commercial_rules_memory_synced")) {
      this.db.exec(
        "ALTER TABLE platform_cli_memory_state ADD COLUMN commercial_rules_memory_synced INTEGER NOT NULL DEFAULT 1",
      );
    }
  }

  renderAuthoritativeCommercialRulesSection(
    ownerActorId: string,
  ): string | null {
    const hasTable =
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'commercial_pricing_rules'",
        )
        .get() !== undefined;
    if (!hasTable) {
      return null;
    }
    const ruleRows = this.db
      .prepare(
        `SELECT * FROM commercial_pricing_rules
         WHERE owner_actor_id = ?
         ORDER BY updated_at ASC, rowid ASC`,
      )
      .all(ownerActorId) as unknown as CommercialPricingRuleRow[];
    const enabledRules = ruleRows.filter((r) => r.enabled === 1);
    if (enabledRules.length === 0) {
      return null;
    }
    const lines: string[] = [
      "## 商业报价与合同红线",
      "<!-- BOTCAMP_COMMERCIAL_RULES_START -->",
    ];
    for (const r of enabledRules) {
      const eff = safeJsonParse<Record<string, unknown>>(r.effect_json, {});
      const summary = summarizeCommercialRuleEffectZh(
        r.category,
        eff,
        r.clause_text,
      );
      const visBadge =
        r.visibility === "internal_guardrail_only"
          ? "[🔒 仅内部过筛/核价护栏]"
          : "[对外合同条款]";
      lines.push(`- **${visBadge} ${r.title}**（${summary}）：${r.clause_text}`);
    }
    lines.push("<!-- BOTCAMP_COMMERCIAL_RULES_END -->");
    return lines.join("\n");
  }

  reconcileCommercialRulesDiskSyncAfterPulse(params: {
    readonly ownerActorId: string;
    readonly finalMarkdown: string;
    readonly runnerMemoryFilePath: string | null;
    readonly incomingMatchedAuthoritative: boolean;
  }): void {
    // Security invariant: NEVER write to any Runner-supplied arbitrary path (`runnerMemoryFilePath`)!
    // The API server ONLY writes to its deterministic owner-scoped `<dbDir>/cli-memory/<ownerActorId>/MEMORY.md`.
    const ownerScopedDiskPath = this.resolveOwnerScopedDiskMemoryPath(
      params.ownerActorId,
    );
    let serverMirrorOk = true;
    if (ownerScopedDiskPath) {
      serverMirrorOk = this.atomicWriteMarkdownFile(
        ownerScopedDiskPath,
        params.finalMarkdown,
      );
    }

    const rawRunnerPath = (params.runnerMemoryFilePath ?? "").trim();
    const runnerUsesOwnerScopedPath =
      ownerScopedDiskPath !== null &&
      rawRunnerPath.length > 0 &&
      !rawRunnerPath.startsWith("~") &&
      path.resolve(rawRunnerPath) === path.resolve(ownerScopedDiskPath);

    const runnerSynced = runnerUsesOwnerScopedPath
      ? serverMirrorOk
      : params.incomingMatchedAuthoritative;
    const effectiveSynced = serverMirrorOk && runnerSynced;

    this.ensureCliMemoryStateSyncColumn();
    this.db
      .prepare(
        "UPDATE platform_cli_memory_state SET commercial_rules_memory_synced = ? WHERE owner_actor_id = ?",
      )
      .run(effectiveSynced ? 1 : 0, params.ownerActorId);
    this.db
      .prepare(
        "UPDATE commercial_pricing_rules SET memory_synced = ? WHERE owner_actor_id = ?",
      )
      .run(effectiveSynced ? 1 : 0, params.ownerActorId);
  }

  sync(ownerActorId: string): {
    readonly memory_file_path: string;
    readonly memory_file_sha256: string | null;
    readonly memory_synced: boolean;
  } {
    const renderedSection =
      this.renderAuthoritativeCommercialRulesSection(ownerActorId);

    // Ensure `platform_cli_memory_state` table exists (created if cliMemoryService hasn't initialized yet)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS platform_cli_memory_state (
        owner_actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        auto_connect_enabled INTEGER NOT NULL DEFAULT 1,
        bootstrapped INTEGER NOT NULL DEFAULT 0,
        memory_thread_id TEXT DEFAULT NULL,
        memory_file_path TEXT DEFAULT NULL,
        memory_markdown TEXT NOT NULL DEFAULT '',
        last_pulsed_at TEXT DEFAULT NULL,
        active_pulse_job_id TEXT DEFAULT NULL,
        active_pulse_status TEXT NOT NULL DEFAULT 'idle',
        pulse_schedule_id TEXT NOT NULL DEFAULT 'cms_default',
        pulse_schedule_enabled INTEGER NOT NULL DEFAULT 0,
        pulse_cadence_kind TEXT NOT NULL DEFAULT 'daily',
        pulse_run_time_local TEXT NOT NULL DEFAULT '09:00',
        pulse_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
        pulse_weekday INTEGER DEFAULT NULL,
        pulse_interval_hours INTEGER DEFAULT NULL,
        pulse_cron_expr TEXT DEFAULT NULL,
        pulse_preferred_cli_family TEXT NOT NULL DEFAULT 'auto',
        pulse_next_run_at TEXT DEFAULT NULL,
        pulse_last_run_at TEXT DEFAULT NULL,
        pulse_offline_deferred INTEGER NOT NULL DEFAULT 0,
        commercial_rules_memory_synced INTEGER NOT NULL DEFAULT 1,
        pending_feedback_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.ensureCliMemoryStateSyncColumn();

    const nowIso = new Date().toISOString();
    const stateRow = this.db
      .prepare(
        "SELECT bootstrapped, memory_file_path, memory_markdown FROM platform_cli_memory_state WHERE owner_actor_id = ?",
      )
      .get(ownerActorId) as
      | {
          readonly bootstrapped: number;
          readonly memory_file_path: string | null;
          readonly memory_markdown: string;
        }
      | undefined;

    // Strictly owner-scoped server disk path (NEVER shared across different `owner_actor_id`s, NEVER writes arbitrary Runner paths!)
    const ownerScopedDiskPath =
      this.resolveOwnerScopedDiskMemoryPath(ownerActorId);
    const existingRunnerPath = stateRow?.memory_file_path?.trim() || null;
    const hasExternalRunnerPath =
      stateRow?.bootstrapped === 1 &&
      existingRunnerPath !== null &&
      existingRunnerPath !== "~/.botcamp/MEMORY.md" &&
      (!ownerScopedDiskPath ||
        path.resolve(existingRunnerPath) !== path.resolve(ownerScopedDiskPath));

    const resolvedMemoryPath = hasExternalRunnerPath
      ? existingRunnerPath
      : (ownerScopedDiskPath ?? existingRunnerPath ?? "~/.botcamp/MEMORY.md");

    let baseMarkdown = stateRow?.memory_markdown ?? "";
    if (ownerScopedDiskPath && baseMarkdown.trim().length === 0) {
      try {
        if (
          fs.existsSync(ownerScopedDiskPath) &&
          !fs.lstatSync(ownerScopedDiskPath).isSymbolicLink()
        ) {
          baseMarkdown = fs.readFileSync(ownerScopedDiskPath, "utf8");
        }
      } catch {
        // Ignore initial disk read error
      }
    }

    const nextMarkdown = mergeCommercialRules(baseMarkdown, renderedSection);

    let diskSynced = true;
    if (ownerScopedDiskPath) {
      diskSynced = this.atomicWriteMarkdownFile(
        ownerScopedDiskPath,
        nextMarkdown,
      );
    }
    if (hasExternalRunnerPath) {
      diskSynced = false;
    }

    if (stateRow) {
      this.db
        .prepare(
          `UPDATE platform_cli_memory_state
           SET memory_file_path = ?,
               memory_markdown = ?,
               commercial_rules_memory_synced = ?,
               updated_at = ?
           WHERE owner_actor_id = ?`,
        )
        .run(
          resolvedMemoryPath,
          nextMarkdown,
          diskSynced ? 1 : 0,
          nowIso,
          ownerActorId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO platform_cli_memory_state (
             owner_actor_id, bootstrapped, memory_file_path, memory_markdown,
             commercial_rules_memory_synced, pulse_schedule_id, created_at, updated_at
           ) VALUES (?, 0, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ownerActorId,
          resolvedMemoryPath,
          nextMarkdown,
          diskSynced ? 1 : 0,
          `cms_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          nowIso,
          nowIso,
        );
    }

    this.db
      .prepare(
        "UPDATE commercial_pricing_rules SET memory_synced = ? WHERE owner_actor_id = ?",
      )
      .run(diskSynced ? 1 : 0, ownerActorId);

    const sha256 =
      nextMarkdown.length > 0 ? sha256HexUtf8(nextMarkdown) : null;
    return {
      memory_file_path: resolvedMemoryPath,
      memory_file_sha256: sha256,
      memory_synced: diskSynced,
    };
  }
}
