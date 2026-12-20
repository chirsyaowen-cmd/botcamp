import type { CommercialRuleCategory, CommercialRuleVisibility } from "../platform-store.js";
import { extractStructuredLeadBudget } from "../screening-engine.js";
import { sliceByCodePoints } from "./values.js";

export interface CommercialPricingRuleRow {
  readonly rule_id: string;
  readonly owner_actor_id: string;
  readonly category: CommercialRuleCategory;
  readonly title: string;
  readonly clause_text: string;
  readonly visibility: CommercialRuleVisibility;
  readonly enabled: number;
  readonly effect_json: string;
  readonly source_task_id: string | null;
  readonly memory_synced: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export function formatMinorCurrencyAmount(
  amountMinor: number,
  rawCurrency: string,
): string {
  const cur = (rawCurrency || "CNY").trim().toUpperCase();
  const sym =
    cur === "USD"
      ? "$"
      : cur === "EUR"
        ? "€"
        : cur === "GBP"
          ? "£"
          : "¥";
  const major = amountMinor / 100;
  if (amountMinor % 100 === 0) {
    return `${sym}${Math.round(major).toLocaleString("en-US")}`;
  }
  return `${sym}${major.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function parseCommercialRuleEffect(
  category: CommercialRuleCategory,
  title: string,
  clauseText: string,
  rawEffect?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const src = `${title} ${clauseText}`;
  const eff: Record<string, unknown> = { ...(rawEffect ?? {}) };

  if (category === "payment_schedule") {
    let splits: number[] | null = null;
    const rawSplits =
      eff["payment_splits_pct"] ?? eff["splits_pct"] ?? eff["splits"];
    // Always strip raw unvalidated split keys first so invalid inputs (e.g. `[80, 80]`) are NEVER retained!
    delete eff["payment_splits_pct"];
    delete eff["splits_pct"];
    delete eff["splits"];
    if (
      Array.isArray(rawSplits) &&
      rawSplits.length >= 1 &&
      rawSplits.length <= 8
    ) {
      const nums = rawSplits
        .map((v) =>
          typeof v === "number" && Number.isSafeInteger(v) ? v : Number.NaN,
        )
        .filter((n) => Number.isSafeInteger(n) && n > 0);
      const sum = nums.reduce((a, b) => a + b, 0);
      if (nums.length === rawSplits.length && sum === 100) {
        splits = nums;
      }
    }
    if (!splits) {
      const slashMatch =
        /(?<!\d)(\d{1,3})\s*[%％]?\s*[/／:：-]\s*(\d{1,3})\s*[%％]?(?:\s*[/／:：-]\s*(\d{1,3})\s*[%％]?)?(?:\s*[/／:：-]\s*(\d{1,3})\s*[%％]?)?(?!\d)/u.exec(
          src,
        );
      if (slashMatch) {
        const cand = [
          slashMatch[1],
          slashMatch[2],
          slashMatch[3],
          slashMatch[4],
        ]
          .filter((s): s is string => Boolean(s))
          .map((s) => Number.parseInt(s, 10))
          .filter((n) => Number.isFinite(n) && n > 0);
        if (cand.reduce((a, b) => a + b, 0) === 100) {
          splits = cand;
        }
      }
    }
    if (!splits) {
      const pctMatches = [...src.matchAll(/(\d{1,3})\s*[%％]/gu)]
        .map((m) => Number.parseInt(m[1] ?? "0", 10))
        .filter((n) => n > 0 && n <= 100);
      if (
        pctMatches.length >= 2 &&
        pctMatches.reduce((a, b) => a + b, 0) === 100
      ) {
        splits = pctMatches;
      } else if (
        pctMatches.length === 1 &&
        (pctMatches[0] ?? 0) > 0 &&
        (pctMatches[0] ?? 0) < 100
      ) {
        const first = pctMatches[0] ?? 50;
        const rem = 100 - first;
        if (/(?:三期|三阶段|中期)/u.test(src) && rem >= 20) {
          const mid = Math.round(rem * 0.6);
          splits = [first, mid, rem - mid];
        } else {
          splits = [first, rem];
        }
      } else if (pctMatches.length === 1 && pctMatches[0] === 100) {
        splits = [100];
      }
    }
    if (splits) {
      eff["payment_splits_pct"] = splits;
    }
  } else if (category === "min_price_floor") {
    if (
      typeof eff["min_price_minor"] !== "number" ||
      !Number.isFinite(eff["min_price_minor"]) ||
      (eff["min_price_minor"] as number) <= 0
    ) {
      const parsedBudget = extractStructuredLeadBudget(src);
      if (parsedBudget) {
        eff["min_price_minor"] = parsedBudget.amount_minor;
        eff["currency"] =
          typeof eff["currency"] === "string" && eff["currency"].trim()
            ? eff["currency"].trim().toUpperCase()
            : parsedBudget.currency;
      } else {
        const usdFloor =
          /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*([kKwW万])?|(\d+(?:,\d{3})*(?:\.\d+)?)\s*([kKwW万])?\s*(?:美元|\busd\b)/iu.exec(
            src,
          );
        const cnyFloor =
          /(?:¥|￥)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(万|[kKwW])?\s*(?:元|人民币|rmb|cny|块)?/iu.exec(
            src,
          );
        if (usdFloor) {
          const rawNum = Number.parseFloat(
            (usdFloor[1] ?? usdFloor[3] ?? "0").replace(/,/g, ""),
          );
          const unit = (usdFloor[2] ?? usdFloor[4] ?? "").toLowerCase();
          const mult =
            unit === "万" || unit === "w" ? 10_000 : unit === "k" ? 1_000 : 1;
          const minor = Math.round(rawNum * mult * 100);
          if (Number.isSafeInteger(minor) && minor > 0) {
            eff["min_price_minor"] = minor;
            eff["currency"] = "USD";
          }
        } else if (cnyFloor?.[1]) {
          const rawNum = Number.parseFloat(cnyFloor[1].replace(/,/g, ""));
          const unit = (cnyFloor[2] ?? "").toLowerCase();
          const mult =
            unit === "万" || unit === "w" ? 10_000 : unit === "k" ? 1_000 : 1;
          const minor = Math.round(rawNum * mult * 100);
          if (Number.isSafeInteger(minor) && minor > 0) {
            eff["min_price_minor"] = minor;
            eff["currency"] = "CNY";
          }
        }
      }
    } else if (typeof eff["currency"] !== "string" || !eff["currency"].trim()) {
      eff["currency"] = /(?:\$|美元|\busd\b)/iu.test(src) ? "USD" : "CNY";
    }
  } else if (category === "delivery_duration") {
    if (
      typeof eff["delivery_weeks"] !== "number" ||
      !Number.isFinite(eff["delivery_weeks"]) ||
      (eff["delivery_weeks"] as number) < 1
    ) {
      const wk = /(\d{1,3})\s*周/u.exec(src);
      const mo = /(\d{1,2})\s*个?月/u.exec(src);
      const dy = /(\d{1,3})\s*(?:个?工作日|天|日)/u.exec(src);
      if (wk?.[1]) {
        eff["delivery_weeks"] = Math.min(104, Math.max(1, Number.parseInt(wk[1], 10)));
      } else if (mo?.[1]) {
        eff["delivery_weeks"] = Math.min(104, Math.max(1, Number.parseInt(mo[1], 10) * 4));
      } else if (dy?.[1]) {
        eff["delivery_weeks"] = Math.min(
          104,
          Math.max(1, Math.round(Number.parseInt(dy[1], 10) / 7)),
        );
      }
    }
  } else if (category === "revision_cap") {
    if (
      typeof eff["max_free_revisions"] !== "number" ||
      !Number.isFinite(eff["max_free_revisions"]) ||
      (eff["max_free_revisions"] as number) < 0
    ) {
      if (/(?:不含免费(?:修改|改稿|修订)|零免费改稿|0\s*轮)/u.test(src)) {
        eff["max_free_revisions"] = 0;
      } else {
        const rev = /(\d{1,2})\s*(?:轮|次)/u.exec(src);
        if (rev?.[1]) {
          eff["max_free_revisions"] = Math.min(
            20,
            Math.max(0, Number.parseInt(rev[1], 10)),
          );
        }
      }
    }
  } else if (category === "warranty_sla") {
    if (
      typeof eff["warranty_days"] !== "number" ||
      !Number.isFinite(eff["warranty_days"]) ||
      (eff["warranty_days"] as number) < 0
    ) {
      const dy = /(\d{1,3})\s*(?:天|日)/u.exec(src);
      const wk = /(\d{1,2})\s*周/u.exec(src);
      const mo = /(\d{1,2})\s*个?月/u.exec(src);
      if (dy?.[1]) {
        eff["warranty_days"] = Math.min(365, Math.max(0, Number.parseInt(dy[1], 10)));
      } else if (wk?.[1]) {
        eff["warranty_days"] = Math.min(365, Math.max(0, Number.parseInt(wk[1], 10) * 7));
      } else if (mo?.[1]) {
        eff["warranty_days"] = Math.min(365, Math.max(0, Number.parseInt(mo[1], 10) * 30));
      }
    }
  } else if (category === "handover_condition") {
    if (
      eff["handover_policy"] !== "after_100pct_payment" &&
      eff["handover_policy"] !== "on_final_acceptance"
    ) {
      eff["handover_policy"] =
        /(?:100\s*%|全款|尾款结清|结清全款|付清全款|全额款项)/iu.test(src)
          ? "after_100pct_payment"
          : "on_final_acceptance";
    }
  } else if (category === "tax_invoice") {
    if (
      typeof eff["tax_policy_label"] !== "string" ||
      !(eff["tax_policy_label"] as string).trim()
    ) {
      eff["tax_policy_label"] = sliceByCodePoints(clauseText.trim() || title.trim(), 100);
    }
  }

  return Object.freeze(eff);
}

export function summarizeCommercialRuleEffectZh(
  category: CommercialRuleCategory,
  effect: Readonly<Record<string, unknown>>,
  clauseText: string,
): string {
  if (
    category === "payment_schedule" &&
    Array.isArray(effect["payment_splits_pct"])
  ) {
    return `分阶段付款 ${(effect["payment_splits_pct"] as number[]).map((n) => `${String(n)}%`).join(" / ")}`;
  }
  if (
    category === "min_price_floor" &&
    typeof effect["min_price_minor"] === "number"
  ) {
    const cur =
      typeof effect["currency"] === "string" ? effect["currency"] : "CNY";
    return `内部起接底价 ${formatMinorCurrencyAmount(effect["min_price_minor"], cur)}`;
  }
  if (
    category === "delivery_duration" &&
    typeof effect["delivery_weeks"] === "number"
  ) {
    return `标准交付周期 ${String(effect["delivery_weeks"])} 周`;
  }
  if (
    category === "revision_cap" &&
    typeof effect["max_free_revisions"] === "number"
  ) {
    return `含最多 ${String(effect["max_free_revisions"])} 轮免费修订`;
  }
  if (
    category === "warranty_sla" &&
    typeof effect["warranty_days"] === "number"
  ) {
    return `${String(effect["warranty_days"])} 天质保支持`;
  }
  if (category === "handover_condition") {
    return effect["handover_policy"] === "after_100pct_payment"
      ? "收到 100% 合同全款后移交源码/源文件"
      : "终验通过后移交正式成果";
  }
  if (
    category === "tax_invoice" &&
    typeof effect["tax_policy_label"] === "string"
  ) {
    return effect["tax_policy_label"];
  }
  return sliceByCodePoints(clauseText, 72);
}
