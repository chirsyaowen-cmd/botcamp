import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const tool = "personal.direct_status";
const invoke = (bridge: LocalReverseMcpBridge, args = {}, name = tool) =>
  bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call", params:{name, arguments:args}});
const list = (bridge: LocalReverseMcpBridge) =>
  bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/list"});

it("keeps direct invitation decisions with the recipient and delegates only one status read", async () => {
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
    const register = (handle:string) => store.registerHumanAccount({handle, display_name:handle, password:"Test-1234-Secret"});
    const sender = register("invite_sender"), recipient = register("invite_recipient"), other = register("invite_other");
    const {thread_id} = store.createOrGetDirectThread(sender.actor.actor_id, recipient.actor.handle).thread;
    const token = recipient.session_token;
    const cli = (body:object, session = token) =>
      runCollabCli(["direct-invitation", "--api-url", apiUrl, "--token", session, "--json", JSON.stringify(body)]);
    const bridge = (personal:NonNullable<CollaborationMcpScope["personal"]>, sessionToken = token) =>
      new LocalReverseMcpBridge({apiUrl, collaboration:{sessionToken, projectIds:[], personal}});
    const read = {action:"direct_status", thread_id};
    const decline = {action:"decline_direct", thread_id};
    const pending = {thread_id, status:"pending"};
    const declined = {thread_id, status:"declined"};
    const forbidden = {error:{data:{http_status:403}}};
    const selection = {thread_id};
    const reader = bridge({directInvitation:selection});
    selection.thread_id = "changed";
    const unrelated = bridge({pendingCount:true, drafts:true});
    expect(JSON.stringify(await list(reader))).toContain(tool);
    expect(JSON.stringify(await list(unrelated))).not.toContain(tool);
    expect(await invoke(unrelated)).toMatchObject(forbidden);
    expect(await cli(decline)).toMatchObject({ok:false});

    store.sendMessage({threadId:thread_id, senderActorId:sender.actor.actor_id, body:"Private invitation"});
    expect(await cli(read)).toEqual({ok:true, data:pending});
    expect(await invoke(reader)).toMatchObject({result:{structuredContent:pending}});
    for (const session of [sender.session_token, other.session_token]) {
      expect(await cli(read, session)).toMatchObject({ok:false});
      expect(await cli(decline, session)).toMatchObject({ok:false});
      expect(await invoke(bridge({directInvitation:{thread_id}}, session))).toHaveProperty("error");
    }
    for (const input of [{action:"favorites"}, {...decline, actor_id:sender.actor.actor_id}, {thread_id}])
      expect(await cli(input)).toMatchObject({ok:false, error:{code:"VALIDATION_FAILED"}});
    expect(await invoke(reader, {thread_id:"changed"})).toMatchObject(forbidden);
    expect(await invoke(reader, {action:"decline_direct"})).toMatchObject(forbidden);
    expect(await invoke(reader, {}, "personal.decline_direct")).toMatchObject(forbidden);
    expect(store.inbox.state(recipient.actor.actor_id).pending[thread_id]).toBe(sender.actor.actor_id);
    expect(await cli(decline)).toEqual({ok:true, data:declined});
    expect(await cli(decline)).toEqual({ok:true, data:declined});
    expect(await cli(read)).toEqual({ok:true, data:declined});
    expect(await invoke(reader)).toMatchObject({result:{structuredContent:declined}});
    expect(() => store.sendMessage({threadId:thread_id, senderActorId:sender.actor.actor_id, body:"follow-up"})).toThrow();
    store.revokeSessionToken(token);
    expect(await cli(read)).toMatchObject({ok:false, error:{code:"UNAUTHORIZED"}});
    expect(await cli(decline)).toMatchObject({ok:false, error:{code:"UNAUTHORIZED"}});
    expect(await invoke(reader)).toMatchObject({error:{data:{http_status:401}}});
  } finally {
    server.close();
    gateway.close();
  }
});

it("never exposes invitation text, unrelated inbox data or a mismatched status to the agent", async () => {
  const thread_id = "selected";
  const read = (result:object) => invoke(new LocalReverseMcpBridge({
    apiUrl:"https://example.invalid",
    collaboration:{sessionToken:"test-session", projectIds:[], personal:{directInvitation:{thread_id}}},
    fetchImpl:async () => Response.json(result),
  }));
  const receipt = {thread_id, status:"pending"};
  const result = await read({...receipt, text:"private", invites:[{thread_id:"another"}]});
  expect(result).toMatchObject({result:{structuredContent:receipt}});
  expect(JSON.stringify(result)).not.toMatch(/private|another/);
  expect(await read({...receipt, thread_id:"another"})).toHaveProperty("error");
  expect(await read({...receipt, status:"private"})).toHaveProperty("error");
});
