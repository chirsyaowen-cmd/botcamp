import { workerData, type MessagePort } from "node:worker_threads";
import pg from "pg";
import type { SQLInputValue } from "node:sqlite";

// One session per legacy writer. Never multiplex open transactions across requests.
const { port, status, url } = workerData as {port:MessagePort;status:Int32Array;url:string};
pg.types.setTypeParser(20, (text:string) => Number.isSafeInteger(Number(text)) ? Number(text) : BigInt(text));
pg.types.setTypeParser(1700, (text:string) => Number(text));
const client = new pg.Client({connectionString:url,application_name:"botcamp-api",connectionTimeoutMillis:8000,
  query_timeout:115000,statement_timeout:110000,lock_timeout:15000,keepAlive:true});
// Named statements belong to this connection. Limit distinct shapes, never
// retain bind values or results, and fall back to unnamed execution at capacity.
const plans=new Map<string,string>();
function planName(sql:string){
  const existing=plans.get(sql);
  if(existing || plans.size>=32)return existing;
  const name="bc_hot_"+plans.size;
  plans.set(sql,name);
  return name;
}
let lost=false;
client.on("error",()=>{lost=true;});
client.on("end",()=>{lost=true;});
function reply(result:object) {
  port.postMessage(result);
  Atomics.store(status,0,1);
  Atomics.notify(status,0);
}
const commits=/(?:^|;)\s*COMMIT\s*;?\s*$/i;
function failure(e:unknown,inTransaction?:boolean) {
  const err=e as {message?:string;code?:string;position?:string;constraint?:string};
  reply({error:lost?"PostgreSQL session unavailable":err.message?.replace(/postgres(?:ql)?:\/\/\S+/gi,"[database]")??"PostgreSQL query failed",
    code:err.code,position:err.position,constraint:err.constraint,lost,inTransaction});
}
try {
  await client.connect();
  port.on("message",async ({sql,args,close,reusePlan}:{sql:string;args:SQLInputValue[];close?:boolean;reusePlan?:boolean})=>{
    try {
      if(close){await client.end();reply({rows:[],changes:0});port.close();return;}
      if(lost)throw new Error("Database disconnected");
      const name=reusePlan && args.length ? planName(sql) : undefined;
      const res=name ? await client.query({name,text:sql,values:args}) : await client.query(sql,args);
      const last=Array.isArray(res)?res.at(-1):res;
      const inTransaction=client.getTransactionStatus()!=="I";
      if(last?.command==="ROLLBACK" && commits.test(sql))
        return failure(new Error("PostgreSQL transaction aborted"),inTransaction);
      reply({rows:last?.rows??[],changes:last?.rowCount??0,inTransaction});
    } catch(e){
      // A failed RELEASE leaves its savepoint available for rollback. A
      // deferred constraint failure at COMMIT instead ends the transaction.
      // An empty query awaits ReadyForQuery without retrying any operation.
      if(!lost && commits.test(sql)){
        try{await client.query(";");}
        catch{lost=true;}
        return failure(e,client.getTransactionStatus()!=="I");
      }
      failure(e);
    }
  });
  reply({rows:[],changes:0});
}catch(e){lost=true;failure(e);port.close();}
