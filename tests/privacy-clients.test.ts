import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope, RankView } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("restricts privacy tools to an immutable host selection and the caller's current server grants", async () => {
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
    const privacy = {chat:true, group:false, project:"internal-project", ceiling:"secret-limit", notes:"owner-notes"};
    function account(handle:string) {
      const {actor, session_token:token} = store.registerHumanAccount({handle, display_name:handle, password:randomUUID()+"aA!"});
      const cli = (data?:object, action="privacy") => runCollabCli([action,"--api-url",apiUrl,"--token",token,
        ...(data ? ["--json", JSON.stringify(data)] : [])]);
      const send = async (data?:object, action?:string) => {
        const result = await cli(data,action);
        if (!result.ok) throw Error(JSON.stringify(result.error));
        return result.data as Record<string, unknown>;
      };
      const publish = async () => {
        const text = "杭州周六上午网球3.5级，只打单打，水平差0.5以内";
        const {draftId} = await send({kind:"preview", text, domain:"sport", role:"buddy"}, "botrank");
        return await send({kind:"publish", draftId, summary:text, disclosed:[], confirmed:true,
          privacy, autonomy:"none"}, "botrank") as unknown as RankView;
      };
      const bridge = (personal:NonNullable<CollaborationMcpScope["personal"]>) => {
        const client = new LocalReverseMcpBridge({apiUrl, collaboration:{sessionToken:token, projectIds:[], personal}});
        return (name:string,args:object={}) => client.handleMcpJsonRpcMessage({
          jsonrpc:"2.0", id:1, method:"tools/call", params:{name:"personal."+name, arguments:args},
        });
      };
      return {id:actor.actor_id, token, cli, send, publish, bridge};
    }
    const owner = account("privacy_host"), peer = account("privacy_peer"), other = account("privacy_third");
    await peer.publish();
    const {cards} = await owner.publish();
    const matchId = cards[0]?.matchId;
    if (!matchId) throw Error("Missing match");
    const selection = {matchId};
    const agent = peer.bridge({prechat:selection});
    selection.matchId = "different-match";
    const delegated = (body:object) => fetch(apiUrl+"/v1/platform/privacy/assistant",{
      method:"POST", headers:{authorization:"Bearer "+owner.token,"content-type":"application/json"},
      body:JSON.stringify(body),
    });
    expect((await delegated({op:"state"})).ok).toBe(false);
    await owner.send({op:"guide",matchId,clientId:randomUUID(),confirmed:true,text:"private-guidance"});
    await peer.send({op:"ask",topic:"project",matchId,clientId:randomUUID(),confirmed:true});
    const transcript = await delegated({op:"view",matchId});
    expect(transcript.ok).toBe(true);
    expect(transcript.headers.get("cache-control")).toContain("no-store");
    expect(await transcript.text()).not.toMatch(/private-guidance|internal-project|secret-limit|owner-notes/);
    const view = await peer.send({op:"view",matchId});
    expect(view).toMatchObject({active:true, peer:{id:owner.id},messages:[{sender:peer.id,agent:true}]});
    const read = await agent("prechat");
    expect(read).toMatchObject({result:{structuredContent:{messages:view.messages, peer:view.peer, summary:view.summary}}});
    expect(JSON.stringify([read,view])).not.toMatch(/private-guidance|internal-project|secret-limit|owner-notes/);
    expect(await other.bridge({prechat:{matchId}})("prechat")).toHaveProperty("error");
    expect(await peer.bridge({drafts:true})("prechat")).toHaveProperty("error");
    expect(await agent("prechat",{op:"decide",confirmed:true})).toHaveProperty("error");
    expect(await agent("file_preview")).toHaveProperty("error");
    const {prompts} = await owner.send();
    const prompt = (prompts as {id:string}[])[0];
    if (!prompt) throw Error("Expected a pending owner question");
    const approve = {op:"decide",id:prompt.id,scope:"peer",confirmed:true};
    expect((await delegated(approve)).ok).toBe(false);
    await owner.send(approve);
    expect(JSON.stringify(await agent("prechat"))).not.toContain("internal-project");
    await owner.send({op:"deliver",id:prompt.id});
    const shared = await peer.send({op:"view",matchId});
    expect(JSON.stringify(shared)).toContain("internal-project");
    expect(JSON.stringify(shared)).not.toMatch(/private-guidance|secret-limit|owner-notes/);
    expect(await agent("prechat")).toMatchObject({result:{structuredContent:{messages:shared.messages}}});
    await owner.send({op:"cancel",id:prompt.id,confirmed:true});
    expect(JSON.stringify(await agent("prechat"))).not.toContain("internal-project");

    const workId = "sample_work";
    const profile = (shared:boolean,revision:number) => fetch(apiUrl+"/v1/platform/portfolio/"+owner.id,{
      method:"POST", headers:{authorization:"Bearer "+owner.token,"content-type":"application/json"},
      body:JSON.stringify({face:0,hidden:[],records:[],revision,works:[{id:workId,title:"Rally",summary:"A short film",shared}]}),
    });
    expect((await profile(true,0)).ok).toBe(true);
    const publicWork = {matchId,clientId:randomUUID(),peerId:peer.id,workId,revision:1};
    const publish = owner.bridge({publicWork});
    expect(await publish("share_public_work",{download:true})).toHaveProperty("error");
    for (let trial=0;trial<2;trial++)
      expect(await publish("share_public_work")).toMatchObject({result:{structuredContent:{token:"[REDACTED_SECRET]"}}});
    const {messages} = await peer.send({op:"view",matchId});
    expect((messages as {token?:string}[]).filter(message=>message.token)).toHaveLength(1);
    expect((await profile(false,1)).ok).toBe(true);
    expect(await publish("share_public_work")).toHaveProperty("error");
    const privateWork = {...publicWork,clientId:randomUUID(),revision:2};
    expect(await owner.bridge({publicWork:privateWork})("share_public_work")).toHaveProperty("error");

    const file = "data:text/plain;base64," + Buffer.from("sample excerpt").toString("base64");
    const share = {op:"share",matchId,peerId:peer.id,clientId:randomUUID(),filename:"note.txt",file,
      expiresAt:new Date(Date.now()+60_000).toISOString()};
    expect(await owner.cli(share)).toMatchObject({ok:false});
    const {token} = await owner.send({...share,confirmed:true});
    if (typeof token !== "string") throw Error("No share receipt");
    const reader = peer.bridge({filePreview:{token}});
    expect(JSON.stringify(await agent("prechat"))).not.toContain(token);
    const preview = await peer.send({op:"access",token});
    expect(preview).toMatchObject({status:"available",download:false});
    expect(await reader("file_preview")).toMatchObject({result:{structuredContent:preview}});
    expect(await reader("file_preview",{op:"download"})).toHaveProperty("error");
    expect(await peer.cli({op:"download",token})).toMatchObject({ok:false});
    expect(await other.bridge({filePreview:{token}})("file_preview")).toMatchObject({
      result:{structuredContent:{status:"restricted"}},
    });
    const {grants} = await owner.send();
    const grant = (grants as {id:string;token:string}[]).find(row=>row.token===token);
    if (!grant) throw Error("Missing grant");
    const revoke = {op:"revoke",id:grant.id,confirmed:true};
    expect(await peer.cli(revoke)).toMatchObject({ok:false});
    expect((await delegated(revoke)).ok).toBe(false);
    expect((await delegated({op:"download",token})).ok).toBe(false);
    await owner.send(revoke);
    expect(await reader("file_preview")).toMatchObject({result:{structuredContent:{status:"revoked"}}});
    expect(JSON.stringify(await reader("file_preview"))).not.toContain("sample excerpt");
    store.revokeSessionToken(peer.token);
    expect(await peer.cli()).toMatchObject({ok:false,error:{http_status:401}});
    expect(await agent("prechat")).toMatchObject({error:{data:{http_status:401}}});
  } finally {
    server.closeAllConnections();
    server.close();
    gateway.close();
  }
});
