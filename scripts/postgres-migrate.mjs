// Offline only. No live SQLite path is accepted; input and output are BotCamp backup bundles.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PlatformStore } from "../services/api/dist/platform-store.js";
import { checkSchema, openPostgres, pgNative } from "../services/api/dist/storage/postgres.js";
import { initRankPolicies, initSharedState, protectedTables } from "../services/api/dist/storage/pg-runtime.js";
import { analyzeRankImport, rebuildPgVectors } from "../services/api/dist/storage/pg-vector.js";
import { checkCatalog, checkPgSchema, checkSequences, checkSQLite, quote, schema, transfer } from "./postgres-migrate-core.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const manifest = dir => digest(readFileSync(join(dir, "backup-manifest.json")));

function digestFile(file) {
  const hash = createHash("sha256");
  const fd = openSync(file, "r"), chunk = Buffer.allocUnsafe(1024 * 1024);
  try {
    let length;
    while ((length = readSync(fd, chunk))) hash.update(chunk.subarray(0, length));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

// The reconstructed SQLite file already is an offline snapshot. VACUUM INTO can renumber
// implicit rowids on unindexed tables. Preserve the verified bytes, including deleted-id gaps.
function sealBundle(work, inventory) {
  const file = join(work, "botcamp.sqlite");
  chmodSync(file, 0o600);
  writeFileSync(join(work, "backup-manifest.json"), JSON.stringify({
    schema_version: 1, complete: true, created_at: new Date().toISOString(),
    db_filename: "botcamp.sqlite", db_bytes: lstatSync(file).size, db_sha256: digestFile(file),
    blob_count: inventory.files, blob_total_bytes: inventory.bytes,
  }) + "\n", { flag: "wx", mode: 0o600, flush: true });
  return manifest(work);
}

function publishBundle(work, target) {
  mkdirSync(target, { mode: 0o700 });
  try {
    // Publish the completion marker last. An interrupted copy is never a valid backup.
    for (const name of ["botcamp.sqlite", "botcamp.sqlite.blobs", "backup-manifest.json"]) {
      if (existsSync(join(work, name))) renameSync(join(work, name), join(target, name));
    }
  } catch (err) {
    rmSync(target, { recursive: true, force: true });
    throw err;
  }
}

function verifiedBundle(dir, expected) {
  assert.ok(/^[0-9a-f]{64}$/.test(expected) && manifest(dir) === expected, "Untrusted backup digest");
  const result = PlatformStore.verifyBackupBundleDir(dir);
  assert.ok(result.ok && result.manifest.schema_version === 1, "Invalid backup");
  return new DatabaseSync(join(dir, "botcamp.sqlite"), { readOnly: true });
}

function checkPaths(bundle, blobs) {
  const canonical = dir => join(realpathSync(dirname(resolve(dir))), basename(resolve(dir)));
  const separate = (a, b) => {
    const rel = relative(canonical(a), canonical(b));
    assert.ok(rel === ".." || rel.startsWith(".." + sep), "Bundle and attachment directories must be disjoint");
  };
  separate(bundle, blobs);
  separate(blobs, bundle);
}

function blobPath(root, relpath) {
  const parts = relpath.split("/");
  assert.ok(parts.length && parts.every(p => /^[a-zA-Z0-9_.-]+$/.test(p) && ![".", ".."].includes(p)),
    "Invalid attachment path");
  let path = root;
  for (const part of parts) {
    assert.ok(lstatSync(path).isDirectory(), "Missing or linked attachment directory");
    path = join(path, part);
  }
  assert.ok(lstatSync(path).isFile(), "Missing or linked attachment");
  return path;
}

// Walk the upload inventory, not the host directory. Never carry over unrelated or orphaned files.
function attachments(db, root, copyTo) {
  let files = 0, bytes = 0, inline = 0;
  const seen = new Set();
  const receipts = createHash("sha256");
  for (const row of db.prepare(`SELECT storage_mode,blob_relpath,byte_length,sha256,data_base64
    FROM platform_uploads ORDER BY blob_relpath,upload_id`).iterate()) {
    const { blob_relpath: name, byte_length: size, sha256: sha } = row;
    if (row.storage_mode === "inline_base64") {
      const data = Buffer.from(row.data_base64, "base64");
      assert.ok(data.length === size && digest(data) === sha, "Invalid inline attachment");
      inline++;
      continue;
    }
    assert.ok(row.storage_mode === "fs_sha256" && typeof name === "string", "Unsupported attachment mode");
    const input = blobPath(root, name);
    if (!seen.has(name) && copyTo) {
      const target = join(copyTo, name);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      copyFileSync(input, target, constants.COPYFILE_EXCL);
      chmodSync(target, 0o600);
    }
    const actual = copyTo ? blobPath(copyTo, name) : input;
    assert.ok(lstatSync(actual).size === size && digestFile(actual) === sha,
      "Attachment size or SHA-256 mismatch");
    if (!seen.has(name)) {
      seen.add(name);
      receipts.update(JSON.stringify([name, size, sha]));
      files++;
      bytes += size;
    }
  }
  return { files, bytes, inline, inventorySha256: receipts.digest("hex") };
}

function begin(run, mode, namespace) {
  run(mode === "import" ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  // Keep row security enabled. The official driver sets the server-only backend
  // context. A custom restrictive policy could otherwise produce a partial export.
  run("SET LOCAL row_security=on");
  const [server] = run(`SELECT current_schema() AS tenant,current_setting('server_version_num')::int AS version,
    current_setting('server_encoding') AS encoding`);
  assert.ok(server.version >= 170000 && server.version < 180000 &&
    server.encoding === "UTF8" && server.tenant === namespace, "Expected PostgreSQL 17 UTF8 and the selected schema");
  const [context] = run("SELECT current_setting('botcamp.mode',true) AS mode");
  assert.equal(context.mode, "backend", "Expected the platform backend connection");
  return server.version;
}

function checkPolicies(run) {
  const rows = run(`SELECT c.relname AS name,c.relforcerowsecurity AS forced,
      p.polname AS policy,p.polpermissive AS permissive,p.polcmd AS cmd,
      pg_get_expr(p.polqual,p.polrelid) AS rule
    FROM pg_class c LEFT JOIN pg_policy p ON p.polrelid=c.oid
    WHERE c.relnamespace=current_schema()::regnamespace AND c.relrowsecurity`);
  const allowed = new Set(protectedTables);
  const readable = new Set();
  for (const row of rows) {
    assert.ok(allowed.has(row.name) && row.forced && row.permissive &&
      ["bc_read", "bc_owner"].includes(row.policy), "Unsupported row-level policy");
    if (row.cmd === "r" && row.policy === "bc_read" && row.rule.includes("botcamp.mode") &&
        row.rule.includes("'backend'")) readable.add(row.name);
  }
  assert.ok(rows.every(row => readable.has(row.name)), "Missing platform backend read policy");
  return readable.size;
}

function foreignKeys(run) {
  const [bad] = run(`SELECT 1 FROM pg_constraint WHERE connamespace=current_schema()::regnamespace
    AND contype IN ('f','c') AND NOT convalidated LIMIT 1`);
  assert.ok(!bad, "PG has unvalidated constraints");
}

function sqliteToPg({ mode, url, namespace, bundle, blobs, trusted }) {
  const sqlite = verifiedBundle(bundle, trusted);
  let pg, owned = false, committing = false, transaction = false;
  const run = (sql, args) => pgNative(pg, sql, args).rows;
  const create = mode === "import";
  try {
    checkSQLite(sqlite);
    const model = schema(sqlite);
    if (create) {
      mkdirSync(blobs, { mode: 0o700 });
      owned = true;
    }
    const inventory = attachments(sqlite, create ? join(bundle, "botcamp.sqlite.blobs") : blobs,
      create ? blobs : null);
    pg = openPostgres({ url, schema: namespace, createSchema: create ? "exclusive" : false, bootstrap: create });
    transaction = true;
    const server = begin(run, mode, namespace);
    if (create) {
      for (const t of model.tables) pg.exec(t.def.ddl);
      run("SET CONSTRAINTS ALL DEFERRED");
    }
    if (!create) checkPolicies(run);
    checkPgSchema(run, model.tables);
    const summary = transfer(sqlite, run, model.tables, mode);
    const sequences = checkSequences(sqlite, run, model.tables, mode);
    let vectors = 0;
    if (create) {
      run("SET CONSTRAINTS ALL IMMEDIATE");
      // Install triggers only after loading their effects from the snapshot.
      for (const def of model.rest) pg.exec(def.ddl);
      vectors = rebuildPgVectors(pg);
      const importedTables = new Set(model.tables.map(t => t.name));
      initSharedState(pg, 1, importedTables);
      // Preserve the exact catalog of pre-mobile bundles until the first gateway start.
      const personal = model.tables.filter(t => ["br_personal","br_personal_links"].includes(t.name));
      const hasRank = importedTables.has("br_intents");
      assert.ok(!personal.length || (hasRank && personal.length === 2), "Incomplete personal archive");
      const sync = model.tables.filter(t => ["br_sync_inbox","br_sync_sources"].includes(t.name));
      assert.ok(!sync.length || (personal.length === 2 && sync.length === 2), "Incomplete memory sync schema");
      if (hasRank) initRankPolicies(pg,personal.length === 2,sync.length === 2,
        importedTables.has("br_preference_receipts"),importedTables.has("br_privacy"),
        importedTables.has("br_recommendation_rules"));
      analyzeRankImport(pg);
    }
    const protectedTables = checkPolicies(run);
    foreignKeys(run);
    const catalog = checkCatalog(run, model);
    assert.equal(manifest(bundle), trusted, "Backup manifest changed while migrating");
    committing = true;
    run("COMMIT");
    return { mode, server, namespace, ...summary, inventory, catalog, sequences, vectors, protectedTables, manifestSha256: trusted };
  } catch (error) {
    // A connection loss after COMMIT was sent is ambiguous. Keep both sides for inspection.
    if (!committing && owned) {
      if (pg) {
        if (transaction) run("ROLLBACK");
        // This handle was obtained with CREATE SCHEMA (exclusive), never an existing schema.
        run("DROP SCHEMA " + quote(namespace) + " CASCADE");
      }
      rmSync(blobs, { recursive: true, force: true });
    }
    throw error;
  } finally {
    sqlite.close();
    pg?.close();
  }
}

function pgToSQLite({ url, namespace, bundle, blobs }) {
  const pg = openPostgres({ url, schema: namespace, createSchema: false, bootstrap: false });
  const run = (sql, args) => pgNative(pg, sql, args).rows;
  let work, db;
  try {
    const server = begin(run, "export", namespace);
    const protectedTables = checkPolicies(run);
    foreignKeys(run);
    const ddl = run("SELECT kind,name,ddl FROM __bc_sqlite_schema ORDER BY seq");
    work = mkdtempSync(join(dirname(resolve(bundle)), ".bc-pg-export-"));
    const file = join(work, "botcamp.sqlite");
    db = new DatabaseSync(file);
    db.exec("PRAGMA foreign_keys=ON; BEGIN; PRAGMA defer_foreign_keys=ON");
    for (const entry of ddl) {
      assert.ok(["table", "index", "view", "trigger"].includes(entry.kind) &&
        /^CREATE\s+(?:(?:UNIQUE|VIRTUAL)\s+)?(?:TABLE|INDEX|VIEW|TRIGGER)\s/i.test(entry.ddl),
      "Invalid schema registry");
      if (entry.kind === "table") db.prepare(entry.ddl).run();
    }
    const model = schema(db);
    checkPgSchema(run, model.tables);
    const summary = transfer(db, run, model.tables, "export");
    const sequences = checkSequences(db, run, model.tables, "export");
    for (const entry of ddl) if (entry.kind !== "table") db.prepare(entry.ddl).run();
    db.exec("COMMIT");
    checkSQLite(db);
    const catalog = checkCatalog(run, schema(db));
    const inventory = attachments(db, blobs, file + ".blobs");
    db.close();
    db = undefined;
    const manifestSha256 = sealBundle(work, inventory);
    db = verifiedBundle(work, manifestSha256);
    checkSQLite(db);
    const persisted = transfer(db, run, model.tables, "verify");
    assert.equal(persisted.dataSha256, summary.dataSha256, "Published backup differs from PostgreSQL");
    db.close();
    db = undefined;
    run("COMMIT");
    publishBundle(work, bundle);
    return { mode: "export", server, namespace, ...summary, sequences, inventory, catalog, protectedTables, manifestSha256 };
  } finally {
    db?.close();
    pg.close();
    if (work) rmSync(work, { recursive: true, force: true });
  }
}

export function migrate(options) {
  const { mode, url, namespace, bundle, blobs, offline } = options;
  assert.ok(offline === true && url && namespace && bundle && blobs && ["import", "export", "verify"].includes(mode),
    "Expected --offline, --schema, --bundle, --blobs and BOTCAMP_POSTGRES_URL");
  checkSchema(namespace);
  checkPaths(bundle, blobs);
  return mode === "export" ? pgToSQLite(options) : sqliteToPg(options);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      offline: { type: "boolean" }, schema: { type: "string" }, bundle: { type: "string" },
      blobs: { type: "string" }, trusted: { type: "string" },
    } });
    assert.equal(positionals.length, 1);
    const result = migrate({ ...values, mode: positionals[0], namespace: values.schema,
      url: process.env.BOTCAMP_POSTGRES_URL });
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch (error) {
    // Driver diagnostics and assertion values can contain private data. Return only a bounded status.
    const code = /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code : "MIGRATION_FAILED";
    process.stderr.write(JSON.stringify({ ok: false, code }) + "\n");
    process.exitCode = 1;
  }
}
