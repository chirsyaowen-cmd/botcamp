import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import type { ClaimedRunnerBotJob } from "./bot-job-worker.js";

export const DEFAULT_V55_TEXT_TIMEOUT_MS = 240_000;

/** Dedicated, explicitly enabled device settings. Never reuse an ambient CLI login or generic API key. */
export interface V55TextSettings {
  readonly localModel?: string;
  readonly localPort?: string;
  readonly openaiModel?: string;
  readonly openaiKey?: string;
  readonly anthropicKey?: string;
}

const instructions = "只根据本次项目快照完成任务，输出可供双方审阅的纯文本。不要执行命令、读写文件、调用工具或代表用户对外承诺。";

export function localTextRequest(model: string, prompt: string) {
  return {
    model, stream: false, tools: [], tool_choice: "none", max_tokens: 8192,
    messages: [{ role: "system", content: instructions }, { role: "user", content: prompt }],
  };
}

/** Only device settings can select the loopback model and port. Never forward Runner or provider headers. */
async function runLocalModel(
  prompt: string, settings: V55TextSettings, signal: AbortSignal, request: typeof fetch,
) {
  const model = settings.localModel?.trim();
  const port = settings.localPort?.trim();
  if (!model || !port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65_535) {
    throw new Error("Local text model unavailable");
  }
  const response = await request(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST", redirect: "error", credentials: "omit", signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(localTextRequest(model, prompt)),
  });
  if (!response.ok) throw new Error("Local text request failed");
  const result = await response.json() as {
    choices?: {
      finish_reason?: string;
      message?: { role?: string; content?: string; tool_calls?: unknown[]; function_call?: unknown };
    }[];
  };
  const first = result.choices?.[0];
  const message = first?.message;
  if (first?.finish_reason !== "stop" || message?.role !== "assistant" ||
      message.tool_calls?.length || message.function_call || typeof message.content !== "string") {
    throw new Error("Expected a completed text response");
  }
  return message.content;
}

/** The CLI sandbox alone still permits reading files, so Codex uses a separately enabled text model. */
async function runTextModel(
  prompt: string, settings: V55TextSettings, signal: AbortSignal, request: typeof fetch,
) {
  const model = settings.openaiModel?.trim();
  const key = settings.openaiKey?.trim();
  if (!key || !model) throw new Error("Text model unavailable");
  const response = await request("https://api.openai.com/v1/responses", {
    method: "POST", redirect: "error", signal,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model, instructions, input: prompt, store: false,
      tools: [], tool_choice: "none", max_output_tokens: 8192,
    }),
  });
  if (!response.ok) throw new Error("Text request failed");
  const result = await response.json() as {
    status?: string;
    output?: { type: string; role?: string; content?: { type: string; text?: string }[] }[];
  };
  if (result.status !== "completed" || !Array.isArray(result.output)) {
    throw new Error("Incomplete model response");
  }
  return result.output.flatMap((item) =>
    item.type === "message" && item.role === "assistant"
      ? (item.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? "")
      : [],
  ).join("\n");
}

async function runBareClaude(
  prompt: string, settings: V55TextSettings, signal: AbortSignal, executablePath: string,
) {
  const key = settings.anthropicKey?.trim();
  if (!key) throw new Error("Bare Claude unavailable");
  const home = mkdtempSync(path.join(tmpdir(), "botcamp-text-"));
  const cwd = path.join(home, "empty");
  try {
    mkdirSync(cwd, { mode: 0o555 });
    return await new Promise<string>((resolve, reject) => {
      const child = execFile("claude", [
        "--bare", "--print", "--output-format", "text", "--tools", "",
        "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
        "--permission-mode", "dontAsk", "--system-prompt", instructions,
      ], {
        cwd, signal, maxBuffer: 512 * 1024, killSignal: "SIGKILL",
        env: {
          PATH: executablePath, HOME: home, TMPDIR: home,
          CLAUDE_CONFIG_DIR: path.join(home, ".claude"), ANTHROPIC_API_KEY: key,
        },
      }, (error, stdout) => {
        if (error) reject(new Error("Bare Claude failed"));
        else resolve(stdout);
      });
      child.stdin?.on("error", () => reject(new Error("Text input refused")));
      child.stdin?.end(prompt);
    });
  } finally {
    // Only this per-attempt temporary directory exists. No user worktree is mounted.
    try { chmodSync(cwd, 0o700); } catch { /* directory creation may have failed */ }
    rmSync(home, { recursive: true, force: true });
  }
}

/** Never substitute the device's generic local model or an ambient CLI login. */
export async function runAssistantText(
  family: "codex" | "claude", prompt: string, settings: V55TextSettings,
  signal: AbortSignal, request: typeof fetch, executablePath: string,
) {
  signal.throwIfAborted();
  let output = family === "codex"
    ? await runTextModel(prompt, settings, signal, request)
    : await runBareClaude(prompt, settings, signal, executablePath);
  for (const key of [settings.openaiKey, settings.anthropicKey]) {
    if (key?.trim()) output = output.replaceAll(key.trim(), "[REDACTED]");
  }
  return output;
}

export async function executeV55Text(
  job: ClaimedRunnerBotJob, settings: V55TextSettings, signal: AbortSignal,
  request: typeof fetch, executablePath: string,
) {
  if (job.job_kind !== "v55_text" || job.permission_profile !== "read_only_probe" ||
      !job.v55_provider || (job.v55_provider !== "local" && job.v55_provider !== job.oar_runtime_family) ||
      (job.oar_runtime_family !== "codex" && job.oar_runtime_family !== "claude") ||
      !job.task_grant_token || !job.lease_epoch || !job.prompt.trim() || job.prompt.length > 64_000 ||
      job.task_id || job.thread_id || job.bot_message_id || job.source_project_dir ||
      job.reverse_mcp_token || job.input_file_manifests?.length ||
      (job.input_files_json && job.input_files_json !== "[]") || job.patch_manifest_json ||
      !(Date.parse(job.v55_expires_at ?? "") > Date.now())) {
    throw new Error("Invalid text-only execution envelope");
  }
  signal.throwIfAborted();
  const output = job.v55_provider === "local"
    ? await runLocalModel(job.prompt, settings, signal, request)
    : await runAssistantText(job.v55_provider, job.prompt, settings, signal, request, executablePath);
  signal.throwIfAborted();
  if (!output.trim() || output.length > 32_000) throw new Error("Invalid text output");
  let text = output;
  for (const secret of [settings.openaiKey, settings.anthropicKey, job.task_grant_token]) {
    if (secret?.trim()) text = text.replaceAll(secret.trim(), "[REDACTED]");
  }
  return redactSensitiveDiagnostics(text);
}
