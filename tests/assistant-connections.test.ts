import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { AssistantConnectionView } from "../services/api/src/assistant-connections.js";

let gateway: BotCampApiGateway;
let directory: string;
afterEach(() => {
  vi.useRealTimers();
  gateway.close();
  rmSync(directory, {recursive:true, force:true});
});

function runtime(family = "codex", changes: object = {}) {
  return {connector_id: "oar-" + family + "-local", state: "available", runtime_installed: true,
    authenticated: true, model_ready: true, device_online: true, observed_at: new Date().toISOString(), ...changes};
}

function fixture() {
  directory = mkdtempSync(join(tmpdir(), "assistant-connections-"));
  function open() {
    gateway = new BotCampApiGateway({platformDbPath: join(directory, "test.sqlite"), allowDevImpersonation:false,
      autoSeedPlatform:false});
    gateway.platformStore.inbox.enable();
  }
  open();
  const account = (handle: string) => gateway.platformStore.registerHumanAccount({
    handle, display_name:handle, password: randomUUID(),
  });
  const owner = account("owner_conn");
  const peer = account("peer_conn");
  const id = owner.actor.actor_id;
  const api = async (path: string, body?: object, status = 200, token = owner.session_token) => {
    const response = await gateway.dispatch({path: "/v1/platform/runner/" + path, method: body ? "POST" : "GET",
      headers: {authorization: "Bearer " + token}, ...(body ? {body} : {})});
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    return response.body as AssistantConnectionView;
  };
  const pair = (label: string) => {
    const store = gateway.platformStore;
    const pair = store.createRunnerPairIntent({ownerActorId:id, deviceLabel:label});
    const device = store.exchangeRunnerPairCode({shortCode:pair.short_code});
    const device_id = device.device_id;
    const heartbeat = async (inspections = [runtime(), runtime("claude")], extra: object = {}) => {
      const response = await gateway.dispatch({method:"POST", path:"/v1/runner/heartbeat",
        headers: {"x-device-credential":device.credential_token}, body: {runtime_inspections: inspections, ...extra}});
      expect(response.status).toBe(200);
      return response.body as {reprobe_id?: string; control_directives:string[]};
    };
    const connect = (family = "codex", status = 200) => api("assistants", {action:"connect", device_id, family}, status);
    return {device_id, heartbeat, connect};
  };
  return {id, api, pair, peer:peer.session_token, restart:()=>{gateway.close();open();}};
}

it("separates discovery, selection, project access and main agent across restarts and users", async () => {
  const {id, api, pair, peer, restart} = fixture();
  const {device_id, heartbeat, connect} = pair("Laptop");
  const store = gateway.platformStore;
  const main = store.projectReviews.main(id)?.actor_id;
  await connect("codex", 409);
  await heartbeat([runtime("codex",{model_ready:false}), runtime("claude")]);
  await connect("codex", 409);
  await heartbeat();
  expect(store.v55Execution.listBots(id)).toHaveLength(0);
  expect((await api("status")).connections).toEqual([]);
  await api("assistants", {action:"connect", device_id, family:"codex"}, 403, peer);
  await api("assistants", {action:"connect", device_id, family:"codex", owner:id}, 403);
  const [first, second] = await Promise.all([connect(), connect()]);
  expect(first).toEqual(second);
  expect(first.connections).toHaveLength(1);
  expect(first.connections[0]).toMatchObject({device_id, family:"codex", state:"available"});
  expect(store.v55Execution.listBots(id)).toHaveLength(1);
  expect(store.assistantConnections.ready(id, "claude")).toBeNull();
  const both = await connect("claude");
  expect(both.connections).toHaveLength(2);
  expect(both.assistant_devices).toHaveLength(1);
  expect(store.projectReviews.main(id)?.actor_id).toBe(main);
  expect(store.projectReviews.settings(id).scopes).toEqual([]);
  expect(store.listActiveRunnerBotJobs(id)).toEqual([]);
  expect((await api("status", undefined, 200, peer)).connections).toEqual([]);
  restart();
  expect((await api("status")).connections.map(c=>c.state)).toEqual(["offline","offline"]);
  await heartbeat();
  expect(await api("assistants")).toEqual(both);
  const old = {action:"disconnect", family:"codex", device_id, connection_id:first.connections[0]?.connection_id};
  await api("assistants", old, 403, peer);
  await api("assistants", {...old, connection_id:undefined}, 403);
  expect((await api("assistants", old)).connections).toMatchObject([{family:"claude"}]);
  const replacement = (await connect()).connections.find(c => c.family === "codex");
  expect(replacement?.connection_id).not.toBe(old.connection_id);
  expect(replacement?.bot_id).toBe(first.connections[0]?.bot_id);
  await api("assistants", old, 403);
  await api("unpair", {device_id});
  expect(await api("assistants")).toEqual({assistant_devices:[], connections:[]});
  expect(gateway.platformStore.assistantConnections.ready(id, "codex")).toBeNull();
});

it("requires a fresh, unpaused heartbeat and a targeted deep probe receipt on the selected device", async () => {
  const {id, api, pair, peer} = fixture();
  const a = pair("Laptop");
  const b = pair("Office");
  const selected = gateway.platformStore.assistantConnections;
  const state = () => selected.view(id).connections[0]?.state;
  await a.heartbeat();
  await a.connect();
  await b.heartbeat();
  await b.connect("codex", 409);
  await a.heartbeat([runtime()], {paused_locally:true});
  expect(state()).toBe("paused");
  expect(selected.ready(id, "codex")).toBeNull();
  await a.heartbeat([runtime("codex", {state:"needs_login", authenticated:false})]);
  expect(state()).toBe("needs_login");
  await a.heartbeat([runtime("claude")]);
  expect(state()).toBe("missing");
  await a.heartbeat();
  const request = {action:"reprobe", device_id:a.device_id};
  await api("control", {action:"reprobe"}, 400);
  await api("control", request, 403, peer);
  await api("control", request);
  expect(state()).toBe("checking");
  expect((await b.heartbeat()).control_directives).not.toContain("reprobe");
  const probe = await a.heartbeat();
  expect(probe.control_directives).toContain("reprobe");
  expect(probe.reprobe_id).toBeTruthy();
  await b.heartbeat([runtime()], {reprobe_id:probe.reprobe_id, reprobe_ok:true});
  await a.heartbeat();
  expect(state()).toBe("checking");
  await a.heartbeat([runtime()], {reprobe_id:probe.reprobe_id, reprobe_ok:false});
  expect(state()).toBe("unavailable");
  await api("control", request);
  const retry = await a.heartbeat();
  await a.heartbeat([runtime()], {reprobe_id:probe.reprobe_id, reprobe_ok:true});
  expect(state()).toBe("checking");
  await a.heartbeat([runtime()], {reprobe_id:retry.reprobe_id, reprobe_ok:true});
  expect(state()).toBe("available");
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(Date.now()+60_000);
  await b.heartbeat();
  expect(state()).toBe("offline");
  await a.heartbeat();
  expect(selected.ready(id, "codex")?.device_id).toBe(a.device_id);
});

it("keeps a chosen main agent, reuses an existing bot and retires only the disconnected target's scopes", async () => {
  const {id, api, pair} = fixture();
  const {device_id, heartbeat, connect} = pair("Laptop");
  const store = gateway.platformStore;
  const main = store.createBotActor({ownerActorId:id, displayName:"Main", botEngine:"local_oar", oarRuntimeFamily:"gemini"});
  store.openDraftAgent(id, main.actor_id);
  const existing = store.createBotActor({ownerActorId:id, displayName:"Code", botEngine:"local_oar", oarRuntimeFamily:"codex"});
  await heartbeat();
  expect(store.assistantConnections.ready(id,"codex")).toBeNull();
  await connect();
  const both = await connect("claude");
  expect(store.projectReviews.main(id)?.actor_id).toBe(main.actor_id);
  const codex = store.assistantConnections.ready(id,"codex");
  expect(codex?.bot_id).toBe(existing.actor_id);
  for (const {bot_id} of both.connections) {
    store.projectReviews.set(id, main.actor_id, bot_id, device_id, directory, new Date(Date.now()+60_000).toISOString());
  }
  await api("assistants", {action:"disconnect", family:"codex", device_id, connection_id:codex?.connection_id});
  await connect();
  expect(store.projectReviews.settings(id).scopes).toMatchObject([{family:"claude"}]);
  await api("unpair", {device_id});
  expect(store.projectReviews.settings(id).scopes).toEqual([]);
  expect(store.projectReviews.main(id)?.actor_id).toBe(main.actor_id);
});

it("redelivers a lost device check without extending the deadline or accepting a cached inspection", async () => {
  const { api, pair } = fixture();
  const { device_id, heartbeat } = pair("Laptop");
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  await heartbeat();
  const check = () => api("control", { action: "reprobe", device_id });
  const state = async () => (await api("status")).assistant_devices[0]?.states.codex;
  await check();
  const first = await heartbeat();
  expect(first.reprobe_id).toBeTruthy();
  // A restart can discard the heartbeat response carrying the directive.
  expect((await heartbeat()).reprobe_id).toBeUndefined();
  vi.setSystemTime(start + 6_000);
  const again = await heartbeat();
  expect(again.control_directives).toContain("reprobe");
  expect(again.reprobe_id).toBe(first.reprobe_id);
  expect(await state()).toBe("checking");
  await heartbeat([runtime()], { reprobe_id: again.reprobe_id, reprobe_ok: true });
  expect(await state()).toBe("available");

  await check();
  const second = await heartbeat();
  expect(second.reprobe_id).not.toBe(first.reprobe_id);
  vi.setSystemTime(start + 45_000);
  expect((await heartbeat()).reprobe_id).toBe(second.reprobe_id);
  vi.setSystemTime(start + 52_000);
  const late = await heartbeat([runtime()], { reprobe_id: second.reprobe_id, reprobe_ok: true });
  expect(late.reprobe_id).toBeUndefined();
  expect(await state()).toBe("unavailable");
});
