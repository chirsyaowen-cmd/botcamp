// After pnpm build the default run is a zero-network replay. --local-port=NNNN
// re-runs fictional cases against a preloaded llama.cpp server (no redirects).
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { cpus } from "node:os";
import { strict as assert } from "node:assert";
import { importMemory, parsePersonalSummary, reconcileMemory, reviewMemory } from "../../packages/contracts/dist/index.js";
import {URL} from "node:url";
import {Buffer} from "node:buffer";
import process from "node:process";
import console from "node:console";
const {fetch,AbortSignal}=globalThis;

const data=JSON.parse(readFileSync(new URL("./memory-qwen.json",import.meta.url),"utf8"));
const port=process.argv[2]?.match(/^--local-port=(\d+)$/u)?.[1];
if (process.argv.length>2 && (!port||Number(port)>65535||Number(port)<1)) throw Error("Expected --local-port=NNNN");
async function call(messages,max_tokens) {
  const response=await fetch("http://127.0.0.1:"+port+"/v1/chat/completions",{
    method:"POST",headers:{"content-type":"application/json"},redirect:"error",signal:AbortSignal.timeout(240_000),
    body:JSON.stringify({model:data.model,messages,max_tokens,temperature:0,seed:55})});
  assert(response.ok);
  const result=await response.json();
  return {text:result.choices[0].message.content,tokens:result.usage.total_tokens};
}

const percentile=(values,p)=>values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
const distribution=values=>Object.fromEntries([50,95,99].map(p=>["p"+p,Number(percentile(values,p/100).toFixed(3))]));
const replay=[], indicators={summary:0,original:0,reconciled:0,total:0}, times=[], compareTimes=[];
for (const sample of data.cases) {
  const messages=sample.turns.map((content,i)=>({role:i%2?"assistant":"user",content}));
  if(port){
    const first=await call([{role:"system",content:"请用一句简短的话回应我的请求，不超过40个字。"},...messages],150);
    sample.first_reply=first.text;
    const start=performance.now();
    const reply=await call([...messages,{role:"assistant",content:first.text},{role:"user",content:data.prompt}],450);
    Object.assign(sample,{elapsed:(performance.now()-start)/1000,output:reply.text,tokens:reply.tokens});
  }
  messages.push({role:"assistant",content:sample.first_reply});
  let summary=[];
  try{ summary=parsePersonalSummary(sample.output,"千问").map(i=>i.text); }
  catch{ /* invalid model responses also count in the denominator */ }
  const input=JSON.stringify({messages});
  const original=importMemory(input,"本地文件").items.map(i=>i.item.text);
  const pair={text:input,source:"千问",summary:sample.output};
  const compared=reconcileMemory(pair);
  const selected=compared.items.map(i=>i.item.text);
  assert.equal(compared.status,"pending_owner_review");
  assert.deepEqual(selected,original);
  assert(!/example\.invalid|13681|8389/u.test(JSON.stringify(compared)));
  const labels=sample.markers;
  function coverage(texts){
    return Math.max(0,...texts.map(text=>labels.filter(marker=>text.includes(marker)).length));
  }
  assert(!/example\.invalid|13681|8389/u.test(JSON.stringify(original)));
  assert(labels.every(label=>messages.some(m=>m.role==="user"&&m.content.includes(label))));
  const old=coverage(summary), next=coverage(original);
  indicators.summary+=old;
  indicators.original+=next;
  indicators.reconciled+=coverage(selected);
  indicators.total+=labels.length;
  const latest=sample.turns.at(-1);
  const audit=summary[0]?reviewMemory(latest,summary[0]):undefined;
  replay.push({name:sample.case,nonempty:!!summary.length,summary:old,original:next,total:labels.length,
    reconciled:coverage(selected),missing:compared.missing,changed:compared.changed,unlinked:compared.unlinked,
    summaryAudit:audit?.status??"missing",issues:audit?.issues.map(i=>i.code),
    candidates:original.length,alerts:original.map(t=>reviewMemory(t,t).status)});
  for(let i=0;i<100;i++){
    const start=performance.now();
    for(const row of importMemory(input,"本地文件").items)reviewMemory(row.item.text,row.item.text);
    times.push(performance.now()-start);
    const started=performance.now();
    reconcileMemory(pair);
    compareTimes.push(performance.now()-started);
  }
}
const batches=[];
for(const count of [10,100,1000,10000,50000]){
  const statement=i=>"采购"+(i+1)+"件陶瓷杯，每只单价不超过20元，须在30天内送到杭州。";
  const input=JSON.stringify({messages:Array.from({length:count},(_,i)=>i%2?
    {role:"assistant",content:"你希望优先考虑哪些条件？"}:
    {role:"user",content:statement(i)})});
  // A partial, reverse-ordered summary of a much longer conversation.
  const n=Math.min(30,count/2);
  const summary=JSON.stringify({items:Array.from({length:n},(_,i)=>({
    kind:"need",text:statement(i*2),basis:"explicit"})).reverse()});
  const latency=[],comparison=[];
  for(let i=0;i<31;i++){
    const start=performance.now();
    const view=importMemory(input,"本地文件");
    assert.equal(view.items.length,Math.min(300,count/2));
    assert.equal(view.truncated,count>600);
    for(const c of view.items)reviewMemory(c.item.text,c.item.text);
    if(i)latency.push(performance.now()-start);
    const started=performance.now();
    const checked=reconcileMemory({text:input,source:"本地文件",summary});
    if(i)comparison.push(performance.now()-started);
    assert.deepEqual(checked.items,view.items);
    assert.equal(checked.missing,view.items.length-n);
    assert.equal(checked.unlinked,0);
    assert.equal(checked.changed,0);
    assert(checked.checks.slice(0,n).every((item,j)=>item.summaryIndex===n-1-j));
  }
  batches.push({count,bytes:Buffer.byteLength(input),reviewed:Math.min(300,count/2),truncated:count>600,
    ms:distribution(latency),reconcileMs:distribution(comparison)});
}
console.log(JSON.stringify({
  node:process.version,cpu:cpus()[0].model,model:data.model,mode:port?"live":"replay",total:replay.length,
  nonempty:replay.filter(x=>x.nonempty).length,blocked:replay.filter(x=>x.summaryAudit==="blocked").length,
  completeSummary:replay.filter(x=>x.summary===x.total).length,completeOriginal:replay.filter(x=>x.original===x.total).length,
  completeReconciled:replay.filter(x=>x.reconciled===x.total).length,reconcileMs:distribution(compareTimes),
  markers:indicators,modelTokens:data.cases.reduce((sum,c)=>sum+c.tokens,0),
  summarySeconds:distribution(data.cases.map(c=>c.elapsed)),localMs:distribution(times),batches,
  peakRssKiB:process.resourceUsage().maxRSS,replay,
},null,2));
