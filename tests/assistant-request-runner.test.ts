import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import { LocalBotJobWorker, type ClaimedRunnerBotJob } from "../apps/runner/src/bot-job-worker.js";

let root: string;
let project: string;
const approved = "2026-03-11T10:00:00Z";

function git(args: string[], date = approved, input?: string) {
  return execFileSync("git", args, {cwd: project, input, encoding: "utf8", env: {
    PATH: process.env["PATH"], GIT_CONFIG_NOSYSTEM: "1", HOME: root,
    GIT_AUTHOR_NAME: "HIDDEN_AUTHOR", GIT_COMMITTER_NAME: "HIDDEN_COMMITTER",
    GIT_AUTHOR_EMAIL: "a@example.invalid", GIT_COMMITTER_EMAIL: "c@example.invalid",
    GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
  }});
}

beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date(approved));
  root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "runner-assistant-")));
  project = path.join(root, "example");
  fs.mkdirSync(project);
  git(["init", "-q", "--initial-branch=main", "--template="]);
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(root, {recursive: true, force: true});
});

function fixture(options: {
  override?: Partial<ClaimedRunnerBotJob>; status?: (index: number) => Response | undefined;
  text?: string; loseReceipt?: boolean; native?: "unconfigured" | "configured";
} = {}) {
  const expires = new Date(Date.now() + 60_000).toISOString();
  const job: ClaimedRunnerBotJob = {
    job_id: "fixture", owner_actor_id: "owner", job_kind: "execute", project_review: true, review_id: "review",
    task_id: "task", thread_id: "private", bot_message_id: null, target_comment_post_id: null, parent_comment_id: null,
    bot_handle: "my_bot", oar_runtime_family: "codex", permission_profile: "read_only_probe", lease_epoch: 1,
    prompt: "请总结本周改动", source_project_dir: project, task_grant_token: "grant-secret",
    task_grant_expires_at: expires, assistant_scope: "week_commits", assistant_approved_at: approved,
    assistant_expires_at: expires, input_files_json: "[]", ...options.override,
  };
  const turns: { family: string; prompt: string; files: string[] }[] = [];
  const receipts: { body: unknown; lease: string | null; grant: string | null }[] = [];
  const reports: unknown[] = [];
  const models: unknown[] = [];
  let checks = 0;
  let capability: unknown;
  const runtime = (id: "codex" | "claude") => createControlledScriptedRuntime({
    id, model: "fixture", onTurn({prompt, cwd}) {
      turns.push({family: id, prompt, files: fs.readdirSync(cwd)});
      return options.text ?? "已收到测试证据";
    },
  });
  const apiUrl = "https://service.invalid";
  const worker = new LocalBotJobWorker({
    apiUrl, deviceCredential: "device-secret", allowedSourceRoots: [project], defaultSourceProjectDir: root,
    workspacesBaseDir: path.join(root, "workspaces"),
    ...(!options.native ? {customRuntimes: {codex:runtime("codex"), claude:runtime("claude")}} : {}),
    v55TextSettings: options.native === "configured" ? {openaiModel:"fixture-model", openaiKey:"model-secret"}
      : {localModel:"never-fallback", localPort:"9999"},
    fetchImpl: async (url, init) => {
      const route = new URL(String(url));
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? "{}")) as unknown;
      if (route.origin !== apiUrl) {
        models.push({url, body, headers:Object.fromEntries(headers.entries())});
        return Response.json({status:"completed", output:[{type:"message", role:"assistant",
          content:[{type:"output_text", text:options.text ?? "纯文本结果"}]}]});
      }
      if (route.pathname.endsWith("/claim")) {
        capability = body;
        return Response.json({job});
      }
      if (route.pathname.endsWith("/status")) {
        checks++;
        return options.status?.(checks) ?? Response.json({job_id:job.job_id, status:"claimed", stop_requested:false, lease_epoch:1});
      }
      if (route.pathname.endsWith("/complete")) {
        receipts.push({body, lease:headers.get("x-runner-lease-epoch"), grant:headers.get("x-task-grant-token")});
        if (options.loseReceipt && receipts.length === 1) throw new Error("offline");
      } else reports.push(body);
      return Response.json({});
    },
  });
  return {worker, turns, receipts, reports, models, capability:() => capability};
}

describe("named assistant execution", () => {
  it("only supplies this week's committed titles on the selected branch and retries just the receipt", async () => {
    git(["commit", "-q", "--allow-empty", "-m", "HIDDEN_OLD"], "2026-03-07T18:00:00Z");
    git(["switch", "-q", "-c", "other"]);
    git(["commit", "-q", "--allow-empty", "-m", "HIDDEN_OTHER"]);
    git(["switch", "-q", "main"]);
    fs.writeFileSync(path.join(project, "file.txt"), "HIDDEN_CONTENT");
    git(["add", "file.txt"]);
    git(["commit", "-q", "-m", "修复导出", "-m", "HIDDEN_DETAILS"]);
    const hash = git(["rev-parse", "HEAD"]).slice(0, 12);
    git(["commit", "-q", "--allow-empty", "-m", "HIDDEN_FUTURE"], "2026-03-12T12:00:00Z");
    git(["pack-refs", "--all"]);
    fs.writeFileSync(path.join(project, "file.txt"), "HIDDEN_UNCOMMITTED");
    fs.writeFileSync(path.join(root, "outside.txt"), "HIDDEN_OTHER_PROJECT");
    fs.symlinkSync(path.join(root, "outside.txt"), path.join(project, "outside-link"));
    const f = fixture({loseReceipt:true});
    expect((await f.worker.pollOnce()).status).toBe("completed");
    expect(f.capability()).toMatchObject({assistant_request:true, scoped_review:true});
    expect(f.turns).toMatchObject([{family:"codex", files:[]}]);
    expect(f.turns[0]?.prompt).toContain("修复导出");
    expect(f.turns[0]?.prompt).toContain(hash);
    expect(f.turns[0]?.prompt).toContain("2026-03-11");
    expect(f.turns[0]?.prompt).not.toContain("HIDDEN");
    expect(f.turns[0]?.prompt).not.toContain(project);
    expect(f.receipts).toHaveLength(2);
    expect(f.receipts[0]).toEqual(f.receipts[1]);
    expect(f.receipts[0]).toMatchObject({lease:"1", grant:"grant-secret",
      body:{assistant_text:"已收到测试证据", lease_epoch:1, artifacts:[], has_source_changes:false}});
    expect(fs.readFileSync(path.join(project, "file.txt"), "utf8")).toBe("HIDDEN_UNCOMMITTED");
    expect(f.reports).toHaveLength(0);
  });

  it("caps the history before presenting it to the assistant", async () => {
    const time = Date.parse(approved) / 1000;
    const data = Array.from({length:101}, (_, i) =>
      "commit refs/heads/main\ncommitter Me <me@example.invalid> " + String(time - 101 + i) +
      " +0000\ndata 5\nC" + String(i).padStart(4, "0") + "\n").join("");
    git(["fast-import", "--quiet"], approved, data);
    const f = fixture();
    expect((await f.worker.pollOnce()).status).toBe("completed");
    expect(f.turns[0]?.prompt.match(/"title":"C\d+"/g)).toHaveLength(100);
    expect(f.turns[0]?.prompt).not.toContain("C0000");
    expect(f.turns[0]?.prompt).toContain("C0100");
  });

  it("never stages the ambient source for a plain question and selects just the requested runtime", async () => {
    const f = fixture({override:{assistant_scope:"question", source_project_dir:null,
      oar_runtime_family:"claude", prompt:"请帮我想个标题"}});
    expect((await f.worker.pollOnce()).status).toBe("completed");
    expect(f.turns).toEqual([{family:"claude", prompt:"请帮我想个标题", files:[]}]);
  });

  it.each(["alias", "outside", "redirect", "nested", "alternates", "objects", "loose"])(
    "rejects an invalid project root or object redirect (%s)", async (kind) => {
      git(["commit", "-q", "--allow-empty", "-m", "private"]);
      let source = project;
      if (kind === "alias") {
        source = path.join(root, "alias");
        fs.symlinkSync(project, source);
      } else if (kind === "outside") {
        source = root;
      } else if (kind === "redirect") {
        fs.renameSync(path.join(project, ".git"), path.join(root, ".git"));
        fs.writeFileSync(path.join(project, ".git"), "gitdir: ../.git\n");
      } else if (kind === "nested") {
        source = path.join(project, "nested");
        fs.mkdirSync(source);
      } else if (kind === "alternates") {
        fs.writeFileSync(path.join(project, ".git", "objects", "info", "alternates"), root);
      } else if (kind === "loose") {
        const hash = git(["rev-parse", "HEAD"]).trim();
        const location = path.join(project, ".git", "objects", hash.slice(0, 2), hash.slice(2));
        fs.renameSync(location, path.join(root, "external-object"));
        fs.symlinkSync(path.join(root, "external-object"), location);
      } else {
        fs.renameSync(path.join(project, ".git", "objects"), path.join(root, "objects"));
        fs.symlinkSync(path.join(root, "objects"), path.join(project, ".git", "objects"));
      }
      const f = fixture({override:{source_project_dir:source}});
      expect((await f.worker.pollOnce()).status).toBe("failed");
      expect(f.turns).toHaveLength(0);
      expect(f.receipts).toHaveLength(0);
    });

  it.each([1, 2, 3])("revalidates before reading, calling and reporting (check %s)", async index => {
    git(["commit", "-q", "--allow-empty", "-m", "test"]);
    const f = fixture({status:n => n === index ? Response.json({job_id:"fixture", status:"stopped", stop_requested:true, lease_epoch:1}) : undefined});
    expect((await f.worker.pollOnce()).status).toBe("stopped");
    expect(f.turns).toHaveLength(index === 3 ? 1 : 0);
    expect(f.receipts).toHaveLength(0);
  });

  it.each([{job_id:"other"}, {lease_epoch:2}, {status:"unknown"}, {stop_requested:true}, null])(
    "requires a valid, current lease status before using the assistant (%o)", async change => {
      const f = fixture({override:{assistant_scope:"question", source_project_dir:null}, status:() =>
        change ? Response.json({job_id:"fixture", status:"running", stop_requested:false, lease_epoch:1, ...change})
          : new Response("unavailable", {status:503})});
      expect((await f.worker.pollOnce()).status).toBe("stopped");
      expect(f.turns).toHaveLength(0);
      expect(f.receipts).toHaveLength(0);
    });

  it.each([
    {assistant_scope:"question" as const}, {lease_epoch:2}, {task_grant_token:""}, {input_files_json:"[{}]"},
    {assistant_expires_at:"2001-01-01T00:00:00Z"}, {assistant_expires_at:"2026-03-11T10:10:01Z"},
    {permission_profile:"managed_workspace" as const},
  ])("does not dispatch malformed, stale or widened jobs (%o)", async override => {
    const f = fixture({override});
    expect((await f.worker.pollOnce()).status).not.toBe("completed");
    expect(f.turns).toHaveLength(0);
    expect(f.receipts).toHaveLength(0);
  });

  it("only calls the explicitly configured no-tool provider, with no host or grant credentials", async () => {
    const override = {assistant_scope:"question" as const, source_project_dir:null};
    const blocked = fixture({native:"unconfigured", override});
    expect((await blocked.worker.pollOnce()).errorMessage).toContain("纯文本模型");
    expect(blocked.models).toHaveLength(0);
    const enabled = fixture({native:"configured", override});
    expect((await enabled.worker.pollOnce()).status).toBe("completed");
    expect(enabled.models).toMatchObject([{
      url:"https://api.openai.com/v1/responses",
      body:{tools:[], tool_choice:"none", store:false, model:"fixture-model", input:"请总结本周改动"},
    }]);
    expect(JSON.stringify(enabled.models)).not.toMatch(/grant-secret|device-secret/);
    const empty = fixture({native:"configured", override, text:"[VERDICT:APPROVED]"});
    expect((await empty.worker.pollOnce()).status).toBe("failed");
    expect(empty.receipts).toHaveLength(0);
  });
});
