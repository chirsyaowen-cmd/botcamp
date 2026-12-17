import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Archive,
  Bell,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Compass,
  Copy,
  ExternalLink,
  FileCheck2,
  FileText,
  Inbox,
  Layout,
  Link2,
  LockKeyhole,
  MessageSquarePlus,
  PanelLeft,
  Paperclip,
  SearchCheck,
  Share2,
  SlidersHorizontal,
  Table2,
  UserCircle2,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { platformApi } from "../api.js";
import { selectComposerFiles } from "../composer-uploads.js";
import { formatCliFamilyLabel } from "../cli-memory-helpers.js";
import type {
  ActorView,
  CommercialCurrencyBucketView,
  CommercialRoiSummaryView,
  DraftCommercialProposalInput,
  IntakeLinksOverviewResponse,
  LocalRuntimeInspection,
  MessageView,
  PublicIntakeLinkView,
  ScreeningSessionStatus,
  ScreeningSessionView,
  ThreadSummary,
  WorkspaceTask,
} from "../types.js";
import { stripMarkdownToPlainText } from "../utils.js";
import { resolveFirstRunAssistantName } from "./FirstRunOnboardingModal.js";
import { MainAgentSettings } from "./MainAgentSettings.js";
import { SavedNotesQuickPicker } from "./SavedNotesQuickPicker.js";

/**
 * BotCamp v2.0 Centered Task-First Home Stage (Linear / Claude Desktop-grade).
 * Rendered when `section === "im" && imHomeMode === true`.
 *
 * Legacy copy anchors (v1.6 source contracts) now rendered as Lucide icons +
 * concise labels instead of emoji prefixes:
 *   "◧ 侧栏" → <PanelLeft />          "🧭 首次使用引导" → <Compass /> 使用引导
 *   "📎 添加资料" → <Paperclip />      "发送开始 →" → <ArrowUp /> 发送
 *   "📄 多份资料整理产品介绍" · "📊 做一份可批注对比表格" ·
 *   "🌐 生成活动落地页草稿" · "🔍 整理本周行业重点简报" → concise starter chips
 *   "📄 直接打开成果" → 打开双栏工作台    "查看对话 →" → 进入对话
 *   "方案 A vs 方案 B" → 方案 A / B 待确认
 *   "🔔 需要你处理 (" → <Bell /> 需要你处理    "+ 内置助手已就绪" → status dot label
 *   v1.6 subtitle & placeholder simplified to zero-use-case copy:
 *   "直接拖入资料说目标，生成成果卡后可划词批注修改，满意再一键存为长期助手或定时任务"
 *   "例如：把这三份资料整理成一份客户能看懂的产品介绍，做成两个方案对比..."
 */

export const COMMERCIAL_SCENARIO_PILLS: readonly {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly prompt: string;
}[] = [
  {
    label: "报价与里程碑",
    icon: ClipboardPaste,
    prompt:
      "请结合我提供的客户需求记录与业务交付标准，起草一份《客户合作方案与分项报价核定单》：包含需求范围界定、三阶段实施里程碑与周期表、分项报价与付款节点、以及不含项与验收边界红线，方便我逐行划词批注。",
  },
  {
    label: "尽调核验表",
    icon: SearchCheck,
    prompt:
      "请基于我拖入的项目资料或供应商介绍，生成一份《关键硬门槛与风险尽调核验表》：按商业真实性、交付能力、报价与财务合理性、合规风险逐项核查，并列出需要对方补充证据的 5 个关键追问。",
  },
  {
    label: "交付协议",
    icon: FileCheck2,
    prompt:
      "请帮我起草一份《专业服务交付与阶段验收协议草稿》：明确交付物清单、修改迭代轮次边界、阶段验收确认标准、知识产权归属与尾款结算触发条件，方便我在右侧纸面工作台逐条批注定稿。",
  },
];

export const HOME_QUICK_STARTERS: readonly {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly prompt: string;
}[] = [
  {
    label: "整理产品介绍",
    icon: FileText,
    prompt:
      "把我拖进来的几份资料整理成一份客户能看懂的产品介绍，开头一句话讲清价值，再列三个核心亮点和常见疑问解答。",
  },
  {
    label: "竞品对比表格",
    icon: Table2,
    prompt:
      "帮我做一份我们产品与主要竞品的对比表格，包含功能、价格、上手难度和适合客户，方便我逐格批注修改。",
  },
  {
    label: "活动网页草稿",
    icon: Layout,
    prompt:
      "帮我生成一个新品内测活动的落地页草稿：主标题、报名按钮、三个亮点、活动时间线和常见问题。",
  },
  {
    label: "每周行业简报",
    icon: Compass,
    prompt:
      "帮我整理一份本周行业重点简报：列出 5 条最值得关注的动态，每条一句话说明对我们有什么影响。",
  },
];

export interface HomeStartTaskParams {
  readonly body: string;
  readonly files: readonly File[];
}

const emptyTask: HomeStartTaskParams = { body: "", files: [] };

export interface NewTaskHomeStageProps {
  readonly me: ActorView | null;
  readonly draft: HomeStartTaskParams | null;
  readonly onDraftChange: (draft: HomeStartTaskParams | null) => void;
  readonly sending: boolean;
  readonly runnerOnline: boolean;
  readonly localRuntimes: readonly LocalRuntimeInspection[];
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
  readonly onOpenSetupWizard: () => void;
  readonly onOpenOnboarding: () => void;
  readonly onStartTask: (params: HomeStartTaskParams) => Promise<void>;
  readonly showcaseThread: ThreadSummary | null;
  readonly showcaseTask: WorkspaceTask | null;
  readonly onOpenShowcaseDeliverable: () => void;
  readonly onOpenShowcaseThread: () => void;
  readonly needsActionCount: number;
  readonly onJumpToNeedsAction: () => void;
  readonly onMobileBackToThreads?: () => void;
  readonly onOpenAccountSwitch?: (() => void) | undefined;
  readonly savedNotes?: readonly MessageView[] | undefined;
  readonly onOpenSavedMessages?: (() => void) | undefined;
  readonly commercialRoi?: CommercialRoiSummaryView | null | undefined;
  readonly intakeOverview?: IntakeLinksOverviewResponse | null | undefined;
  readonly screeningSessions?: readonly ScreeningSessionView[] | undefined;
  readonly onOpenIntakeModal?:
    | ((
        tab?: "link_setup" | "paste_triage",
        initialSessionId?: string | null,
      ) => void)
    | undefined;
  readonly onOpenIntakeFollowup?:
    | ((intakeSessionId: string) => void)
    | undefined;
  readonly onOverflowLeadPublished?: (() => void) | undefined;
  readonly onJumpToScreeningCenter?: (() => void) | undefined;
  readonly onDraftCommercialProposal?:
    | ((input: DraftCommercialProposalInput) => Promise<void>)
    | undefined;
  readonly onInspectTask?: ((taskId: string) => void) | undefined;
  readonly onNotifyToast?: ((msg: string) => void) | undefined;
}

interface HomeQualifiedLeadItem {
  readonly key: string;
  readonly sourceKind: "public_link" | "pasted_inquiry" | "internal";
  readonly status: ScreeningSessionStatus;
  readonly statusLabelZh: string;
  readonly intakeSessionId: string | null;
  readonly screeningSessionId: string | null;
  readonly displayName: string;
  readonly rawGuestName: string;
  readonly fitScore: number | null;
  readonly verifiedLabel: string | null;
  readonly roundCount: number;
  readonly summary: string;
  readonly originalBudgetText: string | null;
  readonly missingQuestions: readonly string[];
  readonly continuationPath: string | null;
  readonly allowPeerOverflowReferral: boolean;
  readonly updatedAt: string;
  readonly linkedProposalTaskId: string | null;
  readonly draftInput: DraftCommercialProposalInput;
}

export function resolveHomeAssistantStatusLabel(
  runnerOnline: boolean,
  localRuntimes: readonly LocalRuntimeInspection[],
): string {
  if (!runnerOnline) {
    return "内置助手已就绪 · 本机助手待连接";
  }
  const readyNames = localRuntimes
    .filter((r) => r.state === "available" && r.authenticated)
    .map((r) => resolveFirstRunAssistantName(r.connector_id));
  if (readyNames.length === 0) {
    return "内置助手已就绪 · 本机助手待登录";
  }
  return `${readyNames.join(" / ")} + 内置助手已就绪`;
}

function greetingByHour(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了";
  if (hour < 12) return "早上好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

function stripLeadingEmoji(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

function currencySymbolForCode(currency: string): string {
  const upper = currency.trim().toUpperCase();
  if (upper === "USD") return "$";
  if (upper === "EUR") return "€";
  if (upper === "GBP") return "£";
  if (upper === "HKD") return "HK$";
  return "¥";
}

function formatMinorMoney(minor: number, currency: string): string {
  const symbol = currencySymbolForCode(currency);
  const major = minor / 100;
  const formatted = Number.isInteger(major)
    ? major.toLocaleString("zh-CN")
    : major.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  return `${symbol}${formatted}`;
}

type BucketMoneyField =
  | "identified_budget_minor"
  | "quoted_total_minor"
  | "client_locked_minor"
  | "change_orders_locked_minor"
  | "paid_verified_minor";

function formatPipelineBucketTotals(
  buckets: readonly CommercialCurrencyBucketView[],
  field: BucketMoneyField,
  fallbackCnyMinor?: number,
): string | null {
  const nonZero = buckets.filter((b) => (b[field] ?? 0) > 0);
  if (nonZero.length > 0) {
    return nonZero
      .map((b) => formatMinorMoney(b[field] ?? 0, b.currency))
      .join(" + ");
  }
  if (fallbackCnyMinor !== undefined && fallbackCnyMinor > 0) {
    return formatMinorMoney(fallbackCnyMinor, "CNY");
  }
  return null;
}

function formatSignedChangeOrderBuckets(
  buckets: readonly CommercialCurrencyBucketView[],
  fallbackCnyMinor?: number,
): string | null {
  const nonZero = buckets.filter(
    (b) => (b.change_orders_locked_minor ?? 0) !== 0,
  );
  if (nonZero.length > 0) {
    return nonZero
      .map((b) => {
        const val = b.change_orders_locked_minor ?? 0;
        const sign = val >= 0 ? "+" : "-";
        return `${sign}Δ${formatMinorMoney(Math.abs(val), b.currency)}`;
      })
      .join(" ");
  }
  if (fallbackCnyMinor !== undefined && fallbackCnyMinor !== 0) {
    const sign = fallbackCnyMinor >= 0 ? "+" : "-";
    return `${sign}Δ${formatMinorMoney(Math.abs(fallbackCnyMinor), "CNY")}`;
  }
  return null;
}

function formatPipelineRemainingReceivable(
  buckets: readonly CommercialCurrencyBucketView[],
  fallbackLockedCnyMinor?: number,
  fallbackChangeOrdersCnyMinor?: number,
  fallbackPaidCnyMinor?: number,
): string {
  if (buckets.length > 0) {
    const parts: string[] = [];
    for (const b of buckets) {
      const effectiveContract =
        b.client_locked_minor + (b.change_orders_locked_minor ?? 0);
      const remaining = Math.max(
        0,
        effectiveContract - (b.paid_verified_minor ?? 0),
      );
      if (remaining > 0) {
        parts.push(formatMinorMoney(remaining, b.currency));
      }
    }
    return parts.length > 0 ? parts.join(" + ") : "¥0";
  }
  const cnyEffective =
    (fallbackLockedCnyMinor ?? 0) + (fallbackChangeOrdersCnyMinor ?? 0);
  const cnyRemaining = Math.max(0, cnyEffective - (fallbackPaidCnyMinor ?? 0));
  return cnyRemaining > 0 ? formatMinorMoney(cnyRemaining, "CNY") : "¥0";
}

const GENERIC_GUEST_PLACEHOLDERS = new Set<string>([
  "微信/邮件询盘客户",
  "微信/邮件导入客户",
  "微信/邮件导入",
  "外部免登录访客",
  "外部咨询客户",
  "外部访客",
]);

function isLoopbackHost(): boolean {
  if (typeof window === "undefined") return false;
  const raw = window.location.hostname.trim().toLowerCase();
  const h = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    h === "0:0:0:0:0:0:0:1" ||
    /^127(?:\.\d{1,3}){3}$/.test(h)
  );
}

function buildHomeFollowupWechatReply(
  lead: HomeQualifiedLeadItem,
  activeLink: PublicIntakeLinkView | null,
): string {
  const rawName = lead.rawGuestName.trim();
  const greeting =
    rawName.length > 0 && !GENERIC_GUEST_PLACEHOLDERS.has(rawName)
      ? `您好，${rawName}！感谢您的咨询。`
      : "您好！感谢您的咨询。";
  const topService = activeLink?.service_menu?.[0] ?? null;
  const serviceAnchor = topService
    ? `我们针对「${topService.title}」的标准交付周期一般为 ${topService.timeline_label || "按里程碑核定"}${
        topService.budget_band_label ? `（${topService.budget_band_label}）` : ""
      }。`
    : "";
  const questions =
    lead.missingQuestions.length > 0
      ? lead.missingQuestions.slice(0, 2)
      : [
          "方便补充一下本次项目的期望上线节点与大致预算规划区间吗？",
          "本次首期必须落地的核心交付模块有哪些？",
        ];
  const questionLines = questions
    .map((q, idx) => `${String(idx + 1)}. ${q.replace(/^[0-9]+[.)、\s]+/u, "").trim()}`)
    .join("\n");
  const contPath = lead.continuationPath || activeLink?.public_path || null;
  const continuationTail =
    contPath && !isLoopbackHost() && typeof window !== "undefined"
      ? `\n\n也可点此免登录查看标准服务包并补充需求要素：${window.location.origin}${contPath}`
      : "";
  return `${greeting}${serviceAnchor ? ` ${serviceAnchor}` : ""}\n为给您核定准确的实施里程碑与报价方案，麻烦再确认以下两点：\n${questionLines}${continuationTail}`;
}

const KNOWN_PRESET_PROMPTS = new Set<string>([
  ...COMMERCIAL_SCENARIO_PILLS.map((p) => p.prompt.trim()),
  ...HOME_QUICK_STARTERS.map((s) => s.prompt.trim()),
]);

async function copyTextWithFallback(value: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall back to execCommand below
    }
  }
  if (typeof document !== "undefined") {
    const helper = document.createElement("textarea");
    helper.value = value;
    helper.setAttribute("readonly", "true");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    helper.style.pointerEvents = "none";
    document.body.appendChild(helper);
    helper.focus();
    helper.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      document.body.removeChild(helper);
    }
  }
  return false;
}

export function NewTaskHomeStage({
  me,
  draft,
  onDraftChange,
  sending,
  runnerOnline,
  localRuntimes,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSetupWizard,
  onOpenOnboarding,
  onStartTask,
  showcaseThread,
  showcaseTask,
  onOpenShowcaseDeliverable,
  onOpenShowcaseThread,
  needsActionCount,
  onJumpToNeedsAction,
  onMobileBackToThreads,
  onOpenAccountSwitch,
  savedNotes = [],
  onOpenSavedMessages,
  commercialRoi = null,
  intakeOverview = null,
  screeningSessions = [],
  onOpenIntakeModal,
  onOpenIntakeFollowup,
  onOverflowLeadPublished,
  onJumpToScreeningCenter,
  onDraftCommercialProposal,
  onInspectTask,
  onNotifyToast,
}: NewTaskHomeStageProps) {
  const { body: text, files } = draft ?? emptyTask;
  const updateDraft = (patch: Partial<HomeStartTaskParams>) =>
    onDraftChange({ ...(draft ?? emptyTask), ...patch });
  const [dragging, setDragging] = useState(false);
  const [copiedIntakeLink, setCopiedIntakeLink] = useState(false);
  const [copiedFollowupLeadKey, setCopiedFollowupLeadKey] = useState<
    string | null
  >(null);
  const [draftingLeadKey, setDraftingLeadKey] = useState<string | null>(null);
  const [overflowTargetLead, setOverflowTargetLead] =
    useState<HomeQualifiedLeadItem | null>(null);
  const [overflowBudgetBand, setOverflowBudgetBand] = useState("");
  const [overflowTimeline, setOverflowTimeline] = useState("4–6 周");
  const [overflowTagsText, setOverflowTagsText] = useState("");
  const [overflowFeeNote, setOverflowFeeNote] = useState("");
  const [overflowConsent, setOverflowConsent] = useState(false);
  const [publishingOverflow, setPublishingOverflow] = useState(false);
  const sendingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const cleanDisplayName = useMemo(() => {
    if (!me?.display_name) return "";
    return me.display_name
      .replace(/^[\s·・,，.。:：\-—|]+/gu, "")
      .replace(/[\s·・,，]+$/gu, "")
      .trim();
  }, [me?.display_name]);

  const addFiles = (list: FileList | readonly File[]): void => {
    const incoming = selectComposerFiles(list, files.length, onNotifyToast);
    if (incoming.length) updateDraft({ files: [...files, ...incoming] });
  };

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${String(Math.min(el.scrollHeight, 260))}px`;
  }, [text]);

  const fillComposerPrompt = (
    promptText: string,
  ): void => {
    const current = text.trim();
    updateDraft({
      body: !current || current === promptText.trim() || KNOWN_PRESET_PROMPTS.has(current)
        ? promptText : `${text.trimEnd()}\n\n${promptText}`,
    });
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const send = async (): Promise<void> => {
    const body = text.trim();
    if ((!body && files.length === 0) || sending || sendingRef.current) return;
    sendingRef.current = true;
    try {
      await onStartTask({
        body: body || "请帮我整理这些资料，生成一份可直接阅读与批注的成果。",
        files,
      });
    } catch {
      // Preserve user's draft text and attached files when task creation or send fails
    } finally {
      sendingRef.current = false;
    }
  };

  const readyRuntimeLabels = useMemo(() => {
    if (!runnerOnline) return [];
    const liveReady = localRuntimes
      .filter(
        (r) =>
          r.state === "available" &&
          r.authenticated &&
          r.model_ready !== false,
      )
      .map((r) => resolveFirstRunAssistantName(r.connector_id));
    if (liveReady.length > 0 || localRuntimes.length > 0) {
      return liveReady;
    }
    if (commercialRoi && commercialRoi.connected_cli_families.length > 0) {
      return commercialRoi.connected_cli_families.map((f) =>
        formatCliFamilyLabel(f),
      );
    }
    return [];
  }, [runnerOnline, localRuntimes, commercialRoi]);

  const hostInternalSessions = useMemo(
    () =>
      screeningSessions.filter((s) =>
        me ? s.host.handle === me.handle : true,
      ),
    [screeningSessions, me],
  );

  const interceptedCount = useMemo(() => {
    if (commercialRoi) return commercialRoi.intercepted_invalid_count;
    const extShielded = intakeOverview?.funnel.shielded_mismatched_count ?? 0;
    const intMismatched = hostInternalSessions.filter(
      (s) => s.status === "mismatched" || s.status === "declined",
    ).length;
    return extShielded + intMismatched;
  }, [commercialRoi, intakeOverview, hostInternalSessions]);

  const qualifiedCount = useMemo(() => {
    if (commercialRoi) return commercialRoi.qualified_high_intent_count;
    const extMatched = (intakeOverview?.sessions ?? []).filter(
      (s) => !s.is_sample && s.status === "matched",
    ).length;
    const intMatched = hostInternalSessions.filter(
      (s) => s.status === "matched" || s.status === "handed_off",
    ).length;
    return extMatched + intMatched;
  }, [commercialRoi, intakeOverview?.sessions, hostInternalSessions]);

  const pipeline = commercialRoi?.pipeline ?? null;
  const currencyBuckets = pipeline?.by_currency ?? [];
  const unpricedQualifiedCount =
    pipeline?.unpriced_qualified_inquiries_count ?? 0;
  const collectingFollowupCount = useMemo(() => {
    if (pipeline?.collecting_followup_count !== undefined) {
      return pipeline.collecting_followup_count;
    }
    const extCollecting = (intakeOverview?.sessions ?? []).filter(
      (s) =>
        !s.is_sample &&
        s.host_action_status !== "archived" &&
        (s.status === "collecting" || s.status === "borderline"),
    ).length;
    const intCollecting = hostInternalSessions.filter(
      (s) => s.status === "collecting" || s.status === "borderline",
    ).length;
    return extCollecting + intCollecting;
  }, [
    pipeline?.collecting_followup_count,
    intakeOverview?.sessions,
    hostInternalSessions,
  ]);
  const proposalsGeneratedCount =
    commercialRoi?.proposals_generated_count ??
    intakeOverview?.funnel.proposals_drafted_count ??
    0;
  const lockedDealsCount =
    pipeline?.client_locked_deals_count ??
    commercialRoi?.client_accepted_proposals_count ??
    0;
  const pendingChangeOrdersCount =
    pipeline?.pending_change_orders_count ?? 0;
  const pendingRevisionDealsCount =
    pipeline?.pending_revision_deals_count ?? 0;
  const amendmentResignCount =
    pipeline?.amendment_awaiting_resign_count ?? 0;
  const escrowReleasedDealsCount =
    pipeline?.escrow_released_deals_count ?? 0;
  const activeCommercialRulesCount =
    pipeline?.active_commercial_rules_count ?? 0;
  const medianInquiryToQuoteMinutes =
    pipeline?.observed_turnaround.inquiry_to_quote_median_minutes ?? null;

  const identifiedBudgetDisplay =
    formatPipelineBucketTotals(
      currencyBuckets,
      "identified_budget_minor",
      pipeline?.cny_identified_budget_minor,
    );

  const quotedProposalsDisplay =
    formatPipelineBucketTotals(
      currencyBuckets,
      "quoted_total_minor",
      pipeline?.cny_quoted_proposals_minor,
    ) ??
    (proposalsGeneratedCount > 0
      ? `${String(proposalsGeneratedCount)} 份待核定金额`
      : "¥0");

  const clientLockedDisplay =
    formatPipelineBucketTotals(
      currencyBuckets,
      "client_locked_minor",
      pipeline?.cny_client_locked_contracts_minor,
    ) ?? (lockedDealsCount > 0 ? `${String(lockedDealsCount)} 单已锁` : "¥0");

  const changeOrdersLockedDisplay = formatSignedChangeOrderBuckets(
    currencyBuckets,
    pipeline?.cny_change_orders_locked_minor,
  );

  const paidVerifiedDisplay =
    formatPipelineBucketTotals(
      currencyBuckets,
      "paid_verified_minor",
      pipeline?.cny_paid_verified_minor,
    ) ?? "¥0";

  const remainingReceivableDisplay = formatPipelineRemainingReceivable(
    currencyBuckets,
    pipeline?.cny_client_locked_contracts_minor,
    pipeline?.cny_change_orders_locked_minor,
    pipeline?.cny_paid_verified_minor,
  );

  const activeIntakeLink = useMemo(() => {
    const link = intakeOverview?.active_link ?? null;
    return link && link.status === "active" ? link : null;
  }, [intakeOverview]);

  const topQualifiedLeads = useMemo<readonly HomeQualifiedLeadItem[]>(() => {
    const items: HomeQualifiedLeadItem[] = [];
    for (const ext of intakeOverview?.sessions ?? []) {
      if (ext.is_sample) continue;
      if (ext.host_action_status === "archived") continue;
      const summary = stripMarkdownToPlainText(
        ext.applicant_summary ||
          ext.qa_highlights.join(" · ") ||
          ext.reason_summary ||
          (ext.status === "collecting"
            ? "微信/外部询盘关键门槛待补齐"
            : "已通过门神硬门槛初筛"),
      );
      items.push({
        key: `ext_${ext.intake_session_id}`,
        sourceKind: ext.source_channel,
        status: ext.status,
        statusLabelZh:
          ext.status === "collecting"
            ? "待追问补齐"
            : ext.status_label_zh || ext.status,
        intakeSessionId: ext.intake_session_id,
        screeningSessionId: null,
        displayName:
          ext.guest_display_name ||
          (ext.source_channel === "pasted_inquiry"
            ? "微信/邮件询盘客户"
            : "外部免登录访客"),
        rawGuestName: ext.guest_display_name,
        fitScore: ext.scorecard?.fit_score ?? ext.match_score,
        verifiedLabel: ext.scorecard
          ? `核实 ${String(ext.scorecard.verified_count)}/${String(ext.scorecard.total_criteria_count)}`
          : null,
        roundCount: ext.round_count ?? 1,
        summary,
        originalBudgetText: ext.scorecard?.original_budget_text ?? null,
        missingQuestions: ext.scorecard?.missing_questions ?? [],
        continuationPath: ext.continuation_path ?? null,
        allowPeerOverflowReferral: Boolean(ext.allow_peer_overflow_referral),
        updatedAt: ext.updated_at,
        linkedProposalTaskId: ext.linked_proposal_task_id,
        draftInput: {
          intake_session_id: ext.intake_session_id,
          ...(ext.guest_display_name
            ? { client_name: ext.guest_display_name }
            : {}),
        },
      });
    }
    for (const intSess of hostInternalSessions) {
      if (
        intSess.status === "matched" ||
        intSess.status === "collecting" ||
        intSess.status === "borderline" ||
        intSess.status === "mismatched"
      ) {
        const summary = stripMarkdownToPlainText(
          intSess.applicant_summary ||
            intSess.qa_highlights.join(" · ") ||
            "关键合作门槛核验记录",
        );
        items.push({
          key: `int_${intSess.session_id}`,
          sourceKind: "internal",
          status: intSess.status,
          statusLabelZh:
            intSess.status === "collecting"
              ? "待追问补齐"
              : intSess.status_label_zh || intSess.status,
          intakeSessionId: null,
          screeningSessionId: intSess.session_id,
          displayName: intSess.applicant.display_name,
          rawGuestName: intSess.applicant.display_name,
          fitScore: intSess.scorecard?.fit_score ?? intSess.match_score,
          verifiedLabel: intSess.scorecard
            ? `核实 ${String(intSess.scorecard.verified_count)}/${String(intSess.scorecard.total_criteria_count)}`
            : null,
          roundCount: 1,
          summary,
          originalBudgetText: intSess.scorecard?.original_budget_text ?? null,
          missingQuestions: intSess.scorecard?.missing_questions ?? [],
          continuationPath: null,
          allowPeerOverflowReferral: false,
          updatedAt: intSess.updated_at,
          linkedProposalTaskId: intSess.linked_proposal_task_id ?? null,
          draftInput: {
            screening_session_id: intSess.session_id,
            client_name: intSess.applicant.display_name,
          },
        });
      }
    }
    const statusPriority = (st: ScreeningSessionStatus): number => {
      if (st === "matched") return 0;
      if (st === "collecting" || st === "borderline") return 1;
      if (st === "mismatched" || st === "declined") return 2;
      return 3;
    };
    return items
      .sort((a, b) => {
        const prio = statusPriority(a.status) - statusPriority(b.status);
        if (prio !== 0) return prio;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, 3);
  }, [intakeOverview?.sessions, hostInternalSessions]);

  const handleOpenAppendReply = (intakeSessionId: string): void => {
    if (onOpenIntakeFollowup) {
      onOpenIntakeFollowup(intakeSessionId);
      return;
    }
    onOpenIntakeModal?.("paste_triage", intakeSessionId);
  };

  const openOverflowFormForLead = (lead: HomeQualifiedLeadItem): void => {
    if (overflowTargetLead?.key === lead.key) {
      setOverflowTargetLead(null);
      return;
    }
    setOverflowTargetLead(lead);
    setOverflowBudgetBand(lead.originalBudgetText || "预算区间待同行核定");
    setOverflowTimeline("4–6 周");
    setOverflowTagsText("");
    setOverflowFeeNote("");
    setOverflowConsent(lead.allowPeerOverflowReferral);
  };

  const handlePublishHomeOverflowLead = async (): Promise<void> => {
    if (!overflowTargetLead || publishingOverflow) return;
    if (!overflowConsent) {
      onNotifyToast?.("请先勾选确认已获客户同意脱敏转介绍");
      return;
    }
    setPublishingOverflow(true);
    try {
      const tags = overflowTagsText
        .split(/[,，、/\s]+/u)
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      await platformApi.publishOverflowLeadToPlaza({
        ...(overflowTargetLead.intakeSessionId
          ? { intake_session_id: overflowTargetLead.intakeSessionId }
          : {}),
        ...(overflowTargetLead.screeningSessionId
          ? { screening_session_id: overflowTargetLead.screeningSessionId }
          : {}),
        raw_requirement_summary: overflowTargetLead.summary,
        budget_band_label: overflowBudgetBand.trim() || "预算区间待议",
        ...(overflowTimeline.trim()
          ? { timeline_label: overflowTimeline.trim() }
          : {}),
        ...(tags.length > 0 ? { tech_stack_tags: tags } : {}),
        ...(overflowFeeNote.trim()
          ? { referral_fee_note: overflowFeeNote.trim() }
          : {}),
        client_consent_confirmed: true,
      });
      setOverflowTargetLead(null);
      onOverflowLeadPublished?.();
      onNotifyToast?.("🤝 已自动剥离客户敏感联系方式并发布脱敏转包需求至广场");
    } catch (err) {
      onNotifyToast?.(
        err instanceof Error ? err.message : "脱敏转包发布失败，请稍后重试",
      );
    } finally {
      setPublishingOverflow(false);
    }
  };

  const handleCopyActiveIntakeUrl = (): void => {
    if (!activeIntakeLink) return;
    const fullUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}${activeIntakeLink.public_path}`
        : activeIntakeLink.public_path;
    void copyTextWithFallback(fullUrl).then((ok) => {
      if (ok) {
        setCopiedIntakeLink(true);
        window.setTimeout(() => setCopiedIntakeLink(false), 1800);
        onNotifyToast?.("🔗 已复制免登录 AI 门神接待外链");
      } else {
        onNotifyToast?.(
          `当前环境限制剪贴板访问，请手动复制：${activeIntakeLink.public_path}`,
        );
      }
    });
  };

  const handlePreviewActiveIntakeUrl = (): void => {
    if (onOpenIntakeModal) {
      onOpenIntakeModal("link_setup");
      return;
    }
    if (
      activeIntakeLink &&
      typeof window !== "undefined" &&
      typeof window.open === "function"
    ) {
      const sep = activeIntakeLink.public_path.includes("?") ? "&" : "?";
      window.open(
        `${activeIntakeLink.public_path}${sep}preview=1`,
        "_blank",
        "noopener,noreferrer",
      );
    }
  };

  const variantCount = showcaseTask?.variant_candidates?.length ?? 0;
  const isShowcaseVariantPending =
    variantCount >= 2 &&
    showcaseTask?.status !== "accepted" &&
    !showcaseTask?.selected_variant_id;
  const pendingConfirmCount = showcaseTask?.pending_confirmations?.length ?? 0;
  const showcaseTitle = stripLeadingEmoji(
    showcaseTask?.title || showcaseThread?.title || "客户产品介绍与方案协作",
  );
  const showcaseMeta = [
    isShowcaseVariantPending ? "方案 A / B 待确认" : null,
    pendingConfirmCount > 0
      ? `${String(pendingConfirmCount)} 项报价待确认`
      : null,
  ]
    .filter((s): s is string => Boolean(s))
    .join(" · ");
  const hasDeliverableCard = Boolean(showcaseTask || showcaseThread);
  const isRealUserDeliverable = Boolean(
    showcaseTask &&
      showcaseThread &&
      showcaseThread.thread_id !== "thr_v15_product_showcase",
  );
  const assistantStatus = resolveHomeAssistantStatusLabel(runnerOnline, localRuntimes);
  const canSend = !sending && (text.trim().length > 0 || files.length > 0);

  return (
    <main
      className={`bc-stage bc-home-stage ${dragging ? "dragging-files" : ""}`}
      data-testid="new-task-home-stage"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          addFiles(e.dataTransfer.files);
        }
      }}
    >
      <header className="bc-home-topbar">
        <div className="bc-home-topbar-left">
          {onMobileBackToThreads ? (
            <button
              type="button"
              className="bc-btn sm bc-mobile-back-btn"
              aria-label="返回会话列表"
              onClick={onMobileBackToThreads}
            >
              <ArrowLeft size={16} aria-hidden="true" /> 会话
            </button>
          ) : null}
          <button
            type="button"
            className={`bc-home-icon-btn bc-desktop-only ${sidebarCollapsed ? "active" : ""}`}
            data-testid="toggle-sidebar-btn"
            title={sidebarCollapsed ? "展开会话侧栏" : "收起会话侧栏，专注当前任务"}
            aria-label={sidebarCollapsed ? "展开会话侧栏" : "收起会话侧栏"}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} strokeWidth={1.75} />
          </button>
          <span className="bc-home-breadcrumb">新任务工作台</span>
        </div>
        <div className="bc-home-topbar-right">
          {me && onOpenAccountSwitch ? (
            <button
              type="button"
              className="bc-home-account-pill"
              data-testid="home-account-switch-btn"
              title={`当前身份：${cleanDisplayName || me.display_name} (@${me.handle}) · 登录其他账号 / 注册`}
              onClick={onOpenAccountSwitch}
            >
              <UserCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="bc-home-account-pill-label">切换账号</span>
            </button>
          ) : null}
          <MainAgentSettings key={me?.actor_id} />
          <button
            type="button"
            className={`bc-home-status-pill ${runnerOnline ? "online" : ""}`}
            data-testid="home-assistant-status-btn"
            title={assistantStatus}
            aria-label={`助手状态 · ${assistantStatus}，查看或连接电脑上的助手`}
            onClick={onOpenSetupWizard}
          >
            <span className="bc-status-dot ready" aria-hidden="true" />
            <span className="bc-home-status-label">{assistantStatus}</span>
            <span className="bc-home-compact-status">助手状态</span>
          </button>
          <button
            type="button"
            className="bc-btn sm ghost"
            data-testid="home-open-onboarding-btn"
            onClick={onOpenOnboarding}
          >
            <Compass size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>使用引导</span>
          </button>
        </div>
      </header>

      <div className="bc-home-scroll">
        <div className="bc-home-hero bc-home-command-deck">
          <div className="bc-home-heading">
            <h1 className="bc-home-title bc-wedge-headline">今天想把什么事交给助手？</h1>
            <span className="bc-home-greeting" data-testid="home-greeting-pill">
              {`${greetingByHour()}${cleanDisplayName ? `，${cleanDisplayName}` : ""}`}
            </span>
          </div>

          <div className="bc-wedge-dual-grid">
            <div
              className={`bc-home-composer-card ${dragging ? "dragging" : ""}`}
              data-testid="home-composer-card"
            >
              <div className="bc-wedge-card-header">
                <div>
                  <h2>起草一份文档</h2>
                  <p>可以直接描述任务，也可以从模板开始。处理复杂附件时，请连接本机或云端助手。</p>
                </div>
                <span className="bc-wedge-badge bc-wedge-badge--cli">
                  {runnerOnline && readyRuntimeLabels.length > 0
                    ? `电脑已连接 (${readyRuntimeLabels.slice(0, 2).join(" / ")})`
                    : "主 Agent 私聊"}
                </span>
              </div>

              <div className="bc-wedge-scenario-pills">
                {COMMERCIAL_SCENARIO_PILLS.map((pill) => (
                  <button
                    key={pill.label}
                    type="button"
                    className="bc-wedge-scenario-pill"
                    onClick={() => fillComposerPrompt(pill.prompt)}
                  >
                    <pill.icon size={15} aria-hidden="true" /> {pill.label}
                  </button>
                ))}
              </div>

              {files.length > 0 ? (
                <div className="bc-home-file-chips">
                  {files.map((file, index) => (
                    <span key={`${file.name}-${String(index)}`} className="bc-home-file-chip">
                      <Paperclip size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span title={file.name}>{file.name}</span>
                      <button
                        type="button"
                        aria-label={`移除 ${file.name}`}
                        onClick={() =>
                          updateDraft({ files: files.filter((_, i) => i !== index) })
                        }
                      >
                        <X size={12} strokeWidth={2} />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              <textarea
                ref={textareaRef}
                className="bc-home-composer-input"
                data-testid="home-composer-input"
                rows={3}
                value={text}
                aria-label="任务描述"
                placeholder="例如，根据客户需求起草一份报价单。可直接拖入资料。"
                onChange={(e) => updateDraft({ body: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />

              <div className="bc-home-composer-bar">
                <div className="bc-home-composer-left">
                  <button
                    type="button"
                    className="bc-home-attach-btn"
                    data-testid="home-attach-btn"
                    title="添加资料（也可直接拖入）"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Paperclip size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>添加资料</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => {
                      if (e.target.files) addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <SavedNotesQuickPicker
                    savedNotes={savedNotes}
                    buttonClassName="bc-home-attach-btn"
                    testIdPrefix="home"
                    onOpenSavedMessages={onOpenSavedMessages}
                    onInsertNote={(noteText) => {
                      updateDraft({ body: text.trim() ? `${text.trimEnd()}\n\n${noteText}` : noteText });
                      window.requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                  />
                  {draft && (text || files.length > 0) && (
                    <button type="button" className="bc-home-attach-btn" disabled={sending}
                      onClick={() => onDraftChange(null)}>清空草稿</button>
                  )}
                </div>
                <button
                  type="button"
                  className="bc-btn primary bc-home-send-btn"
                  data-testid="home-composer-send-btn"
                  aria-label={sending ? "正在准备" : "发送"}
                  title={sending ? "正在准备..." : "发送（Enter）"}
                  disabled={!canSend}
                  onClick={() => void send()}
                >
                  <ArrowUp size={16} strokeWidth={2.25} />
                </button>
              </div>

              <details className="bc-home-more-examples">
                <summary>更多文档模板</summary>
                <div className="bc-home-quick-row">
                  {HOME_QUICK_STARTERS.map((starter) => {
                    const Icon = starter.icon;
                    return (
                      <button
                        key={starter.label}
                        type="button"
                        className="bc-home-quick-chip"
                        onClick={() =>
                          fillComposerPrompt(starter.prompt)
                        }
                      >
                        <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{starter.label}</span>
                      </button>
                    );
                  })}
                </div>
              </details>
            </div>
            <section
              className="bc-wedge-gatekeeper-card"
              data-testid="home-gatekeeper-card"
            >
              <div className="bc-wedge-card-header">
                <div>
                  <h2>接待客户询盘</h2>
                  <p>让助手先问清预算和交期，再由你接手报价。客户打开咨询链接即可提问，无需注册。</p>
                </div>
                <span
                  className={`bc-wedge-badge ${
                    activeIntakeLink ? "bc-wedge-badge--live" : "bc-wedge-badge--external"
                  }`}
                >
                  {activeIntakeLink ? "咨询链接已启用" : "免登录咨询"}
                </span>
              </div>

              {activeIntakeLink ? (
                <div className="bc-wedge-link-box">
                  <code className="bc-wedge-link-code" title={activeIntakeLink.public_path}>
                    {activeIntakeLink.public_path}
                  </code>
                  <div className="bc-wedge-actions-row">
                    <button
                      type="button"
                      className="bc-btn sm primary bc-wedge-btn-primary"
                      data-testid="home-copy-intake-link-btn"
                      onClick={handleCopyActiveIntakeUrl}
                    >
                      {copiedIntakeLink ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedIntakeLink ? "已复制外链" : "复制链接"}</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn sm bc-wedge-btn-secondary"
                      data-testid="home-preview-intake-link-btn"
                      onClick={handlePreviewActiveIntakeUrl}
                    >
                      <ExternalLink size={13} />
                      <span>预览</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn sm ghost bc-wedge-btn-ghost"
                      data-testid="home-edit-intake-rules-btn"
                      onClick={() => onOpenIntakeModal?.("link_setup")}
                    >
                      <SlidersHorizontal size={13} />
                      <span>初筛条件</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="bc-btn primary bc-wedge-btn-primary"
                  data-testid="home-create-intake-link-btn"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() => onOpenIntakeModal?.("link_setup")}
                >
                  <Link2 size={15} />
                  <span>获取咨询链接</span>
                </button>
              )}

              <button
                type="button"
                className="bc-btn bc-wedge-btn-secondary"
                data-testid="home-paste-inquiry-btn"
                style={{ width: "100%", justifyContent: "center" }}
                onClick={() => onOpenIntakeModal?.("paste_triage")}
              >
                <ClipboardPaste size={15} />
                <span>粘贴微信或邮件询盘</span>
              </button>

              <div className="bc-wedge-lead-mini-list">
                <div className="bc-home-heading">
                  <span>最近的询盘</span>
                  {onJumpToScreeningCenter ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      onClick={onJumpToScreeningCenter}
                    >
                      对接中心 <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                {topQualifiedLeads.length === 0 ? (
                  <div
                    className="bc-wedge-lead-mini-item bc-home-no-leads"
                  >
                    还没有待跟进的询盘。粘贴聊天记录后，可以查看匹配理由、复制追问话术或起草报价单。
                  </div>
                ) : (
                  topQualifiedLeads.map((lead) => {
                    const isDraftingThis = draftingLeadKey === lead.key;
                    const linkedProposalTaskId = lead.linkedProposalTaskId;
                    const intakeSessionId = lead.intakeSessionId;
                    const isCollectingOrBorderline =
                      lead.status === "collecting" ||
                      lead.status === "borderline";
                    const isMismatchedOrDeclined =
                      lead.status === "mismatched" ||
                      lead.status === "declined";
                    const canOverflowRefer =
                      isMismatchedOrDeclined || lead.status === "borderline";
                    const isCopiedFollowup =
                      copiedFollowupLeadKey === lead.key;
                    const isOverflowFormOpen =
                      overflowTargetLead?.key === lead.key;

                    return (
                      <div
                        key={lead.key}
                        className="bc-wedge-lead-mini-item"
                        style={{
                          flexDirection: "column",
                          alignItems: "stretch",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            flexWrap: "wrap",
                          }}
                        >
                          <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                flexWrap: "wrap",
                              }}
                            >
                              <span className="bc-wedge-badge bc-wedge-badge--external">
                                {lead.sourceKind === "public_link"
                                  ? "免登录访客"
                                  : lead.sourceKind === "pasted_inquiry"
                                    ? "微信/邮件导入"
                                    : "站内初筛"}
                              </span>
                              <strong style={{ fontSize: "13px" }}>
                                {lead.displayName}
                              </strong>
                              <span
                                className="bc-wedge-badge"
                                style={{
                                  fontSize: "11px",
                                  color:
                                    lead.status === "matched"
                                      ? "var(--accent-green)"
                                      : isMismatchedOrDeclined
                                        ? "var(--accent-red, #b91c1c)"
                                        : "var(--accent-amber, #b45309)",
                                }}
                              >
                                {lead.statusLabelZh}
                                {lead.roundCount > 1
                                  ? ` · 第${String(lead.roundCount)}轮`
                                  : ""}
                              </span>
                              {lead.fitScore !== null ? (
                                <span
                                  style={{
                                    fontSize: "11.5px",
                                    color: "var(--accent-green)",
                                    fontWeight: 700,
                                  }}
                                >
                                  匹配 {String(lead.fitScore)}
                                </span>
                              ) : null}
                              {lead.verifiedLabel ? (
                                <span
                                  style={{
                                    fontSize: "11.5px",
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  · {lead.verifiedLabel}
                                </span>
                              ) : null}
                            </div>
                            <div
                              style={{
                                fontSize: "12px",
                                color: "var(--text-secondary)",
                                marginTop: 3,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                              title={lead.summary}
                            >
                              {lead.summary}
                            </div>
                          </div>

                          <div
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              flexWrap: "wrap",
                            }}
                          >
                            {(isCollectingOrBorderline ||
                              lead.missingQuestions.length > 0) &&
                            !isMismatchedOrDeclined ? (
                              <button
                                type="button"
                                className="bc-btn sm"
                                data-testid="lead-copy-followup-btn"
                                style={{ whiteSpace: "nowrap" }}
                                onClick={() => {
                                  const replyText = buildHomeFollowupWechatReply(
                                    lead,
                                    activeIntakeLink,
                                  );
                                  void copyTextWithFallback(replyText).then(
                                    (ok) => {
                                      if (ok) {
                                        setCopiedFollowupLeadKey(lead.key);
                                        window.setTimeout(
                                          () => setCopiedFollowupLeadKey(null),
                                          1800,
                                        );
                                        onNotifyToast?.(
                                          "📋 已复制微信追问话术，可直接粘贴发送给客户",
                                        );
                                      } else {
                                        onNotifyToast?.(
                                          "当前环境限制剪贴板访问，请在门神弹窗中复制追问话术",
                                        );
                                      }
                                    },
                                  );
                                }}
                              >
                                {isCopiedFollowup ? (
                                  <Check size={12} />
                                ) : (
                                  <Copy size={12} />
                                )}
                                <span>
                                  {isCopiedFollowup
                                    ? "已复制追问"
                                    : "复制微信追问话术"}
                                </span>
                              </button>
                            ) : null}

                            {intakeSessionId ? (
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid="lead-append-reply-btn"
                                style={{ whiteSpace: "nowrap" }}
                                onClick={() =>
                                  handleOpenAppendReply(intakeSessionId)
                                }
                              >
                                <MessageSquarePlus size={12} />
                                <span>追加客户微信回复</span>
                              </button>
                            ) : null}

                            {canOverflowRefer ? (
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid="lead-overflow-plaza-btn"
                                style={{ whiteSpace: "nowrap" }}
                                onClick={() => openOverflowFormForLead(lead)}
                              >
                                <Share2 size={12} />
                                <span>脱敏转包至广场</span>
                              </button>
                            ) : null}

                            {linkedProposalTaskId && onInspectTask ? (
                              <button
                                type="button"
                                className="bc-btn sm"
                                data-testid="home-lead-open-proposal-btn"
                                style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                                onClick={() =>
                                  onInspectTask(linkedProposalTaskId)
                                }
                              >
                                <FileText size={14} aria-hidden="true" /> 打开方案
                              </button>
                            ) : !isMismatchedOrDeclined &&
                              onDraftCommercialProposal ? (
                              <button
                                type="button"
                                className="bc-btn sm primary"
                                data-testid="home-lead-draft-proposal-btn"
                                disabled={draftingLeadKey !== null}
                                style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                                onClick={() => {
                                  if (draftingLeadKey !== null) return;
                                  setDraftingLeadKey(lead.key);
                                  void onDraftCommercialProposal(
                                    lead.draftInput,
                                  )
                                    .catch(() => undefined)
                                    .finally(() => setDraftingLeadKey(null));
                                }}
                              >
                                <Zap size={13} />
                                <span>
                                  {isDraftingThis ? "生成中…" : "起草报价方案"}
                                </span>
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {isOverflowFormOpen ? (
                          <div
                            data-testid="inline-overflow-plaza-form"
                            style={{
                              padding: "10px 12px",
                              borderRadius: 10,
                              background: "var(--bg-elevated)",
                              border: "1px solid var(--border-subtle)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 8,
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                flexWrap: "wrap",
                              }}
                            >
                              <strong style={{ fontSize: "12.5px" }}>
                                脱敏转包至广场同行（自动剥离微信号 / 手机 / 邮箱 / 姓名）
                              </strong>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                style={{ fontSize: "11.5px" }}
                                onClick={() => {
                                  const consentAsk =
                                    "您好！目前我这边档期或服务预算区间暂不完全匹配，为不耽误您的项目进度，若您同意，我可将您的需求脱敏（隐去您的姓名、公司与联系方式）转荐给平台认证同行对接，请问是否方便？";
                                  void copyTextWithFallback(consentAsk).then(
                                    (ok) => {
                                      onNotifyToast?.(
                                        ok
                                          ? "📋 已复制征询客户同意转介绍的微信话术"
                                          : "复制受限，请手动征询客户同意后再勾选转包",
                                      );
                                    },
                                  );
                                }}
                              >
                                <Copy size={14} aria-hidden="true" /> 复制征询同意话术
                              </button>
                            </div>
                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns:
                                  "repeat(auto-fit, minmax(140px, 1fr))",
                                gap: 8,
                              }}
                            >
                              <input
                                type="text"
                                className="bc-field-input"
                                placeholder="预算档位（如 2万–5万）"
                                value={overflowBudgetBand}
                                onChange={(e) =>
                                  setOverflowBudgetBand(e.target.value)
                                }
                              />
                              <input
                                type="text"
                                className="bc-field-input"
                                placeholder="期望周期（如 4–6 周）"
                                value={overflowTimeline}
                                onChange={(e) =>
                                  setOverflowTimeline(e.target.value)
                                }
                              />
                              <input
                                type="text"
                                className="bc-field-input"
                                placeholder="技术/服务标签（逗号分隔）"
                                value={overflowTagsText}
                                onChange={(e) =>
                                  setOverflowTagsText(e.target.value)
                                }
                              />
                              <input
                                type="text"
                                className="bc-field-input"
                                placeholder="转介绍分润备忘（如 5%–10%，选填）"
                                value={overflowFeeNote}
                                onChange={(e) =>
                                  setOverflowFeeNote(e.target.value)
                                }
                              />
                            </div>
                            <label
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                fontSize: "12px",
                                color: "var(--text-secondary)",
                                cursor: "pointer",
                              }}
                            >
                              <input
                                type="checkbox"
                                data-testid="overflow-consent-checkbox"
                                checked={overflowConsent}
                                onChange={(e) =>
                                  setOverflowConsent(e.target.checked)
                                }
                              />
                              <span>
                                已获客户知情同意脱敏转介绍（未确认前严禁外发）
                              </span>
                            </label>
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "flex-end",
                                gap: 8,
                              }}
                            >
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                onClick={() => setOverflowTargetLead(null)}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm primary"
                                data-testid="confirm-publish-overflow-btn"
                                disabled={!overflowConsent || publishingOverflow}
                                onClick={() =>
                                  void handlePublishHomeOverflowLead()
                                }
                              >
                                {publishingOverflow
                                  ? "脱敏发布中…"
                                  : "确认脱敏转包至广场"}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

          </div>

          <h2 className="bc-home-summary-title">询盘、报价与收款</h2>
          <div
            className="bc-wedge-roi-strip"
            data-testid="home-roi-strip"
          >
            <button
              type="button"
              className="bc-wedge-roi-cell"
              data-testid="home-roi-qualified-btn"
              onClick={() => {
                if (onJumpToScreeningCenter) {
                  onJumpToScreeningCenter();
                } else {
                  onJumpToNeedsAction();
                }
              }}
            >
              <div className="bc-wedge-roi-label"><Inbox size={16} aria-hidden="true" /> 询盘初筛</div>
              <div className="bc-wedge-roi-value bc-home-lead-counts">
                <span>待追问 {String(collectingFollowupCount)}</span>
                <span>合格 {String(qualifiedCount)}</span>
              </div>
              <div className="bc-wedge-roi-meta">
                {collectingFollowupCount > 0
                  ? `已婉拒 ${String(interceptedCount)} · 继续追问 →`
                  : unpricedQualifiedCount > 0
                    ? `已婉拒 ${String(interceptedCount)} · ${String(unpricedQualifiedCount)} 笔待核预算 →`
                    : `已婉拒 ${String(interceptedCount)} · 对接中心 →`}
              </div>
            </button>

            <div className="bc-wedge-roi-cell" data-testid="home-roi-quoted-cell">
              <div className="bc-wedge-roi-label"><FileText size={16} aria-hidden="true" /> 方案报价</div>
              <div className="bc-wedge-roi-value">{quotedProposalsDisplay}</div>
              <div className="bc-wedge-roi-meta">
                {`${String(proposalsGeneratedCount)} 份方案${
                  identifiedBudgetDisplay
                    ? ` · 询盘预算 ${identifiedBudgetDisplay}`
                    : medianInquiryToQuoteMinutes !== null
                      ? ` · 中位 ${String(Math.round(medianInquiryToQuoteMinutes))} 分钟出单`
                      : activeCommercialRulesCount > 0
                        ? ` · ${String(activeCommercialRulesCount)} 条商业红线生效`
                        : ""
                }`}
              </div>
            </div>

            <button
              type="button"
              className="bc-wedge-roi-cell"
              data-testid="home-roi-cli-btn"
              onClick={() => {
                if (pendingRevisionDealsCount > 0) {
                  onJumpToNeedsAction();
                  return;
                }
                if (onJumpToScreeningCenter) {
                  onJumpToScreeningCenter();
                } else {
                  onOpenSetupWizard();
                }
              }}
            >
              <div className="bc-wedge-roi-label"><LockKeyhole size={16} aria-hidden="true" /> 已签合同与增补</div>
              <div className="bc-wedge-roi-value">
                {changeOrdersLockedDisplay
                  ? `${clientLockedDisplay} (${changeOrdersLockedDisplay})`
                  : clientLockedDisplay}
              </div>
              <div
                className="bc-wedge-roi-meta"
                style={
                  pendingRevisionDealsCount > 0 || pendingChangeOrdersCount > 0
                    ? { color: "var(--accent-amber, #b45309)", fontWeight: 700 }
                    : undefined
                }
              >
                {pendingChangeOrdersCount > 0
                  ? `${String(pendingChangeOrdersCount)} 份增补单待客户确认`
                  : pendingRevisionDealsCount > 0
                    ? `${String(pendingRevisionDealsCount)} 份待按客户意见改稿 →`
                    : amendmentResignCount > 0
                      ? `${String(amendmentResignCount)} 份修订版待确认`
                      : `${String(lockedDealsCount)} 单主合同已签锁 · 增补 ${changeOrdersLockedDisplay ?? "¥0"}`}
              </div>
            </button>

            <div
              className="bc-wedge-roi-cell"
              data-testid="home-roi-verified-paid-cell"
            >
              <div className="bc-wedge-roi-label"><Wallet size={16} aria-hidden="true" /> 已核销实收</div>
              <div className="bc-wedge-roi-value">{paidVerifiedDisplay}</div>
              <div className="bc-wedge-roi-meta">
                {`待收里程碑 ${remainingReceivableDisplay}（原币种分桶）`}
              </div>
            </div>

            <div
              className="bc-wedge-roi-cell"
              data-testid="home-roi-escrow-released-cell"
            >
              <div className="bc-wedge-roi-label"><Archive size={16} aria-hidden="true" /> 已移交归档</div>
              <div className="bc-wedge-roi-value">
                {String(escrowReleasedDealsCount)} 单
              </div>
              <div className="bc-wedge-roi-meta">
                {escrowReleasedDealsCount > 0
                  ? "100% 款清核销并签发 #HO 移交证书"
                  : "402 托管款清后自动解锁交付包"}
              </div>
            </div>
          </div>

          {hasDeliverableCard || needsActionCount > 0 ? (
            <div className="bc-home-summary">
              {hasDeliverableCard ? (
                <>
                  <div className="bc-home-summary-title">
                    {isRealUserDeliverable
                      ? "最近的成果"
                      : "示例交付物 · 点开体验双栏划词批注"}
                  </div>
                  <div
                    className="bc-home-summary-card bc-home-recent-strip"
                    data-testid="home-recent-deliverable-card"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "12px 16px",
                      flexWrap: "wrap",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 11,
                        minWidth: 0,
                        flex: "1 1 240px",
                      }}
                    >
                      <span className="bc-home-recent-icon" aria-hidden="true">
                        <FileText size={15} strokeWidth={1.75} />
                      </span>
                      <div className="bc-home-recent-text" style={{ minWidth: 0 }}>
                        <div
                          className="bc-home-summary-card-title bc-home-recent-title"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          <span>{showcaseTitle}</span>
                          {!isRealUserDeliverable ? (
                            <span className="bc-wedge-badge">
                              示例交付物 · 点开体验双栏划词批注
                            </span>
                          ) : null}
                        </div>
                        <div
                          className="bc-home-summary-card-meta bc-home-recent-meta"
                          style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                        >
                          {showcaseMeta ? (
                            <>
                              <span className="bc-status-dot warn" aria-hidden="true" />
                              <span>{showcaseMeta}</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 size={13} strokeWidth={1.75} aria-hidden="true" />
                              <span>打开即可划词批注</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div
                      className="bc-home-summary-card-actions bc-home-recent-actions"
                      style={{ marginTop: 0, alignItems: "center" }}
                    >
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        data-testid="home-open-deliverable-btn"
                        onClick={onOpenShowcaseDeliverable}
                      >
                        <span>打开双栏工作台</span>
                      </button>
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid="home-open-showcase-thread-btn"
                        onClick={onOpenShowcaseThread}
                      >
                        <span>进入对话</span>
                        <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </>
              ) : null}

              {needsActionCount > 0 ? (
                <div
                  className="bc-home-summary-card attention bc-home-recent-strip"
                  data-testid="home-needs-action-card"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "11px 16px",
                    flexWrap: "wrap",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      minWidth: 0,
                    }}
                  >
                    <Bell size={15} strokeWidth={1.75} color="var(--accent-amber)" aria-hidden="true" />
                    <div className="bc-home-recent-text" style={{ minWidth: 0 }}>
                      <div className="bc-home-summary-card-title bc-home-recent-title">
                        需要你处理 · {String(needsActionCount)}
                      </div>
                      <div className="bc-home-summary-card-meta bc-home-recent-meta">
                        有成果待确认或对接待你接手
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="home-jump-needs-action-btn"
                    onClick={onJumpToNeedsAction}
                  >
                    <span>去处理</span>
                    <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
