import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import {
  introductionCommand, isRecommendationFeedbackTurn, preferencePlan, importMemory, reconcileMemory, syncSources, syncModes, reviewMemory, personalPrompt, parsePersonalSummary, collaborationEndpoint, draftComparisonEndpoint, draftComparisonResult, scheduleRunEndpoint, isForwardArtifact, isConfirmedPost, type ConfirmedPostInput,
  isSyncWriteKey, previewMemorySupplement, previewMemorySync, syncInboxReceipt, syncInboxRequest, syncTemplate,
  personalKinds, memorySyncStatementLimit, memorySyncPacketLimit, memorySyncItemLimit,
  matchesCollaborationRecord, contactAnswer, type PreferenceResult, isMessageSelection, readSelectedMessage,
  assistantRequestEndpoint, assistantRequestStatus,
  collaborationMcpStatus, regionProjectStatus, type RegionHome, type RegionAction,
} from "@botcamp/contracts";
import type {
  A2ADirectorySearchParams,
  RankAction, RankView, BotRankMarketInput,
  CircleHubAction,
  CircleHubView,
  CollaborationMcpScope,
  DelegatedPrivacyAction,
  DelegatedCollaborationRecord,
  DelegatedRecordSelection,
  ReconnectStatus,
  ForwardArtifactInput,
  DelegatedTimelineAction,
  DelegatedVisitorQuestions,
  VisitorQuestionPage,
  ReverseMcpToolCallInput,
  ReverseMcpToolCallResult,
  ReverseMcpToolName,
  SubmitHandoffProposalInput,
  V55Action,
  V55Home,
} from "@botcamp/contracts";
import { isValidLoopbackHostHeader } from "./local-control-plane.js";

export interface ReverseMcpToolDescriptor {
  readonly name: ReverseMcpToolName;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

const taskTools: readonly ReverseMcpToolDescriptor[] =
  Object.freeze([
    Object.freeze({
      name: "context.read",
      description:
        "Read authorized task context, scoped instructions, and approved thread summaries within the active grant.",
      inputSchema: Object.freeze({
        type: "object",
        properties: {
          task_id: { type: "string" },
          thread_id: { type: "string" },
          max_messages: { type: "integer", minimum: 1, maximum: 100 },
          include_artifacts_meta: { type: "boolean" },
        },
        additionalProperties: false,
      }),
    }),
    Object.freeze({
      name: "artifact.read",
      description:
        "Read an authorized task artifact snapshot or version by artifact_id or filename.",
      inputSchema: Object.freeze({
        type: "object",
        properties: {
          task_id: { type: "string" },
          artifact_id: { type: "string" },
          filename: { type: "string" },
          revision: { type: "integer", minimum: 1 },
        },
        additionalProperties: false,
      }),
    }),
    Object.freeze({
      name: "agent.discover",
      description:
        "Discover available Agent Cards by query, skill_id, tag, online_only, or permission_profile.",
      inputSchema: Object.freeze({
        type: "object",
        properties: {
          q: { type: "string" },
          skill_id: { type: "string" },
          tag: { type: "string" },
          online_only: { type: "boolean" },
          permission_profile: {
            type: "string",
            enum: [
              "read_only_probe",
              "review_comment_only",
              "managed_workspace",
              "external_side_effect",
            ],
          },
        },
        additionalProperties: false,
      }),
    }),
    Object.freeze({
      name: "handoff.propose",
      description:
        "Submit a decoupled HandoffProposal evaluated by owner preauthorization policy or routed to human approval.",
      inputSchema: Object.freeze({
        type: "object",
        required: ["task_id", "target_bot_handle", "goal_summary"],
        properties: {
          task_id: { type: "string" },
          target_bot_handle: { type: "string" },
          goal_summary: { type: "string" },
          pinned_artifact_version_id: { type: "string" },
          pinned_artifact_sha256: { type: "string" },
          allowed_paths: { type: "array", items: { type: "string" } },
          permission_profile: {
            type: "string",
            enum: [
              "read_only_probe",
              "review_comment_only",
              "managed_workspace",
              "external_side_effect",
            ],
          },
          max_tokens: { type: "integer", minimum: 1 },
          max_cost_minor: { type: "integer", minimum: 0 },
          currency: { type: "string" },
          idempotency_key: { type: "string" },
        },
        additionalProperties: false,
      }),
    }),
    Object.freeze({
      name: "task.escalate",
      description:
        "Escalate an ambiguity, blocker, or human decision requirement on the active task.",
      inputSchema: Object.freeze({
        type: "object",
        required: ["reason"],
        properties: {
          task_id: { type: "string" },
          reason: { type: "string" },
          questions: { type: "array", items: { type: "string" } },
          idempotency_key: { type: "string" },
        },
        additionalProperties: false,
      }),
    }),
    Object.freeze({
      name: "artifact.submit_version",
      description:
        "Submit a versioned task deliverable artifact bound to the active lease_epoch.",
      inputSchema: Object.freeze({
        type: "object",
        required: ["filename", "content"],
        properties: {
          task_id: { type: "string" },
          filename: { type: "string" },
          content: { type: "string" },
          language: { type: "string" },
          summary: { type: "string" },
          expected_base_sha256: { type: ["string", "null"] },
          idempotency_key: { type: "string" },
        },
        additionalProperties: false,
      }),
    }),
  ]);

const collaborationTools: readonly ReverseMcpToolDescriptor[] =
  Object.freeze([
    Object.freeze({
      name: "collaboration.status",
      description: "Read permitted opportunity summaries, project phases and pending human decisions.",
      inputSchema: Object.freeze({
        type: "object", properties: { cursor: { type: "string" }, circleId: { type: "string" } }, additionalProperties: false,
      }),
    }),
    Object.freeze({
      name: "collaboration.propose",
      description: "Post progress to an existing project. Mention @青禾 and @海星 together to propose a goal. Both owners must authorize execution.",
      inputSchema: Object.freeze({
        type: "object", required: ["projectId", "text"], additionalProperties: false,
        properties: { projectId: { type: "string", minLength: 1 }, text: { type: "string", minLength: 1, maxLength: 4000 } },
      }),
    }),
  ]);

const MAX_BRIDGE_BODY_BYTES = 512 * 1024;
const syncSource = {type:"string", enum:syncSources};
const syncPacket = {type:"string", minLength:1, maxLength:memorySyncPacketLimit, description:"botcamp.sync v1 JSON string with selected changes only."};
const syncStatement = {type:"string", minLength:1, maxLength:memorySyncStatementLimit};
const personalTools: readonly ReverseMcpToolDescriptor[] = Object.freeze([
  {name:"personal.sync_prompt", description:"Get a memory draft template for the selected assistant. Does not schedule a task.",
    inputSchema:{type:"object",additionalProperties:false,required:["source"],
      properties:{source:syncSource,mode:{type:"string",enum:syncModes}}}},
  {name:"personal.sync_preview", description:"Check supplied changes locally. Compare against one independent original per retained change. Does not submit or approve.",
    inputSchema:{type:"object",additionalProperties:false,required:["packet"],
      properties:{packet:syncPacket,originals:{type:"array",maxItems:memorySyncItemLimit,items:{type:"string",maxLength:8000}}}}},
  {name:"personal.sync_supplement", description:"Prepare a missing change locally from a selected original. Never writes an archive.",
    inputSchema:{type:"object",additionalProperties:false,required:["source","op","kind","original"],
      properties:{source:syncSource,op:{type:"string",enum:["add","update","retire"]},
        kind:{type:"string",enum:personalKinds},original:syncStatement,previous:syncStatement}}},
  {name:"personal.sync",description:"Send only selected changes to a preauthorized private inbox for owner review. No list, approval or archive access.",
    inputSchema:{type:"object",additionalProperties:false,required:["packet"],properties:{packet:syncPacket}}},
  {name:"personal.prompt",description:"Get a profile summary template. Does not read the owner's archive.",
    inputSchema:{type:"object",additionalProperties:false,properties:{source:{type:"string",maxLength:40}}}},
  {name:"personal.parse",description:"Locally preview assistant-supplied text for human review. Cannot save, share or publish.",
    inputSchema:{type:"object",additionalProperties:false,required:["text"],
      properties:{text:{type:"string",maxLength:40000},source:{type:"string",maxLength:40}}}},
  {name:"personal.import",description:"Preview supplied text locally. Optionally compare a summary to user statements, excluding supplied known statements. Set recent for the last 12 hours. Supply UTF-8 text, never a file path. No archive access.",
    inputSchema:{type:"object",additionalProperties:false,required:["text"],
      properties:{text:{type:"string",maxLength:MAX_BRIDGE_BODY_BYTES},source:{type:"string",minLength:1,maxLength:40},recent:{type:"boolean"},
        summary:{type:"string",maxLength:40000},known:{type:"array",maxItems:300,items:{type:"string",maxLength:800}}}}},
  {name:"personal.review",description:"Compare a draft to an optional supplied excerpt locally. Returns evidence and questions for the owner. Never grants consent.",
    inputSchema:{type:"object",additionalProperties:false,required:["draft"],
      properties:{draft:{type:"string",maxLength:800},original:{type:"string",maxLength:8000}}}},
  {name:"personal.post_drafts",description:"Check or prepare private drafts from approved work summaries. Returns the pending count only.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.forward_receipt",description:"Check the receipt of one owner-sent delivery. Cannot send, confirm or read the artifact.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.publish_confirmed",description:"Submit the single square post already approved by the owner. Cannot select or change content.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.compare_drafts",description:"Read and compare only the two draft versions selected by the owner.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.specialist_turn",description:"Submit the exact writing request authorized by the owner. Returns only a receipt.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.read_message",description:"Read one owner-selected group text or private opportunity notice at its current permissions. No sending or history listing.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.assistant_status",description:"Check the status of one owner-selected assistant request. Cannot connect an assistant, approve access, or read the question or result.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.schedule_run",description:"Read the one scheduled result selected by the owner. Cannot schedule or send anything.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.recommendation_feedback",description:"Read the owner's recommendation rules or apply one exact change delegated by the owner. A change returns only its own receipt.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.prechat",description:"Read the shared conversation for the selected match without private guidance or approval requests.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.file_preview",description:"Preview the selected share with the current recipient's permission. Cannot download or approve access.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.share_public_work",description:"Send the selected public portfolio revision to one prechat participant. Never shares private files.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.main_turn",description:"Submit or recheck the exact private request delegated by the owner.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.timeline",description:"Read the one task or apply the one message classification selected by the owner.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.visitor_questions",description:"Read one delegated question thread. Cannot list conversations or send messages.",
    inputSchema:{type:"object",additionalProperties:false,properties:{offset:{type:"integer",minimum:0}}}},
  {name:"personal.direct_status",description:"Check one selected incoming invitation. Only the recipient may reply or decline.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.collaboration_records",description:"Read one selected collaboration, search or private match reminder for the current main assistant.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.report_status",description:"Read the outcome of the one report selected by the owner.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
  {name:"personal.pending",description:"Get only the owner's pending project count.",
    inputSchema:{type:"object",additionalProperties:false,properties:{}}},
]);

const circleTools: readonly ReverseMcpToolDescriptor[] = Object.freeze([
  { name: "circle.view", description: "Read active listings and match reasons in one explicitly delegated circle.",
    inputSchema: { type: "object", required: ["circleId"], additionalProperties: false, properties: { circleId: { type: "string" } } } },
  { name: "circle.suggest", description: "Prepare a private listing draft for the owner to review. Never publishes or sends.",
    inputSchema: { type: "object", required: ["circleId", "text"], additionalProperties: false,
      properties: { circleId: { type: "string" }, text: { type: "string", minLength: 1 } } } },
]);

const rankTools: readonly ReverseMcpToolDescriptor[] = [
  {name:"botrank.list",description:"Read shared recommendation cards for a delegated audience.",
    inputSchema:{type:"object",additionalProperties:false,properties:{circleId:{type:"string"},intentId:{type:"string"}}}},
  {name:"botrank.evidence",description:"Read the reasons and unresolved conditions for one owner-selected match. Supply a returned sourceId to check its current source. Cannot send messages or confirm terms.",
    inputSchema:{type:"object",additionalProperties:false,properties:{sourceId:{type:"string",minLength:1}}}},
  {name:"botrank.preview",description:"Extract an intent locally for review, without publishing.",
    inputSchema:{type:"object",required:["text"],additionalProperties:false,properties:{circleId:{type:"string"},text:{type:"string",maxLength:4000}}}},
  {name:"botrank.feedback",description:"Record an assistant assessment separately from human feedback.",
    inputSchema:{type:"object",required:["feedback","recommendationId"],additionalProperties:false,
      properties:{circleId:{type:"string"},recommendationId:{type:"string"},feedback:{enum:["useful","viewed","mismatch"]}}}},
  {name:"botrank.ask",description:"Relay missing condition names only when the owner has authorized clarification.",
    inputSchema:{type:"object",required:["matchId"],additionalProperties:false,properties:{circleId:{type:"string"},matchId:{type:"string"},
      contactToken:{type:"string",description:"Current contact token from the recommendation card, required after a pause."}}}},
  {name:"botrank.introductions",description:"Relay private introduction prompts or progress one authorized match. Cannot set permissions or answer for the owner.",
    inputSchema:{type:"object",required:["op"],additionalProperties:false,properties:{op:{enum:["list","advance"]},intentId:{type:"string",minLength:1}}}},
  {name:"botrank.prechat_status",description:"Read progress and handoff status for an explicitly delegated member match. No messages or private instructions.",
    inputSchema:{type:"object",required:["matchId"],additionalProperties:false,properties:{matchId:{type:"string",minLength:1}}}},
  {name:"botrank.search_status",description:"Read the status and deadline of one delegated search. Only the owner may change the deadline, end a search or start another.",
    inputSchema:{type:"object",required:["intentId"],additionalProperties:false,properties:{intentId:{type:"string",minLength:1,maxLength:128}}}},
  {name:"botrank.negotiate",description:"View negotiation or send one pre-approved tentative alternative.",
    inputSchema:{type:"object",required:["matchId","op"],additionalProperties:false,properties:{circleId:{type:"string"},matchId:{type:"string"},op:{enum:["view","delegate"]},version:{type:"integer"}}}},
  {name:"botrank.arrange",description:"Propose participants from current matches without reserving resources.",
    inputSchema:{type:"object",required:["matchIds","capacity"],additionalProperties:false,properties:{circleId:{type:"string"},matchIds:{type:"array",items:{type:"string"}},capacity:{type:"integer"}}}},
  {name:"botrank.allocate",description:"Calculate a proposed assignment. Does not occupy resources.",
    inputSchema:{type:"object",required:["input"],additionalProperties:false,properties:{circleId:{type:"string"},input:{type:"object"}}}},
];

const regionalTools: readonly ReverseMcpToolDescriptor[] = Object.freeze([
  { name: "region.status", description: "Read phase and approval status of a delegated regional project.",
    inputSchema: { type: "object", required: ["projectId"], additionalProperties: false, properties: { projectId: { type: "string" } } } },
  { name: "region.suggest", description: "Leave a local suggestion pending human review. No delivery to the peer.",
    inputSchema: { type: "object", required: ["projectId", "text"], additionalProperties: false,
      properties: { projectId: { type: "string" }, text: { type: "string", minLength: 1, maxLength: 4000 } } } },
  { name: "region.search", description: "Fetch published cards for the exact query and destination selected by the owner.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
]);

export const BUILTIN_REVERSE_MCP_TOOL_DESCRIPTORS_BY_SCOPE = Object.freeze({
  task: taskTools,
  collaboration: collaborationTools,
  regional: regionalTools,
  circle: circleTools,
  botrank: rankTools,
  personal: personalTools,
});
// The V54 SDK exports the six task tools. Collaboration requires a separate delegation.
export const BUILTIN_REVERSE_MCP_TOOL_DESCRIPTORS = BUILTIN_REVERSE_MCP_TOOL_DESCRIPTORS_BY_SCOPE.task;
export const REVERSE_MCP_TOOL_NAMES: readonly ReverseMcpToolName[] = Object.freeze(
  Object.values(BUILTIN_REVERSE_MCP_TOOL_DESCRIPTORS_BY_SCOPE).flatMap(tools => tools.map(tool => tool.name)),
);

export function isReverseMcpToolName(value: unknown): value is ReverseMcpToolName {
  return typeof value === "string" && REVERSE_MCP_TOOL_NAMES.some(name => name === value);
}

const DEFAULT_BRIDGE_TIMEOUT_MS = 15_000;
const MCP_PROTOCOL_VERSION = "2024-11-05";

function safeConstantTimeMatch(expected: string, candidate: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const candidateBuf = Buffer.from(candidate, "utf8");
  if (expectedBuf.length !== candidateBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, candidateBuf);
}

function scrubTokenOccurrences(
  rawText: string,
  secrets: readonly string[],
): string {
  let out = rawText;
  for (const secret of secrets) {
    if (secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED_REVERSE_MCP_TOKEN]");
    }
  }
  return redactSensitiveDiagnostics(out);
}

export class ReverseMcpError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;

  constructor(message: string, statusCode = 500, errorCode = "REVERSE_MCP_ERROR") {
    super(message);
    this.name = "ReverseMcpError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

const humanOnly = () => new ReverseMcpError(
  "Only a human owner can confirm collaboration decisions or change sharing.",
  403, "HUMAN_CONFIRMATION_REQUIRED",
);

function disallowedTool(name: unknown) {
  if (typeof name === "string" && (name.startsWith("personal.") || name.startsWith("botrank.") || name.startsWith("collaboration.") || name.startsWith("region.") || name.startsWith("circle.") ||
      ["grant", "accept", "approve", "sharing"].includes(name))) return humanOnly();
  return new ReverseMcpError("Unknown or disallowed Reverse MCP tool.", 400, "VALIDATION_FAILED");
}

function checkCollaborationArguments({ tool_name, arguments: args }: ReverseMcpToolCallInput) {
  const rank = rankTools.find(tool=>tool.name===tool_name) ?? personalTools.find(tool=>tool.name===tool_name);
  if(rank){
    const properties=rank.inputSchema.properties as Record<string,unknown>;
    if(Object.keys(args).some(k=>!Object.hasOwn(properties,k)))throw humanOnly();
    return;
  }
  const allowed = tool_name === "region.search" ? [] : tool_name === "region.status" ? ["projectId"]
    : tool_name === "circle.view" ? ["circleId"] : tool_name === "circle.suggest" ? ["circleId", "text"]
    : tool_name === "region.suggest" || tool_name === "collaboration.propose" ? ["projectId", "text"] : ["cursor", "circleId"];
  if (Object.keys(args).some(key => !allowed.includes(key))) throw humanOnly();
}

export interface ReverseMcpClientOptions {
  /** Upstream BotCamp API base URL (or local bridge base URL). */
  readonly apiUrl: string;
  /** Short-lived Ed25519 JWS `reverse_mcp_token` (used when calling upstream API directly). */
  readonly reverseMcpToken?: string;
  /** Per-attempt ephemeral secret when calling through `LocalReverseMcpBridge`. */
  readonly localBridgeSecret?: string;
  readonly leaseEpoch?: number;
  readonly traceId?: string | null;
  readonly spanId?: string | null;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Programmatic TypeScript helper for BotCamp V54 Reverse MCP platform tools:
 * Automatically attaches `Authorization: Bearer <reverse_mcp_token>` + `x-lease-epoch`
 * without ever writing the token to disk, CLI arguments, prompts, or logs.
 */
export class ReverseMcpClient {
  readonly #apiUrl: string;
  readonly #reverseMcpToken: string;
  readonly #localBridgeSecret: string;
  #leaseEpoch: number;
  readonly #traceId: string | null;
  readonly #spanId: string | null;
  readonly #timeoutMs: number;
  readonly #fetchImpl: typeof fetch;

  constructor(options: ReverseMcpClientOptions) {
    this.#apiUrl = options.apiUrl.trim().replace(/\/+$/, "");
    this.#reverseMcpToken = (options.reverseMcpToken ?? "").trim();
    this.#localBridgeSecret = (options.localBridgeSecret ?? "").trim();
    if (this.#reverseMcpToken.length === 0 && this.#localBridgeSecret.length === 0) {
      throw new ReverseMcpError(
        "ReverseMcpClient requires either reverseMcpToken or localBridgeSecret.",
        401,
        "UNAUTHORIZED",
      );
    }
    this.#leaseEpoch =
      typeof options.leaseEpoch === "number" && Number.isFinite(options.leaseEpoch)
        ? Math.max(0, Math.trunc(options.leaseEpoch))
        : 0;
    this.#traceId = options.traceId?.trim() || null;
    this.#spanId = options.spanId?.trim() || null;
    this.#timeoutMs = Math.max(
      200,
      options.timeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS,
    );
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  updateLeaseEpoch(nextEpoch: number): void {
    if (Number.isFinite(nextEpoch) && nextEpoch >= 0) {
      this.#leaseEpoch = Math.trunc(nextEpoch);
    }
  }

  #buildHeaders(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      "x-lease-epoch": String(this.#leaseEpoch),
      "x-runner-lease-epoch": String(this.#leaseEpoch),
    };
    if (hasJsonBody) {
      headers["content-type"] = "application/json";
    }
    if (this.#reverseMcpToken.length > 0) {
      headers["authorization"] = `Bearer ${this.#reverseMcpToken}`;
    }
    if (this.#localBridgeSecret.length > 0) {
      headers["x-botcamp-bridge-secret"] = this.#localBridgeSecret;
    }
    if (this.#traceId) {
      headers["x-trace-id"] = this.#traceId;
    }
    if (this.#spanId) {
      headers["x-span-id"] = this.#spanId;
    }
    return headers;
  }

  #redact(text: string): string {
    return scrubTokenOccurrences(text, [
      this.#reverseMcpToken,
      this.#localBridgeSecret,
    ]);
  }

  #redactStructured<T>(value: T): T {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string") {
      return value;
    }
    return JSON.parse(this.#redact(serialized)) as T;
  }

  async listTools(): Promise<readonly ReverseMcpToolDescriptor[]> {
    let response: Response;
    try {
      response = await this.#fetchImpl(`${this.#apiUrl}/v1/mcp/reverse/tools`, {
        method: "GET",
        headers: this.#buildHeaders(false),
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (err) {
      throw new ReverseMcpError(
        this.#redact(err instanceof Error ? err.message : String(err)),
        503,
        "NETWORK_ERROR",
      );
    }

    const rawText = await response.text().catch(() => "");
    let parsed: unknown = null;
    let parseOk = false;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText) as unknown;
        parseOk = true;
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const errMsg =
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>)["error"] === "object" &&
        (parsed as { error?: { message?: unknown } }).error?.message
          ? String((parsed as { error: { message: unknown } }).error.message)
          : `Reverse MCP tools discovery failed (HTTP ${String(response.status)}).`;
      throw new ReverseMcpError(
        this.#redact(errMsg),
        response.status,
        "REVERSE_MCP_HTTP_ERROR",
      );
    }

    if (
      !parseOk ||
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new ReverseMcpError(
        "Malformed JSON response from Reverse MCP tools endpoint.",
        502,
        "INVALID_UPSTREAM_RESPONSE",
      );
    }

    const obj = parsed as Record<string, unknown>;
    const rawTools = Array.isArray(obj["tools"])
      ? (obj["tools"] as unknown[])
      : obj["result"] !== null &&
          typeof obj["result"] === "object" &&
          Array.isArray((obj["result"] as Record<string, unknown>)["tools"])
        ? ((obj["result"] as Record<string, unknown>)["tools"] as unknown[])
        : null;
    if (!rawTools) {
      throw new ReverseMcpError(
        "Reverse MCP tools response is missing a valid tools array.",
        502,
        "INVALID_UPSTREAM_RESPONSE",
      );
    }

    const descriptors: ReverseMcpToolDescriptor[] = [];
    for (const item of rawTools) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        continue;
      }
      const t = item as Record<string, unknown>;
      const name = t["name"];
      if (!isReverseMcpToolName(name)) {
        continue;
      }
      const description =
        typeof t["description"] === "string"
          ? this.#redact(t["description"])
          : "";
      const schema =
        (t["inputSchema"] ?? t["input_schema"]) !== null &&
        typeof (t["inputSchema"] ?? t["input_schema"]) === "object" &&
        !Array.isArray(t["inputSchema"] ?? t["input_schema"])
          ? this.#redactStructured(
              (t["inputSchema"] ?? t["input_schema"]) as Record<string, unknown>,
            )
          : { type: "object" };
      descriptors.push(
        Object.freeze({
          name,
          description,
          inputSchema: Object.freeze({ ...schema }),
        }),
      );
    }
    return Object.freeze(descriptors);
  }

  async callTool(
    input: ReverseMcpToolCallInput,
  ): Promise<ReverseMcpToolCallResult> {
    if (!isReverseMcpToolName(input.tool_name)) {
      throw disallowedTool(input.tool_name);
    }
    if (input.tool_name.startsWith("personal.") || input.tool_name.startsWith("botrank.") || input.tool_name.startsWith("collaboration.") || input.tool_name.startsWith("region.") || input.tool_name.startsWith("circle.")) {
      checkCollaborationArguments(input);
      if (!this.#localBridgeSecret || this.#reverseMcpToken) {
        throw new ReverseMcpError("A task grant does not delegate collaboration.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
      }
    }

    const bodyPayload: Record<string, unknown> = {
      tool_name: input.tool_name,
      arguments: input.arguments,
      ...(input.idempotency_key
        ? { idempotency_key: input.idempotency_key }
        : {}),
    };

    let response: Response;
    try {
      response = await this.#fetchImpl(`${this.#apiUrl}/v1/mcp/reverse`, {
        method: "POST",
        headers: this.#buildHeaders(true),
        body: JSON.stringify(bodyPayload),
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (err) {
      throw new ReverseMcpError(
        this.#redact(err instanceof Error ? err.message : String(err)),
        503,
        "NETWORK_ERROR",
      );
    }

    const rawText = await response.text().catch(() => "");
    let parsed: unknown = null;
    let parseOk = false;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText) as unknown;
        parseOk = true;
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      let code = "REVERSE_MCP_HTTP_ERROR";
      let message = `Reverse MCP tool "${input.tool_name}" failed (HTTP ${String(response.status)}).`;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (obj["error"] !== null && typeof obj["error"] === "object") {
          const errObj = obj["error"] as Record<string, unknown>;
          if (typeof errObj["code"] === "string") code = errObj["code"];
          if (typeof errObj["message"] === "string") message = errObj["message"];
        } else if (typeof obj["message"] === "string") {
          message = obj["message"];
        }
      }
      throw new ReverseMcpError(this.#redact(message), response.status, code);
    }

    if (
      !parseOk ||
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new ReverseMcpError(
        `Malformed JSON response from Reverse MCP tool "${input.tool_name}".`,
        502,
        "INVALID_UPSTREAM_RESPONSE",
      );
    }

    const obj = parsed as Record<string, unknown>;
    if (obj["jsonrpc"] === "2.0") {
      if (obj["error"] !== undefined && obj["error"] !== null) {
        const rpcErr = obj["error"] as Record<string, unknown>;
        throw new ReverseMcpError(
          this.#redact(
            typeof rpcErr["message"] === "string"
              ? rpcErr["message"]
              : "Reverse MCP JSON-RPC error.",
          ),
          400,
          String(rpcErr["code"] ?? "JSONRPC_ERROR"),
        );
      }
      if (
        !Object.prototype.hasOwnProperty.call(obj, "result") ||
        obj["result"] === null ||
        typeof obj["result"] !== "object" ||
        Array.isArray(obj["result"])
      ) {
        throw new ReverseMcpError(
          `Reverse MCP JSON-RPC envelope missing valid result object for "${input.tool_name}".`,
          502,
          "INVALID_UPSTREAM_RESPONSE",
        );
      }
      const rpcRes = obj["result"] as Record<string, unknown>;
      if (
        rpcRes["tool_name"] !== undefined &&
        rpcRes["tool_name"] !== input.tool_name
      ) {
        throw new ReverseMcpError(
          `Reverse MCP JSON-RPC tool mismatch for "${input.tool_name}".`,
          502,
          "INVALID_UPSTREAM_RESPONSE",
        );
      }
      const hasKnownPayloadKey =
        (rpcRes["structuredContent"] !== null &&
          typeof rpcRes["structuredContent"] === "object" &&
          !Array.isArray(rpcRes["structuredContent"])) ||
        (rpcRes["data"] !== null &&
          typeof rpcRes["data"] === "object" &&
          !Array.isArray(rpcRes["data"])) ||
        Array.isArray(rpcRes["content"]);
      if (!hasKnownPayloadKey) {
        throw new ReverseMcpError(
          `Reverse MCP JSON-RPC result missing structured payload for "${input.tool_name}".`,
          502,
          "INVALID_UPSTREAM_RESPONSE",
        );
      }
      const rawStructured =
        rpcRes["structuredContent"] !== null &&
        typeof rpcRes["structuredContent"] === "object" &&
        !Array.isArray(rpcRes["structuredContent"])
          ? (rpcRes["structuredContent"] as Record<string, unknown>)
          : rpcRes["data"] !== null &&
              typeof rpcRes["data"] === "object" &&
              !Array.isArray(rpcRes["data"])
            ? (rpcRes["data"] as Record<string, unknown>)
            : rpcRes;
      const safeStructured = this.#redactStructured(rawStructured);
      return Object.freeze({
        ok: rpcRes["isError"] !== true && rpcRes["ok"] !== false,
        tool_name: input.tool_name,
        trace_id:
          typeof rpcRes["trace_id"] === "string"
            ? this.#redact(rpcRes["trace_id"])
            : (this.#traceId ?? `trc_${randomUUID()}`),
        data: Object.freeze({ ...safeStructured }),
      });
    }

    if (
      typeof obj["ok"] !== "boolean" ||
      obj["data"] === null ||
      typeof obj["data"] !== "object" ||
      Array.isArray(obj["data"]) ||
      (obj["tool_name"] !== undefined && obj["tool_name"] !== input.tool_name)
    ) {
      throw new ReverseMcpError(
        `Invalid Reverse MCP response envelope for "${input.tool_name}".`,
        502,
        "INVALID_UPSTREAM_RESPONSE",
      );
    }

    const rawDataField = obj["data"] as Record<string, unknown>;
    const safeDataField = this.#redactStructured(rawDataField);
    return Object.freeze({
      ok: obj["ok"],
      tool_name: input.tool_name,
      trace_id:
        typeof obj["trace_id"] === "string"
          ? this.#redact(obj["trace_id"])
          : (this.#traceId ?? `trc_${randomUUID()}`),
      data: Object.freeze({ ...safeDataField }),
    });
  }

  readContext(args: {
    readonly task_id?: string;
    readonly thread_id?: string;
    readonly max_messages?: number;
    readonly include_artifacts_meta?: boolean;
  } = {}): Promise<ReverseMcpToolCallResult> {
    return this.callTool({
      tool_name: "context.read",
      arguments: { ...args },
    });
  }

  readArtifact(args: {
    readonly task_id?: string;
    readonly artifact_id?: string;
    readonly filename?: string;
    readonly revision?: number;
  }): Promise<ReverseMcpToolCallResult> {
    return this.callTool({
      tool_name: "artifact.read",
      arguments: { ...args },
    });
  }

  discoverAgents(
    args: A2ADirectorySearchParams = {},
  ): Promise<ReverseMcpToolCallResult> {
    return this.callTool({
      tool_name: "agent.discover",
      arguments: { ...args },
    });
  }

  proposeHandoff(
    args: SubmitHandoffProposalInput,
  ): Promise<ReverseMcpToolCallResult> {
    const idempotencyKey = args.idempotency_key ?? `idem_${randomUUID()}`;
    return this.callTool({
      tool_name: "handoff.propose",
      arguments: { ...args, idempotency_key: idempotencyKey },
      idempotency_key: idempotencyKey,
    });
  }

  escalateTask(args: {
    readonly task_id?: string;
    readonly reason: string;
    readonly questions?: readonly string[];
    readonly idempotency_key?: string;
  }): Promise<ReverseMcpToolCallResult> {
    const idempotencyKey = args.idempotency_key ?? `idem_${randomUUID()}`;
    return this.callTool({
      tool_name: "task.escalate",
      arguments: { ...args, idempotency_key: idempotencyKey },
      idempotency_key: idempotencyKey,
    });
  }

  submitArtifactVersion(args: {
    readonly task_id?: string;
    readonly filename: string;
    readonly content: string;
    readonly language?: string;
    readonly summary?: string;
    readonly expected_base_sha256?: string | null;
    readonly idempotency_key?: string;
  }): Promise<ReverseMcpToolCallResult> {
    const idempotencyKey = args.idempotency_key ?? `idem_${randomUUID()}`;
    return this.callTool({
      tool_name: "artifact.submit_version",
      arguments: { ...args, idempotency_key: idempotencyKey },
      idempotency_key: idempotencyKey,
    });
  }
}

interface BridgeOptions {
  readonly apiUrl: string;
  readonly leaseEpoch?: number;
  readonly traceId?: string | null;
  readonly spanId?: string | null;
  readonly port?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  /**
   * Enforces per-attempt ephemeral `x-botcamp-bridge-secret` (or `Authorization: Bearer <localBridgeSecret>`)
   * on the loopback HTTP listener so unprivileged local processes/browsers cannot hijack the bridge.
   * Defaults to `true`.
   */
  readonly requireLocalSecret?: boolean;
}

/** The trusted host selects exactly one credential and scope before attaching an Agent. */
export type LocalReverseMcpBridgeOptions = BridgeOptions & (
  | { readonly reverseMcpToken: string; readonly collaboration?: never }
  | { readonly reverseMcpToken?: never; readonly collaboration: CollaborationMcpScope & { readonly sessionToken: string } }
);

function recordSelection(selection?: DelegatedRecordSelection): DelegatedRecordSelection | undefined {
  if (!selection || typeof selection.main_id !== "string" || !selection.main_id.trim() ||
      Object.keys(selection).length !== 2) return;
  const {main_id} = selection;
  if ("match_id" in selection && typeof selection.match_id === "string" && /^brm_[\w-]{1,124}$/u.test(selection.match_id)) {
    return {main_id, match_id: selection.match_id};
  }
  if ("id" in selection && typeof selection.id === "string" && selection.id.trim()) {
    return {main_id, id: selection.id};
  }
  if ("query" in selection && typeof selection.query === "string" && selection.query.normalize("NFKC").trim()) {
    return {main_id, query: selection.query};
  }
}

function questionSelection(grant?: DelegatedVisitorQuestions): DelegatedVisitorQuestions | undefined {
  if (!grant || typeof grant.id !== "string" || !grant.id.trim() ||
      typeof grant.main_id !== "string" || !grant.main_id.trim() || Object.keys(grant).length !== 2) return;
  return {id:grant.id, main_id:grant.main_id};
}

// A response for another thread, a full mailbox or private gateway metadata
// must never reach a delegated reader, even if an old gateway ignores the id.
function questionPage(result: VisitorQuestionPage, selectedId: string) {
  if (!result?.thread || result.thread.id !== selectedId)
    throw new ReverseMcpError("Conversation unavailable.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
  const {id, owner_id, owner_name, visitor_id, visitor_name, agent_id, agent_name, work_id, work_title} = result.thread;
  const thread = {id, owner_id, owner_name, visitor_id, visitor_name, agent_id, agent_name,
    ...(result.thread.visitor_handle !== undefined ? {visitor_handle:result.thread.visitor_handle} : {}),
    ...(work_id !== undefined ? {work_id, work_title} : {})};
  const {total, turns} = result;
  if (Object.values(thread).some(field => typeof field !== "string") ||
      !Number.isSafeInteger(total) || total < 0 || !Array.isArray(turns) ||
      turns.some(t => !Number.isSafeInteger(t?.seq) || typeof t?.question !== "string" || typeof t?.answer !== "string"))
    throw new ReverseMcpError("Invalid conversation response.", 502, "INVALID_UPSTREAM_RESPONSE");
  return {thread, total, turns:turns.map(({seq,question,answer}) => ({seq,question,answer}))};
}

/** V55 never receives a task JWS. The local Agent only gets a per-bridge secret. */
class CollaborationTools {
  readonly #scope: CollaborationMcpScope;
  readonly #endpoint: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #timeout: number;

  constructor(options: BridgeOptions, scope: CollaborationMcpScope, token: string) {
    const feedback = structuredClone(scope.personal?.recommendationFeedback);
    const reportId = scope.personal?.reportStatus?.report_id;
    const selection = recordSelection(scope.personal?.collaborationRecords);
    const posts=scope.personal?.postDrafts;
    const receipt = scope.personal?.forwardReceipt;
    const questions = questionSelection(scope.personal?.visitorQuestions);
    const invitation = scope.personal?.directInvitation?.thread_id;
    this.#scope = {
      projectIds: [...scope.projectIds],
      personal: {
        ...(feedback && ["feedbackList", "feedbackSet", "feedbackRestore"].includes(feedback.kind)
          ? {recommendationFeedback: feedback} : {}),
        ...(posts && (posts.kind==="collect" || posts.kind==="status") && typeof posts.main_id==="string" &&
          posts.main_id.trim() && Object.keys(posts).length===2 ? {postDrafts:{kind:posts.kind,main_id:posts.main_id}} : {}),
        ...(receipt && typeof receipt.main_id === "string" && receipt.main_id && isForwardArtifact(receipt.delivery)
          ? {forwardReceipt: {main_id: receipt.main_id, delivery: structuredClone(receipt.delivery)}} : {}),
        ...(isConfirmedPost(scope.personal?.confirmedPost) ? {confirmedPost: structuredClone(scope.personal.confirmedPost)} : {}),
        ...(scope.personal?.compareDrafts ? {compareDrafts: {...scope.personal.compareDrafts}} : {}),
        ...(scope.personal?.specialistTurn ? {specialistTurn: {...scope.personal.specialistTurn}} : {}),
        ...(isMessageSelection(scope.personal?.selectedMessage)
          ? {selectedMessage: {...scope.personal.selectedMessage}} : {}),
        ...(scope.personal?.assistantRequest && assistantRequestEndpoint(scope.personal.assistantRequest)
          ? {assistantRequest: {...scope.personal.assistantRequest}} : {}),
        ...(scope.personal?.scheduleRun && scheduleRunEndpoint(scope.personal.scheduleRun)
          ? {scheduleRun: {...scope.personal.scheduleRun}} : {}),
        ...(scope.personal?.prechat ? {prechat: {...scope.personal.prechat}} : {}),
        ...(scope.personal?.filePreview ? {filePreview: {...scope.personal.filePreview}} : {}),
        ...(scope.personal?.publicWork ? {publicWork: {...scope.personal.publicWork}} : {}),
        ...(scope.personal?.mainTurn ? {mainTurn: structuredClone(scope.personal.mainTurn)} : {}),
        ...(scope.personal?.timeline ? {timeline: {...scope.personal.timeline}} : {}),
        ...(typeof reportId === "string" && /^rpt_[a-z0-9_-]+$/i.test(reportId) ? {reportStatus:{report_id:reportId}} : {}),
        ...(typeof invitation === "string" && invitation && invitation.trim() === invitation
          ? {directInvitation: {thread_id: invitation}} : {}),
        ...(selection ? {collaborationRecords: selection} : {}),
        ...(questions ? {visitorQuestions: questions} : {}),
        drafts:scope.personal?.drafts===true,pendingCount:scope.personal?.pendingCount===true,
        ...(isSyncWriteKey(scope.personal?.syncWriteKey) ? {syncWriteKey:scope.personal.syncWriteKey} : {})},
      ...(scope.botrank?{botrank:{
        ...(scope.botrank.evidence ? {evidence:{...scope.botrank.evidence}} : {}),
        members:scope.botrank.members===true,circleIds:[...(scope.botrank.circleIds??[])],
        prechatMatchIds:[...(scope.botrank.prechatMatchIds??[])],
        searchIntentIds:Array.isArray(scope.botrank.searchIntentIds)?[...scope.botrank.searchIntentIds]:[],
        introductions:scope.botrank.introductions===true,
        feedback:scope.botrank.feedback===true,clarify:scope.botrank.clarify===true,counteroffer:scope.botrank.counteroffer===true,
      }}:{}),
      ...(scope.regional ? {regional: {
        projectIds: [...scope.regional.projectIds], allowSuggest: scope.regional.allowSuggest === true,
        ...(scope.regional.search ? {search: {...scope.regional.search}} : {}),
      }} : {}),
      circleIds: Array.isArray(scope.circleIds) ? [...scope.circleIds] : [],
      readOpportunities: scope.readOpportunities === true,
      allowPropose: scope.allowPropose === true && scope.projectIds.length > 0,
    };
    this.#endpoint = options.apiUrl.trim().replace(/\/+$/, "");
    this.#token = token;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
    this.#timeout = options.timeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS;
  }

  // Resolve the session on every request. Never forward caller-supplied action objects.
  async #request(path: string, message?: {action:"delegated";id:string;client_id:string;text:string} | ConfirmedPostInput | NonNullable<CollaborationMcpScope["personal"]>["postDrafts"] | {kind:"status"} | NonNullable<CollaborationMcpScope["personal"]>["mainTurn"] | Extract<V55Action, { kind: "message" }> | RegionAction | RankAction |
    (ForwardArtifactInput & {main_id:string}) |
    {action:"direct_status";thread_id:string} |
    DelegatedPrivacyAction | DelegatedTimelineAction | DelegatedRecordSelection |
    (DelegatedVisitorQuestions & {action:"read"; offset:number}) | Extract<CircleHubAction, { kind: "view" | "suggest" }>) {
    let response: Response;
    let result: unknown;
    try {
      response = await this.#fetch(this.#endpoint + path, {
        method: message ? "POST" : "GET",
        redirect: "error", signal: AbortSignal.timeout(this.#timeout),
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        ...(message ? { body: JSON.stringify(message) } : {}),
      });
      result = await response.json();
    } catch {
      if (path === "/v1/platform/visitor-questions/assistant")
        throw new ReverseMcpError("Unable to read this conversation.", 502, "NETWORK_ERROR");
      if (path === "/v1/platform/im/inbox")
        throw new ReverseMcpError("Unable to read invitation status. Retry the read.", 502, "NETWORK_ERROR");
      if (path === "/v1/platform/collaboration-records/assistant")
        throw new ReverseMcpError("Unable to read collaboration records.", 502, "NETWORK_ERROR");
      if (message && "kind" in message && message.kind === "evidence")
        throw new ReverseMcpError("Unable to read this recommendation. Retry the read.", 502, "NETWORK_ERROR");
      throw new ReverseMcpError(
        message && "kind" in message && (message.kind === "feedbackSet" || message.kind === "feedbackRestore")
          ? "Check recommendation rules and retry with the same requestId."
          : message ? "Check project status before resending." : "Unable to read the collaboration API.",
        502, message ? "OUTCOME_UNKNOWN_RECONCILE_REQUIRED" : "NETWORK_ERROR",
      );
    }
    if (!response.ok) {
      const error = (result as { error?: { code?: string; message?: string } })?.error;
      throw new ReverseMcpError(error?.message ?? "Collaboration request failed.", response.status, error?.code);
    }
    return result;
  }

  async listTools() {
    await this.#request(collaborationEndpoint({links:true}));
    const tools = collaborationTools.filter(tool =>
      tool.name === "collaboration.status" || this.#scope.allowPropose);
    if (this.#scope.circleIds?.length) tools.push(...circleTools);
    const personal = this.#scope.personal;
    tools.push(...personalTools.filter(t => t.name === "personal.main_turn" ? !!personal?.mainTurn :
      t.name === "personal.timeline" ? !!personal?.timeline :
      t.name === "personal.visitor_questions" ? !!personal?.visitorQuestions :
      t.name === "personal.direct_status" ? !!personal?.directInvitation :
      t.name === "personal.collaboration_records" ? !!personal?.collaborationRecords :
      t.name === "personal.recommendation_feedback" ? !!personal?.recommendationFeedback :
      t.name === "personal.specialist_turn" ? !!personal?.specialistTurn :
      t.name === "personal.post_drafts" ? !!personal?.postDrafts :
      t.name === "personal.forward_receipt" ? !!personal?.forwardReceipt :
      t.name === "personal.publish_confirmed" ? !!personal?.confirmedPost :
      t.name === "personal.read_message" ? !!personal?.selectedMessage :
      t.name === "personal.assistant_status" ? !!personal?.assistantRequest :
      t.name === "personal.schedule_run" ? !!personal?.scheduleRun :
      t.name === "personal.prechat" ? !!personal?.prechat :
      t.name === "personal.file_preview" ? !!personal?.filePreview :
      t.name === "personal.share_public_work" ? !!personal?.publicWork :
      t.name === "personal.compare_drafts" ? !!personal?.compareDrafts :
      t.name === "personal.report_status" ? !!personal?.reportStatus :
      t.name === "personal.pending" ? personal?.pendingCount :
      t.name === "personal.sync" ? !!personal?.syncWriteKey : personal?.drafts));
    const rank=this.#scope.botrank;
    if (rank) tools.push(...rankTools.filter(t => {
      if (t.name === "botrank.search_status") return !!rank.searchIntentIds?.length;
      if (t.name === "botrank.evidence") return !!rank.evidence;
      if (t.name === "botrank.prechat_status") return rank.members && rank.prechatMatchIds?.length;
      if (t.name === "botrank.introductions") return rank.members && rank.introductions;
      if (!rank.members && !rank.circleIds?.length) return false;
      return t.name==="botrank.feedback"?rank.feedback:t.name==="botrank.ask"?rank.clarify:true;
    }));
    const regional = this.#scope.regional;
    if (!regional) return tools;
    await this.#request("/v1/platform/region");
    return tools.concat(regionalTools.filter(tool => tool.name === "region.search" ? !!regional.search
      : regional.projectIds.length > 0 && (tool.name === "region.status" || regional.allowSuggest)));
  }

  async #submitSync(packet: unknown) {
    const key = this.#scope.personal?.syncWriteKey;
    if (!key) throw humanOnly();
    let request;
    try {
      if (typeof packet !== "string") throw Error("Expected JSON text.");
      request = syncInboxRequest(this.#endpoint, key, packet);
    } catch {
      throw new ReverseMcpError("Check the supplied memory packet.", 400, "VALIDATION_FAILED");
    }
    // The human session is checked separately. Never use it to submit on the Agent's behalf.
    await this.#request(collaborationEndpoint({links:true}));
    try {
      const response = await this.#fetch(request.url, {...request.init, signal:AbortSignal.timeout(this.#timeout)});
      if (!response.ok) throw new ReverseMcpError("Check the write grant and source.", response.status,
        response.status === 403 ? "FORBIDDEN_RESOURCE_DOMAIN" : "VALIDATION_FAILED");
      return syncInboxReceipt(response.status, await response.json());
    } catch (error) {
      if (error instanceof ReverseMcpError) throw error;
      throw new ReverseMcpError("Check the inbox before retrying.", 502, "OUTCOME_UNKNOWN_RECONCILE_REQUIRED");
    }
  }

  #delegatedCircle(value: unknown): string {
    if (typeof value !== "string" || !value.trim() || !this.#scope.circleIds?.includes(value)) {
      throw new ReverseMcpError("Circle is outside the delegation.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
    }
    return value;
  }

  async #circle(input: ReverseMcpToolCallInput): Promise<ReverseMcpToolCallResult> {
    checkCollaborationArguments(input);
    const { tool_name, arguments: args } = input;
    const circleId = this.#delegatedCircle(args.circleId);
    const text = args.text;
    const action = tool_name === "circle.view" ? { kind: "view", circleId } as const :
      tool_name === "circle.suggest" && typeof text === "string" ? { kind: "suggest", circleId, text } as const : null;
    if (!action) throw new ReverseMcpError("Supply text.", 400, "VALIDATION_FAILED");
    const hub = await this.#request("/v1/platform/circle-hub", action) as CircleHubView;
    if (hub.circle?.id !== circleId || !hub.circle.role || hub.circle.status !== "joined" || hub.circle.archived) {
      throw new ReverseMcpError("Active circle membership required.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
    }
    const trace_id = "trc_" + randomUUID();
    if (action.kind === "suggest") {
      return { ok: true, tool_name, trace_id, data: { circleId, suggestion: hub.suggestion, status: "pending_owner_review" } };
    }
    // Never expose management queues, held posts, identities, contact requests or personal profiles.
    const listings = hub.listings.filter(item => item.circleId === circleId && item.state === "active")
      .map(({id, kind, title, body, city, fields, mine, createdAt}) => ({id, kind, title, body, city, fields, mine, createdAt}));
    const ids = new Set(listings.map(item => item.id));
    const recommendations = hub.recommendations.filter(rec => ids.has(rec.mineId) && ids.has(rec.listingId))
      .map(({mineId,listingId,score,reasons,status,botrank}) => ({
        mineId,listingId,score,reasons,...(status?{status}:{}),
        ...(botrank?{botrank:{matchId:botrank.matchId,recommendationId:botrank.recommendationId}}:{}),
      }));
    return { ok: true, tool_name, trace_id, data: { circleId, name: hub.circle.name, listings, recommendations } };
  }

  async #rank(input:ReverseMcpToolCallInput):Promise<ReverseMcpToolCallResult>{
    checkCollaborationArguments(input);
    const {tool_name,arguments:args}=input;
    const scope=this.#scope.botrank;
    if(tool_name==="botrank.search_status"){
      const id=args.intentId;
      if(typeof id!=="string" || !id || id!==id.trim() || !scope?.searchIntentIds?.includes(id))
        throw new ReverseMcpError("Search outside the delegation.",403,"FORBIDDEN_RESOURCE_DOMAIN");
      const result=await this.#request("/v1/platform/botrank/assistant",{kind:"search",op:"status",intentId:id}) as RankView;
      if(result.circleId!==undefined || result.searchStatus?.intentId!==id)throw humanOnly();
      const {intentId,revision,status,longTerm,expiresAt,endReason}=result.searchStatus;
      return {ok:true,tool_name,trace_id:"trc_"+randomUUID(),
        data:{searchStatus:{intentId,revision,status,longTerm,expiresAt,endReason}}};
    }
    if (tool_name === "botrank.evidence") {
      const selection = scope?.evidence;
      const {sourceId} = args;
      if (!selection || (sourceId !== undefined && (typeof sourceId !== "string" || !sourceId.trim()))) throw humanOnly();
      // Only the host can choose the viewer's match. Never forward arbitrary action fields.
      const {matchId, recommendationId, circleId} = selection;
      const result = await this.#request("/v1/platform/botrank/assistant", {
        kind:"evidence", matchId,
        ...(recommendationId !== undefined ? {recommendationId} : {}),
        ...(circleId !== undefined ? {circleId} : {}),
        ...(sourceId !== undefined ? {sourceId} : {}),
      }) as RankView;
      if (result.circleId !== circleId || !result.evidence) throw humanOnly();
      return {ok:true, tool_name, trace_id:"trc_"+randomUUID(), data:{...result}};
    }
    const circle=args.circleId;
    if(!scope || (circle===undefined ? !scope.members : typeof circle!=="string" || !circle.trim() || !scope.circleIds?.includes(circle)))
      throw new ReverseMcpError("Audience not delegated.",403,"FORBIDDEN_RESOURCE_DOMAIN");
    let action:RankAction;
    if(tool_name==="botrank.list" && (args.intentId===undefined || typeof args.intentId==="string")){
      action={kind:"list",...(args.intentId?{intentId:args.intentId}:{})};
    }else if(tool_name==="botrank.preview" && typeof args.text==="string"){
      action={kind:"preview",text:args.text};
    }else if(tool_name==="botrank.feedback" && scope.feedback && typeof args.recommendationId==="string" &&
      (args.feedback==="viewed" || args.feedback==="mismatch" || args.feedback==="useful")){
      action={kind:"feedback",feedback:args.feedback,recommendationId:args.recommendationId};
    }else if(tool_name==="botrank.ask" && scope.clarify && typeof args.matchId==="string" &&
      (args.contactToken===undefined || typeof args.contactToken==="string")){
      action={kind:"ask",matchId:args.matchId,confirmed:true,
        ...(args.contactToken!==undefined?{contactToken:args.contactToken}:{})};
    }else if(tool_name==="botrank.introductions" && scope.members && scope.introductions &&
      (args.op==="list" || args.op==="advance") &&
      (args.intentId===undefined || (typeof args.intentId==="string" && args.intentId.trim()))){
      action={kind:"introductions",op:args.op,...(args.intentId?{intentId:args.intentId}:{})};
    }else if(tool_name==="botrank.prechat_status" && scope.members && typeof args.matchId==="string" &&
      scope.prechatMatchIds?.includes(args.matchId)){
      action={kind:"prechat",op:"status",matchId:args.matchId};
    }else if(tool_name==="botrank.negotiate" && typeof args.matchId==="string" && args.op==="view"){
      action={kind:"negotiate",matchId:args.matchId,action:{op:"view"}};
    }else if(tool_name==="botrank.negotiate" && scope.counteroffer && typeof args.matchId==="string" &&
      args.op==="delegate" && typeof args.version==="number"){
      action={kind:"negotiate",matchId:args.matchId,action:{op:"delegate",version:args.version}};
    }else if(tool_name==="botrank.arrange" && Array.isArray(args.matchIds) && typeof args.capacity==="number"){
      action={kind:"arrange",matchIds:args.matchIds,capacity:args.capacity};
    }else if(tool_name==="botrank.allocate" && args.input && typeof args.input==="object"){
      action={kind:"allocate",input:args.input as BotRankMarketInput};
    }else throw humanOnly();
    const result=await this.#request("/v1/platform/botrank/assistant",{...action,...(typeof circle==="string"?{circleId:circle}:{})}) as RankView;
    if(result.circleId!==circle)throw humanOnly();
    if(action.kind==="prechat"){
      const status=result.prechatStatus;
      if(!status || status.matchId!==action.matchId)throw humanOnly();
      const {matchId,version,state,mineHuman,peerHuman,rounds,expiresAt}=status;
      return {ok:true,tool_name,trace_id:"trc_"+randomUUID(),
        data:{prechatStatus:{matchId,version,state,mineHuman,peerHuman,rounds,expiresAt}}};
    }
    if (action.kind==="introductions") {
      // Only forward the prompts. Never put an owner view, receipt or decision in context.
      if (!Array.isArray(result.introductionPrompts)) throw humanOnly();
      const introductionPrompts=result.introductionPrompts.map(({id,peer,reason})=>({
        id,peer:{id:peer.id,name:peer.name},reason,
      }));
      return {ok:true,tool_name,trace_id:"trc_"+randomUUID(),data:{introductionPrompts}};
    }
    return {ok:true,tool_name,trace_id:"trc_"+randomUUID(),data:{...result}};
  }

  async #regional(input: ReverseMcpToolCallInput): Promise<ReverseMcpToolCallResult> {
    checkCollaborationArguments(input);
    const {tool_name, arguments: {projectId, text}} = input;
    const scope = this.#scope.regional;
    const forbidden = () => new ReverseMcpError("Project or operation outside regional delegation.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
    if (!scope) throw forbidden();
    const trace_id = "trc_" + randomUUID();
    if (tool_name === "region.search") {
      if (!scope.search) throw forbidden();
      const {query, consentTo} = scope.search;
      const {cards} = await this.#request("/v1/platform/region", {kind:"search", query, consentTo}) as RegionHome;
      return {ok:true, tool_name, trace_id, data:{cards}};
    }
    if (typeof projectId !== "string" || !scope.projectIds.includes(projectId)) throw forbidden();
    let message: RegionAction | undefined;
    if (tool_name === "region.suggest") {
      if (!scope.allowSuggest) throw forbidden();
      if (typeof text !== "string") throw new ReverseMcpError("Supply text.", 400, "VALIDATION_FAILED");
      message = {kind:"suggest", projectId, text};
    } else if (tool_name !== "region.status") throw forbidden();
    const home = await this.#request("/v1/platform/region", message) as RegionHome;
    const project = home.projects.find(p => p.id === projectId);
    if (!project || project.state === "closed") throw forbidden();
    return {ok:true, tool_name, trace_id, data:{project:regionProjectStatus(project),
      ...(message ? {status:"pending_owner_review"} : {})}};
  }

  async callTool(input: ReverseMcpToolCallInput): Promise<ReverseMcpToolCallResult> {
    const { tool_name, arguments: args } = input;
    if (tool_name.startsWith("personal.")) {
      checkCollaborationArguments(input);
      const done=(data:Record<string,unknown>):ReverseMcpToolCallResult=>({ok:true,tool_name,trace_id:"trc_"+randomUUID(),data});
      if (tool_name === "personal.prechat" || tool_name === "personal.file_preview" || tool_name === "personal.share_public_work") {
        const selection = this.#scope.personal;
        // Rebuild the exact request. Never relay owner-only flags, file bytes or caller-supplied arguments.
        let action: DelegatedPrivacyAction;
        if (tool_name === "personal.prechat" && selection?.prechat) {
          action = {op:"view", matchId:selection.prechat.matchId};
        } else if (tool_name === "personal.file_preview" && selection?.filePreview) {
          action = {op:"access", token:selection.filePreview.token};
        } else if (tool_name === "personal.share_public_work" && selection?.publicWork) {
          const {matchId, clientId, peerId, workId, revision} = selection.publicWork;
          action = {op:"share", matchId, clientId, peerId, workId, revision};
        } else throw humanOnly();
        return done(await this.#request("/v1/platform/privacy/assistant", action) as Record<string, unknown>);
      }
      if (tool_name === "personal.post_drafts") {
        const selection=this.#scope.personal?.postDrafts;
        if (!selection || Object.keys(args).length) throw humanOnly();
        const result=await this.#request("/v1/platform/post-drafts/assistant",selection) as {pending?:number};
        if (!Number.isSafeInteger(result?.pending) || Number(result.pending)<0)
          throw new ReverseMcpError("Invalid draft status.",502,"INVALID_UPSTREAM_RESPONSE");
        return done({pending:result.pending});
      }
      if (tool_name === "personal.forward_receipt") {
        const receipt = this.#scope.personal?.forwardReceipt;
        if (!receipt) throw humanOnly();
        const {main_id, delivery} = receipt;
        const result = await this.#request("/v1/platform/im/forward-artifact/assistant", {...delivery, main_id}) as
          {message_id?:string; thread_id?:string; deduplicated?:boolean};
        if (!result || typeof result.message_id !== "string" || result.thread_id !== delivery.thread_id ||
            result.deduplicated !== true) throw humanOnly();
        return done({thread_id: result.thread_id, message_id: result.message_id, deduplicated:true});
      }
      if (tool_name === "personal.publish_confirmed") {
        const approved = this.#scope.personal?.confirmedPost;
        if (!approved) throw humanOnly();
        return done(await this.#request("/v1/platform/social/posts", approved) as Record<string, unknown>);
      }
      if (tool_name === "personal.compare_drafts") {
        const selection = this.#scope.personal?.compareDrafts;
        const path = selection && draftComparisonEndpoint(selection);
        if (!selection || !path) throw humanOnly();
        const pair = draftComparisonResult(selection, await this.#request(path));
        if (!pair) throw new ReverseMcpError("Unexpected draft versions.", 502, "INVALID_UPSTREAM_RESPONSE");
        return done(pair);
      }
      if (tool_name === "personal.specialist_turn") {
        const turn=this.#scope.personal?.specialistTurn;
        if (!turn || Object.keys(args).length) throw humanOnly();
        const {id,client_id,text}=turn;
        return done(await this.#request("/v1/platform/specialists",{action:"delegated",id,client_id,text}) as Record<string,unknown>);
      }
      if (tool_name === "personal.read_message") {
        const selection = this.#scope.personal?.selectedMessage;
        if (!selection) throw humanOnly();
        const message = await readSelectedMessage(selection, path => this.#request(path));
        if (!message) throw new ReverseMcpError("Message unavailable.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
        return done(message);
      }
      if (tool_name === "personal.assistant_status") {
        const selection = this.#scope.personal?.assistantRequest;
        const path = selection && assistantRequestEndpoint(selection);
        if (!selection || !path) throw humanOnly();
        const result = await this.#request(path) as {requests?: unknown[]};
        const receipt = Array.isArray(result?.requests) && result.requests.length === 1
          ? assistantRequestStatus(result.requests[0]) : undefined;
        if (!receipt || receipt.thread_id !== selection.thread_id || receipt.message_id !== selection.message_id ||
            receipt.family !== selection.family) {
          throw new ReverseMcpError("Assistant request unavailable.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
        }
        return done({...receipt});
      }
      if (tool_name === "personal.schedule_run") {
        const selection = this.#scope.personal?.scheduleRun;
        const path = selection && scheduleRunEndpoint(selection);
        if (!path) throw humanOnly();
        const history = await this.#request(path) as {items?: Record<string, unknown>[]};
        // Older servers may ignore the filter. Never pass a history page to the Agent.
        const run = history.items?.find(row => row.run_id === selection.run_id);
        if (!run) throw new ReverseMcpError("Scheduled result unavailable.", 404, "NOT_FOUND");
        return done({schedule_id:selection.schedule_id, run});
      }
      if (tool_name === "personal.recommendation_feedback") {
        const action = this.#scope.personal?.recommendationFeedback;
        if (!action) throw humanOnly();
        const view = await this.#request("/v1/platform/botrank", action) as RankView;
        if (action.kind === "feedbackList" && Array.isArray(view.feedbackRules))
          return done({feedbackRules:view.feedbackRules});
        // A single change doesn't grant access to the owner's other rules.
        if (action.kind !== "feedbackList" && view.feedbackReceipt)
          return done({feedbackReceipt:view.feedbackReceipt});
        throw new ReverseMcpError("Check recommendation rules before retrying.", 502, "OUTCOME_UNKNOWN_RECONCILE_REQUIRED");
      }
      if (tool_name === "personal.report_status") {
        const id = this.#scope.personal?.reportStatus?.report_id;
        if (!id) throw humanOnly();
        const result = await this.#request("/v1/platform/moderation/reports/" + id) as
          {report_id:string; status:string; reason:string|null};
        if (result?.report_id !== id || !["open","dismissed","actioned_removed"].includes(result.status) ||
            (result.reason !== null && typeof result.reason !== "string")) throw humanOnly();
        return done({report_id:id, status:result.status, reason:result.reason});
      }
      if (tool_name === "personal.visitor_questions") {
        const grant = this.#scope.personal?.visitorQuestions;
        if (!grant) throw humanOnly();
        const {offset = 0} = args;
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
          throw new ReverseMcpError("Invalid offset.", 400, "VALIDATION_FAILED");
        const result = await this.#request("/v1/platform/visitor-questions/assistant", {...grant, action:"read", offset});
        return done(questionPage(result as VisitorQuestionPage, grant.id));
      }
      if (tool_name === "personal.collaboration_records") {
        const selection = this.#scope.personal?.collaborationRecords;
        if (!selection) throw humanOnly();
        const result = await this.#request("/v1/platform/collaboration-records/assistant", selection) as
          {records?: DelegatedCollaborationRecord[]; reconnect?: ReconnectStatus};
        if ("match_id" in selection) {
          const item = result?.reconnect;
          if (!item || item.match_id !== selection.match_id || typeof item.body !== "string" ||
              typeof item.intent_id !== "string" || !["queued", "sent"].includes(item.state))
            throw new ReverseMcpError("Reminder unavailable.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
          const {match_id, intent_id, body, state} = item;
          return done({reconnect:{match_id, intent_id, body, state}});
        }
        if (!Array.isArray(result?.records))
          throw new ReverseMcpError("Invalid collaboration response.", 502, "INVALID_UPSTREAM_RESPONSE");
        // Even a gateway that ignores a filter must not expose other records or private links.
        const records = result.records.flatMap(({id, partner, title, contribution, partnerWork, date, review}) => {
          const item: DelegatedCollaborationRecord = {id, partner, title, contribution, partnerWork, date};
          if (Object.values(item).some(field => typeof field !== "string")) return [];
          if ("id" in selection) {
            if (id !== selection.id) return [];
            if (typeof review === "string") item.review = review;
          } else if (!matchesCollaborationRecord(item, selection.query)) return [];
          return [item];
        });
        if ("id" in selection && records.length !== 1)
          throw new ReverseMcpError("Record unavailable.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
        return done({records});
      }
      if (tool_name === "personal.direct_status") {
        const thread_id = this.#scope.personal?.directInvitation?.thread_id;
        if (!thread_id) throw humanOnly();
        const result = await this.#request("/v1/platform/im/inbox", {action:"direct_status", thread_id}) as
          {thread_id?: string; status?: string};
        if (result?.thread_id !== thread_id || (result.status !== "pending" && result.status !== "declined"))
          throw new ReverseMcpError("Invalid invitation response.", 502, "INVALID_UPSTREAM_RESPONSE");
        return done({thread_id, status:result.status});
      }
      if (tool_name === "personal.timeline") {
        const grant = this.#scope.personal?.timeline;
        if (!grant) throw humanOnly();
        const {action, main_id, thread_id} = grant;
        const path = "/v1/platform/im/main-agent/timeline";
        if (action === "move") {
          const result = await this.#request(path, {action, main_id, thread_id, message_id:grant.message_id});
          return done({ok: (result as {ok?:boolean})?.ok === true});
        }
        if (action !== "read" || typeof thread_id !== "string" || !thread_id.trim()) throw humanOnly();
        const result = await this.#request(path, {action, main_id, thread_id}) as {
          rooms?: {thread: {thread_id:string}}[];
        };
        // Even an older server ignoring the filter must not expose other tasks or classification links.
        const room = result.rooms?.find(item => item.thread.thread_id === thread_id);
        if (!room) throw new ReverseMcpError("Task unavailable.", 404, "NOT_FOUND");
        return done({rooms:[room],moves:{}});
      }
      if (tool_name === "personal.main_turn") {
        const turn = this.#scope.personal?.mainTurn;
        if (!turn) throw humanOnly();
        const {main_id, client_message_id, body, task_title, task_thread_id} = turn;
        // Exact role lookup only. The host pins the question and grants
        // suggestions separately from the right to send a normal turn.
        if (turn.allowContactSuggestions === true) {
          const plan=preferencePlan(body,[]);
          if (!plan?.recommend || !plan.criteria || isRecommendationFeedbackTurn(body) || introductionCommand(body) ||
              Object.keys(turn).some(key=>!["main_id","client_message_id","body","allowContactSuggestions"].includes(key)))
            throw humanOnly();
          const result=await this.#request("/v1/platform/im/main-agent/turn",{main_id,client_message_id,body}) as
            {preference?:PreferenceResult};
          const pref=result?.preference;
          if (pref?.status!=="answer" || !Array.isArray(pref.suggestions) || pref.suggestions.length>3) throw humanOnly();
          const suggestions=pref.suggestions.map(({name,handle,evidence})=>{
            if (typeof name!=="string" || typeof handle!=="string" || !Array.isArray(evidence) ||
                !evidence.every(e=>typeof e==="string")) throw humanOnly();
            return {name,handle,evidence};
          });
          return done({status:"final",body:contactAnswer(suggestions),suggestions});
        }
        // A delegated message cannot authorize changes to private settings.
        if (turn.post_id === undefined && !task_title && !task_thread_id &&
            (preferencePlan(body,[]) || introductionCommand(body) || isRecommendationFeedbackTurn(body))) throw humanOnly();
        const reply = await this.#request("/v1/platform/im/main-agent/turn", {
          main_id, client_message_id, body,
          ...(turn.post_id !== undefined ? {post_id: turn.post_id} : {}),
          ...(task_title !== undefined ? { task_title } : {}),
          ...(task_thread_id !== undefined ? { task_thread_id } : {}),
          ...(turn.reply_to_message_id !== undefined ? {reply_to_message_id: turn.reply_to_message_id} : {}),
          ...(turn.draft_source ? {draft_source: turn.draft_source} : {}),
          ...(turn.attachments ? {attachments: turn.attachments} : {}),
          ...(turn.confirm_thread_id !== undefined ? {confirm_thread_id:turn.confirm_thread_id} : {}),
        });
        if (reply && typeof reply === "object") {
          if ("preference" in reply || "recommendationFeedback" in reply) throw humanOnly();
          if ("assistant_request" in reply) {
            const receipt = assistantRequestStatus(reply.assistant_request);
            if (!receipt || !("thread_id" in reply) || !("message_id" in reply) || !("status" in reply) ||
                receipt.thread_id !== reply.thread_id || receipt.message_id !== reply.message_id ||
                (reply.status !== "awaiting_approval" && reply.status !== "final")) throw humanOnly();
            return done({status:reply.status, thread_id:receipt.thread_id, message_id:receipt.message_id, assistant_request:receipt});
          }
          if ("candidates" in reply || ("status" in reply && reply.status === "clarify")) {
            return done({status:"clarify"});
          }
        }
        return done(reply as Record<string, unknown>);
      }
      if(tool_name==="personal.pending" && this.#scope.personal?.pendingCount){
        const result=await this.#request("/v1/platform/mobile-notify",{kind:"status"}) as {pendingCount:number};
        return done({pendingCount:result.pendingCount});
      }
      if (tool_name === "personal.sync") return done(await this.#submitSync(args.packet));
      if(!this.#scope.personal?.drafts)throw humanOnly();
      // Check that the delegation is still active without sending the supplied text to the API.
      await this.#request(collaborationEndpoint({links:true}));
      if (tool_name.startsWith("personal.sync_")) {
        try {
          if (tool_name === "personal.sync_prompt") return done(syncTemplate(args.source, args.mode));
          if (tool_name === "personal.sync_supplement") return done(previewMemorySupplement(args));
          if (tool_name === "personal.sync_preview" && typeof args.packet === "string") {
            return done(previewMemorySync(args.packet, args.originals));
          }
        } catch {
          // A malformed packet may contain personal data.
        }
        throw new ReverseMcpError("Check the supplied memory draft.", 400, "VALIDATION_FAILED");
      }
      if (tool_name === "personal.import") {
        const source = args.source === undefined ? "AI" : args.source;
        if (typeof args.text !== "string" || Buffer.byteLength(args.text) > MAX_BRIDGE_BODY_BYTES ||
            typeof source !== "string" || source.length > 40 || (args.recent !== undefined && typeof args.recent !== "boolean")) {
          throw new ReverseMcpError("Check the source and supplied excerpt.", 400, "VALIDATION_FAILED");
        }
        try {
          if ("summary" in args || "known" in args) return done(reconcileMemory({summary:"",...args}));
          return done({ ...importMemory(args.text, source, {recent:args.recent === true}), status: "pending_owner_review" });
        } catch {
          throw new ReverseMcpError("Check the source and supplied excerpt.", 400, "VALIDATION_FAILED");
        }
      }
      if (tool_name === "personal.review") {
        if (typeof args.draft !== "string" || (args.original !== undefined && typeof args.original !== "string")) {
          throw new ReverseMcpError("Supply a draft and optional original.", 400, "VALIDATION_FAILED");
        }
        return done({ review: reviewMemory(args.original, args.draft), status: "pending_owner_review" });
      }
      const source=args.source??"AI";
      if(typeof source!=="string"||source.length>40)throw humanOnly();
      if(tool_name==="personal.prompt")return done({prompt:personalPrompt(source)});
      if(tool_name==="personal.parse" && typeof args.text==="string") {
        try { return done({items:parsePersonalSummary(args.text,source),status:"pending_owner_review"}); }
        catch { throw new ReverseMcpError("Check the supplied summary.",400,"VALIDATION_FAILED"); }
      }
      throw humanOnly();
    }
    if (tool_name.startsWith("botrank.")) return this.#rank(input);
    if (tool_name.startsWith("region.")) return this.#regional(input);
    if (tool_name.startsWith("circle.")) return this.#circle(input);
    if (tool_name !== "collaboration.status" && tool_name !== "collaboration.propose") {
      throw new ReverseMcpError("No task grant on a collaboration bridge.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
    }
    checkCollaborationArguments(input);
    const { projectId, text, cursor } = args;
    let message: Extract<V55Action, { kind: "message" }> | undefined;
    if (tool_name === "collaboration.propose") {
      if (typeof projectId !== "string" || typeof text !== "string") {
        throw new ReverseMcpError("Supply projectId and text.", 400, "VALIDATION_FAILED");
      }
      if (!this.#scope.allowPropose || !this.#scope.projectIds.includes(projectId)) {
        throw new ReverseMcpError("Project messaging is outside the delegation.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
      }
      message = { kind: "message", projectId, text };
    }
    if (cursor !== undefined && (typeof cursor !== "string" || !this.#scope.readOpportunities)) {
      throw new ReverseMcpError("Invalid opportunity cursor.", 400, "VALIDATION_FAILED");
    }
    const circleId = args.circleId === undefined ? undefined : this.#delegatedCircle(args.circleId);
    const home = await this.#request(collaborationEndpoint({cursor, circleId}), message) as V55Home;
    if (home.discovery.circleId !== circleId) {
      throw new ReverseMcpError("Unexpected opportunity scope.", 403, "FORBIDDEN_RESOURCE_DOMAIN");
    }
    const status = collaborationMcpStatus(home, this.#scope);
    const project = status.projects.find(p => p.id === projectId);
    if (message && !project) {
      throw new ReverseMcpError("Project unavailable after sending. Check its status.", 502, "OUTCOME_UNKNOWN_RECONCILE_REQUIRED");
    }
    const data = message ? {
      project, status: project?.pending === "pending_bilateral_grant" ? project.pending : "message_sent",
    } : status;
    return { ok: true, tool_name, trace_id: `trc_${randomUUID()}`, data };
  }
}

export interface RunningReverseMcpBridgeInfo {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly baseUrl: string;
  readonly mcpUrl: string;
  readonly localBridgeSecret: string;
  readonly leaseEpoch: number;
}

export interface AttachedStdioTransport {
  detach(): void;
}

/**
 * Controlled Loopback (`127.0.0.1:0`) HTTP + Stdio MCP JSON-RPC Bridge for local 18-CLI runtimes:
 * - Holds the short-lived server-issued `reverse_mcp_token` strictly in private process memory.
 * - NEVER places `reverse_mcp_token` in CLI arguments, prompts, URLs, child env, or logs.
 * - Proxies allowlisted MCP tool calls (`context.read`, `artifact.read`, `agent.discover`,
 *   `handoff.propose`, `task.escalate`, `artifact.submit_version`) to upstream `/v1/mcp/reverse`
 *   with `Authorization: Bearer <reverse_mcp_token>` and `x-lease-epoch`.
 * - An owner can instead delegate V55 status and project messages through the
 *   collaboration option. That bridge has no task tools or human decision tools.
 */
export class LocalReverseMcpBridge {
  readonly #upstreamToken: string;
  readonly #localBridgeSecret: string;
  readonly #upstreamClient: ReverseMcpClient | CollaborationTools;
  readonly #requestedPort: number;
  readonly #requireLocalSecret: boolean;
  #leaseEpoch: number;
  #server: http.Server | null = null;
  #boundPort: number | null = null;
  #startPromise: Promise<RunningReverseMcpBridgeInfo> | null = null;
  #lifecycleEpoch = 0;
  readonly #stdioAttachments = new Set<AttachedStdioTransport>();

  constructor(options: LocalReverseMcpBridgeOptions) {
    const cleanToken = (options.collaboration?.sessionToken ?? options.reverseMcpToken ?? "").trim();
    if (!cleanToken || (options.collaboration && (options.reverseMcpToken !== undefined || options.requireLocalSecret === false))) {
      throw new ReverseMcpError(
        "Supply exactly one bridge credential and require local authentication for collaboration.",
        401,
        "UNAUTHORIZED",
      );
    }
    this.#upstreamToken = cleanToken;
    this.#localBridgeSecret = randomBytes(24).toString("base64url");
    this.#leaseEpoch =
      typeof options.leaseEpoch === "number" && Number.isFinite(options.leaseEpoch)
        ? Math.max(0, Math.trunc(options.leaseEpoch))
        : 0;
    this.#requestedPort = options.port ?? 0;
    this.#requireLocalSecret = options.requireLocalSecret !== false;
    this.#upstreamClient = options.collaboration
      ? new CollaborationTools(options, options.collaboration, cleanToken)
      : new ReverseMcpClient({
          apiUrl: options.apiUrl,
          reverseMcpToken: cleanToken,
          leaseEpoch: this.#leaseEpoch,
          ...(options.traceId !== undefined ? { traceId: options.traceId } : {}),
          ...(options.spanId !== undefined ? { spanId: options.spanId } : {}),
          ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
          ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        });
  }

  #redact(text: string): string {
    return scrubTokenOccurrences(text, [
      this.#upstreamToken,
      this.#localBridgeSecret,
    ]);
  }

  updateLeaseEpoch(nextEpoch: number): void {
    if (Number.isFinite(nextEpoch) && nextEpoch >= 0) {
      this.#leaseEpoch = Math.trunc(nextEpoch);
      if (this.#upstreamClient instanceof ReverseMcpClient) this.#upstreamClient.updateLeaseEpoch(this.#leaseEpoch);
    }
  }

  createLocalClient(fetchImpl?: typeof fetch): ReverseMcpClient {
    if (this.#boundPort === null) {
      throw new ReverseMcpError(
        "LocalReverseMcpBridge has not been started yet.",
        500,
        "BRIDGE_NOT_RUNNING",
      );
    }
    return new ReverseMcpClient({
      apiUrl: `http://127.0.0.1:${String(this.#boundPort)}`,
      localBridgeSecret: this.#localBridgeSecret,
      leaseEpoch: this.#leaseEpoch,
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
    });
  }

  /**
   * Evaluates a single MCP JSON-RPC 2.0 request/notification object.
   * Returns `null` for JSON-RPC notifications (no `id`).
   */
  async handleMcpJsonRpcMessage(
    rawMsg: unknown,
  ): Promise<Readonly<Record<string, unknown>> | null> {
    if (rawMsg === null || typeof rawMsg !== "object" || Array.isArray(rawMsg)) {
      return Object.freeze({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request object." },
      });
    }
    const msg = rawMsg as Record<string, unknown>;
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const rawId = msg["id"];
    const isValidRpcId =
      rawId === null ||
      typeof rawId === "string" ||
      (typeof rawId === "number" && Number.isFinite(rawId));
    if (hasId && rawId !== undefined && !isValidRpcId) {
      return Object.freeze({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message:
            'Invalid JSON-RPC 2.0 "id" (must be string, finite number, or null).',
        },
      });
    }
    const rpcId: string | number | null =
      typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
    const method = typeof msg["method"] === "string" ? msg["method"].trim() : "";

    if (msg["jsonrpc"] !== "2.0" || method.length === 0) {
      return Object.freeze({
        jsonrpc: "2.0",
        id: rpcId,
        error: {
          code: -32600,
          message: 'JSON-RPC 2.0 "jsonrpc" and non-empty "method" are required.',
        },
      });
    }

    // Notifications (e.g. notifications/initialized, notifications/cancelled) produce no response
    if (!hasId || rawId === undefined) {
      return null;
    }

    if (method === "initialize") {
      return Object.freeze({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "botcamp-reverse-mcp-bridge",
            version: "1.0.0",
          },
        },
      });
    }

    if (method === "ping") {
      return Object.freeze({
        jsonrpc: "2.0",
        id: rpcId,
        result: {},
      });
    }

    if (method === "tools/list") {
      try {
        const tools = await this.#upstreamClient.listTools();
        const safeTools = JSON.parse(
          this.#redact(JSON.stringify(tools)),
        ) as readonly ReverseMcpToolDescriptor[];
        return Object.freeze({
          jsonrpc: "2.0",
          id: rpcId,
          result: { tools: safeTools },
        });
      } catch (err) {
        return Object.freeze({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32000,
            message: this.#redact(
              err instanceof Error ? err.message : String(err),
            ),
          },
        });
      }
    }

    if (method === "tools/call") {
      const params =
        msg["params"] !== null &&
        typeof msg["params"] === "object" &&
        !Array.isArray(msg["params"])
          ? (msg["params"] as Record<string, unknown>)
          : {};
      const toolName = params["name"] ?? params["tool_name"];
      if (!isReverseMcpToolName(toolName)) {
        const error = disallowedTool(toolName);
        return Object.freeze({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: error.statusCode === 403 ? -32001 : -32602,
            message: error.message,
            data: { http_status: error.statusCode, code: error.errorCode },
          },
        });
      }
      const toolArgs =
        params["arguments"] !== null &&
        typeof params["arguments"] === "object" &&
        !Array.isArray(params["arguments"])
          ? (params["arguments"] as Record<string, unknown>)
          : {};
      const idempotencyKey =
        typeof params["idempotency_key"] === "string"
          ? params["idempotency_key"]
          : typeof toolArgs["idempotency_key"] === "string"
            ? toolArgs["idempotency_key"]
            : undefined;

      try {
        const callRes = await this.#upstreamClient.callTool({
          tool_name: toolName,
          arguments: toolArgs,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
        });
        const safeText = this.#redact(JSON.stringify(callRes.data));
        const safeStructured = JSON.parse(safeText) as Readonly<
          Record<string, unknown>
        >;
        const safeTraceId = this.#redact(callRes.trace_id);
        return Object.freeze({
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            content: [{ type: "text", text: safeText }],
            structuredContent: safeStructured,
            trace_id: safeTraceId,
            isError: !callRes.ok,
          },
        });
      } catch (err) {
        const statusCode =
          err instanceof ReverseMcpError ? err.statusCode : 500;
        const rpcCode =
          statusCode === 401 || statusCode === 403
            ? -32001
            : statusCode === 400
              ? -32602
              : -32000;
        return Object.freeze({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: rpcCode,
            message: this.#redact(
              err instanceof Error ? err.message : String(err),
            ),
            data: { http_status: statusCode, ...(err instanceof ReverseMcpError ? { code: err.errorCode } : {}) },
          },
        });
      }
    }

    return Object.freeze({
      jsonrpc: "2.0",
      id: rpcId,
      error: {
        code: -32601,
        message: `Unsupported MCP JSON-RPC method "${this.#redact(method)}".`,
      },
    });
  }

  /**
   * Attaches an MCP JSON-RPC 2.0 stdio stream pair (supporting both newline-delimited JSON
   * and `Content-Length: N\r\n\r\n` framing).
   */
  attachStdio(
    input: NodeJS.ReadableStream,
    output: NodeJS.WritableStream,
  ): AttachedStdioTransport {
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let closed = false;
    let inputEnded = false;
    let inFlightCount = 0;
    let pendingWrites = 0;

    const maybeFinalizeAfterInputEnd = (): void => {
      if (inputEnded && inFlightCount === 0 && pendingWrites === 0 && !closed) {
        detach();
      }
    };

    const writeFrame = (
      payload: Readonly<Record<string, unknown>>,
      useContentLength: boolean,
    ): void => {
      if (closed) return;
      const json = this.#redact(JSON.stringify(payload));
      const frameText = useContentLength
        ? `Content-Length: ${String(Buffer.byteLength(json, "utf8"))}\r\n\r\n${json}`
        : `${json}\n`;
      pendingWrites += 1;
      try {
        output.write(frameText, (err) => {
          pendingWrites = Math.max(0, pendingWrites - 1);
          if (err) {
            detach();
          } else {
            maybeFinalizeAfterInputEnd();
          }
        });
      } catch {
        pendingWrites = Math.max(0, pendingWrites - 1);
        detach();
      }
    };

    const dispatchJsonText = (rawJson: string, useContentLength: boolean): void => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson) as unknown;
      } catch {
        writeFrame(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Malformed JSON in MCP stdio frame." },
          },
          useContentLength,
        );
        return;
      }
      inFlightCount += 1;
      void this.handleMcpJsonRpcMessage(parsed)
        .then((reply) => {
          if (reply !== null) {
            writeFrame(reply, useContentLength);
          }
        })
        .catch((err: unknown) => {
          writeFrame(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32603,
                message: this.#redact(
                  err instanceof Error ? err.message : String(err),
                ),
              },
            },
            useContentLength,
          );
        })
        .finally(() => {
          inFlightCount = Math.max(0, inFlightCount - 1);
          maybeFinalizeAfterInputEnd();
        });
    };

    const drainBuffer = (): void => {
      while (!closed && buffer.length > 0) {
        const asciiPreview = buffer
          .subarray(0, Math.min(buffer.length, 64))
          .toString("utf8");
        if (/^Content-Length:/i.test(asciiPreview)) {
          const headerEnd = buffer.indexOf("\r\n\r\n");
          if (headerEnd < 0) {
            if (buffer.length > 4096) {
              buffer = Buffer.alloc(0);
              writeFrame(
                {
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "Oversized MCP stdio header." },
                },
                true,
              );
            }
            return;
          }
          if (headerEnd > 4096) {
            buffer = Buffer.alloc(0);
            writeFrame(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Oversized MCP stdio header." },
              },
              true,
            );
            return;
          }
          const headerText = buffer.subarray(0, headerEnd).toString("utf8");
          let contentLen = Number.NaN;
          for (const hdrLine of headerText.split("\r\n")) {
            const match = /^Content-Length:\s*([0-9]+)\s*$/i.exec(hdrLine);
            if (match?.[1]) {
              contentLen = Number(match[1]);
              break;
            }
          }
          if (
            !Number.isInteger(contentLen) ||
            contentLen < 0 ||
            contentLen > MAX_BRIDGE_BODY_BYTES
          ) {
            buffer = Buffer.alloc(0);
            writeFrame(
              {
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32600,
                  message: "Invalid or oversized Content-Length in MCP stdio frame.",
                },
              },
              true,
            );
            return;
          }
          const frameEnd = headerEnd + 4 + contentLen;
          if (buffer.length < frameEnd) {
            return;
          }
          const jsonText = buffer.subarray(headerEnd + 4, frameEnd).toString("utf8");
          buffer = buffer.subarray(frameEnd);
          dispatchJsonText(jsonText, true);
          continue;
        }

        const newlineIdx = buffer.indexOf(0x0a); // '\n'
        if (newlineIdx < 0) {
          if (buffer.length > MAX_BRIDGE_BODY_BYTES) {
            buffer = Buffer.alloc(0);
            writeFrame(
              {
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32600,
                  message: "MCP stdio frame exceeds maximum allowed size.",
                },
              },
              false,
            );
          }
          return;
        }
        if (newlineIdx > MAX_BRIDGE_BODY_BYTES) {
          buffer = buffer.subarray(newlineIdx + 1);
          writeFrame(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32600,
                message: "MCP stdio frame exceeds maximum allowed size.",
              },
            },
            false,
          );
          continue;
        }
        const line = buffer.subarray(0, newlineIdx).toString("utf8").trim();
        buffer = buffer.subarray(newlineIdx + 1);
        if (line.length === 0) {
          continue;
        }
        dispatchJsonText(line, false);
      }
    };

    const onData = (chunk: Buffer | string): void => {
      if (closed) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (buffer.length + buf.length > MAX_BRIDGE_BODY_BYTES * 2) {
        buffer = Buffer.alloc(0);
        writeFrame(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: "MCP stdio buffer limit exceeded.",
            },
          },
          false,
        );
        return;
      }
      buffer = Buffer.concat([buffer, buf]);
      drainBuffer();
    };

    let attachment: AttachedStdioTransport | null = null;
    const onInputEnd = (): void => {
      if (closed || inputEnded) return;
      inputEnded = true;
      input.off("data", onData);
      input.off("end", onInputEnd);
      input.off("close", onInputEnd);
      maybeFinalizeAfterInputEnd();
    };
    const detach = (): void => {
      if (closed) return;
      closed = true;
      inputEnded = true;
      buffer = Buffer.alloc(0);
      input.off("data", onData);
      input.off("end", onInputEnd);
      input.off("close", onInputEnd);
      input.off("error", detach);
      output.off("error", detach);
      if (attachment !== null) {
        this.#stdioAttachments.delete(attachment);
      }
    };

    input.on("data", onData);
    input.on("end", onInputEnd);
    input.on("close", onInputEnd);
    input.on("error", detach);
    output.on("error", detach);
    attachment = { detach };
    this.#stdioAttachments.add(attachment);
    return attachment;
  }

  #isAuthorizedLocalRequest(req: http.IncomingMessage): boolean {
    if (!this.#requireLocalSecret) {
      return true;
    }
    const headerSecret = req.headers["x-botcamp-bridge-secret"];
    if (
      typeof headerSecret === "string" &&
      safeConstantTimeMatch(this.#localBridgeSecret, headerSecret.trim())
    ) {
      return true;
    }
    const authHeader = req.headers["authorization"];
    if (typeof authHeader === "string" && /^Bearer\s+/i.test(authHeader)) {
      const token = authHeader.replace(/^Bearer\s+/i, "").trim();
      if (safeConstantTimeMatch(this.#localBridgeSecret, token)) {
        return true;
      }
    }
    return false;
  }

  async #handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const sendJson = (status: number, body: unknown): void => {
      const payload =
        body === undefined ? "" : this.#redact(JSON.stringify(body));
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(payload);
    };

    const remoteAddr = req.socket.remoteAddress ?? "";
    if (
      remoteAddr !== "127.0.0.1" &&
      remoteAddr !== "::ffff:127.0.0.1" &&
      remoteAddr !== "::1"
    ) {
      sendJson(403, { error: { code: "FORBIDDEN", message: "Loopback access only." } });
      return;
    }

    if (
      typeof req.headers.host !== "string" ||
      !isValidLoopbackHostHeader(req.headers.host)
    ) {
      sendJson(403, {
        error: { code: "FORBIDDEN", message: "Invalid loopback Host header." },
      });
      return;
    }

    // Block cross-origin browser requests (DNS rebinding / localhost CSRF mitigation)
    if (
      req.headers.origin !== undefined ||
      req.headers["sec-fetch-site"] !== undefined
    ) {
      sendJson(403, {
        error: {
          code: "FORBIDDEN",
          message: "Browser cross-origin requests are not permitted on Reverse MCP bridge.",
        },
      });
      return;
    }

    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (
      parsedUrl.searchParams.has("token") ||
      parsedUrl.searchParams.has("reverse_mcp_token") ||
      parsedUrl.searchParams.has("secret")
    ) {
      sendJson(400, {
        error: {
          code: "VALIDATION_FAILED",
          message: "Credentials are forbidden in query parameters.",
        },
      });
      return;
    }

    if (!this.#isAuthorizedLocalRequest(req)) {
      sendJson(401, {
        error: {
          code: "UNAUTHORIZED",
          message: "Missing or invalid x-botcamp-bridge-secret header.",
        },
      });
      return;
    }

    const pathname = parsedUrl.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "GET" && pathname === "/health") {
      sendJson(200, { ok: true, lease_epoch: this.#leaseEpoch });
      return;
    }

    if (
      method === "GET" &&
      (pathname === "/mcp/tools" || pathname === "/v1/mcp/reverse/tools")
    ) {
      try {
        const tools = await this.#upstreamClient.listTools();
        sendJson(200, { tools });
      } catch (err) {
        const status = err instanceof ReverseMcpError ? err.statusCode : 502;
        sendJson(status, {
          error: {
            code: err instanceof ReverseMcpError ? err.errorCode : "UPSTREAM_ERROR",
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
      return;
    }

    if (
      method === "POST" &&
      (pathname === "/mcp" || pathname === "/v1/mcp/reverse")
    ) {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let tooLarge = false;
      await new Promise<void>((resolve, reject) => {
        req.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_BRIDGE_BODY_BYTES) {
            tooLarge = true;
            req.resume();
            return;
          }
          chunks.push(chunk);
        });
        req.on("end", () => resolve());
        req.on("error", (err) => reject(err));
      });

      if (tooLarge) {
        sendJson(413, {
          error: {
            code: "PAYLOAD_TOO_LARGE",
            message: "Reverse MCP request body exceeds 512 KiB limit.",
          },
        });
        return;
      }

      const bodyText = Buffer.concat(chunks).toString("utf8");
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(bodyText) as unknown;
      } catch {
        sendJson(400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Malformed JSON request body." },
        });
        return;
      }

      // Branch A: MCP JSON-RPC 2.0 envelope
      if (
        parsedBody !== null &&
        typeof parsedBody === "object" &&
        !Array.isArray(parsedBody) &&
        ((parsedBody as Record<string, unknown>)["jsonrpc"] === "2.0" ||
          typeof (parsedBody as Record<string, unknown>)["method"] === "string")
      ) {
        const rpcReply = await this.handleMcpJsonRpcMessage(parsedBody);
        if (rpcReply === null) {
          res.writeHead(202, { "cache-control": "no-store" });
          res.end();
          return;
        }
        sendJson(200, rpcReply);
        return;
      }

      // Branch B: REST `{ tool_name, arguments, idempotency_key }`
      if (
        parsedBody !== null &&
        typeof parsedBody === "object" &&
        !Array.isArray(parsedBody)
      ) {
        const obj = parsedBody as Record<string, unknown>;
        const toolName = obj["tool_name"];
        if (!isReverseMcpToolName(toolName)) {
          const error = disallowedTool(toolName);
          sendJson(error.statusCode, {
            error: { code: error.errorCode, message: error.message },
          });
          return;
        }
        const toolArgs =
          obj["arguments"] !== null &&
          typeof obj["arguments"] === "object" &&
          !Array.isArray(obj["arguments"])
            ? (obj["arguments"] as Record<string, unknown>)
            : {};
        const idempotencyKey =
          typeof obj["idempotency_key"] === "string"
            ? obj["idempotency_key"]
            : undefined;
        try {
          const result = await this.#upstreamClient.callTool({
            tool_name: toolName,
            arguments: toolArgs,
            ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          });
          sendJson(200, result);
        } catch (err) {
          const status = err instanceof ReverseMcpError ? err.statusCode : 502;
          sendJson(status, {
            error: {
              code:
                err instanceof ReverseMcpError ? err.errorCode : "UPSTREAM_ERROR",
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
        return;
      }

      sendJson(400, {
        error: { code: "VALIDATION_FAILED", message: "Invalid request payload." },
      });
      return;
    }

    sendJson(404, {
      error: { code: "NOT_FOUND", message: "Unknown Reverse MCP bridge route." },
    });
  }

  async start(): Promise<RunningReverseMcpBridgeInfo> {
    if (this.#server !== null && this.#boundPort !== null) {
      const baseUrl = `http://127.0.0.1:${String(this.#boundPort)}`;
      return Object.freeze({
        host: "127.0.0.1" as const,
        port: this.#boundPort,
        baseUrl,
        mcpUrl: `${baseUrl}/mcp`,
        localBridgeSecret: this.#localBridgeSecret,
        leaseEpoch: this.#leaseEpoch,
      });
    }
    if (this.#startPromise !== null) {
      return this.#startPromise;
    }

    const startEpoch = ++this.#lifecycleEpoch;
    const launching = (async (): Promise<RunningReverseMcpBridgeInfo> => {
      const server = http.createServer((req, res) => {
        void this.#handleHttpRequest(req, res).catch(() => {
          if (!res.headersSent) {
            res.writeHead(500, { "content-type": "application/json" });
          }
          res.end(
            JSON.stringify({
              error: { code: "INTERNAL_ERROR", message: "Bridge error." },
            }),
          );
        });
      });

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(this.#requestedPort, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });

      if (this.#lifecycleEpoch !== startEpoch) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
        throw new ReverseMcpError(
          "Reverse MCP bridge stopped while starting.",
          503,
          "BRIDGE_STOPPED",
        );
      }

      const addr = server.address() as AddressInfo | null;
      const boundPort = addr?.port ?? this.#requestedPort;
      this.#server = server;
      this.#boundPort = boundPort;
      const baseUrl = `http://127.0.0.1:${String(boundPort)}`;
      return Object.freeze({
        host: "127.0.0.1" as const,
        port: boundPort,
        baseUrl,
        mcpUrl: `${baseUrl}/mcp`,
        localBridgeSecret: this.#localBridgeSecret,
        leaseEpoch: this.#leaseEpoch,
      });
    })();

    this.#startPromise = launching;
    try {
      return await launching;
    } finally {
      if (this.#startPromise === launching) {
        this.#startPromise = null;
      }
    }
  }

  async stop(): Promise<void> {
    this.#lifecycleEpoch += 1;
    this.#startPromise = null;
    for (const attachment of [...this.#stdioAttachments]) {
      attachment.detach();
    }
    const srv = this.#server;
    this.#server = null;
    this.#boundPort = null;
    if (srv === null) {
      return;
    }
    srv.closeAllConnections();
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }
}
