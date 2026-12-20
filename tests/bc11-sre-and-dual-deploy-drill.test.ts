import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  BC_GOVERNANCE_ERROR_CODES,
  BC_LEDGER_ERROR_CODES,
  BotCampApiGateway,
  SHARE_REVOCATION_HONESTY_NOTICE,
  type PlatformMessageView,
  type PlatformSocialPostView,
  type RunnerBotJobView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const activeGateways: BotCampApiGateway[] = [];
const activeTempDirs: string[] = [];

function createIsolatedTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  activeTempDirs.push(dir);
  return dir;
}

function trackGateway(gw: BotCampApiGateway): BotCampApiGateway {
  activeGateways.push(gw);
  return gw;
}

interface LatencySummary {
  readonly sli: string;
  readonly n: number;
  readonly min_ms: number;
  readonly p50_ms: number;
  readonly p95_ms: number;
  readonly max_ms: number;
  readonly mean_ms: number;
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function summarizeLatency(
  sli: string,
  samples: readonly number[],
): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const percentile = (p: number): number => {
    if (n === 0) return 0;
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return sorted[idx] ?? 0;
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return Object.freeze({
    sli,
    n,
    min_ms: roundMs(sorted[0] ?? 0),
    p50_ms: roundMs(percentile(50)),
    p95_ms: roundMs(percentile(95)),
    max_ms: roundMs(sorted[n - 1] ?? 0),
    mean_ms: roundMs(n > 0 ? sum / n : 0),
  });
}

async function sendRunnerHeartbeat(
  gw: BotCampApiGateway,
  deviceCred: string,
  options?: { readonly legacyMinimal?: boolean },
): Promise<void> {
  const body = options?.legacyMinimal
    ? {
        // Legacy v0.8/v0.9 Runner payload: NO lease_epoch, NO bc_* fields
        paused_locally: false,
        active_workspace_roots: ["/tmp/legacy-v08-workspace"],
        runtime_inspections: [
          {
            connector_id: "oar-antigravity-local",
            state: "available",
            runtime_installed: true,
            authenticated: true,
            model_ready: true,
            device_online: true,
            os_sandbox_enforced: true,
            permission_boundary_note: "legacy v0.8 runner probe",
            adapter_version: "0.8.0",
            runtime_version: "agy-1.5.21",
            observed_at: new Date().toISOString(),
          },
        ],
      }
    : {
        paused_locally: false,
        active_workspace_roots: ["/tmp/bc11-workspace"],
        runtime_inspections: [
          {
            connector_id: "oar-antigravity-local",
            state: "available",
            runtime_installed: true,
            authenticated: true,
            model_ready: true,
            device_online: true,
            os_sandbox_enforced: true,
            permission_boundary_note: "sandboxed local workspace",
            adapter_version: "0.143.0",
            runtime_version: "agy-1.5.21",
            observed_at: new Date().toISOString(),
          },
        ],
      };

  const res = await gw.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": deviceCred },
    body,
  });
  expect(res.status).toBe(200);
}

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (activeTempDirs.length > 0) {
    const dir = activeTempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Wave 4 Mounted BC Routes + BC11 SRE, Compatibility, Backup/Restore & Dual-Deploy Drills", () => {
  it("1) Wave 4 mounted HTTP routes: Telemetry, Capabilities, Handoffs/Shares/Templates/Moderation (feed+search filter) & Billing/Export", async () => {
    const tmpDir = createIsolatedTempDir("botcamp-wave4-routes-");
    const dbPath = path.join(tmpDir, "wave4.sqlite");
    const devCred = "bcc_wave4_runner_cred_01";
    const gw = trackGateway(
      new BotCampApiGateway({
        deploymentMode: "saas",
        platformDbPath: dbPath,
        devBootstrapDeviceCredential: {
          device_id: "dev_wave4_01",
          owner_principal_id: "pr_alice",
          raw_token: devCred,
        },
      }),
    );

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };
    await sendRunnerHeartbeat(gw, devCred);

    // 1A. Telemetry routes: ingest, dedup, privacy guard (422), bot self-eval block (400), metrics & integrity
    const nowIso = new Date().toISOString();
    const realEvt = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/telemetry/events",
      headers: aliceHeaders,
      body: {
        event_name: "task.submitted",
        occurred_at: nowIso,
        environment: "saas_prod",
        is_synthetic: false,
        space_domain: "personal",
        object_type: "task",
        object_id: "tsk_wave4_01",
        outcome: "succeeded",
        source: "client",
        logical_dedup_key: "submit:tsk_wave4_01",
      },
    });
    expect(realEvt.status).toBe(201);

    // Duplicate logical_dedup_key -> 200 duplicate: true
    const dupEvt = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/telemetry/events",
      headers: aliceHeaders,
      body: {
        event_name: "task.submitted",
        occurred_at: nowIso,
        environment: "saas_prod",
        is_synthetic: false,
        space_domain: "personal",
        object_type: "task",
        object_id: "tsk_wave4_01",
        outcome: "succeeded",
        source: "client",
        logical_dedup_key: "submit:tsk_wave4_01",
      },
    });
    expect(dupEvt.status).toBe(200);
    expect((dupEvt.body as { duplicate: boolean }).duplicate).toBe(true);

    // Synthetic event MUST NOT enter real KPI denominators
    const synthEvt = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/telemetry/events",
      headers: aliceHeaders,
      body: {
        event_name: "outcome_confirmed",
        occurred_at: nowIso,
        environment: "saas_prod",
        is_synthetic: true,
        space_domain: "personal",
        object_type: "task",
        object_id: "tsk_synth_99",
        outcome: "succeeded",
        source: "server",
        logical_dedup_key: "confirm:tsk_synth_99",
      },
    });
    expect(synthEvt.status).toBe(201);

    // Privacy guard rejects secret keys/values -> 422 TELEMETRY_PRIVACY_VIOLATION
    const leakyEvt = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/telemetry/events",
      headers: aliceHeaders,
      body: {
        event_name: "content.viewed",
        occurred_at: nowIso,
        environment: "saas_prod",
        is_synthetic: false,
        space_domain: "personal",
        object_type: "post",
        object_id: "post_1",
        outcome: "succeeded",
        source: "client",
        logical_dedup_key: "leak:1",
        properties: { api_key: "sk-live-secret-1234567890" },
      },
    });
    expect(leakyEvt.status).toBe(422);
    expect((leakyEvt.body as { error: { code: string } }).error.code).toBe(
      "TELEMETRY_PRIVACY_VIOLATION",
    );

    // Bot self-evaluation cannot emit outcome_confirmed -> 400 BOT_SELF_EVAL_FORBIDDEN
    const botSelfEval = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/telemetry/events",
      headers: aliceHeaders,
      body: {
        event_name: "outcome_confirmed",
        occurred_at: nowIso,
        environment: "saas_prod",
        is_synthetic: false,
        source_actor_kind: "bot",
        space_domain: "personal",
        object_type: "task",
        object_id: "tsk_wave4_01",
        outcome: "succeeded",
        source: "runner",
        logical_dedup_key: "bot_eval:1",
      },
    });
    expect(botSelfEval.status).toBe(400);
    expect((botSelfEval.body as { error: { code: string } }).error.code).toBe(
      "BOT_SELF_EVAL_FORBIDDEN",
    );

    const metricsRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/telemetry/metrics",
      headers: aliceHeaders,
    });
    expect(metricsRes.status).toBe(200);
    const metricsBody = metricsRes.body as {
      readonly excluded_traffic: { readonly synthetic_events: number };
      readonly weekly_effective_delivery_users: {
        readonly effective_delivery_users: number;
      };
    };
    expect(metricsBody.excluded_traffic.synthetic_events).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      metricsBody.weekly_effective_delivery_users.effective_delivery_users,
    ).toBe(0);

    const integrityRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/telemetry/integrity",
      headers: aliceHeaders,
    });
    expect(integrityRes.status).toBe(200);
    expect(
      (integrityRes.body as { total_duplicate_deliveries_suppressed: number })
        .total_duplicate_deliveries_suppressed,
    ).toBeGreaterThanOrEqual(1);

    // 1B. Connector Capabilities Matrix & 422 enforcement
    const capRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/connectors/capabilities",
      headers: aliceHeaders,
    });
    expect(capRes.status).toBe(200);
    const capBody = capRes.body as {
      readonly connectors: readonly { readonly connector_id: string }[];
      readonly live_runtime_states: readonly {
        readonly connector_id: string;
        readonly badge: string;
      }[];
    };
    expect(capBody.connectors.length).toBe(10);
    expect(capBody.live_runtime_states.length).toBe(10);
    expect(
      capBody.live_runtime_states.every((st) => st.badge !== "connected"),
    ).toBe(true);
    const agyState = capBody.live_runtime_states.find(
      (st) => st.connector_id === "oar-antigravity-local",
    );
    expect(agyState?.badge).toBe("verified_ready");

    const blockedOffice = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/connectors/assert-action",
      headers: aliceHeaders,
      body: { connector_id: "workbuddy-office", action: "dispatch_task" },
    });
    expect(blockedOffice.status).toBe(422);
    expect((blockedOffice.body as { error: { code: string } }).error.code).toBe(
      "CONNECTOR_CAPABILITY_UNSUPPORTED",
    );

    const allowedWizard = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/connectors/assert-action",
      headers: aliceHeaders,
      body: { connector_id: "builtin-deterministic-wizard", action: "launch" },
    });
    expect(allowedWizard.status).toBe(200);

    // 1C. Handoffs (create -> complete -> confirm-outcome -> rework)
    const handoffCreate = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/handoffs",
      headers: { ...aliceHeaders, "idempotency-key": "hnd_w4_idem_1" },
      body: {
        task_id: "tsk_w4_handoff",
        source_bot_handle: "agy_coder",
        target_bot_handle: "claude_reviewer",
        source_artifact: {
          title: "Architecture Draft v1",
          summary: "Initial implementation plan",
          content_body: "Step 1: isolate data plane",
        },
        goal_summary: "Review architecture draft v1",
        allowed_paths: ["docs/plan.md"],
        permission_profile: "read_only_probe",
        budget_cap: {
          max_units: 10,
          max_cost_cny: null,
          billing_mode: "no_platform_charge",
          billing_account_id: null,
        },
      },
    });
    expect(handoffCreate.status).toBe(201);
    const handoffId = (
      handoffCreate.body as { handoff: { handoff_id: string } }
    ).handoff.handoff_id;

    const handoffComplete = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/handoffs/${handoffId}/complete`,
      headers: aliceHeaders,
      body: {
        output_title: "Review Report v2",
        output_summary: "Found 0 critical issues",
      },
    });
    expect(handoffComplete.status).toBe(200);

    // Bot self-confirm MUST be blocked (403)
    const botConfirm = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/handoffs/${handoffId}/confirm-outcome`,
      headers: aliceHeaders,
      body: { actor_kind: "bot" },
    });
    expect(botConfirm.status).toBe(403);

    // Human confirm succeeds
    const humanConfirm = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/handoffs/${handoffId}/confirm-outcome`,
      headers: aliceHeaders,
      body: {},
    });
    expect(humanConfirm.status).toBe(200);
    expect(
      (humanConfirm.body as { handoff: { outcome_confirmed: boolean } }).handoff
        .outcome_confirmed,
    ).toBe(true);

    // Rework creates traceable new version
    const reworkRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/handoffs/${handoffId}/rework`,
      headers: aliceHeaders,
      body: {
        rework_reason: "Add rollback steps",
        revised_title: "Architecture Draft v3",
      },
    });
    expect(reworkRes.status).toBe(200);
    expect(
      (
        reworkRes.body as {
          new_artifact_version: { version_number: number };
        }
      ).new_artifact_version.version_number,
    ).toBeGreaterThanOrEqual(2);

    // 1D. Controlled Shares (explicit publish, public resolve, revoke -> 410 SHARE_REVOKED)
    const autoPubBlocked = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/shares",
      headers: aliceHeaders,
      body: {
        resource_kind: "artifact_version",
        resource_id: "art_w4_01",
        title: "Unauthorized auto share",
        explicit_human_publish: false,
        scope: "public_read",
      },
    });
    expect(autoPubBlocked.status).toBe(403);

    const shareCreated = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/shares",
      headers: aliceHeaders,
      body: {
        resource_kind: "artifact_version",
        resource_id: "art_w4_01",
        title: "Public Architecture Deliverable",
        explicit_human_publish: true,
        scope: "public_read",
      },
    });
    expect(shareCreated.status).toBe(201);
    const { share, share_token } = shareCreated.body as {
      share: { share_id: string };
      share_token: string;
    };

    // Anonymous public viewer can resolve
    const resolvedPublic = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/shares/${encodeURIComponent(share_token)}`,
    });
    expect(resolvedPublic.status).toBe(200);

    // Revoke share -> subsequent access returns 410 SHARE_REVOKED + honesty notice
    const revokeRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/shares/${share.share_id}/revoke`,
      headers: aliceHeaders,
      body: { reason: "completed_pilot" },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/shares/${encodeURIComponent(share_token)}`,
    });
    expect(afterRevoke.status).toBe(410);
    expect((afterRevoke.body as { error: { code: string } }).error.code).toBe(
      BC_GOVERNANCE_ERROR_CODES.SHARE_REVOKED,
    );
    expect(
      (afterRevoke.body as { error: { message: string } }).error.message,
    ).toContain(SHARE_REVOCATION_HONESTY_NOTICE);

    // 1E. Template Sanitization
    const sanitizeRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/templates/sanitize",
      headers: aliceHeaders,
      body: {
        explicit_human_publish: true,
        title: "Deploy Checklist",
        instructions:
          "Use key sk-test1234567890abcdef and path /Users/alice/secret/repo with token bc_pgrant_abc123456789",
        author_billing_account_id: "ba_alice_priv",
        author_device_id: "dev_alice_mac",
      },
    });
    expect(sanitizeRes.status).toBe(201);
    const tpl = (
      sanitizeRes.body as {
        template: {
          public_instructions: string;
          inherits_author_account: boolean;
          inherits_author_billing_account: boolean;
        };
      }
    ).template;
    expect(tpl.public_instructions).not.toContain("sk-test1234567890abcdef");
    expect(tpl.public_instructions).not.toContain("/Users/alice/secret/repo");
    expect(tpl.public_instructions).not.toContain("bc_pgrant_abc123456789");
    expect(tpl.inherits_author_account).toBe(false);
    expect(tpl.inherits_author_billing_account).toBe(false);

    // 1F. Moderation (report, block/unblock, admin_remove) wired into social/feed AND search!
    const bobPost = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: bobHeaders,
      body: {
        title: "ModerationTestUniqueToken9876",
        body: "Public post from Bob for moderation wiring test",
        tags: ["moderationtest"],
      },
    });
    expect(bobPost.status).toBe(201);
    const bobPostId = (bobPost.body as { post: PlatformSocialPostView }).post
      .post_id;

    const moderationHeaders = {authorization: "Bearer " + gw.platformStore.loginHumanAccount({handle:"alice"}).session_token};
    // Report Bob's post
    const reportRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/moderation/report",
      headers: moderationHeaders,
      body: {
        target_kind: "post",
        target_id: bobPostId,
        reason_category: "spam",
        details: "Test report",
      },
    });
    expect(reportRes.status).toBe(201);

    // Alice blocks Bob -> Bob's post disappears from Alice's social feed AND search!
    const blockRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/moderation/block",
      headers: moderationHeaders,
      body: { blocked_handle: "bob", reason: "mute_test" },
    });
    expect(blockRes.status).toBe(201);

    const feedWhileBlocked = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?q=ModerationTestUniqueToken9876",
      headers: moderationHeaders,
    });
    expect(
      (feedWhileBlocked.body as { items: PlatformSocialPostView[] }).items.some(
        (p) => p.post_id === bobPostId,
      ),
    ).toBe(false);

    const searchWhileBlocked = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/search?q=ModerationTestUniqueToken9876&scope=posts",
      headers: moderationHeaders,
    });
    expect(
      (searchWhileBlocked.body as { posts: { post_id: string }[] }).posts.some(
        (p) => p.post_id === bobPostId,
      ),
    ).toBe(false);

    // Alice unblocks Bob -> Bob's post reappears!
    const unblockRes = await gw.dispatch({
      method: "DELETE",
      path: "/v1/platform/moderation/block/bob",
      headers: moderationHeaders,
    });
    expect(unblockRes.status).toBe(200);

    const feedAfterUnblock = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?q=ModerationTestUniqueToken9876",
      headers: moderationHeaders,
    });
    expect(
      (feedAfterUnblock.body as { items: PlatformSocialPostView[] }).items.some(
        (p) => p.post_id === bobPostId,
      ),
    ).toBe(true);

    // Admin removes Bob's post -> disappears from BOTH social feed and search globally!
    const adminRemove = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/moderation/admin-action",
      headers: moderationHeaders,
      body: {
        target_kind: "post",
        target_id: bobPostId,
        action: "admin_remove",
        report_id: (reportRes.body as {report:{report_id:string}}).report.report_id,
        feedback_code: "spam",
        version: (bobPost.body as { post: PlatformSocialPostView }).post.created_at,
        moderator_role: "admin",
        reason: "policy_violation_test",
      },
    });
    expect(adminRemove.status).toBe(200);

    const feedAfterAdminRemove = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?q=ModerationTestUniqueToken9876",
      headers: bobHeaders,
    });
    expect(
      (
        feedAfterAdminRemove.body as { items: PlatformSocialPostView[] }
      ).items.some((p) => p.post_id === bobPostId),
    ).toBe(false);

    const searchAfterAdminRemove = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/search?q=ModerationTestUniqueToken9876&scope=posts",
      headers: bobHeaders,
    });
    expect(
      (
        searchAfterAdminRemove.body as { posts: { post_id: string }[] }
      ).posts.some((p) => p.post_id === bobPostId),
    ).toBe(false);

    // 1G. Billing Entitlements, Sandbox Webhook, Contribution Preview & Always-Allowed Account Export
    const entRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/billing/entitlements",
      headers: aliceHeaders,
    });
    expect(entRes.status).toBe(200);
    const entBody = entRes.body as {
      catalog: {
        plans: {
          pro: { pricing: { price_status: string } };
          team: { pricing: { price_status: string } };
        };
      };
      actor_summary: { export_always_allowed: boolean };
    };
    expect(entBody.catalog.plans.pro.pricing.price_status).toBe(
      "unvalidated_hypothesis",
    );
    expect(entBody.catalog.plans.team.pricing.price_status).toBe(
      "unvalidated_hypothesis",
    );
    expect(entBody.actor_summary.export_always_allowed).toBe(true);

    // Non-sandbox webhook rejected with 403
    const liveWhRejected = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: aliceHeaders,
      body: {
        webhook_event_id: "wh_live_forbidden_1",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_alice_w4",
        plan_id: "pro",
        billing_cycle: "monthly",
        gross_amount_cny: 39,
        is_sandbox: false,
      },
    });
    expect(liveWhRejected.status).toBe(403);

    // Sandbox webhook accepted + idempotent replay
    const sandboxWh1 = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: aliceHeaders,
      body: {
        webhook_event_id: "wh_sandbox_w4_1",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_alice_w4",
        plan_id: "pro",
        billing_cycle: "annual",
        gross_amount_cny: 390,
        is_sandbox: true,
      },
    });
    expect(sandboxWh1.status).toBe(200);
    expect((sandboxWh1.body as { status: string }).status).toBe("applied");

    const sandboxWhReplay = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: aliceHeaders,
      body: {
        webhook_event_id: "wh_sandbox_w4_1",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_alice_w4",
        plan_id: "pro",
        billing_cycle: "annual",
        gross_amount_cny: 390,
        is_sandbox: true,
      },
    });
    expect(sandboxWhReplay.status).toBe(200);
    expect((sandboxWhReplay.body as { status: string }).status).toBe(
      "duplicate_ignored",
    );

    // Contribution preview exposes all 4 §8.3 scenarios & hold_controlled_pilot gate
    const contribRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/billing/contribution-preview?period_key=2026-12",
      headers: aliceHeaders,
    });
    expect(contribRes.status).toBe(200);
    const contribBody = contribRes.body as {
      profitability_verified: boolean;
      real_external_revenue_cny: number;
      scenarios: readonly { scenario_id: string }[];
      scale_up_gate: {
        decision: string;
        negative_contribution_accounts: readonly string[];
      };
    };
    expect(contribBody.profitability_verified).toBe(false);
    expect(contribBody.real_external_revenue_cny).toBe(0);
    expect(contribBody.scenarios.length).toBe(4);
    expect(contribBody.scale_up_gate.decision).toBe("hold_controlled_pilot");
    expect(contribBody.scale_up_gate.negative_contribution_accounts).toContain(
      "acct_pro_annual_maxed",
    );

    // Downgrade Alice's sandbox subscription & exhaust quota, then verify /v1/platform/account/export STILL returns 200!
    const aliceActor = gw.platformStore.resolveActorByHandle("alice");
    expect(aliceActor).not.toBeNull();
    await gw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: aliceHeaders,
      body: {
        webhook_event_id: "wh_sandbox_w4_downgrade",
        event_type: "subscription.downgraded",
        billing_account_id: "ba_alice_w4",
        plan_id: "free",
        billing_cycle: "none",
        is_sandbox: true,
      },
    });
    gw.platformStore.billing.reserveQuota({
      idempotency_key: "q_w4_exhaust",
      billing_account_id: "ba_alice_w4",
      actor_id: aliceActor?.actor_id ?? "",
      metric_kind: "cloud_metered_units",
      billing_mode: "platform_metered",
      quantity: 100,
    });

    const exportRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/account/export",
      headers: aliceHeaders,
    });
    expect(exportRes.status).toBe(200);
    const exportBody = exportRes.body as {
      always_allowed_under_quota_exhaustion: boolean;
      entitlement_check: { allowed: boolean };
      actor: { handle: string };
      messages: readonly unknown[];
      bookmarks: readonly unknown[];
      bots: readonly unknown[];
      workspace_tasks: readonly unknown[];
      ledger_tasks: readonly unknown[];
    };
    expect(exportBody.always_allowed_under_quota_exhaustion).toBe(true);
    expect(exportBody.entitlement_check.allowed).toBe(true);
    expect(exportBody.actor.handle).toBe("alice");
    expect(Array.isArray(exportBody.messages)).toBe(true);
    expect(Array.isArray(exportBody.bookmarks)).toBe(true);
    expect(Array.isArray(exportBody.bots)).toBe(true);
    expect(Array.isArray(exportBody.workspace_tasks)).toBe(true);
    expect(Array.isArray(exportBody.ledger_tasks)).toBe(true);
  });

  it("2) BC11 Drill 1 — SLI Latency Benchmark (n=30 per SLI via full raw HTTP gateway + SQLite WAL, platform vs runner vs mock provider separated)", async () => {
    const tmpDir = createIsolatedTempDir("botcamp-bc11-sli-");
    const dbPath = path.join(tmpDir, "sli-bench.sqlite");
    const devCred = "bcc_bc11_sli_runner_cred";
    const gw = trackGateway(
      new BotCampApiGateway({
        deploymentMode: "saas",
        platformDbPath: dbPath,
        devBootstrapDeviceCredential: {
          device_id: "dev_bc11_sli_01",
          owner_principal_id: "pr_alice",
          raw_token: devCred,
        },
      }),
    );

    await sendRunnerHeartbeat(gw, devCred);

    const aliceActor = gw.platformStore.resolveActorByHandle("alice");
    const agyBot = gw.platformStore.resolveActorByHandle("agy_coder");
    expect(aliceActor).not.toBeNull();
    expect(agyBot).not.toBeNull();

    // Login to get real session token for full raw HTTP JSON serialization benchmark
    const loginResp = await gw.handleRawHttpRequest({
      method: "POST",
      url: "/v1/platform/auth/login",
      headers: { "content-type": "application/json" },
      rawBody: JSON.stringify({ handle: "alice" }),
    });
    expect(loginResp.status).toBe(200);
    const { session_token } = loginResp.body as { session_token: string };
    const authHeaders = {
      authorization: `Bearer ${session_token}`,
      "content-type": "application/json",
    };

    const thread = gw.platformStore.ensureSavedMessagesThread(
      aliceActor?.actor_id ?? "",
    );
    const SAMPLE_N = 30;

    const msgSubmitSamples: number[] = [];
    const taskAcceptSamples: number[] = [];
    const stateSyncReadSamples: number[] = [];
    const artifactFetchSamples: number[] = [];
    const runnerPollWaitSamples: number[] = [];
    const mockProviderExecSamples: number[] = [];

    // 1. message_submit_ms (n = 30)
    for (let i = 0; i < SAMPLE_N; i += 1) {
      const t0 = performance.now();
      const resp = await gw.handleRawHttpRequest({
        method: "POST",
        url: `/v1/platform/im/threads/${encodeURIComponent(thread.thread_id)}/messages`,
        headers: authHeaders,
        rawBody: JSON.stringify({
          body: `BC11 SLI message sample #${String(i + 1)}`,
        }),
      });
      expect(resp.status).toBe(201);
      JSON.stringify(resp.body);
      msgSubmitSamples.push(performance.now() - t0);
    }

    // 2. task_accept_ms (n = 30)
    for (let i = 0; i < SAMPLE_N; i += 1) {
      const t0 = performance.now();
      const resp = await gw.handleRawHttpRequest({
        method: "POST",
        url: "/v1/platform/ledger/tasks",
        headers: {
          ...authHeaders,
          "idempotency-key": `bc11_sli_task_${String(i + 1)}`,
        },
        rawBody: JSON.stringify({
          title: `BC11 SLI Task #${String(i + 1)}`,
          goal: "Measure durable ledger task acceptance latency",
          resource_domain: "personal",
          billing_mode: "no_platform_charge",
          executor_handle: "alice",
        }),
      });
      expect(resp.status).toBe(201);
      JSON.stringify(resp.body);
      taskAcceptSamples.push(performance.now() - t0);
    }

    // 3. state_sync_read_ms (n = 30)
    for (let i = 0; i < SAMPLE_N; i += 1) {
      const t0 = performance.now();
      const resp = await gw.handleRawHttpRequest({
        method: "GET",
        url: `/v1/platform/im/threads/${encodeURIComponent(thread.thread_id)}/messages?limit=50`,
        headers: { authorization: `Bearer ${session_token}` },
      });
      expect(resp.status).toBe(200);
      JSON.stringify(resp.body);
      stateSyncReadSamples.push(performance.now() - t0);
    }

    // 4 & 5 & 6. runner_poll_wait_ms, mock_provider_exec_ms, artifact_fetch_ms (n = 30 each)
    for (let i = 0; i < SAMPLE_N; i += 1) {
      const wsTask = gw.platformStore.createWorkspaceTask({
        threadId: thread.thread_id,
        title: `BC11 Runner Bench #${String(i + 1)}`,
        goal: "Produce deterministic artifact",
        requestedByActorId: aliceActor?.actor_id ?? "",
        assignedBotActorId: agyBot?.actor_id ?? "",
      });
      gw.platformStore.enqueueRunnerBotJob({
        taskId: wsTask.task_id,
        threadId: thread.thread_id,
        botActorId: agyBot?.actor_id ?? "",
        botHandle: "agy_coder",
        oarRuntimeFamily: "antigravity",
        permissionProfile: "read_only_probe",
        prompt: `Bench #${String(i + 1)}`,
      });

      // Measure Runner poll/claim wait
      const tPoll = performance.now();
      const claimResp = await gw.handleRawHttpRequest({
        method: "POST",
        url: "/v1/runner/jobs/claim",
        headers: {
          "content-type": "application/json",
          "x-device-credential": devCred,
        },
        rawBody: "{}",
      });
      expect(claimResp.status).toBe(200);
      const { job } = claimResp.body as { job: RunnerBotJobView };
      JSON.stringify(claimResp.body);
      runnerPollWaitSamples.push(performance.now() - tPoll);
      expect(job).not.toBeNull();

      // Measure isolated mock provider execution + completion separately
      const tProvider = performance.now();
      await new Promise<void>((resolve) => setTimeout(resolve, 6));
      const completeHeaders: Record<string, string> = {
        "content-type": "application/json",
        "x-device-credential": devCred,
      };
      if (job.task_grant_token) {
        completeHeaders["x-task-grant-token"] = job.task_grant_token;
      }
      const completeResp = await gw.handleRawHttpRequest({
        method: "POST",
        url: `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/complete`,
        headers: completeHeaders,
        rawBody: JSON.stringify({
          assistant_text: `Delivered bench artifact #${String(i + 1)}`,
          summary: `Completed #${String(i + 1)}`,
          artifacts: [
            {
              filename: `report-${String(i + 1)}.md`,
              language: "markdown",
              content: `# Deliverable ${String(i + 1)}\nVerified in BC11.`,
            },
          ],
        }),
      });
      expect(completeResp.status).toBe(200);
      JSON.stringify(completeResp.body);
      mockProviderExecSamples.push(performance.now() - tProvider);

      // Measure artifact fetch latency
      const tArt = performance.now();
      const taskResp = await gw.handleRawHttpRequest({
        method: "GET",
        url: `/v1/platform/workspace/tasks/${encodeURIComponent(wsTask.task_id)}`,
        headers: { authorization: `Bearer ${session_token}` },
      });
      expect(taskResp.status).toBe(200);
      const taskDetail = taskResp.body as { task: WorkspaceTaskView };
      JSON.stringify(taskResp.body);
      artifactFetchSamples.push(performance.now() - tArt);
      expect(taskDetail.task.artifacts.length).toBe(1);
    }

    const report = {
      measured_at: new Date().toISOString(),
      environment: {
        os: `${os.platform()} ${os.release()}`,
        arch: os.arch(),
        node: process.version,
        cpus: os.cpus().length,
        cpu_model: os.cpus()[0]?.model ?? "unknown",
        storage: "sqlite_wal_tmpdir",
        transport: "in_process_raw_http_json_gateway",
        evidence_scope: "E1",
      },
      slis: [
        summarizeLatency("message_submit_ms", msgSubmitSamples),
        summarizeLatency("task_accept_ms", taskAcceptSamples),
        summarizeLatency("state_sync_read_ms", stateSyncReadSamples),
        summarizeLatency("artifact_fetch_ms", artifactFetchSamples),
        summarizeLatency("runner_poll_wait_ms", runnerPollWaitSamples),
        summarizeLatency("mock_provider_exec_ms", mockProviderExecSamples),
      ],
    };

    // Emit machine-readable baseline line for BC11 documentation traceability
    console.log(`[BC11_SLI_BASELINE] ${JSON.stringify(report)}`);

    for (const s of report.slis) {
      expect(s.n).toBe(SAMPLE_N);
      expect(s.p50_ms).toBeGreaterThan(0);
      expect(s.p95_ms).toBeGreaterThanOrEqual(s.p50_ms);
      expect(s.max_ms).toBeGreaterThanOrEqual(s.p95_ms);
    }
    const msgSli = report.slis.find((s) => s.sli === "message_submit_ms");
    expect(msgSli?.p95_ms).toBeLessThan(250);
  });

  it("3) BC11 Drill 2 — Version Compatibility (Legacy v0.8/v0.9 Runner payloads <-> New v1.3+BC API + Stale Lease 409 Fencing)", async () => {
    const tmpDir = createIsolatedTempDir("botcamp-bc11-compat-");
    const dbPath = path.join(tmpDir, "compat.sqlite");
    const devCred = "bcc_bc11_legacy_runner_08";
    const gw = trackGateway(
      new BotCampApiGateway({
        deploymentMode: "saas",
        platformDbPath: dbPath,
        devBootstrapDeviceCredential: {
          device_id: "dev_legacy_v08",
          owner_principal_id: "pr_alice",
          raw_token: devCred,
        },
      }),
    );

    const aliceActor = gw.platformStore.resolveActorByHandle("alice");
    const agyBot = gw.platformStore.resolveActorByHandle("agy_coder");
    expect(aliceActor).not.toBeNull();
    expect(agyBot).not.toBeNull();
    const thread = gw.platformStore.ensureSavedMessagesThread(
      aliceActor?.actor_id ?? "",
    );

    // 3A. Legacy v0.8/v0.9 Runner heartbeat + poll-control (zero lease_epoch / zero bc_* fields)
    await sendRunnerHeartbeat(gw, devCred, { legacyMinimal: true });
    const pollCtrl = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/poll-control",
      headers: { "x-device-credential": devCred },
      body: { paused_locally: false },
    });
    expect(pollCtrl.status).toBe(200);

    // Enqueue a job and process entirely with legacy payload shape (omitting lease_epoch!)
    const legacyTask = gw.platformStore.createWorkspaceTask({
      threadId: thread.thread_id,
      title: "Legacy Runner v0.8 Interop Task",
      goal: "Verify backward-compatible heartbeat/claim/progress/complete",
      requestedByActorId: aliceActor?.actor_id ?? "",
      assignedBotActorId: agyBot?.actor_id ?? "",
    });
    gw.platformStore.enqueueRunnerBotJob({
      taskId: legacyTask.task_id,
      threadId: thread.thread_id,
      botActorId: agyBot?.actor_id ?? "",
      botHandle: "agy_coder",
      oarRuntimeFamily: "antigravity",
      permissionProfile: "read_only_probe",
      prompt: "Legacy v0.8 compat check",
    });

    const claimRes = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    expect(claimRes.status).toBe(200);
    const claimed = (claimRes.body as { job: RunnerBotJobView }).job;

    // Legacy progress payload WITHOUT lease_epoch or x-runner-lease-epoch header
    const legacyProg = await gw.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimed.job_id}/progress`,
      headers: { "x-device-credential": devCred },
      body: { summary: "Legacy v0.8 progress update" },
    });
    expect(legacyProg.status).toBe(200);

    // Legacy complete payload WITHOUT lease_epoch
    const legacyCompleteHeaders: Record<string, string> = {
      "x-device-credential": devCred,
      ...(claimed.task_grant_token
        ? { "x-task-grant-token": claimed.task_grant_token }
        : {}),
    };
    const legacyComplete = await gw.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimed.job_id}/complete`,
      headers: legacyCompleteHeaders,
      body: {
        assistant_text: "Legacy v0.8 Runner deliverable",
        summary: "Done from v0.8 Runner",
        artifacts: [
          {
            filename: "legacy-output.txt",
            language: "text",
            content: "Backward-compatible payload succeeded.",
          },
        ],
      },
    });
    expect(legacyComplete.status).toBe(200);
    const deliveredTask = gw.platformStore.getWorkspaceTask(legacyTask.task_id);
    expect(deliveredTask.status).toBe("delivered");
    expect(deliveredTask.artifacts.length).toBe(1);

    // 3B. Stale lease epoch fencing (zombie Runner presenting lease_epoch=1 after lease expired to 2 -> 409!)
    const fencedTask = gw.platformStore.createWorkspaceTask({
      threadId: thread.thread_id,
      title: "Lease Fencing Verification Task",
      goal: "Reject stale Runner lease epoch after expiry",
      requestedByActorId: aliceActor?.actor_id ?? "",
      assignedBotActorId: agyBot?.actor_id ?? "",
    });
    gw.platformStore.enqueueRunnerBotJob({
      taskId: fencedTask.task_id,
      threadId: thread.thread_id,
      botActorId: agyBot?.actor_id ?? "",
      botHandle: "agy_coder",
      oarRuntimeFamily: "antigravity",
      permissionProfile: "managed_workspace",
      prompt: "Fence stale lease",
    });

    const claim2 = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    const job2 = (claim2.body as { job: RunnerBotJobView }).job;
    expect(job2.lease_epoch).toBe(1);

    const expired = gw.platformStore.expireRunnerJobLeaseToVerificationRequired({
      jobId: job2.job_id,
    });
    expect(expired.job.lease_epoch).toBe(2);
    expect(expired.task?.status).toBe("verification_required");

    const staleProgress = await gw.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${job2.job_id}/progress`,
      headers: {
        "x-device-credential": devCred,
        "x-runner-lease-epoch": "1",
      },
      body: { summary: "Stale runner attempting overwrite", lease_epoch: 1 },
    });
    expect(staleProgress.status).toBe(409);
    expect((staleProgress.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
    );
  });

  it("4) BC11 Drill 3 — Forward Schema Migration (Pre-BC DB -> Current) + Isolated VACUUM INTO Backup & Disaster Restore Drill", async () => {
    const tmpDir = createIsolatedTempDir("botcamp-bc11-migration-restore-");
    const legacyDbPath = path.join(tmpDir, "pre-bc-live.sqlite");
    const backupDbPath = path.join(tmpDir, "isolated-backup.sqlite");
    const restoredDbPath = path.join(tmpDir, "restored-clean.sqlite");

    // Step A: Build a minimal pre-BC SQLite database (no bc_* tables, missing newer columns!)
    const preDb = new DatabaseSync(legacyDbPath);
    const legacyTs = "2026-11-01T10:00:00.000Z";
    preDb.exec(`
      PRAGMA journal_mode = WAL;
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
        is_public INTEGER NOT NULL DEFAULT 0,
        is_saved_messages INTEGER NOT NULL DEFAULT 0,
        created_by_actor_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_message_at TEXT NOT NULL
      );
      CREATE TABLE im_members (
        thread_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        role TEXT NOT NULL,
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
        edited_at TEXT DEFAULT NULL,
        retracted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(thread_id, seq)
      );
      CREATE TABLE workspace_tasks (
        task_id TEXT PRIMARY KEY,
        thread_id TEXT,
        message_id TEXT,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        requested_by_actor_id TEXT NOT NULL,
        assigned_bot_actor_id TEXT NOT NULL,
        permission_profile TEXT NOT NULL,
        status TEXT NOT NULL,
        status_label_zh TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        summary TEXT NOT NULL DEFAULT '',
        needs_user_decision INTEGER NOT NULL DEFAULT 0,
        pending_decision_summary TEXT,
        logs_json TEXT NOT NULL DEFAULT '[]',
        published_post_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    preDb
      .prepare(
        `INSERT INTO platform_actors (actor_id, handle, display_name, kind, created_at, updated_at)
         VALUES ('act_legacy_alice', 'pre_bc_alice', 'Legacy Alice', 'human', ?, ?),
                ('act_legacy_bot', 'pre_bc_bot', 'Legacy Bot', 'bot', ?, ?)`,
      )
      .run(legacyTs, legacyTs, legacyTs, legacyTs);
    preDb
      .prepare(
        `INSERT INTO im_threads (thread_id, thread_kind, title, created_by_actor_id, created_at, updated_at, last_message_at)
         VALUES ('thr_legacy_01', 'group', 'Legacy Migration Room', 'act_legacy_alice', ?, ?, ?)`,
      )
      .run(legacyTs, legacyTs, legacyTs);
    preDb
      .prepare(
        `INSERT INTO im_members (thread_id, actor_id, role, joined_at)
         VALUES ('thr_legacy_01', 'act_legacy_alice', 'owner', ?),
                ('thr_legacy_01', 'act_legacy_bot', 'bot', ?)`,
      )
      .run(legacyTs, legacyTs);
    preDb
      .prepare(
        `INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body, created_at, updated_at)
         VALUES ('msg_legacy_01', 'thr_legacy_01', 1, 'act_legacy_alice', 'Pre-BC critical message preserved across forward migration', ?, ?)`,
      )
      .run(legacyTs, legacyTs);
    preDb
      .prepare(
        `INSERT INTO workspace_tasks (task_id, thread_id, title, goal, requested_by_actor_id, assigned_bot_actor_id, permission_profile, status, status_label_zh, summary, created_at, updated_at)
         VALUES ('wt_legacy_01', 'thr_legacy_01', 'Pre-BC Task', 'Survive upgrade & restore', 'act_legacy_alice', 'act_legacy_bot', 'read_only_probe', 'delivered', '已交付', 'Legacy deliverable', ?, ?)`,
      )
      .run(legacyTs, legacyTs);
    preDb.close();

    // Step B: Boot current BotCampApiGateway on the pre-BC DB (runs forward expand migration)
    const migratedGw = trackGateway(
      new BotCampApiGateway({
        deploymentMode: "saas",
        platformDbPath: legacyDbPath,
        autoSeedPlatform: false,
      }),
    );

    const legacyHeaders = { "x-actor-handle": "pre_bc_alice" };
    const msgsBeforeBackup = await migratedGw.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_legacy_01/messages",
      headers: legacyHeaders,
    });
    expect(msgsBeforeBackup.status).toBe(200);
    expect(
      (msgsBeforeBackup.body as { messages: PlatformMessageView[] }).messages[0]
        ?.body,
    ).toBe("Pre-BC critical message preserved across forward migration");

    const taskBeforeBackup = migratedGw.platformStore.getWorkspaceTask("wt_legacy_01");
    expect(taskBeforeBackup.title).toBe("Pre-BC Task");

    // Step C: Write new BC05 ledger task, BC09 share, and BC10 sandbox subscription on migrated DB
    const bc05Task = await migratedGw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: { ...legacyHeaders, "idempotency-key": "bc11_mig_ledger_1" },
      body: {
        title: "Post-Migration Ledger Task",
        goal: "Verify BC05 ledger survives backup & restore",
        resource_domain: "personal",
        billing_mode: "no_platform_charge",
        executor_handle: "pre_bc_alice",
      },
    });
    expect(bc05Task.status).toBe(201);
    const ledgerTaskId = (
      bc05Task.body as { task: { task_id: string } }
    ).task.task_id;

    const bc09Share = await migratedGw.dispatch({
      method: "POST",
      path: "/v1/platform/shares",
      headers: legacyHeaders,
      body: {
        resource_kind: "artifact_version",
        resource_id: "art_mig_01",
        title: "Migrated Share Artifact",
        explicit_human_publish: true,
        scope: "public_read",
      },
    });
    expect(bc09Share.status).toBe(201);
    const shareToken = (bc09Share.body as { share_token: string }).share_token;

    const bc10Wh = await migratedGw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: legacyHeaders,
      body: {
        webhook_event_id: "wh_bc11_mig_1",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_legacy_alice",
        plan_id: "pro",
        billing_cycle: "monthly",
        gross_amount_cny: 39,
        is_sandbox: true,
      },
    });
    expect(bc10Wh.status).toBe(200);

    // Step D: Atomic online backup (`VACUUM INTO`) into isolated temp file
    const backupMeta = migratedGw.platformStore.backupToFile(backupDbPath);
    expect(backupMeta.bytes).toBeGreaterThan(4096);
    expect(fs.existsSync(backupDbPath)).toBe(true);
    migratedGw.close();

    // Step E: Simulate catastrophic bad write / irreversible corruption in the live scratch DB
    const corruptDb = new DatabaseSync(legacyDbPath);
    corruptDb.exec(`
      DELETE FROM im_messages;
      DELETE FROM workspace_tasks;
      DELETE FROM bc_ledger_tasks;
      DELETE FROM bc_controlled_shares;
      DELETE FROM bc_sandbox_subscriptions;
    `);
    corruptDb.close();

    // Verify scratch DB is indeed wiped
    const damagedCheck = trackGateway(
      new BotCampApiGateway({
        deploymentMode: "saas",
        platformDbPath: legacyDbPath,
        autoSeedPlatform: false,
      }),
    );
    expect(
      damagedCheck.platformStore.listThreadMessages({
        threadId: "thr_legacy_01",
        viewerActorId: "act_legacy_alice",
      }).messages.length,
    ).toBe(0);
    damagedCheck.close();

    // Step F: Restore from isolated backup into clean instance & verify 100% consistency!
    fs.copyFileSync(backupDbPath, restoredDbPath);
    const restoredGw = trackGateway(
      new BotCampApiGateway({
        deploymentMode: "saas",
        platformDbPath: restoredDbPath,
        autoSeedPlatform: false,
      }),
    );

    const restoredMsgs = await restoredGw.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_legacy_01/messages",
      headers: legacyHeaders,
    });
    expect(restoredMsgs.status).toBe(200);
    expect(
      (restoredMsgs.body as { messages: PlatformMessageView[] }).messages[0]
        ?.body,
    ).toBe("Pre-BC critical message preserved across forward migration");

    expect(restoredGw.platformStore.getWorkspaceTask("wt_legacy_01").title).toBe(
      "Pre-BC Task",
    );

    const restoredLedger = restoredGw.platformStore.ledger.listLedgerTasksForActor(
      "act_legacy_alice",
    );
    expect(restoredLedger.some((t) => t.task_id === ledgerTaskId)).toBe(true);

    const restoredShare = await restoredGw.dispatch({
      method: "GET",
      path: `/v1/platform/shares/${encodeURIComponent(shareToken)}`,
    });
    expect(restoredShare.status).toBe(200);

    const restoredSub =
      restoredGw.platformStore.billing.getSubscription("ba_legacy_alice");
    expect(restoredSub?.plan_id).toBe("pro");
    expect(restoredSub?.status).toBe("active");
  });

  it("5) BC11 Drill 4 — Clean-Environment Dual Deployment Verification (`saas` AND `private` Self-Hosted full 4-stage journey)", async () => {
    const runFullDeploymentJourney = async (
      mode: "saas" | "private",
    ): Promise<void> => {
      const tmpDir = createIsolatedTempDir(`botcamp-bc11-deploy-${mode}-`);
      const dbPath = path.join(tmpDir, `${mode}-clean.sqlite`);
      const devCred = `bcc_bc11_${mode}_runner_token_01`;
      const prevSyncEnv = process.env["BOTCAMP_EXTERNAL_SAAS_SYNC"];
      if (mode === "private") {
        process.env["BOTCAMP_EXTERNAL_SAAS_SYNC"] = "false";
      }

      try {
        // Boot Clean Instance (Phase 1)
        const gw1 = trackGateway(
          new BotCampApiGateway({
            deploymentMode: mode,
            platformDbPath: dbPath,
            devBootstrapDeviceCredential: {
              device_id: `dev_${mode}_clean_01`,
              owner_principal_id: "pr_alice",
              raw_token: devCred,
            },
          }),
        );

        // Stage 1: Zero-Agent content reading, bookmarking & search (no bot, no runner required!)
        const regRes = await gw1.dispatch({
          method: "POST",
          path: "/v1/platform/auth/register",
          body: {
            handle: `pilot_${mode}_reader`,
            display_name: `Pilot Reader (${mode})`,
            password: "TestPassword123!",
          },
        });
        expect(regRes.status).toBe(201);
        const { session_token, actor } = regRes.body as {
          session_token: string;
          actor: { actor_id: string; handle: string };
        };
        const userHeaders = { authorization: `Bearer ${session_token}` };

        // Verify /healthz reports exact deployment_mode
        const healthz = await gw1.dispatch({ method: "GET", path: "/healthz" });
        expect(healthz.status).toBe(200);
        expect(
          (healthz.body as { deployment_mode: string }).deployment_mode,
        ).toBe(mode);

        // Browse Plaza feed & bookmark first post
        const feedRes = await gw1.dispatch({
          method: "GET",
          path: "/v1/platform/social/feed?tab=for_you",
          headers: userHeaders,
        });
        expect(feedRes.status).toBe(200);
        const feedItems = (
          feedRes.body as { items: PlatformSocialPostView[] }
        ).items;
        expect(feedItems.length).toBeGreaterThan(0);
        const targetPost = feedItems[0];
        if (!targetPost) {
          throw new Error("Expected at least one seeded plaza post");
        }

        const bookmarkRes = await gw1.dispatch({
          method: "POST",
          path: `/v1/platform/social/posts/${targetPost.post_id}/bookmark`,
          headers: userHeaders,
          body: {},
        });
        expect(bookmarkRes.status).toBe(200);

        const bookmarkedFeed = await gw1.dispatch({
          method: "GET",
          path: "/v1/platform/social/feed?bookmarked=true",
          headers: userHeaders,
        });
        expect(
          (
            bookmarkedFeed.body as { items: PlatformSocialPostView[] }
          ).items.some((p) => p.post_id === targetPost.post_id),
        ).toBe(true);

        const searchToken = targetPost.title.slice(0, 6);
        const searchRes = await gw1.dispatch({
          method: "GET",
          path: `/v1/platform/search?q=${encodeURIComponent(searchToken)}&scope=posts`,
          headers: userHeaders,
        });
        expect(searchRes.status).toBe(200);
        expect(
          (searchRes.body as { counts: { posts: number } }).counts.posts,
        ).toBeGreaterThanOrEqual(1);

        // Stage 2: Single-Agent task dispatch via connected Runner -> deliverable -> human outcome_confirmed
        await sendRunnerHeartbeat(gw1, devCred);
        const agyBot = gw1.platformStore.resolveActorByHandle("agy_coder");
        expect(agyBot).not.toBeNull();
        const savedThread = gw1.platformStore.ensureSavedMessagesThread(
          actor.actor_id,
        );

        const msgRes = await gw1.dispatch({
          method: "POST",
          path: `/v1/platform/im/threads/${savedThread.thread_id}/messages`,
          headers: userHeaders,
          body: { body: `Dual-deploy (${mode}) single-agent verification note` },
        });
        expect(msgRes.status).toBe(201);

        const task = gw1.platformStore.createWorkspaceTask({
          threadId: savedThread.thread_id,
          title: `Single-Agent Deliverable (${mode})`,
          goal: `Verify E2E delivery in ${mode} deployment`,
          requestedByActorId: actor.actor_id,
          assignedBotActorId: agyBot?.actor_id ?? "",
        });
        gw1.platformStore.enqueueRunnerBotJob({
          taskId: task.task_id,
          threadId: savedThread.thread_id,
          botActorId: agyBot?.actor_id ?? "",
          botHandle: "agy_coder",
          oarRuntimeFamily: "antigravity",
          permissionProfile: "read_only_probe",
          prompt: `Deliver artifact in ${mode}`,
        });

        const claimRes = await gw1.dispatch({
          method: "POST",
          path: "/v1/runner/jobs/claim",
          headers: { "x-device-credential": devCred },
          body: {},
        });
        const job = (claimRes.body as { job: RunnerBotJobView }).job;
        const completeHeaders: Record<string, string> = {
          "x-device-credential": devCred,
          ...(job.task_grant_token
            ? { "x-task-grant-token": job.task_grant_token }
            : {}),
        };
        const completeRes = await gw1.dispatch({
          method: "POST",
          path: `/v1/runner/jobs/${job.job_id}/complete`,
          headers: completeHeaders,
          body: {
            assistant_text: `Delivered in ${mode}`,
            summary: `Single-agent delivery (${mode})`,
            artifacts: [
              {
                filename: `deliverable-${mode}.md`,
                language: "markdown",
                content: `# ${mode} Deliverable\nVerified offline-capable delivery.`,
              },
            ],
          },
        });
        expect(completeRes.status).toBe(200);

        // Retrieve deliverable & explicitly accept as human + record outcome_confirmed
        const taskGet = await gw1.dispatch({
          method: "GET",
          path: `/v1/platform/workspace/tasks/${task.task_id}`,
          headers: userHeaders,
        });
        expect(taskGet.status).toBe(200);
        expect(
          (taskGet.body as { task: WorkspaceTaskView }).task.artifacts[0]
            ?.filename,
        ).toBe(`deliverable-${mode}.md`);

        const acceptRes = await gw1.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${task.task_id}/accept`,
          headers: userHeaders,
          body: {},
        });
        expect(acceptRes.status).toBe(200);

        const confirmEvt = await gw1.dispatch({
          method: "POST",
          path: "/v1/platform/telemetry/events",
          headers: userHeaders,
          body: {
            event_name: "outcome_confirmed",
            occurred_at: new Date().toISOString(),
            environment: mode === "private" ? "self_hosted" : "saas_prod",
            is_synthetic: true,
            source_actor_kind: "human",
            space_domain: "personal",
            object_type: "task",
            object_id: task.task_id,
            outcome: "succeeded",
            source: "server",
            logical_dedup_key: `confirm:${mode}:${task.task_id}`,
          },
        });
        expect(confirmEvt.status).toBe(201);

        // Stage 3: Upgrade / Restart Persistence & Runner Reconnect
        gw1.close();

        const gw2 = trackGateway(
          new BotCampApiGateway({
            deploymentMode: mode,
            platformDbPath: dbPath,
            devBootstrapDeviceCredential: {
              device_id: `dev_${mode}_clean_01`,
              owner_principal_id: "pr_alice",
              raw_token: devCred,
            },
          }),
        );

        // Verify persisted bookmarks, messages, and accepted task survive restart
        const persistedTask = await gw2.dispatch({
          method: "GET",
          path: `/v1/platform/workspace/tasks/${task.task_id}`,
          headers: userHeaders,
        });
        expect(persistedTask.status).toBe(200);
        expect(
          (persistedTask.body as { task: WorkspaceTaskView }).task.status,
        ).toBe("accepted");

        // Runner reconnects after restart
        await sendRunnerHeartbeat(gw2, devCred);
        const runnerStatus = await gw2.dispatch({
          method: "GET",
          path: "/v1/platform/runner/status",
          headers: userHeaders,
        });
        expect(runnerStatus.status).toBe(200);
        expect(
          (runnerStatus.body as { runner_online: boolean }).runner_online,
        ).toBe(true);

        // Stage 4: Full JSON Account Export & Private Self-Hosted Offline Invariants
        const entRes = await gw2.dispatch({
          method: "GET",
          path: "/v1/platform/billing/entitlements",
          headers: userHeaders,
        });
        expect(entRes.status).toBe(200);
        const entBody = entRes.body as {
          deployment_mode: string;
          self_hosted_never_locked: boolean;
          actor_summary: {
            effective_plan_id: string;
            export_always_allowed: boolean;
          };
        };
        expect(entBody.deployment_mode).toBe(mode);
        expect(entBody.actor_summary.export_always_allowed).toBe(true);
        if (mode === "private") {
          expect(entBody.self_hosted_never_locked).toBe(true);
          expect(entBody.actor_summary.effective_plan_id).toBe("self_hosted");
          // Verify private self-hosted NEVER locks core metered/collab actions without SaaS subscription
          const allowCheck = gw2.platformStore.billing.assertActionAllowedUnderPlan({
            billing_account_id: `ba_unsubscribed_${actor.actor_id}`,
            action: "local_runner_execute",
            deployment_mode: "private",
          });
          expect(allowCheck.allowed).toBe(true);
        }

        const exportRes = await gw2.dispatch({
          method: "GET",
          path: "/v1/platform/account/export",
          headers: userHeaders,
        });
        expect(exportRes.status).toBe(200);
        const exported = exportRes.body as {
          deployment_mode: string;
          always_allowed_under_quota_exhaustion: boolean;
          actor: { handle: string };
          messages: readonly PlatformMessageView[];
          bookmarks: readonly PlatformSocialPostView[];
          workspace_tasks: readonly WorkspaceTaskView[];
        };
        expect(exported.deployment_mode).toBe(mode);
        expect(exported.always_allowed_under_quota_exhaustion).toBe(true);
        expect(exported.actor.handle).toBe(`pilot_${mode}_reader`);
        expect(
          exported.messages.some((m) =>
            m.body.includes(`Dual-deploy (${mode})`),
          ),
        ).toBe(true);
        expect(
          exported.bookmarks.some((b) => b.post_id === targetPost.post_id),
        ).toBe(true);
        expect(
          exported.workspace_tasks.some((t) => t.task_id === task.task_id),
        ).toBe(true);
      } finally {
        if (prevSyncEnv === undefined) {
          delete process.env["BOTCAMP_EXTERNAL_SAAS_SYNC"];
        } else {
          process.env["BOTCAMP_EXTERNAL_SAAS_SYNC"] = prevSyncEnv;
        }
      }
    };

    await runFullDeploymentJourney("saas");
    await runFullDeploymentJourney("private");
  });
});
