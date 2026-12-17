import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LocalBotJobWorker } from "../apps/runner/src/index.js";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  BotCampApiGateway,
  type AuthSessionResult,
  type PlatformGlobalSearchResult,
  type PlatformMessageView,
  type PlatformThreadSummary,
  type PlatformUploadView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v09-s3-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function createGatewayBridgeFetch(gateway: BotCampApiGateway): typeof fetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const rawBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body !== undefined && init?.body !== null
          ? String(init.body)
          : undefined;
    const out = await gateway.handleRawHttpRequest({
      method: (init?.method ?? "GET").toUpperCase(),
      url: `${parsed.pathname}${parsed.search}`,
      headers,
      ...(rawBody !== undefined ? { rawBody } : {}),
    });
    const bodyInit =
      Buffer.isBuffer(out.body) || out.body instanceof Uint8Array
        ? new Uint8Array(out.body)
        : typeof out.body === "string"
          ? out.body
          : JSON.stringify(out.body);
    return new Response(bodyInit, {
      status: out.status,
      headers: {
        "content-type": out.contentType ?? "application/json; charset=utf-8",
        ...(out.headers ?? {}),
      },
    });
  };
}

async function sendRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      runtime_inspections: [
        {
          connector_id: "oar-antigravity-local",
          state: "available",
          runtime_installed: true,
          authenticated: true,
          model_ready: true,
          device_online: true,
          os_sandbox_enforced: false,
          permission_boundary_note: "受控工作区副本隔离",
          adapter_version: "0.2.0",
          runtime_version: "1.6.0",
          observed_at: nowIso,
        },
      ],
    },
  });
  expect(res.status).toBe(200);
}

/**
 * Invokes `createNodeHttpServer()` in-process without opening a listening socket
 * (works identically inside no-network sandboxes and verifies binary Buffer streaming).
 */
function invokeNodeHttpInProcess(params: {
  readonly server: http.Server;
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Buffer | string;
}): Promise<{
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
}> {
  return new Promise((resolve) => {
    const fakeReq = new EventEmitter() as unknown as http.IncomingMessage;
    Object.assign(fakeReq, {
      method: params.method,
      url: params.url,
      headers: { ...(params.headers ?? {}) },
    });

    const resChunks: Buffer[] = [];
    const responseHeaders: Record<string, string> = {};
    const resEmitter = new EventEmitter();
    const fakeRes = Object.assign(resEmitter, {
      statusCode: 200,
      writableEnded: false,
      setHeader(name: string, value: string | number | readonly string[]): void {
        responseHeaders[name.toLowerCase()] = Array.isArray(value)
          ? value.join(", ")
          : String(value);
      },
      write(chunk: string | Buffer | Uint8Array): boolean {
        resChunks.push(
          typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk),
        );
        return true;
      },
      end(chunk?: string | Buffer | Uint8Array): unknown {
        if (chunk !== undefined) {
          resChunks.push(
            typeof chunk === "string"
              ? Buffer.from(chunk, "utf8")
              : Buffer.from(chunk),
          );
        }
        fakeRes.writableEnded = true;
        resolve({
          statusCode: fakeRes.statusCode,
          headers: responseHeaders,
          body: Buffer.concat(resChunks),
        });
        return fakeRes;
      },
    });

    params.server.emit(
      "request",
      fakeReq,
      fakeRes as unknown as http.ServerResponse,
    );

    queueMicrotask(() => {
      if (params.body !== undefined) {
        const buf =
          typeof params.body === "string"
            ? Buffer.from(params.body, "utf8")
            : params.body;
        (fakeReq as unknown as EventEmitter).emit("data", buf);
      }
      (fakeReq as unknown as EventEmitter).emit("end");
    });
  });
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

describe("BotCamp v0.9 Step N3 (TASK-V09-STEP3): Uploads, Runner Read-Only Inputs, Permission-Pre-Filtered Search, Edit/Retract/Pin & Saved Messages", () => {
  it("1) supports real file/image uploads, enforces thread membership auth + binary HTTP serving, mounts read-only inputs/ into Runner, and blocks secrets/oversized/traversal files", async () => {
    const dbDir = createTempDir("uploads");
    const workspacesDir = createTempDir("runner-ws");
    const dbPath = path.join(dbDir, "platform.sqlite");
    const devCred = "bcc_v09_s3_upload_test";
    const gateway = new BotCampApiGateway({
      platformDbPath: dbPath,
      devBootstrapDeviceCredential: {
        device_id: "dev_n3_upload_01",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);
    await sendRunnerHeartbeat(gateway, devCred);

    // Log in Alice, Bob, and Maya to get real session tokens
    const aliceLogin = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/auth/login",
        body: { handle: "alice" },
      })
    ).body as AuthSessionResult;
    const bobLogin = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/auth/login",
        body: { handle: "bob" },
      })
    ).body as AuthSessionResult;
    const mayaLogin = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/auth/login",
        body: { handle: "maya" },
      })
    ).body as AuthSessionResult;

    // Create a private group with Alice + Bob + @agy_coder (Maya is NOT a member)
    const grpRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { authorization: `Bearer ${aliceLogin.session_token}` },
      body: {
        thread_kind: "group",
        title: "机密附件测试群",
        member_handles: ["bob", "agy_coder"],
      },
    });
    expect(grpRes.status).toBe(201);
    const privateThread = (grpRes.body as { thread: PlatformThreadSummary }).thread;

    // Reject sensitive files, path traversal, and > 2 MiB payloads
    for (const badName of [".env", ".env.production", "id_rsa", "cert.pem", "../escape.md"]) {
      const badRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/uploads",
        headers: { authorization: `Bearer ${aliceLogin.session_token}` },
        body: {
          filename: badName,
          content_base64: Buffer.from("SECRET=123", "utf8").toString("base64"),
          thread_id: privateThread.thread_id,
        },
      });
      expect(badRes.status).toBe(400);
      expect(
        (badRes.body as { error: { code: string } }).error.code,
      ).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    }

    const oversizedBuf = Buffer.alloc(2 * 1024 * 1024 + 64, 0x41);
    const oversizedRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: { authorization: `Bearer ${aliceLogin.session_token}` },
      body: {
        filename: "huge.txt",
        content_base64: oversizedBuf.toString("base64"),
        thread_id: privateThread.thread_id,
      },
    });
    expect(oversizedRes.status).toBe(400);
    expect(
      (oversizedRes.body as { error: { code: string } }).error.code,
    ).toBe(API_ERROR_CODES.VALIDATION_FAILED);

    // Upload real architecture.md and diagram.png
    const archContent = "# BotCamp Architecture v0.9\nKey design token: ARCH_INPUT_VERIFY_42\n";
    const mdUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: { authorization: `Bearer ${aliceLogin.session_token}` },
      body: {
        filename: "architecture.md",
        mime_type: "text/markdown",
        content_base64: Buffer.from(archContent, "utf8").toString("base64"),
        thread_id: privateThread.thread_id,
      },
    });
    expect(mdUploadRes.status).toBe(201);
    const mdUpload = (mdUploadRes.body as { upload: PlatformUploadView }).upload;
    expect(mdUpload.is_image).toBe(false);
    expect(mdUpload.filename).toBe("architecture.md");
    expect(mdUpload.url).toBe(`/v1/platform/uploads/${mdUpload.upload_id}/raw`);

    const pngBytes = Buffer.from(SAMPLE_PNG_BASE64, "base64");
    const pngUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: { authorization: `Bearer ${aliceLogin.session_token}` },
      body: {
        filename: "diagram.png",
        mime_type: "image/png",
        content_base64: SAMPLE_PNG_BASE64,
        thread_id: privateThread.thread_id,
      },
    });
    expect(pngUploadRes.status).toBe(201);
    const pngUpload = (pngUploadRes.body as { upload: PlatformUploadView }).upload;
    expect(pngUpload.is_image).toBe(true);
    expect(pngUpload.byte_length).toBe(pngBytes.byteLength);

    // Non-member Maya gets 403 on raw upload download
    const mayaDenied = await gateway.dispatch({
      method: "GET",
      path: mdUpload.url,
      headers: { authorization: `Bearer ${mayaLogin.session_token}` },
    });
    expect(mayaDenied.status).toBe(403);
    expect(
      (mayaDenied.body as { error: { code: string } }).error.code,
    ).toBe(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN);

    // Device control credential is strictly blocked from /v1/platform/uploads/*/raw
    const devBlocked = await gateway.dispatch({
      method: "GET",
      path: `${pngUpload.url}?token=${encodeURIComponent(devCred)}`,
    });
    expect(devBlocked.status).toBe(403);

    // Member Bob fetches raw binary PNG via real createNodeHttpServer() using ?token= query auth
    const httpServer = gateway.createNodeHttpServer();
    const bobHttpPng = await invokeNodeHttpInProcess({
      server: httpServer,
      method: "GET",
      url: `${pngUpload.url}?token=${encodeURIComponent(bobLogin.session_token)}`,
    });
    expect(bobHttpPng.statusCode).toBe(200);
    expect(bobHttpPng.headers["content-type"]).toBe("image/png");
    expect(bobHttpPng.headers["x-content-type-options"]).toBe("nosniff");
    expect(bobHttpPng.body.equals(pngBytes)).toBe(true);

    // Alice sends a message attaching both uploads and @agy_coder
    const sendRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${privateThread.thread_id}/messages`,
      headers: { authorization: `Bearer ${aliceLogin.session_token}` },
      body: {
        body: "@agy_coder 请读取随消息挂载的 architecture.md 与 diagram.png 并回传核验结果",
        attachments: [
          { kind: "file", title: "architecture.md", upload_id: mdUpload.upload_id },
          { kind: "image", title: "diagram.png", upload_id: pngUpload.upload_id },
        ],
      },
    });
    expect(sendRes.status).toBe(201);
    const sentMsg = (sendRes.body as { message: PlatformMessageView }).message;
    expect(sentMsg.attachments).toHaveLength(2);
    expect(sentMsg.attachments[0]?.upload_id).toBe(mdUpload.upload_id);
    expect(sentMsg.attachments[1]?.kind).toBe("image");

    await gateway.botOrchestrator.waitForIdle();

    // Scripted OAR runtime inspects real mounted read-only `inputs/` directory
    let observedArchText = "";
    let observedPngByteLen = 0;
    let observedArchWritableBits = -1;
    let observedInputsDirWritableBits = -1;

    const worker = new LocalBotJobWorker({
      apiUrl: "http://botcamp.local",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          model: "antigravity-v09-s3",
          onTurn: ({ cwd }) => {
            const inputsDir = path.resolve(cwd, "..", "inputs");
            const archFile = path.join(inputsDir, "architecture.md");
            const pngFile = path.join(inputsDir, "diagram.png");
            observedArchText = fs.readFileSync(archFile, "utf8");
            observedPngByteLen = fs.readFileSync(pngFile).byteLength;
            observedArchWritableBits = fs.statSync(archFile).mode & 0o222;
            observedInputsDirWritableBits = fs.statSync(inputsDir).mode & 0o222;
            return `已读取只读附件 inputs/architecture.md（包含 ${observedArchText.includes("ARCH_INPUT_VERIFY_42") ? "ARCH_INPUT_VERIFY_42" : "MISSING"}）及 diagram.png（${String(observedPngByteLen)} bytes）。`;
          },
        }),
      },
    });

    const outcome = await worker.pollOnce();
    expect(outcome.claimed).toBe(true);
    expect(outcome.status).toBe("completed");
    expect(observedArchText).toBe(archContent);
    expect(observedPngByteLen).toBe(pngBytes.byteLength);
    // OS-level read-only permissions (0o444 file / 0o555 dir => zero write bits!)
    expect(observedArchWritableBits).toBe(0);
    expect(observedInputsDirWritableBits).toBe(0);

    const msgsAfter = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${privateThread.thread_id}/messages`,
        headers: { authorization: `Bearer ${aliceLogin.session_token}` },
      })
    ).body as { messages: readonly PlatformMessageView[] };
    const botReply = msgsAfter.messages.find(
      (m) => m.sender.handle === "agy_coder",
    );
    expect(botReply?.body).toContain("ARCH_INPUT_VERIFY_42");
    expect(botReply?.body).toContain(String(pngBytes.byteLength));
  });

  it("2) enforces permission-pre-filtered global search across messages, posts, artifacts, and actors with zero side-channel count leakage", async () => {
    const dbDir = createTempDir("search");
    const dbPath = path.join(dbDir, "platform.sqlite");
    const gateway = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gateway);

    // Create private group with Alice + Bob ONLY (Maya excluded)
    const grpRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: {
        thread_kind: "group",
        title: "Omega 绝密专项组",
        member_handles: ["bob"],
      },
    });
    expect(grpRes.status).toBe(201);
    const omegaThread = (grpRes.body as { thread: PlatformThreadSummary }).thread;

    // Upload a private markdown document and attach it to a private message
    const upRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: { "x-actor-handle": "alice" },
      body: {
        filename: "omega-spec.md",
        content_base64: Buffer.from(
          "Internal design specification: OMEGA_DOC_ONLY_7731",
          "utf8",
        ).toString("base64"),
        thread_id: omegaThread.thread_id,
      },
    });
    expect(upRes.status).toBe(201);
    const up = (upRes.body as { upload: PlatformUploadView }).upload;

    const msgRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${omegaThread.thread_id}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: {
        body: "机密里程碑同步：OMEGA_SECRET_9921 仅限本群可见",
        attachments: [{ kind: "file", title: "omega-spec.md", upload_id: up.upload_id }],
      },
    });
    expect(msgRes.status).toBe(201);

    // Seed a workspace artifact strictly inside the private group
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const agyActor = gateway.platformStore.resolveActorByHandle("agy_coder");
    expect(aliceActor).not.toBeNull();
    expect(agyActor).not.toBeNull();
    if (!aliceActor || !agyActor) {
      throw new Error("Expected seeded alice and agy_coder actors");
    }
    gateway.platformStore.createWorkspaceTask({
      threadId: omegaThread.thread_id,
      title: "Omega 私有产物任务",
      goal: "Generate private omega spec",
      requestedByActorId: aliceActor.actor_id,
      assignedBotActorId: agyActor.actor_id,
      permissionProfile: "managed_workspace",
      status: "delivered",
      summary: "Delivered private artifact",
      artifacts: [
        {
          filename: "omega-engine.ts",
          language: "typescript",
          content: "export const SECRET_KEY = 'OMEGA_ARTIFACT_8842';\n",
          summary: "Private Omega Engine",
        },
      ],
    });

    // Public plaza post containing OMEGA_PUBLIC_5510
    const postRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: { "x-actor-handle": "alice" },
      body: {
        title: "公开架构分享 OMEGA_PUBLIC_5510",
        body: "所有人都可以检索到这条公开广场动态 OMEGA_PUBLIC_5510 #公开分享",
      },
    });
    expect(postRes.status).toBe(201);

    // ─── Non-member Maya: ZERO hits and ZERO total count leakage for all private keywords! ───
    const mayaSecret = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_SECRET_9921",
        headers: { "x-actor-handle": "maya" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(mayaSecret.counts.total).toBe(0);
    expect(mayaSecret.counts.messages).toBe(0);
    expect(mayaSecret.messages).toHaveLength(0);

    const mayaDoc = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_DOC_ONLY_7731",
        headers: { "x-actor-handle": "maya" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(mayaDoc.counts.total).toBe(0);
    expect(mayaDoc.messages).toHaveLength(0);

    const mayaArt = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_ARTIFACT_8842",
        headers: { "x-actor-handle": "maya" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(mayaArt.counts.total).toBe(0);
    expect(mayaArt.counts.artifacts).toBe(0);
    expect(mayaArt.artifacts).toHaveLength(0);

    // Maya CAN search public plaza posts
    const mayaPublic = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_PUBLIC_5510",
        headers: { "x-actor-handle": "maya" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(mayaPublic.counts.posts).toBe(1);
    expect(mayaPublic.posts[0]?.title).toContain("OMEGA_PUBLIC_5510");

    // ─── Member Alice: accurate hits across messages, upload excerpts, artifacts & actors ───
    const aliceSecret = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_SECRET_9921",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(aliceSecret.counts.messages).toBe(1);
    expect(aliceSecret.messages[0]?.thread_id).toBe(omegaThread.thread_id);
    expect(aliceSecret.messages[0]?.snippet).toContain("OMEGA_SECRET_9921");

    const aliceDoc = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_DOC_ONLY_7731",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(aliceDoc.counts.messages).toBe(1);
    expect(aliceDoc.messages[0]?.snippet).toContain("OMEGA_DOC_ONLY_7731");

    const aliceArt = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=OMEGA_ARTIFACT_8842",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(aliceArt.counts.artifacts).toBe(1);
    expect(aliceArt.artifacts[0]?.filename).toBe("omega-engine.ts");

    const actorSearch = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=agy_coder&scope=actors",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(actorSearch.counts.actors).toBeGreaterThanOrEqual(1);
    expect(actorSearch.actors.some((a) => a.actor.handle === "agy_coder")).toBe(true);
  });

  it("3) supports message edit (edited_at), pinned message banner, and physical-erasure retract (scrubs SQLite body, search hits, private uploads & pinned banner)", async () => {
    const dbDir = createTempDir("retract");
    const dbPath = path.join(dbDir, "platform.sqlite");
    const gateway = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gateway);

    const grpRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: {
        thread_kind: "group",
        title: "编辑置顶撤回测试群",
        member_handles: ["bob"],
      },
    });
    const thread = (grpRes.body as { thread: PlatformThreadSummary }).thread;

    // Upload a private attachment and send a message
    const upRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: { "x-actor-handle": "alice" },
      body: {
        filename: "secret-memo.txt",
        content_base64: Buffer.from("RETRACT_UPLOAD_TOKEN_6109", "utf8").toString(
          "base64",
        ),
        thread_id: thread.thread_id,
      },
    });
    const upload = (upRes.body as { upload: PlatformUploadView }).upload;

    const sendRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${thread.thread_id}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: {
        body: "原始机密文本 BEFORE_EDIT_4420",
        attachments: [{ kind: "file", title: "secret-memo.txt", upload_id: upload.upload_id }],
      },
    });
    const msg = (sendRes.body as { message: PlatformMessageView }).message;

    // Bob (non-sender) cannot edit Alice's message -> 403
    const bobEditDenied = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/im/messages/${msg.message_id}`,
      headers: { "x-actor-handle": "bob" },
      body: { body: "篡改内容" },
    });
    expect(bobEditDenied.status).toBe(403);

    // Alice edits her own message -> edited_at set
    const editRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/im/messages/${msg.message_id}`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "已修改机密文本 EDITED_CONFIDENTIAL_4420" },
    });
    expect(editRes.status).toBe(200);
    const editedMsg = (editRes.body as { message: PlatformMessageView }).message;
    expect(editedMsg.body).toBe("已修改机密文本 EDITED_CONFIDENTIAL_4420");
    expect(editedMsg.edited_at).toBeTruthy();

    // Non-admin member Bob cannot pin in group -> 403
    const bobPinDenied = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${thread.thread_id}/pin-message`,
      headers: { "x-actor-handle": "bob" },
      body: { message_id: msg.message_id },
    });
    expect(bobPinDenied.status).toBe(403);

    // Owner Alice pins the message -> thread.pinned_message populated
    const pinRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${thread.thread_id}/pin-message`,
      headers: { "x-actor-handle": "alice" },
      body: { message_id: msg.message_id },
    });
    expect(pinRes.status).toBe(200);
    const pinnedThread = (pinRes.body as { thread: PlatformThreadSummary }).thread;
    expect(pinnedThread.pinned_message?.message_id).toBe(msg.message_id);
    expect(pinnedThread.pinned_message?.body_preview).toContain(
      "EDITED_CONFIDENTIAL_4420",
    );

    // Confirm searchable and upload downloadable before retract
    const searchBefore = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=EDITED_CONFIDENTIAL_4420",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(searchBefore.counts.messages).toBe(1);

    const rawBefore = await gateway.dispatch({
      method: "GET",
      path: upload.url,
      headers: { "x-actor-handle": "alice" },
    });
    expect(rawBefore.status).toBe(200);

    expect(rawBefore.headers?.["cache-control"]).toContain("no-store");
    const store = gateway.platformStore;
    const alice = editedMsg.sender.actor_id;
    const collected = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/saved/collect",
      headers: { "x-actor-handle": "alice" },
      body: { message_id: msg.message_id, note: "keep my own note" },
    });
    const saved = (collected.body as { message: PlatformMessageView }).message;
    expect(saved.body).toContain("EDITED_CONFIDENTIAL_4420");
    expect(saved.attachments).toHaveLength(1);
    const nested = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/saved/collect",
      headers: { "x-actor-handle": "alice" },
      body: { message_id: saved.message_id },
    });
    expect(nested.status).toBe(201);
    expect(JSON.stringify(nested.body)).toContain("EDITED_CONFIDENTIAL_4420");

    // Retract via POST /retract -> physical erasure!
    const retractRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/messages/${msg.message_id}/retract`,
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(retractRes.status).toBe(200);
    const retractBody = retractRes.body as {
      message: PlatformMessageView;
      thread: PlatformThreadSummary;
      unpinned: boolean;
      deleted_upload_ids: readonly string[];
    };
    expect(retractBody.message.is_retracted).toBe(true);
    expect(retractBody.message.body).toBe("");
    expect(retractBody.message.attachments).toHaveLength(0);
    expect(retractBody.unpinned).toBe(true);
    expect(retractBody.thread.pinned_message).toBeNull();
    expect(retractBody.deleted_upload_ids).toContain(upload.upload_id);
    expect(retractRes.body).not.toHaveProperty("scrubbedSavedIds");
    const replay = JSON.stringify(gateway.platformEvents.getEventsSince(0, alice));
    expect(replay).not.toContain("EDITED_CONFIDENTIAL_4420");
    expect(replay).not.toContain("BEFORE_EDIT_4420");
    expect(replay).not.toContain("secret-memo.txt");
    expect(store.getMessageByIdForViewer(saved.message_id, alice)).toMatchObject({
      body: "keep my own note\n\n原消息已撤回", attachments: [], forwarded_message: null,
    });
    expect(store.searchPlatform({viewerActorId: alice, query:"secret-memo.txt"}).messages).toHaveLength(0);

    // Raw SQLite inspection confirms physical erasure of body & attachments_json
    const handle=gateway.platformStore.getDatabaseHandle();
    const inspectDb = gateway.platformStore.getStorageBackendMetadata().driver==="postgres"
      ? handle : new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rawRow = inspectDb
        .prepare(
          "SELECT body, attachments_json, retracted_at FROM im_messages WHERE message_id = ?",
        )
        .get(msg.message_id) as {
        readonly body: string;
        readonly attachments_json: string;
        readonly retracted_at: string | null;
      };
      expect(rawRow.body).toBe("");
      expect(rawRow.attachments_json).toBe("[]");
      expect(rawRow.retracted_at).toBeTruthy();
    } finally {
      if(inspectDb!==handle)inspectDb.close();
    }

    // Search returns 0 hits after retract (both message body and deleted upload excerpt)
    const searchAfter = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=EDITED_CONFIDENTIAL_4420",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(searchAfter.counts.messages).toBe(0);
    expect(searchAfter.counts.total).toBe(0);

    const uploadSearchAfter = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=RETRACT_UPLOAD_TOKEN_6109",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(uploadSearchAfter.counts.total).toBe(0);

    // Private upload returns 404 after physical deletion
    const rawAfter = await gateway.dispatch({
      method: "GET",
      path: upload.url,
      headers: { "x-actor-handle": "alice" },
    });
    expect(rawAfter.status).toBe(404);

    // Also verify DELETE /v1/platform/im/messages/:messageId works identically
    const msg2Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${thread.thread_id}/messages`,
      headers: { "x-actor-handle": "bob" },
      body: { body: "Bob 的待撤回消息 DELETE_ALIAS_8812" },
    });
    const msg2 = (msg2Res.body as { message: PlatformMessageView }).message;
    const delRes = await gateway.dispatch({
      method: "DELETE",
      path: `/v1/platform/im/messages/${msg2.message_id}`,
      headers: { "x-actor-handle": "bob" },
    });
    expect(delRes.status).toBe(200);
    expect((delRes.body as { message: PlatformMessageView }).message.is_retracted).toBe(
      true,
    );
  });

  it("4) isolates Saved Messages per human, collects messages/posts in one click, and losslessly hot-migrates pre-N3 SQLite DBs", async () => {
    const dbDir = createTempDir("saved-and-mig");
    const dbPath = path.join(dbDir, "platform.sqlite");

    // 4a. Build an authentic pre-Step-N3 SQLite database (no platform_uploads, no Step N3 columns)
    const legacy = new DatabaseSync(dbPath);
    const ts = "2026-12-01T10:00:00.000Z";
    try {
      legacy.exec(`
        CREATE TABLE platform_actors (
          actor_id TEXT PRIMARY KEY,
          handle TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL,
          avatar_hue INTEGER NOT NULL DEFAULT 210,
          avatar_emoji TEXT NOT NULL DEFAULT '🙂',
          bio TEXT NOT NULL DEFAULT '',
          role_title TEXT NOT NULL DEFAULT '',
          password_hash TEXT,
          is_demo_account INTEGER NOT NULL DEFAULT 0,
          owner_actor_id TEXT,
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
        CREATE TABLE im_threads (
          thread_id TEXT PRIMARY KEY,
          thread_kind TEXT NOT NULL,
          direct_pair_key TEXT UNIQUE,
          handle TEXT UNIQUE,
          title TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          avatar_hue INTEGER NOT NULL DEFAULT 205,
          avatar_emoji TEXT NOT NULL DEFAULT '💬',
          workspace_label TEXT,
          source_project_dir TEXT DEFAULT NULL,
          is_public INTEGER NOT NULL DEFAULT 0,
          bot_mode TEXT NOT NULL DEFAULT 'smart',
          collab_mode TEXT NOT NULL DEFAULT 'off',
          reviewer_bot_handle TEXT DEFAULT NULL,
          created_by_actor_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_message_at TEXT NOT NULL
        );
        CREATE TABLE im_members (
          thread_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'member',
          pinned INTEGER NOT NULL DEFAULT 0,
          muted INTEGER NOT NULL DEFAULT 0,
          last_read_seq INTEGER NOT NULL DEFAULT 0,
          joined_at TEXT NOT NULL,
          PRIMARY KEY (thread_id, actor_id)
        );
        CREATE TABLE im_messages (
          message_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          sender_actor_id TEXT NOT NULL,
          message_kind TEXT NOT NULL DEFAULT 'text',
          body TEXT NOT NULL,
          reply_to_message_id TEXT,
          forwarded_post_id TEXT,
          forwarded_message_id TEXT,
          mentions_json TEXT NOT NULL DEFAULT '[]',
          commands_json TEXT NOT NULL DEFAULT '[]',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          task_id TEXT,
          streaming_state TEXT NOT NULL DEFAULT 'final',
          client_message_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
        VALUES
          ('act_alice', 'alice', 'Alice', 'human', 1, '${ts}', '${ts}'),
          ('act_bob', 'bob', 'Bob', 'human', 1, '${ts}', '${ts}');
        INSERT INTO im_threads (thread_id, thread_kind, title, created_by_actor_id, created_at, updated_at, last_message_at)
        VALUES ('thr_legacy_grp', 'group', '老版本存量群', 'act_alice', '${ts}', '${ts}', '${ts}');
        INSERT INTO im_members (thread_id, actor_id, role, joined_at)
        VALUES ('thr_legacy_grp', 'act_alice', 'owner', '${ts}');
        INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body, created_at, updated_at)
        VALUES ('msg_legacy_01', 'thr_legacy_grp', 1, 'act_alice', '存量历史消息 LEGACY_PRESERVED_77', '${ts}', '${ts}');
      `);
    } finally {
      legacy.close();
    }

    // Reopen with BotCampApiGateway -> lossless hot migration preserves existing rows
    const gateway = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gateway);

    const threadsRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
    });
    expect(threadsRes.status).toBe(200);
    const aliceThreads = (threadsRes.body as { items: readonly PlatformThreadSummary[] }).items;
    expect(aliceThreads.some((t) => t.thread_id === "thr_legacy_grp")).toBe(true);

    const savedThread = aliceThreads.find((t) => t.is_saved_messages);
    expect(savedThread).toBeDefined();
    if (!savedThread) {
      throw new Error("Expected Alice's Saved Messages thread");
    }
    expect(savedThread.title).toBe("我的收藏");
    expect(savedThread.member_count).toBe(1);
    expect(savedThread.peer_actor).toBeNull();
    expect(savedThread.pinned).toBe(true);

    // Legacy message preserved intact
    const legacySearch = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=LEGACY_PRESERVED_77",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(legacySearch.counts.messages).toBe(1);

    // Create a Plaza post and collect both legacy message and Plaza post into Alice's Saved Messages
    const postRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: { "x-actor-handle": "bob" },
      body: {
        title: "BotCamp 收藏测试帖",
        body: "这是一条会被一键收藏到私密收藏夹的动态",
      },
    });
    const postId = (postRes.body as { post: { post_id: string } }).post.post_id;

    const collectMsgRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/saved/collect",
      headers: { "x-actor-handle": "alice" },
      body: {
        message_id: "msg_legacy_01",
        note: "ALICE_PRIVATE_SAVED_NOTE_3319",
      },
    });
    expect(collectMsgRes.status).toBe(201);
    const collectedMsg = (collectMsgRes.body as { message: PlatformMessageView })
      .message;
    expect(collectedMsg.forwarded_message?.message_id).toBe("msg_legacy_01");

    const collectPostRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/saved/collect",
      headers: { "x-actor-handle": "alice" },
      body: { post_id: postId },
    });
    expect(collectPostRes.status).toBe(201);
    const collectedPostMsg = (
      collectPostRes.body as { message: PlatformMessageView }
    ).message;
    expect(collectedPostMsg.forwarded_post?.post_id).toBe(postId);

    // Strict isolation: Bob gets 403 accessing Alice's Saved Messages thread
    const bobReadAliceSaved = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${savedThread.thread_id}/messages`,
      headers: { "x-actor-handle": "bob" },
    });
    expect(bobReadAliceSaved.status).toBe(403);

    // Bob gets 403 trying to collect Alice's private legacy group message
    const bobStealCollect = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/saved/collect",
      headers: { "x-actor-handle": "bob" },
      body: { message_id: "msg_legacy_01" },
    });
    expect(bobStealCollect.status).toBe(403);

    // Bob searching Alice's private saved note gets ZERO hits
    const bobSearchSaved = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=ALICE_PRIVATE_SAVED_NOTE_3319",
        headers: { "x-actor-handle": "bob" },
      })
    ).body as PlatformGlobalSearchResult;
    expect(bobSearchSaved.counts.total).toBe(0);
  });

  it("5) exposes all Step N3 React UI data-testid anchors and freshly built web bundle", () => {
    const imStageRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "components", "ImStage.tsx"),
      "utf8",
    );
    const sidebarRaw = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "apps",
        "web",
        "src",
        "client",
        "components",
        "ContextSidebar.tsx",
      ),
      "utf8",
    );

    for (const id of [
      "upload-file-btn",
      "file-upload-input",
      "save-message-btn",
      "pin-message-btn",
      "pinned-message-banner",
      "edit-message-btn",
      "retract-message-btn",
    ]) {
      expect(imStageRaw).toContain(`data-testid="${id}"`);
    }

    for (const id of ["global-search-input", "global-search-results"]) {
      expect(sidebarRaw).toContain(`data-testid="${id}"`);
    }

    expect(
      fs.existsSync(
        path.join(REPO_ROOT, "apps", "web", "dist", "client", "index.html"),
      ),
    ).toBe(true);
  });
});
