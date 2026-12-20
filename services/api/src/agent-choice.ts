import { setTimeout as wait } from "node:timers/promises";
import type { PrechatTopic } from "@botcamp/contracts";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import type { PlatformStore } from "./platform-store.js";
import { specialistEngine } from "./specialist-execution.js";

interface Choice {
  text: string;
  selector: {
    topic: PrechatTopic | "work" | "experience" | "privacy" | "decision" | "unknown";
    action: "ask" | "clarify" | "update" | "propose" | "quote" | "decline";
    requested: boolean;
    sent?: boolean;
    received?: boolean;
    aligned?: boolean;
  };
}

export async function selectApprovedReply(
  store: PlatformStore, input: {owner:string; agentId:string; allowed:()=>boolean},
  prompt: string, choices: Choice[], driver?: CloudLlmDriver,
): Promise<string | undefined> {
  const {owner, agentId} = input;
  const bot = store.projectReviews.main(owner);
  if (!bot || bot.actor_id !== agentId || !input.allowed()) return;
  const engine = specialistEngine(store,owner);
  if (!engine.available) return;
  if (engine.engine === "builtin") return choices[0]?.text;
  const valid = () => {
    try { return input.allowed() && specialistEngine(store,owner).id === engine.id; }
    catch { return false; }
  };
  // No question, answer, free-form history, account data or source text
  // ever enters the selector. Its result is an index, never a reply.
  const content = JSON.stringify({choices:choices.map(({selector},i)=>({id:i+1, ...selector}))});
  store.ledger.resolveBillingAttribution({actorId:owner, resourceDomain:"personal", domainSpaceId:"personal:"+owner,
    billingMode:"external_unobserved", checkQuota:true});
  let result: string | undefined;
  const timeout = AbortSignal.timeout(60_000);
  if (engine.engine === "local_oar") {
    const device = store.v55Execution.listDevices(owner).find(d=>d.online);
    if (!device || !valid()) return;
    const queue = store.v55Execution;
    const job = queue.enqueuePrivateTurn({ownerActorId:owner,botActorId:agentId,deviceId:device.device_id,
      expiresAt:new Date(Date.now()+60_000).toISOString(),prompt:prompt+"\n"+content},()=>!timeout.aborted && valid());
    try {
      while (!timeout.aborted && valid()) {
        const receipt = queue.read(job.jobId);
        if (receipt.status === "completed") {result = receipt.text ?? undefined; break;}
        if (receipt.status === "failed" || receipt.status === "canceled") break;
        await wait(250);
      }
    } finally {job.close();}
  } else if (bot.cloud_provider_id && driver) {
    const config = store.getCloudProviderSecretForActor(bot.cloud_provider_id,owner);
    if (!config?.api_key || !valid()) return;
    const controller = new AbortController();
    const timer = setInterval(() => { if (!valid()) controller.abort(); }, 250);
    try {
      const reply = await driver.streamCompletion({protocol:config.protocol, baseUrl:config.base_url,
        apiKey:config.api_key, model:bot.cloud_model || config.default_model, systemPrompt:prompt,
        messages:[{role:"user",content}], signal:AbortSignal.any([controller.signal,timeout])});
      result = reply.fullText;
    } finally {clearInterval(timer);}
  }
  const id = result?.trim();
  if (id && /^[1-9]$/u.test(id) && !timeout.aborted && valid()) return choices[Number(id)-1]?.text;
}
