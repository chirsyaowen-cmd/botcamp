// After pnpm build: node docs/qa/network-scale.mjs [connections per site] [sites].
// Multiple sites share only timing barriers. Each has its own temporary SQLite store.
// One socket per loopback HTTP subscriber. Split the gateway and client so
// neither process needs two file descriptors per stream. Never use real data.
import { strict as assert } from "node:assert";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { Agent, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const host = "127.0.0.1";
const path = "/v1/platform/events";
const streams = Number(process.argv[2] ?? 10_000);
assert(Number.isInteger(streams) && streams >= 100 && streams <= 12_000 && streams % 100 === 0,
  "Supply a multiple of 100 from 100 to 12000");
const sites = Number(process.argv[3] ?? 1);
assert(Number.isInteger(sites) && sites >= 1 && sites <= 10, "Supply 1 to 10 sites");
const phases = sites===1 ? ["connected","target","broadcast","barrier"]
  : ["connected","target","broadcast","target","broadcast","barrier"];
const accountCount = 100;
const perActor = streams / accountCount;
const now = () => Number(process.hrtime.bigint()) / 1e6;
const ms = x => Number(x.toFixed(3));
const handle = i => "network_test_" + i;
const profile = () => {
  const cpu = process.cpuUsage();
  return { peakRssKiB:process.resourceUsage().maxRSS, cpuMs:ms((cpu.user+cpu.system)/1000) };
};
const distribution = values => {
  assert.equal(values.length, streams);
  values.sort((a,b) => a-b);
  const p = n => ms(values[Math.ceil(values.length*n)-1]);
  return { n:values.length, p50:p(.5), p95:p(.95), p99:p(.99), max:p(1) };
};

async function serve() {
  const { BotCampApiGateway } = await import("../../services/api/dist/index.js");
  const gateway = new BotCampApiGateway({
    deploymentMode:"saas", cleanWorkspaceBootstrap:true, autoSeedPlatform:false, allowDevImpersonation:false,
    platformDbPath:join(process.cwd(),"synthetic.sqlite"),
  });
  const hub = gateway.platformEvents;
  const server = gateway.createNodeHttpServer();
  const connections = () => new Promise((resolve,reject) =>
    server.getConnections((err,n) => err ? reject(err) : resolve(n)));
  try {
    const people = Array.from({length:accountCount}, (_,i) => gateway.platformStore.registerHumanAccount({
      handle:handle(i), display_name:handle(i), password:randomUUID()+"xW!",
    }));
    server.listen(0,host);
    await once(server,"listening");
    // Ephemeral bearer credentials are sent only over inherited local IPC.
    process.send({port:server.address().port, tokens:people.map(p=>p.session_token)});
    let peakConnections = 0;
    for (;;) {
      const [action] = await once(process,"message");
      if (action === "close") break;
      assert.equal(hub.getSubscriberCount(),streams);
      const connected = await connections();
      peakConnections = Math.max(peakConnections,connected);
      assert.equal(connected,streams);
      for (const {actor} of people) assert.equal(hub.getActorSubscriberCount(actor.actor_id),perActor);
      if (action === "target") {
        for (const [recipient,{actor}] of people.entries()) {
          hub.publish({type:"workspace.task.updated",targetActorIds:[actor.actor_id],
            payload:{action,recipient,stamp:now()}});
        }
      } else {
        assert(action === "broadcast" || action === "barrier");
        hub.publish({type:"profile.updated",targetActorIds:null,payload:{action,stamp:now()}});
      }
    }
    const deadline = now()+30_000;
    while ((hub.getSubscriberCount() || await connections()) && now()<deadline) await sleep(20);
    assert.equal(hub.getSubscriberCount(),0);
    assert.equal(await connections(),0);
    assert.equal(hub.getDroppedSlowCount(),0);
    for (const {actor} of people) assert.equal(hub.getActorSubscriberCount(actor.actor_id),0);
    process.send({ ...profile(), peakConnections, activeAfterClose:hub.getSubscriberCount(), socketsAfterClose:await connections(),
      slowDrops:hub.getDroppedSlowCount(), limits:hub.getSubscriberLimits() });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    gateway.close();
  }
}

const workspace = () => mkdtempSync(join(tmpdir(),"botcamp-network-"));
const worker = (role,root) => fork(import.meta.filename,[String(streams),String(sites),role],{
  cwd:root, execArgv:[], env:{HOME:root,TMPDIR:root,PATH:process.env.PATH,BOTCAMP_DISABLE_RUNNER:"1"},
  stdio:["ignore","ignore",role==="client"?"inherit":"ignore","ipc"],
});

async function client() {
  const root = workspace();
  const server = worker("gateway",root);
  // SSE already emits a heartbeat every 20 s. Leave TCP probing for connections
  // idle beyond that interval. The Node agent otherwise probes every idle
  // socket after 1 s, even during the shared heartbeat observation window.
  const agent = new Agent({keepAlive:true,keepAliveMsecs:30_000,maxSockets:streams});
  const failure = Promise.withResolvers();
  let closing = false, firstFailure = true;
  const failed = (phase,code) => {
    if (firstFailure && !closing) {
      const category = ["ECONNRESET","ETIMEDOUT","EPIPE","EADDRNOTAVAIL","EMFILE"].includes(code) ? code : "stream";
      process.stderr.write(JSON.stringify({phase:Number.isInteger(phase) ? phase : null, category})+"\n");
      firstFailure = false;
    }
    failure.reject(Error("Stream, identity or delivery invariant failed"));
  };
  if (sites>1) process.once("disconnect",failed);
  process.once("SIGINT",failed);
  process.once("SIGTERM",failed);
  const exit = once(server,"exit");
  const started = now();
  const timer = globalThis.setTimeout(failed,240_000);
  let finished = false;
  server.on("exit", () => { if (!finished) failed(); });
  const race = task => Promise.race([failure.promise,task]);
  try {
    const [{port,tokens}] = await race(once(server,"message"));
    assert.equal(tokens.length,accountCount);
    const anonymousStatus = await race(new Promise((resolve,reject) => {
      get({host,port,path,agent:false},response => {
        if (response.statusCode !== 401) reject(Error("Anonymous request accepted"));
        response.once("close",()=>resolve(response.statusCode));
        response.resume();
      }).once("error",reject);
    }));
    const latencies = phases.map(()=>[]);
    const heartbeats = new Set();
    const heartbeat = Promise.withResolvers();
    let duplicate = 0, wrongRecipient = 0;
    const expected = {connected:"connected",target:"workspace.task.updated",broadcast:"profile.updated",barrier:"profile.updated"};
    const counts = phases.map(()=>0);
    const complete = phases.map(()=>Promise.withResolvers());
    const open = i => new Promise(resolve => {
      const owner = i % accountCount;
      const start = now();
      let phase = 0, previous = -1, buffer = "";
      const disconnected = err => { if (!closing) failed(phase,err?.code); };
      const req = get({host,port,path,agent,headers:{authorization:"Bearer "+tokens[owner]}},response => {
        if (response.statusCode !== 200 || !response.headers["content-type"]?.startsWith("text/event-stream")) return failed(phase);
        response.on("error",disconnected).on("close",disconnected);
        response.setEncoding("utf8");
        response.on("data",chunk => {
          buffer += chunk;
          for (let end; (end=buffer.indexOf("\n\n"))>=0;) {
            const frame = buffer.slice(0,end);
            buffer = buffer.slice(end+2);
            if (frame.startsWith(":")) {
              if (sites>1 && phase===3 && frame===": keepalive" && heartbeats.add(i).size===streams) heartbeat.resolve();
              continue;
            }
            try {
              const event = JSON.parse(frame.split("\ndata: ")[1]);
              if (event.seq<=previous || phase>=phases.length) {
                duplicate++;
                return failed(phase);
              }
              if (event.type!==expected[phases[phase]]) return failed(phase);
              previous = event.seq;
              if (!phase) {
                if (event.payload.handle!==handle(owner)) return failed(phase);
                latencies[phase].push(now()-start);
                resolve();
              } else {
                const {action,recipient,stamp} = event.payload;
                if (action!==phases[phase] || !Number.isFinite(stamp)) return failed(phase);
                if (action==="target" && recipient!==owner) {
                  wrongRecipient++;
                  return failed(phase);
                }
                latencies[phase].push(now()-stamp);
              }
              if (++counts[phase]===streams) complete[phase].resolve();
              phase++;
            } catch { return failed(phase); }
          }
        });
      });
      req.once("error",disconnected);
    });
    const ramp = now();
    for (let i=0; i<streams; i+=100) {
      await race(Promise.all(Array.from({length:100}, (_,k)=>open(i+k))));
    }
    const rampMs = ms(now()-ramp);
    const sync = async step => {
      process.send(step);
      assert.equal((await race(once(process,"message")))[0],step);
    };
    for (let phase=1; phase<=phases.length; phase++) {
      if (sites>1) {
        if (phase===3) {
          await sync("hold");
          await race(heartbeat.promise);
        }
        await sync(phase);
      }
      if (phase===phases.length) break;
      server.send(phases[phase]);
      await race(complete[phase].promise);
    }
    const missing = counts.reduce((sum,n)=>sum+Math.max(0,streams-n),0);
    assert.equal(duplicate+wrongRecipient+missing,0);
    assert(counts.every(n=>n===streams));
    const teardown = now();
    closing = true;
    const summary = once(server,"message");
    agent.destroy();
    server.send("close");
    const [gateway] = await race(summary);
    finished = true;
    assert.equal((await race(exit))[0],0);
    return {node:process.version, synthetic:true, network:"loopback HTTP SSE", storage:"sqlite",
      accounts:accountCount, streamsPerSession:perActor, peakConnections:gateway.peakConnections, anonymousStatus,
      eventSource:"gateway.platformEvents.publish", targeted:counts[1], broadcast:counts[2], barriers:counts.at(-1),
      ...(sites>1 && {heartbeatStreams:heartbeats.size, afterHeartbeat:{targeted:counts[3],broadcast:counts[4],
        latencyMs:{target:distribution(latencies[3]),broadcast:distribution(latencies[4])}}}),
      duplicate, wrongRecipient, missing, rampMs, closeMs:ms(now()-teardown), totalMs:ms(now()-started),
      latencyMs:{connect:distribution(latencies[0]),target:distribution(latencies[1]),broadcast:distribution(latencies[2])},
      gateway,client:profile()};
  } finally {
    globalThis.clearTimeout(timer);
    closing = true;
    agent.destroy();
    if (server.exitCode===null && !server.signalCode) server.kill();
    await exit;
    rmSync(root,{recursive:true,force:true});
  }
}

async function coordinate() {
  const started = now(), children = [], exits = [], roots = [];
  const failure = Promise.withResolvers();
  const fail = () => failure.reject(Error("Site interrupted"));
  const race = task => Promise.race([failure.promise,task]);
  const receive = () => race(Promise.all(children.map(c=>once(c,"message").then(([data])=>data))));
  process.once("SIGINT",fail);
  process.once("SIGTERM",fail);
  try {
    for (let i=0; i<sites; i++) {
      const root = workspace();
      roots.push(root);
      const c = worker("client",root);
      children.push(c);
      let reported = false;
      c.on("error",fail);
      c.on("message",message=>{ if (message?.gateway) reported = true; });
      exits.push(new Promise(resolve=>{
        if (!c.pid) return resolve(); // Spawn failure reports via "error" only.
        c.once("exit",code=>{
          if (code!==0 || !reported) fail();
          resolve();
        });
      }));
    }
    let ready, holdMs;
    for (let phase=1; phase<=phases.length; phase++) {
      if (phase===3) {
        assert((await receive()).every(value=>value==="hold"));
        const hold = now();
        await race(sleep(20_001,undefined,{ref:false}));
        holdMs = ms(now()-hold);
        for (const c of children) c.send("hold");
      }
      assert((await receive()).every(value=>value===phase));
      if (phase===1) ready = now();
      for (const c of children) c.send(phase);
    }
    const allConnectedMs = ms(now()-ready);
    const results = await receive();
    await race(Promise.all(exits));
    const sum = read => results.reduce((n,r)=>n+read(r),0);
    const totals = (...fields) => Object.fromEntries(fields.map(f=>[f,sum(r=>r[f])]));
    const resources = key => ({
      sumOfPeakRssKiB:sum(r=>r[key].peakRssKiB), cpuMs:ms(sum(r=>r[key].cpuMs)),
    });
    return {node:process.version, synthetic:true, network:"loopback HTTP SSE", storage:"independent sqlite per site",
      sites, streamsPerSite:streams, streamsPerSession:perActor, holdMs, allConnectedMs, totalMs:ms(now()-started),
      ...totals("accounts","peakConnections","targeted","broadcast","heartbeatStreams","barriers","duplicate","wrongRecipient","missing"),
      afterHeartbeat:{targeted:sum(r=>r.afterHeartbeat.targeted),broadcast:sum(r=>r.afterHeartbeat.broadcast)},
      gateway:{...resources("gateway"),activeAfterClose:sum(r=>r.gateway.activeAfterClose),
        socketsAfterClose:sum(r=>r.gateway.socketsAfterClose), slowDrops:sum(r=>r.gateway.slowDrops)},
      client:resources("client"), results};
  } finally {
    for (const c of children) if (c.connected) c.disconnect();
    const watchdog = globalThis.setTimeout(()=>children.forEach(c=>c.kill("SIGKILL")),10_000);
    await Promise.all(exits);
    globalThis.clearTimeout(watchdog);
    for (const root of roots) rmSync(root,{recursive:true,force:true});
  }
}

if (process.send && process.argv[4]==="gateway") {
  const stop = () => process.exit();
  process.once("disconnect",stop);
  await serve();
  process.off("disconnect",stop);
  process.disconnect();
} else {
  try {
    if (process.send && process.argv[4]==="client") process.send(await client());
    else process.stdout.write(JSON.stringify(await (sites>1 ? coordinate() : client()))+"\n");
  } catch {
    process.stderr.write("Network scale verification failed. No credentials or response bodies logged.\n");
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect();
  }
}
