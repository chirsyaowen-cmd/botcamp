import { once } from "node:events";
import { request } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway, type BotCampApiGatewayOptions } from "../services/api/src/index.js";

const cleanups: (()=>void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length) cleanups.pop()?.();
});

async function start(httpCapacity: BotCampApiGatewayOptions["httpCapacity"] = {}) {
  const api = new BotCampApiGateway({platformDbPath:":memory:",autoSeedPlatform:false,httpCapacity});
  const server = api.createNodeHttpServer();
  cleanups.push(() => { server.close(); server.closeAllConnections(); api.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing loopback listener");
  const origin = "http://127.0.0.1:" + address.port;
  const send = (path:string,body?:string) => fetch(origin+path, body===undefined?{}:{
    method:"POST",body,headers:{"content-type":"application/json","x-correlation-id":"test-pressure"},
  });
  const metrics = async () => (await send("/metrics")).text();
  function writing() {
    const client = request(origin+"/test", {method:"POST"});
    client.on("error", () => { /* intentional disconnect */ });
    cleanups.push(() => client.destroy());
    client.write("12345");
    return client;
  }
  return { api, send, metrics, writing };
}

it("bounds concurrent uploads, keeps health reachable and returns capacity on disconnect",async()=>{
  const {metrics,send,writing}=await start({maxRequests:1});
  const slow=writing();
  await vi.waitFor(async()=>expect(await metrics()).toContain("botcamp_http_body_bytes 5\n"));
  const busy=await send("/v1/platform/auth/register","{}");
  expect(busy.status).toBe(503);
  expect(busy.headers.get("retry-after")).toBe("1");
  expect(await busy.json()).toMatchObject({error:{correlation_id:"test-pressure",retryable:true,code:"RATE_LIMITED"}});
  expect((await send("/readyz")).status).toBe(200);
  expect(await metrics()).toContain("botcamp_http_overload_total 1\n");
  slow.destroy();
  await vi.waitFor(async()=>expect(await metrics()).toContain("botcamp_http_body_bytes 0\n"));
  expect((await send("/v1/platform/auth/register","{")).status).toBe(400);
});

it("enforces aggregate bytes across chunked bodies independently of the single-body limit",async()=>{
  const {metrics,send,writing}=await start({maxBodyBytes:9});
  const slow=writing();
  await vi.waitFor(async()=>expect(await metrics()).toContain("botcamp_http_body_bytes 5\n"));
  expect((await send("/test","12345")).status).toBe(503);
  const second=writing();
  const [res]=await once(second,"response");
  expect(res.statusCode).toBe(503);
  res.resume();
  expect(await metrics()).toContain("botcamp_http_body_bytes 5\n");
  slow.destroy();
  await vi.waitFor(async()=>expect(await metrics()).toContain("botcamp_http_body_bytes 0\n"));
  const tooLarge=await send("/v1/memory-sync/inbox","a".repeat(128*1024+1));
  expect(tooLarge.status).toBe(413);
  expect(tooLarge.headers.get("retry-after")).toBeNull();
});

it("does not admit a second write when a client disconnects during the first dispatch",async()=>{
  const {api,send,writing,metrics}=await start({maxRequests:1});
  const pending=Promise.withResolvers<boolean>();
  const handler=vi.spyOn(api,"handleRawHttpRequest").mockImplementationOnce(async()=>{
    await pending.promise;
    return {status:200,body:{}};
  });
  const client=writing();
  client.end();
  await vi.waitFor(()=>expect(handler).toHaveBeenCalledTimes(1));
  const closed = new Promise<void>(resolve => client.once("close", resolve));
  client.destroy();
  await closed;
  expect((await send("/test","{}")).status).toBe(503);
  pending.resolve(true);
  await vi.waitFor(async()=>expect(await metrics()).toContain("botcamp_http_body_bytes 0\n"));
  expect((await send("/test","{")).status).toBe(400);
});
