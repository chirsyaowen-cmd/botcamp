import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it } from "vitest";
import type { CollaborationMcpScope, ForwardArtifactInput } from "../packages/contracts/src/index.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway, type PlatformMessageView } from "../services/api/src/index.js";

it("requires a sender's confirmation and limits delegated access to a pinned existing receipt", async () => {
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
    const owner = register("sender"), peer = register("reader"), outsider = register("observer");
    const sender_actor_id = owner.actor.actor_id;
    const token = owner.session_token;
    const cli = (payload:object, session = token) =>
      runCollabCli(["forward-artifact","--api-url",apiUrl,"--token",session,"--json",JSON.stringify(payload)]);
    const bridge = (personal:NonNullable<CollaborationMcpScope["personal"]>, sessionToken = token) =>
      new LocalReverseMcpBridge({apiUrl, collaboration:{sessionToken, projectIds:[], personal}});
    const receipt = (client: LocalReverseMcpBridge, args = {}) =>
      client.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call",
        params:{name:"personal.forward_receipt", arguments:args}});

    const main = store.projectReviews.main(sender_actor_id);
    if (!main) throw Error("Missing assistant");
    const thread = store.createOrGetDirectThread(sender_actor_id, main.handle, {clientThreadId: randomUUID(), title:"private"}).thread;
    const {task_id} = store.createWorkspaceTask({
      threadId:thread.thread_id, requestedByActorId:sender_actor_id, assignedBotActorId:main.actor_id,
      status:"running", title:"private", goal:"private",
    });
    const {task} = store.completeWorkspaceTaskDelivery({taskId:task_id, expectedRevision:1, summary:"private",
      artifacts:[{filename:"document.md", content:"Selected body", language:"markdown"}]});
    store.inboxAction(sender_actor_id, {action:"request", actor_id:peer.actor.actor_id});
    store.inboxAction(peer.actor.actor_id, {action:"accept", actor_id:sender_actor_id});
    const {thread_id} = store.createOrGetDirectThread(sender_actor_id, peer.actor.handle).thread;
    const received = () => store.listThreadMessages({threadId:thread_id,viewerActorId:peer.actor.actor_id})
      .messages.filter(m => m.message_kind !== "system");
    const file = task.artifacts[0];
    if (!file) throw Error("Missing artifact");
    const delivery:ForwardArtifactInput = {sender_actor_id, task_id, revision:1, artifact_id:file.artifact_id,
      thread_id, client_message_id:randomUUID(), confirmed:true};
    const grant = {forwardReceipt:{main_id:main.actor_id, delivery:{...delivery}}};
    const authorized = bridge(grant);
    expect(await receipt(authorized)).toHaveProperty("error");
    expect(await cli({...delivery, confirmed:false})).toMatchObject({ok:false});
    expect(await cli({...delivery, body:"changed"})).toMatchObject({ok:false});
    expect(await cli(delivery, outsider.session_token)).toMatchObject({ok:false});
    expect(received()).toHaveLength(0);
    const sent = await cli(delivery);
    if (!sent.ok) throw Error(sent.error.message);
    const {message} = sent.data as {message:PlatformMessageView};
    expect(message.body).toBe("Selected body");
    const replay = await fetch(apiUrl+"/v1/platform/im/forward-artifact", {method:"POST",
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(delivery)});
    expect(await replay.json()).toMatchObject({message,deduplicated:true});
    expect(await receipt(bridge({drafts:true}))).toHaveProperty("error");
    expect(await receipt(bridge(grant, peer.session_token))).toHaveProperty("error");
    expect(await receipt(authorized, {confirmed:true})).toHaveProperty("error");
    grant.forwardReceipt.delivery.thread_id = "changed";
    expect(await receipt(bridge(grant))).toHaveProperty("error");
    const result = await receipt(authorized);
    expect(result).toMatchObject({result:{structuredContent:{message_id:message.message_id, thread_id, deduplicated:true}}});
    for (const secret of [message.body, task_id, delivery.artifact_id]) expect(JSON.stringify(result)).not.toContain(secret);
    expect(received()).toEqual([expect.objectContaining({message_id:message.message_id, body:message.body})]);
    store.revokeSessionToken(token);
    expect(await receipt(authorized)).toHaveProperty("error");
    expect(await cli(delivery)).toMatchObject({ok:false});
  } finally {
    server.close();
    gateway.close();
  }
});
