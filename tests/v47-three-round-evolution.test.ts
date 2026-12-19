import { createHash } from "node:crypto";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type PlatformSocialPostView,
  type WorkspaceTaskView,
} from "../services/api/src/index.ts";
import { InMemorySharedEventBus } from "../services/api/src/platform-events.ts";
import { resolveVersion } from "../scripts/release-policy.ts";
import { PlatformStore } from "../services/api/src/platform-store.ts";

interface HttpRes<T = unknown> {
  readonly status: number;
  readonly headers: Headers;
  readonly body: T;
  readonly rawText: string;
}

const tempDirs: string[] = [];
const openGateways: BotCampApiGateway[] = [];
const openServers: Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv?.listening) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }
  while (openGateways.length > 0) {
    openGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createServerInstance(
  prefix: string,
  extraOpts?: {
    readonly externalEventBus?: InMemorySharedEventBus;
    readonly dbPath?: string;
  },
): {
  readonly dir: string;
  readonly dbPath: string;
  readonly gateway: BotCampApiGateway;
  readonly server: Server;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  const dbPath = extraOpts?.dbPath ?? path.join(dir, "platform.sqlite");
  const gateway = new BotCampApiGateway({
    platformDbPath: dbPath,
    autoSeedPlatform: true,
    cleanWorkspaceBootstrap: true,
    defaultBrowserPrincipalId: null,
    ...(extraOpts?.externalEventBus
      ? { externalEventBus: extraOpts.externalEventBus }
      : {}),
  });
  openGateways.push(gateway);
  const server = gateway.createNodeHttpServer();
  openServers.push(server);
  return { dir, dbPath, gateway, server };
}

async function ensureListening(server: Server): Promise<number> {
  const existing = server.address();
  if (existing && typeof existing === "object") {
    return existing.port;
  }
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const bound = server.address();
      if (!bound || typeof bound !== "object") {
        reject(new Error("Failed to bind test server"));
        return;
      }
      resolve(bound.port);
    });
  });
}

async function reqHttp<T = unknown>(
  server: Server,
  method: string,
  urlPath: string,
  opts?: {
    readonly token?: string;
    readonly body?: unknown;
    readonly headers?: Record<string, string>;
    readonly expectRawText?: boolean;
  },
): Promise<HttpRes<T>> {
  const port = await ensureListening(server);
  const payload =
    opts?.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const headers: Record<string, string> = {
    accept: opts?.expectRawText ? "*/*" : "application/json",
    ...(opts?.headers ?? {}),
  };
  if (opts?.token) {
    headers["authorization"] = `Bearer ${opts.token}`;
  }
  if (payload !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(payload));
  }

  const res = await fetch(`http://127.0.0.1:${String(port)}${urlPath}`, {
    method,
    headers,
    ...(payload !== undefined ? { body: payload } : {}),
  });
  const rawText = await res.text();
  let parsed = {} as T;
  if (!opts?.expectRawText && rawText.length > 0) {
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      parsed = rawText as unknown as T;
    }
  }
  return {
    status: res.status,
    headers: res.headers,
    body: parsed,
    rawText,
  };
}

async function registerUser(
  server: Server,
  handle: string,
  displayName: string,
  password = "StrongPassword123!",
): Promise<{
  readonly token: string;
  readonly handle: string;
  readonly actorId: string;
}> {
  const res = await reqHttp<{
    readonly session_token: string;
    readonly actor: { readonly actor_id: string; readonly handle: string };
  }>(server, "POST", "/v1/platform/auth/register", {
    body: { handle, display_name: displayName, password },
  });
  expect(res.status).toBe(201);
  return {
    token: res.body.session_token,
    handle: res.body.actor.handle,
    actorId: res.body.actor.actor_id,
  };
}

describe("v1.2 -> v1.4 Three-Round 20-Subagent Evolution & Scale Acceptance", () => {
  it("1) delivers true side-by-side comparison tables with balanced parentheses, v1-v4 snapshot rollback, and owner-gated accepted reopen", async () => {
    const { gateway, server } = createServerInstance("bc-v47-t1-");
    const owner = await registerUser(server, "partner_zhou", "周叙 · 法务合伙人");
    const peer = await registerUser(server, "analyst_he", "何分析师");

    const groupRes = await reqHttp<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: owner.token,
      body: {
        thread_kind: "group",
        title: "企业软件选型评审组",
        member_handles: ["analyst_he", "data_helper"],
      },
    });
    expect(groupRes.status).toBe(201);
    const threadId = groupRes.body.thread.thread_id;

    // Dispatch comparison prompt with parenthetical CapEx/OpEx facets
    const msgRes = await reqHttp(
      server,
      "POST",
      `/v1/platform/im/threads/${threadId}/messages`,
      {
        token: owner.token,
        body: {
          body: "@data_helper /task 对比两套企业私有化知识库软件采购方案：一次性软件授权买断费 (CapEx, 含首年维保) vs 按年订阅 SaaS 服务费 (OpEx, 含云端算力)，评估加密标准与数据合规 SLA",
        },
      },
    );
    expect(msgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const tasksRes = await reqHttp<{
      readonly items: readonly WorkspaceTaskView[];
    }>(server, "GET", `/v1/platform/workspace/tasks?thread_id=${threadId}`, {
      token: owner.token,
    });
    expect(tasksRes.status).toBe(200);
    const task1 = tasksRes.body.items.find((t) => t.thread_id === threadId);
    expect(task1).toBeDefined();
    if (!task1) return;

    const v1Content = task1.artifacts[0]?.content ?? "";
    expect(v1Content).toContain("| 评估维度 |");
    expect(v1Content).toContain("(CapEx");
    expect(v1Content).toContain("(OpEx");
    expect(v1Content).not.toContain("环保 FSC/GRS");
    expect(v1Content).not.toContain("目标规模基线");

    // Revise to v2 and v3, then rollback to v1 -> produces v4 preserving full history [1,2,3,4]
    const rev2 = await reqHttp<{ readonly task: WorkspaceTaskView }>(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/revise`,
      {
        token: owner.token,
        body: { feedback: "补充首年驻场 SLA 为 7x24 小时 15 分钟内响应" },
      },
    );
    expect(rev2.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const rev3 = await reqHttp<{ readonly task: WorkspaceTaskView }>(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/revise`,
      {
        token: owner.token,
        body: { feedback: "增加三年期总拥有成本 TCO 折算说明" },
      },
    );
    expect(rev3.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const rb4 = await reqHttp<{ readonly task: WorkspaceTaskView }>(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/rollback`,
      {
        token: owner.token,
        body: { target_revision: 1 },
      },
    );
    expect(rb4.status).toBe(200);
    expect(rb4.body.task.revision).toBe(4);
    expect(rb4.body.task.revision_history?.map((h) => h.revision)).toEqual([
      1, 2, 3, 4,
    ]);

    // Accept v4 -> casual revise returns 409; ordinary group member reopen returns 403; owner reopen returns 200 (v5)
    const accRes = await reqHttp<{ readonly task: WorkspaceTaskView }>(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/accept`,
      { token: owner.token, body: {} },
    );
    expect(accRes.status).toBe(200);
    expect(accRes.body.task.status).toBe("accepted");

    const casualRevise = await reqHttp(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/revise`,
      { token: owner.token, body: { feedback: "误触直接修订" } },
    );
    expect(casualRevise.status).toBe(409);

    const peerReopen = await reqHttp(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/reopen`,
      { token: peer.token, body: {} },
    );
    expect(peerReopen.status).toBe(403);

    const ownerReopen = await reqHttp<{ readonly task: WorkspaceTaskView }>(
      server,
      "POST",
      `/v1/platform/workspace/tasks/${task1.task_id}/reopen`,
      { token: owner.token, body: {} },
    );
    expect(ownerReopen.status).toBe(200);
    expect(ownerReopen.body.task.status).toBe("delivered");
    expect(ownerReopen.body.task.revision).toBe(5);
  });

  it("2) enforces broadcast channel forward ACL, post edit/delete FTS sync, retracted reaction 409, and full bilateral blocks", async () => {
    const { server } = createServerInstance("bc-v47-t2-");
    const creator = await registerUser(server, "editor_mo", "莫主编");
    const reader = await registerUser(server, "reader_chen", "陈读者");
    const outsider = await registerUser(server, "outsider_wu", "吴旁观");

    // Create public broadcast channel
    const chanRes = await reqHttp<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: creator.token,
      body: {
        thread_kind: "channel",
        title: "莫主编深度研究频道",
        is_public: true,
      },
    });
    expect(chanRes.status).toBe(201);
    const channelId = chanRes.body.thread.thread_id;

    // Subscriber joins via /join, cannot forward posts into channel (403), while owner can (201)
    const joinRes = await reqHttp(
      server,
      "POST",
      `/v1/platform/im/threads/${channelId}/join`,
      { token: reader.token, body: {} },
    );
    expect(joinRes.status).toBe(200);

    const postRes = await reqHttp<{ readonly post: PlatformSocialPostView }>(
      server,
      "POST",
      "/v1/platform/social/posts",
      {
        token: creator.token,
        body: {
          title: "初版标题独有词alpha99",
          body: "这是一篇关于中大型知识库架构的深度调研独有词alpha99。",
          tags: ["知识库"],
        },
      },
    );
    expect(postRes.status).toBe(201);
    const postId = postRes.body.post.post_id;

    const subForward = await reqHttp(
      server,
      "POST",
      `/v1/platform/social/posts/${postId}/forward`,
      {
        token: reader.token,
        body: { thread_id: channelId },
      },
    );
    expect(subForward.status).toBe(403);

    const ownerForward = await reqHttp(
      server,
      "POST",
      `/v1/platform/social/posts/${postId}/forward`,
      {
        token: creator.token,
        body: { thread_id: channelId },
      },
    );
    expect(ownerForward.status).toBe(201);

    // Edit post -> edited_at set, FTS updated (new term matches, old term gone)
    const editRes = await reqHttp<{ readonly post: PlatformSocialPostView }>(
      server,
      "PATCH",
      `/v1/platform/social/posts/${postId}`,
      {
        token: creator.token,
        body: {
          title: "修订版标题独有词beta88",
          body: "修订后的企业知识库架构终稿独有词beta88。",
          tags: ["知识库", "已核验"],
        },
      },
    );
    expect(editRes.status).toBe(200);
    expect(editRes.body.post.edited_at).toBeTruthy();

    const searchOld = await reqHttp<{
      readonly counts: { readonly posts: number };
    }>(server, "GET", "/v1/platform/search?q=独有词alpha99&scope=posts", {
      token: reader.token,
    });
    expect(searchOld.body.counts.posts).toBe(0);

    const searchNew = await reqHttp<{
      readonly counts: { readonly posts: number };
    }>(server, "GET", "/v1/platform/search?q=独有词beta88&scope=posts", {
      token: reader.token,
    });
    expect(searchNew.body.counts.posts).toBe(1);

    // Delete post -> channel message exposes forwarded_post_deleted: true AND message search no longer leaks beta88
    const delRes = await reqHttp(
      server,
      "DELETE",
      `/v1/platform/social/posts/${postId}`,
      { token: creator.token },
    );
    expect(delRes.status).toBe(200);

    const chanMsgs = await reqHttp<{
      readonly messages: readonly {
        readonly forwarded_post_deleted?: boolean;
        readonly body: string;
      }[];
    }>(server, "GET", `/v1/platform/im/threads/${channelId}/messages`, {
      token: reader.token,
    });
    expect(chanMsgs.status).toBe(200);
    const fwdMsg = chanMsgs.body.messages.find(
      (m) => m.forwarded_post_deleted === true,
    );
    expect(fwdMsg).toBeDefined();

    const searchDeletedFwd = await reqHttp<{
      readonly counts: { readonly messages: number };
    }>(server, "GET", "/v1/platform/search?q=独有词beta88&scope=messages", {
      token: reader.token,
    });
    expect(searchDeletedFwd.body.counts.messages).toBe(0);

    // Retracted message reaction -> non-member gets 403 first, member gets 409
    const dmRes = await reqHttp<{
      readonly thread: { readonly thread_id: string };
    }>(server, "POST", "/v1/platform/im/threads", {
      token: creator.token,
      body: {
        thread_kind: "direct",
        target_handle: "reader_chen",
      },
    });
    expect(dmRes.status).toBe(201);
    const dmId = dmRes.body.thread.thread_id;

    const sentMsg = await reqHttp<{
      readonly message: { readonly message_id: string };
    }>(server, "POST", `/v1/platform/im/threads/${dmId}/messages`, {
      token: creator.token,
      body: { body: "中枢撤回测试单字消息" },
    });
    expect(sentMsg.status).toBe(201);
    const msgId = sentMsg.body.message.message_id;

    // 1-char CJK search (`q=中`) finds DM for member, 0 for outsider
    const cjkMember = await reqHttp<{
      readonly counts: { readonly messages: number };
    }>(server, "GET", "/v1/platform/search?q=中&scope=messages", {
      token: creator.token,
    });
    expect(cjkMember.status).toBe(200);
    expect(cjkMember.body.counts.messages).toBeGreaterThanOrEqual(1);

    const cjkOutsider = await reqHttp<{
      readonly counts: { readonly messages: number };
    }>(server, "GET", "/v1/platform/search?q=中&scope=messages", {
      token: outsider.token,
    });
    expect(cjkOutsider.status).toBe(200);
    expect(cjkOutsider.body.counts.messages).toBe(0);

    await reqHttp(
      server,
      "POST",
      `/v1/platform/im/messages/${msgId}/retract`,
      { token: creator.token, body: {} },
    );

    const outsiderReact = await reqHttp(
      server,
      "POST",
      `/v1/platform/im/messages/${msgId}/react`,
      { token: outsider.token, body: { emoji: "👍" } },
    );
    expect(outsiderReact.status).toBe(403);

    const memberReact = await reqHttp(
      server,
      "POST",
      `/v1/platform/im/messages/${msgId}/react`,
      { token: reader.token, body: { emoji: "👍" } },
    );
    expect(memberReact.status).toBe(409);

    // Bilateral block completeness: creator publishes post, blocks reader -> reader cannot see creator's post in feed OR profile recent_posts
    const post2 = await reqHttp<{ readonly post: PlatformSocialPostView }>(
      server,
      "POST",
      "/v1/platform/social/posts",
      {
        token: creator.token,
        body: {
          title: "拉黑可见性验证帖",
          body: "双向拉黑后被拉黑方也不应看到此动态。",
        },
      },
    );
    expect(post2.status).toBe(201);

    const blockRes = await reqHttp(server, "POST", "/v1/platform/blocks", {
      token: creator.token,
      body: { handle: "reader_chen" },
    });
    expect([200, 201]).toContain(blockRes.status);

    const readerFeed = await reqHttp<{
      readonly items: readonly PlatformSocialPostView[];
    }>(server, "GET", "/v1/platform/social/feed", { token: reader.token });
    expect(
      readerFeed.body.items.some((p) => p.post_id === post2.body.post.post_id),
    ).toBe(false);

    const readerViewsCreatorProfile = await reqHttp<{
      readonly recent_posts: readonly unknown[];
      readonly blocked_either_way?: boolean;
    }>(server, "GET", "/v1/platform/profiles/editor_mo", {
      token: reader.token,
    });
    expect(readerViewsCreatorProfile.status).toBe(403);
    expect(readerViewsCreatorProfile.body).not.toHaveProperty("actor");
  });

  it("3) verifies IANA timezone schedules + export, admin-only hardlink DB+blob backup, principal-scoped ETag/304, /metrics, /sw.js, and multi-node EventBus", async () => {
    const sharedBus = new InMemorySharedEventBus();
    const nodeA = createServerInstance("bc-v47-nodeA-", {
      externalEventBus: sharedBus,
    });
    const nodeB = createServerInstance("bc-v47-nodeB-", {
      externalEventBus: sharedBus,
    });

    const user = await registerUser(nodeA.server, "ops_tang", "唐运营");

    // 1. IANA timezone schedules shift next_run_at deterministically + appear in /account/export
    const schedCreate = await reqHttp<{
      readonly schedule: {
        readonly schedule_id: string;
        readonly next_run_at: string;
      };
    }>(nodeA.server, "POST", "/v1/platform/schedules", {
      token: user.token,
      body: {
        bot_handle: "data_helper",
        title: "每日全球市场晨报",
        prompt: "汇总昨日重点线索",
        cadence_kind: "daily",
        run_time_local: "09:30",
        timezone: "UTC",
        enabled: true,
      },
    });
    expect(schedCreate.status).toBe(201);
    const scheduleId = schedCreate.body.schedule.schedule_id;
    const utcNext = schedCreate.body.schedule.next_run_at;

    const schedPatch = await reqHttp<{
      readonly schedule: { readonly next_run_at: string };
    }>(nodeA.server, "PATCH", `/v1/platform/schedules/${scheduleId}`, {
      token: user.token,
      body: { timezone: "Asia/Tokyo" },
    });
    expect(schedPatch.status).toBe(200);
    expect(schedPatch.body.schedule.next_run_at).not.toBe(utcNext);

    const exported = await reqHttp<{
      readonly schedules?: readonly { readonly schedule_id: string }[];
      readonly threads?: readonly unknown[];
    }>(nodeA.server, "GET", "/v1/platform/account/export", {
      token: user.token,
    });
    expect(exported.status).toBe(200);
    expect(
      exported.body.schedules?.some((s) => s.schedule_id === scheduleId),
    ).toBe(true);
    expect(Array.isArray(exported.body.threads)).toBe(true);

    const schedDel = await reqHttp(
      nodeA.server,
      "DELETE",
      `/v1/platform/schedules/${scheduleId}`,
      { token: user.token },
    );
    expect(schedDel.status).toBe(200);

    // 2. Non-admin POST /v1/platform/admin/backup MUST be rejected with 403
    const nonAdminBackup = await reqHttp(
      nodeA.server,
      "POST",
      "/v1/platform/admin/backup",
      { token: user.token, body: {} },
    );
    expect(nonAdminBackup.status).toBe(403);

    // 3. Upload binary -> verify fs_sha256 + backupBundleToDir + verifyBackupBundleDir + missing-blob 404 before 304
    const binaryPayload = Buffer.alloc(16_384, 0x5a);
    const expectedSha = createHash("sha256")
      .update(binaryPayload)
      .digest("hex");
    const uploadRes = await reqHttp<{
      readonly upload: { readonly upload_id: string; readonly sha256: string };
    }>(nodeA.server, "POST", "/v1/platform/uploads", {
      token: user.token,
      body: {
        filename: "contract-annex.bin",
        mime_type: "application/octet-stream",
        content_base64: binaryPayload.toString("base64"),
      },
    });
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.body.upload.sha256).toBe(expectedSha);

    const raw1 = await reqHttp(
      nodeA.server,
      "GET",
      `/v1/platform/uploads/${uploadRes.body.upload.upload_id}/raw`,
      { token: user.token, expectRawText: true },
    );
    expect(raw1.status).toBe(200);
    const uploadEtag = raw1.headers.get("etag") ?? "";
    expect(uploadEtag.length).toBeGreaterThan(0);

    const raw304 = await reqHttp(
      nodeA.server,
      "GET",
      `/v1/platform/uploads/${uploadRes.body.upload.upload_id}/raw`,
      {
        token: user.token,
        headers: { "if-none-match": uploadEtag },
        expectRawText: true,
      },
    );
    expect(raw304.status).toBe(304);

    const backupDir = path.join(nodeA.dir, "verified-backup-bundle");
    const manifest = nodeA.gateway.platformStore.backupBundleToDir(backupDir);
    expect(manifest.blob_count).toBe(1);
    const verifyOk = PlatformStore.verifyBackupBundleDir(backupDir);
    expect(verifyOk.ok).toBe(true);

    // Delete underlying .blob file -> even with matching If-None-Match, server returns 404 (never stale 304)
    const liveBlobPath = path.join(
      `${nodeA.dbPath}.blobs`,
      "sha256",
      expectedSha.slice(0, 2),
      expectedSha.slice(2, 4),
      `${expectedSha}.blob`,
    );
    fs.unlinkSync(liveBlobPath);
    const missingBlobRes = await reqHttp(
      nodeA.server,
      "GET",
      `/v1/platform/uploads/${uploadRes.body.upload.upload_id}/raw`,
      {
        token: user.token,
        headers: { "if-none-match": uploadEtag },
        expectRawText: true,
      },
    );
    expect(missingBlobRes.status).toBe(404);

    // 4. Principal-scoped ETag/304 on /v1/platform/circles, /sw.js serving, and Prometheus /metrics
    const circles200 = await reqHttp(
      nodeA.server,
      "GET",
      "/v1/platform/circles",
      { token: user.token },
    );
    expect(circles200.status).toBe(200);
    const circlesEtag = circles200.headers.get("etag") ?? "";
    expect(circlesEtag.length).toBeGreaterThan(0);

    const circles304 = await reqHttp(
      nodeA.server,
      "GET",
      "/v1/platform/circles",
      {
        token: user.token,
        headers: { "if-none-match": circlesEtag },
        expectRawText: true,
      },
    );
    expect(circles304.status).toBe(304);

    const swRes = await reqHttp(nodeA.server, "GET", "/sw.js", {
      expectRawText: true,
    });
    expect(swRes.status).toBe(200);
    expect(swRes.rawText).toContain("botcamp-app-shell-v" + resolveVersion(process.env["BOTCAMP_RELEASE_VERSION"]));

    const metricsRes = await reqHttp(nodeA.server, "GET", "/metrics", {
      expectRawText: true,
    });
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.rawText).toContain("botcamp_http_requests_total");
    expect(metricsRes.rawText).toContain("botcamp_sqlite_db_bytes");

    // 5. Cross-node ExternalEventBusAdapter fan-out without echo duplication
    const receivedOnNodeB: string[] = [];
    const unsubscribeB = nodeB.gateway.platformEvents.subscribe(
      user.actorId,
      (event) => {
        if (event.type === "social.post.created") {
          receivedOnNodeB.push(String(event.seq));
        }
      },
    );
    await reqHttp(nodeA.server, "POST", "/v1/platform/social/posts", {
      token: user.token,
      body: {
        title: "跨网关事件扇出测试",
        body: "Node A 写入，Node B 实时收到且无回声重复。",
      },
    });
    unsubscribeB();
    expect(receivedOnNodeB.length).toBe(1);
  });
});
