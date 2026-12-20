import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CircleSummaryView,
  SyncPullResponse,
  SyncPushResponse,
  SyncReplicateResult,
  SyncStatusView,
} from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  assertSafeSyncUpstreamUrl,
  type AuthSessionResult,
  type BotPlaybookView,
  type PlatformMessageView,
  type PlatformThreadSummary,
  type PublicActorView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import { parseSyncPullSinceParam } from "../services/api/src/cloud-sync-service.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const activeServers: http.Server[] = [];
const activeGateways: BotCampApiGateway[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Invokes a real `http.Server` returned by `BotCampApiGateway.createNodeHttpServer()`
 * using the standard Fetch API `Response` contract (used as fallback only when a
 * network-isolated sandbox denies `connect` EPERM on loopback sockets).
 */
async function invokeNodeHttpServerAsFetch(
  server: http.Server,
  targetUrl: URL,
  init?: RequestInit,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const reqHeaders: Record<string, string> = {
    host: targetUrl.host,
  };
  if (init?.headers) {
    const hdrs = new Headers(init.headers);
    hdrs.forEach((val, key) => {
      reqHeaders[key.toLowerCase()] = val;
    });
  }

  let rawBodyBuf: Buffer | null = null;
  if (typeof init?.body === "string") {
    rawBodyBuf = Buffer.from(init.body, "utf8");
  } else if (init?.body instanceof Uint8Array) {
    rawBodyBuf = Buffer.from(init.body);
  }
  if (rawBodyBuf !== null && !reqHeaders["content-length"]) {
    reqHeaders["content-length"] = String(rawBodyBuf.byteLength);
  }

  return new Promise<Response>((resolve) => {
    const req = new EventEmitter() as EventEmitter & {
      method: string;
      url: string;
      headers: Record<string, string>;
      destroyed: boolean;
      paused: boolean;
      pause: () => void;
      destroy: () => void;
    };
    req.method = method;
    req.url = `${targetUrl.pathname}${targetUrl.search}`;
    req.headers = reqHeaders;
    req.destroyed = false;
    req.paused = false;
    req.pause = () => {
      req.paused = true;
    };
    req.destroy = () => {
      req.destroyed = true;
    };

    const outHeaders = new Headers();
    const outChunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      writableEnded: false,
      getHeader(name: string) {
        return outHeaders.get(name) ?? undefined;
      },
      setHeader(name: string, value: string | number | readonly string[]) {
        if (Array.isArray(value)) {
          outHeaders.delete(name);
          for (const v of value) {
            outHeaders.append(name, String(v));
          }
        } else {
          outHeaders.set(name, String(value));
        }
      },
      writeHead(
        statusCode: number,
        headersObj?: Record<string, string | number | readonly string[]>,
      ) {
        res.statusCode = statusCode;
        if (headersObj) {
          for (const [k, v] of Object.entries(headersObj)) {
            res.setHeader(k, v);
          }
        }
        return res;
      },
      write(chunk: string | Buffer | Uint8Array) {
        outChunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
              ? Buffer.from(chunk)
              : Buffer.from(chunk, "utf8"),
        );
        return true;
      },
      end(
        chunkOrCb?: string | Buffer | Uint8Array | (() => void),
        cb?: () => void,
      ) {
        if (typeof chunkOrCb === "function") {
          cb = chunkOrCb;
        } else if (chunkOrCb !== undefined) {
          outChunks.push(
            Buffer.isBuffer(chunkOrCb)
              ? chunkOrCb
              : chunkOrCb instanceof Uint8Array
                ? Buffer.from(chunkOrCb)
                : Buffer.from(chunkOrCb, "utf8"),
          );
        }
        res.writableEnded = true;
        if (cb) {
          cb();
        }
        const bodyBuf = Buffer.concat(outChunks);
        const isNullBodyStatus =
          res.statusCode === 204 ||
          res.statusCode === 205 ||
          res.statusCode === 304;
        resolve(
          new Response(isNullBodyStatus ? null : bodyBuf, {
            status: res.statusCode,
            headers: outHeaders,
          }),
        );
      },
    };

    server.emit(
      "request",
      req as unknown as http.IncomingMessage,
      res as unknown as http.ServerResponse,
    );
    queueMicrotask(() => {
      if (rawBodyBuf !== null && !req.destroyed) {
        req.emit("data", rawBodyBuf);
      }
      if (!req.destroyed) {
        req.emit("end");
      }
    });
  });
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) {
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

async function tryListenLoopback(server: http.Server): Promise<number | null> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address() as AddressInfo | null;
    if (!addr) {
      return null;
    }
    // Verify loopback TCP connect is permitted in this runtime environment
    await globalThis.fetch(`http://127.0.0.1:${String(addr.port)}/healthz`);
    return addr.port;
  } catch {
    await closeServer(server);
    return null;
  }
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return "";
  return setCookieHeader.split(";")[0]?.trim() ?? "";
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await closeServer(srv);
    }
  }
  while (activeGateways.length > 0) {
    const gw = activeGateways.pop();
    try {
      gw?.close();
    } catch {
      // Ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  delete process.env["BOTCAMP_CORS_ORIGINS"];
  delete process.env["BOTCAMP_SYNC_ALLOW_PRIVATE_NET"];
});

describe("v4.2 client-server architecture, multi-platform cloud sync & deployment stack", () => {
  it("runs two real Node HTTP servers end-to-end: bidirectional cloud sync, zero-duplicate idempotency, SSRF guard, health probes, CORS, and session cookies", async () => {
    const cloudDir = makeTempDir("botcamp-v42-cloud-");
    const localDir = makeTempDir("botcamp-v42-local-");

    // 1. Spin up TWO real Node HTTP BotCamp servers:
    //    - Cloud Server: unseeded fail-closed production semantics (`BOTCAMP_DISABLE_DEMO_SEED=true`)
    //    - Local Desktop Server: clean workspace bootstrap with default local workstation account
    const cloudGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(cloudDir, "cloud.sqlite"),
      autoSeedPlatform: false,
      cleanWorkspaceBootstrap: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    });
    activeGateways.push(cloudGateway);
    const cloudServer = cloudGateway.createNodeHttpServer();
    activeServers.push(cloudServer);

    const liveCloudPort = await tryListenLoopback(cloudServer);
    const useLiveTcp = liveCloudPort !== null;
    const cloudBaseUrl = `http://127.0.0.1:${String(liveCloudPort ?? 18421)}`;

    const serverRegistry = new Map<string, http.Server>();
    serverRegistry.set(cloudBaseUrl, cloudServer);

    const testFetch: typeof fetch = async (input, init) => {
      if (useLiveTcp) {
        return globalThis.fetch(input, init);
      }
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsed = new URL(urlStr);
      const targetServer = serverRegistry.get(parsed.origin);
      if (!targetServer) {
        throw new Error(`Unexpected unrouted test fetch origin: ${parsed.origin}`);
      }
      return invokeNodeHttpServerAsFetch(targetServer, parsed, init);
    };

    const desktopGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(localDir, "desktop.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: true,
      defaultBrowserPrincipalId: "pr_alice",
      allowLoopbackSync: true,
      ...(!useLiveTcp ? { cloudSyncFetch: testFetch } : {}),
    });
    activeGateways.push(desktopGateway);
    const desktopServer = desktopGateway.createNodeHttpServer();
    activeServers.push(desktopServer);

    const liveDesktopPort = useLiveTcp
      ? await tryListenLoopback(desktopServer)
      : null;
    const desktopBaseUrl = `http://127.0.0.1:${String(liveDesktopPort ?? 18422)}`;
    serverRegistry.set(desktopBaseUrl, desktopServer);

    // 2. Verify /healthz and /readyz probes on both servers
    const cloudHealthRes = await testFetch(`${cloudBaseUrl}/healthz`);
    expect(cloudHealthRes.status).toBe(200);
    const cloudHealth = (await cloudHealthRes.json()) as {
      readonly status: string;
      readonly ok: boolean;
      readonly db_ok: boolean;
      readonly deployment_mode: string;
      readonly server_instance_id: string;
    };
    expect(cloudHealth.status).toBe("ok");
    expect(cloudHealth.ok).toBe(true);
    expect(cloudHealth.db_ok).toBe(true);
    expect(cloudHealth.deployment_mode).toBe("saas");
    expect(cloudHealth.server_instance_id).toMatch(/^srv_/);

    const cloudReadyRes = await testFetch(`${cloudBaseUrl}/readyz`);
    expect(cloudReadyRes.status).toBe(200);
    const cloudReady = (await cloudReadyRes.json()) as {
      readonly status: string;
      readonly ready: boolean;
      readonly db_ok: boolean;
      readonly deployment_mode: string;
      readonly server_instance_id: string;
    };
    expect(cloudReady.status).toBe("ok");
    expect(cloudReady.ready).toBe(true);
    expect(cloudReady.db_ok).toBe(true);
    expect(cloudReady.deployment_mode).toBe("saas");

    const desktopHealthRes = await testFetch(`${desktopBaseUrl}/healthz`);
    expect(desktopHealthRes.status).toBe(200);
    const desktopHealth = (await desktopHealthRes.json()) as {
      readonly server_instance_id: string;
      readonly db_ok: boolean;
    };
    expect(desktopHealth.db_ok).toBe(true);
    expect(desktopHealth.server_instance_id).not.toBe(
      cloudHealth.server_instance_id,
    );

    // 3. Verify controlled CORS preflight & header exposure
    process.env["BOTCAMP_CORS_ORIGINS"] = "https://web.botcamp.example";

    const allowedCorsPreflight = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      {
        method: "OPTIONS",
        headers: { Origin: "https://web.botcamp.example" },
      },
    );
    expect(allowedCorsPreflight.status).toBe(204);
    expect(
      allowedCorsPreflight.headers.get("access-control-allow-origin"),
    ).toBe("https://web.botcamp.example");
    const allowedHeaders =
      allowedCorsPreflight.headers.get("access-control-allow-headers") ?? "";
    expect(allowedHeaders).toContain("Content-Type");
    expect(allowedHeaders).toContain("Authorization");
    expect(allowedHeaders).toContain("Last-Event-ID");

    const loopbackCorsPreflight = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173" },
      },
    );
    expect(loopbackCorsPreflight.status).toBe(204);
    expect(
      loopbackCorsPreflight.headers.get("access-control-allow-origin"),
    ).toBe("http://localhost:5173");

    const blockedCorsPreflight = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      {
        method: "OPTIONS",
        headers: { Origin: "https://evil-untrusted.example" },
      },
    );
    expect(blockedCorsPreflight.status).toBe(204);
    expect(
      blockedCorsPreflight.headers.get("access-control-allow-origin"),
    ).toBeNull();

    // 4. Register user on Cloud Server & verify HttpOnly Session Cookie + CSRF Guard + Logout
    const registerRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice_cloud",
          display_name: "Alice Cloud",
          password: "strong-cloud-password-2026",
          bio: "Initial cloud bio",
          role_title: "Founder",
        }),
      },
    );
    expect(registerRes.status).toBe(201);
    const registerSetCookie = registerRes.headers.get("set-cookie");
    expect(registerSetCookie).toContain("botcamp_session=");
    expect(registerSetCookie).toContain("HttpOnly");
    expect(registerSetCookie).toContain("SameSite=Lax");
    expect(registerSetCookie).toContain("Path=/");
    expect(registerSetCookie).toContain("Max-Age=2592000");

    const registered = (await registerRes.json()) as AuthSessionResult;
    expect(registered.actor.handle).toBe("alice_cloud");
    const initialCookiePair = extractCookiePair(registerSetCookie);
    expect(initialCookiePair).toBe(
      `botcamp_session=${registered.session_token}`,
    );

    // Safe GET with ONLY session cookie (no Authorization header) succeeds
    const cookieMeRes = await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
      headers: { Cookie: initialCookiePair },
    });
    expect(cookieMeRes.status).toBe(200);
    const cookieMe = (await cookieMeRes.json()) as {
      readonly actor: PublicActorView;
    };
    expect(cookieMe.actor.handle).toBe("alice_cloud");

    // Cross-site mutating POST with ONLY session cookie is BLOCKED (CSRF defense!)
    const csrfPostRes = await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Cookie: initialCookiePair,
        Origin: "https://evil-csrf.example",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({
        title: "Should Be Blocked",
        manifesto: "CSRF test",
        steward_rules_zh: "CSRF test",
      }),
    });
    expect([401, 403]).toContain(csrfPostRes.status);

    // Logout clears cookie and revokes session token
    const logoutRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/logout`,
      {
        method: "POST",
        headers: {
          Cookie: initialCookiePair,
          Origin: cloudBaseUrl,
          "Sec-Fetch-Site": "same-origin",
        },
      },
    );
    expect(logoutRes.status).toBe(200);
    const logoutSetCookie = logoutRes.headers.get("set-cookie");
    expect(logoutSetCookie).toContain("botcamp_session=;");
    expect(logoutSetCookie).toContain("Max-Age=0");

    // Revoked cookie can no longer authenticate
    const postLogoutMeRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/me`,
      {
        headers: { Cookie: initialCookiePair },
      },
    );
    expect(postLogoutMeRes.status).toBe(401);

    // 5. Verify SSRF protection against cloud metadata IPs and RFC1918 private addresses
    for (const forbiddenUrl of [
      "http://169.254.169.254/latest/meta-data",
      "http://100.100.100.200/latest/meta-data",
      "http://10.0.0.12:4020",
      "http://192.168.1.50:4020",
      "http://public.botcamp.example",
    ]) {
      const ssrfRes = await testFetch(
        `${desktopBaseUrl}/v1/platform/sync/upstream`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-actor-handle": "alice",
          },
          body: JSON.stringify({
            upstream_url: forbiddenUrl,
            remote_handle: "alice_cloud",
            password: "strong-cloud-password-2026",
          }),
        },
      );
      expect(ssrfRes.status, `Expected 400 SSRF block for ${forbiddenUrl}`).toBe(
        400,
      );
      const ssrfBody = (await ssrfRes.json()) as {
        readonly error: { readonly code: string };
      };
      expect(ssrfBody.error.code).toBe("SSRF_TARGET_BLOCKED");
    }

    // 6. Bind Local Desktop Server to Cloud Server via PUT /v1/platform/sync/upstream
    const bindRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-actor-handle": "alice",
        },
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_handle: "alice_cloud",
          password: "strong-cloud-password-2026",
          auto_sync: false,
        }),
      },
    );
    expect(bindRes.status).toBe(200);
    const bindStatus = (await bindRes.json()) as SyncStatusView;
    expect(bindStatus.upstream.configured).toBe(true);
    expect(bindStatus.upstream.upstream_url).toBe(cloudBaseUrl);
    expect(bindStatus.upstream.remote_handle).toBe("alice_cloud");
    expect(bindStatus.upstream.auto_sync).toBe(false);
    const initialDesktopBotCount = bindStatus.counts.custom_bots;
    expect(initialDesktopBotCount).toBeGreaterThanOrEqual(0);
    // Remote token must never leak in API status JSON
    expect(JSON.stringify(bindStatus)).not.toContain("bcs_");

    // 7. Create rich entities on Local Desktop Server:
    //    (a) Saved Message note
    //    (b) Custom Assistant Bot + Playbook memory rule
    //    (c) Autonomous Circle
    //    (d) Deliverable Workspace Task with artifacts + variant_candidates + selected_variant_id
    //    (e) Profile preferences update
    const desktopHeaders = {
      "content-type": "application/json",
      "x-actor-handle": "alice",
    };

    const prefPatchRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({
          display_name: "Alice Workstation",
          bio: "Building sovereign multi-device AI workflows",
          role_title: "Staff Systems Engineer",
        }),
      },
    );
    expect(prefPatchRes.status).toBe(200);

    const savedThreadRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/saved`,
      { headers: desktopHeaders },
    );
    expect(savedThreadRes.status).toBe(200);
    const savedThreadPayload = (await savedThreadRes.json()) as {
      readonly thread: PlatformThreadSummary;
    };
    const savedNoteRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${savedThreadPayload.thread.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          body: "Q3 Product Sync Memo: keep SQLite WAL + Caddy flush_interval -1",
        }),
      },
    );
    expect(savedNoteRes.status).toBe(201);

    const botCreateRes = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "research_partner",
        display_name: "深度调研搭档",
        bio: "专精架构对标与竞品拆解",
        role_title: "调研专家",
        avatar_emoji: "🧭",
        avatar_hue: 165,
        system_prompt: "先给结论，再用表格列出关键证据与风险。",
        ask_questions: "请确认目标受众与截止时间。",
        reject_rules: "拒绝无事实来源的猜测。",
        bot_engine: "builtin",
      }),
    });
    expect(botCreateRes.status).toBe(201);

    const memRuleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/research_partner/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "must_ask",
          rule_text: "开始调研前务必先确认客户预算区间与上线窗口。",
        }),
      },
    );
    expect(memRuleRes.status).toBe(201);

    const circleCreateRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          slug: "ai-builders-hangzhou",
          title: "杭州 AI 工程圈",
          manifesto: "分享真实可复现的 Agent 工程实践与开源架构。",
          steward_rules_zh: "谢绝培训广告与无源码标题党。",
          mineral_tone: "celadon",
          geo_city: "杭州",
        }),
      },
    );
    expect(circleCreateRes.status).toBe(201);

    const localAlice = desktopGateway.platformStore.resolveActorByHandle("alice");
    const localBot =
      desktopGateway.platformStore.resolveActorByHandle("research_partner");
    if (!localAlice || !localBot) {
      throw new Error("Expected local alice and research_partner actors");
    }
    const createdTask = desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: "wt_sync_deliverable_01",
      threadId: null,
      title: "多端云同步协议设计文档",
      goal: "输出增量拉取与幂等推送的架构设计草案",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: localBot.actor_id,
      status: "delivered",
      revision: 1,
      summary: "已完成增量游标、LWW 合并与 SSRF 边界设计。",
      artifacts: [
        {
          filename: "cloud-sync-spec.md",
          language: "markdown",
          content: "# Cloud Sync Spec\n\n- Idempotent push\n- Incremental pull\n",
          summary: "核心架构说明书",
        },
      ],
      variantCandidates: [
        {
          variant_id: "var_a",
          label: "精简版方案",
          author_bot_handle: "research_partner",
          author_display_name: "深度调研搭档",
          summary: "零外部依赖 SQLite WAL 方案",
          filename: "cloud-sync-spec.md",
          language: "markdown",
          content: "# Cloud Sync Spec (Lean)\n",
        },
      ],
      selectedVariantId: "var_a",
    });
    expect(createdTask.task_id).toBe("wt_sync_deliverable_01");

    // 8. Replicate Local Desktop -> Cloud Server
    const replicate1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      {
        method: "POST",
        headers: desktopHeaders,
      },
    );
    expect(replicate1Res.status).toBe(200);
    const replicate1 = (await replicate1Res.json()) as SyncReplicateResult;
    expect(replicate1.pushed_items).toBeGreaterThanOrEqual(4);
    expect(replicate1.synced_at).toBeTruthy();
    expect(replicate1.status.upstream.last_synced_at).toBe(replicate1.synced_at);
    expect(replicate1.status.upstream.last_error).toBeNull();

    // 9. Device 2 (Mobile / Web client) logs into Cloud Server and immediately receives all synced entities!
    const device2LoginRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice_cloud",
          password: "strong-cloud-password-2026",
        }),
      },
    );
    expect(device2LoginRes.status).toBe(200);
    const loginSetCookie = device2LoginRes.headers.get("set-cookie");
    expect(loginSetCookie).toContain("botcamp_session=");
    const device2Session = (await device2LoginRes.json()) as AuthSessionResult;
    const device2Headers = {
      "content-type": "application/json",
      Authorization: `Bearer ${device2Session.session_token}`,
    };

    // 9a. Preferences synced
    const cloudMeRes = await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
      headers: device2Headers,
    });
    expect(cloudMeRes.status).toBe(200);
    const cloudMe = (await cloudMeRes.json()) as {
      readonly actor: PublicActorView;
    };
    expect(cloudMe.actor.display_name).toBe("Alice Workstation");
    expect(cloudMe.actor.bio).toBe("Building sovereign multi-device AI workflows");
    expect(cloudMe.actor.role_title).toBe("Staff Systems Engineer");

    // 9b. Saved Message synced
    const cloudSavedRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/saved`,
      { headers: device2Headers },
    );
    expect(cloudSavedRes.status).toBe(200);
    const cloudSavedThread = (
      (await cloudSavedRes.json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloudSavedMsgsRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${cloudSavedThread.thread_id}/messages`,
      { headers: device2Headers },
    );
    expect(cloudSavedMsgsRes.status).toBe(200);
    const cloudSavedMsgs = (
      (await cloudSavedMsgsRes.json()) as {
        readonly messages: readonly PlatformMessageView[];
      }
    ).messages;
    expect(cloudSavedMsgs.map((m) => m.body)).toContain(
      "Q3 Product Sync Memo: keep SQLite WAL + Caddy flush_interval -1",
    );

    // 9c. Custom Assistant Bot + Playbook memory rule synced
    const cloudBotsRes = await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
      headers: device2Headers,
    });
    expect(cloudBotsRes.status).toBe(200);
    const cloudBots = (
      (await cloudBotsRes.json()) as { readonly items: readonly PublicActorView[] }
    ).items;
    expect(cloudBots.some((b) => b.handle === "research_partner")).toBe(true);

    const cloudPlaybookRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/bots/research_partner/playbook`,
      { headers: device2Headers },
    );
    expect(cloudPlaybookRes.status).toBe(200);
    const cloudPlaybook = (await cloudPlaybookRes.json()) as BotPlaybookView;
    expect(
      cloudPlaybook.memories.some((m) =>
        m.rule_text.includes("确认客户预算区间与上线窗口"),
      ),
    ).toBe(true);

    // 9d. Circle synced and joined
    const cloudCirclesRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/circles`,
      { headers: device2Headers },
    );
    expect(cloudCirclesRes.status).toBe(200);
    const cloudCircles = (await cloudCirclesRes.json()) as {
      readonly joined: readonly CircleSummaryView[];
    };
    expect(
      cloudCircles.joined.some(
        (c) =>
          c.slug === "ai-builders-hangzhou" &&
          c.geo_city === "杭州" &&
          c.mineral_tone === "celadon",
      ),
    ).toBe(true);

    // 9e. Deliverable Workspace Task with artifacts & variant candidates synced
    const cloudTasksRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/workspace/tasks`,
      { headers: device2Headers },
    );
    expect(cloudTasksRes.status).toBe(200);
    const cloudTasks = (
      (await cloudTasksRes.json()) as { readonly items: readonly WorkspaceTaskView[] }
    ).items;
    const syncedTaskOnCloud = cloudTasks.find(
      (t) => t.task_id === "wt_sync_deliverable_01",
    );
    expect(syncedTaskOnCloud).toBeDefined();
    expect(syncedTaskOnCloud?.artifacts[0]?.filename).toBe("cloud-sync-spec.md");
    expect(syncedTaskOnCloud?.variant_candidates?.[0]?.variant_id).toBe("var_a");
    expect(syncedTaskOnCloud?.selected_variant_id).toBe("var_a");

    // 10. Device 2 creates & edits items directly on Cloud Server
    const cloudNote2Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${cloudSavedThread.thread_id}/messages`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          body: "Captured on Mobile PWA: add offline manifest & hybrid runner mode",
        }),
      },
    );
    expect(cloudNote2Res.status).toBe(201);

    const cloudBot2Res = await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: device2Headers,
      body: JSON.stringify({
        handle: "mobile_writer",
        display_name: "移动端写作助理",
        bio: "随时整理手机语音速记成结构化纪要",
        role_title: "写作助理",
        avatar_emoji: "✍️",
        avatar_hue: 220,
        bot_engine: "builtin",
      }),
    });
    expect(cloudBot2Res.status).toBe(201);

    const cloudCircle2Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          slug: "mobile-founders",
          title: "移动端独立开发者圈",
          manifesto: "讨论 PWA、本地优先与多端同步体验。",
          steward_rules_zh: "保持纯粹工程交流。",
          mineral_tone: "terracotta",
          geo_city: "上海",
        }),
      },
    );
    expect(cloudCircle2Res.status).toBe(201);

    // Ensure slightly later timestamp for LWW preference update on Cloud
    await new Promise((resolve) => setTimeout(resolve, 15));
    const cloudPrefUpdateRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: device2Headers,
        body: JSON.stringify({
          bio: "Updated from Mobile Device 2 — multi-device sync live!",
        }),
      },
    );
    expect(cloudPrefUpdateRes.status).toBe(200);

    // 11. Replicate Cloud Server -> Local Desktop Server
    const replicate2Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      {
        method: "POST",
        headers: desktopHeaders,
      },
    );
    expect(replicate2Res.status).toBe(200);
    const replicate2 = (await replicate2Res.json()) as SyncReplicateResult;
    const expectedTotalBots = initialDesktopBotCount + 2;
    expect(replicate2.pulled_items).toBeGreaterThanOrEqual(4);
    expect(replicate2.status.counts.saved_messages).toBe(2);
    expect(replicate2.status.counts.custom_bots).toBe(expectedTotalBots);
    expect(replicate2.status.counts.circles_joined).toBe(2);
    expect(replicate2.status.counts.tasks).toBe(1);

    // Verify Device 2's changes are live on Local Desktop
    const localMeRes = await testFetch(`${desktopBaseUrl}/v1/platform/auth/me`, {
      headers: desktopHeaders,
    });
    const localMe = (await localMeRes.json()) as {
      readonly actor: PublicActorView;
    };
    expect(localMe.actor.bio).toBe(
      "Updated from Mobile Device 2 — multi-device sync live!",
    );

    const localSavedMsgsRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${savedThreadPayload.thread.thread_id}/messages`,
      { headers: desktopHeaders },
    );
    const localSavedMsgs = (
      (await localSavedMsgsRes.json()) as {
        readonly messages: readonly PlatformMessageView[];
      }
    ).messages;
    expect(localSavedMsgs).toHaveLength(2);
    expect(localSavedMsgs.map((m) => m.body)).toContain(
      "Captured on Mobile PWA: add offline manifest & hybrid runner mode",
    );

    const localCirclesRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      { headers: desktopHeaders },
    );
    const localCircles = (await localCirclesRes.json()) as {
      readonly joined: readonly CircleSummaryView[];
    };
    expect(localCircles.joined.map((c) => c.slug)).toEqual(
      expect.arrayContaining(["ai-builders-hangzhou", "mobile-founders"]),
    );

    // 12. Repeated idempotent syncs & manual bundle re-push produce ZERO duplicates!
    const replicate3Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      {
        method: "POST",
        headers: desktopHeaders,
      },
    );
    expect(replicate3Res.status).toBe(200);
    const replicate3 = (await replicate3Res.json()) as SyncReplicateResult;
    expect(replicate3.pulled_items).toBe(0);
    expect(replicate3.pushed_items).toBe(0);
    expect(replicate3.status.counts).toEqual({
      saved_messages: 2,
      bookmarks: 0,
      custom_bots: expectedTotalBots,
      tasks: 1,
      circles_joined: 2,
    });

    // Pull complete bundle from Cloud and push it back twice (same key + brand-new key)
    const fullPullRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0&limit=200`,
      { headers: device2Headers },
    );
    expect(fullPullRes.status).toBe(200);
    const fullPull = (await fullPullRes.json()) as SyncPullResponse;
    expect(fullPull.has_more).toBe(false);
    expect(fullPull.bundle.saved_notes).toHaveLength(2);
    expect(fullPull.bundle.custom_bots).toHaveLength(expectedTotalBots);
    expect(fullPull.bundle.circles).toHaveLength(2);
    expect(fullPull.bundle.tasks).toHaveLength(1);

    const replayPush1Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_001",
          bundle: fullPull.bundle,
        }),
      },
    );
    expect(replayPush1Res.status).toBe(200);
    const replayPush1 = (await replayPush1Res.json()) as SyncPushResponse;
    expect(replayPush1.accepted).toBe(true);
    expect(replayPush1.applied_count).toBe(0);

    // Same idempotency_key replay -> 200 accepted, applied_count === 0
    const replayPush2Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_001",
          bundle: fullPull.bundle,
        }),
      },
    );
    expect(replayPush2Res.status).toBe(200);
    const replayPush2 = (await replayPush2Res.json()) as SyncPushResponse;
    expect(replayPush2.applied_count).toBe(0);

    // Same idempotency_key with altered payload -> 409 conflict
    const conflictPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_001",
          bundle: {
            ...fullPull.bundle,
            saved_notes: [
              ...fullPull.bundle.saved_notes,
              {
                client_sync_id: "sync_note_conflict",
                content_hash: "abc",
                body: "Different payload under reused idempotency key",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          },
        }),
      },
    );
    expect(conflictPushRes.status).toBe(409);

    // Brand-new idempotency_key with identical bundle -> LWW/hash dedup keeps applied_count === 0 and zero duplicates
    const replayPush3Res = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: device2Headers,
        body: JSON.stringify({
          client_device_id: "dev_mobile_test_1",
          idempotency_key: "idem_replay_002",
          bundle: fullPull.bundle,
        }),
      },
    );
    expect(replayPush3Res.status).toBe(200);
    const replayPush3 = (await replayPush3Res.json()) as SyncPushResponse;
    expect(replayPush3.applied_count).toBe(0);

    const cloudStatusAfter = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: device2Headers,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusAfter.counts).toEqual({
      saved_messages: 2,
      bookmarks: 0,
      custom_bots: expectedTotalBots,
      tasks: 1,
      circles_joined: 2,
    });

    // 13. Toggle auto_sync on and then unbind cleanly via DELETE /v1/platform/sync/upstream
    const enableAutoRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_token: device2Session.session_token,
          auto_sync: true,
        }),
      },
    );
    expect(enableAutoRes.status).toBe(200);
    const autoStatus = (await enableAutoRes.json()) as SyncStatusView;
    expect(autoStatus.upstream.auto_sync).toBe(true);

    const removeRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "DELETE",
        headers: desktopHeaders,
      },
    );
    expect(removeRes.status).toBe(200);
    const removedStatus = (await removeRes.json()) as SyncStatusView;
    expect(removedStatus.upstream.configured).toBe(false);
    expect(removedStatus.upstream.upstream_url).toBeNull();
  });

  it("ships valid 1-command cloud deployment stack and portable cross-platform release scripts", () => {
    const composePath = path.join(
      REPO_ROOT,
      "deploy",
      "docker-compose.cloud.yml",
    );
    const caddyPath = path.join(REPO_ROOT, "deploy", "Caddyfile");
    const readmePath = path.join(REPO_ROOT, "deploy", "README.md");
    const buildScriptPath = path.join(
      REPO_ROOT,
      "scripts",
      "build-portable-release.sh",
    );
    const installScriptPath = path.join(
      REPO_ROOT,
      "scripts",
      "install-cloud-or-cli.sh",
    );

    expect(fs.existsSync(composePath)).toBe(true);
    expect(fs.existsSync(caddyPath)).toBe(true);
    expect(fs.existsSync(readmePath)).toBe(true);
    expect(fs.existsSync(buildScriptPath)).toBe(true);
    expect(fs.existsSync(installScriptPath)).toBe(true);

    const composeYaml = fs.readFileSync(composePath, "utf8");
    expect(composeYaml).toContain("caddy:2-alpine");
    expect(composeYaml).toContain("./Caddyfile:/etc/caddy/Caddyfile:ro");
    expect(composeYaml).toContain('BOTCAMP_DISABLE_DEMO_SEED: "true"');
    expect(composeYaml).toContain("botcamp_cloud_data:/app/.botcamp-data");
    expect(composeYaml).toContain("/healthz");
    expect(composeYaml).not.toContain("POSTGRES_PASSWORD");

    const caddyfile = fs.readFileSync(caddyPath, "utf8");
    expect(caddyfile).toContain("/v1/platform/events*");
    expect(caddyfile).toContain("flush_interval -1");
    expect(caddyfile).toContain("reverse_proxy api:4020");

    for (const scriptPath of [buildScriptPath, installScriptPath]) {
      const check = spawnSync("bash", ["-n", scriptPath], { encoding: "utf8" });
      expect(check.status, `bash -n failed for ${scriptPath}: ${check.stderr}`).toBe(
        0,
      );
    }
  });

  async function spinUpCloudAndDesktopPair(options?: {
    readonly interceptFetch?: (
      baseFetch: typeof fetch,
    ) => typeof fetch;
  }) {
    const cloudDir = makeTempDir("botcamp-v11-cloud-");
    const localDir = makeTempDir("botcamp-v11-local-");

    const cloudGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(cloudDir, "cloud.sqlite"),
      autoSeedPlatform: false,
      cleanWorkspaceBootstrap: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    });
    activeGateways.push(cloudGateway);
    const cloudServer = cloudGateway.createNodeHttpServer();
    activeServers.push(cloudServer);

    const liveCloudPort = await tryListenLoopback(cloudServer);
    const useLiveTcp = liveCloudPort !== null;
    const cloudBaseUrl = `http://127.0.0.1:${String(liveCloudPort ?? 18521)}`;

    const serverRegistry = new Map<string, http.Server>();
    serverRegistry.set(cloudBaseUrl, cloudServer);

    const rawFetch: typeof fetch = async (input, init) => {
      if (useLiveTcp) {
        return globalThis.fetch(input, init);
      }
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsed = new URL(urlStr);
      const targetServer = serverRegistry.get(parsed.origin);
      if (!targetServer) {
        throw new Error(`Unexpected unrouted test fetch origin: ${parsed.origin}`);
      }
      return invokeNodeHttpServerAsFetch(targetServer, parsed, init);
    };
    const syncFetch = options?.interceptFetch
      ? options.interceptFetch(rawFetch)
      : rawFetch;

    const desktopGateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(localDir, "desktop.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: true,
      defaultBrowserPrincipalId: "pr_alice",
      allowLoopbackSync: true,
      ...(!useLiveTcp || options?.interceptFetch
        ? { cloudSyncFetch: syncFetch }
        : {}),
    });
    activeGateways.push(desktopGateway);
    const desktopServer = desktopGateway.createNodeHttpServer();
    activeServers.push(desktopServer);

    const liveDesktopPort = useLiveTcp
      ? await tryListenLoopback(desktopServer)
      : null;
    const desktopBaseUrl = `http://127.0.0.1:${String(liveDesktopPort ?? 18522)}`;
    serverRegistry.set(desktopBaseUrl, desktopServer);

    // Register cloud user & bind desktop -> cloud
    const regRes = await rawFetch(`${cloudBaseUrl}/v1/platform/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: "alice_v11",
        display_name: "Alice v1.1",
        password: "strong-v11-password-2026",
      }),
    });
    expect(regRes.status).toBe(201);
    const cloudSession = (await regRes.json()) as AuthSessionResult;
    const cloudHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${cloudSession.session_token}`,
    };
    const desktopHeaders = {
      "content-type": "application/json",
      "x-actor-handle": "alice",
    };

    const bindRes = await rawFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_token: cloudSession.session_token,
          auto_sync: false,
        }),
      },
    );
    expect(bindRes.status).toBe(200);

    return {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      cloudSession,
      testFetch: rawFetch,
    };
  }

  it("v1.1 fix #1: preserves immutable Saved-Note client_sync_id across PATCH edits, propagates delete/bookmark/circle-leave tombstones, and blocks pre-delete resurrection", async () => {
    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Create a native Saved Note on Desktop and replicate to Cloud
    const desktopSavedThread = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;

    const noteCreateRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${desktopSavedThread.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({ body: "Immutable Note v1" }),
      },
    );
    expect(noteCreateRes.status).toBe(201);
    const createdMsg = (
      (await noteCreateRes.json()) as { readonly message: PlatformMessageView }
    ).message;
    const expectedStableSyncId = `sync_note_${createdMsg.message_id}`;

    const pull1 = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(pull1.bundle.saved_notes).toHaveLength(1);
    expect(pull1.bundle.saved_notes[0]?.client_sync_id).toBe(
      expectedStableSyncId,
    );

    const rep1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1Res.status).toBe(200);

    // 2. Edit the Saved Note via PATCH /v1/platform/im/messages/:id on Desktop -> replicate to Cloud
    await new Promise((r) => setTimeout(r, 15));
    const patchRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/messages/${createdMsg.message_id}`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({ body: "Immutable Note v2 (edited on desktop)" }),
      },
    );
    expect(patchRes.status).toBe(200);

    const pullAfterPatch = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(pullAfterPatch.bundle.saved_notes).toHaveLength(1);
    expect(pullAfterPatch.bundle.saved_notes[0]?.client_sync_id).toBe(
      expectedStableSyncId,
    );

    const rep2Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep2Res.status).toBe(200);

    // Cloud must have EXACTLY 1 note with the edited body (ZERO ghost duplicate!)
    const cloudSavedThread = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/im/saved`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloudMsgsAfterDesktopEdit = (
      (await (
        await testFetch(
          `${cloudBaseUrl}/v1/platform/im/threads/${cloudSavedThread.thread_id}/messages`,
          { headers: cloudHeaders },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(cloudMsgsAfterDesktopEdit).toHaveLength(1);
    expect(cloudMsgsAfterDesktopEdit[0]?.body).toBe(
      "Immutable Note v2 (edited on desktop)",
    );

    // 3. Edit that SAME note on Cloud -> replicate back to Desktop (still ZERO duplicates!)
    await new Promise((r) => setTimeout(r, 15));
    const cloudMsgId = cloudMsgsAfterDesktopEdit[0]?.message_id;
    expect(cloudMsgId).toBeTruthy();
    const cloudPatchRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/messages/${cloudMsgId}`,
      {
        method: "PATCH",
        headers: cloudHeaders,
        body: JSON.stringify({ body: "Immutable Note v3 (edited on cloud)" }),
      },
    );
    expect(cloudPatchRes.status).toBe(200);

    const rep3Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep3Res.status).toBe(200);
    const desktopMsgsAfterCloudEdit = (
      (await (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/im/threads/${desktopSavedThread.thread_id}/messages`,
          { headers: desktopHeaders },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(desktopMsgsAfterCloudEdit).toHaveLength(1);
    expect(desktopMsgsAfterCloudEdit[0]?.body).toBe(
      "Immutable Note v3 (edited on cloud)",
    );

    // Capture a pre-delete cached bundle from Cloud BEFORE deleting the note
    const preDeleteCloudPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(preDeleteCloudPull.bundle.saved_notes).toHaveLength(1);

    // 4. Delete/retract the Saved Note on Desktop -> pull exposes tombstone -> replicate deletes on Cloud
    await new Promise((r) => setTimeout(r, 15));
    const delRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/messages/${createdMsg.message_id}`,
      {
        method: "DELETE",
        headers: desktopHeaders,
      },
    );
    expect(delRes.status).toBe(200);

    const pullWithTombstone = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    const noteTombstone = pullWithTombstone.bundle.saved_notes.find(
      (n) => n.client_sync_id === expectedStableSyncId,
    );
    expect(noteTombstone?.deleted).toBe(true);
    expect(typeof noteTombstone?.deleted_at).toBe("string");

    const repDeleteRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repDeleteRes.status).toBe(200);
    const repDelete = (await repDeleteRes.json()) as SyncReplicateResult;
    expect(repDelete.pushed_items).toBeGreaterThanOrEqual(1);

    const cloudStatusAfterDel = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusAfterDel.counts.saved_messages).toBe(0);

    // 5. Push stale pre-delete cached bundle back to Cloud -> MUST NOT resurrect deleted note!
    const staleResurrectPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_offline_device",
          idempotency_key: "idem_stale_resurrect_note_1",
          bundle: {
            preferences: null,
            saved_notes: preDeleteCloudPull.bundle.saved_notes,
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleResurrectPushRes.status).toBe(200);
    const staleResurrectPush =
      (await staleResurrectPushRes.json()) as SyncPushResponse;
    expect(staleResurrectPush.applied_count).toBe(0);

    const cloudStatusStillDeleted = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusStillDeleted.counts.saved_messages).toBe(0);

    // 6. Direct push of a deleted: true Saved Note & Bookmark tombstone applies (`applied_count >= 1`)
    const directTombPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_mobile_del",
          idempotency_key: "idem_direct_tombstone_1",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_remote_deleted_only",
                content_hash: "e3b0c44298fc1c149afbf4c8996fb924",
                body: "",
                created_at: "2026-05-01T00:00:00.000Z",
                updated_at: "2026-05-02T00:00:00.000Z",
                deleted: true,
                deleted_at: "2026-05-02T00:00:00.000Z",
              },
            ],
            bookmarks: [
              {
                post_id: "post_deleted_bm_01",
                updated_at: "2026-05-02T00:00:00.000Z",
                deleted: true,
                deleted_at: "2026-05-02T00:00:00.000Z",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(directTombPushRes.status).toBe(200);
    const directTombPush = (await directTombPushRes.json()) as SyncPushResponse;
    expect(directTombPush.applied_count).toBe(2);

    // 7. Native bookmark removal creates a persistent tombstone exposed in pull
    const postRes = await testFetch(`${cloudBaseUrl}/v1/platform/social/posts`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        title: "Bookmark Sync Post",
        body: "Testing bookmark removal tombstones",
      }),
    });
    expect(postRes.status).toBe(201);
    const createdPost = (
      (await postRes.json()) as { readonly post: { readonly post_id: string } }
    ).post;

    // Bookmark ON then OFF
    const bmOnRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/social/posts/${createdPost.post_id}/bookmark`,
      { method: "POST", headers: cloudHeaders },
    );
    expect(bmOnRes.status).toBe(200);
    const preUnbmPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(
      preUnbmPull.bundle.bookmarks?.some(
        (b) => b.post_id === createdPost.post_id && !b.deleted,
      ),
    ).toBe(true);

    await new Promise((r) => setTimeout(r, 15));
    const bmOffRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/social/posts/${createdPost.post_id}/bookmark`,
      { method: "POST", headers: cloudHeaders },
    );
    expect(bmOffRes.status).toBe(200);

    const postUnbmPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const bmTombstone = postUnbmPull.bundle.bookmarks?.find(
      (b) => b.post_id === createdPost.post_id,
    );
    expect(bmTombstone?.deleted).toBe(true);
    expect(typeof bmTombstone?.deleted_at).toBe("string");

    // Stale pre-unbookmark push must not resurrect the bookmark
    const staleBmRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "stale_bm_device",
        idempotency_key: "idem_stale_bm_resurrect",
        bundle: {
          preferences: null,
          saved_notes: [],
          bookmarks: preUnbmPull.bundle.bookmarks ?? [],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
        },
      }),
    });
    expect(staleBmRes.status).toBe(200);
    expect(((await staleBmRes.json()) as SyncPushResponse).applied_count).toBe(0);

    // 8. Circle leave (`joined: false`) syncs across servers & resists stale resurrection
    // Register Bob on Desktop to create a circle that Alice joins as a non-founder member
    const bobRegRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "bob_circle_host",
          display_name: "Bob Host",
          password: "bob-password-2026",
        }),
      },
    );
    expect(bobRegRes.status).toBe(201);
    const bobSession = (await bobRegRes.json()) as AuthSessionResult;
    const bobHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${bobSession.session_token}`,
    };

    const bobCircleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: bobHeaders,
        body: JSON.stringify({
          slug: "rust-systems-hangzhou",
          title: "Rust 系统编程圈",
          manifesto: "讨论异步 IO、存储引擎与零拷贝实践。",
          steward_rules_zh: "保持高信噪比技术交流。",
          mineral_tone: "slate",
          geo_city: "杭州",
        }),
      },
    );
    expect(bobCircleRes.status).toBe(201);

    const aliceJoinRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/rust-systems-hangzhou/join`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(aliceJoinRes.status).toBe(200);

    // Replicate join Desktop -> Cloud
    const repJoinRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repJoinRes.status).toBe(200);

    const cloudCirclesJoined = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly joined: readonly CircleSummaryView[] }
    ).joined;
    expect(
      cloudCirclesJoined.some((c) => c.slug === "rust-systems-hangzhou"),
    ).toBe(true);

    // Capture pre-leave bundle from Cloud
    const preLeaveCloudPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;

    // Alice leaves circle on Desktop
    await new Promise((r) => setTimeout(r, 15));
    const aliceLeaveRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/rust-systems-hangzhou/leave`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(aliceLeaveRes.status).toBe(200);

    // Desktop pull exposes `joined: false` tombstone
    const desktopLeavePull = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    const leftCircleItem = desktopLeavePull.bundle.circles.find(
      (c) => c.slug === "rust-systems-hangzhou",
    );
    expect(leftCircleItem?.joined).toBe(false);
    expect(leftCircleItem?.deleted).toBe(true);

    // Replicate leave Desktop -> Cloud
    const repLeaveRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repLeaveRes.status).toBe(200);
    const repLeave = (await repLeaveRes.json()) as SyncReplicateResult;
    expect(repLeave.pushed_items).toBeGreaterThanOrEqual(1);

    const cloudCirclesAfterLeave = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly joined: readonly CircleSummaryView[] }
    ).joined;
    expect(
      cloudCirclesAfterLeave.some((c) => c.slug === "rust-systems-hangzhou"),
    ).toBe(false);

    // Stale pre-leave bundle must NOT resurrect circle membership on Cloud
    const staleJoinRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_circle_device",
          idempotency_key: "idem_stale_circle_resurrect",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: preLeaveCloudPull.bundle.circles,
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleJoinRes.status).toBe(200);
    expect(((await staleJoinRes.json()) as SyncPushResponse).applied_count).toBe(
      0,
    );
  });

  it("refreshes saved-note search atomically after a sync and preserves other threads", async () => {
    const { cloudGateway, cloudBaseUrl, cloudHeaders, testFetch } = await spinUpCloudAndDesktopPair();
    const store = cloudGateway.platformStore;
    const db = store.getDatabaseHandle();
    const push = async (revision: number, body: string) => {
      const result = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
        method: "POST", headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "index-client",
          idempotency_key: "index-batch-" + revision,
          bundle: {
            preferences: null, custom_bots: [], tasks: [], circles: [], read_cursors: [],
            saved_notes: [{
              client_sync_id: "sync_note_index",
              body,
              created_at: "2026-06-01T00:00:00.000Z",
              updated_at: `2026-06-0${revision}T00:00:00.000Z`,
            }],
          },
        }),
      });
      expect(result.status).toBe(200);
      expect((await result.json() as SyncPushResponse).applied_count).toBe(1);
    };
    const hits = (word: string) => db.prepare(
      "SELECT message_id FROM im_messages_fts WHERE im_messages_fts MATCH ?",
    ).all(word);
    db.prepare("INSERT INTO im_messages_fts (message_id,thread_id,body_tok,attachment_tok) VALUES (?,?,?,?)")
      .run("unrelated", "other-thread", "independentnote", "");
    await push(1, "originalnote");
    const original = hits("originalnote");
    expect(original).toHaveLength(1);

    // A failed best-effort refresh must not discard a previous index entry.
    const tokenizer = store["tokenizeForIndexedFts"];
    let interrupted = false;
    try {
      store["tokenizeForIndexedFts"] = function (text) {
        if (text === "revisednote") {
          interrupted = true;
          throw new Error("Simulate a tokenizer failure");
        }
        return tokenizer.call(this, text);
      };
      await push(2, "revisednote");
    } finally {
      store["tokenizeForIndexedFts"] = tokenizer;
    }
    expect(interrupted).toBe(true);
    expect(hits("originalnote")).toEqual(original);
    expect(hits("revisednote")).toHaveLength(0);

    await push(3, "finalnote");
    expect(hits("originalnote")).toHaveLength(0);
    expect(hits("finalnote")).toEqual(original);
    expect(hits("independentnote")).toEqual([{ message_id: "unrelated" }]);
  });

  it("v1.1 fix #2: rejects >500 items on single /push with 400 VALIDATION_FAILED, chunks replicate-now into <=200 pages with per-chunk cursor advancement, and preserves concurrent local edits during pull", async () => {
    const pushChunkSizes: number[] = [];
    let failOnSecondPush = false;
    let pushCallCounter = 0;

    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair({
      interceptFetch: (baseFetch) => async (input, init) => {
        const urlStr =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          urlStr.endsWith("/v1/platform/sync/push") &&
          init?.method === "POST" &&
          typeof init.body === "string"
        ) {
          pushCallCounter += 1;
          const parsed = JSON.parse(init.body) as {
            readonly bundle: {
              readonly preferences: unknown;
              readonly saved_notes?: readonly unknown[];
              readonly bookmarks?: readonly unknown[];
              readonly custom_bots?: readonly unknown[];
              readonly tasks?: readonly unknown[];
              readonly circles?: readonly unknown[];
              readonly read_cursors?: readonly unknown[];
            };
          };
          const b = parsed.bundle;
          const total =
            (b.preferences ? 1 : 0) +
            (b.saved_notes?.length ?? 0) +
            (b.bookmarks?.length ?? 0) +
            (b.custom_bots?.length ?? 0) +
            (b.tasks?.length ?? 0) +
            (b.circles?.length ?? 0) +
            (b.read_cursors?.length ?? 0);
          pushChunkSizes.push(total);
          if (failOnSecondPush && pushCallCounter === 2) {
            return new Response(
              JSON.stringify({
                error: {
                  code: "POLICY_VIOLATION",
                  message: "Simulated transient chunk #2 failure",
                },
              }),
              {
                status: 503,
                headers: { "content-type": "application/json" },
              },
            );
          }
        }
        return baseFetch(input, init);
      },
    });

    // 1. Single POST /sync/push with 501 saved_notes -> 400 VALIDATION_FAILED (no silent .slice(0, 500))
    const oversizedNotes = Array.from({ length: 501 }, (_, idx) => ({
      client_sync_id: `sync_note_over_${String(idx)}`,
      content_hash: `hash_${String(idx)}`,
      body: `Oversized note #${String(idx)}`,
      created_at: "2026-06-01T00:00:00.000Z",
      updated_at: "2026-06-01T00:00:00.000Z",
    }));
    const overPushRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_bulk",
        idempotency_key: "idem_oversized_501",
        bundle: {
          preferences: null,
          saved_notes: oversizedNotes,
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
        },
      }),
    });
    expect(overPushRes.status).toBe(400);
    const overBody = (await overPushRes.json()) as {
      readonly error: { readonly code: string };
    };
    expect(overBody.error.code).toBe("VALIDATION_FAILED");

    // 2. Seed 520 local Saved Notes on Desktop (via 2 valid pushes of 260 each)
    for (let batch = 0; batch < 2; batch += 1) {
      const notes = Array.from({ length: 260 }, (_, idx) => {
        const n = batch * 260 + idx;
        return {
          client_sync_id: `sync_note_bulk_${String(n).padStart(4, "0")}`,
          body: `Bulk desktop note #${String(n)}`,
          created_at: "2026-06-01T01:00:00.000Z",
          updated_at: "2026-06-01T01:00:00.000Z",
        };
      });
      const seedRes = await testFetch(`${desktopBaseUrl}/v1/platform/sync/push`, {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          client_device_id: "dev_seed",
          idempotency_key: `idem_seed_batch_${String(batch)}`,
          bundle: {
            preferences: null,
            saved_notes: notes,
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      });
      expect(seedRes.status).toBe(200);
    }

    // Simulate failure on chunk #2 first so we verify per-chunk cursor advancement + last_error persistence!
    failOnSecondPush = true;
    pushCallCounter = 0;
    pushChunkSizes.length = 0;

    const failedRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(failedRepRes.status).toBe(502);

    const statusAfterPartialFail = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    // Chunk #1 was acked so last_pushed_seq advanced > 0, and last_error was persisted!
    expect(statusAfterPartialFail.upstream.last_pushed_seq).toBeGreaterThan(0);
    expect(statusAfterPartialFail.upstream.last_pushed_seq).toBeLessThan(
      statusAfterPartialFail.latest_sync_seq,
    );
    expect(statusAfterPartialFail.upstream.last_error).toContain(
      "Simulated transient chunk #2 failure",
    );

    // Retry replication with transient failure resolved -> pushes ONLY remaining chunks (all <= 200)
    failOnSecondPush = false;
    const retryRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(retryRepRes.status).toBe(200);
    const retryRep = (await retryRepRes.json()) as SyncReplicateResult;
    expect(retryRep.status.upstream.last_error).toBeNull();
    expect(pushChunkSizes.length).toBeGreaterThanOrEqual(3);
    for (const sz of pushChunkSizes) {
      expect(sz).toBeLessThanOrEqual(200);
    }

    // Cloud must have ALL 520 notes without truncation!
    const cloudStatusAfterBulk = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    expect(cloudStatusAfterBulk.counts.saved_messages).toBe(520);

    // 3. Concurrent local edit during multi-page pull MUST NOT be dropped by bare entity_key dedup!
    // Cloud currently has 520 notes (`sync_note_bulk_0000`..`sync_note_bulk_0519`), so pulling from
    // `since_seq=0` takes 3 pages (200 + 200 + 120). `sync_note_bulk_0000` is pulled on Page 1 and
    // added to `pulledEntityVersions`. Before Page 2 completes, we mutate `sync_note_bulk_0000`
    // locally on `local2`. Because dedup tracks `(entity_key, hash::updated_at)`, `local2` MUST
    // push the concurrent local edit back to Cloud!
    let injectedConcurrentEdit = false;
    let pullPageCount = 0;
    const concurrentNoteId = "sync_note_bulk_0000";

    const cloudSeqBeforeConcurrent = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
          headers: cloudHeaders,
        })
      ).json()) as SyncStatusView
    ).latest_sync_seq;

    const local2Dir = makeTempDir("botcamp-v11-concurrent-");
    const local2BaseUrl = "http://127.0.0.1:18599";
    const local2GatewayRef: { current: BotCampApiGateway | null } = {
      current: null,
    };
    const local2Registry = new Map<string, http.Server>();
    const local2Fetch: typeof fetch = async (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (urlStr.includes("/v1/platform/sync/pull?")) {
        pullPageCount += 1;
        if (pullPageCount === 2 && !injectedConcurrentEdit) {
          injectedConcurrentEdit = true;
          // Page 1 already applied `sync_note_bulk_0000` and recorded it in `pulledEntityVersions`.
          // Mutate `sync_note_bulk_0000` locally BEFORE page 2 returns!
          const alice2 =
            local2GatewayRef.current?.platformStore.resolveActorByHandle("alice");
          if (alice2 && local2GatewayRef.current) {
            local2GatewayRef.current.platformStore.cloudSync.pushDelta(alice2.actor_id, {
              client_device_id: "local2_concurrent_editor",
              idempotency_key: "idem_local2_concurrent_edit",
              bundle: {
                preferences: null,
                saved_notes: [
                  {
                    client_sync_id: concurrentNoteId,
                    content_hash: "ignored",
                    body: "CONCURRENT LOCAL EDIT DURING PULL",
                    created_at: "2026-06-01T01:00:00.000Z",
                    updated_at: "2026-07-02T00:00:00.000Z",
                  },
                ],
                custom_bots: [],
                tasks: [],
                circles: [],
                read_cursors: [],
              },
            });
          }
        }
      }
      const parsed = new URL(urlStr);
      const srv = local2Registry.get(parsed.origin);
      if (srv) {
        return invokeNodeHttpServerAsFetch(srv, parsed, init);
      }
      return testFetch(input, init);
    };

    const local2Gateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(local2Dir, "desktop2.sqlite"),
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: true,
      defaultBrowserPrincipalId: "pr_alice",
      allowLoopbackSync: true,
      cloudSyncFetch: local2Fetch,
    });
    local2GatewayRef.current = local2Gateway;
    activeGateways.push(local2Gateway);
    const local2Server = local2Gateway.createNodeHttpServer();
    activeServers.push(local2Server);
    local2Registry.set(local2BaseUrl, local2Server);

    const bind2Res = await local2Fetch(
      `${local2BaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_token: cloudHeaders.Authorization.replace("Bearer ", ""),
          auto_sync: false,
        }),
      },
    );
    expect(bind2Res.status).toBe(200);

    const repConcurrentRes = await local2Fetch(
      `${local2BaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repConcurrentRes.status).toBe(200);
    expect(injectedConcurrentEdit).toBe(true);

    const cloudDeltaAfterConcurrent = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/pull?since_seq=${String(cloudSeqBeforeConcurrent)}&limit=200`,
        { headers: cloudHeaders },
      )
    ).json()) as SyncPullResponse;
    const updatedOnCloud = cloudDeltaAfterConcurrent.bundle.saved_notes.find(
      (n) => n.client_sync_id === concurrentNoteId,
    );
    expect(updatedOnCloud?.body).toBe("CONCURRENT LOCAL EDIT DURING PULL");
  });

  it("v1.1 fix #3, #4, #5: validates strict ISO-8601 timestamps, same-batch LWW [2029, 2028], omitted-timestamp idempotency retry, clamped read_cursors, and avatar_emoji/avatar_hue preference sync", async () => {
    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Strict ISO-8601 validation rejects malformed created_at / updated_at / deleted_at with 400
    for (const badTs of ["not-a-date", "zzz", "2026-02-30T00:00:00Z", ""]) {
      const badRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_ts_test",
          idempotency_key: `idem_bad_ts_${badTs || "empty"}`,
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_bad_ts",
                body: "Bad timestamp note",
                created_at: "2026-05-01T00:00:00.000Z",
                updated_at: badTs,
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      });
      expect(badRes.status, `Expected 400 for updated_at="${badTs}"`).toBe(400);
      const errBody = (await badRes.json()) as {
        readonly error: { readonly code: string };
      };
      expect(errBody.error.code).toBe("VALIDATION_FAILED");
    }

    const badDeletedAtRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_ts_test",
          idempotency_key: "idem_bad_deleted_at",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_bad_del_ts",
                body: "",
                deleted: true,
                deleted_at: "zzz",
                updated_at: "2026-05-01T00:00:00.000Z",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(badDeletedAtRes.status).toBe(400);

    // 2. Same-batch LWW `[NEWEST@2025-03, OLDER@2025-02]` MUST keep `NEWEST` (both fresh & existing!)
    const seedExistingRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_lww",
          idempotency_key: "idem_lww_seed",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_same_batch_existing",
                body: "BASELINE@2025",
                created_at: "2025-01-01T00:00:00.000Z",
                updated_at: "2025-01-01T00:00:00.000Z",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(seedExistingRes.status).toBe(200);

    const sameBatchLwwRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_lww",
          idempotency_key: "idem_lww_same_batch",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_same_batch_existing",
                body: "NEWEST@2025-03",
                created_at: "2025-01-01T00:00:00.000Z",
                updated_at: "2025-03-01T00:00:00.000Z",
              },
              {
                client_sync_id: "sync_note_same_batch_existing",
                body: "OLDER@2025-02",
                created_at: "2025-01-01T00:00:00.000Z",
                updated_at: "2025-02-01T00:00:00.000Z",
              },
              // Also verify numeric epoch-ms comparison across timezone offsets:
              // 2025-05-31T23:00:00Z > 2025-06-01T00:30:00+02:00 (which is 2025-05-31T22:30:00Z)
              {
                client_sync_id: "sync_note_tz_lww",
                body: "NEWER_UTC_2300",
                created_at: "2025-05-31T22:00:00.000Z",
                updated_at: "2025-05-31T23:00:00.000Z",
              },
              {
                client_sync_id: "sync_note_tz_lww",
                body: "OLDER_OFFSET_2230",
                created_at: "2025-05-31T22:00:00.000Z",
                updated_at: "2025-06-01T00:30:00+02:00",
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(sameBatchLwwRes.status).toBe(200);

    const pullLww = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(
      pullLww.bundle.saved_notes.find(
        (n) => n.client_sync_id === "sync_note_same_batch_existing",
      )?.body,
    ).toBe("NEWEST@2025-03");
    expect(
      pullLww.bundle.saved_notes.find(
        (n) => n.client_sync_id === "sync_note_tz_lww",
      )?.body,
    ).toBe("NEWER_UTC_2300");

    // 3. Omitted-timestamp idempotency retry returns cached 200 instead of 409!
    const omittedTsPayload = {
      client_device_id: "dev_retry",
      idempotency_key: "idem_omitted_ts_retry_01",
      bundle: {
        preferences: null,
        saved_notes: [
          {
            client_sync_id: "sync_note_omitted_ts",
            body: "Note sent without timestamps",
          },
        ],
        custom_bots: [],
        tasks: [],
        circles: [],
        read_cursors: [],
      },
    };
    const omitPush1 = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify(omittedTsPayload),
    });
    expect(omitPush1.status).toBe(200);
    expect(((await omitPush1.json()) as SyncPushResponse).applied_count).toBe(1);

    await new Promise((r) => setTimeout(r, 25));
    const omitPush2 = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify(omittedTsPayload),
    });
    expect(omitPush2.status).toBe(200);
    expect(((await omitPush2.json()) as SyncPushResponse).applied_count).toBe(0);

    // Same key with altered body still returns 409
    const omitPushConflict = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          ...omittedTsPayload,
          bundle: {
            ...omittedTsPayload.bundle,
            saved_notes: [
              {
                client_sync_id: "sync_note_omitted_ts",
                body: "Altered body with same key",
              },
            ],
          },
        }),
      },
    );
    expect(omitPushConflict.status).toBe(409);

    // 4. Read cursor validation & clamping (`last_read_seq < 0` -> 400; huge seq clamped to actual thread max seq)
    const negCursorRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_cursor",
          idempotency_key: "idem_neg_cursor",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [{ thread_id: "saved_messages", last_read_seq: -1 }],
          },
        }),
      },
    );
    expect(negCursorRes.status).toBe(400);

    // Create a group thread on Cloud with 2 messages, then push last_read_seq = 9007199254740991
    const groupRes = await testFetch(`${cloudBaseUrl}/v1/platform/im/threads`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        thread_kind: "group",
        title: "Cursor Clamp Test Thread",
      }),
    });
    expect(groupRes.status).toBe(201);
    const groupThread = (
      (await groupRes.json()) as { readonly thread: PlatformThreadSummary }
    ).thread;

    const msgA = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({ body: "Message A" }),
      },
    );
    expect(msgA.status).toBe(201);
    const msgB = await testFetch(
      `${cloudBaseUrl}/v1/platform/im/threads/${groupThread.thread_id}/messages`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({ body: "Message B" }),
      },
    );
    expect(msgB.status).toBe(201);
    const msgBView = (
      (await msgB.json()) as { readonly message: PlatformMessageView }
    ).message;
    const actualThreadMaxSeq = msgBView.seq;

    const clampCursorRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_cursor",
          idempotency_key: "idem_huge_cursor",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [
              {
                thread_id: groupThread.thread_id,
                last_read_seq: 9007199254740991,
              },
            ],
          },
        }),
      },
    );
    expect(clampCursorRes.status).toBe(200);

    // Verify pulled read cursor is clamped to actualThreadMaxSeq (NOT 9007199254740991)
    const pullClamped = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const syncedCursor = pullClamped.bundle.read_cursors.find(
      (rc) => rc.thread_id === groupThread.thread_id,
    );
    expect(syncedCursor?.last_read_seq).toBe(actualThreadMaxSeq);
    expect(syncedCursor?.last_read_seq).toBeLessThan(9007199254740991);

    // 5. Sync `avatar_emoji` & `avatar_hue` in Preferences bidirectionally
    await new Promise((r) => setTimeout(r, 15));
    const avatarPatchDesktopRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({
          avatar_emoji: "🦊",
          avatar_hue: 42,
        }),
      },
    );
    expect(avatarPatchDesktopRes.status).toBe(200);

    const repAvatar1 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAvatar1.status).toBe(200);

    const cloudMeAfterAvatar = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor;
    expect(cloudMeAfterAvatar.avatar_emoji).toBe("🦊");
    expect(cloudMeAfterAvatar.avatar_hue).toBe(42);

    // Reverse direction: update ONLY avatar_emoji & avatar_hue on Cloud -> Desktop
    await new Promise((r) => setTimeout(r, 15));
    const avatarPatchCloudRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/me`,
      {
        method: "PATCH",
        headers: cloudHeaders,
        body: JSON.stringify({
          avatar_emoji: "🚀",
          avatar_hue: 275,
        }),
      },
    );
    expect(avatarPatchCloudRes.status).toBe(200);

    const repAvatar2 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAvatar2.status).toBe(200);

    const desktopMeAfterAvatar = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/auth/me`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor;
    expect(desktopMeAfterAvatar.avatar_emoji).toBe("🚀");
    expect(desktopMeAfterAvatar.avatar_hue).toBe(275);
  });

  it("v1.1 fix #6 & #7: keeps read-path /status and /pull free of BEGIN IMMEDIATE, prevents assigning synced tasks to another user's private Bot, blocks self-loop upstream binding, and persists last_error", async () => {
    const {
      cloudGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Initialize baseline once via GET /status, then verify subsequent GET /status and GET /pull
    //    do NOT execute BEGIN IMMEDIATE write transactions!
    const initStatusRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/status`,
      { headers: cloudHeaders },
    );
    expect(initStatusRes.status).toBe(200);

    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: { exec: (sql: string) => void };
      }
    ).db;
    const origExec = cloudDb.exec.bind(cloudDb);
    let beginImmediateCount = 0;
    cloudDb.exec = (sql: string) => {
      if (/BEGIN\s+IMMEDIATE/i.test(sql)) {
        beginImmediateCount += 1;
      }
      return origExec(sql);
    };
    try {
      const readStatusRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/status`,
        { headers: cloudHeaders },
      );
      expect(readStatusRes.status).toBe(200);

      const readPullRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0&limit=200`,
        { headers: cloudHeaders },
      );
      expect(readPullRes.status).toBe(200);
      expect(beginImmediateCount).toBe(0);
    } finally {
      cloudDb.exec = origExec;
    }

    // 2. Synced tasks must NEVER be assigned to another user's private Bot
    const bobCloudRegRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "bob_private_owner",
          display_name: "Bob Private",
          password: "bob-private-password-2026",
        }),
      },
    );
    expect(bobCloudRegRes.status).toBe(201);
    const bobCloudSession = (await bobCloudRegRes.json()) as AuthSessionResult;
    const bobCloudHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${bobCloudSession.session_token}`,
    };
    const bobBotRes = await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: bobCloudHeaders,
      body: JSON.stringify({
        handle: "bob_secret_bot",
        display_name: "Bob 私有助手",
        bio: "Bob exclusive bot",
        bot_engine: "builtin",
      }),
    });
    expect(bobBotRes.status).toBe(201);
    const bobBotActor =
      cloudGateway.platformStore.resolveActorByHandle("bob_secret_bot");
    expect(bobBotActor).toBeDefined();

    // Push tasks for Alice referencing bob_secret_bot AND null handle
    const taskPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_task_sec",
          idempotency_key: "idem_task_private_bot_guard",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [
              {
                task_id: "wt_guard_named_bob",
                title: "Named Bob Bot Task",
                goal: "Must not bind to Bob's private bot",
                status: "delivered",
                revision: 1,
                summary: "Security test",
                assigned_bot_handle: "bob_secret_bot",
                artifacts: [],
                variant_candidates: [],
                selected_variant_id: null,
                created_at: "2026-08-01T00:00:00.000Z",
                updated_at: "2026-08-01T00:00:00.000Z",
              },
              {
                task_id: "wt_guard_fallback",
                title: "Fallback Bot Task",
                goal: "Fallback must not bind to Bob's private bot",
                status: "delivered",
                revision: 1,
                summary: "Security test",
                assigned_bot_handle: null,
                artifacts: [],
                variant_candidates: [],
                selected_variant_id: null,
                created_at: "2026-08-01T00:00:00.000Z",
                updated_at: "2026-08-01T00:00:00.000Z",
              },
            ],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(taskPushRes.status).toBe(200);

    const cloudTasksRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/workspace/tasks`,
      { headers: cloudHeaders },
    );
    expect(cloudTasksRes.status).toBe(200);
    const cloudTasks = (
      (await cloudTasksRes.json()) as {
        readonly items: readonly WorkspaceTaskView[];
      }
    ).items;
    for (const tid of ["wt_guard_named_bob", "wt_guard_fallback"]) {
      const t = cloudTasks.find((item) => item.task_id === tid);
      expect(t).toBeDefined();
      expect(t?.assigned_bot.actor_id).not.toBe(bobBotActor?.actor_id);
    }

    // 3. Self-loop upstream binding guard rejects binding a server to its own server_instance_id
    const selfLoopRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: desktopBaseUrl,
          remote_handle: "alice",
          password: "ignored",
        }),
      },
    );
    expect(selfLoopRes.status).toBe(400);
    const selfLoopBody = (await selfLoopRes.json()) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    expect(selfLoopBody.error.code).toBe("VALIDATION_FAILED");
    expect(selfLoopBody.error.message).toContain(
      "不能将当前服务器自身绑定为上游云端服务器",
    );

    // Because Desktop already had an upstream configured, the failed probe also persisted last_error!
    const statusAfterSelfLoop = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    expect(statusAfterSelfLoop.upstream.last_error).toContain(
      "不能将当前服务器自身绑定为上游云端服务器",
    );
  });

  it("v1.2 fix #1 & #2: preserves compare_two collab_execution_mode, explicit []/null variant clear, assigned_bot_handle, and Circle domain_tags-only updates", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // Create two custom bots on Desktop so we can verify assigned_bot_handle preservation & update
    for (const botSpec of [
      {
        handle: "bot_alpha_sync",
        display_name: "Alpha 方案师",
        bio: "主方案策划",
      },
      {
        handle: "bot_beta_sync",
        display_name: "Beta 评审官",
        bio: "双方案对比评审",
      },
    ]) {
      const res = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({ ...botSpec, bot_engine: "builtin" }),
      });
      expect(res.status).toBe(201);
    }

    const localAlice = desktopGateway.platformStore.resolveActorByHandle("alice");
    const botAlpha =
      desktopGateway.platformStore.resolveActorByHandle("bot_alpha_sync");
    if (!localAlice || !botAlpha) {
      throw new Error("Expected local alice and bot_alpha_sync");
    }

    // Create a compare_two task with 2 variant candidates & selected_variant_id = "var_b"
    const taskId = "wt_v12_compare_two_01";
    desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: taskId,
      threadId: null,
      title: "双方案架构对比任务",
      goal: "对比方案 A 与方案 B 的落地成本",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: botAlpha.actor_id,
      status: "delivered",
      revision: 1,
      summary: "已产出两套候选方案",
      collabExecutionMode: "compare_two",
      artifacts: [
        {
          filename: "plan.md",
          language: "markdown",
          content: "# Plan v1\n",
          summary: "主产物",
        },
      ],
      variantCandidates: [
        {
          variant_id: "var_a",
          label: "方案 A",
          author_bot_handle: "bot_alpha_sync",
          author_display_name: "Alpha 方案师",
          summary: "稳健版",
          filename: "plan.md",
          language: "markdown",
          content: "# Plan A\n",
        },
        {
          variant_id: "var_b",
          label: "方案 B",
          author_bot_handle: "bot_beta_sync",
          author_display_name: "Beta 评审官",
          summary: "极速版",
          filename: "plan.md",
          language: "markdown",
          content: "# Plan B\n",
        },
      ],
      selectedVariantId: "var_b",
    });

    // Also create a Circle with domain_tags on Desktop
    const circleRes = await testFetch(`${desktopBaseUrl}/v1/platform/circles`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        slug: "v12-tags-sync-circle",
        title: "标签同步验证圈",
        manifesto: "验证仅编辑 domain_tags 时能否产生增量并同步",
        steward_rules_zh: "保持真实分享",
        mineral_tone: "moss",
        geo_city: "深圳",
        domain_tags: ["AI", "Rust"],
      }),
    });
    expect(circleRes.status).toBe(201);

    // Replicate Desktop -> Cloud
    const rep1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1Res.status).toBe(200);

    // Verify Cloud received compare_two (NEVER degraded to single!), variants, selected_variant_id, assigned_bot
    const cloudTasks1 = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/workspace/tasks`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly items: readonly WorkspaceTaskView[] }
    ).items;
    const syncedTask1 = cloudTasks1.find((t) => t.task_id === taskId);
    expect(syncedTask1?.collab_execution_mode).toBe("compare_two");
    expect(syncedTask1?.assigned_bot.handle).toBe("bot_alpha_sync");
    expect(syncedTask1?.variant_candidates).toHaveLength(2);
    expect(syncedTask1?.selected_variant_id).toBe("var_b");

    // Push revision 2 OMITTING variant_candidates, selected_variant_id & collab_execution_mode -> preserves existing!
    const tRev2 = new Date(Date.now() - 5000).toISOString();
    const omitUpdateRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_v12_task",
          idempotency_key: "idem_v12_task_omit_preserve",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [
              {
                task_id: taskId,
                title: "双方案架构对比任务",
                goal: "对比方案 A 与方案 B 的落地成本",
                status: "delivered",
                revision: 2,
                summary: "仅更新摘要（未携带变体字段，必须保留现有字段）",
                artifacts: [],
                updated_at: tRev2,
              },
            ],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(omitUpdateRes.status).toBe(200);

    const cloudTasks2 = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/workspace/tasks`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly items: readonly WorkspaceTaskView[] }
    ).items;
    const syncedTask2 = cloudTasks2.find((t) => t.task_id === taskId);
    expect(syncedTask2?.revision).toBe(2);
    expect(syncedTask2?.collab_execution_mode).toBe("compare_two");
    expect(syncedTask2?.variant_candidates).toHaveLength(2);
    expect(syncedTask2?.selected_variant_id).toBe("var_b");
    expect(syncedTask2?.assigned_bot.handle).toBe("bot_alpha_sync");

    // Push revision 3 EXPLICITLY setting variant_candidates: [], selected_variant_id: null, and switching assigned_bot_handle
    const tRev3 = new Date(Date.now() - 2000).toISOString();
    const clearUpdateRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_v12_task",
          idempotency_key: "idem_v12_task_explicit_clear",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [
              {
                task_id: taskId,
                title: "双方案架构对比任务",
                goal: "对比方案 A 与方案 B 的落地成本",
                status: "accepted",
                revision: 3,
                summary: "已合并定稿并清空旧候选变体",
                assigned_bot_handle: "bot_beta_sync",
                collab_execution_mode: "compare_two",
                artifacts: [],
                variant_candidates: [],
                selected_variant_id: null,
                updated_at: tRev3,
              },
            ],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(clearUpdateRes.status).toBe(200);

    const cloudTasks3 = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/workspace/tasks`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly items: readonly WorkspaceTaskView[] }
    ).items;
    const syncedTask3 = cloudTasks3.find((t) => t.task_id === taskId);
    expect(syncedTask3?.revision).toBe(3);
    expect(syncedTask3?.collab_execution_mode).toBe("compare_two");
    expect(syncedTask3?.variant_candidates).toEqual([]);
    expect(syncedTask3?.selected_variant_id).toBeNull();
    expect(syncedTask3?.assigned_bot.handle).toBe("bot_beta_sync");

    // Verify Circle tags-only update produces a sync delta and updates Cloud!
    // (Note: createCircle auto-appends geo_city "深圳" to initial domain_tags)
    const cloudCirclesBefore = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly joined: readonly CircleSummaryView[] }
    ).joined;
    expect(
      cloudCirclesBefore.find((c) => c.slug === "v12-tags-sync-circle")
        ?.domain_tags,
    ).toEqual(["AI", "Rust", "深圳"]);

    await new Promise((r) => setTimeout(r, 15));
    const desktopDb = (
      desktopGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => { run: (...args: unknown[]) => void };
        };
      }
    ).db;
    desktopDb
      .prepare(
        "UPDATE dist_circles SET domain_tags_json = ?, updated_at = ? WHERE slug = ?",
      )
      .run(
        JSON.stringify(["AI", "Rust", "Tailscale"]),
        new Date().toISOString(),
        "v12-tags-sync-circle",
      );

    const repTagsRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repTagsRes.status).toBe(200);
    const repTags = (await repTagsRes.json()) as SyncReplicateResult;
    expect(repTags.pushed_items).toBeGreaterThanOrEqual(1);

    const cloudCirclesAfter = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly joined: readonly CircleSummaryView[] }
    ).joined;
    expect(
      cloudCirclesAfter.find((c) => c.slug === "v12-tags-sync-circle")
        ?.domain_tags,
    ).toEqual(["AI", "Rust", "Tailscale"]);

    // Verify Cloud pull also carries collab_execution_mode and updated domain_tags
    const cloudPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const pulledTask = cloudPull.bundle.tasks.find((t) => t.task_id === taskId);
    expect(pulledTask?.collab_execution_mode).toBe("compare_two");
    expect(pulledTask?.variant_candidates).toEqual([]);
    expect(pulledTask?.selected_variant_id).toBeNull();
    expect(pulledTask?.assigned_bot_handle).toBe("bot_beta_sync");
    const pulledCircle = cloudPull.bundle.circles.find(
      (c) => c.slug === "v12-tags-sync-circle",
    );
    expect(pulledCircle?.domain_tags).toEqual(["AI", "Rust", "Tailscale"]);
    // Ensure cloudGateway reference is live
    expect(cloudGateway.platformStore.cloudSync.getServerInstanceId()).toMatch(
      /^srv_/,
    );
  });

  it("v1.2 fix #3: stops Playbook memory_rules resurrection on delete, syncs /nomad slash_commands & Bot deletion tombstones, and rejects >10m future timestamps", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Create a custom bot on Desktop with `/nomad` slash_commands and template_id
    const botCreateRes = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "nomad_guide_v12",
        display_name: "数字游民向导",
        bio: "专注全球旅居路线与远程协作指南",
        role_title: "旅居顾问",
        avatar_emoji: "🌍",
        avatar_hue: 150,
        bot_engine: "builtin",
        slash_commands: [
          { cmd: "/nomad", desc: "生成旅居城市清单与签证预算表" },
          { cmd: "/cowork", desc: "推荐当地共享办公空间" },
        ],
      }),
    });
    expect(botCreateRes.status).toBe(201);

    // Add 2 Playbook memory rules to the bot
    const ruleKeepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/nomad_guide_v12/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "must_ask",
          rule_text: "必须先确认停留周期与每月预算上限",
        }),
      },
    );
    expect(ruleKeepRes.status).toBe(201);

    const ruleDeleteRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/nomad_guide_v12/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "pitfall_avoid",
          rule_text: "临时测试避坑规则（稍后将被删除）",
        }),
      },
    );
    expect(ruleDeleteRes.status).toBe(201);
    const createdRuleToDelete = (
      (await ruleDeleteRes.json()) as {
        readonly rule: { readonly memory_id: string };
      }
    ).rule;

    // Replicate Desktop -> Cloud
    const rep1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1Res.status).toBe(200);

    // Verify Cloud has `/nomad` slash_commands and BOTH rules
    const cloudBots1 = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly items: readonly PublicActorView[] }
    ).items;
    const syncedBot = cloudBots1.find((b) => b.handle === "nomad_guide_v12");
    expect(syncedBot).toBeDefined();
    expect(syncedBot?.slash_commands.map((c) => c.cmd)).toContain("/nomad");
    expect(syncedBot?.slash_commands.map((c) => c.cmd)).toContain("/cowork");

    const cloudPlaybook1 = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/bots/nomad_guide_v12/playbook`,
        { headers: cloudHeaders },
      )
    ).json()) as BotPlaybookView;
    expect(cloudPlaybook1.memories).toHaveLength(2);

    // Snapshot stale pre-delete bundle from Cloud before deleting the Playbook rule
    const preRuleDeletePull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const staleBotWithTwoRules = preRuleDeletePull.bundle.custom_bots.find(
      (b) => b.handle === "nomad_guide_v12",
    );
    expect(staleBotWithTwoRules?.memory_rules).toHaveLength(2);

    // 2. Delete the second Playbook rule on Desktop -> trigger bumps bot updated_at -> replicate to Cloud
    await new Promise((r) => setTimeout(r, 15));
    const delRuleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/nomad_guide_v12/playbook/rules/${createdRuleToDelete.memory_id}`,
      { method: "DELETE", headers: desktopHeaders },
    );
    expect(delRuleRes.status).toBe(200);

    const repAfterRuleDelRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAfterRuleDelRes.status).toBe(200);

    // Cloud MUST now have ONLY 1 rule (deleted rule did NOT resurrect!)
    const cloudPlaybookAfterDel = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/bots/nomad_guide_v12/playbook`,
        { headers: cloudHeaders },
      )
    ).json()) as BotPlaybookView;
    expect(cloudPlaybookAfterDel.memories).toHaveLength(1);
    expect(cloudPlaybookAfterDel.memories[0]?.rule_text).toBe(
      "必须先确认停留周期与每月预算上限",
    );

    // Push stale 2-rule bundle back to Cloud -> MUST NOT resurrect deleted rule!
    const staleRulePushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_playbook_device",
          idempotency_key: "idem_stale_playbook_resurrect",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: staleBotWithTwoRules ? [staleBotWithTwoRules] : [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleRulePushRes.status).toBe(200);
    expect(
      ((await staleRulePushRes.json()) as SyncPushResponse).applied_count,
    ).toBe(0);

    const cloudPlaybookStillOne = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/bots/nomad_guide_v12/playbook`,
        { headers: cloudHeaders },
      )
    ).json()) as BotPlaybookView;
    expect(cloudPlaybookStillOne.memories).toHaveLength(1);

    // 3. Delete the custom Bot on Desktop -> AFTER DELETE trigger writes tombstone -> replicate deletes on Cloud!
    const preBotDeletePull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const staleLiveBot = preBotDeletePull.bundle.custom_bots.find(
      (b) => b.handle === "nomad_guide_v12",
    );
    expect(staleLiveBot).toBeDefined();

    await new Promise((r) => setTimeout(r, 15));
    const localBotRow =
      desktopGateway.platformStore.resolveActorByHandle("nomad_guide_v12");
    expect(localBotRow).toBeDefined();
    if (!localBotRow) {
      throw new Error("Expected local nomad_guide_v12 actor");
    }
    const desktopDb = (
      desktopGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => { run: (...args: unknown[]) => void };
        };
      }
    ).db;
    desktopDb
      .prepare("DELETE FROM platform_actors WHERE actor_id = ?")
      .run(localBotRow.actor_id);

    // Desktop pull exposes custom_bot tombstone (`deleted: true`)
    const desktopPullBotTomb = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    const botTomb = desktopPullBotTomb.bundle.custom_bots.find(
      (b) => b.handle === "nomad_guide_v12",
    );
    expect(botTomb?.deleted).toBe(true);
    expect(typeof botTomb?.deleted_at).toBe("string");

    // Replicate Bot deletion Desktop -> Cloud
    const repBotDelRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repBotDelRes.status).toBe(200);

    const cloudBotsAfterDel = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/bots`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly items: readonly PublicActorView[] }
    ).items;
    expect(
      cloudBotsAfterDel.some((b) => b.handle === "nomad_guide_v12"),
    ).toBe(false);

    // Pushing stale pre-delete Bot bundle MUST NOT resurrect deleted Bot!
    const staleBotPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_bot_device",
          idempotency_key: "idem_stale_bot_resurrect",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: staleLiveBot ? [staleLiveBot] : [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleBotPushRes.status).toBe(200);
    expect(
      ((await staleBotPushRes.json()) as SyncPushResponse).applied_count,
    ).toBe(0);
    expect(
      cloudGateway.platformStore.resolveActorByHandle("nomad_guide_v12"),
    ).toBeNull();

    // 4. Reject incoming future timestamps > 10 minutes ahead (e.g. 2035) with 400 VALIDATION_FAILED
    for (const futureTs of [
      "2035-01-01T00:00:00.000Z",
      new Date(Date.now() + 15 * 60_000).toISOString(),
    ]) {
      const futureRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/push`,
        {
          method: "POST",
          headers: cloudHeaders,
          body: JSON.stringify({
            client_device_id: "dev_clock_skew",
            idempotency_key: `idem_future_${futureTs}`,
            bundle: {
              preferences: null,
              saved_notes: [
                {
                  client_sync_id: "sync_note_future_lock",
                  body: "Poisonous 2035 lock attempt",
                  created_at: new Date().toISOString(),
                  updated_at: futureTs,
                },
              ],
              custom_bots: [],
              tasks: [],
              circles: [],
              read_cursors: [],
            },
          }),
        },
      );
      expect(futureRes.status).toBe(400);
      const errBody = (await futureRes.json()) as {
        readonly error: { readonly code: string };
      };
      expect(errBody.error.code).toBe("VALIDATION_FAILED");
    }

    // Small clock skew (+2 minutes, within 10-minute cap) is accepted cleanly
    const slightFutureTs = new Date(Date.now() + 2 * 60_000).toISOString();
    const slightSkewRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_clock_skew",
          idempotency_key: "idem_slight_skew_ok",
          bundle: {
            preferences: null,
            saved_notes: [
              {
                client_sync_id: "sync_note_slight_skew_ok",
                body: "Allowed +2m clock skew note",
                created_at: slightFutureTs,
                updated_at: slightFutureTs,
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(slightSkewRes.status).toBe(200);
  });

  it("v1.2 fix #4 & #5: materializes deferred missing-post bookmarks on post insert, resets cursors on remote server_instance_id change, runs atomic push receipt + onSyncApplied, and honors BOTCAMP_SYNC_ALLOW_PRIVATE_NET", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      cloudSession,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Register onSyncApplied callbacks on both servers
    const cloudSyncEvents: {
      readonly actorId: string;
      readonly pulled: number;
      readonly pushed: number;
    }[] = [];
    cloudGateway.platformStore.cloudSync.setOnSyncApplied((actorId, summary) => {
      cloudSyncEvents.push({ actorId, ...summary });
    });

    const desktopSyncEvents: {
      readonly actorId: string;
      readonly pulled: number;
      readonly pushed: number;
    }[] = [];
    desktopGateway.platformStore.cloudSync.setOnSyncApplied(
      (actorId, summary) => {
        desktopSyncEvents.push({ actorId, ...summary });
      },
    );

    // 2. Push bookmarks for posts that DO NOT EXIST YET on Cloud -> stored in platform_sync_deferred_bookmarks!
    const tDeferred = new Date(Date.now() - 10_000).toISOString();
    const deferPushRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_deferred_bm",
          idempotency_key: "idem_deferred_bm_1",
          bundle: {
            preferences: null,
            saved_notes: [],
            bookmarks: [
              {
                post_id: "post_deferred_materialize_01",
                created_at: tDeferred,
                updated_at: tDeferred,
              },
              {
                post_id: "post_deferred_suppressed_02",
                created_at: tDeferred,
                updated_at: tDeferred,
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(deferPushRes.status).toBe(200);
    const deferPush = (await deferPushRes.json()) as SyncPushResponse;
    expect(deferPush.applied_count).toBe(2);
    expect(cloudSyncEvents.some((e) => e.pulled === 2)).toBe(true);

    // Cancel the second deferred bookmark with a newer tombstone BEFORE the post arrives
    const tCancel = new Date(Date.now() - 5_000).toISOString();
    const cancelDeferredRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_deferred_bm",
          idempotency_key: "idem_deferred_bm_cancel",
          bundle: {
            preferences: null,
            saved_notes: [],
            bookmarks: [
              {
                post_id: "post_deferred_suppressed_02",
                updated_at: tCancel,
                deleted: true,
                deleted_at: tCancel,
              },
            ],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(cancelDeferredRes.status).toBe(200);
    expect(
      ((await cancelDeferredRes.json()) as SyncPushResponse).applied_count,
    ).toBe(1);

    // Running GET /sync/status & /sync/pull MUST NOT falsely tombstone post_deferred_materialize_01!
    const preMatPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const deferredLiveBm = preMatPull.bundle.bookmarks?.find(
      (b) => b.post_id === "post_deferred_materialize_01",
    );
    expect(deferredLiveBm).toBeDefined();
    expect(deferredLiveBm?.deleted).toBeUndefined();

    // Now insert BOTH posts into Cloud's `social_posts` -> SQLite AFTER INSERT trigger materializes ONLY post_deferred_materialize_01!
    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          exec: (sql: string) => void;
          prepare: (sql: string) => {
            run: (...args: unknown[]) => void;
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
          };
        };
      }
    ).db;
    const nowIso = new Date().toISOString();
    for (const pid of [
      "post_deferred_materialize_01",
      "post_deferred_suppressed_02",
    ]) {
      cloudDb
        .prepare(
          `INSERT INTO social_posts (
             post_id, author_actor_id, post_category, title, body, tags_json,
             forward_count, screening_enabled, created_at, updated_at
           ) VALUES (?, ?, 'general', ?, ?, '[]', 0, 0, ?, ?)`,
        )
        .run(pid, cloudSession.actor.actor_id, `Post ${pid}`, `Body ${pid}`, nowIso, nowIso);
    }

    const matBm1 = cloudDb
      .prepare(
        "SELECT post_id, created_at FROM social_bookmarks WHERE actor_id = ? AND post_id = ?",
      )
      .get(cloudSession.actor.actor_id, "post_deferred_materialize_01");
    expect(matBm1).toBeDefined();
    expect(matBm1?.["created_at"]).toBe(tDeferred);

    const matBm2 = cloudDb
      .prepare(
        "SELECT post_id FROM social_bookmarks WHERE actor_id = ? AND post_id = ?",
      )
      .get(cloudSession.actor.actor_id, "post_deferred_suppressed_02");
    expect(matBm2).toBeUndefined();

    const remainingDeferred = cloudDb
      .prepare(
        "SELECT COUNT(*) AS cnt FROM platform_sync_deferred_bookmarks WHERE actor_id = ?",
      )
      .get(cloudSession.actor.actor_id);
    expect(remainingDeferred?.["cnt"]).toBe(0);

    // 3. Verify atomic pushDelta executes ONLY ONE BEGIN IMMEDIATE transaction wrapping mutations + idempotency receipt!
    const origCloudExec = cloudDb.exec.bind(cloudDb);
    let pushTxCount = 0;
    cloudDb.exec = (sql: string) => {
      if (/BEGIN\s+IMMEDIATE/i.test(sql)) {
        pushTxCount += 1;
      }
      return origCloudExec(sql);
    };
    try {
      const atomicPushRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/push`,
        {
          method: "POST",
          headers: cloudHeaders,
          body: JSON.stringify({
            client_device_id: "dev_atomic",
            idempotency_key: "idem_atomic_single_tx",
            bundle: {
              preferences: null,
              saved_notes: [
                {
                  client_sync_id: "sync_note_atomic_tx",
                  body: "Atomic push + receipt note",
                  created_at: nowIso,
                  updated_at: nowIso,
                },
              ],
              custom_bots: [],
              tasks: [],
              circles: [],
              read_cursors: [],
            },
          }),
        },
      );
      expect(atomicPushRes.status).toBe(200);
      expect(pushTxCount).toBe(1);
    } finally {
      cloudDb.exec = origCloudExec;
    }

    // 4. Verify remote server_instance_id change automatically resets last_pulled_seq & last_pushed_seq!
    // Create a local Desktop note & replicate with Cloud #1 first
    const desktopSaved = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const desktopNoteRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          body: "Desktop note surviving remote cloud DB reset!",
        }),
      },
    );
    expect(desktopNoteRes.status).toBe(201);

    const repBeforeResetRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repBeforeResetRes.status).toBe(200);
    const repBeforeReset =
      (await repBeforeResetRes.json()) as SyncReplicateResult;
    expect(repBeforeReset.status.upstream.remote_server_instance_id).toBe(
      cloudGateway.platformStore.cloudSync.getServerInstanceId(),
    );
    expect(repBeforeReset.status.upstream.last_pulled_seq).toBeGreaterThan(0);
    expect(repBeforeReset.status.upstream.last_pushed_seq).toBeGreaterThan(0);
    expect(desktopSyncEvents.length).toBeGreaterThanOrEqual(1);

    // Spin up a brand-new Cloud #2 (fresh SQLite DB, DIFFERENT server_instance_id) and swap it behind the same upstream URL!
    const cloud2Dir = makeTempDir("botcamp-v12-cloud2-");
    const cloud2Gateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(cloud2Dir, "cloud2.sqlite"),
      autoSeedPlatform: false,
      cleanWorkspaceBootstrap: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    });
    activeGateways.push(cloud2Gateway);
    const cloud2Server = cloud2Gateway.createNodeHttpServer();
    activeServers.push(cloud2Server);

    // Register same user on Cloud #2 and reuse the same session token so Desktop's stored upstream token authenticates!
    const reg2Res = await invokeNodeHttpServerAsFetch(
      cloud2Server,
      new URL(`${cloudBaseUrl}/v1/platform/auth/register`),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice_v11",
          display_name: "Alice Cloud Reset",
          password: "strong-v11-password-2026",
        }),
      },
    );
    expect(reg2Res.status).toBe(201);
    const cloud2Session = (await reg2Res.json()) as AuthSessionResult;
    const cloud2Headers = {
      "content-type": "application/json",
      Authorization: `Bearer ${cloud2Session.session_token}`,
    };

    // Create a brand-new note on Cloud #2 (at a low sync_seq < Desktop's old last_pulled_seq!)
    const cloud2Saved = (
      (await (
        await invokeNodeHttpServerAsFetch(
          cloud2Server,
          new URL(`${cloudBaseUrl}/v1/platform/im/saved`),
          { headers: cloud2Headers },
        )
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloud2NoteRes = await invokeNodeHttpServerAsFetch(
      cloud2Server,
      new URL(
        `${cloudBaseUrl}/v1/platform/im/threads/${cloud2Saved.thread_id}/messages`,
      ),
      {
        method: "POST",
        headers: cloud2Headers,
        body: JSON.stringify({ body: "Brand new note on rebuilt Cloud #2" }),
      },
    );
    expect(cloud2NoteRes.status).toBe(201);

    // Point Desktop's CloudSyncService fetchImpl at Cloud #2 (simulating cloud DB wipe behind the same URL)
    // and update Desktop's stored remote_token to cloud2Session.session_token while keeping old cursors & old remote_server_instance_id!
    const desktopDb = (
      desktopGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => { run: (...args: unknown[]) => void };
        };
      }
    ).db;
    desktopDb
      .prepare("UPDATE platform_sync_upstreams SET remote_token = ?")
      .run(cloud2Session.session_token);
    (
      desktopGateway.platformStore.cloudSync as unknown as {
        fetchImpl: typeof fetch;
      }
    ).fetchImpl = (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return invokeNodeHttpServerAsFetch(cloud2Server, new URL(urlStr), init);
    };

    const repAfterResetRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAfterResetRes.status).toBe(200);
    const repAfterReset =
      (await repAfterResetRes.json()) as SyncReplicateResult;
    expect(repAfterReset.status.upstream.remote_server_instance_id).toBe(
      cloud2Gateway.platformStore.cloudSync.getServerInstanceId(),
    );
    expect(repAfterReset.pulled_items).toBeGreaterThanOrEqual(1);
    expect(repAfterReset.pushed_items).toBeGreaterThanOrEqual(1);

    // Desktop now has Cloud #2's note AND Cloud #2 received Desktop's note!
    const desktopMsgsAfterReset = (
      (await (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
          { headers: desktopHeaders },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(desktopMsgsAfterReset.map((m) => m.body)).toContain(
      "Brand new note on rebuilt Cloud #2",
    );

    const cloud2MsgsAfterReset = (
      (await (
        await invokeNodeHttpServerAsFetch(
          cloud2Server,
          new URL(
            `${cloudBaseUrl}/v1/platform/im/threads/${cloud2Saved.thread_id}/messages`,
          ),
          { headers: cloud2Headers },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(cloud2MsgsAfterReset.map((m) => m.body)).toContain(
      "Desktop note surviving remote cloud DB reset!",
    );

    // 5. Verify BOTCAMP_SYNC_ALLOW_PRIVATE_NET=true & `?since=` alias (both helper and live HTTP route)
    expect(
      parseSyncPullSinceParam(new URLSearchParams("since_seq=42")),
    ).toBe(42);
    expect(parseSyncPullSinceParam(new URLSearchParams("since=19"))).toBe(19);
    expect(
      parseSyncPullSinceParam(new URLSearchParams("since_seq=42&since=19")),
    ).toBe(42);

    const cloudStatusNow = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/status`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncStatusView;
    const sinceAliasPullRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/pull?since=${String(cloudStatusNow.latest_sync_seq)}`,
      { headers: cloudHeaders },
    );
    expect(sinceAliasPullRes.status).toBe(200);
    const sinceAliasPull = (await sinceAliasPullRes.json()) as SyncPullResponse;
    expect(sinceAliasPull.from_seq).toBe(cloudStatusNow.latest_sync_seq);
    expect(sinceAliasPull.bundle.saved_notes).toHaveLength(0);

    delete process.env["BOTCAMP_SYNC_ALLOW_PRIVATE_NET"];
    expect(() =>
      assertSafeSyncUpstreamUrl("http://100.64.1.5:4020"),
    ).toThrow();
    expect(() =>
      assertSafeSyncUpstreamUrl("http://192.168.1.50:4020"),
    ).toThrow();

    process.env["BOTCAMP_SYNC_ALLOW_PRIVATE_NET"] = "true";
    expect(assertSafeSyncUpstreamUrl("http://100.64.1.5:4020")).toBe(
      "http://100.64.1.5:4020",
    );
    expect(assertSafeSyncUpstreamUrl("http://192.168.1.50:4020")).toBe(
      "http://192.168.1.50:4020",
    );
    expect(assertSafeSyncUpstreamUrl("http://10.0.0.12:4020")).toBe(
      "http://10.0.0.12:4020",
    );
    expect(assertSafeSyncUpstreamUrl("http://[fd7a:115c:a1e0::1]:4020")).toBe(
      "http://[fd7a:115c:a1e0::1]:4020",
    );
    // Cloud metadata endpoints and plain-HTTP public hosts MUST REMAIN BLOCKED even when BOTCAMP_SYNC_ALLOW_PRIVATE_NET=true!
    for (const stillBlocked of [
      "http://169.254.169.254/latest/meta-data",
      "http://100.100.100.200/latest/meta-data",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://public.botcamp.example",
    ]) {
      expect(
        () => assertSafeSyncUpstreamUrl(stillBlocked),
        `Expected ${stillBlocked} to remain blocked`,
      ).toThrow();
    }
  });

  it("v1.2 fix #6: hardens scripts/install-cloud-or-cli.sh with atomic staging swap, option validation, CRLF .env guard, and consistent cloud --dir staging", () => {
    const installScript = path.join(
      REPO_ROOT,
      "scripts",
      "install-cloud-or-cli.sh",
    );

    // 1. Reject missing option values starting with `--`
    const missingVal = spawnSync(
      "bash",
      [installScript, "--mode", "--dir", "/tmp/ignored"],
      { encoding: "utf8" },
    );
    expect(missingVal.status).not.toBe(0);
    expect(missingVal.stderr).toContain("requires a non-empty value");

    // 2. Reject CR/LF injection in `.env` values
    const crlfAttempt = spawnSync(
      "bash",
      [
        installScript,
        "--mode",
        "cloud",
        "--dry-run",
        "--domain",
        "cloud.example.com\nBOTCAMP_CORS_ORIGINS=*",
      ],
      { encoding: "utf8" },
    );
    expect(crlfAttempt.status).not.toBe(0);
    expect(crlfAttempt.stderr).toContain("CR or LF");

    // 3. `--mode cloud --dir <dir> --dry-run` copies BOTH docker-compose.cloud.yml & Caddyfile + .env into <dir>
    const cloudStageDir = makeTempDir("botcamp-v12-cloud-stage-");
    const cloudDryRun = spawnSync(
      "bash",
      [
        installScript,
        "--mode",
        "cloud",
        "--dry-run",
        "--dir",
        cloudStageDir,
        "--domain",
        "sync.example.com",
        "--email",
        "ops@example.com",
      ],
      { encoding: "utf8" },
    );
    expect(cloudDryRun.status, cloudDryRun.stderr).toBe(0);
    expect(fs.existsSync(path.join(cloudStageDir, ".env"))).toBe(true);
    expect(fs.existsSync(path.join(cloudStageDir, "Caddyfile"))).toBe(true);
    expect(
      fs.existsSync(path.join(cloudStageDir, "docker-compose.cloud.yml")),
    ).toBe(true);
    const stagedEnv = fs.readFileSync(path.join(cloudStageDir, ".env"), "utf8");
    expect(stagedEnv).toContain("BOTCAMP_DOMAIN=sync.example.com");
    expect(stagedEnv).toContain("CADDY_EMAIL=ops@example.com");

    // 4. `--mode cli` NEVER destroys existing $INSTALL_DIR on a corrupt/invalid tarball, and swaps atomically on a valid tarball!
    const cliWorkDir = makeTempDir("botcamp-v12-cli-install-");
    const installDir = path.join(cliWorkDir, "runtime");
    const binDir = path.join(cliWorkDir, "bin");
    fs.mkdirSync(path.join(installDir, "bin"), { recursive: true });
    fs.writeFileSync(
      path.join(installDir, "bin", "botcamp"),
      "#!/usr/bin/env bash\necho 'botcamp 1.1.0-existing'\n",
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(installDir, "SENTINEL.txt"), "keep-me-safe");

    // 4a. Broken tarball missing `bin/botcamp` -> fails AND preserves existing runtime!
    const badPkgSrc = path.join(cliWorkDir, "bad-pkg");
    fs.mkdirSync(path.join(badPkgSrc, "BotCamp-bad"), { recursive: true });
    fs.writeFileSync(
      path.join(badPkgSrc, "BotCamp-bad", "README.txt"),
      "missing bin/botcamp",
    );
    const badTarball = path.join(cliWorkDir, "BotCamp-bad.tar.gz");
    expect(
      spawnSync("tar", ["-czf", badTarball, "-C", badPkgSrc, "BotCamp-bad"])
        .status,
    ).toBe(0);

    const badInstall = spawnSync(
      "bash",
      [
        installScript,
        "--mode",
        "cli",
        "--tarball",
        badTarball,
        "--install-dir",
        installDir,
        "--bin-dir",
        binDir,
      ],
      { encoding: "utf8" },
    );
    expect(badInstall.status).not.toBe(0);
    expect(fs.readFileSync(path.join(installDir, "SENTINEL.txt"), "utf8")).toBe(
      "keep-me-safe",
    );

    // 4b. Valid tarball whose `bin/botcamp --version` succeeds -> atomically replaces $INSTALL_DIR!
    const goodPkgSrc = path.join(cliWorkDir, "good-pkg");
    fs.mkdirSync(path.join(goodPkgSrc, "BotCamp-1.2.0", "bin"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(goodPkgSrc, "BotCamp-1.2.0", "bin", "botcamp"),
      "#!/usr/bin/env bash\nif [[ \"${1-}\" == \"--version\" ]]; then echo '1.2.0'; exit 0; fi\nexit 1\n",
      { mode: 0o755 },
    );
    const goodTarball = path.join(cliWorkDir, "BotCamp-1.2.0.tar.gz");
    expect(
      spawnSync("tar", ["-czf", goodTarball, "-C", goodPkgSrc, "BotCamp-1.2.0"])
        .status,
    ).toBe(0);

    const goodInstall = spawnSync(
      "bash",
      [
        installScript,
        "--mode",
        "cli",
        "--tarball",
        goodTarball,
        "--install-dir",
        installDir,
        "--bin-dir",
        binDir,
      ],
      { encoding: "utf8" },
    );
    expect(goodInstall.status, goodInstall.stderr).toBe(0);
    expect(fs.existsSync(path.join(installDir, "SENTINEL.txt"))).toBe(false);
    const verCheck = spawnSync(path.join(binDir, "botcamp"), ["--version"], {
      encoding: "utf8",
    });
    expect(verCheck.status).toBe(0);
    expect(verCheck.stdout.trim()).toBe("1.2.0");
  });

  it("v1.3 R2-01/R2-04/R2-10/R2-14: syncs >30 revision_history snapshots, last_annotations, explicit selected_variant_id: null, deduplicates mismatched art.revision, and respects explicit artifacts: [] clear", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    const localAlice = desktopGateway.platformStore.resolveActorByHandle("alice");
    expect(localAlice).toBeTruthy();
    if (!localAlice) throw new Error("Expected local alice");

    const botRes = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "r2_hist_bot",
        display_name: "历史版本架构师",
        bio: "多版本迭代专家",
        bot_engine: "builtin",
      }),
    });
    expect(botRes.status).toBe(201);
    const localBot =
      desktopGateway.platformStore.resolveActorByHandle("r2_hist_bot");
    if (!localBot) throw new Error("Expected local r2_hist_bot");

    const taskId = "wt_r2_full_history_35";
    const baseMs = Date.now() - 120_000;
    const revHistory35 = Array.from({ length: 35 }, (_, idx) => {
      const rev = idx + 1;
      const ts = new Date(baseMs + rev * 1000).toISOString();
      return {
        revision: rev,
        summary: `Revision v${String(rev)} summary`,
        byline: `Editor ${String(rev)}`,
        ...(rev === 6 ? {source_revision: 3} : {}),
        artifacts: [
          {
            filename: "spec.md",
            language: "markdown",
            content: `# Spec v${String(rev)}\n`,
            unified_diff: null,
            summary: `Spec snapshot v${String(rev)}`,
            revision: rev,
          },
        ],
        updated_at: ts,
      };
    });
    const lastAnnotations = [
      {
        annotation_id: "ann_r2_1",
        artifact_filename: "spec.md",
        anchor_kind: "text_quote",
        excerpt: "# Spec v35",
        instruction: "补充并发冲突收敛章节",
      },
      {
        annotation_id: "ann_r2_2",
        artifact_filename: "spec.md",
        anchor_kind: "line_range",
        line_start: 1,
        line_end: 2,
        excerpt: "Spec",
        instruction: "保留中英文术语一致",
      },
    ];

    desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: taskId,
      threadId: null,
      title: "35版本历史与批注同步任务",
      goal: "验证完整 revision_history 与 last_annotations 同步",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: localBot.actor_id,
      status: "delivered",
      revision: 35,
      summary: "Revision v35 summary",
      collabExecutionMode: "compare_two",
      artifacts: [
        {
          filename: "spec.md",
          language: "markdown",
          content: "# Spec v35\n",
          summary: "Spec snapshot v35",
          revision: 35,
        },
      ],
      variantCandidates: [
        {
          variant_id: "var_1",
          label: "方案一",
          author_bot_handle: "r2_hist_bot",
          author_display_name: "历史版本架构师",
          summary: "方案一摘要",
          filename: "spec.md",
          language: "markdown",
          content: "# Variant 1\n",
        },
        {
          variant_id: "var_2",
          label: "方案二",
          author_bot_handle: "r2_hist_bot",
          author_display_name: "历史版本架构师",
          summary: "方案二摘要",
          filename: "spec.md",
          language: "markdown",
          content: "# Variant 2\n",
        },
      ],
      selectedVariantId: null,
    });

    // Inject full 35-item revision_history + last_annotations_json on Desktop
    const desktopDb = (
      desktopGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            run: (...args: unknown[]) => void;
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
            all: (...args: unknown[]) => Record<string, unknown>[];
          };
        };
      }
    ).db;
    const rawDesktopMeta = desktopDb
      .prepare("SELECT deliverable_meta_json FROM workspace_tasks WHERE task_id = ?")
      .get(taskId)?.["deliverable_meta_json"] as string;
    const parsedDesktopMeta = JSON.parse(rawDesktopMeta) as Record<string, unknown>;
    parsedDesktopMeta["revision_history"] = revHistory35;
    parsedDesktopMeta["selected_variant_id"] = null;
    desktopDb
      .prepare(
        "UPDATE workspace_tasks SET deliverable_meta_json = ?, last_annotations_json = ? WHERE task_id = ?",
      )
      .run(
        JSON.stringify(parsedDesktopMeta),
        JSON.stringify(lastAnnotations),
        taskId,
      );

    // Also create a legacy task WITHOUT revision_history in deliverable_meta_json, only multi-revision rows in workspace_artifacts
    const legacyTaskId = "wt_r2_legacy_grouped";
    desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: legacyTaskId,
      threadId: null,
      title: "历史表分组回退任务",
      goal: "验证缺失 revision_history 时按 workspace_artifacts.revision 分组导出",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: localBot.actor_id,
      status: "delivered",
      revision: 3,
      summary: "Legacy v3",
      artifacts: [
        {
          filename: "legacy.md",
          language: "markdown",
          content: "v3 content",
          summary: "v3",
          revision: 3,
        },
      ],
    });
    for (const oldRev of [1, 2]) {
      desktopDb
        .prepare(
          `INSERT INTO workspace_artifacts (
             artifact_id, task_id, revision, filename, language, content, unified_diff,
             summary, change_kind, base_sha256, next_sha256, base_content, created_at
           ) VALUES (?, ?, ?, 'legacy.md', 'markdown', ?, NULL, ?, NULL, NULL, NULL, NULL, ?)`,
        )
        .run(
          `art_legacy_rev_${String(oldRev)}`,
          legacyTaskId,
          oldRev,
          `v${String(oldRev)} content`,
          `v${String(oldRev)}`,
          new Date(baseMs + oldRev * 1000).toISOString(),
        );
    }

    // Replicate Desktop -> Cloud
    const repRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repRes.status).toBe(200);

    // Pull from Cloud and verify full 35-item revision_history (NOT truncated at 30!),
    // last_annotations, explicit selected_variant_id: null, and legacy grouped history!
    const cloudPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;

    const syncedFullTask = cloudPull.bundle.tasks.find(
      (t) => t.task_id === taskId,
    );
    expect(syncedFullTask).toBeDefined();
    expect(syncedFullTask?.revision_history).toHaveLength(35);
    expect(syncedFullTask?.revision_history?.[0]?.revision).toBe(1);
    expect(syncedFullTask?.revision_history?.[34]?.revision).toBe(35);
    expect(syncedFullTask?.revision_history?.[2]?.byline).toBe("Editor 3");
    expect(syncedFullTask?.revision_history?.[5]?.source_revision).toBe(3);
    expect(syncedFullTask?.last_annotations).toHaveLength(2);
    expect(syncedFullTask?.selected_variant_id).toBeNull();
    expect(syncedFullTask?.variant_candidates).toHaveLength(2);

    const syncedLegacyTask = cloudPull.bundle.tasks.find(
      (t) => t.task_id === legacyTaskId,
    );
    expect(syncedLegacyTask?.revision_history?.map((s) => s.revision)).toEqual([
      1, 2, 3,
    ]);

    // Verify Cloud DB deliverable_meta_json explicitly stores `selected_variant_id: null` (key present!)
    // and workspace_tasks.last_annotations_json & Cloud WorkspaceTaskView preserve annotations & null selection!
    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
            all: (...args: unknown[]) => Record<string, unknown>[];
          };
        };
      }
    ).db;
    const cloudRawMeta = JSON.parse(
      cloudDb
        .prepare("SELECT deliverable_meta_json FROM workspace_tasks WHERE task_id = ?")
        .get(taskId)?.["deliverable_meta_json"] as string,
    ) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(cloudRawMeta, "selected_variant_id")).toBe(
      true,
    );
    expect(cloudRawMeta["selected_variant_id"]).toBeNull();
    expect(Array.isArray(cloudRawMeta["last_annotations"])).toBe(true);
    expect(cloudRawMeta["last_annotations"]).toHaveLength(2);

    const cloudTaskView = cloudGateway.platformStore.getWorkspaceTask(taskId);
    expect(cloudTaskView.revision_history).toHaveLength(35);
    expect(cloudTaskView.revision_history?.[2]?.byline).toBe("Editor 3");
    expect(cloudTaskView.revision_history?.[5]?.source_revision).toBe(3);
    expect(cloudTaskView.last_annotations).toHaveLength(2);
    expect(cloudTaskView.selected_variant_id).toBeNull();

    // Verify artifact deduplication when pushing `task.revision = 5` carrying `art.revision = 4` repeatedly!
    const dedupTaskId = "wt_r2_art_dedup";
    const tDedup1 = new Date(Date.now() - 8000).toISOString();
    const tDedup2 = new Date(Date.now() - 6000).toISOString();
    const tClear = new Date(Date.now() - 4000).toISOString();

    for (const [idx, ts] of [
      [1, tDedup1],
      [2, tDedup2],
    ] as const) {
      const pushDedupRes = await testFetch(
        `${cloudBaseUrl}/v1/platform/sync/push`,
        {
          method: "POST",
          headers: cloudHeaders,
          body: JSON.stringify({
            client_device_id: "dev_r2_dedup",
            idempotency_key: `idem_r2_dedup_${String(idx)}`,
            bundle: {
              preferences: null,
              saved_notes: [],
              custom_bots: [],
              tasks: [
                {
                  task_id: dedupTaskId,
                  title: "Artifact Dedup Task",
                  goal: "No duplicate rows when task.revision=5 carries art.revision=4",
                  status: "delivered",
                  revision: 5,
                  summary: `Push #${String(idx)}`,
                  artifacts: [
                    {
                      filename: "design.md",
                      language: "markdown",
                      content: `# Design v4 pass ${String(idx)}`,
                      unified_diff: null,
                      summary: "v4 artifact",
                      revision: 4,
                    },
                    {
                      filename: "design.md",
                      language: "markdown",
                      content: `# Design v4 pass ${String(idx)} final`,
                      unified_diff: null,
                      summary: "v4 artifact deduped",
                      revision: 4,
                    },
                  ],
                  updated_at: ts,
                },
              ],
              circles: [],
              read_cursors: [],
            },
          }),
        },
      );
      expect(pushDedupRes.status).toBe(200);
    }

    const rev4ArtRows = cloudDb
      .prepare(
        "SELECT filename, content, revision FROM workspace_artifacts WHERE task_id = ? AND revision = 4",
      )
      .all(dedupTaskId);
    expect(rev4ArtRows).toHaveLength(1);
    expect(rev4ArtRows[0]?.["content"]).toBe("# Design v4 pass 2 final");

    // Now push `task.revision = 6` with explicit `artifacts: []` -> MUST delete rev 6 artifacts
    // and record empty-artifacts marker so subsequent export returns `artifacts: []` (NOT rev 4)!
    const clearArtsRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_r2_dedup",
          idempotency_key: "idem_r2_clear_artifacts_rev6",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [
              {
                task_id: dedupTaskId,
                title: "Artifact Dedup Task",
                goal: "Explicitly cleared current revision artifacts",
                status: "delivered",
                revision: 6,
                summary: "Cleared current artifacts at rev 6",
                artifacts: [],
                updated_at: tClear,
              },
            ],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(clearArtsRes.status).toBe(200);

    const pullAfterClear = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const exportedClearedTask = pullAfterClear.bundle.tasks.find(
      (t) => t.task_id === dedupTaskId,
    );
    expect(exportedClearedTask?.revision).toBe(6);
    expect(exportedClearedTask?.artifacts).toEqual([]);
  });

  it("v1.3 R2-02: resolves equal (revision, updated_at) task conflicts with a deterministic hash tie-breaker independent of push order", async () => {
    const sharedTs = new Date(Date.now() - 10_000).toISOString();
    const taskA = {
      task_id: "wt_r2_tie_breaker",
      title: "Tie-Breaker Convergence Task",
      goal: "Converge identically regardless of A->B vs B->A push order",
      status: "delivered" as const,
      revision: 2,
      summary: "Peer A competing summary at identical timestamp",
      assigned_bot_handle: null,
      collab_execution_mode: "single" as const,
      artifacts: [
        {
          filename: "report.md",
          language: "markdown",
          content: "# Report from Peer A\n",
          unified_diff: null,
          summary: "Peer A artifact",
          revision: 2,
        },
      ],
      variant_candidates: [],
      selected_variant_id: null,
      created_at: sharedTs,
      updated_at: sharedTs,
    };
    const taskB = {
      ...taskA,
      summary: "Peer B competing summary at identical timestamp",
      artifacts: [
        {
          filename: "report.md",
          language: "markdown",
          content: "# Report from Peer B\n",
          unified_diff: null,
          summary: "Peer B artifact",
          revision: 2,
        },
      ],
    };

    const runOrder = async (order: "AB" | "BA") => {
      const pair = await spinUpCloudAndDesktopPair();
      const first = order === "AB" ? taskA : taskB;
      const second = order === "AB" ? taskB : taskA;

      const push1 = await pair.testFetch(
        `${pair.cloudBaseUrl}/v1/platform/sync/push`,
        {
          method: "POST",
          headers: pair.cloudHeaders,
          body: JSON.stringify({
            client_device_id: `dev_${order}_1`,
            idempotency_key: `idem_${order}_1`,
            bundle: {
              preferences: null,
              saved_notes: [],
              custom_bots: [],
              tasks: [first],
              circles: [],
              read_cursors: [],
            },
          }),
        },
      );
      expect(push1.status).toBe(200);

      const push2 = await pair.testFetch(
        `${pair.cloudBaseUrl}/v1/platform/sync/push`,
        {
          method: "POST",
          headers: pair.cloudHeaders,
          body: JSON.stringify({
            client_device_id: `dev_${order}_2`,
            idempotency_key: `idem_${order}_2`,
            bundle: {
              preferences: null,
              saved_notes: [],
              custom_bots: [],
              tasks: [second],
              circles: [],
              read_cursors: [],
            },
          }),
        },
      );
      expect(push2.status).toBe(200);

      const pull = (await (
        await pair.testFetch(
          `${pair.cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`,
          { headers: pair.cloudHeaders },
        )
      ).json()) as SyncPullResponse;
      const winner = pull.bundle.tasks.find(
        (t) => t.task_id === "wt_r2_tie_breaker",
      );
      expect(winner).toBeDefined();

      // Re-pushing winner must be a strict 0-op
      const replay = await pair.testFetch(
        `${pair.cloudBaseUrl}/v1/platform/sync/push`,
        {
          method: "POST",
          headers: pair.cloudHeaders,
          body: JSON.stringify({
            client_device_id: `dev_${order}_replay`,
            idempotency_key: `idem_${order}_replay`,
            bundle: {
              preferences: null,
              saved_notes: [],
              custom_bots: [],
              tasks: winner ? [winner] : [],
              circles: [],
              read_cursors: [],
            },
          }),
        },
      );
      expect(replay.status).toBe(200);
      expect(((await replay.json()) as SyncPushResponse).applied_count).toBe(0);

      return {
        summary: winner?.summary,
        content: winner?.artifacts[0]?.content,
      };
    };

    const resultAB = await runOrder("AB");
    const resultBA = await runOrder("BA");
    expect(resultAB).toEqual(resultBA);
    expect([taskA.summary, taskB.summary]).toContain(resultAB.summary);
  });

  it("v1.3 R2-03: propagates workspace_task deletion tombstones via AFTER DELETE trigger, blocks pre-delete resurrection, and deletes bot tasks cleanly on custom_bot delete", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    const localAlice = desktopGateway.platformStore.resolveActorByHandle("alice");
    if (!localAlice) throw new Error("Expected local alice");

    for (const handle of ["r2_keep_bot", "r2_delete_bot", "r2_direct_del_bot"]) {
      const res = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          handle,
          display_name: `Bot ${handle}`,
          bot_engine: "builtin",
        }),
      });
      expect(res.status).toBe(201);
    }

    const keepBot = desktopGateway.platformStore.resolveActorByHandle("r2_keep_bot");
    const deleteBot = desktopGateway.platformStore.resolveActorByHandle("r2_delete_bot");
    const directDelBot = desktopGateway.platformStore.resolveActorByHandle("r2_direct_del_bot");
    if (!keepBot || !deleteBot || !directDelBot) {
      throw new Error("Expected test bots");
    }

    // Create 3 tasks: one standalone task to delete directly, two assigned to bots that will be deleted
    desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: "wt_r2_standalone_del",
      threadId: null,
      title: "Standalone Task To Delete",
      goal: "Verify workspace_task deletion tombstone propagation",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: keepBot.actor_id,
      status: "delivered",
      revision: 1,
      summary: "Delivered v1",
      artifacts: [
        {
          filename: "temp.md",
          language: "markdown",
          content: "to be deleted",
          summary: "temp",
        },
      ],
    });
    desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: "wt_r2_bot_deleted_task",
      threadId: null,
      title: "Bot Owned Task",
      goal: "Deleted cleanly when bot is deleted",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: deleteBot.actor_id,
      status: "delivered",
      revision: 1,
      summary: "Bot task",
      artifacts: [
        {
          filename: "bot-out.md",
          language: "markdown",
          content: "bot output",
          summary: "bot out",
        },
      ],
    });
    desktopGateway.platformStore.createWorkspaceTask({
      explicitTaskId: "wt_r2_direct_bot_tomb_task",
      threadId: null,
      title: "Direct Bot Tombstone Task",
      goal: "Must be deleted on Cloud when custom_bot tombstone arrives directly (never reassigned to human!)",
      requestedByActorId: localAlice.actor_id,
      assignedBotActorId: directDelBot.actor_id,
      status: "delivered",
      revision: 1,
      summary: "Direct bot task",
      artifacts: [],
    });

    // Replicate initial state Desktop -> Cloud
    const rep1 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1.status).toBe(200);

    // Snapshot pre-delete task from Cloud for non-resurrection test
    const preDelPull = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const staleStandaloneTask = preDelPull.bundle.tasks.find(
      (t) => t.task_id === "wt_r2_standalone_del",
    );
    expect(staleStandaloneTask).toBeDefined();

    // 1. Delete standalone task directly on Desktop -> AFTER DELETE trigger writes workspace_task tombstone!
    await new Promise((r) => setTimeout(r, 15));
    const desktopDb = (
      desktopGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            run: (...args: unknown[]) => void;
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
          };
        };
      }
    ).db;
    desktopDb
      .prepare("DELETE FROM workspace_tasks WHERE task_id = ?")
      .run("wt_r2_standalone_del");

    const tombRow = desktopDb
      .prepare(
        "SELECT entity_kind, entity_key, deleted_at FROM platform_sync_tombstones WHERE actor_id = ? AND entity_kind = 'workspace_task' AND entity_key = ?",
      )
      .get(localAlice.actor_id, "wt_r2_standalone_del");
    expect(tombRow).toBeDefined();
    expect(typeof tombRow?.["deleted_at"]).toBe("string");

    // Desktop pull exposes task tombstone with deleted_at
    const desktopPullTomb = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    const emittedTaskTomb = desktopPullTomb.bundle.tasks.find(
      (t) => t.task_id === "wt_r2_standalone_del",
    );
    expect(emittedTaskTomb?.deleted_at).toBeTruthy();

    // 2. Delete r2_delete_bot via HTTP DELETE on Desktop -> deletes bot + its task
    const delBotRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/r2_delete_bot`,
      { method: "DELETE", headers: desktopHeaders },
    );
    expect(delBotRes.status).toBe(200);

    // Replicate deletions Desktop -> Cloud
    const repDel = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repDel.status).toBe(200);

    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
          };
        };
      }
    ).db;
    expect(
      cloudDb
        .prepare("SELECT 1 FROM workspace_tasks WHERE task_id = ?")
        .get("wt_r2_standalone_del"),
    ).toBeUndefined();
    expect(
      cloudDb
        .prepare("SELECT 1 FROM workspace_artifacts WHERE task_id = ?")
        .get("wt_r2_standalone_del"),
    ).toBeUndefined();
    expect(
      cloudDb
        .prepare("SELECT 1 FROM workspace_tasks WHERE task_id = ?")
        .get("wt_r2_bot_deleted_task"),
    ).toBeUndefined();
    expect(
      cloudGateway.platformStore.resolveActorByHandle("r2_delete_bot"),
    ).toBeNull();

    // 3. Stale pre-delete task push MUST NOT resurrect deleted task!
    const staleTaskPush = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "stale_task_device",
          idempotency_key: "idem_stale_task_resurrect",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: staleStandaloneTask ? [staleStandaloneTask] : [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(staleTaskPush.status).toBe(200);
    expect(((await staleTaskPush.json()) as SyncPushResponse).applied_count).toBe(
      0,
    );
    expect(
      cloudDb
        .prepare("SELECT 1 FROM workspace_tasks WHERE task_id = ?")
        .get("wt_r2_standalone_del"),
    ).toBeUndefined();

    // 4. Direct custom_bot tombstone push (without task tombstone) MUST delete the bot's tasks
    //    via deleteCustomBotActorSafely instead of setting assigned_bot_actor_id = ownerActorId!
    await new Promise((r) => setTimeout(r, 15));
    const directBotTombTs = new Date().toISOString();
    const directBotTombPush = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_bot_tomb_only",
          idempotency_key: "idem_direct_bot_tomb_deletes_tasks",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [
              {
                handle: "r2_direct_del_bot",
                display_name: "Bot r2_direct_del_bot",
                bio: "",
                role_title: "",
                avatar_emoji: "🤖",
                avatar_hue: 210,
                system_prompt: "",
                ask_questions: "",
                reject_rules: "",
                memory_rules: [],
                updated_at: directBotTombTs,
                deleted: true,
                deleted_at: directBotTombTs,
              },
            ],
            tasks: [],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(directBotTombPush.status).toBe(200);
    expect(
      cloudGateway.platformStore.resolveActorByHandle("r2_direct_del_bot"),
    ).toBeNull();
    expect(
      cloudDb
        .prepare("SELECT 1 FROM workspace_tasks WHERE task_id = ?")
        .get("wt_r2_direct_bot_tomb_task"),
    ).toBeUndefined();
  });

  it("v1.3 R2-08: preserves per-rule tombstones so an offline bio edit at T3 > T2 wins bio WITHOUT resurrecting a rule deleted at T2 > T1, while re-adding at T4 > T2 succeeds", async () => {
    const {
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // T1: Create bot + 2 playbook rules on Desktop and replicate to Cloud
    const createBotRes = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "r2_playbook_crdt",
        display_name: "Playbook CRDT Bot",
        bio: "Initial bio T1",
        bot_engine: "builtin",
      }),
    });
    expect(createBotRes.status).toBe(201);

    const rKeepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/r2_playbook_crdt/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "must_ask",
          rule_text: "保留规则：确认交付截止日期",
        }),
      },
    );
    expect(rKeepRes.status).toBe(201);

    const rDelRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/r2_playbook_crdt/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "pitfall_avoid",
          rule_text: "待删规则：禁止无来源引用",
        }),
      },
    );
    expect(rDelRes.status).toBe(201);

    const rep1 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1.status).toBe(200);

    // T2 > T1: Delete `rDel` on Cloud (fires AFTER DELETE trigger into platform_sync_rule_tombstones)
    await new Promise((r) => setTimeout(r, 20));
    const cloudPlaybookBefore = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/bots/r2_playbook_crdt/playbook`,
        { headers: cloudHeaders },
      )
    ).json()) as BotPlaybookView;
    const cloudRuleToDel = cloudPlaybookBefore.memories.find((m) =>
      m.rule_text.includes("待删规则"),
    );
    expect(cloudRuleToDel).toBeDefined();
    if (!cloudRuleToDel) {
      throw new Error("Expected cloudRuleToDel to be defined");
    }

    const cloudDelRuleRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/bots/r2_playbook_crdt/playbook/rules/${cloudRuleToDel.memory_id}`,
      { method: "DELETE", headers: cloudHeaders },
    );
    expect(cloudDelRuleRes.status).toBe(200);

    // Verify Cloud pull exposes `deleted_memory_rules`
    const cloudPullAfterDel = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const cloudBotSnap = cloudPullAfterDel.bundle.custom_bots.find(
      (b) => b.handle === "r2_playbook_crdt",
    );
    expect(
      cloudBotSnap?.deleted_memory_rules?.some((r) =>
        r.rule_text.includes("待删规则"),
      ),
    ).toBe(true);

    // T3 > T2: Offline Desktop (still holding BOTH rules!) edits `bio` to a newer value!
    await new Promise((r) => setTimeout(r, 20));
    const patchBioRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/r2_playbook_crdt`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({ bio: "Offline Desktop bio T3" }),
      },
    );
    expect(patchBioRes.status).toBe(200);

    // Replicate Desktop <-> Cloud:
    // - Desktop pulls Cloud's T2 deletion tombstone while keeping its T3 bio
    // - Desktop pushes its converged T3 bio + T2 rule tombstone back to Cloud
    const rep2 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep2.status).toBe(200);

    // Verify BOTH Desktop and Cloud have `bio === "Offline Desktop bio T3"` AND ONLY 1 rule (NO resurrection!)
    for (const [baseUrl, hdrs] of [
      [desktopBaseUrl, desktopHeaders],
      [cloudBaseUrl, cloudHeaders],
    ] as const) {
      const bots = (
        (await (
          await testFetch(`${baseUrl}/v1/platform/bots`, { headers: hdrs })
        ).json()) as { readonly items: readonly PublicActorView[] }
      ).items;
      const bot = bots.find((b) => b.handle === "r2_playbook_crdt");
      expect(bot?.bio).toBe("Offline Desktop bio T3");

      const pb = (await (
        await testFetch(
          `${baseUrl}/v1/platform/bots/r2_playbook_crdt/playbook`,
          { headers: hdrs },
        )
      ).json()) as BotPlaybookView;
      expect(pb.memories).toHaveLength(1);
      expect(pb.memories[0]?.rule_text).toBe("保留规则：确认交付截止日期");
    }

    // T4 > T3 > T2: Re-adding the previously deleted rule MUST succeed and sync to BOTH peers!
    await new Promise((r) => setTimeout(r, 20));
    const reAddRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/r2_playbook_crdt/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "pitfall_avoid",
          rule_text: "待删规则：禁止无来源引用",
        }),
      },
    );
    expect(reAddRes.status).toBe(201);

    const rep3 = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep3.status).toBe(200);

    const cloudPbAfterReAdd = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/bots/r2_playbook_crdt/playbook`,
        { headers: cloudHeaders },
      )
    ).json()) as BotPlaybookView;
    expect(cloudPbAfterReAdd.memories).toHaveLength(2);
    expect(
      cloudPbAfterReAdd.memories.some((m) => m.rule_text.includes("待删规则")),
    ).toBe(true);
  });

  it("v1.3 R2-12: syncs content-addressed binary uploads (SHA-256 & 2 MiB verified, atomic blob write, safe thread_id mapping) and hydrates bookmarked own posts immediately", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Upload a real binary payload on Desktop attached to Desktop's Saved Messages thread
    const desktopSaved = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const rawBinaryBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
      0xde, 0xad, 0xbe, 0xef, 0x42, 0x4f, 0x54, 0x43, 0x41, 0x4d, 0x50,
    ]);
    const expectedSha = createHash("sha256").update(rawBinaryBytes).digest("hex");

    const uploadRes = await testFetch(`${desktopBaseUrl}/v1/platform/uploads`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        filename: "diagram-v13.png",
        mime_type: "image/png",
        content_base64: rawBinaryBytes.toString("base64"),
        thread_id: desktopSaved.thread_id,
      }),
    });
    expect(uploadRes.status).toBe(201);
    const createdUpload = (
      (await uploadRes.json()) as {
        readonly upload: {
          readonly upload_id: string;
          readonly sha256: string;
        };
      }
    ).upload;
    expect(createdUpload.sha256).toBe(expectedSha);

    // 2. Create a social post on Desktop authored by `alice` and bookmark it!
    const postRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/social/posts`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          title: "多端收藏同步测试帖",
          body: "验证书签帖子在 Peer B 上立即可读，不再滞留 deferred bookmarks。",
          tags: ["CloudSync", "v13"],
        }),
      },
    );
    expect(postRes.status).toBe(201);
    const createdPost = (
      (await postRes.json()) as {
        readonly post: { readonly post_id: string };
      }
    ).post;

    const bmRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/social/posts/${createdPost.post_id}/bookmark`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(bmRes.status).toBe(200);

    // 3. Replicate Desktop -> Cloud
    const repRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repRes.status).toBe(200);

    // 3a. Verify binary upload arrived on Cloud, blob exists on disk, thread_id safely mapped to NULL,
    //     and GET /v1/platform/uploads/:id/raw serves exact byte-for-byte binary content!
    const cloudUploadRawRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/uploads/${createdUpload.upload_id}/raw`,
      { headers: cloudHeaders },
    );
    expect(cloudUploadRawRes.status).toBe(200);
    const fetchedBytes = Buffer.from(await cloudUploadRawRes.arrayBuffer());
    expect(fetchedBytes.equals(rawBinaryBytes)).toBe(true);

    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
          };
        };
        readonly blobStoreDir: string | null;
      }
    );
    const cloudUploadRow = cloudDb.db
      .prepare(
        "SELECT thread_id, storage_mode, blob_relpath, sha256 FROM platform_uploads WHERE upload_id = ?",
      )
      .get(createdUpload.upload_id);
    expect(cloudUploadRow?.["thread_id"]).toBeNull();
    expect(cloudUploadRow?.["storage_mode"]).toBe("fs_sha256");
    expect(cloudUploadRow?.["sha256"]).toBe(expectedSha);
    expect(cloudDb.blobStoreDir).toBeTruthy();
    if (!cloudDb.blobStoreDir) {
      throw new Error("Expected cloud blobStoreDir");
    }
    const expectedBlobAbs = path.join(
      cloudDb.blobStoreDir,
      "sha256",
      expectedSha.slice(0, 2),
      expectedSha.slice(2, 4),
      `${expectedSha}.blob`,
    );
    expect(fs.existsSync(expectedBlobAbs)).toBe(true);

    // 3b. Verify bookmarked own post materialized IMMEDIATELY on Cloud (0 deferred bookmarks!)
    const cloudDeferredCount = cloudDb.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM platform_sync_deferred_bookmarks WHERE post_id = ?",
      )
      .get(createdPost.post_id);
    expect(cloudDeferredCount?.["cnt"]).toBe(0);

    const cloudBookmarkedPostsRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/social/feed?bookmarked=true`,
      { headers: cloudHeaders },
    );
    expect(cloudBookmarkedPostsRes.status).toBe(200);
    const cloudBookmarkedPosts = (
      (await cloudBookmarkedPostsRes.json()) as {
        readonly items: readonly {
          readonly post_id: string;
          readonly title: string;
          readonly bookmarked_by_me: boolean;
        }[];
      }
    ).items;
    const hydratedPost = cloudBookmarkedPosts.find(
      (p) => p.post_id === createdPost.post_id,
    );
    expect(hydratedPost).toBeDefined();
    expect(hydratedPost?.title).toBe("多端收藏同步测试帖");
    expect(hydratedPost?.bookmarked_by_me).toBe(true);

    // 3c. Idempotent re-sync produces 0 pulled & 0 pushed
    const repAgainRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repAgainRes.status).toBe(200);
    const repAgain = (await repAgainRes.json()) as SyncReplicateResult;
    expect(repAgain.pulled_items).toBe(0);
    expect(repAgain.pushed_items).toBe(0);

    // 4. Reject tampered SHA-256 and oversized (> 2 MiB) uploads with 400 VALIDATION_FAILED
    const badShaRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_tamper_test",
          idempotency_key: "idem_bad_sha",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
            uploads: [
              {
                upload_id: "upl_tampered_01",
                filename: "bad.bin",
                mime_type: "application/octet-stream",
                byte_size: rawBinaryBytes.byteLength,
                sha256: "0".repeat(64),
                content_base64: rawBinaryBytes.toString("base64"),
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
      },
    );
    expect(badShaRes.status).toBe(400);

    const oversizedRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_tamper_test",
          idempotency_key: "idem_oversized_upload",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
            uploads: [
              {
                upload_id: "upl_too_big_01",
                filename: "huge.bin",
                mime_type: "application/octet-stream",
                byte_size: 2 * 1024 * 1024 + 1,
                sha256: "a".repeat(64),
                content_base64: Buffer.from("tiny").toString("base64"),
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
      },
    );
    expect(oversizedRes.status).toBe(400);

    // 5. Missing on-disk blob on Desktop is skipped gracefully during pull (never crashes)
    const desktopBlobDir = (
      desktopGateway.platformStore as unknown as {
        readonly blobStoreDir: string | null;
      }
    ).blobStoreDir;
    if (desktopBlobDir) {
      const desktopBlobAbs = path.join(
        desktopBlobDir,
        "sha256",
        expectedSha.slice(0, 2),
        expectedSha.slice(2, 4),
        `${expectedSha}.blob`,
      );
      if (fs.existsSync(desktopBlobAbs)) {
        fs.unlinkSync(desktopBlobAbs);
      }
      const pullAfterMissingBlob = (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
          headers: desktopHeaders,
        })
      ).json()) as SyncPullResponse;
      expect(
        pullAfterMissingBlob.bundle.uploads?.some(
          (u) => u.upload_id === createdUpload.upload_id,
        ),
      ).toBe(false);
    }
  });

  it("v1.3 R2-11: records clear 401 re-auth last_error on remote DB reset and resets cursors on re-bind so full state re-replicates cleanly", async () => {
    const {
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    // 1. Create a Desktop note & replicate to Cloud #1
    const desktopSaved = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const note1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          body: "Local note before Cloud DB wipe & 401 re-auth",
        }),
      },
    );
    expect(note1Res.status).toBe(201);

    const rep1Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep1Res.status).toBe(200);
    const rep1 = (await rep1Res.json()) as SyncReplicateResult;
    expect(rep1.status.upstream.last_pulled_seq).toBeGreaterThan(0);
    expect(rep1.status.upstream.last_pushed_seq).toBeGreaterThan(0);
    expect(rep1.status.upstream.last_error).toBeNull();

    // 2. Replace Cloud #1 with a brand-new Cloud #2 (wiped DB -> old session token returns 401!)
    const cloud2Dir = makeTempDir("botcamp-r2-11-cloud2-");
    const cloud2Gateway = new BotCampApiGateway({
      deploymentMode: "saas",
      platformDbPath: path.join(cloud2Dir, "cloud2.sqlite"),
      autoSeedPlatform: false,
      cleanWorkspaceBootstrap: false,
      allowDevImpersonation: false,
      defaultBrowserPrincipalId: null,
    });
    activeGateways.push(cloud2Gateway);
    const cloud2Server = cloud2Gateway.createNodeHttpServer();
    activeServers.push(cloud2Server);

    (
      desktopGateway.platformStore.cloudSync as unknown as {
        fetchImpl: typeof fetch;
      }
    ).fetchImpl = (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return invokeNodeHttpServerAsFetch(cloud2Server, new URL(urlStr), init);
    };

    // Replicating with the invalidated token MUST fail with 401 and persist clear Chinese re-auth last_error!
    const failedRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(failedRepRes.status).toBe(401);

    const statusAfter401 = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    expect(statusAfter401.upstream.last_error).toBe(
      "远端凭证已失效（可能远端节点已重置），请重新登录绑定",
    );

    // 3. Re-register user on Cloud #2, add a new note on Cloud #2, and re-bind Desktop via PUT /sync/upstream!
    const reg2Res = await invokeNodeHttpServerAsFetch(
      cloud2Server,
      new URL(`${cloudBaseUrl}/v1/platform/auth/register`),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "alice_v11",
          display_name: "Alice Rebuilt Cloud",
          password: "strong-v11-password-2026",
        }),
      },
    );
    expect(reg2Res.status).toBe(201);
    const cloud2Session = (await reg2Res.json()) as AuthSessionResult;
    const cloud2Headers = {
      "content-type": "application/json",
      Authorization: `Bearer ${cloud2Session.session_token}`,
    };
    const cloud2Saved = (
      (await (
        await invokeNodeHttpServerAsFetch(
          cloud2Server,
          new URL(`${cloudBaseUrl}/v1/platform/im/saved`),
          { headers: cloud2Headers },
        )
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloud2NoteRes = await invokeNodeHttpServerAsFetch(
      cloud2Server,
      new URL(
        `${cloudBaseUrl}/v1/platform/im/threads/${cloud2Saved.thread_id}/messages`,
      ),
      {
        method: "POST",
        headers: cloud2Headers,
        body: JSON.stringify({ body: "Cloud #2 note after DB reset" }),
      },
    );
    expect(cloud2NoteRes.status).toBe(201);

    // Re-login/re-bind via configureUpstream -> MUST reset last_pulled_seq = 0, last_pushed_seq = 0, last_error = null!
    const rebindRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/upstream`,
      {
        method: "PUT",
        headers: desktopHeaders,
        body: JSON.stringify({
          upstream_url: cloudBaseUrl,
          remote_handle: "alice_v11",
          password: "strong-v11-password-2026",
          auto_sync: false,
        }),
      },
    );
    expect(rebindRes.status).toBe(200);
    const rebindStatus = (await rebindRes.json()) as SyncStatusView;
    expect(rebindStatus.upstream.last_pulled_seq).toBe(0);
    expect(rebindStatus.upstream.last_pushed_seq).toBe(0);
    expect(rebindStatus.upstream.last_error).toBeNull();
    expect(rebindStatus.upstream.remote_server_instance_id).toBe(
      cloud2Gateway.platformStore.cloudSync.getServerInstanceId(),
    );

    // 4. Replicate again -> full state re-replicates cleanly in BOTH directions!
    const rep2Res = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(rep2Res.status).toBe(200);
    const rep2 = (await rep2Res.json()) as SyncReplicateResult;
    expect(rep2.pulled_items).toBeGreaterThanOrEqual(1);
    expect(rep2.pushed_items).toBeGreaterThanOrEqual(1);
    expect(rep2.status.upstream.last_error).toBeNull();

    const cloud2Msgs = (
      (await (
        await invokeNodeHttpServerAsFetch(
          cloud2Server,
          new URL(
            `${cloudBaseUrl}/v1/platform/im/threads/${cloud2Saved.thread_id}/messages`,
          ),
          { headers: cloud2Headers },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(cloud2Msgs.map((m) => m.body)).toContain(
      "Local note before Cloud DB wipe & 401 re-auth",
    );

    const desktopMsgs = (
      (await (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
          { headers: desktopHeaders },
        )
      ).json()) as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(desktopMsgs.map((m) => m.body)).toContain(
      "Cloud #2 note after DB reset",
    );
  });

  it("Round 6 (r06_a #1-#5 & r06_c #6-#7): same-handle Bot recreate + rule tombstones + clock-skew bump, order-independent Circle membership/roles, and custom steward blacklist sync", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    const desktopDb = (
      desktopGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
            all: (...args: unknown[]) => Record<string, unknown>[];
            run: (...args: unknown[]) => { readonly changes: number };
          };
        };
      }
    ).db;
    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
            all: (...args: unknown[]) => Record<string, unknown>[];
            run: (...args: unknown[]) => { readonly changes: number };
          };
        };
      }
    ).db;

    // 1. Create custom Bot `r6_recreate_bot` with a `must_ask` memory rule and sync to Cloud
    const createBotRes = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "r6_recreate_bot",
        display_name: "Round6 Bot",
        bio: "Original bio",
        role_title: "QA Specialist",
        avatar_emoji: "🧪",
        avatar_hue: 190,
      }),
    });
    expect(createBotRes.status).toBe(201);
    const bot1 = (
      (await createBotRes.json()) as { readonly bot: PublicActorView }
    ).bot;

    const addRuleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/${bot1.handle}/playbook/rules`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          rule_kind: "must_ask",
          rule_text: "旧 Bot 的必填追问规则",
        }),
      },
    );
    expect(addRuleRes.status).toBe(201);

    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/replicate-now`, {
          method: "POST",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);

    // Simulate +30s future clock skew on Desktop's Bot row BEFORE deleting and recreating in same ms!
    const skewedFutureIso = new Date(Date.now() + 30_000).toISOString();
    desktopDb
      .prepare("UPDATE platform_actors SET updated_at = ? WHERE actor_id = ?")
      .run(skewedFutureIso, bot1.actor_id);

    // Delete Bot on Desktop (must record rule tombstones BEFORE parent deletion cascades!)
    const delBotRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots/${bot1.handle}`,
      { method: "DELETE", headers: desktopHeaders },
    );
    expect(delBotRes.status).toBe(200);

    // Recreate Bot with IDENTICAL config and SAME handle BEFORE syncing delete!
    const recreateBotRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/bots`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          handle: "r6_recreate_bot",
          display_name: "Round6 Bot",
          bio: "Original bio",
          role_title: "QA Specialist",
          avatar_emoji: "🧪",
          avatar_hue: 190,
        }),
      },
    );
    expect(recreateBotRes.status).toBe(201);
    const recreatedBotRow = desktopDb
      .prepare("SELECT updated_at FROM platform_actors WHERE handle = ?")
      .get("r6_recreate_bot");
    expect(String(recreatedBotRow?.["updated_at"] ?? "") > skewedFutureIso).toBe(
      true,
    );

    // Sync Desktop -> Cloud: MUST allocate a fresh seq, propagate rule tombstone, and persist newer updated_at on Cloud!
    const repBotRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(repBotRes.status).toBe(200);
    const repBot = (await repBotRes.json()) as SyncReplicateResult;
    expect(repBot.pushed_items).toBeGreaterThanOrEqual(1);

    // Verify Cloud's bot has 0 inherited memory rules AND strictly newer updated_at (> skewedFutureIso)
    const cloudBotPb = (await (
      await testFetch(
        `${cloudBaseUrl}/v1/platform/bots/r6_recreate_bot/playbook`,
        { headers: cloudHeaders },
      )
    ).json()) as BotPlaybookView;
    expect(cloudBotPb.memories).toHaveLength(0);
    const cloudBotRow = cloudDb
      .prepare("SELECT updated_at FROM platform_actors WHERE handle = ?")
      .get("r6_recreate_bot");
    expect(String(cloudBotRow?.["updated_at"] ?? "") > skewedFutureIso).toBe(
      true,
    );

    // A late-arriving older tombstone (at skewedFutureIso + 1ms, strictly older than recreated bot) MUST NOT delete the recreated bot on Cloud!
    const staleTombIso = new Date(
      Date.parse(skewedFutureIso) + 1,
    ).toISOString();
    const lateTombPush = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_late_tomb",
        idempotency_key: "r6_late_bot_tomb_01",
        bundle: {
          preferences: null,
          saved_notes: [],
          custom_bots: [
            {
              handle: "r6_recreate_bot",
              display_name: "Round6 Bot",
              bio: "",
              role_title: "",
              avatar_emoji: "🤖",
              avatar_hue: 210,
              system_prompt: "",
              ask_questions: "",
              reject_rules: "",
              memory_rules: [],
              updated_at: staleTombIso,
              deleted: true,
              deleted_at: staleTombIso,
            },
          ],
          tasks: [],
          circles: [],
          read_cursors: [],
        },
      }),
    });
    expect(lateTombPush.status).toBe(200);
    expect(
      cloudDb
        .prepare("SELECT actor_id FROM platform_actors WHERE handle = ?")
        .get("r6_recreate_bot"),
    ).toBeDefined();

    // 2. Non-founder Circle member sync -> preserves `member` role on Peer B so leaving succeeds (200, not 400!)
    //    AND order-independent membership vs metadata updates + steward custom blacklist sync!
    const bobReg = await testFetch(`${desktopBaseUrl}/v1/platform/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: "bob_founder_r6",
        display_name: "Bob Founder",
        password: "strong-bob-password-2026",
      }),
    });
    expect(bobReg.status).toBe(201);
    const bobSession = (await bobReg.json()) as AuthSessionResult;
    const bobHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${bobSession.session_token}`,
    };

    const bobCircleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: bobHeaders,
        body: JSON.stringify({
          slug: "r6-member-circle",
          title: "Bob 租房互助圈",
          manifesto: "拒绝中介和二房东",
          steward_rules_zh: "拦截中介与托管公寓广告",
          mineral_tone: "celadon",
        }),
      },
    );
    expect(bobCircleRes.status).toBe(201);

    // Alice joins Bob's circle as a regular `member`
    const aliceJoinRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/r6-member-circle/join`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(aliceJoinRes.status).toBe(200);

    // Sync to Cloud -> Cloud materializes the circle with Alice as `member` (NOT `founder`)!
    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/replicate-now`, {
          method: "POST",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);

    // Leaving on Cloud MUST return 200 (not 400 founder error)!
    const cloudLeaveRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/circles/r6-member-circle/leave`,
      { method: "POST", headers: cloudHeaders },
    );
    expect(cloudLeaveRes.status).toBe(200);

    // Order-independence test (r06_a #4):
    // Alice already left on Cloud at T2; now Bob updates the Circle title on Desktop at T3 > T2
    // while Alice's join on Desktop is STILL at T1 < T2!
    const bobRenameRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/r6-member-circle`,
      {
        method: "PATCH",
        headers: bobHeaders,
        body: JSON.stringify({ title: "Bob 租房圈（改名后）" }),
      },
    );
    expect(bobRenameRes.status).toBe(200);

    // Replicate Desktop <-> Cloud: Alice MUST stay LEFT on BOTH peers (title edit MUST NOT resurrect membership!)
    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/replicate-now`, {
          method: "POST",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);
    const desktopJoinedAfter = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/circles`, {
        headers: desktopHeaders,
      })
    ).json()) as { readonly joined: readonly CircleSummaryView[] };
    const cloudJoinedAfter = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
        headers: cloudHeaders,
      })
    ).json()) as { readonly joined: readonly CircleSummaryView[] };
    expect(
      desktopJoinedAfter.joined.some((c) => c.slug === "r6-member-circle"),
    ).toBe(false);
    expect(
      cloudJoinedAfter.joined.some((c) => c.slug === "r6-member-circle"),
    ).toBe(false);

    // Rejoin on Desktop -> fresh seq allocated & propagates to Cloud!
    expect(
      (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/circles/r6-member-circle/join`,
          { method: "POST", headers: desktopHeaders },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/replicate-now`, {
          method: "POST",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);
    const cloudJoinedRejoin = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/circles`, {
        headers: cloudHeaders,
      })
    ).json()) as { readonly joined: readonly CircleSummaryView[] };
    expect(
      cloudJoinedRejoin.joined.some((c) => c.slug === "r6-member-circle"),
    ).toBe(true);

    // 3. Steward custom blacklist sync + recomputing effective blacklist on rule change (r06_c #6 & #7)
    const aliceCircleRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          slug: "r6-steward-blacklist",
          title: "守圈黑名单测试圈",
          manifesto: "测试自定义黑名单与规则同步",
          steward_rules_zh: "严禁中介与二房东广告",
          mineral_tone: "slate",
        }),
      },
    );
    expect(aliceCircleRes.status).toBe(201);
    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/replicate-now`, {
          method: "POST",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);

    // Verify Cloud initially derived "房源充足" from "中介" rule
    const cloudCircleBefore = cloudDb
      .prepare(
        "SELECT steward_blacklist_json, steward_custom_blacklist_json FROM dist_circles WHERE slug = ?",
      )
      .get("r6-steward-blacklist");
    expect(
      JSON.parse(String(cloudCircleBefore?.["steward_blacklist_json"] ?? "[]")),
    ).toContain("房源充足");

    // Update ONLY steward_blacklist + change steward_rules_zh to remove "中介"
    const patchStewardRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/circles/r6-steward-blacklist/steward`,
      {
        method: "PATCH",
        headers: desktopHeaders,
        body: JSON.stringify({
          steward_rules_zh: "保持友善高质量讨论即可",
          steward_blacklist: ["自定义违规词A", "自定义违规词B"],
        }),
      },
    );
    expect(patchStewardRes.status).toBe(200);

    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/sync/replicate-now`, {
          method: "POST",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);

    const cloudCircleAfter = cloudDb
      .prepare(
        "SELECT steward_blacklist_json, steward_custom_blacklist_json FROM dist_circles WHERE slug = ?",
      )
      .get("r6-steward-blacklist");
    const cloudEffectiveBl = JSON.parse(
      String(cloudCircleAfter?.["steward_blacklist_json"] ?? "[]"),
    ) as string[];
    const cloudCustomBl = JSON.parse(
      String(cloudCircleAfter?.["steward_custom_blacklist_json"] ?? "[]"),
    ) as string[];
    expect(cloudCustomBl).toEqual(["自定义违规词A", "自定义违规词B"]);
    expect(cloudEffectiveBl).toContain("自定义违规词A");
    expect(cloudEffectiveBl).toContain("自定义违规词B");
    expect(cloudEffectiveBl).not.toContain("房源充足");
  });

  it("Round 6 (r06_a #6-#11): Saved Notes explicit IDs, unreadable blob cursor hold, UTF-8/413 push splitting, persisted pull watermarks, 200-page continuation, and task snapshot selected_variant_id/[] round-trip", async () => {
    let failSecondPullOnce = false;
    let simulate413Once = false;
    let simulate200PageCap = false;
    let observedPushCallsAfterRetry = 0;
    let countingPostRetryPushes = false;

    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair({
      interceptFetch: (baseFetch) => async (input, init) => {
        const urlStr =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          urlStr.includes("/v1/platform/sync/pull") &&
          failSecondPullOnce &&
          !urlStr.includes("since_seq=0")
        ) {
          failSecondPullOnce = false;
          return new Response(
            JSON.stringify({ error: { message: "transient 503 on page 2" } }),
            {
              status: 503,
              headers: { "content-type": "application/json" },
            },
          );
        }
        if (urlStr.includes("/v1/platform/sync/pull") && simulate200PageCap) {
          const parsedUrl = new URL(urlStr);
          const sinceSeq = Number.parseInt(
            parsedUrl.searchParams.get("since_seq") ?? "0",
            10,
          );
          return new Response(
            JSON.stringify({
              server_instance_id:
                cloudGateway.platformStore.cloudSync.getServerInstanceId(),
              from_seq: sinceSeq,
              latest_seq: sinceSeq + 1,
              has_more: true,
              bundle: {
                preferences: null,
                saved_notes: [],
                bookmarks: [],
                custom_bots: [],
                tasks: [],
                circles: [],
                read_cursors: [],
                uploads: [],
                bookmarked_posts: [],
              },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        if (urlStr.includes("/v1/platform/sync/push")) {
          if (countingPostRetryPushes) {
            observedPushCallsAfterRetry += 1;
          }
          if (simulate413Once) {
            simulate413Once = false;
            return new Response(
              JSON.stringify({
                error: { message: "Payload Too Large (simulated 413)" },
              }),
              {
                status: 413,
                headers: { "content-type": "application/json" },
              },
            );
          }
        }
        return baseFetch(input, init);
      },
    });

    // 1. Saved Notes explicit `client_sync_id` identity (r06_a #6):
    //    Two notes with identical body and identical `created_at` ms MUST NOT merge!
    const sameMs = new Date().toISOString();
    const sameMsPush = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_r6_notes",
        idempotency_key: "r6_same_ms_notes_01",
        bundle: {
          preferences: null,
          saved_notes: [
            {
              client_sync_id: "r6_note_explicit_1",
              content_hash: "",
              body: "同毫秒同正文测试笔记",
              created_at: sameMs,
              updated_at: sameMs,
            },
            {
              client_sync_id: "r6_note_explicit_2",
              content_hash: "",
              body: "同毫秒同正文测试笔记",
              created_at: sameMs,
              updated_at: sameMs,
            },
          ],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
        },
      }),
    });
    expect(sameMsPush.status).toBe(200);
    const sameMsPushBody = (await sameMsPush.json()) as SyncPushResponse;
    expect(sameMsPushBody.applied_count).toBe(2);

    // 2. Task `revision_history` `selected_variant_id: null` / `"vB"` and explicit `variant_candidates: []` (r06_a #11)
    const snapTs = new Date().toISOString();
    const taskSnapPush = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_r6_task",
          idempotency_key: "r6_task_snap_01",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [
              {
                task_id: "tsk_r6_snap_01",
                title: "Snapshot Variant Sync",
                goal: "Verify selected_variant_id and empty variant_candidates",
                status: "delivered",
                revision: 2,
                summary: "rev2",
                artifacts: [
                  {
                    filename: "out.md",
                    language: "markdown",
                    content: "v2 content",
                    unified_diff: null,
                    summary: "v2",
                    revision: 2,
                  },
                ],
                variant_candidates: [],
                selected_variant_id: null,
                revision_history: [
                  {
                    revision: 1,
                    summary: "rev1 explicit null + []",
                    artifacts: [
                      {
                        filename: "out.md",
                        language: "markdown",
                        content: "v1 content",
                        unified_diff: null,
                        summary: "v1",
                        revision: 1,
                      },
                    ],
                    variant_candidates: [],
                    selected_variant_id: null,
                    updated_at: snapTs,
                  },
                  {
                    revision: 2,
                    summary: "rev2 explicit vB",
                    artifacts: [
                      {
                        filename: "out.md",
                        language: "markdown",
                        content: "v2 content",
                        unified_diff: null,
                        summary: "v2",
                        revision: 2,
                      },
                    ],
                    variant_candidates: [
                      {
                        variant_id: "vA",
                        label: "A",
                        author_bot_handle: "guide",
                        author_display_name: "Guide",
                        summary: "A",
                        filename: "out.md",
                        language: "markdown",
                        content: "vA",
                      },
                      {
                        variant_id: "vB",
                        label: "B",
                        author_bot_handle: "guide",
                        author_display_name: "Guide",
                        summary: "B",
                        filename: "out.md",
                        language: "markdown",
                        content: "v2 content",
                      },
                    ],
                    selected_variant_id: "vB",
                    updated_at: snapTs,
                  },
                ],
                updated_at: snapTs,
              },
            ],
            circles: [],
            read_cursors: [],
          },
        }),
      },
    );
    expect(taskSnapPush.status).toBe(200);
    const cloudPullAfterSnap = (await (
      await testFetch(`${cloudBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: cloudHeaders,
      })
    ).json()) as SyncPullResponse;
    const exportedTask = cloudPullAfterSnap.bundle.tasks.find(
      (t) => t.task_id === "tsk_r6_snap_01",
    );
    expect(exportedTask?.revision_history?.[0]?.variant_candidates).toEqual([]);
    expect(exportedTask?.revision_history?.[0]?.selected_variant_id).toBeNull();
    expect(exportedTask?.revision_history?.[1]?.selected_variant_id).toBe("vB");

    // 3. Persisted pulled watermarks across interrupted multi-page pull (r06_a #9):
    //    Seed 210 notes on Cloud so Desktop pulls 2 pages; fail page 2 with 503 once;
    //    on retry, Desktop MUST NOT re-push Page 1 back to Cloud!
    const cloudSaved = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/im/saved`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const cloudActorId = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor.actor_id;
    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            run: (...args: unknown[]) => void;
          };
        };
      }
    ).db;
    const baseMs = Date.now() - 10_000;
    for (let i = 0; i < 210; i += 1) {
      const ts = new Date(baseMs + i).toISOString();
      cloudDb
        .prepare(
          `INSERT INTO im_messages (
             message_id, thread_id, seq, sender_actor_id, message_kind, body,
             reply_to_message_id, forwarded_post_id, forwarded_message_id,
             mentions_json, commands_json, attachments_json, task_id,
             streaming_state, client_message_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'text', ?, NULL, NULL, NULL, '[]', '[]', '[]', NULL, 'final', ?, ?, ?)`,
        )
        .run(
          `msg_r6_page_${String(i)}`,
          cloudSaved.thread_id,
          1000 + i,
          cloudActorId,
          `Page pull note #${String(i)}`,
          `cid_r6_page_${String(i)}`,
          ts,
          ts,
        );
    }

    failSecondPullOnce = true;
    const failedPullRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(failedPullRes.status).toBe(502);

    // Retry replicate-now: Page 2 completes AND Page 1 is NOT re-pushed (0 pushes for pulled notes)!
    // (Note: Desktop's own preferences may push once if seq > 0, so push once before measuring or verify applied_count)
    const retryRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(retryRes.status).toBe(200);
    const retryData = (await retryRes.json()) as SyncReplicateResult;
    // Only Desktop's own initial preferences (<=1) could be pushed, NEVER the 200 Page-1 notes!
    expect(retryData.pushed_items).toBeLessThanOrEqual(1);
    countingPostRetryPushes = true;
    observedPushCallsAfterRetry = 0;
    const steadyRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(steadyRes.status).toBe(200);
    expect(observedPushCallsAfterRetry).toBe(0);
    countingPostRetryPushes = false;

    // 4. Adaptive HTTP 413 split-and-retry + UTF-8 Chinese chunking (r06_a #8)
    const desktopSaved = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    for (let i = 0; i < 4; i += 1) {
      expect(
        (
          await testFetch(
            `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
            {
              method: "POST",
              headers: desktopHeaders,
              body: JSON.stringify({
                body: `中文 UTF-8 分包测试笔记 #${String(i)} ${"中".repeat(400)}`,
              }),
            },
          )
        ).status,
      ).toBe(201);
    }
    simulate413Once = true;
    const splitRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(splitRepRes.status).toBe(200);
    const splitRep = (await splitRepRes.json()) as SyncReplicateResult;
    expect(splitRep.pushed_items).toBe(4);

    // 5. Unreadable `fs_sha256` blob holds cursor strictly BEFORE the upload until restored (r06_a #7)
    const payloadBuf = Buffer.from("round6-unreadable-blob-recovery", "utf8");
    const uploadRes = await testFetch(`${desktopBaseUrl}/v1/platform/uploads`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        filename: "recover-me.txt",
        mime_type: "text/plain",
        content_base64: payloadBuf.toString("base64"),
      }),
    });
    expect(uploadRes.status).toBe(201);
    const createdUpl = (
      (await uploadRes.json()) as {
        readonly upload: { readonly upload_id: string; readonly sha256: string };
      }
    ).upload;
    // Also create a note AFTER the upload so its seq > upload's seq
    expect(
      (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
          {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({ body: "Note created after upload" }),
          },
        )
      ).status,
    ).toBe(201);

    const desktopBlobDir = (
      desktopGateway.platformStore as unknown as {
        readonly blobStoreDir: string;
      }
    ).blobStoreDir;
    const blobAbs = path.join(
      desktopBlobDir,
      "sha256",
      createdUpl.sha256.slice(0, 2),
      createdUpl.sha256.slice(2, 4),
      `${createdUpl.sha256}.blob`,
    );
    const hiddenBlobAbs = `${blobAbs}.offline`;
    fs.renameSync(blobAbs, hiddenBlobAbs);

    const heldRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(heldRepRes.status).toBe(200);
    const heldRep = (await heldRepRes.json()) as SyncReplicateResult;
    expect(heldRep.partial_sync_has_more).toBe(true);
    expect(heldRep.unreadable_uploads_count).toBeGreaterThanOrEqual(1);
    // Cloud does NOT have the upload yet
    expect(
      (
        await testFetch(
          `${cloudBaseUrl}/v1/platform/uploads/${createdUpl.upload_id}/raw`,
          { headers: cloudHeaders },
        )
      ).status,
    ).toBe(404);

    // Restore the blob file -> next sync delivers BOTH the upload AND the note after it!
    fs.renameSync(hiddenBlobAbs, blobAbs);
    const recoveredRepRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(recoveredRepRes.status).toBe(200);
    const recoveredRep = (await recoveredRepRes.json()) as SyncReplicateResult;
    expect(recoveredRep.partial_sync_has_more).toBe(false);
    expect(
      (
        await testFetch(
          `${cloudBaseUrl}/v1/platform/uploads/${createdUpl.upload_id}/raw`,
          { headers: cloudHeaders },
        )
      ).status,
    ).toBe(200);

    // 6. 200-page safety cap with `has_more === true` surfaces `partial_sync_has_more: true` (r06_a #10)
    const syncedAtBeforeCap = recoveredRep.status.upstream.last_synced_at;
    simulate200PageCap = true;
    const cappedRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    simulate200PageCap = false;
    expect(cappedRes.status).toBe(200);
    const capped = (await cappedRes.json()) as SyncReplicateResult;
    expect(capped.partial_sync_has_more).toBe(true);
    expect(capped.status.upstream.partial_sync_has_more).toBe(true);
    expect(capped.status.upstream.last_synced_at).toBe(syncedAtBeforeCap);
    expect(capped.status.upstream.last_error).toContain("200-page");
  });

  it("Round 6 (r06_b #1-#8): post-commit blob unlink on rollback/bot-delete, SHA-verified blob repair, 409 cross-user upload_id collision, strict upload_id/filename/Base64 validation, and oversized upload warnings", async () => {
    const {
      cloudGateway,
      desktopGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair();

    const desktopStoreAny = desktopGateway.platformStore as unknown as {
      readonly db: {
        exec: (sql: string) => void;
        prepare: (sql: string) => {
          get: (...args: unknown[]) => Record<string, unknown> | undefined;
          run: (...args: unknown[]) => void;
        };
      };
      readonly blobStoreDir: string;
    };
    const cloudStoreAny = cloudGateway.platformStore as unknown as {
      readonly db: {
        prepare: (sql: string) => {
          get: (...args: unknown[]) => Record<string, unknown> | undefined;
          run: (...args: unknown[]) => void;
        };
      };
      readonly blobStoreDir: string;
    };

    // 1. Strict Base64 padding validation (`YQ=` MUST be rejected with 400 at BOTH local & sync endpoints, r06_b #7)
    const badLocalB64 = await testFetch(`${desktopBaseUrl}/v1/platform/uploads`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        filename: "badpad.txt",
        mime_type: "text/plain",
        content_base64: "YQ=",
      }),
    });
    expect(badLocalB64.status).toBe(400);

    const aSha = createHash("sha256").update(Buffer.from("a")).digest("hex");
    const badSyncB64 = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_r6_b64",
        idempotency_key: "r6_bad_b64_01",
        bundle: {
          preferences: null,
          saved_notes: [],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
          uploads: [
            {
              upload_id: "upl_bad_pad_01",
              filename: "badpad.txt",
              mime_type: "text/plain",
              byte_size: 1,
              sha256: aSha,
              content_base64: "YQ=",
              created_at: new Date().toISOString(),
            },
          ],
        },
      }),
    });
    expect(badSyncB64.status).toBe(400);

    // 2. Reject invalid `upload_id` (`bad/id` & 81-char ID) and sensitive filenames (`../../.env`, `.npmrc`, `id_rsa`) (r06_b #4 & #6)
    for (const badCase of [
      { upload_id: "bad/id", filename: "ok.txt", key: "r6_bad_id_slash" },
      { upload_id: "u".repeat(81), filename: "ok.txt", key: "r6_bad_id_len" },
      { upload_id: "upl_env_01", filename: "../../.env", key: "r6_bad_env" },
      { upload_id: "upl_npmrc_01", filename: ".npmrc", key: "r6_bad_npmrc" },
      { upload_id: "upl_key_01", filename: "id_rsa", key: "r6_bad_idrsa" },
    ]) {
      const res = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_r6_val",
          idempotency_key: badCase.key,
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
            uploads: [
              {
                upload_id: badCase.upload_id,
                filename: badCase.filename,
                mime_type: "text/plain",
                byte_size: 1,
                sha256: aSha,
                content_base64: "YQ==",
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
      });
      expect(res.status).toBe(400);
    }

    // 3. Deferred post-commit `.blob` unlink on retract rollback (r06_b #1):
    //    Inject a SQLite AFTER DELETE trigger error on platform_uploads so retract rolls back;
    //    BOTH DB row AND `.blob` file MUST survive rollback!
    const desktopSaved = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/im/saved`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly thread: PlatformThreadSummary }
    ).thread;
    const retractBuf = Buffer.from("rollback-protected-blob-payload", "utf8");
    const retractUpl = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/uploads`, {
          method: "POST",
          headers: desktopHeaders,
          body: JSON.stringify({
            filename: "retract-test.txt",
            mime_type: "text/plain",
            content_base64: retractBuf.toString("base64"),
            thread_id: desktopSaved.thread_id,
          }),
        })
      ).json()) as {
        readonly upload: { readonly upload_id: string; readonly sha256: string };
      }
    ).upload;
    const msgRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/threads/${desktopSaved.thread_id}/messages`,
      {
        method: "POST",
        headers: desktopHeaders,
        body: JSON.stringify({
          body: "attached file",
          attachments: [
            {
              kind: "file",
              title: "retract-test.txt",
              filename: "retract-test.txt",
              upload_id: retractUpl.upload_id,
            },
          ],
        }),
      },
    );
    expect(msgRes.status).toBe(201);
    const sentMsg = (
      (await msgRes.json()) as { readonly message: PlatformMessageView }
    ).message;
    const retractBlobAbs = path.join(
      desktopStoreAny.blobStoreDir,
      "sha256",
      retractUpl.sha256.slice(0, 2),
      retractUpl.sha256.slice(2, 4),
      `${retractUpl.sha256}.blob`,
    );
    expect(fs.existsSync(retractBlobAbs)).toBe(true);

    // Inject rollback right after DELETE FROM platform_uploads
    desktopStoreAny.db.exec(`
      CREATE TRIGGER trg_test_abort_upload_delete
      AFTER DELETE ON platform_uploads
      WHEN OLD.upload_id = '${retractUpl.upload_id}'
      BEGIN
        SELECT RAISE(ABORT, 'simulated_post_delete_failure');
      END;
    `);
    const abortedRetract = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/messages/${sentMsg.message_id}`,
      { method: "DELETE", headers: desktopHeaders },
    );
    expect(abortedRetract.status).toBe(500);
    // DB row rolled back AND `.blob` file MUST still exist on disk!
    expect(fs.existsSync(retractBlobAbs)).toBe(true);
    expect(
      (
        await testFetch(
          `${desktopBaseUrl}/v1/platform/uploads/${retractUpl.upload_id}/raw`,
          { headers: desktopHeaders },
        )
      ).status,
    ).toBe(200);

    // Remove injected abort trigger -> commit succeeds and unreferenced `.blob` IS cleaned up!
    desktopStoreAny.db.exec("DROP TRIGGER trg_test_abort_upload_delete;");
    const okRetract = await testFetch(
      `${desktopBaseUrl}/v1/platform/im/messages/${sentMsg.message_id}`,
      { method: "DELETE", headers: desktopHeaders },
    );
    expect(okRetract.status).toBe(200);
    expect(fs.existsSync(retractBlobAbs)).toBe(false);

    // 4. Deleting custom Bot cleans exclusive `.blob` after commit while preserving shared `.blob` (r06_b #5)
    const botCreate = await testFetch(`${desktopBaseUrl}/v1/platform/bots`, {
      method: "POST",
      headers: desktopHeaders,
      body: JSON.stringify({
        handle: "r6_blob_bot",
        display_name: "Blob Bot",
        bio: "Uploads blobs",
        role_title: "Helper",
      }),
    });
    expect(botCreate.status).toBe(201);
    const blobBot = (
      (await botCreate.json()) as { readonly bot: PublicActorView }
    ).bot;
    const exclusiveBuf = Buffer.from("bot-exclusive-blob-bytes", "utf8");
    const sharedBuf = Buffer.from("bot-and-human-shared-blob-bytes", "utf8");
    const humanSharedUpl = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/uploads`, {
          method: "POST",
          headers: desktopHeaders,
          body: JSON.stringify({
            filename: "shared-human.txt",
            mime_type: "text/plain",
            content_base64: sharedBuf.toString("base64"),
          }),
        })
      ).json()) as {
        readonly upload: { readonly upload_id: string; readonly sha256: string };
      }
    ).upload;
    const botExclUpl = desktopGateway.platformStore.createUpload({
      uploaderActorId: blobBot.actor_id,
      filename: "bot-only.txt",
      mimeType: "text/plain",
      contentBase64: exclusiveBuf.toString("base64"),
    });
    desktopGateway.platformStore.createUpload({
      uploaderActorId: blobBot.actor_id,
      filename: "bot-shared.txt",
      mimeType: "text/plain",
      contentBase64: sharedBuf.toString("base64"),
    });
    const exclBlobAbs = path.join(
      desktopStoreAny.blobStoreDir,
      "sha256",
      botExclUpl.sha256.slice(0, 2),
      botExclUpl.sha256.slice(2, 4),
      `${botExclUpl.sha256}.blob`,
    );
    const sharedBlobAbs = path.join(
      desktopStoreAny.blobStoreDir,
      "sha256",
      humanSharedUpl.sha256.slice(0, 2),
      humanSharedUpl.sha256.slice(2, 4),
      `${humanSharedUpl.sha256}.blob`,
    );
    expect(fs.existsSync(exclBlobAbs)).toBe(true);
    expect(fs.existsSync(sharedBlobAbs)).toBe(true);

    expect(
      (
        await testFetch(`${desktopBaseUrl}/v1/platform/bots/r6_blob_bot`, {
          method: "DELETE",
          headers: desktopHeaders,
        })
      ).status,
    ).toBe(200);
    expect(fs.existsSync(exclBlobAbs)).toBe(false);
    expect(fs.existsSync(sharedBlobAbs)).toBe(true);

    // 5. Missing-blob repair verifies SHA-256 & byte length (`409` on mismatch, heals on match, r06_b #2)
    //    AND cross-user `upload_id` collision returns `409` instead of silent `accepted: true` (r06_b #3)!
    const origBytes = Buffer.from("original-14byt", "utf8");
    const origSha = createHash("sha256").update(origBytes).digest("hex");
    const cloudOrig = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/uploads`, {
          method: "POST",
          headers: cloudHeaders,
          body: JSON.stringify({
            filename: "heal.txt",
            mime_type: "text/plain",
            content_base64: origBytes.toString("base64"),
          }),
        })
      ).json()) as {
        readonly upload: { readonly upload_id: string; readonly sha256: string };
      }
    ).upload;
    const cloudHealAbs = path.join(
      cloudStoreAny.blobStoreDir,
      "sha256",
      origSha.slice(0, 2),
      origSha.slice(2, 4),
      `${origSha}.blob`,
    );
    fs.unlinkSync(cloudHealAbs);

    const wrongBytes = Buffer.from("replacement-17byt", "utf8");
    const wrongSha = createHash("sha256").update(wrongBytes).digest("hex");
    const mismatchHealRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_r6_heal",
          idempotency_key: "r6_heal_mismatch_01",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
            uploads: [
              {
                upload_id: cloudOrig.upload_id,
                filename: "heal.txt",
                mime_type: "text/plain",
                byte_size: wrongBytes.byteLength,
                sha256: wrongSha,
                content_base64: wrongBytes.toString("base64"),
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
      },
    );
    expect(mismatchHealRes.status).toBe(409);
    expect(fs.existsSync(cloudHealAbs)).toBe(false);

    // Exact SHA + length match heals cleanly!
    const exactHealRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/sync/push`,
      {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          client_device_id: "dev_r6_heal",
          idempotency_key: "r6_heal_match_01",
          bundle: {
            preferences: null,
            saved_notes: [],
            custom_bots: [],
            tasks: [],
            circles: [],
            read_cursors: [],
            uploads: [
              {
                upload_id: cloudOrig.upload_id,
                filename: "heal.txt",
                mime_type: "text/plain",
                byte_size: origBytes.byteLength,
                sha256: origSha,
                content_base64: origBytes.toString("base64"),
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
      },
    );
    expect(exactHealRes.status).toBe(200);
    expect(fs.existsSync(cloudHealAbs)).toBe(true);

    // Cross-user upload_id collision on Cloud: register another user on Cloud, try pushing cloudOrig.upload_id as that user -> 409!
    const otherReg = await testFetch(`${cloudBaseUrl}/v1/platform/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: "charlie_cloud_r6",
        display_name: "Charlie Cloud",
        password: "strong-charlie-password-2026",
      }),
    });
    expect(otherReg.status).toBe(201);
    const otherSession = (await otherReg.json()) as AuthSessionResult;
    const collisionRes = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${otherSession.session_token}`,
      },
      body: JSON.stringify({
        client_device_id: "dev_r6_collide",
        idempotency_key: "r6_collide_01",
        bundle: {
          preferences: null,
          saved_notes: [],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
          uploads: [
            {
              upload_id: cloudOrig.upload_id,
              filename: "steal.txt",
              mime_type: "text/plain",
              byte_size: origBytes.byteLength,
              sha256: origSha,
              content_base64: origBytes.toString("base64"),
              created_at: new Date().toISOString(),
            },
          ],
        },
      }),
    });
    expect(collisionRes.status).toBe(409);

    // 6. Local upload > 2 MiB exposes `skipped_oversized_uploads_count` metadata (r06_b #8)
    const desktopActorId = (
      (await (
        await testFetch(`${desktopBaseUrl}/v1/platform/auth/me`, {
          headers: desktopHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor.actor_id;
    desktopStoreAny.db
      .prepare(
        `INSERT INTO platform_uploads (
           upload_id, uploader_actor_id, thread_id, filename, mime_type,
           byte_length, sha256, is_image, text_excerpt, data_base64,
           storage_mode, blob_relpath, created_at
         ) VALUES (?, ?, NULL, 'huge-legacy.bin', 'application/octet-stream', ?, ?, 0, NULL, '', 'inline_base64', NULL, ?)`,
      )
      .run(
        "upl_oversized_r6_01",
        desktopActorId,
        2 * 1024 * 1024 + 1,
        aSha,
        new Date().toISOString(),
      );
    const statusWithOversized = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    expect(statusWithOversized.skipped_oversized_uploads_count).toBe(1);
    expect(statusWithOversized.skipped_oversized_upload_ids).toEqual([
      "upl_oversized_r6_01",
    ]);
    const pullWithOversized = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/pull?since_seq=0`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncPullResponse;
    expect(pullWithOversized.skipped_oversized_uploads_count).toBe(1);
    expect(pullWithOversized.skipped_oversized_upload_ids).toEqual([
      "upl_oversized_r6_01",
    ]);
  });

  it("Round 6 (r06_c #1-#5): strict bookmarked_posts author ownership, LWW own-post edit sync, cross-instance post_id collision protection, deferred snapshots, and bounded 16 MiB streaming upstream HTTP reader", async () => {
    let oversizedMode: "none" | "header" | "stream" = "none";
    let streamCancelled: boolean;

    const {
      cloudGateway,
      cloudBaseUrl,
      desktopBaseUrl,
      cloudHeaders,
      desktopHeaders,
      testFetch,
    } = await spinUpCloudAndDesktopPair({
      interceptFetch: (baseFetch) => async (input, init) => {
        const urlStr =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          urlStr.includes("/v1/platform/sync/pull") &&
          oversizedMode === "header"
        ) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(64));
            },
            cancel() {
              streamCancelled = true;
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": "application/json",
              "content-length": String(20 * 1024 * 1024),
            },
          });
        }
        if (
          urlStr.includes("/v1/platform/sync/pull") &&
          oversizedMode === "stream"
        ) {
          let emitted = 0;
          const chunk = new Uint8Array(1024 * 1024).fill(65);
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (emitted < 20) {
                emitted += 1;
                controller.enqueue(chunk);
              } else {
                controller.close();
              }
            },
            cancel() {
              streamCancelled = true;
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return baseFetch(input, init);
      },
    });

    const cloudDb = (
      cloudGateway.platformStore as unknown as {
        readonly db: {
          prepare: (sql: string) => {
            get: (...args: unknown[]) => Record<string, unknown> | undefined;
            run: (...args: unknown[]) => void;
          };
        };
      }
    ).db;

    // Register a second local human user `@victim_r6` on Cloud
    const victimReg = await testFetch(
      `${cloudBaseUrl}/v1/platform/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          handle: "victim_r6",
          display_name: "Victim User",
          password: "strong-victim-password-2026",
        }),
      },
    );
    expect(victimReg.status).toBe(201);
    const victimSession = (await victimReg.json()) as AuthSessionResult;
    const victimHeaders = {
      "content-type": "application/json",
      Authorization: `Bearer ${victimSession.session_token}`,
    };

    // Victim creates a real post on Cloud so we can test cross-instance post_id collision!
    const victimPostRes = await testFetch(
      `${cloudBaseUrl}/v1/platform/social/posts`,
      {
        method: "POST",
        headers: victimHeaders,
        body: JSON.stringify({
          title: "Victim Original Post",
          body: "Victim authentic content",
        }),
      },
    );
    expect(victimPostRes.status).toBe(201);
    const victimPostId = (
      (await victimPostRes.json()) as {
        readonly post: { readonly post_id: string };
      }
    ).post.post_id;

    const t1 = new Date(Date.now() - 2000).toISOString();
    const t2 = new Date(Date.now() - 1000).toISOString();

    // 1. Syncing user (`alice_v11`) pushes:
    //    (a) a forged external post claiming `author_handle: "victim_r6"` (even with `is_own_post: true`!)
    //        -> MUST NOT create a `social_posts` row under `victim_r6`! Must store in deferred bookmarks instead!
    //    (b) a cross-instance `post_id` collision using `victimPostId` with `author_handle: "external_bob"`
    //        -> MUST NOT overwrite victim's post AND MUST NOT create a bookmark on victim's post!
    //    (c) her own post `post_alice_r6_own` -> MUST materialize AND later accept LWW edit!
    const pushMixed = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_r6_bm",
        idempotency_key: "r6_bm_security_01",
        bundle: {
          preferences: null,
          saved_notes: [],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
          bookmarked_posts: [
            {
              post_id: "post_forged_victim_01",
              author_handle: "victim_r6",
              author_display_name: "Victim Spoof",
              title: "Spoofed Victim Post",
              body: "Should NEVER be attributed to victim_r6!",
              tags: ["spoof"],
              created_at: t1,
              updated_at: t1,
              is_own_post: true,
            },
            {
              post_id: victimPostId,
              author_handle: "external_bob",
              author_display_name: "External Bob",
              title: "Colliding Post",
              body: "Different post on remote instance",
              tags: ["collide"],
              created_at: t1,
              updated_at: t1,
            },
            {
              post_id: "post_alice_r6_own",
              author_handle: "alice_v11",
              author_display_name: "Alice v1.1",
              title: "Alice Own Post v1",
              body: "Initial body v1",
              tags: ["v1"],
              created_at: t1,
              updated_at: t1,
              is_own_post: true,
            },
          ],
          bookmarks: [
            {
              post_id: "post_forged_victim_01",
              author_handle: "victim_r6",
              created_at: t1,
              updated_at: t1,
            },
            {
              post_id: victimPostId,
              author_handle: "external_bob",
              created_at: t1,
              updated_at: t1,
            },
            {
              post_id: "post_alice_r6_own",
              author_handle: "alice_v11",
              created_at: t1,
              updated_at: t1,
            },
          ],
        },
      }),
    });
    expect(pushMixed.status).toBe(200);

    // (a) Forged post MUST NOT exist in social_posts, and its snapshot IS preserved in deferred bookmarks!
    expect(
      cloudDb
        .prepare("SELECT post_id FROM social_posts WHERE post_id = ?")
        .get("post_forged_victim_01"),
    ).toBeUndefined();
    const deferredSnap = cloudDb
      .prepare(
        "SELECT post_snapshot_json, expected_author_handle FROM platform_sync_deferred_bookmarks WHERE post_id = ?",
      )
      .get("post_forged_victim_01");
    expect(deferredSnap?.["expected_author_handle"]).toBe("victim_r6");
    expect(String(deferredSnap?.["post_snapshot_json"] ?? "")).toContain(
      "Spoofed Victim Post",
    );

    // (b) Cross-instance colliding `victimPostId` MUST NOT be overwritten AND MUST NOT be bookmarked by alice_v11!
    const victimPostRow = cloudDb
      .prepare("SELECT title FROM social_posts WHERE post_id = ?")
      .get(victimPostId);
    expect(victimPostRow?.["title"]).toBe("Victim Original Post");
    const aliceActorId = (
      (await (
        await testFetch(`${cloudBaseUrl}/v1/platform/auth/me`, {
          headers: cloudHeaders,
        })
      ).json()) as { readonly actor: PublicActorView }
    ).actor.actor_id;
    expect(
      cloudDb
        .prepare(
          "SELECT 1 FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
        )
        .get(victimPostId, aliceActorId),
    ).toBeUndefined();

    // (c) Own post `post_alice_r6_own` materialized AND accepts LWW edit at t2 > t1 (r06_c #4)!
    const editOwnPush = await testFetch(`${cloudBaseUrl}/v1/platform/sync/push`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        client_device_id: "dev_r6_bm",
        idempotency_key: "r6_bm_lww_edit_01",
        bundle: {
          preferences: null,
          saved_notes: [],
          custom_bots: [],
          tasks: [],
          circles: [],
          read_cursors: [],
          bookmarked_posts: [
            {
              post_id: "post_alice_r6_own",
              author_handle: "alice_v11",
              author_display_name: "Alice v1.1",
              title: "Alice Own Post v2 Edited",
              body: "Updated body v2",
              tags: ["v2"],
              created_at: t1,
              updated_at: t2,
              is_own_post: true,
            },
          ],
        },
      }),
    });
    expect(editOwnPush.status).toBe(200);
    const updatedOwnRow = cloudDb
      .prepare("SELECT title, body FROM social_posts WHERE post_id = ?")
      .get("post_alice_r6_own");
    expect(updatedOwnRow?.["title"]).toBe("Alice Own Post v2 Edited");
    expect(updatedOwnRow?.["body"]).toBe("Updated body v2");

    // 2. Bounded streaming upstream HTTP response reader (16 MiB cap, r06_c #5):
    //    (a) Rejects Content-Length > 16 MiB immediately and cancels stream
    oversizedMode = "header";
    streamCancelled = false;
    const headerCapRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    expect(headerCapRes.status).toBe(502);
    expect(streamCancelled).toBe(true);

    //    (b) Rejects chunked ReadableStream > 16 MiB (no Content-Length) and cancels stream mid-read
    oversizedMode = "stream";
    streamCancelled = false;
    const streamCapRes = await testFetch(
      `${desktopBaseUrl}/v1/platform/sync/replicate-now`,
      { method: "POST", headers: desktopHeaders },
    );
    oversizedMode = "none";
    expect(streamCapRes.status).toBe(502);
    expect(streamCancelled).toBe(true);
    const errStatus = (await (
      await testFetch(`${desktopBaseUrl}/v1/platform/sync/status`, {
        headers: desktopHeaders,
      })
    ).json()) as SyncStatusView;
    expect(errStatus.upstream.last_error).toContain("exceeded maximum allowed size");
  });
});
