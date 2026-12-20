import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import { computeCampProsperity } from "../services/api/src/camp-village.js";
import {
  BotCampApiGateway,
  type CampHarvestView,
  type CampOverviewView,
  type CampProsperityView,
  type CampVillagerCustomizationCatalog,
  type PlatformRealtimeEvent,
  type PublicActorView,
  type ScreeningSessionView,
  type VillagerAvatarSpec,
  type VillagerLiveActivityView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `botcamp-v11-s1-${prefix}-`),
  );
  tempDirs.push(dir);
  return dir;
}

function createChunkedSseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

async function registerHuman(
  gateway: BotCampApiGateway,
  params: {
    readonly handle: string;
    readonly display_name: string;
    readonly bio?: string;
    readonly role_title?: string;
  },
): Promise<{
  readonly token: string;
  readonly actor: PublicActorView;
  readonly headers: Record<string, string>;
}> {
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/platform/auth/register",
    body: { password: "TestPassword123!", ...params },
  });
  expect(res.status).toBe(201);
  const data = res.body as {
    readonly session_token: string;
    readonly actor: PublicActorView;
  };
  return {
    token: data.session_token,
    actor: data.actor,
    headers: { authorization: `Bearer ${data.session_token}` },
  };
}

async function sendRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
  families: readonly ("antigravity" | "claude" | "codex")[] = ["antigravity"],
): Promise<void> {
  const nowIso = new Date().toISOString();
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      runtime_inspections: families.map((family) => ({
        connector_id: `oar-${family}-local`,
        state: "available",
        runtime_installed: true,
        authenticated: true,
        model_ready: true,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控只读复核沙箱",
        adapter_version: "0.2.0",
        runtime_version: "1.6.0",
        observed_at: nowIso,
      })),
    },
  });
  expect(res.status).toBe(200);
}

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BotCamp v1.1 Step C1 (TASK-V11-STEP1): Cozy Camp Village Villager Engine, Live 6-Zone Activity & Harvest Ledger", () => {
  it("1) accurately parses Chinese villager prompts, provides builtin presets & starter harvests, and persists custom outfit patches", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };

    // 1a. Verify starter overview for @alice: builtin presets + 6 zones + 2 uncollected harvests + 30 leaves
    const initialRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/camp/overview",
      headers: aliceHeaders,
    });
    expect(initialRes.status).toBe(200);
    const initialOverview = initialRes.body as CampOverviewView;

    expect(initialOverview.zones.length).toBe(6);
    expect(initialOverview.zones.map((z) => z.zone)).toEqual(
      expect.arrayContaining([
        "tea_patio",
        "round_table",
        "oak_library",
        "easel_deck",
        "craft_workshop",
        "campfire_lawn",
      ]),
    );
    const zoneLabelById = new Map(
      initialOverview.zones.map((z) => [z.zone, z.label_zh]),
    );
    expect(zoneLabelById.get("tea_patio")).toBe("初筛接待驿站");
    expect(zoneLabelById.get("round_table")).toBe("圆桌洽谈茶寮");
    expect(zoneLabelById.get("oak_library")).toBe("资料阅览书屋");
    expect(zoneLabelById.get("easel_deck")).toBe("灵感创意花房");
    expect(zoneLabelById.get("craft_workshop")).toBe("造物研发工坊");
    expect(zoneLabelById.get("campfire_lawn")).toBe("中央篝火广场");
    expect(initialOverview.catalog.species.length).toBe(10);
    expect(initialOverview.catalog.hats.length).toBe(9);
    expect(initialOverview.catalog.outfits.length).toBe(6);
    expect(initialOverview.catalog.props.length).toBe(8);

    const byHandle = new Map(
      initialOverview.villagers.map((v) => [v.handle, v]),
    );
    expect(byHandle.get("guide")?.villager.species).toBe("raccoon");
    expect(byHandle.get("guide")?.villager.hat).toBe("explorer_cap");
    expect(byHandle.get("guide")?.villager.outfit).toBe("cape");
    expect(byHandle.get("guide")?.villager.prop).toBe("lantern");

    expect(byHandle.get("laozhang_hr")?.villager.species).toBe("orange_cat");
    expect(byHandle.get("laozhang_hr")?.villager.hat).toBe("chef_hat");
    expect(byHandle.get("laozhang_hr")?.villager.outfit).toBe("apron");
    expect(byHandle.get("laozhang_hr")?.villager.prop).toBe("ladle");

    expect(byHandle.get("suqing_desk")?.villager.species).toBe("bunny");
    expect(byHandle.get("suqing_desk")?.villager.hat).toBe("beret");
    expect(byHandle.get("suqing_desk")?.villager.outfit).toBe("cardigan");
    expect(byHandle.get("suqing_desk")?.villager.prop).toBe("clipboard");

    expect(byHandle.get("screening_helper")?.villager.species).toBe("capybara");
    expect(byHandle.get("screening_helper")?.villager.hat).toBe("leaf_crown");
    expect(byHandle.get("screening_helper")?.villager.prop).toBe("teacup");

    expect(byHandle.get("agy_coder")?.villager.species).toBe("shiba");
    expect(byHandle.get("agy_coder")?.villager.hat).toBe("glasses");
    expect(byHandle.get("agy_coder")?.villager.outfit).toBe("overalls");
    expect(byHandle.get("agy_coder")?.villager.prop).toBe("laptop");

    expect(byHandle.get("agy_reviewer")?.villager.species).toBe("owl");
    expect(byHandle.get("agy_reviewer")?.villager.hat).toBe("glasses");
    expect(byHandle.get("agy_reviewer")?.villager.outfit).toBe("vest");
    expect(byHandle.get("agy_reviewer")?.villager.prop).toBe("magnifier");

    // Verify lively 6-zone ambient showcase on fresh load (all 6 zones populated!)
    expect(byHandle.get("laozhang_hr")?.activity.zone).toBe("tea_patio");
    expect(byHandle.get("laozhang_hr")?.activity.activity_kind).toBe("screening");
    expect(byHandle.get("agy_reviewer")?.activity.zone).toBe("round_table");
    expect(byHandle.get("agy_reviewer")?.activity.activity_kind).toBe("negotiating");
    expect(byHandle.get("agy_reviewer")?.activity.partner_bot_handle).toBe("claude_reviewer");
    expect(byHandle.get("claude_reviewer")?.activity.zone).toBe("round_table");
    expect(byHandle.get("claude_reviewer")?.activity.partner_bot_handle).toBe("agy_reviewer");
    expect(byHandle.get("deepseek_analyst")?.activity.zone).toBe("oak_library");
    expect(byHandle.get("deepseek_analyst")?.activity.activity_kind).toBe("researching");
    expect(byHandle.get("suqing_desk")?.activity.zone).toBe("easel_deck");
    expect(byHandle.get("suqing_desk")?.activity.activity_kind).toBe("creating");
    expect(byHandle.get("agy_coder")?.activity.zone).toBe("craft_workshop");
    expect(byHandle.get("agy_coder")?.activity.activity_kind).toBe("coding");
    expect(byHandle.get("guide")?.activity.zone).toBe("campfire_lawn");
    expect(byHandle.get("guide")?.activity.activity_kind).toBe("idle");
    expect(byHandle.get("screening_helper")?.activity.zone).toBe("campfire_lawn");
    expect(byHandle.get("screening_helper")?.activity.activity_kind).toBe("idle");

    // Pre-seeded starter prosperity (30 leaves) & 2 uncollected harvests for @alice
    expect(initialOverview.prosperity.leaves_points).toBe(30);
    expect(initialOverview.prosperity.level).toBe(1);
    expect(initialOverview.prosperity.level_title).toContain("暖风木屋");
    expect(
      computeCampProsperity({ leavesPoints: 0, harvestedCount: 0, uncollectedCount: 0 })
        .level_title,
    ).toBe("Lv.1 暖风木屋");
    expect(
      computeCampProsperity({ leavesPoints: 50, harvestedCount: 2, uncollectedCount: 0 })
        .level_title,
    ).toBe("Lv.2 溪畔工坊");
    expect(
      computeCampProsperity({ leavesPoints: 120, harvestedCount: 5, uncollectedCount: 0 })
        .level_title,
    ).toBe("Lv.3 繁花协作镇");
    expect(
      computeCampProsperity({ leavesPoints: 240, harvestedCount: 10, uncollectedCount: 0 })
        .level_title,
    ).toBe("Lv.4 星光创造岛");
    expect(initialOverview.prosperity.uncollected_count).toBe(2);
    expect(
      initialOverview.uncollected_harvests.some(
        (h) => h.badge_emoji === "🍑" && h.reward_leaves === 25,
      ),
    ).toBe(true);
    expect(
      initialOverview.uncollected_harvests.some(
        (h) => h.badge_emoji === "💌" && h.reward_leaves === 10,
      ),
    ).toBe(true);

    // 1b. Natural-language Chinese prompt -> Orange Cat Chef
    const catGenRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/avatar/generate",
      headers: aliceHeaders,
      body: {
        prompt: "戴厨师帽穿红围裙拿汤勺的热心橘猫",
      },
    });
    expect(catGenRes.status).toBe(200);
    const catGenBody = catGenRes.body as {
      readonly villager: VillagerAvatarSpec;
      readonly spec: VillagerAvatarSpec;
      readonly catalog: CampVillagerCustomizationCatalog;
    };
    expect(catGenBody.villager.species).toBe("orange_cat");
    expect(catGenBody.villager.species_label_zh).toBe("热心橘猫");
    expect(catGenBody.villager.hat).toBe("chef_hat");
    expect(catGenBody.villager.outfit).toBe("apron");
    expect(catGenBody.villager.prop).toBe("ladle");
    expect(catGenBody.villager.outfit_color).toBe("#d95b5b");
    expect(catGenBody.villager.personality_zh).toBe("热心快肠");
    expect(catGenBody.catalog.species.length).toBe(10);

    // 1c. Natural-language Chinese prompt -> Scholarly Owl with custom catchphrase
    const owlGenRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/avatar/generate",
      headers: aliceHeaders,
      body: {
        prompt: "戴圆框眼镜拿放大镜的博学猫头鹰，口头禅是“包在我身上咕”",
      },
    });
    expect(owlGenRes.status).toBe(200);
    const owlSpec = (owlGenRes.body as { readonly villager: VillagerAvatarSpec })
      .villager;
    expect(owlSpec.species).toBe("owl");
    expect(owlSpec.species_label_zh).toBe("博学猫头鹰");
    expect(owlSpec.hat).toBe("glasses");
    expect(owlSpec.prop).toBe("magnifier");
    expect(owlSpec.catchphrase).toBe("包在我身上咕");

    // 1d. Create a custom Bot with `villager_prompt`, then customize hat & catchphrase via PATCH /villager
    const eventsSeen: PlatformRealtimeEvent[] = [];
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    if (!aliceActor) {
      throw new Error("Expected seeded @alice actor");
    }
    const unsub = gateway.platformEvents.subscribe(aliceActor.actor_id, (ev) => {
      eventsSeen.push(ev);
    });

    const createBotRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: aliceHeaders,
      body: {
        display_name: "森系茶饮管家",
        template_id: "tpl_daily_helper",
        villager_prompt: "戴草帽穿背带裤端热茶杯的憨厚小熊",
      },
    });
    expect(createBotRes.status).toBe(201);
    const createdBot = (createBotRes.body as { readonly bot: PublicActorView })
      .bot;
    expect(createdBot.villager).not.toBeNull();
    expect(createdBot.villager?.species).toBe("bear");
    expect(createdBot.villager?.hat).toBe("straw_hat");
    expect(createdBot.villager?.outfit).toBe("overalls");
    expect(createdBot.villager?.prop).toBe("teacup");

    const patchRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/bots/${createdBot.handle}/villager`,
      headers: aliceHeaders,
      body: {
        patch: {
          hat: "leaf_crown",
          catchphrase: "包在我身上熊～",
        },
      },
    });
    expect(patchRes.status).toBe(200);
    const patchedBody = patchRes.body as {
      readonly bot: PublicActorView;
      readonly villager: VillagerAvatarSpec;
    };
    expect(patchedBody.villager.species).toBe("bear");
    expect(patchedBody.villager.hat).toBe("leaf_crown");
    expect(patchedBody.villager.catchphrase).toBe("包在我身上熊～");
    expect(eventsSeen.some((e) => e.type === "profile.updated")).toBe(true);
    expect(eventsSeen.some((e) => e.type === "camp.updated")).toBe(true);
    unsub();

    // Verify persisted in GET /v1/platform/camp/overview
    const afterOverview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: aliceHeaders,
      })
    ).body as CampOverviewView;
    const found = afterOverview.villagers.find(
      (v) => v.handle === createdBot.handle,
    );
    expect(found?.villager.hat).toBe("leaf_crown");
    expect(found?.villager.catchphrase).toBe("包在我身上熊～");
    expect(found?.is_mine).toBe(true);
    expect(found?.activity.zone).toBe("campfire_lawn");
    expect(found?.activity.activity_kind).toBe("idle");
  });

  it("2) drives villager zone changes during real canteen screening, auto-spawns 🍑 (+25) & 💌 (+10) harvests, enforces 403 ownership, and idempotently levels prosperity", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const bossZhang = await registerHuman(gateway, {
      handle: "zhang_camp",
      display_name: "老张",
      role_title: "电子厂后勤主管",
    });
    const chefWang = await registerHuman(gateway, {
      handle: "wang_camp",
      display_name: "王师傅",
    });
    const nannyLi = await registerHuman(gateway, {
      handle: "li_camp",
      display_name: "李姐",
    });

    const zhangEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(
      bossZhang.actor.actor_id,
      (ev) => {
        zhangEvents.push(ev);
      },
    );

    // 2a. Boss Zhang adopts an orange cat hiring assistant
    const botRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: bossZhang.headers,
      body: {
        display_name: "老张招工橘猫",
        template_id: "tpl_hiring_screen",
        ask_questions: "有几年百人以上工厂食堂大锅菜快炒经验？最快哪天能试菜？",
        reject_rules: "只做产妇月子餐或西点烘焙的不匹配大锅快炒",
        villager_prompt: "戴厨师帽穿红围裙拿汤勺的热心橘猫",
      },
    });
    expect(botRes.status).toBe(201);
    const catBot = (botRes.body as { readonly bot: PublicActorView }).bot;
    expect(catBot.villager?.species).toBe("orange_cat");

    // 2b. Boss Zhang publishes a bulk canteen chef hiring post with AI screening enabled
    const postRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: bossZhang.headers,
      body: {
        post_category: "hiring",
        title: "急聘 200 人电子厂食堂大锅饭快炒主厨",
        body: "月薪 8500 包吃住，需百人以上食堂大锅菜主厨经验与健康证。",
        screening: {
          enabled: true,
          bot_handle: catBot.handle,
          goal: "招聘 200 人电子厂食堂大锅饭快炒主厨",
          questions: "有几年百人大锅菜经验？何时可试菜？",
          reject_rules: "只做产妇月子餐、月嫂营养汤或西点烘焙不合适",
        },
      },
    });
    expect(postRes.status).toBe(201);
    const postId = (
      postRes.body as { readonly post: { readonly post_id: string } }
    ).post.post_id;

    // 2c. Chef Wang applies with matching 10-year bulk canteen experience
    const wangInquire = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${postId}/inquire`,
      headers: chefWang.headers,
      body: {
        initial_message:
          "你好！我在大型工厂食堂干了 10 年大锅菜快炒主厨，负责 250 人批量出餐，有有效健康证，明天就能来试菜！",
      },
    });
    expect(wangInquire.status).toBe(201);
    const wangThreadId = (
      wangInquire.body as { readonly thread: { readonly thread_id: string } }
    ).thread.thread_id;
    await gateway.botOrchestrator.waitForIdle();

    // Verify screening session reached `matched`
    const sessionsRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/screening/sessions?role=host",
      headers: bossZhang.headers,
    });
    expect(sessionsRes.status).toBe(200);
    const matchedSession = (
      sessionsRes.body as { readonly items: readonly ScreeningSessionView[] }
    ).items.find((s) => s.applicant.handle === "wang_camp");
    expect(matchedSession?.status).toBe("matched");

    // Verify orange cat villager is highlighted at `tea_patio` in `celebrating` state,
    // and Boss Zhang received a 🍑 (+25 leaves) harvest!
    const campAfterMatch = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/camp/overview?thread_id=${encodeURIComponent(wangThreadId)}`,
        headers: bossZhang.headers,
      })
    ).body as CampOverviewView;

    const catVillager = campAfterMatch.villagers.find(
      (v) => v.handle === catBot.handle,
    );
    expect(catVillager?.is_highlighted).toBe(true);
    expect(catVillager?.activity.zone).toBe("tea_patio");
    expect(catVillager?.activity.activity_kind).toBe("celebrating");
    expect(catVillager?.activity.active_thread_id).toBe(wangThreadId);

    const peachHarvest = campAfterMatch.uncollected_harvests.find(
      (h) =>
        h.harvest_kind === "matched_candidate" &&
        h.source_screening_session_id === matchedSession?.session_id,
    );
    expect(peachHarvest).toBeDefined();
    expect(peachHarvest?.badge_emoji).toBe("🍑");
    expect(peachHarvest?.reward_leaves).toBe(25);
    expect(peachHarvest?.source_thread_id).toBe(wangThreadId);
    expect(campAfterMatch.prosperity.uncollected_count).toBe(1);
    expect(campAfterMatch.prosperity.leaves_points).toBe(0);
    expect(zhangEvents.some((e) => e.type === "camp.updated")).toBe(true);

    // 2d. Nanny Li applies with mismatched postpartum confinement meal experience -> 💌 (+10 leaves)
    const liInquire = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${postId}/inquire`,
      headers: nannyLi.headers,
      body: {
        initial_message:
          "你好，我做了 6 年一对一产妇月子餐和产后催乳营养汤，没做过食堂大锅饭。",
      },
    });
    expect(liInquire.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const campAfterMismatch = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: bossZhang.headers,
      })
    ).body as CampOverviewView;
    const guardHarvest = campAfterMismatch.uncollected_harvests.find(
      (h) => h.harvest_kind === "screened_guard",
    );
    expect(guardHarvest).toBeDefined();
    expect(guardHarvest?.badge_emoji).toBe("💌");
    expect(guardHarvest?.reward_leaves).toBe(10);
    expect(campAfterMismatch.prosperity.uncollected_count).toBe(2);

    // 2e. Non-owner attempt to collect Boss Zhang's harvest MUST return 403!
    if (!peachHarvest) {
      throw new Error("Expected peachHarvest");
    }
    const hijackRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/camp/harvests/${peachHarvest.harvest_id}/collect`,
      headers: chefWang.headers,
      body: {},
    });
    expect(hijackRes.status).toBe(403);
    expect(
      (hijackRes.body as { readonly error: { readonly code: string } }).error
        .code,
    ).toBe(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN);

    // 2f. Boss Zhang collects 🍑 harvest (+25 leaves), then retries idempotently (0 duplicate leaves)
    const collect1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/camp/harvests/${peachHarvest.harvest_id}/collect`,
      headers: bossZhang.headers,
      body: {},
    });
    expect(collect1.status).toBe(200);
    const collect1Body = collect1.body as {
      readonly already_collected: boolean;
      readonly leaves_gained: number;
      readonly prosperity: CampProsperityView;
      readonly harvest: CampHarvestView;
    };
    expect(collect1Body.already_collected).toBe(false);
    expect(collect1Body.leaves_gained).toBe(25);
    expect(collect1Body.prosperity.leaves_points).toBe(25);
    expect(collect1Body.prosperity.harvested_count).toBe(1);
    expect(collect1Body.prosperity.uncollected_count).toBe(1);
    expect(collect1Body.harvest.collected_at).not.toBeNull();

    const collectDuplicate = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/camp/harvests/${peachHarvest.harvest_id}/collect`,
      headers: bossZhang.headers,
      body: {},
    });
    expect(collectDuplicate.status).toBe(200);
    const dupBody = collectDuplicate.body as {
      readonly already_collected: boolean;
      readonly leaves_gained: number;
      readonly prosperity: CampProsperityView;
    };
    expect(dupBody.already_collected).toBe(true);
    expect(dupBody.leaves_gained).toBe(0);
    expect(dupBody.prosperity.leaves_points).toBe(25);
    expect(dupBody.prosperity.harvested_count).toBe(1);

    // 2g. Collect-all gathers remaining 💌 (+10 leaves -> total 35)
    const collectAllRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/harvests/collect-all",
      headers: bossZhang.headers,
      body: {},
    });
    expect(collectAllRes.status).toBe(200);
    const allBody = collectAllRes.body as {
      readonly collected_count: number;
      readonly leaves_gained: number;
      readonly prosperity: CampProsperityView;
    };
    expect(allBody.collected_count).toBe(1);
    expect(allBody.leaves_gained).toBe(10);
    expect(allBody.prosperity.leaves_points).toBe(35);
    expect(allBody.prosperity.uncollected_count).toBe(0);

    unsub();
  });

  it("3) places dual-Bot reviewers together at round_table, maps attachments/drafts to oak_library & easel_deck, and supports interactive dispatch-demo with harvest cooldown", async () => {
    const devCred = "dev_camp_v11_cred_123456";
    const mockFetch: typeof fetch = async () =>
      createChunkedSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "[VERDICT:APPROVED]\n代码边界清晰，测试完整，建议通过。" } }] })}\n\n`,
        "data: [DONE]\n\n",
      ]);

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: mockFetch,
      devBootstrapDeviceCredential: {
        device_id: "dev_camp_runner",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };

    // 3a. Online runner + single-hop local OAR review -> both bots move to `round_table` (`negotiating`)
    await sendRunnerHeartbeat(gateway, devCred, ["antigravity"]);

    const handoffLocalRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks/wt_sse_reconnect_guard/handoff",
      headers: aliceHeaders,
      body: {
        reviewer_bot_handle: "agy_reviewer",
        instructions: "请重点复核 SSE 环形缓冲区内存上界与并发边界",
      },
    });
    expect(handoffLocalRes.status).toBe(200);

    const overviewMidReview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: aliceHeaders,
      })
    ).body as CampOverviewView;
    const coderVillager = overviewMidReview.villagers.find(
      (v) => v.handle === "agy_coder",
    );
    const reviewerVillager = overviewMidReview.villagers.find(
      (v) => v.handle === "agy_reviewer",
    );
    expect(coderVillager?.activity.zone).toBe("round_table");
    expect(coderVillager?.activity.activity_kind).toBe("negotiating");
    expect(coderVillager?.activity.partner_bot_handle).toBe("agy_reviewer");
    expect(reviewerVillager?.activity.zone).toBe("round_table");
    expect(reviewerVillager?.activity.activity_kind).toBe("negotiating");
    expect(reviewerVillager?.activity.partner_bot_handle).toBe("agy_coder");

    // 3b. Cloud reviewer completes single-hop review -> auto-spawns 🤝 (+12 leaves) collab_review harvest!
    const provRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_deepseek",
      headers: aliceHeaders,
      body: {
        api_key: "sk-test-camp-review",
      },
    });
    expect(provRes.status).toBe(200);

    const handoffCloudRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks/wt_sqlite_wal_benchmark/handoff",
      headers: aliceHeaders,
      body: {
        reviewer_bot_handle: "deepseek_analyst",
        instructions: "请帮我审阅 SQLite WAL 索引方案结论",
      },
    });
    expect(handoffCloudRes.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const overviewAfterCloudReview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: aliceHeaders,
      })
    ).body as CampOverviewView;
    const collabHarvest = overviewAfterCloudReview.uncollected_harvests.find(
      (h) =>
        h.harvest_kind === "collab_review" &&
        h.source_task_id === "wt_sqlite_wal_benchmark",
    );
    expect(collabHarvest).toBeDefined();
    expect(collabHarvest?.badge_emoji).toBe("🤝");
    expect(collabHarvest?.reward_leaves).toBe(12);
    const foxVillager = overviewAfterCloudReview.villagers.find(
      (v) => v.handle === "deepseek_analyst",
    );
    expect(foxVillager?.activity.zone).toBe("round_table");
    expect(foxVillager?.activity.partner_bot_handle).toBe("agy_coder");

    // 3c. Sending `/draft` moves bot to `easel_deck` (and cloud delivery spawns 🎁 +15 harvest);
    //     sending an attachment moves bot to `oak_library`
    const suqingHeaders = { "x-actor-handle": "suqing" };
    const draftThreadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: suqingHeaders,
      body: {
        thread_kind: "direct",
        target_handle: "suqing_desk",
      },
    });
    expect(draftThreadRes.status).toBe(201);
    const suqingThreadId = (
      draftThreadRes.body as { readonly thread: { readonly thread_id: string } }
    ).thread.thread_id;

    const draftMsgRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${suqingThreadId}/messages`,
      headers: suqingHeaders,
      body: {
        body: "/draft 帮我起草一篇春季婚礼纪实跟拍的温暖宣传文案",
      },
    });
    expect(draftMsgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const overviewAfterDraft = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: suqingHeaders,
      })
    ).body as CampOverviewView;
    const bunnyAfterDraft = overviewAfterDraft.villagers.find(
      (v) => v.handle === "suqing_desk",
    );
    expect(bunnyAfterDraft?.activity.zone).toBe("easel_deck");
    expect(bunnyAfterDraft?.activity.activity_kind).toBe("creating");

    // Upload a file and send with attachment -> moves bunny to `oak_library`
    const uploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: suqingHeaders,
      body: {
        thread_id: suqingThreadId,
        filename: "wedding-schedule.txt",
        mime_type: "text/plain",
        content_base64: Buffer.from("5月16日 杭州西湖婚礼时间表", "utf8").toString(
          "base64",
        ),
      },
    });
    expect(uploadRes.status).toBe(201);
    const uploadId = (
      uploadRes.body as { readonly upload: { readonly upload_id: string } }
    ).upload.upload_id;

    const attachMsgRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${suqingThreadId}/messages`,
      headers: suqingHeaders,
      body: {
        body: "帮我看一下这份婚礼时间表附件",
        attachments: [{ upload_id: uploadId, kind: "file" }],
      },
    });
    expect(attachMsgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const overviewAfterAttach = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: suqingHeaders,
      })
    ).body as CampOverviewView;
    const bunnyAfterAttach = overviewAfterAttach.villagers.find(
      (v) => v.handle === "suqing_desk",
    );
    expect(bunnyAfterAttach?.activity.zone).toBe("oak_library");
    expect(bunnyAfterAttach?.activity.activity_kind).toBe("researching");

    // 3d. Cloud task delivery via `deepseek_analyst` produces 🎁 (+15 leaves) `task_artifact` harvest
    const dmDeepseek = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "direct",
        target_handle: "deepseek_analyst",
      },
    });
    expect(dmDeepseek.status).toBe(201);
    const deepseekThreadId = (
      dmDeepseek.body as { readonly thread: { readonly thread_id: string } }
    ).thread.thread_id;

    const taskMsg = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${deepseekThreadId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "/task 帮我写一份营地活动策划清单",
      },
    });
    expect(taskMsg.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const overviewAfterTask = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: aliceHeaders,
      })
    ).body as CampOverviewView;
    const taskHarvest = overviewAfterTask.uncollected_harvests.find(
      (h) =>
        h.harvest_kind === "task_artifact" &&
        h.source_thread_id === deepseekThreadId,
    );
    expect(taskHarvest).toBeDefined();
    expect(taskHarvest?.badge_emoji).toBe("📄");
    expect(taskHarvest?.reward_leaves).toBe(15);

    // Verify task record exists cleanly
    const tasksList = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(deepseekThreadId)}`,
        headers: aliceHeaders,
      })
    ).body as { readonly items: readonly WorkspaceTaskView[] };
    expect(tasksList.items.length).toBeGreaterThanOrEqual(1);

    // 3e. Interactive `POST /v1/platform/camp/dispatch-demo` -> moves villager, spawns 🍎 (+5), enforces cooldown
    const demo1 = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/dispatch-demo",
      headers: aliceHeaders,
      body: {
        bot_handle: "guide",
        zone: "easel_deck",
      },
    });
    expect(demo1.status).toBe(200);
    const demo1Body = demo1.body as {
      readonly activity: VillagerLiveActivityView;
      readonly harvest: CampHarvestView | null;
      readonly harvest_cooldown: boolean;
    };
    expect(demo1Body.activity.zone).toBe("easel_deck");
    expect(demo1Body.activity.activity_kind).toBe("creating");
    expect(demo1Body.harvest_cooldown).toBe(false);
    expect(demo1Body.harvest?.badge_emoji).toBe("🍎");
    expect(demo1Body.harvest?.reward_leaves).toBe(5);
    expect(demo1Body.harvest?.harvest_kind).toBe("camp_patrol");

    // Immediate second dispatch-demo for same bot still moves villager, but cooldown prevents leaf farming
    const demo2 = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/dispatch-demo",
      headers: aliceHeaders,
      body: {
        bot_handle: "guide",
        zone: "oak_library",
      },
    });
    expect(demo2.status).toBe(200);
    const demo2Body = demo2.body as {
      readonly activity: VillagerLiveActivityView;
      readonly harvest: CampHarvestView | null;
      readonly harvest_cooldown: boolean;
    };
    expect(demo2Body.activity.zone).toBe("oak_library");
    expect(demo2Body.activity.activity_kind).toBe("researching");
    expect(demo2Body.harvest_cooldown).toBe(true);
    expect(demo2Body.harvest).toBeNull();

    // 3f. Dual-bot round_table dispatch-demo brings both target bot and a partner to round_table
    const demoRoundTable = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/dispatch-demo",
      headers: aliceHeaders,
      body: {
        bot_handle: "laozhang_hr",
        zone: "round_table",
      },
    });
    expect(demoRoundTable.status).toBe(200);
    const rtBody = demoRoundTable.body as {
      readonly partner_bot: PublicActorView | null;
      readonly activity: VillagerLiveActivityView;
    };
    expect(rtBody.partner_bot).not.toBeNull();
    expect(rtBody.partner_bot?.handle).not.toBe("laozhang_hr");
    expect(rtBody.activity.zone).toBe("round_table");
    expect(rtBody.activity.activity_kind).toBe("negotiating");
    expect(rtBody.activity.partner_bot_handle).toBe(rtBody.partner_bot?.handle);

    const overviewAfterRtDemo = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: aliceHeaders,
      })
    ).body as CampOverviewView;
    const rtPartner = overviewAfterRtDemo.villagers.find(
      (v) => v.handle === rtBody.partner_bot?.handle,
    );
    expect(rtPartner?.activity.zone).toBe("round_table");
    expect(rtPartner?.activity.activity_kind).toBe("negotiating");
    expect(rtPartner?.activity.partner_bot_handle).toBe("laozhang_hr");
  });

  it("4) losslessly hot-migrates a pre-v1.1 SQLite DB without villager_spec_json or camp tables and preserves custom outfits across restarts", async () => {
    const dbDir = createTempDir("legacy-v11");
    const dbPath = path.join(dbDir, "platform.sqlite");
    const ts = "2026-12-04T09:00:00.000Z";

    // Build a legacy SQLite DB missing `villager_spec_json`, `platform_camp_harvests`, and `platform_camp_prosperity`
    const legacy = new DatabaseSync(dbPath);
    try {
      legacy.exec(`
        CREATE TABLE platform_actors (
          actor_id TEXT PRIMARY KEY,
          handle TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
          avatar_hue INTEGER NOT NULL DEFAULT 210,
          avatar_emoji TEXT NOT NULL DEFAULT '🙂',
          bio TEXT NOT NULL DEFAULT '',
          role_title TEXT NOT NULL DEFAULT '',
          password_hash TEXT,
          is_demo_account INTEGER NOT NULL DEFAULT 0,
          owner_actor_id TEXT REFERENCES platform_actors(actor_id),
          bot_engine TEXT,
          oar_runtime_family TEXT,
          connector_id TEXT,
          cloud_provider_id TEXT,
          cloud_model TEXT,
          system_prompt TEXT NOT NULL DEFAULT '',
          default_permission_profile TEXT,
          slash_commands_json TEXT NOT NULL DEFAULT '[]',
          online_state TEXT NOT NULL DEFAULT 'online',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      legacy
        .prepare(
          `INSERT INTO platform_actors (
             actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at
           ) VALUES ('act_legacy_owner', 'legacy_owner', '老营主', 'human', 1, ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO platform_actors (
             actor_id, handle, display_name, kind, avatar_emoji, bio, role_title,
             owner_actor_id, bot_engine, created_at, updated_at
           ) VALUES (
             'act_legacy_bot', 'legacy_chef_bot', '老食堂帮手', 'bot', '🍲',
             '老版本遗留的大锅菜招工助理', '食堂招工助理',
             'act_legacy_owner', 'builtin', ?, ?
           )`,
        )
        .run(ts, ts);
    } finally {
      legacy.close();
    }

    // First boot on legacy DB: hot migration adds column + camp tables & assigns villager specs losslessly
    const gw1 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw1);

    const legacyHeaders = { "x-actor-handle": "legacy_owner" };
    const overview1 = (
      await gw1.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: legacyHeaders,
      })
    ).body as CampOverviewView;

    const migratedBot = overview1.villagers.find(
      (v) => v.handle === "legacy_chef_bot",
    );
    expect(migratedBot).toBeDefined();
    expect(migratedBot?.villager.species).toBe("orange_cat");
    expect(migratedBot?.is_mine).toBe(true);

    // Customize outfit & earn + collect a patrol apple harvest
    const patchRes = await gw1.dispatch({
      method: "PATCH",
      path: "/v1/platform/bots/legacy_chef_bot/villager",
      headers: legacyHeaders,
      body: {
        prompt: "戴贝雷帽穿绿开衫拿画板的灵巧小狐狸，口头禅是“老库无损升级嗖～”",
      },
    });
    expect(patchRes.status).toBe(200);

    const demoRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/camp/dispatch-demo",
      headers: legacyHeaders,
      body: { bot_handle: "legacy_chef_bot", zone: "tea_patio" },
    });
    expect(demoRes.status).toBe(200);
    const appleId = (
      demoRes.body as { readonly harvest: CampHarvestView | null }
    ).harvest?.harvest_id;
    expect(appleId).toBeDefined();

    const collectRes = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/camp/harvests/${appleId as string}/collect`,
      headers: legacyHeaders,
      body: {},
    });
    expect(collectRes.status).toBe(200);

    // Close & reopen gateway on the SAME SQLite file: verify 100% persistence & zero overwrite
    gw1.close();
    activeGateways.pop();

    const gw2 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw2);

    const overview2 = (
      await gw2.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: legacyHeaders,
      })
    ).body as CampOverviewView;
    const persistedBot = overview2.villagers.find(
      (v) => v.handle === "legacy_chef_bot",
    );
    expect(persistedBot?.villager.species).toBe("fox");
    expect(persistedBot?.villager.hat).toBe("beret");
    expect(persistedBot?.villager.outfit).toBe("cardigan");
    expect(persistedBot?.villager.prop).toBe("palette");
    expect(persistedBot?.villager.catchphrase).toBe("老库无损升级嗖～");
    expect(overview2.prosperity.leaves_points).toBe(5);
    expect(overview2.prosperity.harvested_count).toBe(1);
    expect(overview2.recent_collected_harvests.length).toBe(1);
  });
});
