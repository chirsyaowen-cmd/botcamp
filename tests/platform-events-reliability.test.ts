import { EventEmitter, once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { setImmediate as turn } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import {
  InMemorySharedEventBus, PlatformEventHub, SseSubscriberLimitError,
  type ExternalEventEnvelope, type PlatformEventHubOptions, type PlatformRealtimeEvent,
} from "../services/api/src/platform-events.js";

const hubs: PlatformEventHub[] = [];
function create(options?: PlatformEventHubOptions) {
  const hub = new PlatformEventHub(options);
  hubs.push(hub);
  return hub;
}
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
  vi.useRealTimers();
});

class SlowSocket extends EventEmitter {
  writableNeedDrain = false;
  writableEnded = false;
  destroyed = false;
  frames: string[] = [];
  writeHead() {}
  write(frame: string) {
    this.frames.push(frame);
    return !this.writableNeedDrain;
  }
  end() { this.writableEnded = true; }
  resume() {
    this.writableNeedDrain = false;
    this.emit("drain");
  }
  attach(hub: PlatformEventHub, options: Partial<Parameters<PlatformEventHub["attachSseStream"]>[0]> = {}) {
    return hub.attachSseStream({actorId: "reader", actorHandle: "Reader", res: this as unknown as ServerResponse, ...options});
  }
}

const message = {type:"im.message.created", senderActorId:"author", targetActorIds:["reader"],
  threadId:"thread", payload:{body:"original"}} as const;

it("maintains FIFO across reentrant publishers, throwing listeners, unsubscribe and connection churn", async () => {
  const hub = create({maxHistorySize: 4});
  const seen: number[] = [];
  hub.subscribe("reader", e => {
    if (e.seq === 1) hub.publish(message);
    throw Error("bad subscriber");
  });
  hub.subscribe("reader", e => seen.push(e.seq));
  hub.publish(message);
  expect(seen).toEqual([1, 2]);

  const peers: number[] = [];
  for (let i = 0; i < 10_000; i++) hub.subscribe(String(i), e => peers.push(e.seq));
  const old: number[] = [], fresh: number[] = [];
  const leave = hub.subscribe("reader", e => old.push(e.seq));
  hub.publish(message);
  leave();
  hub.subscribe("reader", e => fresh.push(e.seq));
  for (let i = 0; i < 100; i++) hub.publish({...message,targetActorIds:["reader","reader"]});
  await turn();
  expect(old).toEqual([]);
  expect(peers).toEqual([]);
  expect(seen).toEqual(Array.from({length:103}, (_,i)=>i+1));
  expect(fresh).toEqual(seen.slice(3));
  expect(hub.getHistoryFloor()).toBe(100);
  expect(hub.getEventsSince(99, "reader").map(e=>e.seq)).toEqual([100,101,102,103]);
  expect(hub.computeSseNegotiation({sinceSeq:98}).resetRequired).toBe(true);
  expect(hub.getEventsSince(99, "other")).toHaveLength(0);
});

it("indexes revocation by both session and owner without evicting unrelated subscriptions", () => {
  const hub = create({maxSubscribersTotal:4, maxSubscribersPerActor:3});
  const evicted: string[] = [];
  const add = (actor:string,session:string) => hub.subscribe(actor, () => {}, {
    sessionToken:session, onEvict:() => { evicted.push(session); throw Error("cannot clean up"); },
  });
  add("reader","old");
  add("reader","old");
  const leave = add("reader","kept");
  expect(()=>add("reader","excess")).toThrow(SseSubscriberLimitError);
  add("visitor","other");
  expect(()=>add("next","another")).toThrow(SseSubscriberLimitError);
  expect(hub.evictSubscribersForActorExceptSession("reader"," kept ")).toBe(2);
  expect(hub.evictSubscribersBySessionToken("old")).toBe(0);
  expect(hub.evictSubscribersBySessionToken(" kept ")).toBe(1);
  expect(hub.getActorSubscriberCount("visitor")).toBe(1);
  leave();
  leave();
  expect(hub.evictSubscribersForActor("visitor")).toBe(1);
  expect(evicted).toEqual(["old","old","kept","other"]);
  expect(hub.getSubscriberCount()).toBe(0);
});

it("re-authorizes delayed live and replayed frames and resolves the viewer's current projection at drain", () => {
  const hub = create();
  let content = "hidden-draft", allowed = true, blocked = false;
  const publish = () => hub.publish({...message, payload:{body:"private"}, transformForSubscriber:()=>({body:content})});
  publish();
  const socket = new SlowSocket();
  socket.writableNeedDrain = true;
  socket.attach(hub, {sinceSeq:0,canAccessThread:()=>allowed,isBlockedBetween:()=>blocked});
  publish();
  content = "shared-edit";
  socket.resume();
  expect(socket.frames).toHaveLength(3);
  expect(socket.frames[0]).not.toMatch(/^id:/u);
  expect(socket.frames.slice(1).every(frame => frame.includes("shared-edit"))).toBe(true);
  expect(socket.frames.join("")).not.toMatch(/private|hidden-draft/u);
  socket.writableNeedDrain = true;
  publish();
  allowed = false;
  socket.resume();
  publish();
  allowed = true;
  socket.writableNeedDrain = true;
  publish();
  blocked = true;
  socket.resume();
  publish();
  expect(socket.frames).toHaveLength(3);
  socket.emit("close");
  expect(hub.getSubscriberCount()).toBe(0);
  expect(socket.listenerCount("drain")).toBe(0);
});

it("terminates stalled, over-budget, expired, revoked and failed sockets while fast peers keep receiving", () => {
  vi.useFakeTimers();
  const hub = create({maxHistorySize:2});
  const fast = new SlowSocket();
  fast.attach(hub);
  const slow = () => {
    const s = new SlowSocket();
    s.attach(hub);
    s.writableNeedDrain = true;
    return s;
  };
  const expired = slow();
  for (let n = 0; n < 3; n++) hub.publish(message);
  expired.resume();
  const tooLarge = slow();
  hub.publish({...message,payload:{body:"深".repeat(180_000)}});
  const overfull = slow();
  for (let n = 0; n < 33; n++) hub.publish(message);
  const stalled = slow();
  const closeTransport = vi.fn();
  Object.assign(stalled, {destroy:closeTransport});
  hub.publish(message);
  vi.advanceTimersByTime(40_000);
  for (const socket of [expired,tooLarge,overfull,stalled]) expect(socket.writableEnded).toBe(true);
  expect(hub.getDroppedSlowCount()).toBe(4);
  expect(closeTransport).toHaveBeenCalledOnce();
  let valid = true;
  const revoked = new SlowSocket();
  revoked.attach(hub, {isSessionStillValid:()=>valid});
  revoked.writableNeedDrain = true;
  hub.publish(message);
  valid = false;
  revoked.resume();
  expect(revoked.frames).toHaveLength(1);
  const broken = slow();
  broken.emit("error", Error("broken connection"));
  expect(hub.getSubscriberCount()).toBe(1);
  expect(fast.frames.filter(f => f.includes("im.message.created"))).toHaveLength(39);
  hub.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("never puts a privileged unprojected body on a bus, including public reactions", () => {
  const bus = new InMemorySharedEventBus();
  const a = create({externalBus:bus});
  const b = create({externalBus:bus});
  const wire: ExternalEventEnvelope[] = [];
  bus.subscribe(hint => wire.push(hint));
  const peer: PlatformRealtimeEvent[] = [];
  b.subscribe("reader", e=>peer.push(e));
  a.publish({ type:"social.post.updated",targetActorIds:null,payload:{body:"private"},
    transformForSubscriber: actor=>({body:actor}) });
  expect(wire).toHaveLength(1);
  expect(peer).toHaveLength(1);
  expect(JSON.stringify([wire,peer])).not.toContain("private");
});

it("handles concurrent HTTP streams, replay under queued load and cleanup after network disconnect", async () => {
  const hub = create();
  const server = createServer((req,res) => {
    hub.attachSseStream({res,actorId:req.url === "/reader"?"reader":"other",actorHandle:"test"});
  });
  const stop = new AbortController();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Expected TCP address");
    const base = "http://127.0.0.1:"+address.port;
    const peers = await Promise.all(Array.from({length:40},async (_,i)=>{
      const response = await fetch(base+(i%2 ? "/other" : "/reader"),{signal:stop.signal});
      if (!response.body) throw Error("Expected SSE response");
      return response.body.getReader();
    }));
    expect(hub.getSubscriberCount()).toBe(40);
    hub.publish(message);
    const replay = new SlowSocket();
    replay.attach(hub,{sinceSeq:0});
    hub.publish({type:"profile.updated",payload:{done:true}});
    await Promise.all(peers.map(async (reader,i)=>{
      let buffer = "";
      while (!buffer.includes("profile.updated")) {
        const chunk = await reader.read();
        if (chunk.done) throw Error("Premature close");
        buffer += Buffer.from(chunk.value).toString();
      }
      expect(buffer.includes("original")).toBe(i%2===0);
      expect(buffer.match(/event: im.message.created/gu)?.length ?? 0).toBe(i%2===0 ? 1 : 0);
    }));
    expect(replay.frames.filter(f=>f.includes("original"))).toHaveLength(1);
    replay.emit("close");
    stop.abort();
    await vi.waitFor(()=>expect(hub.getSubscriberCount()).toBe(0));
  } finally {
    stop.abort();
    hub.close();
    server.closeAllConnections();
    server.close();
  }
}, 15_000);

it("skips retracted frames without losing later messages during a paused replay", () => {
  const hub = create();
  for (const id of ["first", "removed", "next"]) {
    hub.publish({...message, payload: {message: {message_id: id}}});
  }
  const stream = new SlowSocket();
  stream.writableNeedDrain = true;
  stream.attach(hub, {sinceSeq: 0});
  hub.forgetMessages(["removed"]);
  hub.publish({...message, payload: {message: {message_id: "newer"}}});
  stream.resume();
  const output = stream.frames.join("");
  expect(output).not.toContain('"removed"');
  expect(output).toMatch(/"first"[\s\S]*"next"[\s\S]*"newer"/);
  expect(stream.writableEnded).toBe(false);
  stream.emit("close");
});

it("resumes a replay larger than the live queue before any newer messages and filters rescinded entries", () => {
  const hub = create();
  for (let i=0; i<256; i++) hub.publish({...message,threadId:i%2?"kept":"revoked"});
  let revoked = false;
  const stream = new SlowSocket();
  stream.writableNeedDrain = true;
  stream.attach(hub,{sinceSeq:0,canAccessThread:t=>!revoked || t!=="revoked"});
  hub.publish({...message,threadId:"kept"});
  revoked = true;
  stream.resume();
  const ids = stream.frames.slice(1).map(frame=>Number(frame.match(/^id: (\d+)/u)?.[1]));
  expect(ids).toEqual([...Array.from({length:128}, (_,i)=>(i+1)*2),257]);
  expect(hub.getDroppedSlowCount()).toBe(0);
  stream.emit("close");
  const reset = new SlowSocket();
  reset.attach(hub,{sinceSeq:7,lastEpoch:"previous-process"});
  expect(reset.frames).toHaveLength(1);
  expect(reset.frames[0]).toContain('"reset_required":true');
  expect(reset.frames[0]).toContain("id: 257");
});

it("does not widen an audience if a local callback changes the input before the bus is notified", () => {
  const bus = new InMemorySharedEventBus();
  const a = create({externalBus:bus});
  const b = create({externalBus:bus});
  const recipients = ["reader"];
  a.subscribe("reader",()=>recipients.push("outside"));
  const remote: string[] = [];
  b.subscribe("outside",()=>remote.push("outside"));
  b.subscribe("reader",()=>remote.push("reader"));
  a.publish({...message,targetActorIds:recipients});
  expect(remote).toEqual(["reader"]);
});

it("never broadcasts private events when audience resolution is empty or unavailable", () => {
  const bus = new InMemorySharedEventBus();
  const hub = create({externalBus:bus});
  const wire: ExternalEventEnvelope[] = [];
  bus.subscribe(e => wire.push(e));
  const seen: PlatformRealtimeEvent[] = [];
  hub.subscribe("anyone", e => seen.push(e));
  for (const type of ["workspace.task.updated","cli.memory.updated","im.thread.updated","screening.session.updated"] as const) {
    hub.publish({ type, payload:{body:"private"} });
    hub.publish({ type, targetActorIds:null, payload:{body:"private"} });
    hub.publish({ type, targetActorIds:[], payload:{body:"private"} });
  }
  expect(wire).toHaveLength(0);
  expect(seen).toHaveLength(0);
  expect(hub.getEventsSince(0,"anyone")).toHaveLength(0);
});

it("honors post visibility and silent group projections supplied at construction on live and replay", () => {
  const hub = create({
    canReadPost: () => false,
    isBlockedBetween: () => true,
    quietGroupMessage: () => ({silent:true}),
  });
  const delivered: unknown[] = [];
  hub.subscribe("reader", event => delivered.push(event.payload));
  hub.publish({type:"social.post.created", payload:{post:{post_id:"hidden"}}});
  hub.publish(message);
  expect(delivered).toEqual([{silent:true}]);
  expect(hub.getEventsSince(0,"reader").map(event => event.payload)).toEqual(delivered);
});

it("forgets streaming body deltas that only carry the top-level message ID", () => {
  const hub = create();
  const delta = {type:"im.message.updated", threadId:"room", targetActorIds:["reader"]} as const;
  hub.publish({...delta, payload:{update_kind:"stream_delta", message_id:"draft", body:"discarded bytes"}});
  hub.publish({...delta, payload:{update_kind:"stream_delta", message_id:"kept", body:"other text"}});
  hub.publish({...delta, payload:{update_kind:"retracted", message_id:"draft"}});
  expect(hub.getEventsSince(0,"reader").map(e => e.payload)).toEqual([
    {update_kind:"stream_delta", message_id:"kept", body:"other text"},
    {update_kind:"retracted", message_id:"draft"},
  ]);
});
