import { execFile } from "node:child_process";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  BC_GOLDEN_PATHS_ERROR_CODES,
  BotCampApiGateway,
  type BotPlaybookView,
  type BotScheduleTestRunResultView,
  type BotScheduleView,
  type PlatformSocialPostView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type RunnerPairIntentStatusView,
  type TaskToBotPromoteResultView,
  type TemplatePreviewResponseView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import { exchangeRunnerPairShortCode } from "../apps/runner/src/cli.js";

const execFileAsync = promisify(execFile);

describe("TASK-V14-BACKEND: First-Edition Three Golden Paths (P0 + P1 + P2)", () => {
  const activeGateways: BotCampApiGateway[] = [];
  const activeServers: Server[] = [];
  const tempDirs: string[] = [];

  function createTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v14-${prefix}-`));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const srv of activeServers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const gw of activeGateways.splice(0)) {
      gw.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("1) P0 Delta 1.1: Zero-Copy Runner short-code (XXXX-XXXX) + #offer pairing, 409 replay, 410 expiry, Bearer bcc_pair_* heartbeat/polling, & CLI pair --once 0o600 save", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };

    // 1A. Create pairing intent as Alice
    const intentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: aliceHeaders,
      body: { device_label: "Alice MacBook Pro" },
    });
    expect(intentRes.status).toBe(201);
    const intent = intentRes.body as RunnerPairIntentCreatedView;
    expect(intent.short_code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
    expect(intent.short_code).not.toMatch(/[0O1I]/);
    expect(intent.cli_command).toBe(`pnpm start:runner -- pair ${intent.short_code}`);
    // Raw offer token MUST ONLY live in the `#offer=` hash fragment, never in query string
    const [uriBeforeHash, hashFragment] = intent.qr_pairing_uri.split("#");
    expect(uriBeforeHash).not.toContain("bcoffer_");
    expect(hashFragment).toMatch(/^offer=bcoffer_[A-Za-z0-9_-]+$/);

    // 1B. Owner polling works; non-owner polling is strictly 403
    const pollPending = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/runner/pair-intents/${intent.pair_id}`,
      headers: aliceHeaders,
    });
    expect(pollPending.status).toBe(200);
    expect((pollPending.body as RunnerPairIntentStatusView).status).toBe("pending");

    const pollForbidden = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/runner/pair-intents/${intent.pair_id}`,
      headers: bobHeaders,
    });
    expect(pollForbidden.status).toBe(403);

    // 1C. Exchange via unauthenticated Runner bootstrap endpoint
    const exchangeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { short_code: intent.short_code, device_label: "Alice Mac Studio" },
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = exchangeRes.body as RunnerPairExchangeResultView;
    expect(exchanged.device_id).toMatch(/^dev_pair_/);
    expect(exchanged.credential_token).toMatch(/^bcc_pair_/);
    expect(exchanged.owner_handle).toBe("alice");
    expect(exchanged.expires_in).toBeNull();

    // 1D. Owner polling immediately sees `claimed` + `claimed_device_id`
    const pollClaimed = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/runner/pair-intents/${intent.pair_id}`,
      headers: aliceHeaders,
    });
    expect(pollClaimed.status).toBe(200);
    const claimedStatus = pollClaimed.body as RunnerPairIntentStatusView;
    expect(claimedStatus.status).toBe("claimed");
    expect(claimedStatus.claimed_device_id).toBe(exchanged.device_id);

    // 1E. Replay of already-claimed short_code or #offer token is rejected with 409 PAIR_CODE_ALREADY_USED
    const replayShort = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { short_code: intent.short_code },
    });
    expect(replayShort.status).toBe(409);
    expect((replayShort.body as { error: { code: string } }).error.code).toBe(
      BC_GOLDEN_PATHS_ERROR_CODES.PAIR_CODE_ALREADY_USED,
    );

    const replayOffer = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { offer_token: intent.qr_pairing_uri },
    });
    expect(replayOffer.status).toBe(409);
    expect((replayOffer.body as { error: { code: string } }).error.code).toBe(
      BC_GOLDEN_PATHS_ERROR_CODES.PAIR_CODE_ALREADY_USED,
    );

    // 1F. Expired pair code returns 410 PAIR_CODE_EXPIRED
    const shortTtlRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: aliceHeaders,
      body: { device_label: "Expiring Device", ttl_ms: 5 },
    });
    const expiringIntent = shortTtlRes.body as RunnerPairIntentCreatedView;
    await new Promise((r) => setTimeout(r, 20));
    const expiredExchange = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { offer_token: expiringIntent.qr_pairing_uri },
    });
    expect(expiredExchange.status).toBe(410);
    expect((expiredExchange.body as { error: { code: string } }).error.code).toBe(
      BC_GOLDEN_PATHS_ERROR_CODES.PAIR_CODE_EXPIRED,
    );

    // 1G. Bearer bcc_pair_... immediately authenticates Runner heartbeats & job claims,
    // while strictly blocking business data-plane routes (`AT-34`) and cross-user device targeting!
    const hbRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { authorization: `Bearer ${exchanged.credential_token}` },
      body: { paused_locally: false, active_workspace_roots: [] },
    });
    expect(hbRes.status).toBe(200);

    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { authorization: `Bearer ${exchanged.credential_token}` },
      body: {},
    });
    expect(claimRes.status).toBe(200);

    const dataPlaneBlocked = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/auth/me",
      headers: { authorization: `Bearer ${exchanged.credential_token}` },
    });
    expect(dataPlaneBlocked.status).toBe(403);

    const bobActor = gateway.platformStore.resolveActorByHandle("bob");
    expect(() =>
      gateway.platformStore.ledger.assertActorCanUseDevice(
        exchanged.device_id,
        bobActor?.actor_id ?? "act_bob",
      ),
    ).toThrow(/another user's personal domain/);

    // 1H. Real CLI `node apps/runner/dist/cli.js pair <short_code> --once` saves 0o600 pair file
    const tempPairDir = createTempDir("cli-pair");
    const sharedDbPath = path.join(tempPairDir, "cli-pair.sqlite");
    const fileGateway = new BotCampApiGateway({ platformDbPath: sharedDbPath });
    const cliIntentRes = await fileGateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: aliceHeaders,
      body: { device_label: "CLI Pair Test" },
    });
    const cliIntent = cliIntentRes.body as RunnerPairIntentCreatedView;
    const pairFilePath = path.join(tempPairDir, "runner-device.json");
    const cliScript = path.resolve(process.cwd(), "apps/runner/dist/cli.js");

    let tcpBoundUrl: string | null = null;
    const srv = fileGateway.createNodeHttpServer();
    try {
      await new Promise<void>((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => resolve());
      });
      activeServers.push(srv);
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        tcpBoundUrl = `http://127.0.0.1:${String(addr.port)}`;
      }
    } catch {
      // OS sandbox blocks ephemeral TCP bind: close fileGateway lock & use preload bridge for real CLI spawn
      fileGateway.close();
    }

    let pairedViaTcp = false;
    if (tcpBoundUrl) {
      try {
        const { stdout } = await execFileAsync(
          process.execPath,
          [cliScript, "pair", cliIntent.short_code, "--once"],
          {
            env: {
              ...process.env,
              BOTCAMP_API_URL: tcpBoundUrl,
              BOTCAMP_RUNNER_PAIR_FILE: pairFilePath,
            },
          },
        );
        expect(stdout).toContain('"event":"botcamp_runner_paired"');
        pairedViaTcp = true;
      } catch {
        // Outbound loopback TCP blocked in air-gapped sandbox; fall through to preload bridge
        await new Promise<void>((resolve) => srv.close(() => resolve()));
        activeServers.pop();
        fileGateway.close();
      }
    }

    if (!pairedViaTcp) {
      const apiDistUrl = path.resolve(
        process.cwd(),
        "services/api/dist/index.js",
      );
      const preloadPath = path.join(tempPairDir, "fetch-bridge.mjs");
      fs.writeFileSync(
        preloadPath,
        [
          `import { BotCampApiGateway } from ${JSON.stringify(apiDistUrl)};`,
          `const dbPath = process.env.BOTCAMP_TEST_DB_PATH;`,
          `globalThis.fetch = async (url, init) => {`,
          `  const gw = new BotCampApiGateway({ platformDbPath: dbPath });`,
          `  try {`,
          `    const u = new URL(String(url));`,
          `    const out = await gw.handleRawHttpRequest({`,
          `      method: init?.method ?? "GET",`,
          `      url: u.pathname + u.search,`,
          `      headers: init?.headers ?? {},`,
          `      rawBody: typeof init?.body === "string" ? init.body : "",`,
          `    });`,
          `    return new Response(JSON.stringify(out.body), { status: out.status, headers: { "content-type": "application/json" } });`,
          `  } finally { gw.close(); }`,
          `};`,
        ].join("\n"),
        "utf8",
      );
      const { stdout } = await execFileAsync(
        process.execPath,
        ["--import", preloadPath, cliScript, "pair", cliIntent.short_code, "--once"],
        {
          env: {
            ...process.env,
            BOTCAMP_TEST_DB_PATH: sharedDbPath,
            BOTCAMP_API_URL: "http://127.0.0.1:4020",
            BOTCAMP_RUNNER_PAIR_FILE: pairFilePath,
          },
        },
      );
      expect(stdout).toContain('"event":"botcamp_runner_paired"');
    }

    fileGateway.close();

    expect(fs.existsSync(pairFilePath)).toBe(true);
    const savedJson = JSON.parse(fs.readFileSync(pairFilePath, "utf8")) as {
      device_id: string;
      credential_token: string;
      owner_handle: string;
    };
    expect(savedJson.device_id).toMatch(/^dev_pair_/);
    expect(savedJson.credential_token).toMatch(/^bcc_pair_/);
    expect(savedJson.owner_handle).toBe("alice");
    const modeBits = fs.statSync(pairFilePath).mode & 0o777;
    expect(modeBits).toBe(0o600);

    // Also verify direct helper with `#offer` URI
    const offerIntentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: aliceHeaders,
      body: { device_label: "Direct Offer Helper" },
    });
    const offerIntent = offerIntentRes.body as RunnerPairIntentCreatedView;
    const offerPairFile = path.join(tempPairDir, "offer-device.json");
    const offerSaved = await exchangeRunnerPairShortCode({
      apiUrl: "http://127.0.0.1:4020",
      shortCodeOrOffer: offerIntent.qr_pairing_uri,
      pairFilePath: offerPairFile,
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        const out = await gateway.handleRawHttpRequest({
          method: init?.method ?? "GET",
          url: u.pathname + u.search,
          rawBody: typeof init?.body === "string" ? init.body : "",
        });
        return new Response(JSON.stringify(out.body), { status: out.status });
      },
    });
    expect(offerSaved.credential_token).toMatch(/^bcc_pair_/);
    expect(fs.statSync(offerPairFile).mode & 0o777).toBe(0o600);
  });

  it("2) P0 Delta 1.2: Anchored annotations revision (v1 -> v2) synthesizes feedback when omitted, persists previous_artifacts & last_annotations, and applies targeted edits across text, table, and HTML", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const helperBot = gateway.platformStore.createBotActor({
      ownerActorId: aliceActor?.actor_id ?? "act_alice",
      displayName: "周报精修小助手",
      botEngine: "builtin",
    });

    const dm = gateway.platformStore.createOrGetDirectThread(
      aliceActor?.actor_id ?? "act_alice",
      helperBot.handle,
    );

    const v1Doc = [
      "# Q4 业务增长复盘报告",
      "",
      "## 一、核心摘要",
      "本季度整体转化率较上月稳步提升，但新客首单留存仍有较大优化空间。",
      "",
      "## 二、分渠道数据",
      "| 渠道名称 | 本月成交额 | 转化率 |",
      "| --- | --- | --- |",
      "| 自然搜索 | 320,000 | 4.8% |",
      "| 社群推荐 | 510,000 | 7.2% |",
      "",
      "## 三、保持不变的附录说明",
      "统计口径严格遵循财务净确认标准，无需改动本段。",
      "",
    ].join("\n");

    const v1Html = [
      '<section class="hero">',
      "  <h1>春季招募专场</h1>",
      '  <button class="apply-btn">立即报名</button>',
      "</section>",
    ].join("\n");

    const createdTask = gateway.platformStore.createWorkspaceTask({
      threadId: dm.thread.thread_id,
      title: "Q4 增长复盘与招募页",
      goal: "输出复盘报告与活动报名卡片",
      requestedByActorId: aliceActor?.actor_id ?? "act_alice",
      assignedBotActorId: helperBot.actor_id,
      status: "running",
    });
    gateway.platformStore.completeWorkspaceTaskDelivery({
      taskId: createdTask.task_id,
      summary: "已完成 v1 初稿交付",
      artifacts: [
        {
          filename: "q4-report.md",
          language: "markdown",
          content: v1Doc,
          summary: "Q4 复盘正文与渠道表",
        },
        {
          filename: "hero-card.html",
          language: "html",
          content: v1Html,
          summary: "活动报名网页卡片",
        },
      ],
    });

    // Submit anchored annotations WITHOUT `feedback` field -> auto-synthesizes feedback & updates exact targets!
    const reviseRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${createdTask.task_id}/revise`,
      headers: { "x-actor-handle": "alice" },
      body: {
        annotations: [
          {
            artifact_filename: "q4-report.md",
            anchor_kind: "text_quote",
            excerpt: "本季度整体转化率较上月稳步提升，但新客首单留存仍有较大优化空间。",
            instruction: "改为「Q4 整体转化率稳步增长 18%，下一步重点攻坚新客次月留存。」",
          },
          {
            artifact_filename: "q4-report.md",
            anchor_kind: "table_cells",
            excerpt: "| 渠道名称 | 本月成交额 | 转化率 |",
            instruction: "补上同比变化列",
          },
          {
            artifact_filename: "hero-card.html",
            anchor_kind: "dom_element",
            selector: "button.apply-btn",
            excerpt: "立即报名",
            instruction: "按钮颜色改深一点",
          },
        ],
      },
    });
    expect(reviseRes.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const taskV2Res = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${createdTask.task_id}`,
      headers: { "x-actor-handle": "alice" },
    });
    expect(taskV2Res.status).toBe(200);
    const taskV2 = (taskV2Res.body as { task: WorkspaceTaskView }).task;

    expect(taskV2.revision).toBe(2);
    expect(taskV2.status).toBe("delivered");
    expect(taskV2.previous_artifacts).toHaveLength(2);
    expect(taskV2.previous_artifacts[0]?.content).toBe(v1Doc);
    expect(taskV2.last_annotations).toHaveLength(3);

    const updatedMd = taskV2.artifacts.find((a) => a.filename === "q4-report.md");
    expect(updatedMd).toBeDefined();
    expect(updatedMd?.content).toContain(
      "Q4 整体转化率稳步增长 18%，下一步重点攻坚新客次月留存。",
    );
    expect(updatedMd?.content).toContain("同比变化 |");
    // Untouched section stays 100% preserved!
    expect(updatedMd?.content).toContain(
      "统计口径严格遵循财务净确认标准，无需改动本段。",
    );
    expect(updatedMd?.unified_diff).toContain("@@");

    const updatedHtml = taskV2.artifacts.find(
      (a) => a.filename === "hero-card.html",
    );
    expect(updatedHtml?.content).toContain("background-color: #1d4ed8");
    expect(updatedHtml?.content).toContain('data-revised="v2"');
  });

  it("3) P1 Delta 3.1: [✨ 照这个做] seeds Plaza templates, strips secrets/paths on publish-to-feed, and instantiates a real deliverable under the reuser's own account + increments BC09 metrics", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    // 3A. Startup Plaza feed already has >= 2 seeded `[✨ 照这个做]` templates
    const feedRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed",
      headers: { "x-actor-handle": "bob" },
    });
    expect(feedRes.status).toBe(200);
    const feedItems = (feedRes.body as { items: PlatformSocialPostView[] }).items;
    const seededWithTemplates = feedItems.filter((p) => Boolean(p.reusable_template));
    expect(seededWithTemplates.length).toBeGreaterThanOrEqual(2);

    // 3B. Alice completes a task whose goal & dir contain secrets/paths, then publishes to Plaza
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const agyActor = gateway.platformStore.resolveActorByHandle("agy_coder");
    const secretTask = gateway.platformStore.createWorkspaceTask({
      threadId: "thr_dm_alice_agy",
      title: "客户周度经营简报自动整理",
      goal: "读取 /Users/alice/Documents/secret-kpi 下的报表并使用 API Key sk-proj-supersecret1234567890 生成结构化周报",
      requestedByActorId: aliceActor?.actor_id ?? "act_alice",
      assignedBotActorId: agyActor?.actor_id ?? "act_agy_coder",
      sourceProjectDir: "/Users/alice/Documents/secret-kpi",
      status: "accepted",
      summary: "已完成客户周报结构化模板交付",
      artifacts: [
        {
          filename: "weekly-brief.md",
          language: "markdown",
          content: "# 客户周报\n\n- 本周关键进展与下周计划\n",
          summary: "客户周报标准版",
        },
      ],
    });

    const pubRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${secretTask.task_id}/publish-to-feed`,
      headers: { "x-actor-handle": "alice" },
      body: {
        title: "超好用的客户周报一键生成模板",
        body: "分享我们团队打磨好的周报结构，欢迎大家点击照这个做！ #周报 #效率",
      },
    });
    expect(pubRes.status).toBe(201);
    const publishedPost = (pubRes.body as { post: PlatformSocialPostView }).post;
    expect(publishedPost.reusable_template).toBeTruthy();
    const tplId = publishedPost.reusable_template?.template_id ?? "";
    expect(tplId).toMatch(/^tpl_/);

    // 3C. Public preview returns privacy guarantee & zero raw secrets
    const previewRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/templates/${tplId}`,
    });
    expect(previewRes.status).toBe(200);
    const preview = previewRes.body as TemplatePreviewResponseView;
    expect(preview.privacy_guarantee_zh).toBe(
      "已剥离原作者账号凭据、私密附件与目录授权；将使用你自己的身份与配额运行",
    );
    expect(JSON.stringify(preview)).not.toContain("sk-proj-supersecret");
    expect(JSON.stringify(preview)).not.toContain("/Users/alice");

    const beforeMetrics = gateway.platformStore.governance.getShareGrowthLoopMetrics({
      environments: ["saas_prod", "self_hosted"],
    });

    // 3D. Bob clicks `[✨ 照这个做]` -> instantiates strictly under Bob's own account & DM!
    const instRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/templates/${tplId}/instantiate`,
      headers: { "x-actor-handle": "bob" },
      body: {
        slot_values: {
          topic: "华东区新客增长双周复盘",
          focus_points: "突出续费率与渠道 ROI",
        },
      },
    });
    expect(instRes.status).toBe(201);
    const instBody = instRes.body as {
      thread_id: string;
      task: WorkspaceTaskView;
      instantiated_prompt: string;
    };
    expect(instBody.task.requested_by.handle).toBe("bob");
    expect(instBody.task.status).toBe("delivered");
    expect(instBody.task.artifacts.length).toBeGreaterThanOrEqual(1);
    expect(instBody.instantiated_prompt).toContain("华东区新客增长双周复盘");
    expect(instBody.instantiated_prompt).not.toContain("sk-proj-supersecret");
    expect(instBody.instantiated_prompt).not.toContain("/Users/alice");

    // Verify use_count + BC09 template_reused metric both incremented!
    const afterPreview = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/templates/${tplId}`,
    });
    expect(
      (afterPreview.body as TemplatePreviewResponseView).template.use_count,
    ).toBe(1);

    const afterMetrics = gateway.platformStore.governance.getShareGrowthLoopMetrics({
      environments: ["saas_prod", "self_hosted"],
    });
    expect(afterMetrics.template_reused_count).toBe(
      beforeMetrics.template_reused_count + 1,
    );
  });

  it("4) P1 Delta 3.2: Shared Bot group two-tier rule (group_draft_owner_approve): colleague revises an existing shared draft (v1 -> v2), non-owner approve returns 403 OWNER_APPROVAL_REQUIRED, owner approve on v2 succeeds", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const sharedBot = gateway.platformStore.createBotActor({
      ownerActorId: aliceActor?.actor_id ?? "act_alice",
      displayName: "产品组共享文书助手",
      botEngine: "builtin",
    });

    const createGroupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: {
        thread_kind: "group",
        title: "产品发布筹备组",
        member_handles: ["bob", sharedBot.handle],
      },
    });
    expect(createGroupRes.status).toBe(201);
    const groupId = (createGroupRes.body as { thread: { thread_id: string } })
      .thread.thread_id;

    // 4A. A new /task cannot borrow another member’s assistant.
    const draftMsgRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "bob" },
      body: {
        body: `@${sharedBot.handle} /task 起草一份对外发布公告初稿`,
      },
    });
    expect(draftMsgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    expect(gateway.platformStore.listWorkspaceTasks({threadId: groupId})).toHaveLength(0);
    // Existing shared drafts still require their original owner's approval.
    const draft = gateway.platformStore.createWorkspaceTask({
      threadId: groupId, title: "对外发布公告", goal: "起草公告", requestedByActorId: "act_bob",
      assignedBotActorId: sharedBot.actor_id, status: "running",
    });
    gateway.platformStore.completeWorkspaceTaskDelivery({
      taskId: draft.task_id, summary: "公告初稿",
      artifacts: [{filename: "draft.md", language: "markdown", content: "明确核心结论", summary: "公告初稿"}],
    });
    const listTasksV1 = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(groupId)}`,
      headers: { "x-actor-handle": "bob" },
    });
    const taskV1 = (listTasksV1.body as { items: WorkspaceTaskView[] }).items[0];
    expect(taskV1).toBeDefined();
    if (!taskV1) throw new Error("Expected group shared bot task v1");
    expect(taskV1.revision).toBe(1);
    expect(taskV1.status).toBe("waiting_approval");
    expect(taskV1.authority_owner_handle).toBe("alice");
    expect(taskV1.shared_bot_policy).toBe("group_draft_owner_approve");

    // 4B. Colleague Bob proposes revision v1 -> v2
    const reviseRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${taskV1.task_id}/revise`,
      headers: { "x-actor-handle": "bob" },
      body: {
        annotations: [
          {
            artifact_filename: taskV1.artifacts[0]?.filename ?? "deliverable-draft.md",
            anchor_kind: "text_quote",
            excerpt: "明确核心结论",
            instruction: "补充正式上线时间为周五晚 20:00",
          },
        ],
      },
    });
    expect(reviseRes.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const detailV2Res = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${taskV1.task_id}`,
      headers: { "x-actor-handle": "bob" },
    });
    const taskV2 = (detailV2Res.body as { task: WorkspaceTaskView }).task;
    expect(taskV2.revision).toBe(2);
    expect(taskV2.status).toBe("waiting_approval");

    // 4C. Non-owner colleague Bob attempts to approve -> 403 OWNER_APPROVAL_REQUIRED
    const bobApproveRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${taskV1.task_id}/approve`,
      headers: { "x-actor-handle": "bob" },
      body: {},
    });
    expect(bobApproveRes.status).toBe(403);
    const bobErr = (bobApproveRes.body as {
      error: { code: string; message: string };
    }).error;
    expect(bobErr.code).toBe(BC_GOLDEN_PATHS_ERROR_CODES.OWNER_APPROVAL_REQUIRED);
    expect(bobErr.message).toBe(
      "群成员可直接起草或提出修改建议；确认落盘/对外执行需由负责人 @alice 拍板",
    );

    // 4D. Authority owner Alice approves v2 -> 200 OK (`delivered`)
    const aliceApproveRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${taskV1.task_id}/approve`,
      headers: { "x-actor-handle": "alice" },
      body: { expected_revision: 2 },
    });
    expect(aliceApproveRes.status).toBe(200);
    expect(
      (aliceApproveRes.body as { task: WorkspaceTaskView }).task.status,
    ).toBe("delivered");
  });

  it("5) P2 Delta 2.1 + 2.2: [📌 以后交给它] promote-to-bot extracts revisions into platform_bot_memories, and [⏰ 设为定时任务 · 先试跑一次] executes once, skips with skipped_zero_token_precheck (0 tokens) when unchanged, and always allows pause under quota exhaustion", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const writerBot = gateway.platformStore.createBotActor({
      ownerActorId: aliceActor?.actor_id ?? "act_alice",
      displayName: "日报起草员",
      botEngine: "builtin",
    });
    const dm = gateway.platformStore.createOrGetDirectThread(
      aliceActor?.actor_id ?? "act_alice",
      writerBot.handle,
    );

    // 5A. Create task & run an anchored revision so task carries real revision learnings
    const baseTask = gateway.platformStore.createWorkspaceTask({
      threadId: dm.thread.thread_id,
      title: "每日晨会重点风险汇总",
      goal: "汇总昨日线上告警、阻塞项与今日优先级",
      requestedByActorId: aliceActor?.actor_id ?? "act_alice",
      assignedBotActorId: writerBot.actor_id,
      status: "running",
    });
    gateway.platformStore.completeWorkspaceTaskDelivery({
      taskId: baseTask.task_id,
      summary: "初稿完成",
      artifacts: [
        {
          filename: "morning-sync.md",
          language: "markdown",
          content: "# 每日晨会汇总\n\n- 线上运行平稳，待确认告警阈值。\n",
          summary: "晨会简报",
        },
      ],
    });

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${baseTask.task_id}/revise`,
      headers: aliceHeaders,
      body: {
        annotations: [
          {
            artifact_filename: "morning-sync.md",
            anchor_kind: "text_quote",
            excerpt: "线上运行平稳，待确认告警阈值。",
            instruction: "必须在首段标出 P0/P1 级别并附上值班负责人姓名",
          },
        ],
      },
    });
    await gateway.botOrchestrator.waitForIdle();

    // 5B. Promote revised task into a persistent Bot (`[📌 以后交给它]`)
    const promoteRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${baseTask.task_id}/promote-to-bot`,
      headers: aliceHeaders,
      body: {
        mode: "create_bot",
        display_name: "晨会风险巡检官",
        trigger_hint: "每天早上整理群内未关闭的告警与阻塞消息",
      },
    });
    expect(promoteRes.status).toBe(201);
    const promoted = promoteRes.body as TaskToBotPromoteResultView;
    expect(promoted.bot.display_name).toBe("晨会风险巡检官");
    expect(promoted.bot.owner_handle).toBe("alice");
    expect(promoted.extracted_rules_count).toBeGreaterThanOrEqual(2);

    const playbookRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/bots/${promoted.bot.handle}/playbook`,
      headers: aliceHeaders,
    });
    expect(playbookRes.status).toBe(200);
    const playbook = playbookRes.body as BotPlaybookView;
    expect(playbook.memories.length).toBe(promoted.extracted_rules_count);
    expect(
      playbook.memories.some(
        (m) =>
          m.rule_kind === "pitfall_avoid" &&
          m.rule_text.includes("必须在首段标出 P0/P1 级别"),
      ),
    ).toBe(true);

    // 5C. Create schedule (`[⏰ 设为定时任务]`, default paused until dry-run / activation)
    const createSchedRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHeaders,
      body: {
        source_task_id: baseTask.task_id,
        bot_handle: promoted.bot.handle,
        target_thread_id: dm.thread.thread_id,
        title: "工作日上午 09:00 晨会简报",
        instruction: "汇总会话最新风险点并生成晨会简报卡片",
        cadence_kind: "weekdays",
        run_time_local: "09:00",
        timezone: "Asia/Shanghai",
        precheck_mode: "skip_if_unchanged",
        quiet_when_empty: true,
      },
    });
    expect(createSchedRes.status).toBe(201);
    const createdSched = (createSchedRes.body as { schedule: BotScheduleView })
      .schedule;
    expect(createdSched.status).toBe("paused");
    expect(createdSched.dry_run_passed).toBe(false);

    // 5D. 1st `[先试跑一次]` -> executes real turn (`executed_succeeded`) & sets `dry_run_passed = true`
    const testRun1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${createdSched.schedule_id}/test-run`,
      headers: aliceHeaders,
      body: {},
    });
    expect(testRun1.status).toBe(200);
    const run1Body = testRun1.body as BotScheduleTestRunResultView;
    expect(run1Body.run.outcome).toBe("executed_succeeded");
    expect(run1Body.run.tokens_used).toBeGreaterThan(0);
    expect(run1Body.schedule.dry_run_passed).toBe(true);
    expect(run1Body.task?.status).toBe("delivered");

    // 5E. 2nd `[先试跑一次]` with ZERO new messages in thread -> `skipped_zero_token_precheck` & `tokens_used === 0`!
    const testRun2 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${createdSched.schedule_id}/test-run`,
      headers: aliceHeaders,
      body: {},
    });
    expect(testRun2.status).toBe(200);
    const run2Body = testRun2.body as BotScheduleTestRunResultView;
    expect(run2Body.run.outcome).toBe("skipped_zero_token_precheck");
    expect(run2Body.run.tokens_used).toBe(0);

    // 5F. Activate schedule, then exhaust Alice's billing quota -> pausing (`status: "paused"`) MUST STILL SUCCEED (BC10)!
    const activateRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/schedules/${createdSched.schedule_id}`,
      headers: aliceHeaders,
      body: { status: "active" },
    });
    expect(activateRes.status).toBe(200);
    expect(
      (activateRes.body as { schedule: BotScheduleView }).schedule.status,
    ).toBe("active");

    const billRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/billing-accounts",
      headers: aliceHeaders,
      body: {
        account_kind: "personal",
        domain_space_id: `personal:${aliceActor?.actor_id ?? "act_alice"}`,
        display_name: "Alice Exhausted Personal Quota",
        quota_limit_units: 10,
      },
    });
    const billId = (
      billRes.body as { billing_account: { billing_account_id: string } }
    ).billing_account.billing_account_id;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/billing-accounts/${billId}/quota`,
      headers: aliceHeaders,
      body: { status: "quota_exhausted", used_units: 10 },
    });

    const pauseUnderExhaustedQuota = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/schedules/${createdSched.schedule_id}`,
      headers: aliceHeaders,
      body: { status: "paused" },
    });
    expect(pauseUnderExhaustedQuota.status).toBe(200);
    expect(
      (pauseUnderExhaustedQuota.body as { schedule: BotScheduleView }).schedule
        .status,
    ).toBe("paused");

    const listRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/schedules",
      headers: aliceHeaders,
    });
    expect(listRes.status).toBe(200);
    const schedules = (listRes.body as { items: BotScheduleView[] }).items;
    expect(schedules).toHaveLength(1);
    expect(schedules[0]?.latest_run?.outcome).toBe(
      "skipped_zero_token_precheck",
    );
  });
});
