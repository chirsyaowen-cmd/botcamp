import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  computeBotMastery,
  type BotMasteryView,
  type BotMemoryRuleView,
  type BotPlaybookView,
  type CampEscalationResolveResult,
  type CampFeaturedHostView,
  type CampMorningBriefingClaimResult,
  type CampMorningBriefingView,
  type CampOverviewView,
  type CampProsperityView,
  type CampVisitGreetResult,
  type CampVisitOverviewView,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PublicActorView,
  type ScreeningSessionView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `botcamp-v13-s1-${prefix}-`),
  );
  tempDirs.push(dir);
  return dir;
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

describe("BotCamp v1.3 Step B1 (TASK-V13-API): Retention Flywheel, Playbook Memories, Escalations, Morning Briefing & Privacy-Safe Visit Mode", () => {
  it("1) supports Bot《避坑小本本》playbook CRUD, 403 ownership enforcement, mastery XP/level-up, and real screening behavior changes", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    // 1a. Verify starter seeded memories & ownership permissions on built-in bots
    const aliceHeaders = { "x-actor-handle": "alice" };
    const laozhangHeaders = { "x-actor-handle": "laozhang" };

    const helperPlaybookRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/bots/screening_helper/playbook",
      headers: aliceHeaders,
    });
    expect(helperPlaybookRes.status).toBe(200);
    const helperPlaybook = helperPlaybookRes.body as BotPlaybookView;
    expect(helperPlaybook.can_edit).toBe(true);
    expect(helperPlaybook.memories.length).toBeGreaterThanOrEqual(2);
    expect(
      helperPlaybook.memories.some((m) => m.rule_kind === "pitfall_avoid"),
    ).toBe(true);
    expect(
      helperPlaybook.memories.some((m) => m.rule_kind === "faq_answer"),
    ).toBe(true);
    expect(helperPlaybook.mastery.prop_badges).toEqual(
      expect.arrayContaining(["🚫 礼貌谢绝牌", "💡 标准答复卡"]),
    );

    const laozhangAsAliceRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/bots/laozhang_hr/playbook",
      headers: aliceHeaders,
    });
    expect(laozhangAsAliceRes.status).toBe(200);
    expect((laozhangAsAliceRes.body as BotPlaybookView).can_edit).toBe(false);

    const laozhangOwnRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/bots/laozhang_hr/playbook",
      headers: laozhangHeaders,
    });
    expect(laozhangOwnRes.status).toBe(200);
    expect((laozhangOwnRes.body as BotPlaybookView).can_edit).toBe(true);
    expect(
      (laozhangOwnRes.body as BotPlaybookView).memories.length,
    ).toBeGreaterThanOrEqual(2);

    // Verify mastery tier thresholds directly
    expect(
      computeBotMastery({
        memoryCount: 0,
        ruleKinds: [],
        screenedCount: 0,
        matchedCount: 0,
        filteredCount: 0,
      }).title_zh,
    ).toBe("Lv.1 见习小帮手");
    expect(
      computeBotMastery({
        memoryCount: 2,
        ruleKinds: ["pitfall_avoid", "faq_answer"],
        screenedCount: 0,
        matchedCount: 0,
        filteredCount: 0,
      }).title_zh,
    ).toBe("Lv.2 熟手迎宾员");
    expect(
      computeBotMastery({
        memoryCount: 4,
        ruleKinds: ["must_ask", "pitfall_avoid", "faq_answer"],
        screenedCount: 2,
        matchedCount: 1,
        filteredCount: 1,
      }).title_zh,
    ).toBe("Lv.3 懂行老掌柜");
    expect(
      computeBotMastery({
        memoryCount: 8,
        ruleKinds: ["must_ask", "pitfall_avoid", "faq_answer", "praise_pattern"],
        screenedCount: 4,
        matchedCount: 2,
        filteredCount: 2,
      }).title_zh,
    ).toBe("Lv.4 金牌大管家");

    // 1b. Register fresh host, outsider, and two applicants to test REAL screening behavior change
    const boss = await registerHuman(gateway, {
      handle: "boss_playbook",
      display_name: "赵厂长",
      role_title: "精工电子厂后勤主管",
    });
    const outsider = await registerHuman(gateway, {
      handle: "outsider_pb",
      display_name: "路人甲",
    });
    const partTimeBefore = await registerHuman(gateway, {
      handle: "chef_pt_before",
      display_name: "小刘师傅",
    });
    const partTimeAfter = await registerHuman(gateway, {
      handle: "chef_pt_after",
      display_name: "小陈师傅",
    });

    const botRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: boss.headers,
      body: {
        display_name: "赵厂招工小橘",
        template_id: "tpl_hiring_screen",
        villager_prompt: "戴厨师帽穿红围裙的热心橘猫",
      },
    });
    expect(botRes.status).toBe(201);
    const bossBot = (botRes.body as { readonly bot: PublicActorView }).bot;

    const initialPb = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/bots/${bossBot.handle}/playbook`,
        headers: boss.headers,
      })
    ).body as BotPlaybookView;
    expect(initialPb.mastery.level).toBe(1);
    expect(initialPb.mastery.title_zh).toBe("Lv.1 见习小帮手");
    expect(initialPb.mastery.xp).toBe(0);
    expect(initialPb.can_edit).toBe(true);

    // Non-owner trying to add a rule MUST get 403
    const forbiddenAdd = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/bots/${bossBot.handle}/playbook/rules`,
      headers: outsider.headers,
      body: {
        rule_kind: "pitfall_avoid",
        rule_text: "不接受短期兼职",
      },
    });
    expect(forbiddenAdd.status).toBe(403);
    expect(
      (forbiddenAdd.body as { readonly error: { readonly code: string } }).error
        .code,
    ).toBe(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN);

    // Publish canteen hiring post WITHOUT any "短期兼职" reject rule yet
    const postRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: boss.headers,
      body: {
        post_category: "hiring",
        title: "急聘 200 人电子厂食堂大锅菜快炒主厨",
        body: "月薪 8500 包吃住，需百人以上食堂大锅菜经验。",
        screening: {
          enabled: true,
          bot_handle: bossBot.handle,
          goal: "招聘 200 人工厂食堂大锅菜快炒主厨",
          questions: "有几年工厂食堂大锅菜经验？什么时候能试菜？",
          reject_rules: "只做月子餐不合适",
        },
      },
    });
    expect(postRes.status).toBe(201);
    const postId = (
      postRes.body as { readonly post: { readonly post_id: string } }
    ).post.post_id;

    // BEFORE teaching pitfall_avoid: applicant mentioning 5yr bulk canteen + "短期兼职" gets matched
    const beforeInquire = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${postId}/inquire`,
      headers: partTimeBefore.headers,
      body: {
        initial_message:
          "你好！我在工厂食堂做了 5 年大锅菜快炒，但我只想做短期兼职，干两周就走，明天可试菜。",
      },
    });
    expect(beforeInquire.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const sessionsBefore = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/screening/sessions?role=host",
        headers: boss.headers,
      })
    ).body as { readonly items: readonly ScreeningSessionView[] };
    const beforeSession = sessionsBefore.items.find(
      (s) => s.applicant.handle === "chef_pt_before",
    );
    expect(beforeSession?.status).toBe("matched");

    // Now boss teaches 2《避坑小本本》rules: pitfall_avoid + faq_answer
    const bossEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(boss.actor.actor_id, (ev) => {
      bossEvents.push(ev);
    });

    const addRule1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/bots/${bossBot.handle}/playbook/rules`,
      headers: boss.headers,
      body: {
        rule_kind: "pitfall_avoid",
        rule_text: "不接受短期兼职",
        source_session_id: beforeSession?.session_id ?? null,
      },
    });
    expect(addRule1.status).toBe(201);
    const rule1Body = addRule1.body as {
      readonly rule: BotMemoryRuleView;
      readonly mastery: BotMasteryView;
      readonly prosperity: CampProsperityView;
    };
    expect(rule1Body.rule.rule_kind).toBe("pitfall_avoid");
    expect(rule1Body.rule.prop_badge).toBe("🚫 礼貌谢绝牌");
    expect(rule1Body.prosperity.leaves_points).toBe(10);
    expect(rule1Body.mastery.memory_count).toBe(1);
    expect(rule1Body.mastery.prop_badges).toContain("🚫 礼貌谢绝牌");

    const addRule2 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/bots/${bossBot.handle}/playbook/rules`,
      headers: boss.headers,
      body: {
        rule_kind: "faq_answer",
        rule_text: "夫妻房 -> 技术过硬可协调夫妻房，默认包单间空调宿舍",
      },
    });
    expect(addRule2.status).toBe(201);
    const rule2Body = addRule2.body as {
      readonly rule: BotMemoryRuleView;
      readonly mastery: BotMasteryView;
      readonly prosperity: CampProsperityView;
    };
    expect(rule2Body.prosperity.leaves_points).toBe(20);
    expect(rule2Body.mastery.memory_count).toBe(2);
    expect(rule2Body.mastery.level).toBeGreaterThanOrEqual(2);
    expect(rule2Body.mastery.prop_badges).toEqual(
      expect.arrayContaining(["🚫 礼貌谢绝牌", "💡 标准答复卡"]),
    );
    expect(
      bossEvents.some(
        (e) =>
          e.type === "camp.updated" &&
          (e.payload as { readonly reason?: string }).reason ===
            "playbook_rule_added",
      ),
    ).toBe(true);
    unsub();

    // AFTER teaching rules: new applicant sending the SAME "短期兼职" + asking about "夫妻房"
    // MUST be marked `mismatched` citing the pitfall_avoid rule AND receive the faq_answer in reply!
    const afterInquire = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${postId}/inquire`,
      headers: partTimeAfter.headers,
      body: {
        initial_message:
          "你好！我在工厂食堂做了 5 年大锅菜快炒，但我只想做短期兼职，顺便问下能安排夫妻房吗？",
      },
    });
    expect(afterInquire.status).toBe(201);
    const afterThreadId = (
      afterInquire.body as { readonly thread: { readonly thread_id: string } }
    ).thread.thread_id;
    await gateway.botOrchestrator.waitForIdle();

    const sessionsAfter = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/screening/sessions?role=host",
        headers: boss.headers,
      })
    ).body as { readonly items: readonly ScreeningSessionView[] };
    const afterSession = sessionsAfter.items.find(
      (s) => s.applicant.handle === "chef_pt_after",
    );
    expect(afterSession?.status).toBe("mismatched");
    expect(afterSession?.reason_summary).toContain("不接受短期兼职");

    const threadMsgs = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${afterThreadId}/messages`,
        headers: partTimeAfter.headers,
      })
    ).body as { readonly messages: readonly PlatformMessageView[] };
    const botReplies = threadMsgs.messages.filter(
      (m) => m.sender.handle === bossBot.handle,
    );
    const finalReply = botReplies[botReplies.length - 1];
    expect(finalReply?.body).toContain("短期兼职");
    expect(finalReply?.body).not.toContain("不接受短期兼职");
    expect(finalReply?.body).toContain("技术过硬可协调夫妻房");

    // Non-owner DELETE MUST return 403; owner DELETE succeeds and updates mastery
    const forbiddenDel = await gateway.dispatch({
      method: "DELETE",
      path: `/v1/platform/bots/${bossBot.handle}/playbook/rules/${rule1Body.rule.memory_id}`,
      headers: outsider.headers,
    });
    expect(forbiddenDel.status).toBe(403);

    const ownerDel = await gateway.dispatch({
      method: "DELETE",
      path: `/v1/platform/bots/${bossBot.handle}/playbook/rules/${rule1Body.rule.memory_id}`,
      headers: boss.headers,
    });
    expect(ownerDel.status).toBe(200);
    const delBody = ownerDel.body as {
      readonly deleted: boolean;
      readonly mastery: BotMasteryView;
    };
    expect(delBody.deleted).toBe(true);
    expect(delBody.mastery.memory_count).toBe(1);
    expect(delBody.mastery.prop_badges).not.toContain("🚫 礼貌谢绝牌");
  });

  it("2) resolves camp escalations with auto-saved playbook rule, +15 sparks, live bubble update, SSE broadcast, and 403 protection", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };

    // 2a. Verify GET /v1/platform/camp/overview exposes visitor_funnel, pending_escalations & per-villager mastery
    const overviewRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/camp/overview",
      headers: aliceHeaders,
    });
    expect(overviewRes.status).toBe(200);
    const overview = overviewRes.body as CampOverviewView;

    expect(overview.visitor_funnel.length).toBeGreaterThanOrEqual(2);
    expect(
      overview.visitor_funnel.some(
        (item) => item.status === "matched" && item.match_score >= 90,
      ),
    ).toBe(true);
    expect(
      overview.visitor_funnel.some((item) => item.status === "mismatched"),
    ).toBe(true);

    expect(overview.pending_escalations.length).toBeGreaterThanOrEqual(1);
    const aliceEsc = overview.pending_escalations.find(
      (e) => e.escalation_id === "esc_seed_alice_couple_room",
    );
    expect(aliceEsc).toBeDefined();
    expect(aliceEsc?.visitor_name).toContain("陈师傅");
    expect(aliceEsc?.options.length).toBe(3);

    const helperVillager = overview.villagers.find(
      (v) => v.handle === "screening_helper",
    );
    expect(helperVillager?.pending_escalation?.escalation_id).toBe(
      "esc_seed_alice_couple_room",
    );
    expect(helperVillager?.mastery.memory_count).toBeGreaterThanOrEqual(2);
    expect(helperVillager?.activity.bubble_text).toContain("陈师傅");

    // 2b. Non-owner attempt to resolve @alice's escalation MUST return 403
    const hijackEsc = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/escalations/esc_seed_alice_couple_room/resolve",
      headers: bobHeaders,
      body: {
        chosen_answer: "只包单间员工宿舍",
      },
    });
    expect(hijackEsc.status).toBe(403);

    // 2c. @alice resolves escalation -> saves faq_answer rule, awards +15 sparks, updates live bubble, emits SSE
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    if (!aliceActor) throw new Error("Expected @alice actor");
    const aliceEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(aliceActor.actor_id, (ev) => {
      aliceEvents.push(ev);
    });

    const resolveRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/escalations/esc_seed_alice_couple_room/resolve",
      headers: aliceHeaders,
      body: {
        chosen_answer: "技术过硬可协调夫妻房",
        save_to_playbook: true,
      },
    });
    expect(resolveRes.status).toBe(200);
    const resolved = resolveRes.body as CampEscalationResolveResult;
    expect(resolved.already_resolved).toBe(false);
    expect(resolved.escalation.status).toBe("resolved");
    expect(resolved.escalation.chosen_answer).toBe("技术过硬可协调夫妻房");
    expect(resolved.created_rule).not.toBeNull();
    expect(resolved.created_rule?.rule_kind).toBe("faq_answer");
    expect(resolved.created_rule?.rule_text).toContain("夫妻房");
    expect(resolved.created_rule?.rule_text).toContain("技术过硬可协调夫妻房");
    expect(resolved.prosperity.leaves_points).toBe(45); // 30 starter + 15
    expect(
      aliceEvents.some(
        (e) =>
          e.type === "camp.updated" &&
          (e.payload as { readonly reason?: string }).reason ===
            "escalation_resolved",
      ),
    ).toBe(true);
    unsub();

    // Verify live bubble updated & pending escalation cleared in overview
    const afterOverview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: aliceHeaders,
      })
    ).body as CampOverviewView;
    expect(afterOverview.pending_escalations.length).toBe(0);
    const helperAfter = afterOverview.villagers.find(
      (v) => v.handle === "screening_helper",
    );
    expect(helperAfter?.pending_escalation).toBeNull();
    expect(helperAfter?.activity.bubble_text).toContain("记住啦！");
    expect(helperAfter?.activity.bubble_text).toContain("技术过硬可协调夫妻房");

    // 2d. Idempotent re-resolve does NOT award duplicate sparks or duplicate rules
    const retryRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/escalations/esc_seed_alice_couple_room/resolve",
      headers: aliceHeaders,
      body: {
        chosen_answer: "技术过硬可协调夫妻房",
      },
    });
    expect(retryRes.status).toBe(200);
    const retryBody = retryRes.body as CampEscalationResolveResult;
    expect(retryBody.already_resolved).toBe(true);
    expect(retryBody.created_rule).toBeNull();
    expect(retryBody.prosperity.leaves_points).toBe(45);
  });

  it("3) generates accurate Morning Briefing stats and enforces idempotent daily claim with optional parcel collection", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };

    const brief1Res = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/camp/morning-briefing",
      headers: aliceHeaders,
    });
    expect(brief1Res.status).toBe(200);
    const brief1 = brief1Res.body as CampMorningBriefingView;
    expect(brief1.date_key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(brief1.already_claimed_today).toBe(false);
    expect(brief1.bonus_sparks).toBe(20);
    expect(brief1.lead_bot.handle).toBe("screening_helper");
    expect(brief1.stats.total_visitors_received).toBeGreaterThanOrEqual(2);
    expect(brief1.stats.mismatches_filtered).toBeGreaterThanOrEqual(1);
    expect(brief1.stats.high_matches_waiting).toBeGreaterThanOrEqual(1);
    expect(brief1.stats.uncollected_parcels).toBe(2);
    expect(brief1.stats.playbook_rules_count).toBeGreaterThanOrEqual(2);
    expect(brief1.vip_candidates.length).toBeGreaterThanOrEqual(1);
    expect(brief1.filtered_examples.length).toBeGreaterThanOrEqual(1);
    expect(brief1.headline_zh.length).toBeGreaterThan(8);
    expect(brief1.narrative_zh).toContain("避坑小本本");

    // Claim morning briefing + collect all parcels (30 starter + 20 briefing + 25 + 10 = 85)
    const claim1Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/morning-briefing/claim",
      headers: aliceHeaders,
      body: { collect_all_parcels: true },
    });
    expect(claim1Res.status).toBe(200);
    const claim1 = claim1Res.body as CampMorningBriefingClaimResult;
    expect(claim1.claimed_now).toBe(true);
    expect(claim1.parcels_collected_count).toBe(2);
    expect(claim1.parcel_sparks_gained).toBe(35);
    expect(claim1.sparks_gained).toBe(55);
    expect(claim1.prosperity.leaves_points).toBe(85);
    expect(claim1.prosperity.level).toBe(2);
    expect(claim1.prosperity.uncollected_count).toBe(0);

    // Check morning briefing reflects already_claimed_today === true
    const brief2 = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/camp/morning-briefing",
        headers: aliceHeaders,
      })
    ).body as CampMorningBriefingView;
    expect(brief2.already_claimed_today).toBe(true);
    expect(brief2.bonus_sparks).toBe(0);
    expect(brief2.stats.uncollected_parcels).toBe(0);

    // Idempotent second claim on the SAME day awards 0 sparks
    const claim2Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/morning-briefing/claim",
      headers: aliceHeaders,
      body: {},
    });
    expect(claim2Res.status).toBe(200);
    const claim2 = claim2Res.body as CampMorningBriefingClaimResult;
    expect(claim2.claimed_now).toBe(false);
    expect(claim2.sparks_gained).toBe(0);
    expect(claim2.prosperity.leaves_points).toBe(85);
  });

  it("4) serves strictly privacy-safe Camp Visit Mode (zero private leaks), triggers real screening replies on greet, and hot-migrates legacy DBs losslessly", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const secretApplicant = await registerHuman(gateway, {
      handle: "secret_applicant_999",
      display_name: "秘密候选人_SECRET_999",
    });
    const visitor = await registerHuman(gateway, {
      handle: "visitor_xiaoming",
      display_name: "串门访客小明",
    });
    const quietHost = await registerHuman(gateway, {
      handle: "quiet_host_dm",
      display_name: "清净主理人",
    });

    // Create a private screening session on @laozhang's post for `secretApplicant`
    const secretInquire = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts/post_u3_laozhang_canteen_chef/inquire",
      headers: secretApplicant.headers,
      body: {
        initial_message:
          "SECRET_PRIVATE_MSG_777 我有 10 年大锅菜主厨经验，明天可试菜",
      },
    });
    expect(secretInquire.status).toBe(201);
    const secretThreadId = (
      secretInquire.body as { readonly thread: { readonly thread_id: string } }
    ).thread.thread_id;
    await gateway.botOrchestrator.waitForIdle();

    // 4a. GET /v1/platform/camp/featured-hosts
    const featuredRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/camp/featured-hosts",
      headers: visitor.headers,
    });
    expect(featuredRes.status).toBe(200);
    const featured = (
      featuredRes.body as { readonly items: readonly CampFeaturedHostView[] }
    ).items;
    expect(featured.length).toBeGreaterThanOrEqual(3);
    expect(featured.map((f) => f.host.handle)).toEqual(
      expect.arrayContaining(["laozhang", "suqing", "alice"]),
    );

    // 4b. GET /v1/platform/camp/visit/laozhang -> strictly privacy-safe!
    const visitRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/camp/visit/laozhang",
      headers: visitor.headers,
    });
    expect(visitRes.status).toBe(200);
    const visit = visitRes.body as CampVisitOverviewView;
    expect(visit.host.handle).toBe("laozhang");
    expect(visit.is_self).toBe(false);
    expect(visit.reception_bot.actor.handle).toBe("laozhang_hr");
    expect(visit.reception_bot.mastery.memory_count).toBeGreaterThanOrEqual(2);
    expect(visit.reception_bot.welcome_bubble_zh.length).toBeGreaterThan(8);
    expect(visit.open_posts.length).toBeGreaterThanOrEqual(1);
    expect(visit.open_posts[0]?.screening?.enabled).toBe(true);

    // Strict zero-leak assertion across serialized Visit Mode response!
    const serialized = JSON.stringify(visit);
    expect(serialized).not.toContain("secret_applicant_999");
    expect(serialized).not.toContain("SECRET_999");
    expect(serialized).not.toContain("SECRET_PRIVATE_MSG_777");
    expect(serialized).not.toContain(secretThreadId);
    expect(serialized).not.toContain("esc_seed_laozhang_overtime");
    expect(serialized).not.toContain("周师傅");
    expect(serialized).not.toContain("pending_escalations");
    expect(serialized).not.toContain("uncollected_harvests");
    expect(serialized).not.toContain("visitor_funnel");

    // Visiting by bot handle (`laozhang_hr`) cleanly resolves owner `@laozhang`
    const visitByBotRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/camp/visit/laozhang_hr",
      headers: visitor.headers,
    });
    expect(visitByBotRes.status).toBe(200);
    const visitByBot = visitByBotRes.body as CampVisitOverviewView;
    expect(visitByBot.host.handle).toBe("laozhang");
    expect(visitByBot.reception_bot.actor.handle).toBe("laozhang_hr");

    // 4c. POST /v1/platform/camp/visit/laozhang/greet triggers real screening + FAQ reply!
    const applicantEvents: PlatformRealtimeEvent[] = [];
    const hostEvents: PlatformRealtimeEvent[] = [];
    const unwatchVisitor = gateway.platformEvents.subscribe(visitor.actor.actor_id, event => { applicantEvents.push(event); });
    const unwatchHost = gateway.platformEvents.subscribe(visit.host.actor_id, event => { hostEvents.push(event); });
    const greetRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/camp/visit/laozhang/greet",
      headers: visitor.headers,
      body: {
        message:
          "你好！我在大型电子厂食堂当了 9 年大锅菜快炒主厨，负责 250 人批量出餐，明天可以试菜，请问住宿条件怎么样？",
      },
    });
    expect(greetRes.status).toBe(200);
    const greet = greetRes.body as CampVisitGreetResult;
    expect(greet.mode).toBe("post_screening");
    expect(greet.reception_bot_handle).toBe("laozhang_hr");
    expect(greet.session_id).not.toBeNull();
    expect(greet.thread_id).toBeTruthy();

    await gateway.botOrchestrator.waitForIdle();

    unwatchVisitor();
    unwatchHost();
    const screened = (events: PlatformRealtimeEvent[]) => events
      .filter(e => e.type === "screening.session.updated")
      .map(e => (e.payload as { session: ScreeningSessionView }).session)
      .find(session => session.session_id === greet.session_id);
    expect(screened(applicantEvents)).toMatchObject({
      reject_rules: "", match_score: null, reason_summary: "", scorecard: null,
      linked_proposal_task_id: null, qa_highlights: [],
    });
    expect(screened(hostEvents)?.reject_rules).toBeTruthy();

    const greetMsgs = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${greet.thread_id}/messages`,
        headers: visitor.headers,
      })
    ).body as { readonly messages: readonly PlatformMessageView[] };
    const laozhangReplies = greetMsgs.messages.filter(
      (m) => m.sender.handle === "laozhang_hr",
    );
    const latestReply = laozhangReplies[laozhangReplies.length - 1];
    expect(latestReply).toBeDefined();
    expect(latestReply?.body).toContain("包三餐与单间空调宿舍");

    const sessionRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/screening/sessions/${greet.session_id as string}`,
      headers: visitor.headers,
    });
    expect(sessionRes.status).toBe(200);
    expect(
      (sessionRes.body as { readonly session: ScreeningSessionView }).session
        .status,
    ).toBe("matched");

    // 4d. Greeting a host with NO screening posts & NO gatekeeper falls back cleanly to `bot_dm`
    const dmGreetRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/camp/visit/${quietHost.actor.handle}/greet`,
      headers: visitor.headers,
      body: {
        message: "你好呀，来串个门打声招呼！",
      },
    });
    expect(dmGreetRes.status).toBe(200);
    const dmGreet = dmGreetRes.body as CampVisitGreetResult;
    expect(dmGreet.mode).toBe("bot_dm");
    expect(dmGreet.session_id).toBeNull();
    expect(dmGreet.thread_id).toBeTruthy();
    await gateway.botOrchestrator.waitForIdle();

    // 4e. Lossless hot-migration on a pre-v1.3 SQLite DB (missing v1.3 tables & last_briefing_date_key column)
    const dbDir = createTempDir("legacy-v13");
    const dbPath = path.join(dbDir, "platform.sqlite");
    const ts = "2026-12-05T08:00:00.000Z";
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
        CREATE TABLE platform_camp_prosperity (
          actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
          leaves_points INTEGER NOT NULL DEFAULT 0,
          harvested_count INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
      `);
      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
           VALUES ('act_alice', 'alice', '林晓 Alice', 'human', 1, ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO platform_camp_prosperity (actor_id, leaves_points, harvested_count, updated_at)
           VALUES ('act_alice', 77, 3, ?)`,
        )
        .run(ts);
    } finally {
      legacy.close();
    }

    const migratedGw = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(migratedGw);

    // Existing prosperity (77 leaves) preserved losslessly AND v1.3 seeds & morning briefing work!
    const migOverview = (
      await migratedGw.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as CampOverviewView;
    expect(migOverview.prosperity.leaves_points).toBe(77);
    expect(migOverview.pending_escalations.length).toBeGreaterThanOrEqual(1);

    const migBrief = (
      await migratedGw.dispatch({
        method: "GET",
        path: "/v1/platform/camp/morning-briefing",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as CampMorningBriefingView;
    expect(migBrief.already_claimed_today).toBe(false);
    expect(migBrief.bonus_sparks).toBe(20);
  });
});
