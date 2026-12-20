import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type {
  CommercialPricingRuleView, CommercialRuleCategory, CommercialRulesListResponse,
  CommercialRuleVisibility, UpsertCommercialRuleInput,
} from "../platform-store.js";
import { parseCommercialRuleEffect, type CommercialPricingRuleRow } from "./commercial-terms.js";
import type { CommercialMemory } from "./commercial-memory.js";
import { safeJsonParse, sliceByCodePoints } from "./values.js";

interface RulePorts {
  readonly requireActorRowById: (actor: string) => { readonly kind: string };
  readonly runInTransaction: <T>(fn: () => T) => T;
}

/** Enforce owner checks and visibility before updating the rule and its mirror. */
export class CommercialRules {
  private readonly db: DatabaseSync;
  private readonly memory: Pick<CommercialMemory, "state" | "sync">;
  private readonly host: RulePorts;

  constructor(db: DatabaseSync, memory: Pick<CommercialMemory, "state" | "sync">, host: RulePorts) {
    this.db = db;
    this.memory = memory;
    this.host = host;
  }

  private hydrateCommercialPricingRuleRow(
    row: CommercialPricingRuleRow,
  ): CommercialPricingRuleView {
    const effect = safeJsonParse<Record<string, unknown>>(row.effect_json, {});
    return Object.freeze({
      rule_id: row.rule_id,
      category: row.category,
      title: row.title,
      clause_text: row.clause_text,
      visibility: row.visibility,
      enabled: row.enabled === 1,
      effect: Object.freeze(effect),
      source_task_id: row.source_task_id ?? null,
      memory_synced: row.memory_synced === 1,
      updated_at: row.updated_at,
    });
  }

  listCommercialRules(ownerActorId: string): CommercialRulesListResponse {
    this.host.requireActorRowById(ownerActorId);
    const rows = this.db
      .prepare(
        `SELECT * FROM commercial_pricing_rules
         WHERE owner_actor_id = ?
         ORDER BY updated_at DESC, rowid DESC`,
      )
      .all(ownerActorId) as unknown as CommercialPricingRuleRow[];

    const { memoryPath, memorySha, memorySynced } = this.memory.state(ownerActorId);
    return Object.freeze({
      rules: Object.freeze(
        rows.map((r) => this.hydrateCommercialPricingRuleRow(r)),
      ),
      memory_file_path: memoryPath,
      memory_file_sha256: memorySha,
      memory_synced: memorySynced && rows.every((row) => row.memory_synced === 1),
    });
  }

  upsertCommercialRule(
    ownerActorId: string,
    input: UpsertCommercialRuleInput,
  ): {
    readonly rule: CommercialPricingRuleView;
    readonly overview: CommercialRulesListResponse;
  } {
    const owner = this.host.requireActorRowById(ownerActorId);
    if (owner.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human hosts can manage commercial pricing rules.",
      );
    }

    const validCategories = new Set<CommercialRuleCategory>([
      "payment_schedule",
      "min_price_floor",
      "delivery_duration",
      "revision_cap",
      "warranty_sla",
      "tax_invoice",
      "scope_exclusion",
      "handover_condition",
    ]);
    if (!validCategories.has(input.category)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid commercial rule category "${String(input.category)}".`,
      );
    }
    const title = sliceByCodePoints(
      redactSensitiveDiagnostics(input.title ?? "").trim(),
      120,
    );
    const clauseText = sliceByCodePoints(
      redactSensitiveDiagnostics(input.clause_text ?? "").trim(),
      1000,
    );
    if (title.length === 0 || clauseText.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Commercial rule requires non-empty "title" and "clause_text".',
      );
    }

    // Security invariant: `min_price_floor` is ALWAYS `internal_guardrail_only` so internal cost/price floors NEVER leak to client contracts!
    const visibility: CommercialRuleVisibility =
      input.category === "min_price_floor" ||
      input.visibility === "internal_guardrail_only"
        ? "internal_guardrail_only"
        : "client_contract_clause";
    const enabled = input.enabled !== false;
    if (input.category === "payment_schedule" && input.effect) {
      const explicitSplits =
        input.effect["payment_splits_pct"] ??
        input.effect["splits_pct"] ??
        input.effect["splits"];
      if (explicitSplits !== undefined) {
        if (
          !Array.isArray(explicitSplits) ||
          explicitSplits.length < 1 ||
          explicitSplits.length > 8
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "分阶段付款比例（payment_splits_pct）必须为 1–8 项的正整数数组且总和等于 100%。",
          );
        }
        const checkedNums = explicitSplits.map((v) =>
          typeof v === "number" && Number.isSafeInteger(v) ? v : Number.NaN,
        );
        const sum = checkedNums.reduce((a, b) => a + b, 0);
        if (
          checkedNums.some((n) => !Number.isSafeInteger(n) || n <= 0) ||
          sum !== 100
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "分阶段付款比例（payment_splits_pct）各项必须为正整数且总和等于 100%。",
          );
        }
      }
    }
    const normalizedEffect = parseCommercialRuleEffect(
      input.category,
      title,
      clauseText,
      input.effect,
    );
    if (
      input.category === "payment_schedule" &&
      !Array.isArray(normalizedEffect["payment_splits_pct"])
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "分阶段付款比例（payment_splits_pct）各项必须为正整数且总和等于 100%。",
      );
    }

    return this.host.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const requestedRuleId = (input.rule_id ?? "").trim();
      let ruleId = requestedRuleId;
      let existing: CommercialPricingRuleRow | undefined;
      if (ruleId.length > 0) {
        existing = this.db
          .prepare("SELECT * FROM commercial_pricing_rules WHERE rule_id = ?")
          .get(ruleId) as CommercialPricingRuleRow | undefined;
        if (existing && existing.owner_actor_id !== ownerActorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            "无权修改他人的商业红线规则。",
          );
        }
      }

      if (existing) {
        this.db
          .prepare(
            `UPDATE commercial_pricing_rules
             SET category = ?, title = ?, clause_text = ?, visibility = ?,
                 enabled = ?, effect_json = ?, source_task_id = ?, updated_at = ?
             WHERE rule_id = ?`,
          )
          .run(
            input.category,
            title,
            clauseText,
            visibility,
            enabled ? 1 : 0,
            JSON.stringify(normalizedEffect),
            input.source_task_id ?? existing.source_task_id ?? null,
            nowIso,
            ruleId,
          );
      } else {
        ruleId =
          ruleId.length > 0
            ? ruleId
            : `cpr_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        this.db
          .prepare(
            `INSERT INTO commercial_pricing_rules (
               rule_id, owner_actor_id, category, title, clause_text, visibility,
               enabled, effect_json, source_task_id, memory_synced, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(
            ruleId,
            ownerActorId,
            input.category,
            title,
            clauseText,
            visibility,
            enabled ? 1 : 0,
            JSON.stringify(normalizedEffect),
            input.source_task_id ?? null,
            nowIso,
            nowIso,
          );
      }

      this.memory.sync(ownerActorId);

      const savedRow = this.db
        .prepare("SELECT * FROM commercial_pricing_rules WHERE rule_id = ?")
        .get(ruleId) as unknown as CommercialPricingRuleRow;
      const rule = this.hydrateCommercialPricingRuleRow(savedRow);
      const overview = this.listCommercialRules(ownerActorId);
      return Object.freeze({ rule, overview });
    });
  }

  deleteCommercialRule(
    ownerActorId: string,
    ruleId: string,
  ): {
    readonly deleted: boolean;
    readonly overview: CommercialRulesListResponse;
  } {
    this.host.requireActorRowById(ownerActorId);
    return this.host.runInTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM commercial_pricing_rules WHERE rule_id = ?")
        .get(ruleId.trim()) as CommercialPricingRuleRow | undefined;
      if (!existing) {
        return Object.freeze({
          deleted: false,
          overview: this.listCommercialRules(ownerActorId),
        });
      }
      if (existing.owner_actor_id !== ownerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "无权删除他人的商业红线规则。",
        );
      }
      this.db
        .prepare("DELETE FROM commercial_pricing_rules WHERE rule_id = ?")
        .run(existing.rule_id);
      this.memory.sync(ownerActorId);
      return Object.freeze({
        deleted: true,
        overview: this.listCommercialRules(ownerActorId),
      });
    });
  }
}
