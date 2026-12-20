import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import { querySupportSql, translateQuery } from "./pg-query.js";
import { schemaSupportSql, splitStatements, translateSchema } from "./pg-schema.js";

export interface PostgresOptions {
  url:string;
  schema:string;
  blobDirectory?:string;
  createSchema?:boolean|"exclusive";
  bootstrap?:boolean;
  taskPoolSize?:number;
  taskQueueSize?:number;
  quotaPartitions?:number;
  metricsUrl?:string;
}
export function postgresFromEnv(env:NodeJS.ProcessEnv):PostgresOptions|undefined {
  const driver=env.BOTCAMP_STORAGE_DRIVER?.trim();
  if(!driver || driver==="sqlite")return;
  if(driver!=="postgres")throw new Error("Unsupported BOTCAMP_STORAGE_DRIVER");
  const url=env.BOTCAMP_POSTGRES_URL?.trim();
  if(!url)throw new Error("PostgreSQL mode requires BOTCAMP_POSTGRES_URL");
  const metricsUrl=env.BOTCAMP_PG_METRICS_URL?.trim();
  if(metricsUrl && !/^postgres(?:ql)?:\/\//i.test(metricsUrl))throw new Error("Invalid BOTCAMP_PG_METRICS_URL");
  const limit=(key:string,min:number,max:number)=>{
    const raw=env[key]?.trim();
    if(!raw)return;
    const n=Number(raw);
    if(!/^\d+$/.test(raw)||!Number.isSafeInteger(n)||n<min||n>max)throw new Error("Invalid "+key);
    return n;
  };
  const taskPoolSize=limit("BOTCAMP_PG_TASK_POOL",1,64);
  const taskQueueSize=limit("BOTCAMP_PG_TASK_QUEUE",0,1024);
  const quotaPartitions=limit("BOTCAMP_PG_QUOTA_PARTITIONS",1,32);
  return {url,schema:env.BOTCAMP_POSTGRES_SCHEMA?.trim()||"botcamp",
    ...(taskPoolSize===undefined?{}:{taskPoolSize}),
    ...(taskQueueSize===undefined?{}:{taskQueueSize}),
    ...(quotaPartitions===undefined?{}:{quotaPartitions}),
    ...(metricsUrl?{metricsUrl}:{}),
    ...(env.BOTCAMP_PG_BLOB_DIR?{blobDirectory:env.BOTCAMP_PG_BLOB_DIR}:{})};
}
export function checkSchema(schema:string) {
  if(!/^[a-z][a-z0-9_]{0,47}$/.test(schema) || /^(?:public$|pg_|information_schema$)/.test(schema))
    throw new Error("Expected a dedicated application schema");
  return schema;
}

type Row=Record<string,SQLOutputValue>;
interface Result {rows:Row[];changes:number}
type Reply=Result & {inTransaction?:boolean;error?:string;code?:string;constraint?:string;position?:string;lost?:boolean};
type Meta={columns:string[];primary:string[]};
const none=():Result=>({rows:[],changes:0});

/** The legacy store has synchronous, transaction-scoped callbacks. A dedicated
 * worker owns a real pg.Client; all SQL, locking and durable state are on PG.
 * No in-memory SQLite replica and no secondary writes. */
class PostgresStore {
  private readonly worker:Worker;
  private readonly channel=new MessageChannel();
  private readonly signal=new Int32Array(new SharedArrayBuffer(4));
  private readonly metadata=new Map<string,Meta>();
  private readonly plans=new Map<string,string>();
  private readonly savepoints:string[]=[];
  private implied=false;
  private tx=false;
  private closed=false;
  private readonly schema:string;

  constructor(options:PostgresOptions){
    this.schema=checkSchema(options.schema);
    if(!/^postgres(?:ql)?:\/\//i.test(options.url))throw new Error("Expected PostgreSQL connection URL");
    const source=import.meta.url.endsWith(".ts")?"./pg-worker.ts":"./pg-worker.js";
    this.worker=new Worker(new URL(source,import.meta.url),{execArgv:[],
      workerData:{port:this.channel.port2,status:this.signal,url:options.url},transferList:[this.channel.port2]});
    this.worker.on("error",()=>this.dispose());
    this.worker.unref();
    this.channel.port1.unref();
    try {
      this.receive(12000);
      this.native("BEGIN");
      this.native("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["bootstrap:"+this.schema]);
      const owner=this.native("SELECT (nspowner=current_user::regrole)::int AS owned FROM pg_namespace WHERE nspname=$1",[this.schema]).rows[0];
      if(options.createSchema==="exclusive" || (!owner && options.createSchema!==false))
        this.native('CREATE SCHEMA "'+this.schema+'"');
      else if(owner && owner.owned!==1 && options.bootstrap!==false)
        throw new Error("PostgreSQL schema must belong to this application role");
      this.native('SET search_path TO "'+this.schema+'",public');
      if(this.native("SELECT current_schema() AS name").rows[0]?.name!==this.schema)throw new Error("PostgreSQL schema unavailable");
      this.native("SET TIME ZONE 'UTC'");
      this.native("SET botcamp.mode='backend'");
      if(options.bootstrap!==false){
        this.native(schemaSupportSql());
        this.native(querySupportSql);
      }
      this.native("COMMIT");
    }catch(e){this.dispose();throw e;}
  }

  private dispose(){
    if(this.closed)return;
    this.closed=true;
    this.channel.port1.close();
    void this.worker.terminate();
  }
  private receive(timeout=120000):Result{
    // A reply may be consumed between the worker's store(1) and notify().
    // That late notify can wake the next query before its result is queued.
    // Only the flag indicates readiness. Never extend the original deadline.
    const deadline=performance.now()+timeout;
    while(Atomics.load(this.signal,0)===0){
      const remaining=deadline-performance.now();
      if(remaining<=0 || Atomics.wait(this.signal,0,0,remaining)==="timed-out"){
        this.dispose();
        throw new Error("PostgreSQL worker timed out. Verify transaction status before retrying.");
      }
    }
    const response=receiveMessageOnPort(this.channel.port1)?.message as Reply|undefined;
    if(!response){this.dispose();throw new Error("PostgreSQL transport unavailable");}
    // PG reports the actual state of the session in ReadyForQuery.
    if(response.inTransaction!==undefined){
      this.tx=response.inTransaction;
      if(!this.tx){this.savepoints.length=0;this.implied=false;}
    }
    if(response.error){
      if(response.lost)this.dispose();
      const hint=response.code==="23505"?"UNIQUE constraint failed: ":response.code==="23503"?"FOREIGN KEY constraint failed: ":"";
      throw Object.assign(new Error(hint+response.error),{code:response.code,constraint:response.constraint,position:response.position});
    }
    return response;
  }
  native(sql:string,args:SQLInputValue[]=[],reusePlan=false):Result{
    if(this.closed)throw new Error("Database is closed");
    Atomics.store(this.signal,0,0);
    this.channel.port1.postMessage({sql,args,reusePlan});
    let result:Result;
    try{result=this.receive();}
    catch(error){
      // Test diagnostics are explicitly opt-in. Never log parameter values or the connection string.
      if(process.env.BOTCAMP_PG_TEST_DIAGNOSTICS==="1" && process.env.NODE_ENV!=="production")
        console.error("PG statement:",sql.slice(0,1600),error instanceof Error?error.message:"error");
      throw error;
    }
    if(/^\s*(?:CREATE|DROP|ALTER|ROLLBACK)\b/i.test(sql)){this.plans.clear();this.metadata.clear();}
    return result;
  }

  private meta(name:string){
    const prev=this.metadata.get(name);
    if(prev)return prev;
    const rows=this.native(`SELECT a.attname, i.indisprimary AS pk
      FROM pg_attribute a LEFT JOIN pg_index i ON i.indrelid=a.attrelid AND i.indisprimary AND a.attnum=ANY(i.indkey)
      WHERE a.attrelid=to_regclass($1) AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[name]).rows;
    if(!rows.length)return;
    const info={columns:rows.map(r=>String(r.attname)).filter(k=>!k.startsWith("__bc_")),
      primary:rows.filter(r=>r.pk).map(r=>String(r.attname))};
    this.metadata.set(name,info);
    return info;
  }

  private begin(lock:boolean,savepoint=""){
    // One simple-query round trip. The schema is restricted by checkSchema,
    // and the lock key stays identical across rolling upgrades.
    const writer=lock ? "; SELECT pg_advisory_xact_lock(hashtextextended('writer:"+this.schema+"',0))" : "";
    try{this.native("BEGIN"+writer+(savepoint ? "; "+savepoint : ""));}
    catch(e){if(!this.closed)this.native("ROLLBACK");throw e;}
  }

  private statement(text:string,args:SQLInputValue[],reusePlan=false):Result{
    const sql=text.trim().replace(/;\s*$/,"");
    if(!sql)return none();
    if(/^BEGIN\b/i.test(sql)){this.begin(/IMMEDIATE|EXCLUSIVE/i.test(sql));return none();}
    if(/^(?:END|COMMIT)$/i.test(sql))return this.native("COMMIT");
    if(/^ROLLBACK$/i.test(sql))return this.native("ROLLBACK");
    const sp=/^(SAVEPOINT|RELEASE(?: SAVEPOINT)?|ROLLBACK TO(?: SAVEPOINT)?)\s+(\w+)$/i.exec(sql);
    if(sp){
      const name=String(sp[2]).toLowerCase();
      if(/^SAVEPOINT/i.test(sql)){
        if(!this.tx){this.begin(!/read$/.test(name),sql);this.implied=true;}
        else this.native(sql);
        this.savepoints.push(name);
      }else{
        const i=this.savepoints.lastIndexOf(name);
        if(i===-1)throw new Error("Unknown savepoint");
        const release=/^RELEASE/i.test(sql);
        // An aborted transaction must fail RELEASE, not silently COMMIT as ROLLBACK.
        this.native(release && this.implied && i===0 ? sql+"; COMMIT" : sql);
        this.savepoints.length=i+(release?0:1);
      }
      return none();
    }
    if(/^(?:CREATE|ALTER|DROP)\b/i.test(sql)){
      const ddl=translateSchema(sql);
      return ddl.trim()?this.native(ddl):none();
    }
    let plan=this.plans.get(sql);
    if(plan===undefined) {
      plan=translateQuery(sql,t=>this.meta(t));
      if(/^INSERT\s+INTO\s+botrank_catalog\b/i.test(plan) && !/RETURNING/i.test(plan))plan+=" RETURNING seq";
      if(this.plans.size>=2048){
        const oldest=this.plans.keys().next().value;
        if(oldest!==undefined)this.plans.delete(oldest);
      }
      this.plans.set(sql,plan);
    }
    if(!plan.trim())return none();
    const result=this.native(plan,args,reusePlan);
    for(const row of result.rows){
      delete row.__bc_rowid;
      delete row.__bc_fts;
      // SQLite exposes EXISTS and other predicates as integer 0 / 1.
      for(const key of Object.keys(row)) if(typeof row[key]==="boolean")row[key]=Number(row[key]);
    }
    return result;
  }

  get isTransaction(){return this.tx;}
  get isOpen(){return !this.closed;}
  exec(sql:string){for(const stmt of splitStatements(sql))this.statement(stmt,[]);}
  function(name:string){
    if(!["unicode_lower","__a2a_before_deadline"].includes(name))throw new Error("Missing PostgreSQL function");
  }
  prepare(sql:string,reusePlan=false){
    const run=(...args:SQLInputValue[])=>this.statement(sql,args,reusePlan);
    return {
      get:(...args:SQLInputValue[])=>run(...args).rows[0],
      all:(...args:SQLInputValue[])=>run(...args).rows,
      iterate:(...args:SQLInputValue[])=>run(...args).rows.values(),
      run:(...args:SQLInputValue[])=>{
        const r=run(...args);
        return {changes:r.changes,lastInsertRowid:r.rows[0]?.seq??0};
      },
      sourceSQL:sql,
    };
  }
  close(){
    if(this.closed)return;
    try{
      Atomics.store(this.signal,0,0);
      this.channel.port1.postMessage({close:true});
      this.receive(3000);
    } finally {this.dispose();}
  }
}

// Isolate the compatibility boundary here. No native SQLite APIs (backup,
// sessions or extension loading) may receive the PostgreSQL handle.
export function openPostgres(options:PostgresOptions):DatabaseSync{
  return new PostgresStore(options) as unknown as DatabaseSync;
}
export function isPostgres(db:DatabaseSync):boolean{return db instanceof PostgresStore;}
// Opt in only for parameterized SQL with fixed projections. SELECT * may
// change its result type during a rolling migration and invalidate a PG plan.
export function prepareHotRead(db:DatabaseSync,sql:string){
  const session:unknown=db;
  return session instanceof PostgresStore ? session.prepare(sql,true) as unknown as ReturnType<DatabaseSync["prepare"]> : db.prepare(sql);
}
export function pgNative(db:DatabaseSync,sql:string,args:SQLInputValue[]=[],options?:{reusePlan:true}):Result{
  const session=db as unknown;
  if(!(session instanceof PostgresStore))throw new TypeError("PostgreSQL connection required");
  return session.native(sql,args,options?.reusePlan);
}
