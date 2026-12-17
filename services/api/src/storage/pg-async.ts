import pg, { type PoolClient } from "pg";
import {checkSchema, type PostgresOptions} from "./postgres.js";

// Independent of the synchronous legacy writer. Each checkout is scoped to
// one transaction. Never run user I/O on this pool or share a transaction
// between a borrowed client and the legacy connection.
export class PostgresTasks {
  private readonly pool:pg.Pool;
  private readonly schema:string;
  private cleaning=false;
  private closing?:Promise<void>;
  constructor(options:PostgresOptions) {
    this.schema=checkSchema(options.schema);
    this.pool=new pg.Pool({connectionString:options.url,application_name:"botcamp-tasks",
      options:"-c botcamp.mode=backend",max:4,connectionTimeoutMillis:3000,idleTimeoutMillis:15000,allowExitOnIdle:true,
      lock_timeout:3000,statement_timeout:12000});
    this.pool.on("error",()=>process.emitWarning("Discarded an idle PostgreSQL connection"));
  }

  async transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T> {
    const c=await this.pool.connect();
    let broken=false;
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
    } finally { c.release(broken); }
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

  async writable() {
    try {
      return await this.transaction(async c=>{
        // Probe a real write to a private, transaction-local temporary table.
        const r=await c.query(`SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off'
          AND has_table_privilege('platform_actors','INSERT') AND has_table_privilege('platform_sessions','UPDATE') AS ok`);
        if(!r.rows[0]?.ok)return false;
        await c.query("CREATE TEMP TABLE bc_probe (n int) ON COMMIT DROP; INSERT INTO pg_temp.bc_probe VALUES (1)");
        return true;
      });
    }catch{return false;}
  }

  async cleanup(now=Date.now()){
    if(this.cleaning)return 0;
    this.cleaning=true;
    try{
      // Never retain a row lock across an event-loop turn. A legacy writer
      // can synchronously wait for a row while this pool needs the very same
      // event loop to COMMIT. One autocommitted statement avoids that cycle.
      const names=["__bc_post_quota","__bc_sse_ticket","__bc_feed_snapshot","br_intents"];
      const ctes=names.map((name,i)=>{
        const table='"'+this.schema+'".'+name;
        return `expired${i} AS (
          DELETE FROM ${table} WHERE ctid IN
          (SELECT ctid FROM ${table} WHERE expires<=$1 ${name==="br_intents"?"AND status='draft' AND fingerprint=''":""}
            ORDER BY expires LIMIT 250 FOR UPDATE SKIP LOCKED) RETURNING 1)`;
      });
      const sum=names.map((_,i)=>`(SELECT count(*) FROM expired${i})`).join("+");
      const result=await this.pool.query(`WITH ${ctes.join(",")} SELECT ${sum} AS removed`,[now]);
      return Number(result.rows[0]?.removed);
    }finally{this.cleaning=false;}
  }

  close(){return this.closing??=this.pool.end();}
}
