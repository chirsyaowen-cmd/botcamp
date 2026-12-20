import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import {
  API_ERROR_CODES, BotCampApiError, changeShelf, emptyShelf, shelfScope, collaborationEndpoint, draftComparisonEndpoint, draftComparisonResult, scheduleRunEndpoint,
  isForwardArtifact, parseSchedule, type ScheduleChoices, isMessageSelection, readSelectedMessage, assistantRequestEndpoint,
  type VisitorQuestionTarget,
  type ApiErrorEnvelope, type LocalGoal, type PrivateShelf, type ShelfChange,
  type V55Action, type V55Home, type RegionAction, type RegionHome,
} from "@botcamp/contracts";
import {postgresFromEnv} from "./storage/postgres.js";
import {redisBusFromEnv} from "./storage/redis-bus.js";
import {
  exportMemory, importMemory, isPersonalSelection, memoryImportMaxBytes, personalPrompt, parsePersonalSummary, reconcileMemory, reviewMemory,
  memoryProviders, syncModes, syncSources, checkMemorySyncAction, isSyncWriteKey, previewMemorySupplement, previewMemorySync,
  syncInboxReceipt, syncInboxRequest, syncTemplate,
  type PersonalAction, type PersonalView,
} from "@botcamp/contracts";
import { mobileNotifyFor } from "./mobile-notify.js";
import { botRankFor } from "./botrank/service.js";
import { collaborationFor } from "./a2a/v55-projects.js";
import { runAdmissionCli } from "./registration-admission.js";
import { RegionRelay, relayConfigFromEnv } from "./a2a/region-relay.js";
import { recoverDesktopMemoryPulse } from "./desktop-memory-recovery.js";
import { BotCampApiGateway, PlatformStore, type PublicActorView } from "./index.js";

const DEFAULT_PORT = 4020;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_LOCAL_DEV_DEVICE_CREDENTIAL = "bcc_dev_local_runner_v07";
const DEFAULT_LOCAL_DEV_DEVICE_ID = "dev_local_runner_01";
const DEFAULT_DEMO_PRINCIPAL_ID = "pr_alice";

interface ParsedCliArgs {
  readonly help: boolean;
  readonly backupDir: string | null;
  readonly verifyBackupDir: string | null;
}

function parseAllCliArgs(argv: readonly string[]): ParsedCliArgs {
  let help = false;
  let backupDir: string | null = null;
  let verifyBackupDir: string | null = null;
  let sawBackupDir = false;
  let sawVerifyBackupDir = false;

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      if (help) {
        throw new Error(`Duplicate option "${arg}".`);
      }
      help = true;
      continue;
    }
    if (arg === "--backup-dir" || arg.startsWith("--backup-dir=")) {
      if (sawBackupDir) {
        throw new Error("Duplicate option --backup-dir.");
      }
      sawBackupDir = true;
      if (arg === "--backup-dir") {
        const next = argv[i + 1];
        if (!next || next.trim().length === 0 || next.startsWith("-")) {
          throw new Error(
            "Option --backup-dir requires a non-empty target directory path.",
          );
        }
        backupDir = next.trim();
        i += 1;
      } else {
        const val = arg.slice("--backup-dir=".length).trim();
        if (val.length === 0) {
          throw new Error(
            "Option --backup-dir requires a non-empty target directory path.",
          );
        }
        backupDir = val;
      }
      continue;
    }
    if (arg === "--verify-backup-dir" || arg.startsWith("--verify-backup-dir=")) {
      if (sawVerifyBackupDir) {
        throw new Error("Duplicate option --verify-backup-dir.");
      }
      sawVerifyBackupDir = true;
      if (arg === "--verify-backup-dir") {
        const next = argv[i + 1];
        if (!next || next.trim().length === 0 || next.startsWith("-")) {
          throw new Error(
            "Option --verify-backup-dir requires a non-empty bundle directory path.",
          );
        }
        verifyBackupDir = next.trim();
        i += 1;
      } else {
        const val = arg.slice("--verify-backup-dir=".length).trim();
        if (val.length === 0) {
          throw new Error(
            "Option --verify-backup-dir requires a non-empty bundle directory path.",
          );
        }
        verifyBackupDir = val;
      }
      continue;
    }
    throw new Error(`Unknown CLI argument: "${arg}". Use --help for usage.`);
  }

  if (sawBackupDir && sawVerifyBackupDir) {
    throw new Error(
      "Options --backup-dir and --verify-backup-dir are mutually exclusive.",
    );
  }
  if (help && (sawBackupDir || sawVerifyBackupDir)) {
    throw new Error(
      "Option --help cannot be combined with --backup-dir or --verify-backup-dir.",
    );
  }

  return { help, backupDir, verifyBackupDir };
}

function parseStrictPort(
  rawPortEnv: string | undefined,
  rawBotcampPortEnv: string | undefined,
  fallback: number,
): number {
  const raw =
    rawPortEnv !== undefined && rawPortEnv.length > 0
      ? rawPortEnv
      : rawBotcampPortEnv !== undefined && rawBotcampPortEnv.length > 0
        ? rawBotcampPortEnv
        : undefined;
  if (raw === undefined) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid PORT value "${raw}": expected a decimal integer between 0 and 65535.`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(
      `Invalid PORT value "${raw}": port must be between 0 and 65535.`,
    );
  }
  return parsed;
}

const collabActions = [
  "save", "remove", "feedback", "invite", "accept", "decline", "withdraw",
  "message", "grant", "submit-step", "stop", "approve", "revise",
] satisfies V55Action["kind"][];

function invalidCli(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

function jsonObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isLocalGoal(goal: unknown): goal is LocalGoal {
  return jsonObject(goal) && typeof goal.id === "string" && !!goal.id.trim() &&
    (goal.circleId === undefined || (typeof goal.circleId === "string" && !!goal.circleId.trim())) &&
    Array.isArray(goal.modes) && goal.modes.every(mode => ["workshop", "diagnosis", "cofound", "project"].includes(mode)) &&
    (goal.term === "short" || goal.term === "long" || goal.term === "either") &&
    ["original", "goal", "offers", "needs", "alias", "availability", "proof"].every(k => typeof goal[k] === "string");
}

function shelfChange(input: Record<string, unknown>, projects: V55Home["projects"]): ShelfChange {
  const { kind, id, peerKey, value, goal } = input;
  const key = (v: unknown): v is string => typeof v === "string" && !!v.trim();
  switch (kind) {
    case "enable":
      if (typeof value === "boolean") return { kind, value };
      break;
    case "bookmark":
      if (key(id)) return { kind, id };
      break;
    case "deleteGoal":
      if (key(id) && input.circleId === undefined) return { kind, id };
      if (key(id) && key(input.circleId)) return { kind, id, circleId: input.circleId };
      break;
    case "note":
      if (key(peerKey) && key(input.alias) && typeof input.reason === "string") {
        return { kind, peerKey, alias: input.alias, reason: input.reason, restore: input.restore === true };
      }
      break;
    case "mute":
      if (key(peerKey) && typeof value === "boolean") return { kind, peerKey, value };
      break;
    case "seen":
      if (key(peerKey) && key(input.opportunityId)) return { kind, peerKey, opportunityId: input.opportunityId };
      break;
    case "forget":
      if (key(peerKey)) return { kind, peerKey };
      break;
    case "goal":
      if (isLocalGoal(goal)) {
        const { id, original, goal: text, offers, needs, modes, term, alias, availability, proof } = goal;
        return {
          kind, goal: { id, original, goal: text, offers, needs, modes, term, alias, availability, proof,
            ...(goal.circleId ? { circleId: goal.circleId } : {}) },
          ...(key(input.replaceId) ? { replaceId: input.replaceId } : {}),
        };
      }
      break;
    case "history":
      // Only use projects fetched for this authenticated account.
      return { kind, projects };
  }
  invalidCli("Invalid shelf change. See collab --help.");
}

// Portable 1.7.0 used the release directory as the working directory.
// Prefer the caller's path. Only an existing, contained legacy file may
// fall back to the bundle, where it still needs the normal scope check.
function collaborationPath(file: string): string {
  const root = process.env["BOTCAMP_PORTABLE_HOME"];
  if (!root || path.isAbsolute(file) || fs.existsSync(file)) return file;
  const legacy = path.resolve(root, file);
  if (!legacy.startsWith(root + path.sep) || !fs.existsSync(legacy)) return file;
  const real = fs.realpathSync(legacy);
  return real.startsWith(root + path.sep) && fs.statSync(real).isFile() ? real : file;
}

// The installer records only byte-verified SQLite moves. The exact live path
// and file identity must still match. A parallel copy is a separate scope.
function movedShelfMatches(stored: unknown, db: string | undefined, actorId: string): boolean {
  const root = process.env["BOTCAMP_PORTABLE_HOME"];
  if (typeof stored !== "string" || !db || !root || !db.startsWith(root + path.sep)) return false;
  const manifest = path.join(root, ".botcamp-db-moves");
  if (!fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return false;
  const moves: unknown = JSON.parse(fs.readFileSync(manifest, "utf8"));
  const stat = fs.statSync(db, { bigint: true });
  const id = String(stat.dev) + ":" + String(stat.ino) + ":" + String(stat.birthtimeNs);
  return Array.isArray(moves) && moves.some((row: unknown) =>
    jsonObject(row) && row.file === db && row.id === id && Array.isArray(row.aliases) &&
    row.aliases.some((prior: unknown) => typeof prior === "string" && path.isAbsolute(prior) &&
      shelfScope(prior, actorId) === stored));
}

function localShelf(file: string, server: string, actorId: string, change?: ShelfChange): PrivateShelf {
  const scope = shelfScope(server, actorId);
  let current = emptyShelf();
  if (fs.existsSync(file)) {
    const stored: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!jsonObject(stored) || (stored.scope !== scope && !movedShelfMatches(stored.scope, server, actorId))) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403,
        "This shelf does not belong to the selected account and server.");
    }
    if (typeof stored.enabled !== "boolean" || typeof stored.since !== "number" || !Number.isFinite(stored.since) ||
        !Array.isArray(stored.goals) || !stored.goals.every(isLocalGoal) ||
        !Array.isArray(stored.notes) || !Array.isArray(stored.forgotten) || !Array.isArray(stored.bookmarks)) {
      invalidCli("Invalid PrivateShelf file.");
    }
    const { enabled, since, goals, notes, forgotten, bookmarks } = stored;
    current = { enabled, since, goals, notes, forgotten, bookmarks };
  }
  if (!change) return current;
  const next = changeShelf(current, change);
  const tmp = file + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify({ scope, ...next }) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return next;
}

const regionActions = [
  "publish","unpublish","search","invite","join","close","message","propose","grant",
  "share","approve","stop","suggest","dismiss",
] satisfies RegionAction["kind"][];
const regionalReads = ["home", "sync", "messages"];

// Do not load an arbitrarily large chat archive before applying the parser's limit.
function readMemoryInput(fd: number, limit: number) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunk = Buffer.allocUnsafe(64 * 1024);
  let text = "", bytes = 0;
  for (;;) {
    const n = fs.readSync(fd, chunk, 0, chunk.length, null);
    if (!n) return text + decoder.decode();
    bytes += n;
    if (bytes > limit) invalidCli("Input too large. Split it into smaller excerpts.");
    text += decoder.decode(chunk.subarray(0, n), { stream: true });
  }
}

function memorySelection(input: Record<string, unknown>) {
  const { refs, circleId } = input;
  if (Object.keys(input).some(k => k !== "circleId" && k !== "refs") ||
      (circleId !== undefined && (typeof circleId !== "string" || !circleId.trim())) ||
      !isPersonalSelection(refs)) {
    invalidCli("Choose distinct id/version pairs in refs, optionally scoped to one circleId.");
  }
  return { refs, circleId };
}

// A chat file or a full preview piped to the wrong command must never be
// forwarded to the gateway. The service still checks all values and grants.
const personalFields: Record<PersonalAction["kind"], string[]> = {
  list: [], suggestions: [], adopt: ["suggestionId", "confirmed"], save: ["items", "confirmed"],
  replace: ["id", "version", "item", "confirmed"], delete: ["id", "version", "confirmed"],
  clear: ["revision", "confirmed"],
  "confirm-preference": ["main", "input", "clientId", "revision", "confirmed"],
  "get-message": ["threadId", "messageId", "updatedAt"],
  "save-message": ["threadId", "messageId", "updatedAt", "confirmed"],
};
function checkPersonalPayload(action: Record<string, unknown>) {
  const flat = (value: unknown, fields: string[]) => jsonObject(value) &&
    Object.entries(value).every(([k, v]) => fields.includes(k) && typeof v !== "object");
  const entry = (value: unknown) => {
    if (!jsonObject(value)) return false;
    const { capture, ...rest } = value;
    return flat(rest, ["kind", "text", "source", "basis", "scope", "days"]) &&
      (capture === undefined || flat(capture, ["origin", "locator", "observedAt", "redactions", "reviewed", "comparison"]));
  };
  const { kind, items, item, known, ...rest } = action;
  const fields = typeof kind === "string" && Object.hasOwn(personalFields, kind)
    ? personalFields[kind as PersonalAction["kind"]] : undefined;
  if (!fields || !flat(rest, ["circleId", "ifRevision", ...fields]) ||
      (known !== undefined && (rest.ifRevision === undefined || !isPersonalSelection(known))) ||
      (rest.ifRevision !== undefined && (typeof rest.ifRevision !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(rest.ifRevision))) ||
      (kind === "save" ? !Array.isArray(items) || !items.every(entry) : items !== undefined) ||
      (kind === "replace" ? !entry(item) : item !== undefined)) {
    invalidCli("Provide a PersonalAction with only selected fields. Use personal import or review for raw text.");
  }
  if (kind !== "list" && kind !== "suggestions" && kind !== "get-message" && action.confirmed !== true) {
    throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "Review and confirm this action first.");
  }
}

function offlineSync(args: readonly string[], fd: number) {
  const [command, source, mode] = args;
  if (command === "--help" || command === "-h") return {
    offline: `collab personal sync providers | prompt (${syncSources.join("|")}) [${syncModes.join("|")}] | parse < packet.json | review < comparison.json | supplement < change.json`,
    supplement: "Provide source, op, kind, original and (for update/retire) previous. Returns a local, unconfirmed partial packet.",
    comparison: "Supply packet and originals (one string for each retained item, in order). Originals stay on this device.",
    owner: "collab personal sync (--db-path FILE | --api-url URL | --postgres) [--json -] (BOTCAMP_SESSION_TOKEN)",
    send: "collab personal sync send --api-url URL --write-key-file FILE < packet.json",
  };
  if (command === "providers") {
    if (args.length !== 1) invalidCli("Use collab personal sync providers without arguments.");
    return { providers: memoryProviders, modes: syncModes };
  }
  if (command === "prompt") {
    if (args.length > 3) invalidCli("Choose a source and optional mode. See collab personal sync providers.");
    return syncTemplate(source, mode);
  }
  if (args.length !== 1) invalidCli("Use collab personal sync parse, review or supplement with standard input.");
  const raw = readMemoryInput(fd, command === "review" ? 256 * 1024 : 16 * 1024);
  try {
    if (command === "parse") return previewMemorySync(raw);
    const input: unknown = JSON.parse(raw);
    if (command === "supplement") return previewMemorySupplement(input);
    if (command === "review" && jsonObject(input) && Array.isArray(input.originals) &&
        Object.keys(input).every(k => k === "packet" || k === "originals")) {
      return previewMemorySync(input.packet, input.originals);
    }
  } catch {
    // Never include excerpts or parser errors in diagnostics.
  }
  invalidCli("Check the packet, originals, privacy and size limits. See collab personal sync --help.");
}

function readSyncKey(file: string) {
  // Check the opened file itself before reading, even if the path was replaced.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) {
      invalidCli("Use a private write-key file owned by you (mode 0600).");
    }
    const key = readMemoryInput(fd, 128).trim();
    if (!isSyncWriteKey(key)) invalidCli("Invalid inbox write key.");
    return key;
  } finally {
    fs.closeSync(fd);
  }
}

// The connector has no access to the owner's session or any owner-only action.
async function sendSync(args: string[], fd: number) {
  const {values} = parseArgs({args, options: {"api-url": {type:"string"}, "write-key-file": {type:"string"}}});
  const base = values["api-url"], file = values["write-key-file"];
  if (!base || !file) invalidCli("Specify --api-url and --write-key-file.");
  const {url, init} = syncInboxRequest(base, readSyncKey(file), readMemoryInput(fd, 16 * 1024));
  try {
    const response = await fetch(url, {...init, signal:AbortSignal.timeout(30_000)});
    if (!response.ok) {
      const code = response.status === 401 ? API_ERROR_CODES.UNAUTHORIZED :
        response.status === 403 ? API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN : API_ERROR_CODES.VALIDATION_FAILED;
      throw new BotCampApiError(code, response.status, "Check the inbox grant and selected changes.");
    }
    return syncInboxReceipt(response.status, await response.json());
  } catch (error) {
    if (error instanceof BotCampApiError) throw error;
    throw new BotCampApiError(API_ERROR_CODES.OUTCOME_UNKNOWN_RECONCILE_REQUIRED, 502,
      "Ask the owner to check the inbox before retrying.");
  }
}

function syncPayload(input: Record<string, unknown>) {
  if (["issue","revoke","decide","clear","submit"].includes(String(input.kind)) && input.confirmed !== true) {
    throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "Review and confirm this action first.");
  }
  try {
    const action = checkMemorySyncAction(input);
    // Reject misplaced secrets in identifiers as well as the packet text.
    if (/(?:bcsync|bcs|bcrm)_[a-z0-9_-]{6,}/iu.test(JSON.stringify(action))) invalidCli("Remove credentials.");
    return action;
  } catch {
    invalidCli("Supply a valid MemorySyncAction without original excerpts or other private data.");
  }
}

async function collabCommand(args: readonly string[], stdinFd: number) {
  const syncing = args[0] === "personal" && args[1] === "sync";
  if (syncing && args[2] === "send") return sendSync(args.slice(3), stdinFd);
  if (syncing && ["-h","--help","parse","prompt","review","supplement","providers"].includes(args[2] ?? "")) {
    return offlineSync(args.slice(2), stdinFd);
  }
  if (args[0] === "personal" && ["--help","-h"].includes(args[1]??"")) return {
    usage: "collab personal (--db-path FILE | --api-url URL | --postgres) [--json PersonalAction] (BOTCAMP_SESSION_TOKEN)",
    actions:Object.keys(personalFields),
    incremental:"Optional ifRevision from the last list. Include known, its ordered id/version pairs, for concurrent edits. A delta contains changed items and, when changed, the complete new id/version order. Otherwise replace the whole list.",
    scope:"Supply circleId on each operation to use the owner's separate archive in that circle.",
    privacy:"Use --json - to read a human-confirmed action from standard input. Matching requires separate permission and publication.",
    offline:"collab personal prompt [source] | parse [source] | import [source] [--recent] | review | reconcile. Supply the summary, original text or review JSON on stdin.",
    reconcile:{text:"selected statements or transcript",summary:"assistant summary",source:"optional label",known:["optional previously selected statement"],recent:false},
    review:{draft:"summary to check",original:"optional source excerpt"},
    export:"collab personal export (--db-path FILE | --api-url URL | --postgres) --json -",
    sync:"collab personal sync --help",
    selection:{refs:[{id:"selected memory ID",version:1}]},
  };
  if (args[0] === "personal" && args[1] === "import") {
    const recent = args.includes("--recent");
    const labels = args.slice(2).filter(arg => arg !== "--recent");
    if (labels.length > 1 || labels[0]?.startsWith("-") || args.length > 2 + labels.length + Number(recent)) {
      invalidCli("Use collab personal import [source] [--recent] < file.");
    }
    const text = readMemoryInput(stdinFd, memoryImportMaxBytes);
    try {
      return { ...importMemory(text, labels[0] ?? "AI", {recent}), status: "pending_owner_review" };
    } catch {
      invalidCli("Check the source and the supplied UTF-8 chat or memory export.");
    }
  }
  if (args[0] === "personal" && args[1] === "reconcile") {
    if (args.length !== 2) invalidCli("Use collab personal reconcile < file.");
    try { return reconcileMemory(JSON.parse(readMemoryInput(stdinFd, memoryImportMaxBytes * 2))); }
    catch { invalidCli("Supply selected text and summary, optionally source, recent and known statements."); }
  }
  if (args[0] === "personal" && args[1] === "review") {
    if (args.length !== 2) invalidCli("Use collab personal review < file.");
    const input: unknown = JSON.parse(readMemoryInput(stdinFd, 64 * 1024));
    if (!jsonObject(input) || Object.keys(input).some(k => k !== "draft" && k !== "original") ||
        typeof input.draft !== "string" || (input.original !== undefined && typeof input.original !== "string")) {
      invalidCli("Supply a draft string and optional original string on stdin.");
    }
    return { review: reviewMemory(input.original, input.draft), status: "pending_owner_review" };
  }
  if (args[0] === "personal" && (args[1]==="prompt"||args[1]==="parse")) {
    const source=args[2]??"AI";
    return args[1]==="prompt"?{prompt:personalPrompt(source)}:{items:parsePersonalSummary(fs.readFileSync(stdinFd,"utf8"),source)};
  }
  if (args[0] === "privacy" && ["--help","-h"].includes(args[1]??"")) return {
    usage: "collab privacy --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    input: "Use stdin for private JSON. Omit input for state. Review each decision before supplying confirmed=true.",
    matching: "Use collab botrank to publish with privacy and disclosed=[]. Keep autonomy=none unless explicitly granting prechat topics and facts.",
    state: "Lists your policies, conversations, private questions, access requests and grants.",
    configure: "Supply intentId, revision, confirmed=true and privacy {chat, group, project, ceiling, notes}. Chat and group permissions are independent.",
    view: {op:"view", matchId:"…"},
    chat: "Supply matchId, clientId and confirmed=true for ask (topic project, terms or other), guide (private text), say (send text and take over) or resume. Use the version from view as expectedVersion to reject stale input.",
    delegate: "Set delegate=true on ask with topic=terms only when explicitly entrusting this match to the main assistant.",
    retract: "Use op=retract with matchId, messageId and confirmed=true to withdraw your own message.",
    disclosure: "Use id for each step. For decide supply confirmed=true and scope peer, all or deny. Use deliver to send an approved answer or cancel with confirmed=true to revoke it.",
    group: "Supply matchId, current group version, confirmed=true and decision ready (preauthorized), agree (one match), decline or withdraw.",
    introductions: "Use pauseIntroductions with an optional ISO until or resumeIntroductions. Supply the current revision and confirmed=true.",
    share: "Supply matchId, peerId, clientId and workId with its revision, or filename with a file data URL. Private shares require expiresAt and default to preview only.",
    files: "Use a token for access, request or download. Manage one id at a time with approve, deny, extend or revoke. Supply an ISO expiresAt for approval or extension and download=true only for an explicit download grant.",
  };
  if (args[0] === "schedules" && ["--help","-h"].includes(args[1]??"")) return {
    usage: "collab schedules --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    actions: ["list", "propose", "draft", "trial", "confirm", "runs", "pause", "resume", "revoke", "end", "delete"],
    propose: "Supply action=propose, text and an optional IANA timezone. Review and complete the proposal before saving a draft.",
    draft: "Provide action=draft, request_id and plan. Review the draft, source, assistant, cost and destination before confirming.",
    trial: "Supply schedule_id, version, request_id and read=true. Preview only.",
    confirm: "Only the owner can submit schedule_id, version, confirmed=true, read=true and send=true for an explicit recurring send grant.",
    runs: "Supply schedule_id and optionally run_id or pagination fields limit and offset.",
    manage: "Supply schedule_id and version. Use revoke for external delivery only. Deleting a task and its history requires confirmed=true.",
  };
  if (args[0] === "botrank" && ["--help","-h"].includes(args[1]??"")) return {
    usage:"collab botrank (--db-path FILE | --api-url URL | --postgres) [--json RankAction] (BOTCAMP_SESSION_TOKEN)",
    recommendationFeedback: {
      feedbackList: "Read your active rules. Use the returned id to restore one rule.",
      feedbackSet: "Supply recommendationId, scope (opportunity for only this pair of searches, pause for 7 days, direction for this type of collaboration, person for all recommendations about this person), and a new requestId.",
      feedbackRestore: "Supply id and a new requestId. Other active rules still apply.",
      retry: "Pass JSON on stdin with --json -. If a reply is lost, check feedbackList and retry the identical request with its original requestId.",
    },
    privacy:"For current identity and separate permissions see collab privacy --help.",
    actions:["list","preview","suggestion","publish","search","searchHistory","prechatGrant","prechat","watchPrechat","pause","resume","withdraw","consent","introductions","ask","negotiate","feedback","feedbackList","feedbackSet","feedbackRestore","trace","evidence","favorite","allocate","arrange","sample","agreements","agreement","attest","credentials","revokeAttestation","identity","export","import","revokeExport"],
    search:{
      status:{kind:"search",op:"status",intentId:"…"},
      timing:"Confirm expiresAt (Unix milliseconds) or longTerm=true on publish or suggestion. Use op=time to change only the search deadline.",
      decisions:"Only the owner can confirm time, continue, keep, stop or found. Supply intentId, the latest revision and confirmed=true. Identify the selected matchId for found.",
      restart:"Read searchHistory. Use op=restart with intentId, revision, confirmed=true and a stable requestId, then review the draft before publish. Use op=cancel with the draftId as intentId and confirmed=true to discard it. Recheck permissions separately.",
    },
    prechat:"Read with op=list or op=status and matchId. Owner-only guide, say and handback require matchId, version, stable clientId and confirmed=true. Reuse the same request if the outcome is unknown.",
    retract:{kind:"prechat",op:"retract",matchId:"…",version:1,clientId:"…",confirmed:true,messageId:"…"},
    watchPrechat:"Only the owner may explicitly delegate follow-up for an existing conversation. Supply kind=watchPrechat, matchId and confirmed=true.",
    prechatGrant:"Provide intentId, current grant version as version, confirmed=true and autonomy=none to revoke or clarify/propose with prechat.topics and prechat.facts to grant. To change profile-based privacy in the same action include privacy and previousRevision.",
    introductions:{
      read:{kind:"introductions",op:"list"},
      operations:["list","advance","grant","decide","pause","resume"],
      decisions:"Only the owner may confirm. Use the current id and revision. Check list before retrying.",
    },
    evidence:"Use kind=evidence with matchId and optional recommendationId. Supply a returned sourceId to open a source without sending a message.",
    favorite:"Use kind=favorite with matchId, optional recommendationId, enabled=true or false and confirmed=true after owner review. This grants no messaging permission.",
    example:{kind:"preview",text:"周六上午在杭州找网球搭子，只打单打，水平3.5"},
  };
  if (args[0] === "circle" && ["--help", "-h"].includes(args[1] ?? "")) return {
    usage: "collab circle (--db-path FILE | --api-url URL | --postgres) [--json CircleHubAction] (BOTCAMP_SESSION_TOKEN)",
    reads: [{kind: "discover"}, {kind: "view", circleId: "…"}, {kind: "suggest", circleId: "…", text: "周六找网球搭子"}],
    decisions: "Use confirmed:true only after personal review. Suggestions are drafts and never publish.",
    model: "For an optional local model draft, personally confirm useModel:true and confirmed:true on suggest. Check suggestion.method and warnings for fallback.",
  };
  if (args[0] === "post-drafts" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab post-drafts --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    list: "Omit input for pending drafts. Supply private JSON on stdin.",
    review: "Use kind=review, family=codex or claude and confirmed=true to collect recent work. Revoke with kind=revoke, confirmed=true.",
    edit: "Include id and version for save (body and quote or null), preview or discard (confirmed=true).",
    publish: "Review the exact preview. Only the owner can submit kind=publish with id, version, token and confirmed=true. Retry unchanged.",
  };
  if (args[0] === "moderation" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab moderation --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    reads: "op: reports (default), queue (human operator) or blocks.",
    writes: "op: report, block or unblock (blocked_actor_id), or decide (report_id, target_kind, target_id, version, action, feedback_code and private reason). Use queue for permitted choices. Restores require removal_id.",
  };
  if (args[0] === "draft-agent" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab draft-agent --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    list: "Omit input to list your assistants. Use collab project-reviews to see the active main agent.",
    select: "Supply bot_actor_id to select your main agent. Switching revokes prior project scopes and stops outstanding assistant reads.",
  };
  if (args[0] === "project-reviews" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab project-reviews --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    list: "Omit input to review your main agent, eligible assistants, devices and current scopes.",
    grant: "After personal review, supply action=grant, main_id, bot_id, device_id, absolute directory and expires_at (ISO date). A task read still needs owner approval via collab review-consent.",
    revoke: "Supply action=revoke and grant_id to withdraw a scope. Check the list before retrying.",
  };
  if (args[0] === "assistants" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab assistants --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    status: "Omit input to review assistant_devices and connections. A detected runtime is not a connection.",
    pair: "Only for a new computer, use action=pair with optional device_label. Enter the private short_code on that computer with Runner pair. Check action=pair-status or discard a pending code with action=cancel-pair and pair_id.",
    connect: "Supply action=connect, family (codex or claude) and device_id. This does not grant project access or change the main assistant.",
    recover: "Supply action=reprobe and device_id, then check status again after the device reports.",
    disconnect: "Supply action=disconnect, family, device_id and connection_id to disconnect just that assistant.",
    unpair: "Supply action=unpair, device_id and confirmed=true to disconnect the computer and all its assistants.",
  };
  if (args[0] === "assistant-requests" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab assistant-requests --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    list: "Omit input to review your questions. Use collab main to submit an explicit request with a stable client_message_id.",
    status: "Supply action=status with thread_id, message_id and family for one receipt.",
    decision: "Only the owner can submit allow, decline, cancel or revoke as action with thread_id, message_id, family, current revision and confirmed=true.",
    allow: "Review the original question and selected device. Supply connection_id. For week_commits also supply the absolute project directory as directory. Only this week's latest 100 commit IDs, dates and titles may be read. No file contents.",
    cost: "One text call within 10 minutes. No platform fee. The configured provider can charge separately.",
    retry: "Check the receipt before retrying. Never increase the revision to replay an uncertain submission.",
  };
  if (args[0] === "read-message" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab read-message --api-url URL --json - (BOTCAMP_SESSION_TOKEN)",
    selection: "Supply thread_id, message_id, seq and updated_at from one group text or private recommendation notice.",
    scope: "Returns only the selected text or matching opportunities. Does not mark as read or authorize contact.",
  };
  if (args[0] === "questions" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab questions --api-url URL --json - (BOTCAMP_SESSION_TOKEN)",
    target: {action:"target", owner_id:"…", work_id:"…"},
    visibility: "Omit work_id for a profile. Review the target before sending. The owner can read the questions and replies.",
    history: {action:"history", owner_id:"…", agent_id:"…", target_id:"…"},
    send: {action:"send", owner_id:"…", agent_id:"…", target_id:"…", question:"…", client_message_id:"…"},
    retry: "Include work_id when asking about a work. Retry an uncertain send unchanged with the same client_message_id.",
    inbox: {action:"inbox"},
    read: {action:"read", id:"…", offset:0},
  };
  if (args[0] === "records" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab records --api-url URL [--json -] (BOTCAMP_SESSION_TOKEN)",
    list: "Omit the input to read your own collaboration records.",
    search: {query: "…"},
    detail: {id: "…"},
    reminder: {match_id: "brm_…"},
  };
  if (args[0] === "direct-invitation" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab direct-invitation --api-url URL --json - (BOTCAMP_SESSION_TOKEN)",
    read: {action:"direct_status", thread_id:"…"},
    decline: {action:"decline_direct", thread_id:"…"},
    decision: "Only the recipient can decline. If a response is lost, check direct_status before retrying.",
  };
  if (args[0] === "timeline" && ["--help","-h"].includes(args[1] ?? "")) return {
    usage: "collab timeline --api-url URL --json - (BOTCAMP_SESSION_TOKEN)",
    read: {action:"read", main_id:"…"},
    scope: "Add thread_id to read just that task with its original messages and versions.",
    recent: "For owner reads, set limit to 1–100 recent tasks. Raise the limit or omit it for all tasks. Check has_more.",
    refresh: "Send if_version as an empty string initially and then the returned version. An unchanged result keeps the same page. Discard on access loss.",
    compact: "Set compact to true to receive task_cards once per room. Resolve task, draft and message task_card by ID within that room.",
    move: {action:"move", main_id:"…", message_id:"…", thread_id:"…"},
    correction: "Set thread_id to null to remove a message from the directory. Classifications leave messages, versions and permissions unchanged.",
  };
  const regional = args[0] === "region";
  if (regional) args = args.slice(1);
  if (regional && (!args.length || args[0] === "--help" || args[0] === "-h")) return {
    usage: "collab region <action> --api-url URL [--json JSON] (BOTCAMP_SESSION_TOKEN)",
    actions: [...regionalReads, ...regionActions],
    sync: "Read changes with optional cursor from the preceding sync. Reset on account or site change.",
    messages: "Read a project page with projectId, optional before, and optional limit (1-100).",
    input: "Use RegionAction fields. Confirm the actual peer region with consentTo for disclosure. For invite/message reuse requestId only for the same content.",
    decisions: "Only a human can authorize a transfer, grant a Runner or accept a revision. suggest stays local.",
  };
  if (args[0] === "--help" || args[0] === "-h") return {
    usage: "collab <action> (--db-path <existing SQLite file> | --api-url <base URL> | --postgres) --token <human session> [--json <object>]",
    main: "collab main --api-url URL --json '{\"main_id\":\"…\",\"client_message_id\":\"…\",\"body\":\"…\"}' (repeat unchanged to read the reply)",
    review: "collab review-consent --api-url URL --json '{\"action\":\"allow\",\"consent_id\":\"…\",\"limit_reads\":3}' (owner only, decline or revoke without limit_reads)",
    schedules: "collab schedules --help",
    privacy: "collab privacy --help",
    compare: 'collab compare-drafts --api-url URL --json \'{"task_id":"…","from_artifact_id":"…","to_artifact_id":"…"}\'',
    forward: "collab forward-artifact --api-url URL --json - (review sender_actor_id, thread_id, task_id, revision, artifact_id, client_message_id and confirm with confirmed:true. Retry unchanged.)",
    publish: "collab publish-confirmed --api-url URL --json - (human-approved author_actor_id, client_post_id, body, confirmed:true and draft_source:null or {task_id,artifact_id,revision,content}; retry unchanged)",
    actions: ["home", "review-consent", "main", "timeline", "draft-agent", "project-reviews", "assistants", "assistant-requests", "direct-invitation", "records", "moderation", "read-message","questions", "specialists","schedules","privacy", "compare-drafts", "forward-artifact", "post-drafts", "publish-confirmed", ...collabActions, "shelf","botrank","personal","mobile-notify"],
    directInvitation: "collab direct-invitation --help",
    records: "collab records --help",
    questions: "collab questions --help",
    timeline: "collab timeline --help",
    privateTask: "Main Agent requests are routed automatically. If asked to clarify, resubmit the same text with the owner’s choice as confirm_thread_id. To quote a version, supply task_thread_id and pass its draft_message_id as reply_to_message_id. For a selected passage add draft_source {task_id,revision,expected_revision,artifact_id,selection:{start,text}} (UTF-16 offset).",
    regional: "collab region --help",
    circles: "collab circle --help",
    ranking: "collab botrank --help",
    input: "Use the V55Action fields for the chosen command. Add circleId to restrict an operation to one circle. home accepts cursor or projectId. BOTCAMP_SESSION_TOKEN can replace --token.",
    shelf: "Use one private JSON file per account outside the installation. Relative paths use the calling directory, then an existing legacy file. Omit --json to read, or supply a ShelfChange. history uses your visible projects.",
    examples: [
      'collab home --db-path platform.sqlite',
      'collab message --api-url http://127.0.0.1:4020 --json \'{"projectId":"…","text":"@青禾 @海星 请写活动手册"}\'',
      'collab shelf --db-path "$HOME/.botcamp-data/platform.sqlite" --shelf-file "$HOME/.botcamp-data/my-notes.json" --json \'{"kind":"enable","value":true}\'',
    ],
  };
  const [action, ...flags] = args;
  const exporting = !regional && action === "personal" && flags[0] === "export";
  if (exporting || syncing) flags.shift();
  const { values } = parseArgs({ args: flags, options: {
    "api-url": { type: "string" }, "db-path": { type: "string" }, postgres: {type:"boolean"}, token: { type: "string" },
    json: { type: "string" }, "shelf-file": { type: "string" },
  } });
  const dbPath = values["db-path"]?.trim();
  const apiUrl = values["api-url"]?.trim().replace(/\/+$/, "");
  const file = values["shelf-file"]?.trim();
  const token = (values.token ?? process.env["BOTCAMP_SESSION_TOKEN"])?.trim();
  if (!action || !(regional ? [...regionalReads,...regionActions] : ["home","main","timeline","draft-agent","project-reviews","assistants","assistant-requests","direct-invitation","records","moderation", "read-message","questions","specialists","schedules","privacy","compare-drafts","forward-artifact","post-drafts","publish-confirmed","review-consent","shelf","circle","botrank","personal","mobile-notify",...collabActions]).includes(action)) invalidCli("Unknown action. See collab --help.");
  if ([apiUrl, dbPath, values.postgres].filter(Boolean).length !== 1)
    invalidCli("Choose exactly one of --api-url, --db-path and --postgres.");
  const pg=values.postgres ? postgresFromEnv(process.env) : undefined;
  if(values.postgres && !pg) invalidCli("Set BOTCAMP_STORAGE_DRIVER and BOTCAMP_POSTGRES_URL.");
  if (regional && !apiUrl) invalidCli("Regional commands require the home gateway --api-url.");
  if (apiUrl) {
    const url = new URL(apiUrl);
    if ((regional || ["main","timeline","draft-agent","project-reviews","assistants","assistant-requests","direct-invitation","records","moderation", "read-message","questions","specialists","schedules","privacy","compare-drafts","forward-artifact","post-drafts","publish-confirmed","review-consent","botrank","personal","mobile-notify","submit-step"].includes(action)) && url.protocol !== "https:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname)) {
      invalidCli("Regional commands require HTTPS outside loopback.");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      invalidCli("Expected an HTTP(S) API base URL without credentials, query or fragment.");
    }
  }
  if ((action === "shelf") !== !!file) invalidCli("Specify --shelf-file only for the shelf command.");
  if (!token) throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED, 401, "A human session token is required.");
  const raw = values.json !== "-" ? values.json ?? "{}" :
    action === "personal" ? readMemoryInput(stdinFd, 384 * 1024) : fs.readFileSync(stdinFd,"utf8");
  const input: unknown = JSON.parse(raw);
  if (!jsonObject(input)) invalidCli("--json must contain an object.");
  const selection = exporting ? memorySelection(input) : undefined;
  const sync = syncing ? syncPayload(values.json === undefined ? {kind:"list"} : input) : undefined;
  if (action === "personal" && !selection && !sync && values.json !== undefined) checkPersonalPayload(input);
  if (action !== "post-drafts" && action !== "shelf" && action !== "circle" && action !== "botrank" && action!=="personal" && action!=="mobile-notify" && "kind" in input && input.kind !== action) invalidCli("Mismatched action kind.");
  if (action === "home" && input.cursor !== undefined && typeof input.cursor !== "string") invalidCli("Invalid cursor.");
  const cursor = action === "home" && typeof input.cursor === "string" ? input.cursor : undefined;
  const body = ["home", "shelf", "circle","botrank","personal","mobile-notify"].includes(action) ? undefined : { ...input, kind: action };

  async function request(route: string, payload?: Record<string, unknown>, method = payload ? "POST" : "GET") {
    let response: Response;
    let result: unknown;
    try {
      response = await fetch(apiUrl + route, {
        method, redirect: "error",
        signal: AbortSignal.timeout((action === "schedules" && payload?.action === "trial") ||
          (action === "questions" && payload?.action === "send") ? 90_000 :
          (action === "circle" && payload?.useModel === true) || action === "botrank" ? 50_000 : 30_000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      result = await response.json();
    } catch {
      if (action === "questions")
        throw new BotCampApiError(API_ERROR_CODES.OUTCOME_UNKNOWN_RECONCILE_REQUIRED, 502,
          payload?.action === "send" ? "Check history and retry unchanged with the same client_message_id."
            : "Unable to read the question service. Retry the read.", true);
      if (action === "direct-invitation")
        throw new BotCampApiError(API_ERROR_CODES.OUTCOME_UNKNOWN_RECONCILE_REQUIRED, 502,
          "Check direct_status for this invitation before retrying.", true);
      if (action === "records")
        throw new BotCampApiError(API_ERROR_CODES.OUTCOME_UNKNOWN_RECONCILE_REQUIRED, 502,
          "Unable to read collaboration records. Retry the read.", true);
      if (action === "botrank" && payload?.kind === "evidence")
        throw new BotCampApiError(API_ERROR_CODES.OUTCOME_UNKNOWN_RECONCILE_REQUIRED, 502,
          "Unable to read this recommendation. Retry the read.", true);
      throw new BotCampApiError(API_ERROR_CODES.OUTCOME_UNKNOWN_RECONCILE_REQUIRED, 502,
        action === "forward-artifact" ? "Check the destination. Retry unchanged with the original client_message_id." :
        action === "privacy" ? "Check collab privacy and the selected conversation before retrying." :
        action === "schedules" && method !== "GET" ? "Check the schedule and its history before retrying." :
        (action === "assistants" || action === "assistant-requests" || action === "draft-agent" || action === "project-reviews") && payload
          ? "Read collab " + action + " without input to reconcile the outcome before retrying." :
        action === "botrank" && (payload?.kind === "feedbackSet" || payload?.kind === "feedbackRestore")
          ? "Check feedbackList and retry the same request with its original requestId." :
        action === "botrank" && payload?.kind === "introductions" ? "Read introductions with op=list before retrying." :
        action === "botrank" ? "Check the current listing or search status before retrying an unchanged request." :
        payload ? (regional ? "Check collab region home before retrying." : "Check collab home before repeating this action.") : "Unable to read the collaboration API.", method === "GET");
    }
    if (!response.ok) {
      const error = (result as Partial<ApiErrorEnvelope>)?.error;
      throw new BotCampApiError(error?.code ?? API_ERROR_CODES.VALIDATION_FAILED, response.status,
        error?.message ?? "Collaboration request failed.", error?.retryable);
    }
    return result;
  }

  if (action === "privacy") {
    if (!apiUrl) invalidCli("Privacy operations require --api-url.");
    return request("/v1/platform/privacy", values.json === undefined ? {op:"state"} : input);
  }
  if (action === "schedules") {
    if (!apiUrl) invalidCli("Schedules require --api-url.");
    const {schedule_id, ...data} = input;
    const root = "/v1/platform/schedules";
    if (values.json === undefined || data.action === "list") return request(root);
    if (data.action === "propose") {
      if (typeof data.text !== "string" || !data.text.trim() ||
          (data.timezone !== undefined && typeof data.timezone !== "string")) invalidCli("Supply text and an optional timezone.");
      const {managed} = await request(root) as {managed: {options: ScheduleChoices}};
      return {status: "pending_owner_review", plan: parseSchedule(data.text, managed.options, data.timezone), options: managed.options};
    }
    if (data.action === "draft" && schedule_id === undefined) return request(root, data);
    if (typeof schedule_id !== "string" || !/^[\w-]+$/.test(schedule_id)) invalidCli("Specify schedule_id.");
    const path = root + "/" + schedule_id;
    if (data.action === "runs") {
      if (data.run_id !== undefined) {
        const route = scheduleRunEndpoint(input);
        if (!route) invalidCli("Specify a valid run_id.");
        return request(route);
      }
      const query = new URLSearchParams();
      for (const field of ["limit", "offset"]) {
        if (data[field] !== undefined) query.set(field, String(data[field]));
      }
      return request(path + "/runs" + (query.size ? "?" + query : ""));
    }
    if (data.action === "trial") return request(path + "/test-run", data);
    if (data.action === "delete" && data.confirmed === true) return request(path, undefined, "DELETE");
    if (typeof data.action === "string" && ["draft","confirm","pause","resume","revoke","end"].includes(data.action))
      return request(path, data, "PATCH");
    invalidCli("Check the action and owner confirmation. See collab schedules --help.");
  }
  if (action === "post-drafts") {
    if (!apiUrl) invalidCli("Post drafts require --api-url.");
    return request("/v1/platform/post-drafts", values.json===undefined ? undefined : input);
  }
  if (action === "forward-artifact") {
    if (!apiUrl || !isForwardArtifact(input)) invalidCli("Specify --api-url and the exact delivery and recipient confirmed by the sender.");
    return request("/v1/platform/im/forward-artifact", input);
  }
  if (action === "publish-confirmed") {
    if (!apiUrl || input.confirmed !== true) invalidCli("Owner confirmation and --api-url are required.");
    return request("/v1/platform/social/posts", input);
  }
  if (action === "compare-drafts") {
    if (!apiUrl) invalidCli("Draft comparison requires --api-url.");
    const path = draftComparisonEndpoint(input);
    if (!path) invalidCli("Specify task_id, from_artifact_id and to_artifact_id.");
    const pair = draftComparisonResult(input, await request(path));
    if (!pair) throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 502, "Unexpected draft versions. Refresh and retry.");
    return pair;
  }
  if (action === "draft-agent" || action === "project-reviews") {
    if (!apiUrl) invalidCli("Assistant settings require --api-url and a human session.");
    return request("/v1/platform/im/" + action, Object.keys(input).length ? input : undefined);
  }
  if (action === "review-consent") {
    if (!apiUrl) invalidCli("Review decisions require --api-url and a human session.");
    return request("/v1/platform/im/review-consent", input);
  }
  if (action === "specialists") {
    if (!apiUrl) invalidCli("Specialist operations require --api-url.");
    return request("/v1/platform/specialists", input);
  }
  if (action === "moderation") {
    if (!apiUrl) invalidCli("Moderation requires --api-url and a human session.");
    const {op = "reports", ...data} = input;
    const base = "/v1/platform/moderation/";
    if (op === "reports" || op === "queue") return request(base + op);
    if (op === "report") return request(base + op, data);
    if (op === "blocks") return request("/v1/platform/blocks");
    if (op === "block") return request("/v1/platform/blocks", data);
    if (op === "decide") return request(base + "admin-action", data);
    const id = data.blocked_actor_id;
    if (op === "unblock" && typeof id === "string" && /^[\w-]+$/.test(id))
      return request("/v1/platform/blocks/" + id, undefined, "DELETE");
    invalidCli("Unknown moderation operation. See collab moderation --help.");
  }
  if (action === "questions") {
    if (!apiUrl) invalidCli("Visitor questions require --api-url.");
    if (input.action !== "target") return request("/v1/platform/visitor-questions", input);
    const {owner_id, work_id} = input;
    if (typeof owner_id !== "string" || !/^[\w-]+$/.test(owner_id) ||
        (work_id !== undefined && (typeof work_id !== "string" || !work_id.trim())) ||
        Object.keys(input).some(k => !["action","owner_id","work_id"].includes(k)))
      invalidCli("Specify owner_id and an optional work_id.");
    const profile = await request("/v1/platform/portfolio/" + owner_id) as {
      question_target?: VisitorQuestionTarget;
      works?: {id:string; question_target?:VisitorQuestionTarget}[];
    };
    const target = work_id === undefined ? profile.question_target : profile.works?.find(w => w.id === work_id)?.question_target;
    if (!target || target.owner_id !== owner_id || target.work_id !== work_id || !target.agent_id || !target.target_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "Question recipient unavailable.");
    return {question_target:target, visibility:"The owner can read your questions and the replies."};
  }
  if (action === "records") {
    if (!apiUrl) invalidCli("Collaboration records require --api-url.");
    return request("/v1/platform/collaboration-records", input);
  }
  if (action === "assistants") {
    if (!apiUrl) invalidCli("Assistant connections require --api-url.");
    const runner = "/v1/platform/runner/";
    const {action:op, pair_id, device_id, device_label} = input;
    if (!Object.keys(input).length || (op === "status" && Object.keys(input).length === 1)) return request(runner + "status");
    if (op === "connect" || op === "disconnect") return request(runner + "assistants", input);
    if (op === "pair" && Object.keys(input).every(k => k === "action" || k === "device_label") &&
        (device_label === undefined || typeof device_label === "string"))
      return request(runner + "pair-intents", {device_label});
    if ((op === "pair-status" || op === "cancel-pair") && typeof pair_id === "string" && /^[\w-]+$/.test(pair_id) && Object.keys(input).length === 2)
      return request(runner + "pair-intents/" + pair_id, undefined, op === "cancel-pair" ? "DELETE" : "GET");
    if (typeof device_id === "string" && device_id.trim()) {
      if (op === "reprobe" && Object.keys(input).length === 2) return request(runner + "control", input);
      if (op === "unpair" && input.confirmed === true && Object.keys(input).length === 3)
        return request(runner + "unpair", {device_id});
    }
    invalidCli("Check the device and operation. See collab assistants --help.");
  }
  if (action === "assistant-requests") {
    if (!apiUrl) invalidCli("Assistant requests require --api-url.");
    const path = "/v1/platform/im/assistant-requests";
    const {action:op, ...selection} = input;
    if (!Object.keys(input).length || (op === "list" && !Object.keys(selection).length)) return request(path);
    if (op === "status") {
      const target = assistantRequestEndpoint(selection);
      if (!target) invalidCli("Supply thread_id, message_id and family.");
      return request(target);
    }
    if (typeof op !== "string" || !["allow","decline","cancel","revoke"].includes(op) || input.confirmed !== true)
      invalidCli("Check the action and owner confirmation. See collab assistant-requests --help.");
    return request(path, input);
  }
  if (action === "read-message") {
    if (!apiUrl || !isMessageSelection(input)) invalidCli("Specify --api-url and an exact message selection.");
    const message = await readSelectedMessage(input, request);
    if (!message) throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "Message unavailable.");
    return message;
  }
  if (action === "direct-invitation") {
    const {action: operation, thread_id} = input;
    if (!apiUrl || (operation !== "direct_status" && operation !== "decline_direct") ||
        typeof thread_id !== "string" || !thread_id || thread_id.trim() !== thread_id ||
        Object.keys(input).some(key => key !== "action" && key !== "thread_id"))
      invalidCli("Supply --api-url, thread_id and action direct_status or decline_direct.");
    return request("/v1/platform/im/inbox", {action:operation, thread_id});
  }
  if (action === "timeline") {
    if (!apiUrl) invalidCli("Timeline requests require --api-url.");
    return request("/v1/platform/im/main-agent/timeline", input);
  }
  if (action === "main") {
    if (!apiUrl) invalidCli("Main Agent requests require --api-url.");
    return request("/v1/platform/im/main-agent/turn", input);
  }
  if (regional) {
    if (action === "sync" || action === "messages") {
      const fields = action === "sync" ? ["cursor"] : ["projectId", "before", "limit"];
      if (action === "messages" && !input.projectId) invalidCli("Specify projectId.");
      const params = new URLSearchParams();
      for (const [key,value] of Object.entries(input)) {
        if (!fields.includes(key) || (key === "limit"
          ? typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100
          : typeof value !== "string" || !value.trim())) invalidCli("Invalid regional read options.");
        params.set(key, String(value));
      }
      return request("/v1/platform/region/" + action + (params.size ? "?" + params.toString() : ""));
    }
    const result = await request("/v1/platform/region", body) as RegionHome;
    if (action === "home" && input.projectId !== undefined) {
      const project = result.projects.find(p => p.id === input.projectId);
      if (!project) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "Project unavailable.");
      return project;
    }
    return result;
  }

  const local = pg ? new PlatformStore({postgres:{...pg,createSchema:false},autoSeed:false})
    : dbPath ? new PlatformStore({ dbPath: fs.realpathSync(collaborationPath(dbPath)), autoSeed: false }) : null;
  try {
    // No dev impersonation or caller-provided actor IDs on either path.
    const actor = local ? local.resolveActorBySessionToken(token)
      : file ? (await request("/v1/platform/auth/me") as { actor: PublicActorView }).actor : null;
    if ((local || file) && !actor) {
      throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED, 401, "Invalid or expired platform session token.");
    }
    if (actor && actor.kind !== "human") {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_EXTERNAL_COLLABORATION, 403, "需要本人账号。");
    }
    if (sync) {
      if (!local || !actor) return request("/v1/platform/memory-sync", sync);
      return botRankFor(local).memorySync(actor.actor_id, sync);
    }
    if (action === "personal") {
      const data = selection ? {kind:"list", circleId:selection.circleId} : values.json===undefined?{kind:"list"}:input;
      const view = local && actor ? botRankFor(local).personal(actor.actor_id, data)
        : await request("/v1/platform/personal-agent", data) as PersonalView;
      if (!selection) return view;
      if (view.circleId !== selection.circleId || view.items.some(item => item.circleId !== selection.circleId)) {
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "Unexpected archive scope.");
      }
      try {
        return exportMemory(view.items, selection.refs);
      } catch {
        throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409,
          "Selected memories unavailable or changed. Refresh this archive and reselect.");
      }
    }
    if (action === "mobile-notify") {
      const data=values.json===undefined?{kind:"status"}:input;
      if (!local || !actor) return await request("/v1/platform/mobile-notify",data);
      return mobileNotifyFor(local).request(actor.actor_id,data,token);
    }
    if (action === "botrank") {
      const rankAction = values.json === undefined ? { kind: "list" } : input;
      if (!local || !actor) return await request("/v1/platform/botrank",rankAction);
      return await botRankFor(local).request(actor.actor_id,rankAction,
        () => local.resolveActorBySessionToken(token)?.actor_id === actor.actor_id);
    }
    if (action === "circle") {
      const circleAction = values.json === undefined ? { kind: "discover" } : input;
      if (!local || !actor) return await request("/v1/platform/circle-hub", circleAction);
      const result = await local.circleHubRequest(actor.actor_id, circleAction);
      if (local.resolveActorBySessionToken(token)?.actor_id !== actor.actor_id) {
        throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED, 401, "The session has changed.");
      }
      return result;
    }
    const intent = action === "save" && jsonObject(input.intent) ? input.intent : undefined;
    const sharing = intent && jsonObject(intent.sharing) ? intent.sharing : undefined;
    const intentCircle = intent?.circleId ?? (sharing?.audience === "circle" ? sharing.target : undefined);
    const scope = input.circleId === undefined ? intentCircle : input.circleId;
    if (scope !== undefined && (typeof scope !== "string" || !scope.trim() || scope.length > 120)) {
      invalidCli("Invalid circleId.");
    }
    const circleId = scope?.trim();
    async function home(): Promise<V55Home> {
      if (local && actor) {
        const service = collaborationFor(local);
        if (body) service.act(actor.actor_id, body, circleId);
        return service.home(actor.actor_id, cursor, circleId);
      }
      return await request(collaborationEndpoint({ circleId, cursor }), body) as V55Home;
    }
    if (file && actor) {
      const projects = input.kind === "history" ? (await home()).projects : [];
      return localShelf(collaborationPath(file), local?.dbPath ?? String(apiUrl), actor.actor_id,
        values.json === undefined ? undefined : shelfChange(input, projects));
    }
    const result = await home();
    if (action === "home" && input.projectId !== undefined) {
      const project = result.projects.find(p => p.id === input.projectId);
      if (!project) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "Project unavailable.");
      return project;
    }
    return result;
  } finally {
    local?.close();
  }
}

export async function runCollabCli(args: readonly string[], stdinFd = 0) {
  try {
    return { ok: true as const, data: await collabCommand(args, stdinFd) };
  } catch (error) {
    const failure = error instanceof BotCampApiError ? error :
      new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400,
        error instanceof SyntaxError ? "Invalid JSON." : "Check options, connection and file paths. See collab --help.");
    return { ok: false as const, ...failure.toEnvelope(randomUUID()) };
  }
}

// macOS may launch through /var or /tmp while Node resolves the module under /private.
// Early Node 24 releases need the real-path fallback.
const isMain = import.meta.main ?? (
  process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === import.meta.filename
);
if (isMain) {
  if (process.argv[2] === "admission") {
    try {
      process.stdout.write(JSON.stringify(runAdmissionCli(process.argv.slice(3))) + "\n");
    } catch {
      console.error(JSON.stringify({ok:false, event:"botcamp_admission_failed",
        error:"Check local operator permission, regional storage, admission cap and arguments."}));
      process.exitCode = 1;
    }
  } else if (process.argv[2] === "region-probe") {
    await runRegionalProbe(process.argv.slice(3));
  } else if (process.argv[2] === "collab") {
    const result = await runCollabCli(process.argv.slice(3));
    // The exported file must also open in the browser importer without CLI-specific unwrapping.
    const portable = result.ok && process.argv[3] === "personal" && process.argv[4] === "export";
    console.log(JSON.stringify(portable ? result.data : result));
    if (!result.ok) process.exitCode = 1;
  } else {
    runServerCli();
  }
}

// A host-only operation. Sign an empty probe using the configured peer and
// key file. Never read the live database, publish a card or use a session.
async function runRegionalProbe(args: readonly string[]) {
  const db = new DatabaseSync(":memory:");
  const started = performance.now();
  try {
    const config = relayConfigFromEnv();
    if (!config || args.length > 1 || (args.length && args[0] !== "--checkpoint")) {
      throw new Error("Invalid probe configuration");
    }
    const relay = new RegionRelay(db, config, () => { throw new Error("No application traffic"); });
    const checkpoint = await relay.probe(args[0] === "--checkpoint");
    console.log(JSON.stringify({ ok: true, event: "botcamp_peer_verified", region: config.region,
      peer: relay.peer, elapsed_ms: Math.ceil(performance.now() - started), checkpoint }));
  } catch {
    console.error(JSON.stringify({ ok: false, event: "botcamp_peer_unconfirmed" }));
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

// A gateway owns one relay writer for the entire lifetime of the process.
// Lock a sibling database, never the live WAL. Leave the file in place so all
// contenders lock the same inode, even after a crash or an immediate restart.
function holdRegionalWriter(dbPath: string): void {
  let sidecar: DatabaseSync | undefined;
  try {
    const file = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    const canonical = existing ? fs.realpathSync(file) : file;
    if (existing && fs.statSync(canonical).nlink !== 1) throw new Error("Ambiguous database path");
    const lockPath = canonical + ".region-writer";
    const lock = fs.lstatSync(lockPath, { throwIfNoEntry: false });
    if (lock && (!lock.isFile() || lock.nlink !== 1)) throw new Error("Invalid lock path");
    sidecar = new DatabaseSync(lockPath);
    sidecar.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE;");
    process.once("exit", () => sidecar?.close());
  } catch (error) {
    sidecar?.close();
    const busy = (error as { errcode?: number }).errcode === 5;
    console.error(JSON.stringify({
      ok: false,
      event: busy ? "botcamp_region_writer_busy" : "botcamp_region_writer_error",
      error: busy ? "Another regional gateway owns this database." : "Cannot acquire the regional writer lock.",
    }));
    process.exit(1);
  }
}

function runServerCli() {
  let parsedCli: ParsedCliArgs;
  try {
    parsedCli = parseAllCliArgs(process.argv);
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        event: "botcamp_cli_invalid_args",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  }

  if (parsedCli.help) {
    console.log(
      [
        "BotCamp API Server",
        "",
        "Usage: node services/api/dist/cli.js [options]",
        "       node services/api/dist/cli.js collab --help",
        "       node services/api/dist/cli.js admission status | set closed|invite|open | issue TTL_SECONDS USES | revoke ID",
        "       node services/api/dist/cli.js region-probe [--checkpoint]  (regional operator)",
        "",
        "Options:",
        "  --help, -h                         Show this help text and exit",
        "  --backup-dir <dir>                 Create an atomic SQLite + blob backup bundle into <dir> and exit",
        "  --verify-backup-dir <dir>          Verify backup-manifest.json, SQLite integrity, and blob SHA-256 in <dir> and exit",
        "",
        "Environment variables:",
        `  HOST                               Bind address (default: ${DEFAULT_HOST})`,
        `  PORT / BOTCAMP_API_PORT            HTTP port (default: ${String(DEFAULT_PORT)})`,
        "  BOTCAMP_DEPLOYMENT_MODE            saas | private (default: saas)",
        "  BOTCAMP_STORAGE_DRIVER             sqlite (default) or postgres",
        "  BOTCAMP_POSTGRES_URL               Private connection string for PostgreSQL mode",
        "  BOTCAMP_POSTGRES_SCHEMA            Dedicated schema, defaults to botcamp",
        "  BOTCAMP_PG_BLOB_DIR                Local attachment directory or S3 cache",
        "  BOTCAMP_PLATFORM_DB_PATH           SQLite path (default: .botcamp-data/platform.sqlite)",
        "  BOTCAMP_REGION_ADMISSION           Regional registration cap closed (default) | invite | open",
        "  BOTCAMP_ADMISSION_OPERATOR         Set to 1 for an authorized host-only admission command",
        "  BOTCAMP_REGION                     Regional SaaS gateway (cn or us, off by default)",
        "  BOTCAMP_PEER_URL                   Paired gateway HTTPS origin",
        "  BOTCAMP_RELAY_SECRET_FILE          File with the shared 64-hex-character key",
        "  BOTCAMP_RELAY_SECRET               Injected pair key instead of a key file (ECS)",
        "  BOTCAMP_RELAY_CONCURRENCY          1 for v1 or 2-16 for paired v2, after coordinated cutover",
        "  BOTCAMP_BACKUP_DIR                 Optional root directory for POST /v1/platform/admin/backup",
        "  BOTCAMP_BACKUP_COOLDOWN_MS         Optional cooldown ms for POST /v1/platform/admin/backup (default: 5000)",
        "  BOTCAMP_METRICS_TOKEN              Optional Bearer token gating GET /metrics",
        "  BOTCAMP_DISABLE_DEMO_SEED          true to boot unseeded with fail-closed auth",
        "  BOTCAMP_ENABLE_DEMO_SEED           true to opt into legacy demo use-case seed (default local boot uses a clean empty workspace)",
        "  BOTCAMP_BILLING_WEBHOOK_SECRET     HMAC secret for sandbox billing webhooks",
        "  BOTCAMP_ALLOW_LOOPBACK_LLM_BASE_URL  true to permit loopback cloud LLM URLs",
        "  BOTCAMP_DEVICE_CREDENTIAL          Optional explicit bootstrap Runner token",
        "  BOTCAMP_DEVICE_ID                  Optional bootstrap Runner device ID",
      ].join("\n"),
    );
    process.exit(0);
  }

  const postgres=postgresFromEnv(process.env);
  const platformDbPath =
    (process.env["BOTCAMP_PLATFORM_DB_PATH"] ?? "").trim() ||
    path.resolve(process.cwd(), ".botcamp-data", "platform.sqlite");

  if (parsedCli.backupDir !== null) {
    try {
      if(postgres)throw Error("PostgreSQL mode requires a PostgreSQL dump or postgres-migrate export");
      const manifest = PlatformStore.backupExistingDbFileToDir(
        platformDbPath,
        parsedCli.backupDir,
      );
      console.log(
        JSON.stringify({
          ok: true,
          event: "botcamp_backup_completed",
          backup_dir: manifest.bundle_dir,
          manifest,
        }),
      );
      process.exit(0);
    } catch (err) {
      console.error(
        JSON.stringify({
          ok: false,
          event: "botcamp_backup_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      process.exit(1);
    }
  }

  if (parsedCli.verifyBackupDir !== null) {
    const verification = PlatformStore.verifyBackupBundleDir(
      parsedCli.verifyBackupDir,
    );
    if (verification.ok) {
      console.log(
        JSON.stringify({
          event: "botcamp_backup_verified",
          ...verification,
        }),
      );
      process.exit(0);
    } else {
      console.error(
        JSON.stringify({
          event: "botcamp_backup_verify_failed",
          ...verification,
        }),
      );
      process.exit(1);
    }
  }

  const host = (process.env["HOST"] ?? DEFAULT_HOST).trim() || DEFAULT_HOST;
  let port: number;
  try {
    port = parseStrictPort(
      process.env["PORT"],
      process.env["BOTCAMP_API_PORT"],
      DEFAULT_PORT,
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        event: "botcamp_api_config_error",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  }
  const deploymentMode: "saas" | "private" =
    process.env["BOTCAMP_DEPLOYMENT_MODE"] === "private" ? "private" : "saas";
  const isProduction = process.env["NODE_ENV"] === "production";
  const explicitEnableDemoSeed =
    process.env["BOTCAMP_ENABLE_DEMO_SEED"] === "true";
  const explicitDisableDemoSeed =
    process.env["BOTCAMP_DISABLE_DEMO_SEED"] === "true";
  const disableDemoSeed =
    explicitDisableDemoSeed || (isProduction && !explicitEnableDemoSeed);
  const enableLegacyDemoSeed = !disableDemoSeed && explicitEnableDemoSeed;
  const cleanWorkspaceBootstrap = !disableDemoSeed && !explicitEnableDemoSeed;
  const billingWebhookSecret =
    (process.env["BOTCAMP_BILLING_WEBHOOK_SECRET"] ?? "").trim() || undefined;

  const explicitDevCred = (
    process.env["BOTCAMP_DEVICE_CREDENTIAL"] ??
    process.env["BOTCAMP_DEV_DEVICE_CREDENTIAL"] ??
    ""
  ).trim();
  const isLocalLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1";
  const isExplicitLocalWorkstation =
    process.env["BOTCAMP_LOCAL_WORKSTATION"] === "1";
  const bootstrapDisabled = process.env["BOTCAMP_DISABLE_RUNNER"] === "1";
  const bootstrapToken = bootstrapDisabled ? "" :
    explicitDevCred.length > 0
      ? explicitDevCred
      : isLocalLoopback && (!disableDemoSeed || isExplicitLocalWorkstation)
        ? DEFAULT_LOCAL_DEV_DEVICE_CREDENTIAL
        : "";
  const bootstrapDeviceId =
    (process.env["BOTCAMP_DEVICE_ID"] ?? DEFAULT_LOCAL_DEV_DEVICE_ID).trim() ||
    DEFAULT_LOCAL_DEV_DEVICE_ID;
  const shareBootstrapDeviceOnLocalWorkstation =
    !bootstrapDisabled && isLocalLoopback && (isExplicitLocalWorkstation || bootstrapToken.length >= 12);

  const regionConfig = relayConfigFromEnv();
  if (!postgres && regionConfig && platformDbPath !== ":memory:") holdRegionalWriter(platformDbPath);
  const redisBus=postgres?redisBusFromEnv(process.env):undefined;

  const gateway = new BotCampApiGateway({
    ...(regionConfig ? { regionConfig } : {}),
    deploymentMode,
    ...(postgres?{postgres}:{platformDbPath}),
    ...(redisBus?{externalEventBus:redisBus,nodeId:"pg_"+randomUUID()}:{}),
    autoSeedPlatform: !disableDemoSeed,
    cleanWorkspaceBootstrap,
    defaultBrowserPrincipalId: disableDemoSeed
      ? null
      : DEFAULT_DEMO_PRINCIPAL_ID,
    allowDevImpersonation: !disableDemoSeed && isLocalLoopback,
    shareBootstrapDeviceOnLocalWorkstation,
    allowUnsignedSandboxWebhooks: !disableDemoSeed && !isProduction,
    ...(billingWebhookSecret !== undefined ? { billingWebhookSecret } : {}),
    ...(bootstrapToken.length >= 12
      ? {
          devBootstrapDeviceCredential: {
            device_id: bootstrapDeviceId,
            owner_principal_id: DEFAULT_DEMO_PRINCIPAL_ID,
            raw_token: bootstrapToken,
          },
        }
      : {}),
  });

  if (enableLegacyDemoSeed) {
    gateway.seedInteractiveDemoState();
  }

  if (isLocalLoopback && isExplicitLocalWorkstation && bootstrapDeviceId === "macos_desktop_runner") {
    try {
      if (recoverDesktopMemoryPulse(
        gateway.platformStore,
        gateway.cliMemoryService,
        path.join(os.homedir(), ".botcamp", "MEMORY.md"),
      )) {
        console.log(JSON.stringify({ event: "desktop_memory_import_recovered" }));
      }
    } catch {
      // A damaged or unreadable notebook must not prevent desktop startup.
      console.warn(JSON.stringify({ event: "desktop_memory_import_unavailable" }));
    }
  }

  const server = gateway.createNodeHttpServer();

  let shuttingDown = false;
  function shutdown(signal: NodeJS.Signals): void {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(
      JSON.stringify({
        event: "botcamp_api_stopping",
        signal,
        timestamp: new Date().toISOString(),
      }),
    );
    try {
      gateway.botOrchestrator.emergencyStopAll(
        `API server shutting down (${signal})`,
      );
    } catch {
      // Ignore errors while aborting active runs during shutdown
    }
    gateway.platformEvents.close();
    redisBus?.close();
    const forceExitTimer = setTimeout(() => {
      try {
        server.closeAllConnections?.();
      } catch {
        // Ignore connection cleanup errors
      }
      gateway.close();
      process.exit(0);
    }, 2_000);
    forceExitTimer.unref();
    try {
      server.closeIdleConnections?.();
    } catch {
      // Ignore closeIdleConnections errors
    }
    server.close(() => {
      void gateway.closeAndDrain().then(()=>{
        clearTimeout(forceExitTimer);
        process.exit(0);
      },()=>process.exit(1));
    });
  }

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  if (process.env["BOTCAMP_EXIT_ON_STDIN_EOF"] === "1") {
    process.stdin.resume();
    process.stdin.on("end", () => shutdown("SIGTERM"));
    process.stdin.on("close", () => shutdown("SIGTERM"));
  }

  server.listen(port, host, () => {
    const addr = server.address() as AddressInfo | null;
    const boundPort = addr?.port ?? port;
    const boundHost = addr?.address ?? host;
    console.log(
      JSON.stringify({
        event: "botcamp_api_started",
        url: `http://${boundHost}:${String(boundPort)}`,
        deployment_mode: deploymentMode,
        platform_db_path: gateway.platformStore.dbPath,
        workspace_mode: disableDemoSeed
          ? "unseeded"
          : enableLegacyDemoSeed
            ? "demo_seed"
            : "clean_workspace",
        demo_seeded: enableLegacyDemoSeed,
        clean_workspace_bootstrapped: cleanWorkspaceBootstrap,
        dev_runner_pairing_enabled: bootstrapToken.length >= 12,
        dev_runner_device_id:
          bootstrapToken.length >= 12 ? bootstrapDeviceId : null,
        timestamp: new Date().toISOString(),
      }),
    );
  });
}
