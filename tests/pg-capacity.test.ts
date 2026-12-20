import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { PostgresTasks } from "../services/api/src/storage/pg-async.js";
import { matchedImWrite } from "../services/api/src/botrank/store.js";
import { initSharedState, postgresSize, rankContext } from "../services/api/src/storage/pg-runtime.js";
import { openPostgres, pgNative, postgresFromEnv } from "../services/api/src/storage/postgres.js";

const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function isolated() {
  if (!url || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname))
    throw new Error("An isolated local test server is required");
  const config = {url, schema:"capacity_"+randomUUID().replaceAll("-","")};
  const db = openPostgres({...config,createSchema:"exclusive"});
  cleanup.push(() => {
    try {pgNative(db, "DROP SCHEMA "+config.schema+" CASCADE");} finally {db.close();}
  });
  return {db,config};
}

function appWithQuota(quotaPartitions: number) {
  const {db, config} = isolated();
  const blobDirectory=mkdtempSync(join(tmpdir(),"capacity-"));
  cleanup.push(()=>rmSync(blobDirectory,{recursive:true,force:true}));
  const app=new BotCampApiGateway({
    deploymentMode:"saas",autoSeedPlatform:false,cleanWorkspaceBootstrap:true,allowDevImpersonation:false,
    postgres:{...config,createSchema:false,blobDirectory,quotaPartitions,metricsUrl:config.url},
  });
  cleanup.push(()=>app.closeAndDrain());
  pgNative(db,`INSERT INTO platform_actors(actor_id,handle,display_name,kind,created_at,updated_at)
    SELECT 'h'||n,'member_'||n,'Member','human','2026-01-01','2026-01-01' FROM generate_series(1,96) n`);
  return {db,config,app};
}

it("keeps SQLite independent and rejects invalid PostgreSQL capacity limits",()=>{
  const env={BOTCAMP_STORAGE_DRIVER:"postgres",BOTCAMP_POSTGRES_URL:"postgresql://localhost/example"};
  expect(postgresFromEnv({...env,BOTCAMP_STORAGE_DRIVER:"sqlite",BOTCAMP_PG_TASK_POOL:"0"})).toBeUndefined();
  expect(postgresFromEnv(env)).toEqual({schema:"botcamp",url:env.BOTCAMP_POSTGRES_URL});
  expect(postgresFromEnv({...env,BOTCAMP_PG_TASK_POOL:"2",BOTCAMP_PG_TASK_QUEUE:"0",
    BOTCAMP_PG_QUOTA_PARTITIONS:"4",BOTCAMP_PG_METRICS_URL:env.BOTCAMP_POSTGRES_URL})).toMatchObject({
    taskPoolSize:2,taskQueueSize:0,quotaPartitions:4,metricsUrl:env.BOTCAMP_POSTGRES_URL,
  });
  for(const [name,v] of Object.entries({
    BOTCAMP_PG_TASK_QUEUE:"-1",BOTCAMP_PG_TASK_POOL:"0",BOTCAMP_PG_QUOTA_PARTITIONS:"33",BOTCAMP_PG_METRICS_URL:"not-a-url",
  })) expect(()=>postgresFromEnv({...env,[name]:v})).toThrow(name);
});

it.runIf(url)("reuses the writer with nested savepoints and rollback after a failed release",()=>{
  const {db}=isolated();
  db.exec("CREATE TABLE queue(id INTEGER PRIMARY KEY)");
  db.exec("SAVEPOINT outer_tx;INSERT INTO queue VALUES(1);SAVEPOINT inner_tx;INSERT INTO queue VALUES(2)");
  expect(db.isTransaction).toBe(true);
  db.exec("ROLLBACK TO inner_tx;RELEASE inner_tx");
  expect(()=>db.exec("INSERT INTO queue VALUES(1)")).toThrow(/UNIQUE/u);
  expect(()=>db.exec("RELEASE outer_tx")).toThrow();
  db.exec("ROLLBACK TO outer_tx;INSERT INTO queue VALUES(3);RELEASE outer_tx");
  expect(db.isTransaction).toBe(false);
  expect(db.prepare("SELECT id FROM queue").all()).toEqual([{id:3}]);
  db.exec("BEGIN;SAVEPOINT step;INSERT INTO queue VALUES(4);RELEASE step");
  expect(db.isTransaction).toBe(true);
  db.exec("ROLLBACK");
  pgNative(db,"BEGIN; SELECT 1; COMMIT");
  expect(db.isTransaction).toBe(false);
  expect(db.prepare("SELECT id FROM queue").all()).toEqual([{id:3}]);
});

it.runIf(url)("clears implicit transaction state on deferred commit failure and reports aborted commits",()=>{
  const {db}=isolated();
  pgNative(db,`CREATE TABLE invoices(id integer PRIMARY KEY);
    CREATE TABLE charges(invoice integer REFERENCES invoices(id) DEFERRABLE INITIALLY DEFERRED)`);
  db.exec("SAVEPOINT issue; INSERT INTO charges VALUES(1)");
  expect(()=>db.exec("RELEASE issue")).toThrow(/FOREIGN KEY/u);
  expect(db.isTransaction).toBe(false);
  db.exec("SAVEPOINT issue; INSERT INTO invoices VALUES(1); INSERT INTO charges VALUES(1); RELEASE issue");
  expect(db.prepare("SELECT invoice FROM charges").all()).toEqual([{invoice:1}]);
  db.exec("BEGIN; INSERT INTO invoices VALUES(2)");
  expect(()=>db.exec("INSERT INTO invoices VALUES(1)")).toThrow(/UNIQUE/u);
  expect(()=>db.exec("COMMIT")).toThrow(/aborted/u);
  expect(db.isTransaction).toBe(false);
  expect(db.prepare("SELECT id FROM invoices").all()).toEqual([{id:1}]);
});

it.runIf(url)("rejects excess tasks without running them, reuses a connection and drains admitted work",async()=>{
  const {config}=isolated();
  const tasks=new PostgresTasks({...config,taskPoolSize:1,taskQueueSize:1});
  const ready=Promise.withResolvers<undefined>(), release=Promise.withResolvers<undefined>();
  try {
    const first=tasks.transaction(async c=>{
      const row=(await c.query("SELECT pg_backend_pid() AS writer")).rows[0];
      ready.resolve(undefined);
      await release.promise;
      return row.writer as number;
    });
    await Promise.race([ready.promise,first]);
    const next=tasks.transaction(async c=>(await c.query("SELECT pg_backend_pid() AS writer")).rows[0].writer);
    const extra=vi.fn(async()=>1);
    const rejected=await Promise.allSettled(Array.from({length:256},()=>tasks.transaction(extra)));
    expect(rejected.every(r=>r.status==="rejected" && r.reason.code==="PG_TASK_BUSY")).toBe(true);
    expect(tasks.stats()).toMatchObject({connections:1,queued:1,rejected:256});
    expect(extra).not.toHaveBeenCalled();
    const close=tasks.close();
    release.resolve(undefined);
    expect(await first).toEqual(await next);
    await close;
    expect(tasks.stats().connections).toBe(0);
    await expect(tasks.transaction(extra)).rejects.toMatchObject({code:"PG_TASK_BUSY"});
  } finally {release.resolve(undefined);await tasks.close();}
});

it.runIf(url)("partitions fresh quotas, preserves live equal-ctid siblings and reuses probes",async()=>{
  const {db,app,config}=appWithQuota(4);
  const tasks=new PostgresTasks({...config,metricsUrl:config.url});
  cleanup.push(()=>tasks.close());
  const probes=Array.from({length:512},()=>tasks.writable());
  expect(new Set(probes).size).toBe(1);
  expect((await Promise.all(probes)).every(Boolean)).toBe(true);
  expect(tasks.stats()).toMatchObject({connections:1,queued:0,rejected:0});
  const next=tasks.writable();
  expect(next).not.toBe(probes[0]);
  expect(await next).toBe(true);
  pgNative(db,`INSERT INTO __bc_post_quota(owner,expires) SELECT actor_id,CASE actor_id WHEN 'h1' THEN 1 ELSE 999999 END
    FROM platform_actors WHERE actor_id ~ '^h[0-9]+$' ORDER BY length(actor_id),actor_id`);
  const count=()=>pgNative(db,"SELECT count(DISTINCT tableoid) AS parts, count(*) AS entries FROM __bc_post_quota").rows[0];
  expect(count()).toEqual({parts:4,entries:96});
  expect(pgNative(db,`SELECT count(*) AS n FROM __bc_post_quota WHERE ctid=(SELECT ctid FROM __bc_post_quota WHERE expires=1)`).rows[0]?.n).toBe(4);
  expect(await tasks.cleanup(2)).toBe(1);
  expect(count()).toEqual({parts:4,entries:95});
  initSharedState(db,8);
  initSharedState(db,1);
  expect(count()).toEqual({parts:4,entries:95});
  const metrics=Array.from({length:128},()=>tasks.schemaBytes());
  expect(new Set(metrics).size).toBe(1);
  expect(await metrics[0]).toBe(postgresSize(db));
  expect(tasks.stats().fallback).toBe(0);
  vi.stubEnv("BOTCAMP_METRICS_TOKEN", "local-capacity-test");
  const request={method:"GET" as const,path:"/metrics"};
  expect((await app.dispatch(request)).status).toBe(401);
  const result=await app.dispatch({...request,headers:{authorization:"Bearer local-capacity-test"}});
  expect(result.status).toBe(200);
  expect(result.body).toMatch(/botcamp_postgres_schema_bytes [1-9][0-9]+/u);
  expect(result.body).toContain("botcamp_postgres_task_rejected_total 0");
  expect(result.body).not.toContain(config.schema);
  expect(result.body).not.toContain(config.url);
},60000);

it.runIf(url)("converts a partitioned quota for old gateways with the documented rollback",async()=>{
  const {db,app}=appWithQuota(4);
  await app.closeAndDrain();
  pgNative(db,"INSERT INTO __bc_post_quota(owner,expires) SELECT actor_id,999999 FROM platform_actors");
  const rows=()=>pgNative(db,"SELECT owner,expires FROM __bc_post_quota ORDER BY owner").rows;
  const before=rows();
  expect(before.length).toBeGreaterThan(1);
  const docs=readFileSync(new URL("../docs/postgres/README.md",import.meta.url),"utf8");
  const sql=docs.match(/DO \$quota_rollback\$[\s\S]+?\$quota_rollback\$;/u)?.[0];
  if(!sql)throw new Error("Missing rollback procedure");
  pgNative(db,sql);
  expect(rows()).toEqual(before);
  expect(pgNative(db,"SELECT relkind FROM pg_class WHERE oid='__bc_post_quota'::regclass").rows).toEqual([{relkind:"r"}]);
  expect(()=>pgNative(db,sql)).toThrow("Expected partitioned quota table");
  expect(rows()).toEqual(before);
  initSharedState(db);
  pgNative(db,"DELETE FROM platform_actors WHERE actor_id='h1'");
  expect(rows().length).toBe(before.length-1);
},60000);

it.runIf(url)("retains old quota data, indexes session cleanup and falls back on isolated reader loss",async()=>{
  const {db,config}=appWithQuota(1);
  pgNative(db,"INSERT INTO __bc_post_quota(owner,expires) VALUES('h1',999999)");
  initSharedState(db,4);
  expect(pgNative(db,"SELECT relkind FROM pg_class WHERE oid='__bc_post_quota'::regclass").rows).toEqual([{relkind:"r"}]);
  expect(pgNative(db,"SELECT owner FROM __bc_post_quota").rows).toEqual([{owner:"h1"}]);
  const unavailable=new URL(config.url);
  unavailable.pathname="/"+config.schema+"_missing";
  const tasks=new PostgresTasks({...config,metricsUrl:unavailable.toString()});
  cleanup.push(()=>tasks.close());
  expect(await tasks.schemaBytes()).toBe(postgresSize(db));
  expect(tasks.stats().fallback).toBe(1);
  expect(await tasks.writable()).toBe(true);
  pgNative(db,`INSERT INTO platform_sessions(session_token,actor_id,created_at,last_seen_at,revoked_at,expires_at)
    SELECT 'token-'||n,'h1','2026-01-01','2026-01-01',
      CASE WHEN n=2 THEN '2026-01-02' END,
      CASE WHEN n=1 THEN '2026-01-02' WHEN n>1 THEN '2099-01-01' END
    FROM generate_series(0,20000) n;
    ANALYZE platform_sessions`);
  const query=`SELECT session_token FROM platform_sessions WHERE
    (expires_at IS NOT NULL AND expires_at<=$1) OR (expires_at IS NULL AND created_at<=$1)
    OR (revoked_at IS NOT NULL AND revoked_at<=$1) LIMIT 250`;
  expect(pgNative(db,query,["2026-01-03"]).rows).toHaveLength(3);
  const plan=JSON.stringify(pgNative(db,"EXPLAIN (FORMAT JSON) "+query,["2026-01-03"]).rows);
  for(const suffix of ["expiry","legacy","revoked"])expect(plan).toContain("__bc_session_"+suffix);
},60000);

it.runIf(url)("limits notification writes to the checked participant and scope and restores request policies",()=>{
  const {db}=appWithQuota(1);
  const mode=()=>pgNative(db,"SELECT current_setting('botcamp.mode') AS name").rows[0]?.name;
  db.exec("BEGIN");
  try {
    rankContext(db,"h1","circle:team",()=>{
      const write=vi.fn(()=>{
        expect(mode()).toBe("backend");
        db.prepare("INSERT INTO im_notice_settings VALUES(?,?,?,?,?)").run("h1","Asia/Shanghai",60,"09:00",1);
        return undefined;
      });
      expect(()=>matchedImWrite(db,["h1"],write)).toThrow();
      expect(()=>matchedImWrite(db,["h1"],write,"circle:other")).toThrow();
      expect(()=>matchedImWrite(db,["h2"],write,"circle:team")).toThrow();
      expect(write).not.toHaveBeenCalled();
      matchedImWrite(db,["h1"],write,"circle:team");
      expect(mode()).toBe("request");
      expect(db.prepare("SELECT owner FROM im_notice_settings WHERE owner=?").get("h1")?.owner).toBe("h1");
      expect(()=>matchedImWrite(db,["h1"],()=>{throw Error("interrupted");},"circle:team")).toThrow("interrupted");
      expect(mode()).toBe("request");
    });
    rankContext(db,"h2","circle:team",()=>{
      expect(db.prepare("SELECT owner FROM im_notice_settings WHERE owner=?").get("h1")).toBeUndefined();
    });
    expect(mode()).toBe("backend");
  } finally {db.exec("ROLLBACK");}
},60000);
