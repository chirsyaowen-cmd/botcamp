import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { isMessageSelection, readSelectedMessage, type MessageSelection } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("revalidates the one selected group text across CLI and MCP without granting thread or send access", async () => {
  const gateway = new BotCampApiGateway({platformDbPath:":memory:", autoSeedPlatform:false,
    allowDevImpersonation:false, defaultBrowserPrincipalId:null});
  const server = gateway.createNodeHttpServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + address.port;
    const store = gateway.platformStore;
    store.inbox.enable();
    const user = (handle:string) => store.registerHumanAccount({handle,display_name:handle,password:randomUUID()});
    const owner = user("owner_a"), reader = user("reader_b"), outsider = user("outsider_c");
    const a = owner.actor.actor_id, b = reader.actor.actor_id;
    const {room} = store.inboxAction(a,{action:"create",title:"Team",members:[b],client_thread_id:randomUUID()}) as {room:string};
    store.inboxAction(b,{action:"agree",thread_id:room});
    const send = (body:string) => store.sendMessage({threadId:room,senderActorId:a,body,clientMessageId:randomUUID()}).message;
    const {thread_id,message_id,seq,updated_at} = send("Selected");
    send("Not selected");
    const selection = {thread_id,message_id,seq,updated_at};
    const cli = (input:object,token=reader.session_token) =>
      runCollabCli(["read-message","--api-url",apiUrl,"--token",token,"--json",JSON.stringify(input)]);
    const bridge = (sessionToken:string, selectedMessage?:MessageSelection) => new LocalReverseMcpBridge({
      apiUrl, collaboration:{sessionToken,projectIds:[],personal:selectedMessage?{selectedMessage}:{drafts:true}},
    });
    const grant = {...selection};
    const client = bridge(reader.session_token, grant);
    const read = (target=client,args={}) => target.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.read_message",arguments:args}});
    const expected = {...selection, body:"Selected", kind:"group", is_read_only:false};
    grant.seq++;
    expect(await read()).toMatchObject({result:{structuredContent:expected}});
    expect(JSON.stringify(await read())).not.toContain("Not selected");
    expect(await cli(selection)).toEqual({ok:true,data:expected});
    expect(await cli(grant)).toMatchObject({ok:false});
    expect(await cli(selection,outsider.session_token)).toMatchObject({ok:false});
    expect(await read(bridge(outsider.session_token,selection))).toHaveProperty("error");
    expect(await read(bridge(reader.session_token))).toHaveProperty("error");
    expect(await read(client,{seq:seq+1})).toHaveProperty("error");
    expect(await read(client,{body:"Send"})).toHaveProperty("error");
    store.removeMemberFromThread({threadId:room,actorId:b,targetHandleOrActorId:b});
    expect(await read()).toHaveProperty("error");
    expect(await cli(selection)).toMatchObject({ok:false});
    const own = bridge(owner.session_token,selection);
    expect(await read(own)).toHaveProperty("result");
    store.revokeSessionToken(owner.session_token);
    expect(await read(own)).toHaveProperty("error");
    expect(await cli(selection,owner.session_token)).toMatchObject({ok:false});
  } finally {
    server.close();
    gateway.close();
  }
});

it("never forwards other digest items, other DMs, stale selections or non-final content", async () => {
  const selection = {thread_id:"room",message_id:"msg_notice_123",seq:1,updated_at:new Date().toISOString()};
  expect(isMessageSelection({...selection,thread_id:"../threads"})).toBe(false);
  const link = {label:"Visible",match_id:"pair",intent_id:"search"};
  const message = {...selection,body:"Digest",message_kind:"text",streaming_state:"final",is_retracted:false,
    notice:{kind:"brief",links:[link,{label:"private task",task_thread_id:"other"}]}};
  const read = (extra:object) => readSelectedMessage(selection, async () => ({
    thread:{thread_id:"room",thread_kind:"direct"}, messages:[{...message,...extra}],
  }));
  expect(await read({})).toEqual({...selection,kind:"brief",body:"Digest",links:[link]});
  for (const extra of [{notice:undefined},{notice:{kind:"brief",links:[]}},{updated_at:"new"},{is_retracted:true},
    {thread_id:"different"},{message_id:"other"},{streaming_state:"streaming"}]) {
    expect(await read(extra)).toBeUndefined();
  }
});
