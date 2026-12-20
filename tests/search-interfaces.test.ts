import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope, RankView } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("shares versioned deadlines across HTTP and CLI while restricting MCP to one delegated search", async () => {
  const root = mkdtempSync(join(tmpdir(), "search-interfaces-"));
  const path = join(root, "platform.sqlite");
  const gateway = new BotCampApiGateway({
    deploymentMode: "private", platformDbPath: path, autoSeedPlatform: false,
    allowDevImpersonation: false, maintenanceIntervalMs: 3_600_000,
  });
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + address.port;
    const store = gateway.platformStore;
    function user(handle: string) {
      const {session_token: token} = store.registerHumanAccount({
        handle, display_name: handle, password: randomUUID(),
      });
      async function send(action: object, expected = 200, delegated = false) {
        const response = await fetch(apiUrl + "/v1/platform/botrank" + (delegated ? "/assistant" : ""), {
          method: "POST", redirect: "error", body: JSON.stringify(action),
          headers: {authorization: "Bearer " + token, "content-type": "application/json"},
        });
        const data = await response.json() as RankView;
        expect(response.status, JSON.stringify(data).slice(0, 160)).toBe(expected);
        if (expected === 200) expect(response.headers.get("cache-control")).toContain("no-store");
        return data;
      }
      const cli = (action: object, local = false) => runCollabCli(["botrank",
        ...(local ? ["--db-path", path] : ["--api-url", apiUrl]), "--token", token, "--json", JSON.stringify(action)]);
      function mcp(botrank: NonNullable<CollaborationMcpScope["botrank"]>) {
        const bridge = new LocalReverseMcpBridge({apiUrl, collaboration: {projectIds: [], sessionToken: token, botrank}});
        return {
          tools: () => bridge.handleMcpJsonRpcMessage({jsonrpc: "2.0", id: 1, method: "tools/list"}),
          call: (args: object, name = "search_status") => bridge.handleMcpJsonRpcMessage({
            jsonrpc: "2.0", id: 2, method: "tools/call", params: {name: "botrank." + name, arguments: args},
          }),
        };
      }
      async function publish(summary: string, timing: object) {
        const {draftId} = await send({kind: "preview", text: summary});
        const {intentId} = await send({kind: "publish", draftId, summary, alias: handle,
          confirmed: true, disclosed: [], ...timing});
        if (!intentId) throw Error("No listing");
        return intentId;
      }
      return {token, send, cli, mcp, publish};
    }

    const owner = user("search_owner"), peer = user("search_peer"), other = user("search_other");
    const expiresAt = Date.now() + 7200_000;
    const intentId = await owner.publish("找一位摄影师，拍周六的宣传片", {expiresAt});
    const secondId = await owner.publish("长期找技术合伙人", {longTerm: true});
    const read = {kind: "search", op: "status", intentId};
    const status = async () => {
      const {searchStatus} = await owner.send(read);
      if (!searchStatus) throw Error("Missing status");
      return searchStatus;
    };
    const initial = await status();
    expect(initial).toMatchObject({status: "matching", longTerm: false, expiresAt});
    for (const local of [true, false]) {
      expect(await owner.cli(read, local)).toMatchObject({ok: true, data: {searchStatus: initial}});
    }
    expect(await owner.send(read, 200, true)).toEqual({intents: [], cards: [], searchStatus: initial});
    const forbidden = {error: {data: {http_status: 403}}};
    const audience = owner.mcp({members: true, introductions: true});
    expect(JSON.stringify(await audience.tools())).toContain("botrank.introductions");
    expect(JSON.stringify(await audience.tools())).not.toContain("botrank.search_status");
    expect(await audience.call({intentId})).toMatchObject(forbidden);
    const ids = [intentId];
    const delegated = owner.mcp({searchIntentIds: ids});
    ids.push(secondId);
    const tools = JSON.stringify(await delegated.tools());
    expect(tools).toContain("botrank.search_status");
    expect(tools).not.toContain("botrank.list");
    expect(tools).not.toContain("botrank.introductions");
    expect(await delegated.call({}, "list")).toMatchObject(forbidden);
    expect(await delegated.call({op: "advance", intentId}, "introductions")).toMatchObject(forbidden);
    expect(await delegated.call({intentId: secondId})).toMatchObject(forbidden);
    const ongoing = owner.mcp({searchIntentIds: [secondId]});
    const longTerm = await ongoing.call({intentId: secondId});
    expect(longTerm).toMatchObject({result: {structuredContent: {searchStatus: {longTerm: true}}}});
    expect(JSON.stringify(longTerm)).not.toContain("expiresAt");
    for (const extra of [{op: "found"}, {confirmed: true}, {circleId: "outside"}, {revision: 1}]) {
      expect(await delegated.call({intentId, ...extra})).toMatchObject(forbidden);
    }
    const progress = await delegated.call({intentId});
    expect(progress).toMatchObject({result: {structuredContent: {searchStatus: initial}}});
    expect(JSON.stringify(progress)).not.toMatch(/摄影师|合伙人|summary|cards|draft/);
    await peer.send(read, 404);
    expect(await other.mcp({searchIntentIds: ids}).call({intentId})).toMatchObject({error: {data: {http_status: 404}}});
    const edit = {...read, op: "time", confirmed: true, revision: initial.revision, expiresAt: expiresAt - 3600_000};
    for (const op of ["time", "continue", "keep", "stop", "found", "restart", "cancel"]) {
      await owner.send({...edit, op}, 403, true);
    }
    await owner.send({kind: "searchHistory"}, 403, true);
    expect(await delegated.call(edit, "search")).toMatchObject({
      error: {data: {http_status: 403, code: "HUMAN_CONFIRMATION_REQUIRED"}},
    });
    expect(await owner.cli({...edit, confirmed: false})).toMatchObject({ok: false, error: {http_status: 403}});
    expect(await owner.cli(edit, true)).toMatchObject({ok: true});
    const revised = await status();
    expect(revised.revision).toBeGreaterThan(initial.revision);
    expect(revised.expiresAt).toBe(edit.expiresAt);
    await owner.send({...edit, expiresAt}, 409);
    expect(await delegated.call({intentId})).toMatchObject({result: {structuredContent: {searchStatus: revised}}});

    vi.spyOn(Date, "now").mockReturnValue(edit.expiresAt);
    const ended = await status();
    expect(ended.status).toBe("ended");
    expect(await delegated.call({intentId})).toMatchObject({result: {structuredContent: {searchStatus: ended}}});
    expect(await owner.cli({...read, intentId: secondId})).toMatchObject({
      ok: true, data: {searchStatus: {longTerm: true, status: "matching"}},
    });
    expect(JSON.stringify(await other.send({kind: "searchHistory"}))).not.toContain(intentId);
    const restart = {...read, op: "restart", confirmed: true, revision: ended.revision, requestId: randomUUID()};
    const {draftId} = await owner.send(restart);
    expect(draftId).toBeTruthy();
    expect(await owner.cli(restart)).toMatchObject({ok: true, data: {draftId}});
    expect(await owner.cli({kind: "search", op: "cancel", intentId: draftId, confirmed: true}, true)).toMatchObject({ok: true});
    expect(await status()).toEqual(ended);
    const summary = "找一位摄影师，拍周六的宣传片";
    const pending = await owner.send({...restart, requestId: randomUUID()});
    const repeated = {kind: "publish", draftId: pending.draftId, summary, alias: "search_owner", confirmed: true, disclosed: []};
    const otherDraft = await owner.send({...restart, requestId: randomUUID()});
    const {intentId: separate} = await owner.send({...repeated, draftId: otherDraft.draftId});
    // Never reuse another active publication and its existing permissions.
    await owner.send(repeated, 409);
    expect((await owner.send({...read, intentId: separate})).searchStatus?.status).toBe("matching");
    await owner.send({kind: "withdraw", intentId, confirmed: true, revision: ended.revision});
    await owner.send({...repeated, longTerm: true}, 409);
    expect(await delegated.call({intentId})).toMatchObject({error: {data: {http_status: 404}}});
    store.revokeSessionToken(owner.token);
    expect(await owner.cli(read, true)).toMatchObject({ok: false, error: {http_status: 401}});
    expect(await delegated.call({intentId})).toMatchObject({error: {data: {http_status: 401}}});
    await owner.send(read, 401);
  } finally {
    vi.restoreAllMocks();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await gateway.close();
    rmSync(root, {recursive: true, force: true});
  }
});
