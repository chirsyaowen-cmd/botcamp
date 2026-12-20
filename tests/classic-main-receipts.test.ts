import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { platformApi, privateTurnNotice } from "../apps/web/src/client/api.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("distinguishes main-agent approvals and private lookup replies from accepted IM messages", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
  try {
    const store = gateway.platformStore;
    store.inbox.enable();
    const account = store.registerHumanAccount({handle:"classic_author", display_name:"Author", password:randomUUID()});
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const result = await gateway.dispatch({method:"POST", path,
        headers:{authorization:"Bearer " + account.session_token}, body:JSON.parse(String(init.body))});
      return Response.json(result.body, {status:result.status});
    });
    const {thread} = await platformApi.openMainAgent();
    const send = (body:string) => platformApi.sendMessage(thread.thread_id, {
      body, main_agent:true, client_message_id:randomUUID(),
    });
    const approval = await send("让 Codex 总结本周项目变更");
    expect(approval).toMatchObject({status:"awaiting_approval",assistant_request:{state:"pending"}});
    if (approval.message) throw Error("Unexpected IM message");
    expect(privateTurnNotice(approval)).toContain("授权");
    expect(store.listActiveRunnerBotJobs(account.actor.actor_id)).toHaveLength(0);
    const lookup = await send("查找昨天的面试邀请函");
    if (lookup.message) throw Error("Lookup entered the transcript");
    expect(privateTurnNotice(lookup)).toContain("没有找到");
    expect(await send("你好")).toMatchObject({message:{body:"你好"}});
    await gateway.botOrchestrator.waitForIdle();
  } finally {
    vi.unstubAllGlobals();
    gateway.close();
  }
});

it("keeps malformed and unexpected receipts retryable instead of acknowledging the message", async () => {
  const send = (main_agent: boolean) => platformApi.sendMessage("thread", {
    body:"hello", main_agent, client_message_id:"same-id",
  });
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  try {
    for (const data of ["", "null", "{}", '{"message":{}}', '{"status":"awaiting_approval"}']) {
      fetch.mockResolvedValueOnce(new Response(data));
      await expect(send(true)).rejects.toMatchObject({name:"ApiConnectionError"});
    }
    fetch.mockResolvedValueOnce(Response.json({status:"final", body:"private"}));
    await expect(send(false)).rejects.toMatchObject({name:"ApiConnectionError"});
  } finally {
    vi.unstubAllGlobals();
  }
});
