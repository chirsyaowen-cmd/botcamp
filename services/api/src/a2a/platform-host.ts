import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES, BotCampApiError, isOarRuntimeFamily,
  type DealMilestonePaymentChannel, type OarRuntimeFamily,
} from "@botcamp/contracts";
import type { PlatformStore, PlatformStoreOptions } from "../platform-store.js";
import type { A2AStoreHost } from "./a2a-schema.js";

export type A2ARuntimeHooks = Partial<Pick<A2AStoreHost,
  "resolveSessionActorId" | "isRunnerOnlineForOwner" | "publishEvent" |
  "getCliMemoryPrivateText" | "fetchImpl" | "settlementWebhookSecret"
>>;

interface A2APlatformPorts extends Pick<PlatformStore,
  "deploymentMode" | "resolveActorBySessionToken" | "enqueueRunnerBotJob" |
  "draftCommercialProposal" | "updateOwnerDealMilestone"
> {
  readonly getServerInstanceId: () => string;
  readonly revokeTaskGrants: (jobId: string) => void;
}

/**
 * Adapt the platform's job, proposal and payment APIs to the A2A kernel.
 * Resolve hooks on every call. A gateway can replace its session resolver or
 * revoke a runtime after the store is opened, including during negotiations.
 */
export function createA2AHost(
  db: DatabaseSync,
  ports: A2APlatformPorts,
  hooks: () => A2ARuntimeHooks,
  defaults?: Pick<PlatformStoreOptions, "cloudSyncFetch" | "billingWebhookSecret">,
): A2AStoreHost {
  return {
    deploymentMode: ports.deploymentMode,
    getServerInstanceId: ports.getServerInstanceId,
    resolveSessionActorId: (reqAuth) => {
      const auth = hooks();
      if (auth.resolveSessionActorId) {
        return auth.resolveSessionActorId(reqAuth);
      }
      if (reqAuth.bearerToken) {
        return (
          ports.resolveActorBySessionToken(reqAuth.bearerToken)?.actor_id ??
          null
        );
      }
      return null;
    },
    isRunnerOnlineForOwner: (ownerActorId, family) =>
      hooks().isRunnerOnlineForOwner?.(ownerActorId, family) ?? false,
    enqueueA2ARunnerJob: (jobParams) => {
      const family: OarRuntimeFamily = isOarRuntimeFamily(
        jobParams.oarRuntimeFamily,
      )
        ? jobParams.oarRuntimeFamily
        : "codex";
      const job = ports.enqueueRunnerBotJob({
        jobKind: "a2a_execute",
        taskId: jobParams.taskId,
        botActorId: jobParams.botActorId,
        botHandle: jobParams.botHandle,
        oarRuntimeFamily: family,
        permissionProfile: jobParams.permissionProfile,
        prompt: jobParams.prompt,
        sourceProjectDir: jobParams.sourceProjectDir,
        ownerActorId: jobParams.ownerActorId,
        a2aDagNodeId: jobParams.dagNodeId,
        a2aTraceId: jobParams.traceId,
        a2aSpanId: jobParams.spanId,
      });
      return { jobId: job.job_id };
    },
    requestStopRunnerJob: (jobId) => {
      const row = db
        .prepare(
          "SELECT status, owner_actor_id FROM runner_bot_jobs WHERE job_id = ?",
        )
        .get(jobId) as
        | { readonly status: string; readonly owner_actor_id: string | null }
        | undefined;
      if (!row) return;
      if (row.status === "queued") {
        const nowIso = new Date().toISOString();
        db
          .prepare(
            "UPDATE runner_bot_jobs SET status = 'stopped', terminal_action = 'stopped', updated_at = ? WHERE job_id = ? AND status = 'queued'",
          )
          .run(nowIso, jobId);
        ports.revokeTaskGrants(jobId);
      } else if (row.status === "claimed" || row.status === "running") {
        const nowIso = new Date().toISOString();
        db
          .prepare(
            "UPDATE runner_bot_jobs SET status = 'stop_requested', updated_at = ? WHERE job_id = ?",
          )
          .run(nowIso, jobId);
        ports.revokeTaskGrants(jobId);
      }
    },
    draftCommercialProposalForNegotiation: (negParams) => {
      const drafted = ports.draftCommercialProposal({
        hostActorId: negParams.hostActorId,
        input: {
          client_name: negParams.clientName,
          raw_inquiry_text: negParams.rawInquiryText,
          ...(negParams.quotedTotalMinor !== null
            ? { quoted_total_minor: negParams.quotedTotalMinor }
            : {}),
          quoted_currency: negParams.quotedCurrency,
          delivery_weeks: negParams.deliveryWeeks,
        },
        cliMemoryMarkdown:
          hooks().getCliMemoryPrivateText?.(
            negParams.hostActorId,
          ) ?? "",
      });
      const {
        user_message: _um,
        bot_message: _bm,
        member_actor_ids: _ma,
        updated_screening_session: _us,
        updated_intake_session: _ui,
        ...publicResp
      } = drafted;
      return publicResp;
    },
    verifySettlementMilestonePaid: (settleParams) => {
      const p = settleParams.provider.toLowerCase();
      const channel: DealMilestonePaymentChannel =
        p === "stripe" || p === "stripe_checkout"
          ? "stripe_checkout"
          : p === "wechat" || p === "wechat_pay"
            ? "wechat_pay"
            : p === "alipay"
              ? "alipay"
              : "offline_bank_wire";
      ports.updateOwnerDealMilestone({
        taskId: settleParams.taskId,
        milestoneId: settleParams.milestoneId,
        actorId: settleParams.hostActorId,
        input: {
          mark_paid_verified: true,
          payment_channel: channel,
          payment_reference: settleParams.paymentId,
        },
      });
    },
    revertSettlementMilestoneOnDisputeOrRefund: (revParams) => {
      const msRow = db
        .prepare(
          "SELECT payment_status, payment_reference FROM commercial_deal_milestones WHERE milestone_id = ? AND task_id = ?",
        )
        .get(revParams.milestoneId, revParams.taskId) as
        | {
            readonly payment_status: string;
            readonly payment_reference: string | null;
          }
        | undefined;
      if (!msRow) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Milestone "${revParams.milestoneId}" not found on task "${revParams.taskId}".`,
        );
      }
      if (
        msRow.payment_reference &&
        msRow.payment_reference.trim().length > 0 &&
        msRow.payment_reference.trim().toLowerCase() !==
          revParams.paymentReference.trim().toLowerCase()
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Cannot revert milestone "${revParams.milestoneId}" paid by a different payment_reference.`,
        );
      }
      const nowIso = new Date().toISOString();
      db
        .prepare(
          `UPDATE commercial_deal_milestones
           SET payment_status = 'unpaid',
               paid_verified_at = NULL,
               updated_at = ?
           WHERE milestone_id = ? AND task_id = ?`,
        )
        .run(nowIso, revParams.milestoneId, revParams.taskId);
      db
        .prepare(
          `UPDATE commercial_escrow_assets
           SET unlocked_at = NULL, updated_at = ?
           WHERE task_id = ?
             AND (
               unlock_policy = 'after_100pct_payment'
               OR (
                 unlock_policy = 'after_linked_milestone_paid'
                 AND (milestone_id = ? OR milestone_id IS NULL)
               )
             )`,
        )
        .run(nowIso, revParams.taskId, revParams.milestoneId);
    },
    publishEvent: (ev) => {
      hooks().publishEvent?.(ev);
    },
    getCliMemoryPrivateText: (ownerActorId) =>
      hooks().getCliMemoryPrivateText?.(ownerActorId) ?? "",
    get fetchImpl() {
      return hooks().fetchImpl ?? defaults?.cloudSyncFetch;
    },
    get settlementWebhookSecret() {
      return (
        hooks().settlementWebhookSecret ??
        defaults?.billingWebhookSecret ??
        process.env["BOTCAMP_A2A_WEBHOOK_SECRET"] ??
        undefined
      );
    },
  };
}
