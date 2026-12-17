import { afterEach, expect, it } from "vitest";
import { CloudLlmDriver } from "../services/api/src/cloud-llm-driver.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { executeSpecialist, specialistEngine } from "../services/api/src/specialist-execution.js";

let store: PlatformStore;
afterEach(() => store?.close());

function setup() {
  store = new PlatformStore({dbPath: ":memory:", autoSeed: false});
  store.inbox.enable();
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "TestCollab!2026",
  }).actor.actor_id;
  const owner = register("writer");
  const input = {owner, text: "写一篇公众号文章", methods: ["开头先说结论", "不用表情"],
    references: ["定位是帮助独立开发者"], general: ["表达简洁"], description: "文章编辑", allowed: () => true};
  const cloud = () => {
    const provider = store.createCloudProvider({
      createdByActorId: owner, displayName: "测试", protocol: "openai_compatible",
      baseUrl: "https://model.example.com/v1", defaultModel: "model1", apiKey: "test-secret-value",
    });
    const bot = store.createBotActor({ownerActorId: owner, handle: "author", displayName: "写作",
      botEngine: "cloud_api", cloudProviderId: provider.provider_id, systemPrompt: "主助手隐私"});
    store.openDraftAgent(owner, bot.actor_id);
    const engine = specialistEngine(store, owner);
    expect(engine).toMatchObject({engine: "cloud_api", available: true});
    expect(JSON.stringify(engine)).not.toContain("test-secret-value");
    return {engineId: engine.id, provider};
  };
  const device = () => {
    const bot = store.createBotActor({ownerActorId: owner, handle: "local_agent", displayName: "本机",
      botEngine: "local_oar", oarRuntimeFamily: "codex", systemPrompt: "主助手隐私"});
    store.openDraftAgent(owner, bot.actor_id);
    expect(specialistEngine(store, owner).available).toBe(false);
    const {device_id} = store.exchangeRunnerPairCode({shortCode: store.createRunnerPairIntent({ownerActorId: owner}).short_code});
    store.v55Execution.notePoll(device_id);
    const engine = specialistEngine(store, owner);
    expect(engine).toMatchObject({engine: "local_oar", available: true});
    return {engineId: engine.id, device_id, claim: () => store.claimNextRunnerBotJob(device_id, owner, false, true).job};
  };
  return {register, owner, input, cloud, device};
}

it("keeps rule drafts local, applies allowed preferences and edits just the supplied version", async () => {
  const {input, owner} = setup();
  expect(specialistEngine(store, owner).engine).toBe("builtin");
  const {text} = await executeSpecialist(store, undefined, input);
  expect(text).toMatch(/^先说结论/u);
  expect(text).toContain("独立开发者");
  expect(text).not.toContain("💡");
  const other = await executeSpecialist(store, undefined, {...input, description: "小红书", methods: [], general: []});
  expect(other.text).toContain("💡");
  expect(other.text.length).toBeGreaterThan(text.length);
  const revision = await executeSpecialist(store, undefined, {...input, previous: text, text: "把「独立开发者」改为「创作者」"});
  expect(revision.text).toBe(text.replace("独立开发者", "创作者"));
  const shortened = await executeSpecialist(store, undefined, {...input, previous: text, text: "缩短一点"});
  expect(shortened.text.length).toBeLessThan(text.length);
  await expect(executeSpecialist(store, undefined, {...input, text: "请帮我发给同事"})).rejects.toThrow("主 Agent");
  await expect(executeSpecialist(store, undefined, {...input, allowed: () => false})).rejects.toThrow("授权");
});

it("requires a current grant and transmits a single text snapshot, with no main thread or hidden prompt", async () => {
  const {owner, input, cloud} = setup();
  const {engineId, provider} = cloud();
  const prompts: string[] = [];
  const driver = new CloudLlmDriver({fetchImpl: async (_, init) => {
    prompts.push(String(init?.body));
    return new Response('data: {"choices":[{"delta":{"content":"新稿"}}]}\n\ndata: [DONE]\n\n',
      {headers: {"content-type": "text/event-stream"}});
  }});
  await expect(executeSpecialist(store, driver, input)).rejects.toThrow("授权");
  expect(prompts).toHaveLength(0);
  const result = await executeSpecialist(store, driver, {...input, engineId, previous: "原稿"});
  expect(result).toEqual({text: "新稿", engine: "cloud_api"});
  expect(prompts[0]).toContain("原稿");
  expect(prompts[0]).toContain("表达简洁");
  expect(prompts[0]).not.toContain("主助手隐私");
  expect(prompts[0]).not.toContain("test-secret-value");
  store.updateCloudProvider(provider.provider_id, {actorId: owner, baseUrl: "https://example.org/v1"});
  await expect(executeSpecialist(store, driver, {...input, engineId})).rejects.toThrow("授权");
  expect(prompts).toHaveLength(1);
});

it("discards cloud results after revocation and never persists provider diagnostics", async () => {
  const {input, cloud} = setup();
  const {engineId} = cloud();
  let active = true;
  const driver = new CloudLlmDriver({fetchImpl: async () => {
    active = false;
    return new Response('data: {"choices":[{"delta":{"content":"迟到内容"}}]}\n\ndata: [DONE]\n\n',
      {headers: {"content-type": "text/event-stream"}});
  }});
  await expect(executeSpecialist(store, driver, {...input, engineId, allowed: () => active})).rejects.toThrow("授权");
  const broken = new CloudLlmDriver({fetchImpl: async () => {throw Error("secret vendor response");}});
  await expect(executeSpecialist(store, broken, {...input, engineId})).rejects.toThrow(/^未收到完整稿件/u);
});

it("uses only the selected owner's text-only device and erases temporary prompt and output", async () => {
  const {register, input, device} = setup();
  const {engineId, claim, device_id} = device();
  await expect(executeSpecialist(store, undefined, input)).rejects.toThrow("授权");
  const running = executeSpecialist(store, undefined, {...input, engineId});
  expect(store.claimNextRunnerBotJob(device_id, register("chenmo"), false, true).job).toBeNull();
  const job = claim();
  if (!job) throw Error("No text job");
  expect(job).toMatchObject({job_kind: "v55_text", permission_profile: "read_only_probe", task_id: null,
    thread_id: null, source_project_dir: null, input_file_manifests: []});
  expect(job.prompt).not.toContain("主助手隐私");
  expect(job.prompt).toContain("独立开发者");
  const receipt = {jobId: job.job_id, leaseEpoch: job.lease_epoch, assistantText: "本机结果"};
  expect(store.completeRunnerJob(receipt).replayed).toBe(false);
  expect(store.completeRunnerJob(receipt).replayed).toBe(true);
  expect(await running).toEqual({text: "本机结果", engine: "local_oar"});
  expect(store.getRunnerBotJob(job.job_id).prompt).toBe("");
  expect(store.v55Execution.read(job.job_id).text).toBeNull();
});

it("invalidates private snapshots before claim and at completion", async () => {
  const {input, device} = setup();
  const {engineId, claim} = device();
  let active = true;
  const turn = () => executeSpecialist(store, undefined, {...input, engineId, allowed: () => active});
  const first = turn();
  active = false;
  expect(claim()).toBeNull();
  await expect(first).rejects.toThrow("授权");
  active = true;
  const second = turn();
  const job = claim();
  if (!job) throw Error("No text job");
  active = false;
  expect(() => store.completeRunnerJob({jobId: job.job_id, leaseEpoch: job.lease_epoch, assistantText: "迟到"})).toThrow();
  await expect(second).rejects.toThrow("授权");
});
