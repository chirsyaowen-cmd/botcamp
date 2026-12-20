// Only runs with an explicitly supplied, disposable PG17 database. No deployment credentials.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { PlatformStore } from "../../services/api/dist/platform-store.js";
import { RegionRelay } from "../../services/api/dist/a2a/region-relay.js";
import { botRankFor } from "../../services/api/dist/botrank/service.js";
import { openPostgres, pgNative } from "../../services/api/dist/storage/postgres.js";
import { protectedTables } from "../../services/api/dist/storage/pg-runtime.js";
import { migrate } from "../../scripts/postgres-migrate.mjs";

const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
assert.ok(url && !process.env.BOTCAMP_POSTGRES_URL, "Use an isolated test database only");
const namespace = "migration_" + randomBytes(10).toString("hex");
const dir = mkdtempSync(join(tmpdir(), "pg-migration-"));
const bundle = join(dir, "original"), blobs = join(dir, "pg-blobs"), backup = join(dir, "recovered");
const options = { namespace, url, bundle, blobs, offline: true };
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const manifest = dir => hash(join(dir, "backup-manifest.json"));
const password = randomBytes(18).toString("hex") + "Aa9!";
const content = Buffer.from("合作邀约 | opportunity\n");
const regionConfig = { region: "cn", admission: "open", peerUrl: "https://us.invalid",
  secret: randomBytes(32).toString("hex") };
const synthetic = { autoSeed: false, regionConfig };
const syncPacket = {format:"botcamp.sync",version:1,coverage:"current",source:"doubao",
  items:[{op:"add",kind:"need",text:"我想核对样品包装。",quote:"我想核对样品包装。",basis:"explicit"}]};

async function seed(store) {
  const db = store.getDatabaseHandle();
  const queue = new RegionRelay(db, regionConfig, () => null, () => true);
  queue.enqueue({ kind: "migration" });
  const account = handle => store.registerHumanAccount({ handle, display_name: handle, password, home_region: "cn" });
  const owner = account("partner_one"), buyer = account("partner_two"), stranger = account("visitor_three");
  const a = owner.actor.actor_id, b = buyer.actor.actor_id, c = stranger.actor.actor_id;
  const upload = store.createUpload({ uploaderActorId: a, filename: "intro.txt", contentBase64: content.toString("base64") });
  const threadId = store.createGroupThread({
    creatorActorId: a, title: "双边复核", memberHandles: ["partner_two"],
  }).thread.thread_id;
  store.sendMessage({ threadId, senderActorId: a, body: "定制包装样品" });
  const taskId = store.createWorkspaceTask({
    title: "询盘", goal: "核对价格", requestedByActorId: a,
    assignedBotActorId: store.ensureGuideBotRow().actor_id, status: "delivered",
  }).task_id;
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO task_commercial_compilations(task_id,host_actor_id,delivery_weeks,created_at,updated_at)
    VALUES (?,?,?,?,?)`).run(taskId, a, 30 / 7, now, now);
  const service = botRankFor(store);
  const {writeKey}=service.memorySync(b,{kind:"issue",source:"doubao",days:2,confirmed:true});
  service.receiveMemorySync(writeKey,syncPacket);
  const [personal]=service.personal(b,{kind:"save",confirmed:true,items:[{kind:"need",source:"AI",
    text:"保温杯采购偏好",days:4,basis:"explicit",scope:"matching"}]}).items;
  const publish = async (id, role, text) => {
    const { draftId } = await service.request(id, { kind: "preview", domain: "trade", role, text,
      ...(id===b?{personalRef:{id:personal.id,version:personal.version}}:{}) });
    return service.request(id, { kind: "publish", draftId, confirmed: true, summary: "保温杯",
      alias: role === "supply" ? "工厂" : "买家", disclosed: ["product"] });
  };
  await publish(a, "supply", "供应保温杯，单价22元，8天交货，支持定制包装，100个起订");
  const view = await publish(b, "demand",
    "采购500个保温杯，必须定制包装，单价不能超过20元，10天内交货可接受23元，最晚30天交货");
  assert.equal(view.cards[0].status, "SATISFIED");
  const { matchId, recommendationId } = view.cards[0];
  await service.request(b, { kind: "feedback", recommendationId, feedback: "useful" });
  await service.request(a, { kind: "negotiate", matchId, action: { op: "open" }, confirmed: true });
  await service.request(b, { kind: "negotiate", matchId,
    action: { op: "policy", version: 1, policy: { currency: "CNY", maxPriceMinor: 2377 } }, confirmed: true });
  // Exercise dynamically-created tables, deferred self-references, binary data, and a deleted high-water id.
  db.exec(`CREATE TABLE migration_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, parent INTEGER REFERENCES migration_history(id),
    payload BLOB, metric REAL, label TEXT, stamp INTEGER NOT NULL);
    INSERT INTO migration_history(id,parent,payload,metric,label,stamp)
    VALUES (2,3,x'00ff',-0.75,'中文',9007199254740993),(3,NULL,NULL,0.25,'',-8),(100,NULL,NULL,NULL,NULL,0);
    DELETE FROM migration_history WHERE id=100`);
  return { a, b, c, threadId, taskId, recommendationId, writeKey, token: owner.session_token, upload: upload.upload_id,
    intentId: view.intentId, matchId: view.cards[0].matchId };
}

async function verifyUser(store, fixture) {
  const { a, b, c, token, upload, matchId, intentId } = fixture;
  const { threadId, recommendationId, taskId } = fixture;
  assert.equal(store.assertCanReadWorkspaceTask(taskId, a).task_id, taskId);
  assert.throws(() => store.assertCanReadWorkspaceTask(taskId, c), { httpStatus: 403 });
  assert.equal(store.getDatabaseHandle().prepare("SELECT delivery_weeks FROM task_commercial_compilations WHERE task_id=?")
    .get(taskId).delivery_weeks, 30 / 7);
  assert.equal(store.listThreadMessages({ viewerActorId: b, threadId }).messages.at(-1).body, "定制包装样品");
  assert.throws(() => store.listThreadMessages({ viewerActorId: c, threadId }), { httpStatus: 403 });
  assert.equal(store.resolveActorBySessionToken(token)?.actor_id, a);
  assert.equal(store.loginHumanAccount({ handle: "partner_one", password }).actor.actor_id, a);
  assert.deepEqual(store.getUploadRawForActor(upload, a).data, content);
  assert.throws(() => store.getUploadRawForActor(upload, c), { httpStatus: 403 });
  const service = botRankFor(store);
  assert.equal(service.personal(a,{kind:"list"}).items.length,0);
  assert.equal(service.memorySync(a,{kind:"list"}).pending.length,0);
  assert.equal(service.receiveMemorySync(fixture.writeKey,syncPacket).status,"pending_owner_review");
  const inbox=service.memorySync(b,{kind:"list"});
  assert.equal(inbox.writeKey,undefined);
  assert.equal(inbox.pending.length,1);
  assert.equal(inbox.pending[0].item.quote,syncPacket.items[0].quote);
  const digestRow=store.getDatabaseHandle().prepare("SELECT key_hash FROM br_sync_sources WHERE owner=?").get(b);
  assert.ok(digestRow.key_hash && digestRow.key_hash !== fixture.writeKey);
  const [source]=service.personal(b,{kind:"list"}).items;
  assert.equal(source.text,"保温杯采购偏好");
  assert.equal(store.getDatabaseHandle().prepare("SELECT memory FROM br_personal_links WHERE intent=? AND owner=?").get(intentId,b).memory,source.id);
  const talk = owner => service.request(owner, { kind: "negotiate", matchId, action: { op: "view" } });
  assert.equal((await talk(b)).negotiation.myPolicy.maxPriceMinor, 2377);
  assert.ok(!JSON.stringify((await talk(a)).negotiation).includes("2377"));
  const trace = await service.request(b, { kind: "trace", recommendationId });
  assert.ok(trace.trace.events.some(event => event.by === "human"));
  const view = await service.request(b, { kind: "list", intentId });
  assert.deepEqual(view.cards.map(card => card.matchId), [matchId]);
  assert.equal(view.cards[0].status, "SATISFIED");
  assert.equal(JSON.stringify(await service.request(c, { kind: "list" })).includes(matchId), false);
}

let created = false;
try {
  const dbPath = join(dir, "platform.sqlite");
  let store = new PlatformStore({ dbPath, ...synthetic });
  let fixture;
  try {
    fixture = await seed(store);
    await verifyUser(store, fixture);
    PlatformStore.backupExistingDbFileToDir(dbPath, bundle);
  } finally { store.close(); }
  const originalHash = hash(dbPath);
  const trusted = manifest(bundle);
  const importer = { ...options, mode: "import", trusted };
  assert.throws(() => migrate({ ...importer, trusted: "0".repeat(64) }), /Untrusted/);
  assert.throws(() => migrate({ ...importer, offline: false }), /offline/);
  // A structurally intact but unrepresentable SQLite value must abort AFTER schema
  // creation, with no leftovers that would block a second exclusive import.
  const invalid = join(dir, "invalid");
  cpSync(bundle, invalid, { recursive: true });
  const invalidFile = join(invalid, "botcamp.sqlite");
  const edited = new DatabaseSync(invalidFile);
  edited.exec("UPDATE migration_history SET label=CAST(x'620078' AS TEXT) WHERE id=2");
  edited.close();
  const invalidManifest = join(invalid, "backup-manifest.json");
  writeFileSync(invalidManifest, JSON.stringify({
    ...JSON.parse(readFileSync(invalidManifest, "utf8")), db_sha256: hash(invalidFile),
    db_bytes: readFileSync(invalidFile).length,
  }));
  assert.ok(PlatformStore.verifyBackupBundleDir(invalid).ok);
  assert.throws(() => migrate({ ...importer, bundle: invalid, trusted: manifest(invalid) }), /lossy value/);
  assert.ok(!existsSync(blobs));
  const imported = migrate(importer);
  created = true;
  assert.ok(imported.tableCount > 100 && imported.sequences > 100);
  assert.ok(imported.tables.some(t => t.name === "br_matches" && t.count === 1));
  assert.equal(imported.inventory.files, 1);
  assert.equal(imported.protectedTables, protectedTables.length);
  // Pre-workspace sources have no quiet group, notice or collaboration tables.
  // Import their exact catalog, then let the gateway upgrade it on first open.
  const older = join(dir, "older.sqlite");
  const legacy = { ...options, namespace: namespace + "_old", blobs: join(dir, "old-blobs"), bundle: join(dir, "old") };
  cpSync(join(bundle, "botcamp.sqlite"), older);
  cpSync(join(bundle, "botcamp.sqlite.blobs"), older + ".blobs", { recursive: true });
  const oldDb = new DatabaseSync(older);
  const omitted = protectedTables.filter(name => /^im_(group_quiet|notice_|collaboration)/.test(name));
  try {
    oldDb.exec("PRAGMA foreign_keys=OFF; DROP TABLE br_watches");
    for (const name of omitted) oldDb.exec("DROP TABLE " + name);
  } finally { oldDb.close(); }
  PlatformStore.backupExistingDbFileToDir(older, legacy.bundle);
  const oldInput = { ...legacy, trusted: manifest(legacy.bundle) };
  const previous = migrate({ ...oldInput, mode: "import" });
  const legacyOptions = { url, schema: legacy.namespace, blobDirectory: legacy.blobs, createSchema: false };
  const staged = openPostgres({ ...legacyOptions, bootstrap: false });
  try {
    assert.equal(previous.protectedTables, protectedTables.length - omitted.length);
    assert.equal(migrate({ ...oldInput, mode: "verify" }).dataSha256, previous.dataSha256);
    const upgraded = new PlatformStore({ ...synthetic, postgres: legacyOptions });
    try {
      await verifyUser(upgraded, fixture);
      const restored = pgNative(staged, `SELECT relname FROM pg_class
        WHERE relnamespace=current_schema()::regnamespace AND relrowsecurity AND relforcerowsecurity`);
      assert.deepEqual(restored.rows.map(row => row.relname).sort(), [...protectedTables].sort());
    } finally { upgraded.close(); }
  } finally {
    try { pgNative(staged, 'DROP SCHEMA "' + legacy.namespace + '" CASCADE'); } finally { staged.close(); }
  }
  for (const table of ["br_sync_inbox","br_sync_sources"]) {
    assert.ok(imported.tables.some(t => t.name === table && t.count === 1));
  }
  const verified = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL("../../scripts/postgres-migrate.mjs", import.meta.url)), "verify", "--offline",
    "--schema", namespace, "--bundle", bundle, "--blobs", blobs, "--trusted", trusted,
  ], { env: { ...process.env, BOTCAMP_POSTGRES_URL: url }, encoding: "utf8" }));
  assert.equal(verified.dataSha256, imported.dataSha256);
  assert.equal(verified.catalog.ddlSha256, imported.catalog.ddlSha256);
  const projection = new DatabaseSync(join(bundle, "botcamp.sqlite"), { readOnly: true });
  const relative = projection.prepare("SELECT blob_relpath FROM platform_uploads").get().blob_relpath;
  projection.close();
  const file = join(blobs, relative);
  appendFileSync(file, "damaged");
  assert.throws(() => migrate({ ...options, mode: "verify", trusted }), /Attachment size/);
  writeFileSync(file, content);
  assert.throws(() => migrate(importer), { code: "EEXIST" });
  const other = join(dir, "other-blobs");
  assert.throws(() => migrate({ ...importer, blobs: other }), { code: "42P06" });
  assert.ok(!existsSync(other));
  const pgOptions = { url, schema: namespace, blobDirectory: blobs, createSchema: false };
  const modified = openPostgres({ ...pgOptions, bootstrap: false });
  try {
    pgNative(modified, "ALTER TABLE migration_history ENABLE ROW LEVEL SECURITY");
    assert.throws(() => migrate({ ...options, mode: "verify", trusted }), /row-level policy/);
    pgNative(modified, "ALTER TABLE migration_history DISABLE ROW LEVEL SECURITY");
    pgNative(modified, "UPDATE migration_history SET label='changed' WHERE id=2");
    assert.throws(() => migrate({ ...options, mode: "verify", trusted }), /Row digest mismatch/);
    pgNative(modified, "UPDATE migration_history SET label='中文' WHERE id=2");
  } finally { modified.close(); }
  store = new PlatformStore({ ...synthetic, postgres: pgOptions });
  try {
    await verifyUser(store, fixture);
    const db = store.getDatabaseHandle();
    const result = pgNative(db, "INSERT INTO migration_history(stamp) VALUES(42) RETURNING id");
    assert.equal(result.rows[0].id, 101);
    pgNative(db, "BEGIN");
    pgNative(db, "SELECT nextval(pg_get_serial_sequence('region_outbox','seq'))");
    pgNative(db, "ROLLBACK");
    db.exec("CREATE TABLE migration_result(id TEXT PRIMARY KEY, reason TEXT NOT NULL)");
    db.prepare("INSERT INTO migration_result(id,reason) VALUES(?,?)").run("new", "已成交");
    db.exec("CREATE TABLE migration_log(reason TEXT)");
    pgNative(db, "INSERT INTO migration_log(__bc_rowid,reason) VALUES (4,'deleted gap'),(20,'kept')");
    pgNative(db, "SELECT setval(pg_get_serial_sequence('migration_log','__bc_rowid'),20)");
    store.createUpload({ uploaderActorId: fixture.a, filename: "new.txt", contentBase64: Buffer.from("done").toString("base64") });
  } finally { store.close(); }
  const exported = migrate({ ...options, mode: "export", bundle: backup });
  assert.equal(exported.inventory.files, 2);
  assert.ok(exported.tables.some(t => t.name === "migration_result" && t.count === 1));
  assert.equal(manifest(backup), exported.manifestSha256);
  assert.equal(migrate({ ...options, mode: "verify", bundle: backup, trusted: exported.manifestSha256 }).dataSha256,
    exported.dataSha256);
  assert.throws(() => migrate({ ...options, mode: "export" }));
  assert.equal(manifest(bundle), trusted);
  assert.equal(hash(dbPath), originalHash);
  assert.ok(PlatformStore.verifyBackupBundleDir(backup).ok);
  store = new PlatformStore({ ...synthetic, dbPath: join(backup, "botcamp.sqlite") });
  try {
    await verifyUser(store, fixture);
    const db = store.getDatabaseHandle();
    const relay = new RegionRelay(db, regionConfig, () => null, () => true);
    const next = relay.enqueue({ kind: "after" });
    assert.equal(db.prepare("SELECT seq FROM region_outbox WHERE id=?").get(next).seq, 2);
    assert.equal(db.prepare("SELECT rowid FROM migration_log WHERE reason='kept'").get().rowid, 20);
    assert.equal(db.prepare("SELECT reason FROM migration_result WHERE id='new'").get().reason, "已成交");
    assert.equal(db.prepare("INSERT INTO migration_history(stamp) VALUES(1)").run().lastInsertRowid, 102);
    const old = db.prepare("SELECT payload, stamp FROM migration_history WHERE id=2");
    old.setReadBigInts(true);
    assert.equal(old.get().stamp, 9007199254740993n);
    assert.deepEqual([...old.get().payload], [0, 255]);
  } finally { store.close(); }
  const summary = r => ({ tables: r.tableCount, rows: r.rowCount, objects: r.catalog.objects,
    sequences: r.sequences, files: r.inventory.files, protected: r.protectedTables });
  process.stdout.write(JSON.stringify({ ok: true, server: imported.server, imported: summary(imported),
    exported: summary(exported), vectors: imported.vectors }) + "\n");
} finally {
  if (created) {
    const db = openPostgres({ url, schema: namespace, createSchema: false, bootstrap: false });
    try { pgNative(db, 'DROP SCHEMA "' + namespace + '" CASCADE'); } finally { db.close(); }
  }
  rmSync(dir, { recursive: true, force: true });
}
