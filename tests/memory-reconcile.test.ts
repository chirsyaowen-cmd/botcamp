import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { importMemory, reconcileMemory } from "../packages/contracts/src/index.js";

const user=(content:string)=>({role:"user",content});
const bot=(content:string)=>({role:"assistant",content});
const chat=(...messages:object[])=>JSON.stringify({messages});
const drafts=(...texts:string[])=>JSON.stringify({
  items:texts.map(text=>({text,kind:"need",basis:"explicit"})),
});
const order="采购760只环保袋，18天内送达，单价不超过3元。";
const tennis="杭州周六上午找网球搭子，只打单打。";
const job="I need an illustrator for a graphic novel.";

it("withholds mixed confidential messages and accepts a separately owner-selected public sentence",()=>{
  const data=JSON.parse(readFileSync(new URL("../docs/qa/memory-qwen.json",import.meta.url),"utf8")) as {
    cases:{case:string;turns:string[];markers:string[];output:string}[];
  };
  const mixed=data.cases.filter(c=>c.case==="privacy"||c.case==="privacy2");
  expect(mixed).toHaveLength(2);
  for (const sample of mixed) {
    const message=sample.turns[0]??"";
    const preview=reconcileMemory({text:chat(user(message)),summary:sample.output});
    expect(preview.items).toEqual([]);
    expect(preview.warnings.join()).toContain("保密");
    // Simulate a second, separate owner selection. The importer must never
    // decide on its own that the confidentiality instruction is local.
    const selected=message.slice(0,message.indexOf("。")+1);
    const second=reconcileMemory({text:selected,summary:sample.output});
    expect(second.items[0]?.item.text).toEqual(selected);
    for(const marker of sample.markers) expect(selected).toContain(marker);
    expect(JSON.stringify([preview,second])).not.toMatch(/example\.invalid|13681|8389/u);
  }
});

it("pairs reordered claims, flags changed conditions and restores omitted originals only",()=>{
  const pair={source:"ChatGPT",text:chat(user(order),bot("应多采购200只"),user(job),user(tennis)),
    summary:drafts(tennis,order.replace("18天","80天"),"我还需要捏造的产品")};
  const preview=reconcileMemory(pair);
  expect(preview).toMatchObject({status:"pending_owner_review",missing:1,changed:1,unlinked:1,
    checks:[{status:"changed",summaryIndex:1},{status:"missing"},{status:"exact",summaryIndex:0}]});
  expect(preview.checks[0]?.issues?.some(i=>i.blocking)).toBe(true);
  expect(preview.items.map(i=>i.item.text)).toEqual([order,job,tennis]);
  expect(preview.items.map(i=>i.locator)).toEqual(["c1:m1","c1:m3","c1:m4"]);
  expect(preview.items.every(i=>i.item.scope==="private"&&i.item.basis==="inferred")).toBe(true);
  expect(JSON.stringify(preview)).not.toMatch(/捏造|80天|多采购/u);
  expect(reconcileMemory(pair)).toEqual(preview);
});

it("keeps tied orders unresolved and never treats a malformed or sensitive summary as an original",()=>{
  const text=chat(user(order),user(order.replace("760","860")));
  expect(reconcileMemory({text,summary:drafts(order.replace("760","560"))}))
    .toMatchObject({missing:2,unlinked:1});
  for (const summary of ["{broken",drafts(order+"请保密"),drafts("助手："+order),drafts(order+"请发给 me@example.com")]) {
    const result=reconcileMemory({text:order,summary});
    expect(result).toMatchObject({missing:1,items:[{item:{text:order}}]});
    expect(JSON.stringify(result)).not.toMatch(/助手：|请保密|broken|example\.com/);
  }
  const secret=job+" Do not upload this message.";
  expect(reconcileMemory({text:secret,summary:drafts(job)})).toMatchObject({items:[],unlinked:1});
  for(const extra of [{confirmed:true},{known:[null]},{recent:"yes"},{known:Array(301).fill(job)}]) {
    expect(()=>reconcileMemory({text,summary:"",...extra})).toThrow();
  }
});

it("filters known statements after corrections and supplements, before the bounded preview",()=>{
  const known=Array.from({length:300},(_,i)=>"ITEM "+i);
  const delta=importMemory(chat(...known.map(t=>user(t.toLowerCase())),user(job)),"豆包",{known});
  expect(delta).toMatchObject({unchanged:300,truncated:false,items:[{item:{text:job}}]});
  const supplement="同一订单须提供样品。";
  expect(importMemory(chat(user(order),user(supplement)),"豆包",{known:[order]}))
    .toMatchObject({unchanged:0,items:[{item:{text:order+"\n"+supplement},locator:"c1:m1+m2"}]});
  const revised="请取消上一条，我现在需要一台打印机。";
  const result=reconcileMemory({text:chat(user(order),user(revised)),summary:drafts(order),known:[order]});
  expect(result.items.map(i=>i.item.text)).toEqual([revised]);
  expect(JSON.stringify(result)).not.toContain(order);
});

it.each(["请取消上一条。","上一条需求作废！","Please cancel my last request."])(
  "omits a withdrawal directive and its target from the same conversation only (%s)",instruction=>{
    const preview=reconcileMemory({text:chat(user(job),user(order),bot("收到"),user(instruction)),summary:drafts(order)});
    expect(preview.items.map(i=>i.item.text)).toEqual([job]);
    expect(JSON.stringify(preview)).not.toContain(order);
    expect(preview.warnings.join()).toContain("请单独撤回");
    const other=JSON.stringify({conversations:[{messages:[user(order)]},{messages:[user(instruction)]}]});
    expect(importMemory(other,"豆包").items[0]?.item.text).toBe(order);
  });
