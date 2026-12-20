import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import {
  circleMatchPresets, memoryImportMaxBytes, type PersonalEntry, type PersonalView, type V55Home,
} from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { isPostgres } from "../services/api/src/storage/postgres.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const text = "杭州周六上午想找网球搭子，只打单打";
const entry: PersonalEntry = { text, source:"助手甲", kind:"need", basis:"explicit", days:5, scope:"private" };
const archive = JSON.stringify({messages:[
  {role:"user", content:text}, {role:"assistant", content:"不要将这条模型输出当作本人原话"},
]});
const pending = "pending_owner_review";
function timestampedChat() {
  const now = Date.now();
  return JSON.stringify({messages:[
    {role:"user", content:text, timestamp:now - 60_000},
    {role:"user", content:"我想找一名英语翻译", timestamp:now - 13 * 3_600_000},
    {role:"user", content:"这条需求没有日期"},
  ]});
}

async function cli(args: string[], stdin: string | Buffer) {
  const dir = mkdtempSync(join(tmpdir(), "bc-memory-stdin-"));
  const file = join(dir, "input");
  writeFileSync(file, stdin);
  const fd = openSync(file, "r");
  try {
    return await runCollabCli(["personal", ...args], fd);
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive:true, force:true });
  }
}

async function scenario() {
  const root = mkdtempSync(join(tmpdir(), "bc-memory-cli-")), path = join(root, "test.sqlite");
  const gateway = new BotCampApiGateway({ deploymentMode:"saas", platformDbPath:path,
    autoSeedPlatform:false, cleanWorkspaceBootstrap:true, allowDevImpersonation:false });
  const store = gateway.platformStore;
  const server = gateway.createNodeHttpServer().listen(0, "127.0.0.1");
  await once(server,"listening");
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    gateway.close();
    rmSync(root, {recursive:true, force:true});
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing test gateway");
  const apiUrl = "http://127.0.0.1:" + address.port;
  const local = isPostgres(store.getDatabaseHandle()) ? ["--postgres"] : ["--db-path", path];
  function human(handle: string) {
    const { actor, session_token:token } = store.registerHumanAccount({
      handle, display_name:handle, password:randomUUID()+"Ax1!",
    });
    const run = (action: object, direct = false, transfer = false) => cli([
      ...(transfer ? ["export"] : []), ...(direct ? local : ["--api-url", apiUrl]),
      "--token", token, "--json", "-",
    ], JSON.stringify(action));
    return { id:actor.actor_id, token, handle, run, export:(selection: object, direct = false) => run(selection, direct, true) };
  }
  return { store, apiUrl, owner:human("archive_owner"), other:human("archive_peer") };
}

function first(result: Awaited<ReturnType<typeof cli>>) {
  if (!result.ok) throw Error(JSON.stringify(result.error));
  const item = (result.data as PersonalView).items[0];
  if (!item) throw Error("Missing saved memory");
  return { id:item.id, version:item.version };
}

it("previews only user excerpts and checks the source independently of credentials or network", async () => {
  const requests = vi.spyOn(globalThis, "fetch");
  const draft = await cli(["import", "豆包"], archive);
  expect(draft).toMatchObject({ok:true, data:{status:pending,
    items:[{origin:"chat", item:{source:"豆包", text, scope:"private"}}]}});
  expect(JSON.stringify(draft)).not.toContain("模型输出");
  expect(await cli(["import"], text)).toMatchObject({ok:true, data:{items:[{origin:"original", item:{text}}]}});
  expect(await cli(["import","ChatGPT","--recent"],timestampedChat())).toMatchObject({
    ok:true,data:{items:[{item:{text,source:"ChatGPT"}}],skipped:2,status:pending},
  });
  expect(await cli(["import","--recent","--recent"],timestampedChat())).toMatchObject({ok:false});
  const review = (draft: string, original?: string) => cli(["review"], JSON.stringify({draft, original}));
  expect(await review(text, text)).toMatchObject({ok:true, data:{status:pending, review:{status:"ready"}}});
  expect(await review(text)).toMatchObject({ok:true, data:{status:pending,
    review:{status:"check", issues:expect.arrayContaining([expect.objectContaining({code:"no_source"})])}}});
  expect(await review(text.replace("杭州","上海"), text)).toMatchObject({ok:true, data:{review:{status:"blocked"}}});
  expect(requests).not.toHaveBeenCalled();
});

it("refuses malformed, oversized and authority-bearing offline inputs without echoing them", async () => {
  const bad = {ok:false, error:{http_status:400}};
  for (const input of [Buffer.alloc(memoryImportMaxBytes + 1, 65), Buffer.from([0xff]), '{"secret":"private123"']) {
    const result = await cli(["import"], input);
    expect(result).toMatchObject(bad);
    expect(JSON.stringify(result)).not.toContain("private123");
  }
  for (const input of [{draft:text, confirmed:true}, {original:text}, {draft:text, original:42}]) {
    expect(await cli(["review"], JSON.stringify(input))).toMatchObject(bad);
  }
  expect(await cli(["import","--token"], text)).toMatchObject(bad);
});

it("rejects misdirected chats, extra source material and unconfirmed changes before network access", async () => {
  const requests = vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("Unexpected network access"));
  const flags = ["--api-url","http://127.0.0.1:4020","--token","unused","--json","-"];
  for (const input of [archive, JSON.stringify({kind:"list", original:text}),
    JSON.stringify({kind:"save",items:[{...entry,capture:{origin:"chat",original:text,reviewed:true}}],confirmed:true})]) {
    expect(await cli(flags, input)).toMatchObject({ok:false,error:{http_status:400}});
  }
  expect(await cli(flags, JSON.stringify({kind:"save",items:[entry]}))).toMatchObject({ok:false,error:{http_status:403}});
  expect(requests).not.toHaveBeenCalled();
});

it("requires separate consent to use a reviewed excerpt for matching and preserves the disclosed scope", async () => {
  const { owner } = await scenario();
  const capture = {origin:"chat",locator:"c1:m1",redactions:0,reviewed:true};
  const request = {kind:"save",confirmed:true};
  expect(await owner.run({...request,items:[{...entry, capture, scope:"matching"}]}))
    .toMatchObject({ok:false,error:{http_status:403}});
  const saved = await owner.run({...request,items:[{...entry, capture}]}, true);
  expect(saved).toMatchObject({ok:true,data:{items:[{text,scope:"private",
    evidence:{origin:"chat",locator:"c1:m1",verified:false}}]}});
  const ref = first(saved);
  expect(await owner.run({kind:"replace",...ref, item:{...entry,scope:"matching"},confirmed:true}))
    .toMatchObject({ok:true,data:{items:[{scope:"matching",version:ref.version+1,
      history:[{event:"created"},{event:"granted"}]}]}});
});

it("exports only explicit current selections and imports them offline without transferring grants", async () => {
  const { owner, other, store } = await scenario();
  const selected = first(await owner.run({kind:"save", confirmed:true, items:[{...entry, scope:"matching"}]}));
  const notSelected = "我可以提供翻译服务";
  await owner.run({kind:"save", confirmed:true, items:[{...entry, kind:"offer", text:notSelected}]});
  const selection = {refs:[selected]};
  expect(await owner.run({kind:"list"})).toMatchObject({ok:true,data:{items:expect.arrayContaining([expect.objectContaining(selected)])}});
  for (const direct of [false, true]) {
    const result = await owner.export(selection, direct);
    expect(result).toMatchObject({ok:true, data:{format:"botcamp.memory", version:1,
      items:[{kind:"need", text, days:entry.days, expiresAt:expect.any(Number)}]}});
    if (!result.ok) throw Error("Missing export");
    const payload = JSON.stringify(result.data);
    for (const hidden of [selected.id, owner.token, owner.id, entry.source, "matching", "evidence", notSelected]) {
      expect(payload).not.toContain(hidden);
    }
    expect(await cli(["import"], payload)).toMatchObject({ok:true, data:{status:pending,
      items:[{origin:"transfer",item:{text, scope:"private"}}]}});
    expect(await other.export(selection, direct)).toMatchObject({ok:false, error:{http_status:409}});
  }
  for (const input of [{}, {refs:[]}, {refs:[selected,selected]}, {...selection,kind:"clear"}, {refs:[{id:selected.id}]}]) {
    expect(await owner.export(input)).toMatchObject({ok:false, error:{http_status:400}});
  }
  const change = {kind:"replace", ...selected, item:{...entry, text:"杭州周日找球友"}};
  expect(await owner.run(change)).toMatchObject({ok:false, error:{http_status:403}});
  expect(await owner.run({...change, confirmed:true}, true)).toMatchObject({ok:true});
  expect(await owner.export(selection)).toMatchObject({ok:false, error:{http_status:409}});
  store.revokeSessionToken(owner.token);
  for (const direct of [false,true]) expect(await owner.export(selection, direct)).toMatchObject({ok:false,error:{http_status:401}});
});

it("isolates the same human's circle archive and rechecks membership on CLI access", async () => {
  const { owner, other, store } = await scenario();
  const preset = circleMatchPresets.find(p => p.label === "同城约伴");
  if (!preset) throw Error("Missing sports preset");
  const circleId = store.circleHub(owner.id, {kind:"create", name:"杭州周末运动", description:"",
    policy:{...preset.policy,city:"杭州"}, confirmed:true}).circle?.id;
  if (!circleId) throw Error("Missing circle");
  store.circleHub(other.id, {kind:"join", circleId, confirmed:true});
  const selected = first(await other.run({kind:"save", circleId, items:[entry], confirmed:true}));
  expect(await other.run({kind:"list"}, true)).toMatchObject({ok:true, data:{items:[]}});
  expect(await owner.run({kind:"list", circleId})).toMatchObject({ok:true, data:{items:[]}});
  expect(await other.export({refs:[selected]})).toMatchObject({ok:false, error:{http_status:409}});
  expect(await other.export({refs:[selected], circleId}, true)).toMatchObject({ok:true, data:{items:[{text}]}});
  expect(await other.run({kind:"suggestions", circleId})).toMatchObject({ok:true, data:{suggestions:[]}});
  expect(await other.run({kind:"adopt", circleId, suggestionId:"x"})).toMatchObject({ok:false, error:{http_status:403}});
  store.circleHub(owner.id, {kind:"remove", circleId, handle:other.handle, confirmed:true});
  for (const direct of [false,true]) {
    for (const kind of ["list", "suggestions"]) {
      expect(await other.run({kind,circleId}, direct)).toMatchObject({ok:false,error:{http_status:403}});
    }
    expect(await other.export({refs:[selected], circleId}, direct)).toMatchObject({ok:false,error:{http_status:403}});
  }
});

it("checks draft delegation and revocation on local MCP while keeping all text off the API", async () => {
  const {owner, store, apiUrl} = await scenario();
  const saved = await owner.run({kind:"save", items:[{...entry, text:"只有档案主人知道的私人条件"}], confirmed:true});
  if (!saved.ok) throw Error("Missing owner archive");
  const requests: {url:string, method:string|undefined, body:unknown}[] = [];
  function mcp(drafts: boolean) {
    const bridge = new LocalReverseMcpBridge({
      apiUrl, collaboration:{sessionToken:owner.token, projectIds:[], personal:{drafts, pendingCount:!drafts}},
      fetchImpl:(input, init) => {
        requests.push({url:String(input), method:init?.method, body:init?.body});
        return fetch(input, init);
      },
    });
    return {
      list:() => bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/list"}),
      call:(name:string, args:object = {}) => bridge.handleMcpJsonRpcMessage({
        jsonrpc:"2.0", id:2, method:"tools/call", params:{name:"personal."+name, arguments:args},
      }),
    };
  }
  const denied = {error:{data:{http_status:403}}};
  const countOnly = mcp(false);
  const limited = JSON.stringify(await countOnly.list());
  for (const name of ["import","review"]) {
    expect(limited).not.toContain("personal."+name);
    expect(await countOnly.call(name)).toMatchObject(denied);
  }
  const {list, call} = mcp(true);
  const tools = JSON.stringify(await list());
  for (const name of ["import","review"]) expect(tools).toContain("personal."+name);
  for (const name of ["list","save","replace","clear","delete","suggestions","adopt","export","pending"]) {
    expect(tools).not.toContain("personal."+name);
    expect(await call(name)).toMatchObject(denied);
  }
  const preview = await call("import", {text:archive,source:"豆包"});
  expect(preview).toMatchObject({result:{structuredContent:{status:pending,
    items:[{origin:"chat",item:{text, scope:"private", source:"豆包"}}]}}});
  expect(JSON.stringify(preview)).not.toContain("私人条件");
  expect(JSON.stringify(preview)).not.toContain("模型输出");
  const pair={text:archive,source:"豆包",summary:'{"items":[]}'};
  const compared=await cli(["reconcile"],JSON.stringify(pair));
  if (!compared.ok) throw Error("Local reconciliation failed");
  expect(compared.data).toMatchObject({missing:1,status:pending,items:[{item:{text,scope:"private"}}]});
  expect(await call("import",pair)).toMatchObject({result:{structuredContent:compared.data}});
  expect(await call("import",{...pair,known:[text]})).toMatchObject({
    result:{structuredContent:{items:[],unchanged:1,status:pending}},
  });
  expect(await call("import",{...pair,confirmed:true})).toMatchObject(denied);
  expect((await cli(["reconcile"],JSON.stringify({...pair,confirmed:true}))).ok).toBe(false);
  expect(await call("import", {text:timestampedChat(),recent:true})).toMatchObject({
    result:{structuredContent:{items:[{item:{text}}],skipped:2,status:pending}},
  });
  expect(await call("import", {text:timestampedChat(),recent:"yes"})).toMatchObject({error:{data:{http_status:400}}});
  for (const [source,event] of [
    ["Claude",{type:"user",message:{role:"user",content:text}}],
    ["Codex",{type:"event_msg",payload:{type:"user_message",message:text}}],
  ] as const) {
    const excerpt = JSON.stringify({type:"tool",content:"excluded"})+"\n"+JSON.stringify({...event,timestamp:Date.now()});
    const expected = {status:pending,items:[{item:{text,source,scope:"private"}}],skipped:1};
    expect(await cli(["import",source,"--recent"],excerpt)).toMatchObject({ok:true,data:expected});
    expect(await call("import",{source,text:excerpt,recent:true})).toMatchObject({result:{structuredContent:expected}});
  }
  expect(await call("review", {original:text, draft:text})).toMatchObject({
    result:{structuredContent:{status:pending,review:{status:"ready"}}},
  });
  expect(await call("review", {draft:text})).toMatchObject({
    result:{structuredContent:{status:pending,review:{status:"check"}}},
  });
  expect(await call("import", {text,confirmed:true})).toMatchObject(denied);
  expect(await call("review", {draft:text,scope:"matching"})).toMatchObject(denied);
  expect(await call("import", {text:"{"})).toMatchObject({error:{data:{http_status:400}}});
  expect(await call("review", {draft:3})).toMatchObject({error:{data:{http_status:400}}});
  expect(await owner.run({kind:"list"})).toMatchObject({ok:true,data:{revision:(saved.data as PersonalView).revision}});
  store.revokeSessionToken(owner.token);
  expect(await call("import", {text:archive})).toMatchObject({error:{data:{http_status:401}}});
  expect(await call("review", {draft:text})).toMatchObject({error:{data:{http_status:401}}});
  expect(requests.length).toBeGreaterThan(0);
  for (const {url, method, body} of requests) {
    expect(method).toBe("GET");
    expect(body).toBeUndefined();
    expect(decodeURIComponent(url)).not.toContain(text);
    expect(url).not.toContain("/personal-agent");
  }
});

it("turns a jointly approved CLI project into an owner-selected private memory and invalidates a reopened project", async () => {
  const {owner:a, other:b, apiUrl} = await scenario();
  async function collab(who: typeof a, command: string, data: object = {}) {
    const response = await runCollabCli([command, "--api-url", apiUrl, "--token", who.token, "--json", JSON.stringify(data)]);
    if (!response.ok) throw Error(JSON.stringify(response.error));
    return response.data as V55Home;
  }
  for (const who of [a,b]) {
    await collab(who, "save", {intent:{
      alias:who === a ? "产品方" : "活动方", goal:who === a ? "增长" : "实操课",
      offers:who === a ? ["试用产品"] : ["社群成员"], needs:who === a ? ["试用团队"] : ["实操课题"],
      availability:"本周", term:"either", modes:["workshop"], confirmed:true, proof:"不公开的原始材料",
      sharing:{audience:"members", relay:["goal","offers","needs","availability"], identity:"alias",
        prechat:true, expiresAt:new Date(Date.now()+864000000).toISOString()},
    }});
  }
  const opportunityId = (await collab(a,"home")).discovery.opportunities[0]?.opportunityId;
  const projectId = (await collab(a,"invite",{opportunityId, text:"联合举办课程"})).projects[0]?.id;
  await collab(b,"accept",{projectId});
  const task = {projectId, text:"@青禾 @海星 整理讲师手册"};
  await collab(a,"message",task);
  const round = {projectId, round:1, confirmed:true};
  for (const who of [a,b]) await collab(who,"grant",{...round,provider:"manual"});
  for (const who of [a,a,b,a,b]) {
    const stepId = (await collab(who,"home")).projects[0]?.manualStep?.id;
    await collab(who,"submit-step",{...round,stepId,text:"讲师手册内部草稿"});
  }
  const hash = (await collab(a,"home")).projects[0]?.artifact?.hash;
  await collab(a,"approve",{...round,hash});
  expect(await a.run({kind:"suggestions"})).toMatchObject({ok:true,data:{suggestions:[]}});
  await collab(b,"approve",{...round,hash});
  const result = await a.run({kind:"suggestions"});
  if (!result.ok) throw Error(JSON.stringify(result.error));
  const suggestion = (result.data as PersonalView).suggestions?.[0];
  if (!suggestion) throw Error("Missing delivery suggestion");
  expect(JSON.stringify(suggestion)).not.toMatch(/原始材料|讲师手册|内部草稿/);
  const adopt = {kind:"adopt", suggestionId:suggestion.id, confirmed:true};
  expect(await b.run(adopt)).toMatchObject({ok:false,error:{http_status:409}});
  expect(await a.run(adopt, true)).toMatchObject({ok:true, data:{
    items:[{scope:"private",evidence:{verified:true, origin:"outcome"},history:[{event:"adopted"}]}],
  }});
  const archive = await a.run({kind:"list"});
  if (!archive.ok) throw Error(JSON.stringify(archive.error));
  const ifRevision = (archive.data as PersonalView).revision;
  expect(await a.run({kind:"suggestions", ifRevision})).toMatchObject({ok:true,
    data:{items:[],delta:{base:ifRevision},suggestions:[]}});
  await collab(a, "message", task);
  const refresh = await a.run({kind:"list", ifRevision});
  if (!refresh.ok) throw Error(JSON.stringify(refresh.error));
  expect(refresh.data).not.toHaveProperty("delta");
  expect(refresh.data).toMatchObject({items:[]});
  expect(await a.run({kind:"list"})).toMatchObject({ok:true, data:{items:[]}});
  expect(await a.run(adopt)).toMatchObject({ok:false,error:{http_status:409}});
});
