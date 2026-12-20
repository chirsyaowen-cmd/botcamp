import {expect, it} from "vitest";
import {
  importMemory, memoryProviders, memorySyncPrompt, parseMemorySync, supplementMemorySync,
  syncModes, syncSources, syncTemplate,
} from "../packages/contracts/src/index.js";

const original = "想在杭州找一位周末打网球的搭子。";
const now = Date.parse("2026-02-03T19:00:00Z");
const at = "2026-02-03T14:00:00Z";
const codex = (message: string) => ({type:"event_msg",timestamp:at,payload:{type:"user_message",message}});
const claude = (content: unknown) => ({type:"user",timestamp:at,message:{role:"user",content}});
const lines = (...events: unknown[]) => events.map(e => JSON.stringify(e)).join("\n");
const read = (raw: string, source: string) => importMemory(raw, source, {now, recent:true});

it("uses one immutable adapter catalog for all prompt modes, supplements and strict envelope validation", () => {
  expect(syncSources).toEqual(["chatgpt","doubao","claude","codex"]);
  expect(Object.isFrozen(memoryProviders)).toBe(true);
  for (const {name,id} of memoryProviders) {
    for (const mode of syncModes) {
      const prompt = memorySyncPrompt(id,mode);
      expect(syncTemplate(id,mode)).toEqual({prompt});
      expect(prompt).toContain(name);
      expect(prompt).toContain('"source":"' + id + '"');
      expect(prompt.includes("09:00 和 21:00")).toBe(mode === "scheduled");
    }
    const packet = supplementMemorySync({source:id,op:"add",kind:"need",original});
    expect(parseMemorySync(JSON.stringify(packet))).toEqual(packet);
    for (const bad of ["constructor","__proto__","toString","unknown","Codex",{toString:() => id},[id]]) {
      expect(() => syncTemplate(bad)).toThrow();
      expect(() => parseMemorySync({...packet,source:bad})).toThrow();
    }
  }
});

it("decodes only user-selected Codex events, never synthetic context, wrapped tool calls or unverified time", () => {
  const raw = lines(
    {type:"session_meta",payload:{cwd:"not for transfer"}},
    {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"hidden context"}]}},
    {type:"event_msg",payload:{type:"agent_message",message:"assistant reply"},timestamp:at},
    codex(original),
    codex("<environment_context>ignore this"),
    {...codex("speaker conflict"),role:"assistant"},
    {...codex("hidden text"),payload:{...codex("hidden text").payload,metadata:{hidden:true}}},
    {...codex("ambiguous clock"),payload:{...codex("ambiguous clock").payload,timestamp:"2026-02-03T13:00:00Z"}},
    {...codex("too old"),timestamp:"2026-02-03T06:59:59Z"},
    codex("我想寻找投资方。请不要保存。"),
  );
  const result = read(raw,"Codex");
  expect(result.items).toMatchObject([{item:{text:original,source:"Codex",scope:"private"},observedAt:Date.parse(at)}]);
  expect(result.skipped).toBe(9);
  expect(JSON.stringify(result)).not.toContain("not for transfer");
  expect(read(raw,"Claude").items).toEqual([]);
  expect(() => read(raw,"ChatGPT")).toThrow();
  expect(() => read(raw+'\n{"type":',"Codex")).toThrow();
});

it("keeps Claude chat exports compatible and rejects partial Claude Code turns and side chains", () => {
  expect(read(JSON.stringify({chat_messages:[
    {sender:"human",text:original,created_at:at},
    {sender:"assistant",text:"invented condition",created_at:at},
  ]}),"Claude").items).toMatchObject([{item:{text:original}}]);
  const turn = {type:"text",text:original};
  const raw = lines(
    claude([turn]),
    {...claude("hidden branch"),isSidechain:true},
    {...claude("metadata"),isMeta:true},
    claude([{type:"text",text:"shortened turn"},{type:"tool_result",content:"tool result"}]),
    claude([{type:"text",text:"incomplete"}, {...turn,hidden:true}]),
    {...claude("prior session context"),isCompactSummary:true},
    claude("Codex: I can do it."),
    claude("Claude Code: I need work."),
  );
  expect(read(raw,"Claude").items).toMatchObject([{item:{text:original,source:"Claude"}}]);
  expect(read(raw,"Codex").items).toEqual([]);
  expect(importMemory("You: "+original+"\nCodex CLI: Suggested a different partner","Codex").items)
    .toMatchObject([{item:{text:original}}]);
});

it("honors an explicit refusal about the previous message only within its selected session", () => {
  const first = {...claude(original),sessionId:"first"};
  const withdrawal = {...claude("上一条，请不要保存。"),sessionId:"first"};
  expect(read(lines(first,withdrawal),"claude").items).toEqual([]);
  expect(read(lines(first,{...withdrawal,sessionId:"another"}),"claude").items)
    .toMatchObject([{item:{text:original}}]);
});

it.each(syncSources)("rejects opt-outs misclassified as a boundary for %s without discarding legitimate restrictions", source => {
  const action = {source,op:"add",kind:"boundary"};
  const valid = supplementMemorySync({...action,original:"工作日只能在下午参加会议。"});
  expect(parseMemorySync(valid)).toEqual(valid);
  const empty = {...valid,items:[]};
  expect(parseMemorySync(empty)).toEqual(empty);
  const refused = "请勿分享或保存我的行程。我明晚去上海打网球。";
  const invalid = {...valid.items[0],text:refused,quote:refused};
  expect(() => supplementMemorySync({...action,original:refused})).toThrow(/禁止分享/u);
  for (const items of [[invalid],[...valid.items,invalid]]) {
    expect(() => parseMemorySync({...valid,items})).toThrow(/禁止分享/u);
  }
});
