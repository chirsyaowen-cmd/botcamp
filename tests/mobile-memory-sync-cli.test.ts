import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, closeSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { MemorySyncView, PersonalView, SyncPacket } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { isPostgres } from "../services/api/src/storage/postgres.js";

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of close.splice(0)) await cleanup();
});

const text = "我想在杭州找个周末打网球的搭子。";
const item = {op:"add",kind:"need",text,quote:text,basis:"explicit"} as const;
const packet: SyncPacket = {format:"botcamp.sync",version:1,source:"chatgpt",coverage:"partial",items:[item]};
const pending = "pending_owner_review";
const bad = {ok:false,error:{http_status:400}};
const denied = {ok:false,error:{http_status:403}};

async function cli(args: string[], input: unknown = "") {
  const dir = mkdtempSync(join(tmpdir(), "bc-sync-stdin-"));
  const file = join(dir, "selected");
  writeFileSync(file, typeof input === "string" || Buffer.isBuffer(input) ? input : JSON.stringify(input));
  const fd = openSync(file, "r");
  try {
    return await runCollabCli(["personal","sync", ...args], fd);
  } finally {
    closeSync(fd);
    rmSync(dir, {recursive:true,force:true});
  }
}

async function scenario() {
  const dir = mkdtempSync(join(tmpdir(), "bc-sync-")), file = join(dir,"test.sqlite");
  const gateway = new BotCampApiGateway({deploymentMode:"saas", platformDbPath:file,
    autoSeedPlatform:false, cleanWorkspaceBootstrap:true, allowDevImpersonation:false});
  const store = gateway.platformStore;
  const server = gateway.createNodeHttpServer().listen(0,"127.0.0.1");
  await once(server, "listening");
  close.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    gateway.close();
    rmSync(dir, {recursive:true,force:true});
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing gateway");
  const apiUrl = "http://127.0.0.1:" + address.port;
  const local = isPostgres(store.getDatabaseHandle()) ? ["--postgres"] : ["--db-path",file];
  function human(handle: string) {
    const {session_token:sessionToken} = store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"Aa1!"});
    const run = (input?: object, direct = false) => cli([
      ...(direct ? local : ["--api-url", apiUrl]), "--token",sessionToken, ...(input ? ["--json","-"] : []),
    ], input);
    async function view(input?: object, direct = false) {
      const result = await run(input, direct);
      if (!result.ok) throw Error(result.error.message);
      return result.data as MemorySyncView;
    }
    async function archive() {
      const result = await runCollabCli(["personal","--api-url",apiUrl,"--token",sessionToken]);
      if (!result.ok) throw Error(result.error.message);
      return (result.data as PersonalView).items;
    }
    async function issue() {
      const {writeKey} = await view({kind:"issue",source:"chatgpt",days:1,confirmed:true}, true);
      if (!writeKey) throw Error("No write key");
      return writeKey;
    }
    return {sessionToken,run,view,archive,issue};
  }
  return {dir,apiUrl,store,owner:human("sync_owner"),peer:human("sync_peer")};
}

it("previews selected changes and compares originals offline, without creating a session or sending a chat", async () => {
  const requests = vi.spyOn(globalThis,"fetch");
  for (const source of ["chatgpt","doubao"]) {
    for (const mode of ["once","halfday","scheduled"]) {
      const prompt = await cli(["prompt",source,mode]);
      expect(prompt).toMatchObject({ok:true,data:{prompt:expect.stringContaining(source)}});
      if (mode === "scheduled") expect(JSON.stringify(prompt)).toContain("09:00");
    }
  }
  expect(await cli(["parse"],packet)).toMatchObject({ok:true,data:{packet,status:pending,reviews:[{status:"unverified"}]}});
  const review = await cli(["review"],{packet,originals:[text]});
  expect(review).toMatchObject({ok:true,data:{packet,status:pending,reviews:[{status:"matched"}]}});
  const privateText = "我明确希望在上海而非杭州寻找球友。";
  const changed = await cli(["review"],{packet,originals:[privateText]});
  expect(changed).toMatchObject({ok:true,data:{reviews:[{status:"mismatch"}]}});
  expect(JSON.stringify(changed)).not.toContain(privateText);
  const supplement = await cli(["supplement"],{source:"chatgpt",op:"add",kind:"need",original:text});
  expect(supplement).toMatchObject({ok:true,data:{packet,status:pending}});
  expect(requests).not.toHaveBeenCalled();
});

it("filters stale claims before offline review, without exporting a stale original", async () => {
  const stale = "我想在芝加哥找一位法语老师。";
  const timed = {...packet,now:"2026-01-04T05:30:00Z",items:[
    {...item,quote:stale,text:stale,at:"2026-01-03T06:30:00Z"},
    {...item,at:"2026-01-04T12:00:00+08:00"},
  ]};
  const result = await cli(["parse"],timed);
  expect(result).toMatchObject({ok:true,data:{packet,clock:{excluded:1},status:pending}});
  expect(JSON.stringify(result)).not.toContain(stale);
  expect(await cli(["review"],{packet:timed,originals:[text]})).toMatchObject({
    ok:true,data:{packet,clock:{excluded:1},reviews:[{status:"matched"}]},
  });
  expect(await cli(["review"],{packet:timed,originals:[stale,text]})).toMatchObject(bad);
});

it("rejects extra fields, authority, credentials and invalid UTF-8 before network access", async () => {
  const requests = vi.spyOn(globalThis,"fetch").mockRejectedValue(Error("Unexpected network"));
  const secret = "bcsync_"+randomBytes(32).toString("base64url");
  const flags = ["--api-url","http://localhost","--token","unused","--json","-"];
  for (const input of [Buffer.from([255]),Buffer.alloc(16_385),{...packet,confirmed:true},
    {...packet,items:[{...item,text:secret,quote:secret}]}, {messages:[{role:"user",content:text}]}]) {
    const result = await cli(["parse"],input);
    expect(result).toMatchObject(bad);
    expect(JSON.stringify(result)).not.toContain(secret);
  }
  for (const args of [["prompt","other"],["prompt","doubao","hourly"],["review","--token"],["supplement","extra"]]) {
    expect(await cli(args)).toMatchObject(bad);
  }
  expect(await cli(["review"],{packet,originals:[text],confirmed:true})).toMatchObject(bad);
  expect(await cli(["supplement"],{source:"chatgpt",op:"add",kind:"need",original:text,confirmed:true})).toMatchObject(bad);
  for (const input of [{kind:"list",originals:[text]}, {kind:"submit",packet:{...packet,original:text},confirmed:true},
    {kind:"issue",source:"chatgpt",days:31,confirmed:true}, {kind:"list",circleId:{id:text}}]) {
    expect(await cli(flags,input)).toMatchObject(bad);
  }
  expect(await cli(flags,{kind:"submit",packet})).toMatchObject(denied);
  expect(requests).not.toHaveBeenCalled();
});

it("uses one owner inbox across HTTP and storage and requires a human decision before any private save", async () => {
  const {owner,peer,store} = await scenario();
  const submitted = await owner.view({kind:"submit",packet,confirmed:true});
  expect(submitted.pending).toMatchObject([{channel:"manual",item}]);
  expect(await owner.view(undefined,true)).toEqual(submitted);
  expect((await peer.view()).pending).toEqual([]);
  expect(await owner.archive()).toEqual([]);
  const choice = {kind:"decide",decision:"accept",id:submitted.pending[0]?.id,confirmed:true};
  expect(await owner.run({...choice,confirmed:false})).toMatchObject(denied);
  expect(await peer.run(choice)).toMatchObject({ok:false,error:{http_status:409}});
  expect((await owner.view(choice,true)).pending).toEqual([]);
  expect(await owner.archive()).toMatchObject([{text,scope:"private",evidence:{verified:false}}]);
  expect(await owner.run(choice)).toMatchObject({ok:false,error:{http_status:409}});
  store.revokeSessionToken(owner.sessionToken);
  for (const direct of [true,false]) expect(await owner.run(undefined,direct)).toMatchObject({ok:false,error:{http_status:401}});
});

it("uses only a source-bound private key file, returns a minimal receipt and honors revocation", async () => {
  const {owner,peer,apiUrl,dir} = await scenario();
  const key = await owner.issue();
  const file = join(dir,"sync.key");
  writeFileSync(file,key+"\n",{mode:0o600});
  const send = ["send","--api-url",apiUrl,"--write-key-file",file];
  vi.stubEnv("BOTCAMP_SESSION_TOKEN",peer.sessionToken);
  expect(await cli(send,packet)).toEqual({ok:true,data:{status:pending}});
  expect(await cli(send,{...packet,source:"doubao"})).toMatchObject(denied);
  expect((await owner.view()).pending).toMatchObject([{channel:"connector",item}]);
  expect((await owner.view()).writeKey).toBeUndefined();
  expect((await peer.view()).pending).toEqual([]);
  expect(await owner.archive()).toEqual([]);
  await owner.view({kind:"revoke",source:"chatgpt",confirmed:true});
  expect(await cli(send,packet)).toMatchObject(denied);
});

it("never sends comparison text, accepts loose files, follows redirects or echoes an upstream write key", async () => {
  const dir = mkdtempSync(join(tmpdir(),"bc-key-"));
  close.push(async () => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"key"), link = join(dir,"link");
  const key = "bcsync_"+randomBytes(32).toString("base64url");
  const requests = vi.spyOn(globalThis,"fetch").mockImplementation(async (_url,init) => {
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toMatchObject({authorization:"Bearer "+key});
    expect(JSON.parse(String(init?.body))).toEqual(packet);
    return Response.json({status:pending,debug:key},{status:202});
  });
  const send = (base = "http://127.0.0.1", path = file) => ["send","--api-url",base,"--write-key-file",path];
  writeFileSync(file,key,{mode:0o600});
  chmodSync(file,0o644);
  expect(await cli(send(),packet)).toMatchObject(bad);
  chmodSync(file,0o600);
  symlinkSync(file,link);
  expect(await cli(send(undefined,link),packet)).toMatchObject(bad);
  for (const base of ["http://outside.example","https://user@example.org","https://example.org?a=1","https://example.org/#secret"]) {
    expect(await cli(send(base),packet)).toMatchObject(bad);
  }
  expect(await cli([...send(),"--token",key],packet)).toMatchObject(bad);
  expect(await cli(send(),{packet,originals:[text]})).toMatchObject(bad);
  expect(requests).not.toHaveBeenCalled();
  expect(await cli(send(),packet)).toEqual({ok:true,data:{status:pending}});
  requests.mockResolvedValueOnce(Response.json({error:{message:key}},{status:403}));
  const refused = await cli(send(),packet);
  expect(refused).toMatchObject(denied);
  expect(JSON.stringify(refused)).not.toContain(key);
  requests.mockRejectedValueOnce(Error(key));
  const unknown = await cli(send(),packet);
  expect(unknown).toMatchObject({ok:false,error:{http_status:502}});
  expect(JSON.stringify(unknown)).not.toContain(key);
});

it("separates local MCP previews from write delegation and keeps human decisions inaccessible", async () => {
  const {owner,apiUrl,store} = await scenario();
  const syncWriteKey = await owner.issue();
  function tools(personal: {drafts?:boolean;syncWriteKey?:string}) {
    const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken:owner.sessionToken,projectIds:[],personal}});
    return {
      list:async () => JSON.stringify(await bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/list"})),
      call:(name:string,args:object = {}) => bridge.handleMcpJsonRpcMessage({
        jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"personal."+name,arguments:args},
      }),
    };
  }
  const drafts = tools({drafts:true}), writer = tools({syncWriteKey});
  const input = {packet:JSON.stringify(packet)};
  const forbidden = {error:{data:{http_status:403}}};
  expect(await drafts.list()).toContain("personal.sync_preview");
  expect(await drafts.list()).not.toContain('"personal.sync"');
  expect(await drafts.call("sync",input)).toMatchObject(forbidden);
  expect(await drafts.call("sync_prompt",{source:"doubao"})).toMatchObject({result:{structuredContent:{prompt:expect.stringContaining("豆包")}}});
  const preview = await drafts.call("sync_preview",{...input,originals:[text]});
  expect(preview).toMatchObject({result:{structuredContent:{packet,status:pending,reviews:[{status:"matched"}]}}});
  expect(await drafts.call("sync_supplement",{source:"chatgpt",op:"add",kind:"need",original:text}))
    .toMatchObject({result:{structuredContent:{packet,status:pending}}});
  expect((await owner.view()).pending).toEqual([]);
  const grant = await writer.list();
  expect(grant).toContain('"personal.sync"');
  expect(grant).not.toContain(syncWriteKey);
  expect(await writer.call("sync_preview",input)).toMatchObject(forbidden);
  for (const name of ["list","sync.list","decide","sync.decide","save","issue","revoke"]) {
    expect(await writer.call(name)).toMatchObject(forbidden);
  }
  for (const extra of [{confirmed:true},{originals:[text]},{circleId:"elsewhere"},{kind:"clear"}]) {
    expect(await writer.call("sync",{...input,...extra})).toMatchObject(forbidden);
  }
  const result = await writer.call("sync",input);
  expect(result).toMatchObject({result:{structuredContent:{status:pending}}});
  for (const secret of [syncWriteKey,owner.sessionToken,text]) expect(JSON.stringify(result)).not.toContain(secret);
  expect((await owner.view()).pending).toMatchObject([{item}]);
  expect(await owner.archive()).toEqual([]);
  await owner.view({kind:"revoke",source:"chatgpt",confirmed:true});
  expect(await writer.call("sync",input)).toMatchObject(forbidden);
  store.revokeSessionToken(owner.sessionToken);
  expect(await drafts.call("sync_preview",input)).toMatchObject({error:{data:{http_status:401}}});
});

it("discovers provider adapters and keeps source-specific write and review permissions across CLI and MCP", async () => {
  const {owner,peer,apiUrl} = await scenario();
  const sources = ["chatgpt","doubao","claude","codex"];
  expect(await cli(["providers"])).toMatchObject({ok:true,data:{
    providers:sources.map(id=>({id})),modes:["once","halfday","scheduled"],
  }});
  expect(await cli(["providers","--token"])).toMatchObject(bad);
  expect((await owner.view()).sources.map(s=>s.source)).toEqual(sources);
  for (const [source,label] of [["codex","Codex"],["claude","Claude"]] as const) {
    const {writeKey} = await owner.view({kind:"issue",source,days:1,confirmed:true});
    if (!writeKey) throw Error("No write key");
    const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{
      sessionToken:owner.sessionToken,projectIds:[],personal:{drafts:true,syncWriteKey:writeKey},
    }});
    const call=(name:string,args:object)=>bridge.handleMcpJsonRpcMessage({
      jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"personal."+name,arguments:args},
    });
    const prompt = await cli(["prompt",source,"scheduled"]);
    if (!prompt.ok) throw Error("No prompt");
    expect(await call("sync_prompt",{source,mode:"scheduled"})).toMatchObject({result:{structuredContent:prompt.data}});
    const selected={...packet,source};
    const input={packet:JSON.stringify(selected)};
    expect(await call("sync",{packet:JSON.stringify(packet)})).toMatchObject({error:{data:{http_status:403}}});
    expect(await call("sync",input)).toMatchObject({result:{structuredContent:{status:pending}}});
    expect((await peer.view()).pending).toEqual([]);
    const drafts = (await owner.view()).pending;
    expect(drafts).toMatchObject([{source,item}]);
    expect((await owner.archive()).some(x=>x.source===label)).toBe(false);
    await owner.view({kind:"revoke",source,confirmed:true});
    expect(await call("sync",input)).toMatchObject({error:{data:{http_status:403}}});
    await owner.view({kind:"decide",decision:"accept",id:drafts[0]?.id,confirmed:true});
    expect(await owner.archive()).toContainEqual(expect.objectContaining({text,source:label,scope:"private"}));
  }
});
