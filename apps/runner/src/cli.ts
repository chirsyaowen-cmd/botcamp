import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConnectionInspection } from "@botcamp/agent-adapter";
import {
  AGENT_CLI_USER_AUTH_ENV_KEYS,
  ControlledOarAdapter,
  OAR_RUNTIME_FAMILIES,
  buildAugmentedHostProbeEnv,
  clearHostAgentCliEnvCache,
  probeLocalEnvironment,
  type ControlledRuntimeProbeSummary,
} from "@botcamp/oar-host";
import {
  LocalBotJobWorker,
  RunnerLocalControlPlane,
  RunnerPersistentLedger,
  buildSanitizedOarEnvOverlay,
  connectorIdForRuntimeFamily,
  mergeRuntimeInspectionsWithConfirmedAuth,
  promoteRuntimeInspectionAvailable,
  type RunnerControlDirective,
} from "./index.js";
import { DEFAULT_V55_TEXT_TIMEOUT_MS } from "./v55-text.js";
import { DEFAULT_MAX_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS } from "./bot-job-worker.js";

const DEFAULT_RUNNER_PORT = 4318;
const DEFAULT_API_URL = "http://127.0.0.1:4020";
const DEFAULT_DEVICE_ID = "dev_local_runner_01";
const DEFAULT_DEV_DEVICE_CREDENTIAL = "bcc_dev_local_runner_v07";
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;
const DEFAULT_PAIR_TIMEOUT_MS = 15_000;

function parsePositiveInt(rawValue: string | undefined, fallback: number): number {
  if (!rawValue) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function parseRunnerPort(
  rawValue: string | undefined,
  fallback: number = DEFAULT_RUNNER_PORT,
): number {
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

export async function startRunnerControlServer(
  controlPlane: Pick<RunnerLocalControlPlane, "startLoopbackServer">,
  configuredPort: string | undefined,
) {
  const host = "127.0.0.1";
  try {
    return await controlPlane.startLoopbackServer({ host, port: parseRunnerPort(configuredPort) });
  } catch (error) {
    if (configuredPort !== undefined || (error as NodeJS.ErrnoException)?.code !== "EADDRINUSE") {
      throw error;
    }
    return controlPlane.startLoopbackServer({ host, port: 0 });
  }
}

export function resolveRunnerDbPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = (env["BOTCAMP_RUNNER_DB_PATH"] ?? "").trim();
  if (explicit.length > 0) {
    return explicit === ":memory:" ? ":memory:" : path.resolve(explicit);
  }
  const stateDir = (env["BOTCAMP_RUNNER_STATE_DIR"] ?? "").trim();
  if (stateDir.length > 0) {
    return path.join(path.resolve(stateDir), "runner-ledger.sqlite");
  }
  return path.join(os.homedir(), ".botcamp", "runner-ledger.sqlite");
}

export function parseAllowedSourceRoots(
  rawValue: string | undefined,
): readonly string[] {
  if (!rawValue || rawValue.trim().length === 0) {
    return Object.freeze([]);
  }
  const roots = rawValue
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => path.resolve(entry));
  return Object.freeze(roots);
}

export function formatRunnerCliUsage(): string {
  return [
    "BotCamp Local Runner CLI",
    "",
    "Usage:",
    "  node apps/runner/dist/cli.js [--api-url <url>] [options]",
    "  node apps/runner/dist/cli.js [--api-url <url>] pair <short_code|offer_uri> [--once]",
    "",
    "Options:",
    "  -h, --help          Show this help message and exit",
    "  --api-url <url>     Explicit target BotCamp API URL",
    "  --once              Exit after completing device pairing",
    "",
    "Environment variables:",
    `  BOTCAMP_API_URL                     API gateway URL (defaults to saved ~/.botcamp/runner-pairing.json api_url, or ${DEFAULT_API_URL})`,
    `  BOTCAMP_RUNNER_PORT                 Loopback control port, 0 for ephemeral (default: ${String(DEFAULT_RUNNER_PORT)}, automatic fallback if busy)`,
    "  BOTCAMP_RUNNER_DB_PATH              SQLite ledger path or ':memory:' (default: ~/.botcamp/runner-ledger.sqlite)",
    "  BOTCAMP_RUNNER_STATE_DIR            Directory for default runner-ledger.sqlite",
    "  BOTCAMP_RUNNER_PAIR_FILE            Paired credential JSON path (default: ~/.botcamp/runner-pairing.json)",
    "  BOTCAMP_RUNNER_WORKSPACES_DIR       Isolated attempt workspaces root",
    "  BOTCAMP_RUNNER_SOURCE_DIR           Optional default source project directory",
    "  BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS Optional PATH-delimited allowlist of permitted source roots",
    "  BOTCAMP_OAR_ORIENT_DEPTH            'account' (default) or 'local'",
    `  BOTCAMP_V55_TEXT_TIMEOUT_MS         Text inference timeout in ms (default: ${String(DEFAULT_V55_TEXT_TIMEOUT_MS)}, capped by grant expiry)`,
    `  BOTCAMP_RUNNER_HEARTBEAT_MS         Heartbeat interval in ms (default: ${String(DEFAULT_HEARTBEAT_INTERVAL_MS)})`,
    `  BOTCAMP_RUNNER_JOB_POLL_MS          Initial idle claim interval in ms (default: ${String(DEFAULT_POLL_INTERVAL_MS)})`,
    `  BOTCAMP_RUNNER_JOB_POLL_MAX_MS      Idle backoff cap in ms (default: ${String(DEFAULT_MAX_POLL_INTERVAL_MS)}, at least the initial interval)`,
  ].join("\n");
}

const RUNNER_USER_CLI_ENV_ALLOWLIST: ReadonlySet<string> = new Set<string>([
  ...AGENT_CLI_USER_AUTH_ENV_KEYS,
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GEMINI_CLI_HOME",
  "QWEN_HOME",
  "QODER_HOME",
  "DSH_HOME",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_DIR",
  "KIMI_INSTALL_DIR",
  "SSH_AUTH_SOCK",
]);

async function buildProbeEnv(
  forceShellRefresh = false,
): Promise<Readonly<Record<string, string | null>>> {
  if (forceShellRefresh) {
    clearHostAgentCliEnvCache();
  }
  const hostDiscovered = await buildAugmentedHostProbeEnv(undefined, {
    forceShellRefresh,
  });
  return buildSanitizedOarEnvOverlay(
    hostDiscovered,
    process.env,
    RUNNER_USER_CLI_ENV_ALLOWLIST,
  );
}

async function probeLocalRuntimes(
  orientDepth: "local" | "account",
  options?: { readonly forceShellRefresh?: boolean },
): Promise<{
  readonly inspections: readonly ConnectionInspection[];
  readonly probeEnv: Readonly<Record<string, string | null>>;
}> {
  const env = await buildProbeEnv(options?.forceShellRefresh === true);
  const preferredCwd = (process.env["BOTCAMP_RUNNER_WORKSPACES_DIR"] ?? "").trim();
  let cwd = os.tmpdir();
  if (preferredCwd.length > 0) {
    try {
      fs.mkdirSync(preferredCwd, { recursive: true });
      fs.accessSync(preferredCwd, fs.constants.W_OK);
      cwd = preferredCwd;
    } catch {
      cwd = os.tmpdir();
    }
  }

  // Batch-orient all 18 mainstream Agent CLIs concurrently in one bounded OAR pass!
  const batchedSnapshot = await probeLocalEnvironment({
    runtimes: OAR_RUNTIME_FAMILIES,
    depth: orientDepth,
    env,
    timeoutMs: 12_000,
  });
  const summaryById = new Map<string, ControlledRuntimeProbeSummary>(
    batchedSnapshot.runtimes.map((entry) => [entry.id, entry]),
  );

  const adapters = OAR_RUNTIME_FAMILIES.map(
    (family) =>
      new ControlledOarAdapter({
        runtimeFamily: family,
        orientDepth,
        probeRuntime: async () => summaryById.get(family) ?? null,
        launchConfig: {
          cwd,
          ...(family === "codex" ? { nativePermissions: "inherit" as const } : {}),
          ...(family === "claude" ? { claudePermissionMode: "plan" as const } : {}),
          env,
        },
      }),
  );

  // Also apply supplemental credential-store/env checks at `account` depth
  const rawInspections = await Promise.all(
    adapters.map(async (adapter, idx) => {
      const family = OAR_RUNTIME_FAMILIES[idx] ?? "codex";
      const conn = await adapter.inspectConnection();
      if (
        orientDepth === "account" &&
        conn.runtime_installed &&
        !conn.authenticated &&
        conn.state === "needs_login"
      ) {
        const { evaluateSupplementalRuntimeAuth } = await import(
          "@botcamp/oar-host"
        );
        const supp = evaluateSupplementalRuntimeAuth(family, env);
        if (supp.authenticated) {
          return Object.freeze({
            ...conn,
            state: "available" as const,
            authenticated: true,
            model_ready: true,
          });
        }
      }
      return conn;
    }),
  );

  return {
    inspections: Object.freeze(rawInspections),
    probeEnv: env,
  };
}

export interface SavedRunnerPairRecord {
  readonly device_id: string;
  readonly credential_token: string;
  readonly owner_handle?: string;
  readonly api_url?: string;
  readonly paired_at?: string;
}

export function normalizeRunnerApiUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function isLocalEmbeddedDesktopToken(
  token: string | undefined,
): boolean {
  const trimmed = (token ?? "").trim();
  if (trimmed.length === 0) {
    return false;
  }
  return (
    trimmed.startsWith("bcc_mac_") ||
    trimmed === DEFAULT_DEV_DEVICE_CREDENTIAL ||
    trimmed.startsWith("bcc_dev_local_runner")
  );
}

export function isRemoteRunnerApiUrl(apiUrl: string): boolean {
  try {
    const parsed = new URL(apiUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host !== "127.0.0.1" &&
      host !== "localhost" &&
      host !== "::1" &&
      host !== "[::1]"
    );
  } catch {
    return false;
  }
}

export function resolveRunnerPairFilePath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir: string = os.homedir(),
): string {
  const custom = (env["BOTCAMP_RUNNER_PAIR_FILE"] ?? "").trim();
  if (custom.length > 0) {
    return path.resolve(custom);
  }
  return path.join(homeDir, ".botcamp", "runner-pairing.json");
}

function resolveLegacyRunnerPairFilePath(
  homeDir: string = os.homedir(),
): string {
  return path.join(homeDir, ".botcamp-runner-device.json");
}

export function loadSavedRunnerPairRecord(
  pairFilePath: string,
): SavedRunnerPairRecord | null {
  try {
    if (!fs.existsSync(pairFilePath)) {
      return null;
    }
    const raw = fs.readFileSync(pairFilePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const deviceId =
      typeof parsed["device_id"] === "string" ? parsed["device_id"].trim() : "";
    const credentialToken =
      typeof parsed["credential_token"] === "string"
        ? parsed["credential_token"].trim()
        : "";
    if (deviceId.length === 0 || credentialToken.length === 0) {
      return null;
    }
    return {
      device_id: deviceId,
      credential_token: credentialToken,
      ...(typeof parsed["owner_handle"] === "string"
        ? { owner_handle: parsed["owner_handle"] }
        : {}),
      ...(typeof parsed["api_url"] === "string" &&
      parsed["api_url"].trim().length > 0
        ? { api_url: normalizeRunnerApiUrl(parsed["api_url"]) }
        : {}),
      ...(typeof parsed["paired_at"] === "string"
        ? { paired_at: parsed["paired_at"] }
        : {}),
    };
  } catch {
    return null;
  }
}

export interface ParsedRunnerCliArgs {
  readonly help: boolean;
  readonly once: boolean;
  readonly apiUrlFlag: string | null;
  readonly positionalArgs: readonly string[];
}

export function parseRunnerCliArgs(
  rawArgs: readonly string[],
): ParsedRunnerCliArgs {
  const cliArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  let help = false;
  let once = false;
  let apiUrlFlag: string | null = null;
  const positionalArgs: string[] = [];

  for (let i = 0; i < cliArgs.length; i += 1) {
    const arg = cliArgs[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--once") {
      once = true;
      continue;
    }
    if (arg === "--api-url") {
      const next = (cliArgs[i + 1] ?? "").trim();
      if (next.length === 0 || next.startsWith("-")) {
        throw new Error("--api-url requires a non-empty URL argument.");
      }
      apiUrlFlag = normalizeRunnerApiUrl(next);
      i += 1;
      continue;
    }
    if (arg.startsWith("--api-url=")) {
      const val = arg.slice("--api-url=".length).trim();
      if (val.length === 0) {
        throw new Error("--api-url requires a non-empty URL argument.");
      }
      apiUrlFlag = normalizeRunnerApiUrl(val);
      continue;
    }
    if (!arg.startsWith("-")) {
      positionalArgs.push(arg);
    }
  }

  return Object.freeze({
    help,
    once,
    apiUrlFlag,
    positionalArgs: Object.freeze(positionalArgs),
  });
}

export interface ResolvedRunnerStartupConfig {
  readonly apiUrl: string;
  readonly pairFilePath: string;
  readonly deviceId: string;
  readonly deviceCredential: string;
  readonly pairedRecord: SavedRunnerPairRecord | null;
}

export function resolveRunnerStartupConfig(params?: {
  readonly apiUrlFlag?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}): ResolvedRunnerStartupConfig {
  const env = params?.env ?? process.env;
  const homeDir = params?.homeDir ?? os.homedir();
  const hasCustomPairFileEnv =
    (env["BOTCAMP_RUNNER_PAIR_FILE"] ?? "").trim().length > 0;
  const pairFilePath = resolveRunnerPairFilePath(env, homeDir);
  const defaultHomePairFile = path.join(
    homeDir,
    ".botcamp",
    "runner-pairing.json",
  );
  const legacyHomePairFile = resolveLegacyRunnerPairFilePath(homeDir);

  const explicitEnvApiUrl = (env["BOTCAMP_API_URL"] ?? "").trim();
  const explicitApiUrl =
    params?.apiUrlFlag && params.apiUrlFlag.trim().length > 0
      ? normalizeRunnerApiUrl(params.apiUrlFlag)
      : explicitEnvApiUrl.length > 0
        ? normalizeRunnerApiUrl(explicitEnvApiUrl)
        : null;

  let savedRecord = loadSavedRunnerPairRecord(pairFilePath);
  if (!savedRecord && !hasCustomPairFileEnv) {
    savedRecord = loadSavedRunnerPairRecord(legacyHomePairFile);
  }
  if (
    !savedRecord &&
    hasCustomPairFileEnv &&
    explicitApiUrl !== null &&
    isRemoteRunnerApiUrl(explicitApiUrl) &&
    pairFilePath !== defaultHomePairFile
  ) {
    const candidateHomeRecord = loadSavedRunnerPairRecord(defaultHomePairFile);
    if (
      candidateHomeRecord?.api_url &&
      normalizeRunnerApiUrl(candidateHomeRecord.api_url) === explicitApiUrl
    ) {
      savedRecord = candidateHomeRecord;
    }
  }

  const apiUrl =
    explicitApiUrl ??
    (savedRecord?.api_url && savedRecord.api_url.trim().length > 0
      ? normalizeRunnerApiUrl(savedRecord.api_url)
      : DEFAULT_API_URL);

  const savedApiUrl =
    savedRecord?.api_url && savedRecord.api_url.trim().length > 0
      ? normalizeRunnerApiUrl(savedRecord.api_url)
      : null;
  const savedMatchesTargetApi =
    savedRecord !== null && (savedApiUrl === null || savedApiUrl === apiUrl);

  const envCred = (env["BOTCAMP_DEVICE_CREDENTIAL"] ?? "").trim();
  const devEnvCred = (env["BOTCAMP_DEV_DEVICE_CREDENTIAL"] ?? "").trim();
  const envCredIsEmptyOrLocalEmbedded =
    envCred.length === 0 || isLocalEmbeddedDesktopToken(envCred);
  const devCredIsEmptyOrLocalEmbedded =
    devEnvCred.length === 0 || isLocalEmbeddedDesktopToken(devEnvCred);

  const preferPairedRecord =
    savedMatchesTargetApi &&
    savedRecord !== null &&
    envCredIsEmptyOrLocalEmbedded &&
    (envCred.length > 0 || devCredIsEmptyOrLocalEmbedded);

  const effectivePairedRecord =
    preferPairedRecord && savedRecord !== null ? savedRecord : null;

  const deviceId =
    effectivePairedRecord?.device_id ||
    (env["BOTCAMP_DEVICE_ID"] ?? DEFAULT_DEVICE_ID).trim() ||
    DEFAULT_DEVICE_ID;
  const deviceCredential = (
    effectivePairedRecord?.credential_token ||
    envCred ||
    devEnvCred ||
    DEFAULT_DEV_DEVICE_CREDENTIAL
  ).trim();

  return Object.freeze({
    apiUrl,
    pairFilePath,
    deviceId,
    deviceCredential,
    pairedRecord: effectivePairedRecord,
  });
}

export function clearSavedRunnerPairRecord(
  pairFilePath: string,
  expectedDeviceId?: string | null,
): boolean {
  try {
    if (!fs.existsSync(pairFilePath)) {
      return false;
    }
    if (expectedDeviceId && expectedDeviceId.trim().length > 0) {
      const existing = loadSavedRunnerPairRecord(pairFilePath);
      if (existing && existing.device_id !== expectedDeviceId.trim()) {
        return false;
      }
    }
    fs.unlinkSync(pairFilePath);
    return true;
  } catch {
    return false;
  }
}

export async function exchangeRunnerPairShortCode(params: {
  readonly apiUrl: string;
  readonly shortCodeOrOffer: string;
  readonly pairFilePath: string;
  readonly fetchImpl?: typeof fetch;
  readonly fetchTimeoutMs?: number;
}): Promise<SavedRunnerPairRecord> {
  const trimmed = params.shortCodeOrOffer.trim();
  const isUriOrOffer = trimmed.includes("#offer=") || trimmed.startsWith("bcoffer_");
  const requestBody = isUriOrOffer
    ? { offer_token: trimmed, device_label: os.hostname() }
    : { short_code: trimmed, device_label: os.hostname() };

  const doFetch = params.fetchImpl ?? fetch;
  const timeoutMs = Math.max(100, params.fetchTimeoutMs ?? DEFAULT_PAIR_TIMEOUT_MS);

  // Pre-verify writable `0o600` temp file BEFORE redeeming the one-time pairing code (`r07_a` #10)!
  const pairDir = path.dirname(params.pairFilePath);
  fs.mkdirSync(pairDir, { recursive: true, mode: 0o700 });
  const tmpPath = `${params.pairFilePath}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`;
  let tmpFd: number | null = fs.openSync(
    tmpPath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
    0o600,
  );
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // Ignore chmod on filesystems without POSIX mode bits
  }

  let mintedCredentialToken: string | null = null;
  let renamed = false;

  try {
    const response = await doFetch(`${params.apiUrl}/v1/runner/pair-exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text.trim().length > 0) {
      try {
        const candidate = JSON.parse(text) as unknown;
        if (
          candidate !== null &&
          typeof candidate === "object" &&
          !Array.isArray(candidate)
        ) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {
        if (!response.ok) {
          const snippet = text.trim().replace(/\s+/g, " ").slice(0, 160);
          throw new Error(
            `Pair exchange failed with HTTP ${String(response.status)}${snippet.length > 0 ? `: ${snippet}` : ""}`,
          );
        }
        throw new Error(
          `Pair exchange returned non-JSON response (HTTP ${String(response.status)}).`,
        );
      }
    }
    if (!response.ok) {
      const errMessage =
        parsed["error"] !== null &&
        typeof parsed["error"] === "object" &&
        typeof (parsed["error"] as { message?: unknown }).message === "string"
          ? (parsed["error"] as { message: string }).message
          : `Pair exchange failed with HTTP ${String(response.status)}`;
      throw new Error(errMessage);
    }

    const deviceId =
      typeof parsed["device_id"] === "string" ? parsed["device_id"].trim() : "";
    const credentialToken =
      typeof parsed["credential_token"] === "string"
        ? parsed["credential_token"].trim()
        : "";
    const ownerHandle =
      typeof parsed["owner_handle"] === "string"
        ? parsed["owner_handle"].trim()
        : "";
    if (deviceId.length === 0 || credentialToken.length === 0) {
      throw new Error(
        "Pair exchange response missing device_id or credential_token.",
      );
    }
    mintedCredentialToken = credentialToken;

    const record: SavedRunnerPairRecord = {
      device_id: deviceId,
      credential_token: credentialToken,
      owner_handle: ownerHandle,
      api_url: params.apiUrl,
      paired_at: new Date().toISOString(),
    };

    const serialized = `${JSON.stringify(record, null, 2)}\n`;
    fs.writeFileSync(tmpFd, serialized, { encoding: "utf8" });
    try {
      fs.fsyncSync(tmpFd);
    } catch {
      // Ignore fsync errors on virtual filesystems
    }
    fs.closeSync(tmpFd);
    tmpFd = null;
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod on filesystems that do not support POSIX mode bits
    }
    fs.renameSync(tmpPath, params.pairFilePath);
    renamed = true;
    try {
      fs.chmodSync(params.pairFilePath, 0o600);
    } catch {
      // Ignore chmod on filesystems that do not support POSIX mode bits
    }

    console.log(
      JSON.stringify({
        event: "botcamp_runner_paired",
        device_id: record.device_id,
        owner_handle: record.owner_handle,
        pair_file: params.pairFilePath,
        api_url: params.apiUrl,
        timestamp: record.paired_at,
      }),
    );

    return record;
  } catch (err) {
    if (mintedCredentialToken !== null && !renamed) {
      // Local persistence failed after redeeming -> best-effort revoke orphaned device credential!
      try {
        await doFetch(`${params.apiUrl}/v1/runner/disconnect`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-device-credential": mintedCredentialToken,
          },
          body: JSON.stringify({ reason: "pair_credential_save_failed" }),
          signal: AbortSignal.timeout(Math.min(timeoutMs, 5_000)),
        });
      } catch {
        // Best-effort revocation
      }
    }
    throw err;
  } finally {
    if (tmpFd !== null) {
      try {
        fs.closeSync(tmpFd);
      } catch {
        // Ignore close errors
      }
    }
    if (!renamed) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore temp file cleanup errors
      }
    }
  }
}

async function main(): Promise<void> {
  const parsedArgs = parseRunnerCliArgs(process.argv.slice(2));
  if (parsedArgs.help) {
    console.log(formatRunnerCliUsage());
    return;
  }

  let dbPath = resolveRunnerDbPath(process.env);
  if (dbPath !== ":memory:") {
    try {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    } catch {
      dbPath = ":memory:";
    }
  }
  let startupConfig = resolveRunnerStartupConfig({
    apiUrlFlag: parsedArgs.apiUrlFlag,
    env: process.env,
  });

  if (
    parsedArgs.positionalArgs[0] === "pair" &&
    parsedArgs.positionalArgs[1]
  ) {
    const exchanged = await exchangeRunnerPairShortCode({
      apiUrl: startupConfig.apiUrl,
      shortCodeOrOffer: parsedArgs.positionalArgs[1],
      pairFilePath: startupConfig.pairFilePath,
    });
    if (parsedArgs.once) {
      return;
    }
    startupConfig = Object.freeze({
      ...startupConfig,
      deviceId: exchanged.device_id,
      deviceCredential: exchanged.credential_token,
      pairedRecord: exchanged,
    });
  }

  const { apiUrl, deviceId, deviceCredential } = startupConfig;
  const orientDepth: "local" | "account" =
    process.env["BOTCAMP_OAR_ORIENT_DEPTH"] === "local" ? "local" : "account";
  const heartbeatIntervalMs = parsePositiveInt(
    process.env["BOTCAMP_RUNNER_HEARTBEAT_MS"],
    DEFAULT_HEARTBEAT_INTERVAL_MS,
  );
  const workspacesBaseDir =
    (process.env["BOTCAMP_RUNNER_WORKSPACES_DIR"] ?? "").trim() ||
    path.join(os.tmpdir(), "botcamp-runner-workspaces");
  const defaultSourceProjectDir =
    (process.env["BOTCAMP_RUNNER_SOURCE_DIR"] ?? "").trim() || null;
  const allowedSourceRoots = parseAllowedSourceRoots(
    process.env["BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS"],
  );
  const debugPrintToken =
    process.env["BOTCAMP_RUNNER_DEBUG_PRINT_TOKEN"] === "true";

  const ledger = new RunnerPersistentLedger(dbPath);
  const controlPlane = new RunnerLocalControlPlane({
    ledger,
    deployment_url: apiUrl,
    device_id: deviceId,
    initial_cloud_online: false,
  });

  const loopback = await startRunnerControlServer(controlPlane, process.env["BOTCAMP_RUNNER_PORT"]);

  const confirmedReadyConnectors = new Set<string>();
  const initialProbe = await probeLocalRuntimes(orientDepth);
  let latestProbeEnv = initialProbe.probeEnv;
  let latestInspections: readonly ConnectionInspection[] =
    mergeRuntimeInspectionsWithConfirmedAuth(
      initialProbe.inspections,
      confirmedReadyConnectors,
    );

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;
  let botJobWorkerRef: LocalBotJobWorker | null = null;

  const stopHeartbeatTimer = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const handleControlDirective = async (
    directive: RunnerControlDirective,
    reprobeId?: string,
  ): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    if (directive === "pause") {
      controlPlane.pauseAcceptingDispatches();
      await sendHeartbeatOnce(false, false);
      return;
    }
    if (directive === "resume") {
      controlPlane.resumeAcceptingDispatches();
      botJobWorkerRef?.wakeForQueuedJob();
      await sendHeartbeatOnce(false, false);
      return;
    }
    if (directive === "emergency_stop") {
      botJobWorkerRef?.abortAllActiveJobs("remote_emergency_stop");
      try {
        await controlPlane.triggerEmergencyStop("remote_emergency_stop");
      } catch {
        // Non-fatal stop error
      }
      await sendHeartbeatOnce(false, false);
      return;
    }
    if (directive === "reprobe") {
      let succeeded = false;
      try {
        const deepProbe = await probeLocalRuntimes("account", {
          forceShellRefresh: true,
        });
        if (!shuttingDown) {
          latestProbeEnv = deepProbe.probeEnv;
          botJobWorkerRef?.updateExecutionEnv(deepProbe.probeEnv);
          // Account-depth results supersede successful logins remembered by
          // the lightweight probe, including a logout on this machine.
          confirmedReadyConnectors.clear();
          latestInspections = mergeRuntimeInspectionsWithConfirmedAuth(
            deepProbe.inspections,
            confirmedReadyConnectors,
          );
          succeeded = true;
        }
      } catch {
        // Keep last inspections on transient probe error
      }
      await sendHeartbeatOnce(false, false, reprobeId ? {reprobe_id: reprobeId, reprobe_ok: succeeded} : undefined);
    }
  };

  const sendHeartbeatOnce = async (
    reprobe: boolean,
    processDirectives = true,
    receipt?: {reprobe_id: string; reprobe_ok: boolean},
  ): Promise<boolean> => {
    if (shuttingDown) {
      return false;
    }
    const status = controlPlane.getStatusSnapshot();
    if (status.connection_state === "disconnected") {
      return false;
    }
    if (reprobe && !status.paused_locally) {
      try {
        // Periodic heartbeat probes at lightweight `"local"` depth while `mergeRuntimeInspectionsWithConfirmedAuth`
        // preserves `available` for already-verified runtimes and drops any uninstalled runtime immediately!
        const freshProbe = await probeLocalRuntimes("local");
        latestProbeEnv = freshProbe.probeEnv;
        botJobWorkerRef?.updateExecutionEnv(freshProbe.probeEnv);
        // If a brand-new CLI binary just appeared (`needs_login` and not yet checked at account depth),
        // upgrade with a targeted `account` check!
        const prevInstalled = new Set(
          latestInspections
            .filter((i) => i.runtime_installed)
            .map((i) => i.connector_id),
        );
        const sawNewlyInstalled = freshProbe.inspections.some(
          (i) => i.runtime_installed && !prevInstalled.has(i.connector_id),
        );
        const effectiveFresh = sawNewlyInstalled
          ? (await probeLocalRuntimes("account")).inspections
          : freshProbe.inspections;
        latestInspections = mergeRuntimeInspectionsWithConfirmedAuth(
          effectiveFresh,
          confirmedReadyConnectors,
        );
      } catch {
        // Retain previous inspection snapshot on transient probe error
      }
    }

    const activeWorkspaceRoots = status.active_executions.map(
      (exec) => exec.workspace_dir,
    );
    const activeJobs = botJobWorkerRef
      ? botJobWorkerRef.getActiveJobLeases()
      : undefined;

    try {
      const response = await fetch(`${apiUrl}/v1/runner/heartbeat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-device-credential": deviceCredential,
        },
        body: JSON.stringify({
          paused_locally: status.paused_locally,
          v55_text_only: true,
          active_workspace_roots: activeWorkspaceRoots,
          runtime_inspections: latestInspections,
          ...receipt,
          ...(activeJobs !== undefined ? { active_jobs: activeJobs } : {}),
        }),
        signal: AbortSignal.timeout(DEFAULT_HEARTBEAT_TIMEOUT_MS),
      });
      if (response.ok) {
        controlPlane.markCloudOnline();
        if (processDirectives) {
          try {
            const data = (await response.json()) as {
              readonly control_directives?: readonly RunnerControlDirective[];
              readonly reprobe_id?: string;
              readonly job_available?: boolean;
              readonly paused?: boolean;
            };
            if (Array.isArray(data.control_directives)) {
              for (const directive of data.control_directives) {
                await handleControlDirective(directive, data.reprobe_id);
              }
            }
            if (data.job_available === true && data.paused !== true) {
              botJobWorkerRef?.wakeForQueuedJob();
            }
          } catch {
            // Ignore non-JSON heartbeat body
          }
        }
        return true;
      }
      controlPlane.markCloudOffline();
      return false;
    } catch {
      controlPlane.markCloudOffline();
      return false;
    }
  };

  const initialHeartbeatOk = await sendHeartbeatOnce(false);

  const botJobWorker = new LocalBotJobWorker({
    apiUrl,
    deviceCredential,
    v55TextSettings: {
      localModel: process.env["BOTCAMP_V55_LOCAL_MODEL"] ?? "",
      localPort: process.env["BOTCAMP_V55_LOCAL_PORT"] ?? "",
      openaiModel: process.env["BOTCAMP_V55_CODEX_TEXT_MODEL"] ?? "",
      openaiKey: process.env["BOTCAMP_V55_OPENAI_API_KEY"] ?? "",
      anthropicKey: process.env["BOTCAMP_V55_ANTHROPIC_API_KEY"] ?? "",
    },
    workspacesBaseDir,
    pollIntervalMs: Number(process.env["BOTCAMP_RUNNER_JOB_POLL_MS"]),
    maxPollIntervalMs: Number(process.env["BOTCAMP_RUNNER_JOB_POLL_MAX_MS"]),
    defaultSourceProjectDir,
    ...(allowedSourceRoots.length > 0 ? { allowedSourceRoots } : {}),
    env: latestProbeEnv,
    envAllowlist: RUNNER_USER_CLI_ENV_ALLOWLIST,
    isPaused: () => {
      const st = controlPlane.getStatusSnapshot();
      return st.paused_locally || st.connection_state === "disconnected";
    },
    onControlDirective: (directive) => handleControlDirective(directive),
    onRuntimeTurnSucceeded: (runtimeFamily) => {
      confirmedReadyConnectors.add(connectorIdForRuntimeFamily(runtimeFamily));
      latestInspections = promoteRuntimeInspectionAvailable(
        latestInspections,
        runtimeFamily,
      );
      void sendHeartbeatOnce(false);
    },
  });
  botJobWorkerRef = botJobWorker;
  controlPlane.registerEmergencyStopHook((reason) => {
    botJobWorker.abortAllActiveJobs(reason);
  });
  controlPlane.registerDisconnectHook(async (prevDeviceId) => {
    stopHeartbeatTimer();
    botJobWorker.stop("device_disconnected");
    const targetDeviceId = prevDeviceId ?? deviceId;
    clearSavedRunnerPairRecord(startupConfig.pairFilePath, targetDeviceId);
    const defaultHomePairFile = path.join(
      os.homedir(),
      ".botcamp",
      "runner-pairing.json",
    );
    const legacyHomePairFile = resolveLegacyRunnerPairFilePath(os.homedir());
    if (defaultHomePairFile !== startupConfig.pairFilePath) {
      clearSavedRunnerPairRecord(defaultHomePairFile, targetDeviceId);
    }
    if (legacyHomePairFile !== startupConfig.pairFilePath) {
      clearSavedRunnerPairRecord(legacyHomePairFile, targetDeviceId);
    }
    try {
      await fetch(`${apiUrl}/v1/runner/disconnect`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-device-credential": deviceCredential,
        },
        body: JSON.stringify({ reason: "local_control_disconnect" }),
        signal: AbortSignal.timeout(Math.min(DEFAULT_HEARTBEAT_TIMEOUT_MS, 5_000)),
      });
    } catch {
      // Best-effort server revocation; local state and pair file are already cleared
    }
  });
  botJobWorker.start();

  // If `BOTCAMP_OAR_ORIENT_DEPTH=local` was explicitly set, run one non-blocking `account`-depth
  // refresh in the background so already-logged-in native CLIs upgrade to `available`.
  if (orientDepth === "local") {
    void (async () => {
      try {
        const deepProbe = await probeLocalRuntimes("account");
        if (shuttingDown) {
          return;
        }
        latestProbeEnv = deepProbe.probeEnv;
        botJobWorker.updateExecutionEnv(deepProbe.probeEnv);
        latestInspections = mergeRuntimeInspectionsWithConfirmedAuth(
          deepProbe.inspections,
          confirmedReadyConnectors,
        );
        await sendHeartbeatOnce(false);
        console.log(
          JSON.stringify({
            event: "botcamp_runner_account_probe_completed",
            runtime_summary: latestInspections.map((item) => ({
              connector_id: item.connector_id,
              state: item.state,
              runtime_installed: item.runtime_installed,
              authenticated: item.authenticated,
              runtime_version: item.runtime_version,
            })),
            timestamp: new Date().toISOString(),
          }),
        );
      } catch {
        // Keep fast local snapshot if background account probe fails
      }
    })();
  }

  let heartbeatInFlight = false;
  heartbeatTimer = setInterval(() => {
    if (shuttingDown || heartbeatInFlight) {
      return;
    }
    heartbeatInFlight = true;
    const snap = controlPlane.getStatusSnapshot();
    void sendHeartbeatOnce(!snap.paused_locally)
      .catch(() => false)
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, heartbeatIntervalMs);

  console.log(
    JSON.stringify({
      event: "botcamp_runner_started",
      local_control_url: loopback.base_url,
      control_port: loopback.port,
      api_url: apiUrl,
      device_id: deviceId,
      db_path: dbPath,
      orient_depth: orientDepth,
      initial_heartbeat_ok: initialHeartbeatOk,
      heartbeat_interval_ms: heartbeatIntervalMs,
      job_poll_interval_ms: botJobWorker.pollIntervalMs,
      job_poll_max_interval_ms: botJobWorker.maxPollIntervalMs,
      runtime_summary: latestInspections.map((item) => ({
        connector_id: item.connector_id,
        state: item.state,
        runtime_installed: item.runtime_installed,
        authenticated: item.authenticated,
        runtime_version: item.runtime_version,
      })),
      ...(debugPrintToken
        ? { local_control_token: loopback.local_control_token }
        : { local_control_token_redacted: true }),
      timestamp: new Date().toISOString(),
    }),
  );

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    stopHeartbeatTimer();
    botJobWorker.stop();
    void (async () => {
      console.log(
        JSON.stringify({
          event: "botcamp_runner_stopping",
          signal,
          timestamp: new Date().toISOString(),
        }),
      );
      try {
        await controlPlane.triggerEmergencyStop(`signal_${signal}`);
      } catch {
        // Ignore shutdown stop errors
      }
      try {
        await loopback.close();
      } catch {
        // Ignore close errors
      }
      try {
        ledger.close();
      } catch {
        // Ignore close errors
      }
      process.exit(0);
    })();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  if (process.env["BOTCAMP_EXIT_ON_STDIN_EOF"] === "1") {
    process.stdin.resume();
    process.stdin.on("end", () => shutdown("SIGTERM"));
    process.stdin.on("close", () => shutdown("SIGTERM"));
  }
}

// macOS may launch through /var or /tmp while Node resolves the module under /private.
// Early Node 24 releases need the real-path fallback.
const isMain = import.meta.main ?? (
  process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === import.meta.filename
);
if (isMain) {
  void main().catch((err: unknown) => {
    console.error(
      JSON.stringify({
        event: "botcamp_runner_fatal",
        message: err instanceof Error ? err.message : String(err),
        timestamp: new Date().toISOString(),
      }),
    );
    process.exit(1);
  });
}
