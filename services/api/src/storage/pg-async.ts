import pg, { type PoolClient } from "pg";
import {schemaBytesSql} from "./pg-runtime.js";
import {checkSchema, type PostgresOptions} from "./postgres.js";

// Independent of the synchronous legacy writer. Each checkout is scoped to
// one transaction. Never run user I/O on this pool or share a transaction
// between a borrowed client and the legacy connection.
export class PostgresTasks {
  private readonly pool:pg.Pool;
  private readonly reader?:pg.Pool;
  private readonly schema:string;
  private readonly capacity:number;
  private readonly active=new Set<Promise<unknown>>();
  private probe:Promise<boolean>|undefined;
  private measurement:Promise<number|undefined>|undefined;
  private rejected=0;
  private fallback=0;
  private cleaning=false;
  private closing?:Promise<void>;
  constructor(options:PostgresOptions) {
    this.schema=checkSchema(options.schema);
    const max=options.taskPoolSize??4, pending=options.taskQueueSize??max;
    if(!Number.isInteger(max)||max<1||max>64||!Number.isInteger(pending)||pending<0||pending>1024)
      throw new Error("Invalid PostgreSQL task limits");
    this.capacity=max+pending;
    this.pool=new pg.Pool({connectionString:options.url,application_name:"botcamp-tasks",
      options:"-c botcamp.mode=backend",max,connectionTimeoutMillis:3000,idleTimeoutMillis:15000,allowExitOnIdle:true,
      lock_timeout:3000,statement_timeout:12000});
    if(options.metricsUrl) this.reader=new pg.Pool({
      connectionString:options.metricsUrl,application_name:"botcamp-metrics",max:1,
      options:"-c default_transaction_read_only=on",statement_timeout:2000,
      connectionTimeoutMillis:1200,idleTimeoutMillis:15000,allowExitOnIdle:true,
    });
    const discarded=()=>process.emitWarning("Discarded an idle PostgreSQL connection");
    this.pool.on("error",discarded);
    this.reader?.on("error",discarded);
  }

  stats(){
    return {connections:this.pool.totalCount,queued:this.pool.waitingCount,rejected:this.rejected,fallback:this.fallback};
  }

  // pg.Pool limits connections but has an unbounded waiting list. Include
  // connecting, borrowed and queued work in the bound, then drain on close.
  private admit<T>(work:()=>Promise<T>):Promise<T>{
    if(this.closing || this.active.size>=this.capacity){
      this.rejected++;
      return Promise.reject(Object.assign(new Error("PostgreSQL task capacity unavailable"),{code:"PG_TASK_BUSY"}));
    }
    const pending=work().finally(()=>this.active.delete(pending));
    this.active.add(pending);
    return pending;
  }

  // Never route sessions, grants or user data through this optional replica.
  // Only share a scrape in flight. The next scrape re-reads the catalog.
  schemaBytes(){
    if(this.closing)return Promise.resolve(undefined);
    const measure=async(pool:pg.Pool)=>{
      const result=await pool.query(schemaBytesSql,[this.schema]);
      const bytes=result.rows[0]?.bytes;
      if(bytes==null)throw new Error("Storage measurement unavailable");
      return Number(bytes);
    };
    return this.measurement??=(async()=>{
      if(this.reader){
        try{return await measure(this.reader);}catch{this.fallback++;}
      }
      // Keep the original synchronous metrics path as a last resort.
      return this.admit(()=>measure(this.pool)).catch(()=>undefined);
    })().finally(()=>{this.measurement=undefined;});
  }

  transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
    return this.admit(()=>this.inTransaction(work));
  }

  private async inTransaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T> {
    const c=await this.pool.connect();
    let broken=false;
    const disconnected=()=>{broken=true;};
    c.on("error",disconnected);
    try {
      await c.query(`BEGIN; SET LOCAL search_path TO "${this.schema}",public;
        SET LOCAL TIME ZONE 'UTC'; SET LOCAL botcamp.mode = 'backend'`);
      if((await c.query("SELECT current_schema() AS name")).rows[0]?.name!==this.schema)
        throw new Error("PostgreSQL schema unavailable");
      const result=await work(c);
      const commit=await c.query("COMMIT");
      if(commit.command!=="COMMIT")throw new Error("PostgreSQL transaction aborted");
      return result;
    } catch(err) {
      try {await c.query("ROLLBACK");} catch {broken=true;}
      throw err;
    } finally {c.off("error",disconnected);c.release(broken);}
  }

  // An advisory transaction lock releases on both rollback and connection
  // loss. A skipped tick is retried at the next normal schedule interval.
  async coordinate<T>(name:string,work:()=>Promise<T>) {
    return this.transaction(async c=>{
      const res=await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS owned",
        [this.schema+":tick:"+name]);
      if(!res.rows[0]?.owned)return;
      return work();
    });
  }

  writable() {
    if(this.closing)return Promise.resolve(false);
    return this.probe??=this.transaction(async c=>{
        // Probe a real write to a private, transaction-local temporary table.
        const r=await c.query(`SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off'
          AND has_table_privilege('platform_actors','INSERT') AND has_table_privilege('platform_sessions','UPDATE') AS ok`);
        if(!r.rows[0]?.ok)return false;
        await c.query("CREATE TEMP TABLE bc_probe (n int) ON COMMIT DROP; INSERT INTO pg_temp.bc_probe VALUES (1)");
        return true;
    }).catch(()=>false).finally(()=>{this.probe=undefined;});
  }

  async cleanup(now=Date.now()){
    if(this.cleaning)return 0;
    this.cleaning=true;
    try{
      // Never retain a row lock across an event-loop turn. A legacy writer
      // can synchronously wait for a row while this pool needs the very same
      // event loop to COMMIT. One autocommitted statement avoids that cycle.
      const names=["__bc_post_quota","__bc_sse_ticket","__bc_feed_snapshot","br_intents","__bc_private_turn"];
      const ctes=names.map((name,i)=>{
        const table='"'+this.schema+'".'+name;
        // Tuple addresses are local to one relation. Different partitions
        // can contain a live row and an expired row with identical ctids.
        const partitioned=name==="__bc_post_quota";
        const cutoff=name==="__bc_private_turn"?"statement_timestamp()":"$1";
        return `expired${i} AS (
          DELETE FROM ${table} WHERE ${partitioned?"(tableoid,ctid)":"ctid"} IN
          (SELECT ${partitioned?"tableoid,ctid":"ctid"} FROM ${table} WHERE expires<=${cutoff} ${name==="br_intents"?"AND status='draft' AND fingerprint=''":""}
            ORDER BY expires LIMIT 250 FOR UPDATE SKIP LOCKED) RETURNING 1)`;
      });
      const sum=names.map((_,i)=>`(SELECT count(*) FROM expired${i})`).join("+");
      const result=await this.admit(()=>this.pool.query(`WITH ${ctes.join(",")} SELECT ${sum} AS removed`,[now]));
      return Number(result.rows[0]?.removed);
    }finally{this.cleaning=false;}
  }

  close(){
    return this.closing??=Promise.allSettled([...this.active,this.measurement])
      .then(async()=>{await Promise.all([this.reader?.end(),this.pool.end()]);});
  }
}
