import type { DatabaseSync } from "node:sqlite";
import { isPostgres, pgNative } from "./postgres.js";

// Only the trusted server owns connections. An actor context further restricts
// its normal matching operations. A raw connection without a context sees no
// protected rows. Admin and cross-party lifecycle operations use the backend.
const backend = "current_setting('botcamp.mode',true)='backend'";
const own = "current_setting('botcamp.mode',true)='request' AND owner=current_setting('botcamp.actor',true)";
function policy(table:string, read:string, write:string) {
  return `
    ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS bc_read ON ${table};
    DROP POLICY IF EXISTS bc_owner ON ${table};
    CREATE POLICY bc_read ON ${table} FOR SELECT USING (${backend} OR (${read}));
    CREATE POLICY bc_owner ON ${table} FOR ALL USING (${backend} OR (${write}))
        WITH CHECK (${backend} OR (${write}));`;
}

const actor="current_setting('botcamp.actor',true)";
const requesting="current_setting('botcamp.mode',true)='request'";
const membership=`thread_id IN (SELECT m.thread_id FROM im_members m WHERE m.actor_id=${actor})`;
const thread=`thread_id IN (SELECT t.thread_id FROM im_threads t)`;
const workspace=`task_id IN (SELECT w.task_id FROM workspace_tasks w)`;
const collaborationReaders = {
  im_group_quiet:`viewer=${actor}`,
  im_notice_settings:`owner=${actor}`,
  im_notice_items:`owner=${actor}`,
  im_notice_policy:`owner=${actor}`,
  im_notice_override:`owner=${actor}`,
  im_notice_inference:`owner=${actor}`,
  im_notice_delivery:`owner=${actor}`,
  im_notice_priority:`owner=${actor}`,
  // Source references require fresh authorization via the service, even for their owner.
  im_collaborations:"false",
  im_collaboration_updates:"false",
  im_collaboration_windows:"false",
};
const readers:Record<string,string>={
  platform_sessions:`actor_id=${actor}`,
  im_members:`actor_id=${actor}`,
  im_threads:`(thread_kind='channel' AND is_public=1) OR ${membership}`,
  im_messages:thread,
  ...collaborationReaders,
  platform_uploads:`uploader_actor_id=${actor} OR ${membership}`,
  workspace_tasks:`requested_by_actor_id=${actor} OR ${membership}`,
  workspace_artifacts:workspace,
  workspace_task_reviews:workspace,
  platform_task_scoped_grants:"false",
};
export const protectedTables=[...Object.keys(readers),"__bc_sse_ticket","__bc_feed_snapshot","__bc_private_turn","br_intents","br_privacy","br_exchange","br_identity","br_personal","br_personal_links","br_preference_receipts","br_recommendation_rules","br_recommendation_receipts","br_sync_inbox","br_sync_sources"];

// Only new sites opt into owner partitioning. Existing quota windows must
// survive rolling upgrades, configuration changes and gateway restarts.
function quotaTable(parts:number){
  if(!Number.isInteger(parts)||parts<1||parts>32)throw new Error("Invalid PostgreSQL quota partition count");
  const table=`CREATE TABLE IF NOT EXISTS __bc_post_quota(
      owner text NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,expires bigint NOT NULL)`;
  if(parts===1)return table+";";
  return `DO $bc$
    BEGIN
      IF to_regclass(format('%I.__bc_post_quota',current_schema())) IS NULL THEN
        ${table} PARTITION BY HASH(owner);
        ${Array.from({length:parts},(_,i)=>`CREATE TABLE __bc_quota_part_${i}
          PARTITION OF __bc_post_quota FOR VALUES WITH (MODULUS ${parts},REMAINDER ${i});`).join("\n")}
      END IF;
    END;
    $bc$;`;
}

export function initSharedState(db:DatabaseSync,quotaPartitions=1,importedTables?:ReadonlySet<string>) {
  // The offline importer preserves the snapshot catalog until first startup.
  // Never skip a baseline policy, or any table present in the source snapshot.
  const policies = Object.entries(readers)
    .filter(([table]) => !importedTables || !Object.hasOwn(collaborationReaders,table) || importedTables.has(table))
    .map(([table,read]) => policy(table,`${requesting} AND (${read})`,"false")).join("\n");
  pgNative(db,`
    ${quotaTable(quotaPartitions)}
    DO $bc$
    BEGIN
      -- A reverse-compatible import can predate explicit session expiration.
      IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='platform_sessions'::regclass
        AND attname='expires_at' AND NOT attisdropped) THEN
        CREATE INDEX IF NOT EXISTS __bc_session_expiry ON platform_sessions(expires_at) WHERE expires_at IS NOT NULL;
        CREATE INDEX IF NOT EXISTS __bc_session_legacy ON platform_sessions(created_at) WHERE expires_at IS NULL;
        CREATE INDEX IF NOT EXISTS __bc_session_revoked ON platform_sessions(revoked_at) WHERE revoked_at IS NOT NULL;
      END IF;
    END;
    $bc$;
    CREATE INDEX IF NOT EXISTS __bc_quota_actor ON __bc_post_quota(owner,expires);
    CREATE INDEX IF NOT EXISTS __bc_quota_expiry ON __bc_post_quota(expires);
    CREATE TABLE IF NOT EXISTS __bc_sse_ticket(
      digest text PRIMARY KEY,owner text NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      session_token text REFERENCES platform_sessions(session_token) ON DELETE CASCADE,expires bigint NOT NULL);
    CREATE INDEX IF NOT EXISTS __bc_ticket_expiry ON __bc_sse_ticket(expires);
    CREATE INDEX IF NOT EXISTS __bc_ticket_session ON __bc_sse_ticket(session_token);
    CREATE TABLE IF NOT EXISTS __bc_feed_snapshot(
      id text PRIMARY KEY,owner text NOT NULL,filter_key text NOT NULL,ids text NOT NULL,expires bigint NOT NULL);
    CREATE INDEX IF NOT EXISTS __bc_feed_expiry ON __bc_feed_snapshot(expires);
    CREATE UNLOGGED TABLE IF NOT EXISTS __bc_private_turn(
      id uuid PRIMARY KEY, destination text NOT NULL, caller text NOT NULL,
      request text, reply text, expires timestamptz NOT NULL);
    CREATE INDEX IF NOT EXISTS __bc_turn_pending ON __bc_private_turn(destination,expires) WHERE request IS NOT NULL;
    CREATE INDEX IF NOT EXISTS __bc_turn_expiry ON __bc_private_turn(expires);
    DELETE FROM __bc_private_turn WHERE expires<=clock_timestamp();
    ${policies}
    ${policy("__bc_private_turn","false","false")}
    ${policy("__bc_sse_ticket","false","false")}
    ${policy("__bc_feed_snapshot",own,own)}`);
}
export function initRankPolicies(db:DatabaseSync, includePersonal=true, includeSync=includePersonal, includeReceipts=includePersonal, includePrivacy=true, includeFeedback=true) {
  if (!isPostgres(db)) return;
  // A peer's active intent is evaluated by the server only inside the
  // authorized scope. Disclosure is a separate, narrower projection.
  const visible = `(${own}) OR (current_setting('botcamp.mode',true)='request'
    AND scope=current_setting('botcamp.scope',true) AND status='active')`;
  const inbox = `${own} AND scope=current_setting('botcamp.scope',true)`;
  const myIntent = `${requesting} AND intent IN (SELECT id FROM br_intents WHERE owner=${actor} AND scope='members')`;
  pgNative(db,policy("br_intents",visible,own)+policy("br_identity",own,own)+policy("br_exchange",own,own)
    +(includePrivacy ? policy("br_privacy",myIntent,myIntent) : "")
    +(includeReceipts ? policy("br_preference_receipts",own,own) : "")
    +(includeFeedback ? policy("br_recommendation_rules",own,own)+policy("br_recommendation_receipts",own,own) : "")
    +(includeSync ? policy("br_sync_sources",inbox,inbox)+policy("br_sync_inbox",inbox,inbox) : "")
    +(includePersonal ? policy("br_personal",own,own)+policy("br_personal_links",own,own) : ""));
}

export function rankContext<T>(db:DatabaseSync,actor:string,scope:string,fn:()=>T):T {
  if (!isPostgres(db)) return fn();
  if (!db.isTransaction || !actor || !scope) throw new Error("Expected a scoped ranking transaction");
  const last=pgNative(db,`SELECT current_setting('botcamp.mode',true) AS mode,
    current_setting('botcamp.actor',true) AS actor,current_setting('botcamp.scope',true) AS scope`).rows[0];
  if(!last)throw new Error("Missing PostgreSQL context");
  const set="SELECT set_config('botcamp.mode',$1,true), set_config('botcamp.actor',$2,true), set_config('botcamp.scope',$3,true)";
  pgNative(db,set,["request",actor,scope]);
  // No await is permitted inside this callback. On errors atomic() rolls
  // back to its savepoint, restoring SET LOCAL even after a failed query.
  const result=fn();
  if(result instanceof Promise) throw new TypeError("Expected synchronous ranking transaction");
  pgNative(db,set,[last.mode??"",last.actor??"",last.scope??""]);
  return result;
}
export function policiesReady(db:DatabaseSync) {
  return pgNative(db,`SELECT (NOT (r.rolbypassrls OR r.rolsuper) AND
    (SELECT count(*)=${protectedTables.length} FROM pg_class c WHERE c.relnamespace=current_schema()::regnamespace
      AND c.relname IN (${protectedTables.map(t=>"'"+t+"'").join(",")})
      AND c.relrowsecurity AND c.relforcerowsecurity))::int AS ready
    FROM pg_roles r WHERE r.rolname=current_user`).rows[0]?.ready===1;
}

// Only aggregate storage usage may be read from a lagging replica.
export const schemaBytesSql=`SELECT sum(pg_total_relation_size(c.oid))::bigint AS bytes
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname=coalesce($1::name,current_schema()) AND c.relkind IN ('r','m','S')`;
export function postgresSize(db:DatabaseSync){
  return Number(pgNative(db,schemaBytesSql,[null]).rows[0]?.bytes??0);
}
