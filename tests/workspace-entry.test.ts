import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

// Exercise the same built HTML, assets, HTTP adapter and persistent store as pnpm start.
async function start(home: string) {
  const child = spawn(process.execPath, ["scripts/start-workspace.mjs"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: home,
      PATH: process.env.PATH,
      PORT: "0",
      BOTCAMP_WORKSPACE_DB: join(home, "workspace.sqlite"),
    },
  });
  const exit = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
  };
  const output = createInterface({ input: child.stdout });
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += String(chunk);
  });
  try {
    const timeout = AbortSignal.timeout(12_000);
    const [line] = await Promise.race([
      once(output, "line", { signal: timeout }),
      exit.then(() => {
        throw Error("Workspace exited before startup: " + errors);
      }),
    ]);
    const match = /^BotCamp (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(String(line));
    if (!match) throw Error("Unexpected workspace address");
    const base = match[1];
    const request = (path: string, token?: string, body?: object) =>
      fetch(base + path, {
        signal: AbortSignal.timeout(5000),
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    return { base, request, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    output.close();
  }
}

it("serves the workspace, keeps a private draft across restart and rejects other accounts", async () => {
  const home = await mkdtemp(join(tmpdir(), "bc-workspace-"));
  try {
    const first = await start(home);
    const login = { handle: "workspace_writer", password: randomUUID() };
    let thread: string;
    try {
      const { request, base } = first;
      const page = await request("/");
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('data-platform="live"');
      const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      expect(files.some((name) => name?.endsWith(".js"))).toBe(true);
      expect(files.some((name) => name?.endsWith(".css"))).toBe(true);
      for (const path of files) expect((await request(String(path))).status).toBe(200);
      expect((await request("/licenses.txt")).status).toBe(200);
      expect((await request("/.botcamp-data/workspace.sqlite")).status).toBe(404);
      expect((await request("/v1/platform/events")).status).toBe(401);
      expect((await fetch(base + "/", { headers: { origin: "https://other.invalid" } })).status).toBe(403);
      const account = await request("/v1/platform/auth/register", undefined, {
        ...login,
        display_name: "Writer",
      });
      expect(account.ok).toBe(true);
      const { session_token: token } = await account.json();
      const turn = {
        main_id: "act_bot_doc_writer",
        client_message_id: randomUUID(),
        body: "写一封面试邀请，邀请小林周五下午2点参加上海办公室的设计师面试，落款为人事部。",
      };
      const send = async () => (await request("/v1/platform/im/main-agent/turn", token, turn)).json();
      thread = (await send()).thread_id;
      expect(thread).toBeTruthy();
      expect((await send()).thread_id).toBe(thread);
      expect((await request("/v1/platform/auth/logout", token, {})).ok).toBe(true);
      expect((await request("/v1/platform/auth/me", token)).status).toBe(401);
    } finally {
      await first.stop();
    }
    const second = await start(home);
    try {
      const { request } = second;
      const { session_token: token } = await (
        await request("/v1/platform/auth/login", undefined, login)
      ).json();
      const path = "/v1/platform/im/threads/" + thread + "/messages";
      const { tasks } = await (await request(path, token)).json();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].artifacts[0].content).toContain("周五下午2点");
      const peer = await request("/v1/platform/auth/register", undefined, {
        handle: "workspace_peer",
        password: randomUUID(),
        display_name: "Peer",
      });
      expect(peer.ok).toBe(true);
      const denied = await request(path, (await peer.json()).session_token);
      expect([403, 404]).toContain(denied.status);
      expect(await denied.text()).not.toContain("周五下午2点");
    } finally {
      await second.stop();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 30000);
