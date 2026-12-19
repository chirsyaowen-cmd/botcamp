import { assistantIntent } from "../packages/contracts/src/assistant-intent.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { AssistantRequestStatus, CollaborationMcpScope } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const tool = "personal.assistant_status";
const invoke = (client: LocalReverseMcpBridge, args = {}, name = tool) =>
  client.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}});
const list = (client: LocalReverseMcpBridge) =>
  client.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/list"});

it("shares connections and human decisions with the CLI and delegates just one receipt to MCP", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath:":memory:", autoSeedPlatform:false, allowDevImpersonation:false, defaultBrowserPrincipalId:null,
  });
  const server = gateway.createNodeHttpServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + address.port;
    const store = gateway.platformStore;
    store.inbox.enable();
    const register = (handle:string) => store.registerHumanAccount({handle, display_name:handle, password:randomUUID()});
    const token = register("assistant_owner").session_token;
    const peer = register("assistant_peer").session_token;
    const cli = (action:string, data:object = {}, session = token) =>
      runCollabCli([action,"--api-url",apiUrl,"--token",session,"--json",JSON.stringify(data)]);
    const read = async <T>(action:string, data:object = {}) => {
      const result = await cli(action, data);
      if (!result.ok) throw Error(JSON.stringify(result.error));
      return result.data as T;
    };
    const bridge = (personal: NonNullable<CollaborationMcpScope["personal"]>, sessionToken = token) =>
      new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken, projectIds:[], personal}});

    const devices = "assistants", requests = "assistant-requests";
    expect(await cli(devices)).toMatchObject({ok:true,data:{assistant_devices:[],connections:[]}});
    const unused = await read<{pair_id:string;short_code:string}>(devices,{action:"pair"});
    const cancel = {action:"cancel-pair",pair_id:unused.pair_id};
    expect(await cli(devices,cancel,peer)).toMatchObject({ok:false});
    expect(await read(devices,cancel)).toEqual({pair_id:unused.pair_id,status:"expired"});
    expect(await read(devices,cancel)).toEqual({pair_id:unused.pair_id,status:"expired"});
    expect(() => store.exchangeRunnerPairCode({shortCode:unused.short_code})).toThrow();
    const {pair_id, short_code} = await read<{pair_id:string;short_code:string}>(devices,{action:"pair"});
    const {device_id, credential_token} = store.exchangeRunnerPairCode({shortCode:short_code});
    expect(await cli(devices,{action:"pair-status",pair_id})).toMatchObject({ok:true,data:{status:"claimed"}});
    expect(await read(devices,{action:"cancel-pair",pair_id})).toEqual({pair_id,status:"claimed"});
    const connect = {action:"connect",family:"codex",device_id};
    expect(await cli(devices,connect)).toMatchObject({ok:false});
    const heartbeat = await gateway.dispatch({method:"POST",path:"/v1/runner/heartbeat",
      headers:{"x-device-credential":credential_token},body:{runtime_inspections:[{
        connector_id:"oar-codex-local",state:"available",authenticated:true,runtime_installed:true,model_ready:true,
        device_online:true,os_sandbox_enforced:false,permission_boundary_note:"test",adapter_version:"0.2.0",
        runtime_version:"1.0.0",observed_at:new Date().toISOString(),
      }]}});
    expect(heartbeat.status).toBe(200);
    expect(await cli(devices)).toMatchObject({ok:true,data:{connections:[]}});
    expect(await cli(devices,connect,peer)).toMatchObject({ok:false});
    const {connections} = await read<{connections:{connection_id:string}[]}>(devices,connect);
    expect(connections).toMatchObject([{family:"codex",device_id,state:"available"}]);
    const connection_id = connections[0]?.connection_id;
    if (!connection_id) throw Error("Missing connection");
    expect(await cli(devices,connect)).toMatchObject({ok:true,data:{connections}});
    const turn = {main_id:"act_bot_doc_writer",client_message_id:"selected",body:"让 Codex 总结本周项目变更"};
    const {assistant_request:receipt} = await read<{assistant_request:AssistantRequestStatus}>("main",turn);
    expect(receipt).toMatchObject({state:"pending",family:"codex"});
    const {thread_id, message_id, family} = receipt;
    const selection = {thread_id, message_id, family};
    const grant = {...selection};
    const client = bridge({assistantRequest:grant});
    const another = bridge({drafts:true});
    const other = await read<{message_id:string}>("main",{...turn,client_message_id:"second",body:"让 Codex 解释另一个问题"});
    grant.message_id = other.message_id;
    expect(other.message_id).not.toBe(message_id);
    expect(JSON.stringify(await list(client))).toContain(tool);
    expect(JSON.stringify(await list(another))).not.toContain(tool);
    const status = {action:"status",...selection};
    expect(await cli(requests,status)).toEqual({ok:true,data:{requests:[receipt]}});
    expect(await invoke(client)).toMatchObject({result:{structuredContent:receipt}});
    expect(await invoke(bridge({mainTurn:turn}),{},"personal.main_turn")).toMatchObject({
      result:{structuredContent:{assistant_request:receipt}},
    });
    expect(await invoke(another)).toHaveProperty("error");
    expect(await invoke(bridge({assistantRequest:selection},peer))).toHaveProperty("error");
    expect(await invoke(bridge({assistantRequest:{...selection,family:"claude"}}))).toHaveProperty("error");
    for (const args of [{action:"allow",confirmed:true},{device_id},{message_id:other.message_id},{directory:"/private"}]) {
      expect(await invoke(client,args)).toHaveProperty("error");
    }
    expect(await invoke(client,{},"personal.assistant_allow")).toHaveProperty("error");
    const decline = {action:"decline",...selection,revision:receipt.revision,confirmed:true};
    expect(await cli(requests,decline,peer)).toMatchObject({ok:false});
    expect(await cli(requests,{...decline,confirmed:false})).toMatchObject({ok:false});
    expect(await cli(requests,decline)).toMatchObject({ok:true});
    expect(await invoke(client)).toMatchObject({result:{structuredContent:{state:"declined"}}});
    const current = async () => {
      const [item] = (await read<{requests:AssistantRequestStatus[]}>(requests,status)).requests;
      if (!item) throw Error("Missing status");
      return item;
    };
    const allow = {...decline,action:"allow",connection_id,directory:"/private/test-repo",revision:(await current()).revision};
    expect(await cli(requests,{...allow,family:"claude"})).toMatchObject({ok:false});
    expect(await cli(requests,allow)).toMatchObject({ok:true});
    expect(await invoke(client)).toMatchObject({result:{structuredContent:{state:"queued"}}});
    const revoke = {...decline,action:"revoke",revision:(await current()).revision};
    expect(await cli(requests,revoke)).toMatchObject({ok:true});
    const revoked = await invoke(client);
    expect(revoked).toMatchObject({result:{structuredContent:{state:"revoked"}}});
    for (const value of [other.message_id,turn.body,allow.directory,connection_id,device_id]) {
      expect(JSON.stringify(revoked)).not.toContain(value);
    }
    expect(await cli(devices,{...connect,action:"disconnect",connection_id})).toMatchObject({ok:true,data:{connections:[]}});
    expect(await cli(devices,{action:"unpair",device_id,confirmed:true})).toMatchObject({ok:true,data:{revoked:true}});
    store.revokeSessionToken(token);
    expect(await cli(requests)).toMatchObject({ok:false});
    expect(await cli(devices)).toMatchObject({ok:false});
    expect(await invoke(client)).toHaveProperty("error");
  } finally {
    server.close();
    gateway.close();
  }
});

it("rejects invalid receipts and ignores additional private fields from the gateway", async () => {
  const selection = {thread_id:"thread",message_id:"msg",family:"codex"} as const;
  const receipt = {...selection,state:"pending",revision:1};
  const read = (requests:object[]) => invoke(new LocalReverseMcpBridge({
    apiUrl:"https://example.invalid", collaboration:{sessionToken:"test",projectIds:[],personal:{assistantRequest:selection}},
    fetchImpl:async () => Response.json({requests}),
  }));
  const result = await read([{...receipt,body:"personal",directory:"/private"}]);
  expect(result).toMatchObject({result:{structuredContent:receipt}});
  expect(JSON.stringify(result)).not.toMatch(/"personal"|private/);
  for (const malformed of [[], [receipt, receipt], [{...receipt,thread_id:"other"}], [{...receipt,message_id:"another"}],
    [{...receipt,state:"sensitive"}], [{...receipt,revision:-1}], [{...receipt,family:"claude"}]]) {
    expect(await read(malformed)).toHaveProperty("error");
  }
});

it("distinguishes a named task from a comparison, a suggestion and an account question", () => {
  for (const text of ["Codex 和 Claude Code 有什么区别？", "不用 Codex 看项目", "怎么用 Codex？",
    "Codex 生成的周报在哪？", "想了解 Claude Code", "让 Codex 和 Claude Code 一起处理",
    "我们之前让 Codex 写过代码吗？"]) expect(assistantIntent(text)).toBeNull();
  expect(assistantIntent("请帮我用 Codex 看看项目这周改了什么。")).toEqual({family:"codex",scope:"week_commits"});
  expect(assistantIntent("请 Codex 核实口播第一版的功能是否已上线")).toBeNull();
  expect(assistantIntent("让 Claude Code 核对原稿里的这句")).toBeNull();
  expect(assistantIntent("让 Claude Code 帮我检查文案")).toEqual({family:"claude",scope:"question"});
  expect(assistantIntent("接入 Claude Code")).toEqual({family:"claude",scope:"connect"});
  expect(assistantIntent("Claude Code，帮我翻译一句话")).toEqual({family:"claude",scope:"question"});
});
