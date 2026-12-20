import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope, RankView } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("does not accept development handles in place of an owner session for prechat", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: true,
  });
  try {
    const handle = "local_prechat";
    gateway.platformStore.registerHumanAccount({handle, display_name: handle, password: randomUUID()});
    for (const body of [
      {kind:"list"}, {kind:"prechat",op:"list"},
      {kind:"prechatGrant",confirmed:true,autonomy:"propose",version:0,intentId:"some-intent"},
      {kind:"publish",confirmed:true,autonomy:"clarify",prechat:{topics:["scope"],facts:{}}},
      {kind:"suggestion",confirmed:true,decision:"confirm",autonomy:"propose",prechat:{topics:["scope"],facts:{}}},
    ]) {
      const res = await gateway.dispatch({method:"POST", path:"/v1/platform/botrank",
        headers:{"x-actor-handle":handle,"content-type":"application/json"}, body});
      expect(res.status).toBe(403);
    }
  } finally {
    await gateway.close();
  }
});

it("shares one conversation across HTTP and CLI and scopes MCP to revocable per-match status", async () => {
  const root = mkdtempSync(join(tmpdir(), "prechat-interfaces-"));
  const path = join(root, "platform.sqlite");
  const gateway = new BotCampApiGateway({
    deploymentMode:"private", platformDbPath:path, autoSeedPlatform:false, allowDevImpersonation:false,
    maintenanceIntervalMs:3_600_000,
  });
  const server = gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + addr.port;
    const store = gateway.platformStore;
    const account = (handle:string) => {
      const {session_token:token} = store.registerHumanAccount({handle,display_name:handle,password:randomUUID()});
      async function request(action:object, status=200, delegated=false) {
        const response = await fetch(apiUrl+"/v1/platform/botrank"+(delegated?"/assistant":""), {
          method:"POST", redirect:"error", headers:{authorization:"Bearer "+token,"content-type":"application/json"},
          body:JSON.stringify(action),
        });
        const data = await response.json() as RankView;
        expect(response.status,JSON.stringify(data).slice(0,200)).toBe(status);
        if (status===200) expect(response.headers.get("cache-control")).toContain("no-store");
        return data;
      }
      async function post(authorization:object) {
        const text = "杭州周六上午网球3.5级，只打单打，水平差0.5以内";
        const {draftId} = await request({kind:"preview",text});
        return request({kind:"publish",draftId,alias:handle,summary:text,disclosed:[],confirmed:true,...authorization});
      }
      const cli = (action:object,local=false) => runCollabCli(["botrank",
        ...(local?["--db-path",path]:["--api-url",apiUrl]),"--token",token,"--json",JSON.stringify(action)]);
      function mcp(botrank: NonNullable<CollaborationMcpScope["botrank"]>) {
        const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{sessionToken:token,projectIds:[],botrank}});
        return {
          list:()=>bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/list"}),
          call:(args:object,name="prechat_status")=>bridge.handleMcpJsonRpcMessage({
            jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"botrank."+name,arguments:args},
          }),
        };
      }
      return {token, request, post, cli, mcp};
    };

    const owner = account("prechat_owner"), peer = account("prechat_peer");
    const grant = {autonomy:"propose",prechat:{topics:["schedule","scope"],facts:{schedule:"周六上午",scope:"单打"}}};
    await peer.post(grant);
    const listing = await owner.post({autonomy:"none"});
    const matchId = listing.cards[0]?.matchId;
    if (!matchId) throw Error("Expected a match");
    const list = {kind:"prechat",op:"list"};
    expect((await peer.request(list)).preChats).toEqual([]);
    const permit = {kind:"prechatGrant",intentId:listing.intentId,version:0,confirmed:true,...grant};
    await owner.request(permit,403,true);
    expect(await owner.cli({...permit,confirmed:false})).toMatchObject({ok:false,error:{http_status:403}});
    expect(await owner.cli(permit)).toMatchObject({ok:true});
    const status = {kind:"prechat",op:"status",matchId};
    const initial = (await owner.request(status)).prechatStatus;
    expect(initial).toMatchObject({matchId,state:"open",mineHuman:false,peerHuman:false});
    const guide = {kind:"prechat",op:"guide",matchId,confirmed:true,clientId:randomUUID(),
      version:initial?.version,text:"只给我的指导，优先问时间"};
    await owner.request(guide,403,true);
    const record = (await owner.request(guide)).preChat;
    expect(record?.guidance).toEqual([guide.text]);
    expect(JSON.stringify(await peer.request(list))).not.toContain(guide.text);
    for (const local of [true,false]) {
      expect(await owner.cli(list,local)).toMatchObject({ok:true,data:{preChats:[record]}});
    }
    const handoff = {...guide,op:"say",clientId:randomUUID(),text:"请问周六几点？",version:record?.version};
    await owner.request(handoff,403,true);
    expect(await owner.cli(handoff,true)).toMatchObject({ok:true,data:{preChat:{mineHuman:true}}});
    const current = (await owner.request(status)).prechatStatus;
    expect(current).toMatchObject({matchId,state:"open",mineHuman:true,peerHuman:false});
    expect((await peer.request(status)).prechatStatus).toMatchObject({mineHuman:false,peerHuman:true});
    const handback = {...status,op:"handback",version:current?.version,clientId:randomUUID(),confirmed:true};
    await owner.request(handback,403,true);
    await owner.request(list,403,true);

    const forbidden = {error:{data:{http_status:403}}};
    const membersOnly = owner.mcp({members:true});
    expect(JSON.stringify(await membersOnly.list())).not.toContain("botrank.prechat_status");
    expect(await membersOnly.call({matchId})).toMatchObject(forbidden);
    expect(await owner.mcp({prechatMatchIds:[matchId]}).call({matchId})).toMatchObject(forbidden);
    const ids = [matchId];
    const delegated = owner.mcp({members:true,prechatMatchIds:ids,clarify:true,counteroffer:true});
    ids.push("second-match");
    expect(JSON.stringify(await delegated.list())).toContain("botrank.prechat_status");
    expect(await delegated.call({matchId:"second-match"})).toMatchObject(forbidden);
    for (const extra of [{op:"say"},{confirmed:true},{circleId:"outside"},{text:guide.text}]) {
      expect(await delegated.call({matchId,...extra})).toMatchObject(forbidden);
    }
    expect(await delegated.call({matchId},"ask")).toMatchObject(forbidden);
    expect(await delegated.call({matchId,op:"delegate",version:current?.version},"negotiate")).toMatchObject(forbidden);
    expect(await delegated.call(permit,"prechatGrant")).toMatchObject(forbidden);
    const progress = await delegated.call({matchId});
    expect(progress).toMatchObject({result:{structuredContent:{prechatStatus:current}}});
    expect(JSON.stringify(progress)).not.toMatch(/guidance|messages|只给我的指导|请问周六几点|单打/);
    expect(JSON.stringify(await delegated.call({},"list"))).not.toMatch(/grantVersion|alternatives|只给我的指导/);
    expect(await owner.cli(handback)).toMatchObject({ok:true,data:{preChat:{mineHuman:false}}});
    const revoke = {kind:"prechatGrant",intentId:listing.intentId,version:1,confirmed:true,autonomy:"none"};
    await owner.request(revoke);
    expect(await delegated.call({matchId})).toMatchObject(forbidden);
    expect((await owner.request(list)).preChats?.[0]?.guidance).toEqual([guide.text]);
    store.revokeSessionToken(owner.token);
    expect(await owner.cli(list,true)).toMatchObject({ok:false,error:{http_status:401}});
    expect(await delegated.call({matchId})).toMatchObject({error:{data:{http_status:401}}});
    await owner.request(list,401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await gateway.close();
    rmSync(root,{recursive:true,force:true});
  }
});
