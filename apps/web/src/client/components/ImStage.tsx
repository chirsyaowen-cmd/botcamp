import { PrivateDraftPanel } from "./PrivateDraftPanel.js";
import { getStoredApiBaseUrl } from "../api.js";
import { buildAccountThreadScopeKey } from "../ux-state.js";
import {
  ArrowUp,
  BellOff,
  Bookmark,
  BookmarkPlus,
  BrainCircuit,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Clock,
  Compass,
  CornerUpLeft,
  Download,
  FileText,
  FolderGit2,
  FolderKanban,
  Forward,
  Handshake,
  MessageCircle,
  MoreHorizontal,
  PanelLeft,
  Paperclip,
  Pencil,
  Pin,
  RefreshCw,
  RotateCcw,
  SearchCheck,
  Settings2,
  Sparkles,
  Square,
  Star,
  Undo2,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { MessageCursor, MessageWindow } from "../im-message-window.js";
import { buildUploadRawUrl } from "../api.js";
import { selectComposerFiles, uploadedAttachment, validateUploadSizes } from "../composer-uploads.js";
import {
  CLI_EVENT_CATEGORY_LABELS_ZH,
  CLI_EVENT_CATEGORY_ORDER,
  buildCleanDocAttachmentExcerpt,
  buildCliMemoryPulseReceiptSummary,
  describeCliMemoryPulse,
  filterCliEventGroups,
  formatCliFamilyLabel,
  isBotcampMemoryAttachment,
  isCliEventGroupScheduled,
  isCliMemoryPulseCallbackMessage,
  isCliMemoryThreadTitle,
  stripBotcampMemoryIndexBlock,
  type CliEventFilterTab,
} from "../cli-memory-helpers.js";
import { resolveOverviewEventsAndPreferences } from "../intent-generative-ui.js";
import type {
  ActiveTyper,
  ActorView,
  CliBatchIntentScheduleInput,
  CliDiscoveredIntentView,
  CliEntryTier,
  CliIntentScheduleInput,
  CliIntentStatus,
  CliMemoryHubTab,
  CliMemoryOverviewResponse,
  CollabExecutionMode,
  MessageAttachment,
  MessageView,
  OnboardingActionKind,
  OnboardingStateView,
  PlatformThreadBotMode,
  PlatformThreadCollabMode,
  PlatformUploadView,
  PublicReusableTemplateSummary,
  ReviseTaskInput,
  SlashCommandSpec,
  ThreadSummary,
  WorkspaceTask,
} from "../types.js";
import {
  applyStatusMeta,
  basenameFromPath,
  formatByteSize,
  formatShortTime,
  stripMarkdownToPlainText,
} from "../utils.js";
import {
  resolveMessageDeliveryStatus,
  resolveTaskStageBadge,
  type LocalOutboundMessage,
} from "../ux-state.js";
import { Avatar } from "./Avatar.js";
import { EventTaskPostCard } from "./IntentTaskPostCard.js";
import { MarkdownBody } from "./MarkdownBody.js";
import { SavedNotesQuickPicker } from "./SavedNotesQuickPicker.js";
import { TaskReviewsPanel } from "./TaskReviewsPanel.js";

const QUICK_EMOJIS = ["👍", "❤️", "🔥", "🚀", "👀"] as const;

const COLLAB_MODE_OPTIONS: readonly {
  readonly mode: CollabExecutionMode;
  readonly shortLabel: string;
  readonly chipLabel: string;
  readonly description: string;
}[] = [
  {
    mode: "single",
    shortLabel: "单助手",
    chipLabel: "单助手完成",
    description: "一位合适的助手直接为你起草并交付成果（默认，最省用量）",
  },
  {
    mode: "split_roles",
    shortLabel: "分工完成",
    chipLabel: "当前：分工完成 · 起草 + 核对",
    description: "一位助手负责主笔起草，另一位助手自动核对要点与疏漏",
  },
  {
    mode: "compare_two",
    shortLabel: "比较两方案",
    chipLabel: "当前：比较两个方案 · 约双倍用量",
    description: "两位助手独立产出方案 A / B 供你挑选（约消耗双倍用量）",
  },
];

function shouldCollapseTaskMessageBody(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length > 160) return true;
  if (/(?:^|\n)\s*#{1,6}\s+/.test(trimmed)) return true;
  if (/(?:^|\n)\s*\d+\.\s+/.test(trimmed)) return true;
  if (trimmed.includes("```")) return true;
  return false;
}

function firstCleanParagraph(body: string): string {
  const withoutCode = body.replace(/```[\s\S]*?```/g, " ").trim();
  const lines = withoutCode
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s*/, "")
        .replace(/^\s*[-*+]\s+/, "")
        .replace(/^\s*\d+\.\s+/, "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .trim(),
    )
    .filter((line) => line.length > 0 && !/^[-=]{3,}$/.test(line));
  const summary = lines.slice(0, 2).join(" · ");
  if (!summary) {
    return "已完成整理并生成可直接阅读与批注的成果文档。";
  }
  return summary.length > 120 ? `${summary.slice(0, 118)}…` : summary;
}

function cleanVariantExcerpt(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\s*[-*+]\s+/, "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .trim(),
    )
    .filter((line) => line.length > 0 && !/^\|[-:\s|]+\|$/.test(line))
    .slice(0, 3)
    .join(" · ");
}

function stripMarkdownToPlainPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/(?:^|\s)#{1,6}\s+/g, " ")
    .replace(/(?:^|\n)\s*(?:[-*+]|>)\s+/g, " ")
    .replace(/\s-\s+/g, " · ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export interface PendingUploads {
  readonly files: readonly PlatformUploadView[];
  readonly busy: boolean;
}

export interface ImStageProps {
  readonly messagesByThread: Readonly<Record<string, readonly MessageView[]>>;
  readonly onOpenDraftThread: (id: string) => void;
  readonly uploads: PendingUploads;
  readonly onChangeUploads: (change: (prev: PendingUploads) => PendingUploads) => void;
  readonly me: ActorView | null;
  readonly thread: ThreadSummary | null;
  readonly messages: readonly MessageView[];
  readonly activeTypers: readonly ActiveTyper[];
  readonly runnerOnline: boolean;
  readonly draft: string;
  readonly onChangeDraft: (threadId: string, text: string) => void;
  readonly onSendMessage: (params: {
    readonly reviewed_group_draft?: boolean;
    readonly threadId: string;
    readonly body: string;
    readonly replyToMessageId?: string;
    readonly attachments?: readonly MessageAttachment[];
    readonly collab_execution_mode?: CollabExecutionMode;
  }) => Promise<void>;
  readonly onReactMessage: (messageId: string, emoji: string) => void;
  readonly onTyping: (threadId: string) => void;
  readonly onOpenProfile: (handle: string) => void;
  readonly onOpenGroupInfo: (threadId: string) => void;
  readonly onOpenInviteModal: (threadId: string) => void;
  readonly onOpenBindProjectDirModal: (thread: ThreadSummary) => void;
  readonly onOpenTaskInspector: (taskId: string, filename?: string) => void;
  readonly onApproveTask: (taskId: string) => void;
  readonly onAcceptTask: (taskId: string) => void;
  readonly onSelectTaskVariant?: (
    taskId: string,
    variantId: string,
  ) => Promise<void> | void;
  readonly onReviseTask: (
    taskId: string,
    feedbackOrPayload: ReviseTaskInput,
  ) => Promise<void>;
  readonly onRollbackTask: (
    taskId: string,
    targetRevision?: number,
  ) => Promise<void> | void;
  readonly onStopTask: (taskId: string) => void;
  readonly onStopMessage: (messageId: string) => void;
  readonly onHandoffTask: (
    taskId: string,
    reviewerBotHandle?: string,
  ) => Promise<void> | void;
  readonly onOpenPromoteTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenScheduleFromTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenTemplateModal?: (
    template: PublicReusableTemplateSummary,
  ) => void;
  readonly reusableTemplatesByPostId?: Readonly<
    Record<string, PublicReusableTemplateSummary>
  >;
  readonly onJumpToPlazaPost: (postId: string) => void;
  readonly onToggleWorkspaceDrawer: () => void;
  readonly onToggleGroupBotMode: (
    threadId: string,
    nextMode: PlatformThreadBotMode,
  ) => Promise<void> | void;
  readonly onToggleGroupCollabMode: (
    threadId: string,
    nextMode: PlatformThreadCollabMode,
  ) => Promise<void> | void;
  readonly messageWindow: MessageWindow | null;
  readonly onMessagePage: (threadId: string, cursor: MessageCursor) => void;
  readonly onUploadFile: (
    file: File,
    threadId: string,
  ) => Promise<PlatformUploadView>;
  readonly onEditMessage: (messageId: string, body: string) => Promise<void>;
  readonly onRetractMessage: (messageId: string) => Promise<void>;
  readonly onPinMessage: (
    threadId: string,
    messageId: string | null,
  ) => Promise<void>;
  readonly onCollectMessageToSaved: (messageId: string) => Promise<void>;
  readonly onNotifyError?: (message: string) => void;
  readonly onPrefillMessageFromQuote?: string | null;
  readonly onboardingState?: OnboardingStateView | null;
  readonly onRunOnboardingAction?: (action: OnboardingActionKind) => Promise<void>;
  readonly onGoAdoptBot?: () => void;
  readonly onGoPublishScreeningPost?: (botHandle?: string | null) => void;
  readonly onStartDirectChat?: (handle: string) => void;
  readonly onTakeoverScreening?: (sessionId: string) => Promise<void>;
  readonly onDeclineScreening?: (sessionId: string) => Promise<void>;
  readonly onJumpToScreeningCenter?: () => void;
  readonly minimalistMode?: boolean;
  readonly stopRequestedTaskIds?: ReadonlySet<string>;
  readonly localOutboundMessages?: readonly LocalOutboundMessage[];
  readonly onRetryLocalMessage?: (localMsg: LocalOutboundMessage) => Promise<void>;
  readonly onDismissLocalMessage?: (localId: string) => void;
  readonly onOpenSetupWizard?: () => void;
  readonly onMobileBackToThreads?: () => void;
  readonly onToggleThreadPrefs?: (
    threadId: string,
    patch: { readonly pinned?: boolean; readonly muted?: boolean },
  ) => Promise<void> | void;
  readonly onJoinChannel?: (threadId: string) => Promise<void> | void;
  readonly coachBarState?: OnboardingCoachState | null;
  readonly onCloseCoachBar?: () => void;
  readonly onReopenOnboarding?: () => void;
  readonly sidebarCollapsed?: boolean;
  readonly onToggleSidebar?: () => void;
  readonly savedNotes?: readonly MessageView[] | undefined;
  readonly onOpenSavedMessages?: (() => void) | undefined;
  readonly previewVariantByTask?: Readonly<Record<string, string>> | undefined;
  readonly onPreviewTaskVariant?: ((taskId: string, variantId: string) => void) | undefined;
  readonly onReopenTask?: ((taskId: string) => Promise<void> | void) | undefined;
  readonly cliMemoryOverview?: CliMemoryOverviewResponse | null | undefined;
  readonly onOpenCliMemoryHub?: ((tab?: CliMemoryHubTab) => void) | undefined;
  readonly onTriggerCliMemoryPulse?: (() => Promise<void> | void) | undefined;
  readonly onScheduleCliIntent?:
    | ((
        intent: CliDiscoveredIntentView,
        scheduleInput: CliIntentScheduleInput,
      ) => Promise<void> | void)
    | undefined;
  readonly onDelegateCliIntent?:
    | ((
        intent: CliDiscoveredIntentView,
        customMessage: string,
      ) => Promise<void> | void)
    | undefined;
  readonly onUpdateCliIntentStatus?:
    | ((
        intent: CliDiscoveredIntentView,
        nextStatus: CliIntentStatus,
      ) => Promise<void> | void)
    | undefined;
  readonly onUpdateCliIntentTier?:
    | ((
        intent: CliDiscoveredIntentView,
        nextTier: CliEntryTier,
      ) => Promise<void> | void)
    | undefined;
  readonly onBatchScheduleCliIntents?:
    | ((payload: CliBatchIntentScheduleInput) => Promise<void> | void)
    | undefined;
  readonly onPublishTaskToDealSpace?:
    | ((task: WorkspaceTask) => Promise<void> | void)
    | undefined;
}

/** v1.6 Step 3 interactive spotlight guide state (driven by App.tsx). */
export interface OnboardingCoachState {
  readonly active: boolean;
  readonly openedDeliverable: boolean;
  readonly revisedOrAdopted: boolean;
  readonly savedHabit: boolean;
}

const COACH_STEPS: readonly {
  readonly key: "openedDeliverable" | "revisedOrAdopted" | "savedHabit";
  readonly label: string;
}[] = [
  {
    key: "openedDeliverable",
    label: "[1] 点「打开成果」，在右侧纸面划选段落或点表格批注",
  },
  {
    key: "revisedOrAdopted",
    label: "[2] 对比后点「采用此方案」或「继续修改」",
  },
  {
    key: "savedHabit",
    label: "[3] 满意后在「更多与习惯」里存为长期助手或设为定时任务",
  },
];

export function OnboardingCoachBar({
  state,
  onClose,
  onReopen,
}: {
  readonly state: OnboardingCoachState;
  readonly onClose: () => void;
  readonly onReopen?: () => void;
}) {
  const doneCount = COACH_STEPS.filter((s) => state[s.key]).length;
  const allDone = doneCount === COACH_STEPS.length;
  return (
    <div
      className={`bc-coach-bar ${allDone ? "all-done" : ""}`}
      data-testid="first-run-coach-bar"
      role="status"
    >
      <div className="bc-coach-bar-head">
        <span className="bc-coach-bar-title">
          {allDone
            ? "三个手势都会了，以后直接把事交给助手就行"
            : `使用引导 · 第 3 步：划词改成果与存习惯（${String(doneCount)}/3）`}
        </span>
        <span className="bc-coach-bar-actions">
          {onReopen ? (
            <button
              type="button"
              className="bc-coach-bar-link"
              data-testid="reopen-onboarding-btn"
              onClick={onReopen}
            >
              重新打开引导
            </button>
          ) : null}
          <button
            type="button"
            className="bc-coach-bar-link strong"
            data-testid="close-coach-bar-btn"
            onClick={onClose}
          >
            完成引导 ×
          </button>
        </span>
      </div>
      <ol className="bc-coach-bar-steps">
        {COACH_STEPS.map((s) => (
          <li
            key={s.key}
            className={`bc-coach-step ${state[s.key] ? "done" : ""}`}
            data-testid={`coach-step-${s.key}`}
          >
            <span className="bc-coach-step-check">{state[s.key] ? "✓" : "○"}</span>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ImStage({
  messagesByThread,
  onOpenDraftThread,
  me,
  thread,
  messages,
  activeTypers,
  runnerOnline,
  draft,
  onChangeDraft,
  onSendMessage,
  onReactMessage,
  onTyping,
  onOpenProfile,
  onOpenGroupInfo,
  onOpenInviteModal,
  onOpenBindProjectDirModal,
  onOpenTaskInspector,
  onApproveTask,
  onAcceptTask,
  onSelectTaskVariant,
  onReviseTask,
  onRollbackTask,
  onStopTask,
  onStopMessage,
  onHandoffTask,
  onOpenPromoteTaskModal,
  onOpenScheduleFromTaskModal,
  onOpenTemplateModal,
  reusableTemplatesByPostId,
  onJumpToPlazaPost,
  onToggleWorkspaceDrawer,
  onToggleGroupBotMode,
  onToggleGroupCollabMode,
  messageWindow,
  onMessagePage,
  onUploadFile,
  uploads: { files: pendingUploads, busy: uploadingFiles },
  onChangeUploads,
  onEditMessage,
  onRetractMessage,
  onPinMessage,
  onCollectMessageToSaved,
  onNotifyError,
  onboardingState = null,
  onRunOnboardingAction,
  onGoAdoptBot,
  onGoPublishScreeningPost,
  onStartDirectChat,
  onTakeoverScreening,
  onDeclineScreening,
  onJumpToScreeningCenter,
  minimalistMode = false,
  stopRequestedTaskIds,
  localOutboundMessages = [],
  onRetryLocalMessage,
  onDismissLocalMessage,
  onOpenSetupWizard,
  onMobileBackToThreads,
  onToggleThreadPrefs,
  onJoinChannel,
  coachBarState = null,
  onCloseCoachBar,
  onReopenOnboarding,
  sidebarCollapsed = false,
  onToggleSidebar,
  savedNotes = [],
  onOpenSavedMessages,
  previewVariantByTask: externalPreviewVariantByTask,
  onPreviewTaskVariant,
  onReopenTask,
  cliMemoryOverview = null,
  onOpenCliMemoryHub,
  onTriggerCliMemoryPulse,
  onScheduleCliIntent,
  onDelegateCliIntent,
  onUpdateCliIntentStatus,
  onUpdateCliIntentTier,
  onBatchScheduleCliIntents,
  onPublishTaskToDealSpace,
}: ImStageProps) {
  const [quote, setQuote] = useState<MessageView | null>(null);
  const privateSource = quote?.thread_id === thread?.thread_id ? quote : null;
  useEffect(() => {
    if (privateSource && messages.some(m => m.message_id === privateSource.message_id &&
        (m.is_retracted || m.updated_at !== privateSource.updated_at))) {
      setQuote(null);
      onNotifyError?.("原消息已变更或撤回，已关闭私下起草。");
    }
  }, [privateSource, messages, onNotifyError]);
  const [manualSend, setManualSend] = useState(() => new Set<string>());
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0 });
  const [replyTarget, setReplyTarget] = useState<MessageView | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [togglingBotMode, setTogglingBotMode] = useState(false);
  const [togglingCollabMode, setTogglingCollabMode] = useState(false);
  const [headerMoreOpen, setHeaderMoreOpen] = useState(false);
  const [headerMenuTopPx, setHeaderMenuTopPx] = useState<number | null>(null);
  const [devHeaderOpen, setDevHeaderOpen] = useState(false);
  const [joiningChannel, setJoiningChannel] = useState(false);
  const [guideActionBusy, setGuideActionBusy] = useState<string | null>(null);
  const [screeningActionBusy, setScreeningActionBusy] = useState(false);
  const [handoffingTaskId, setHandoffingTaskId] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [popoverIdx, setPopoverIdx] = useState(0);
  const [reviseTaskId, setReviseTaskId] = useState<string | null>(null);
  const [reviseFeedback, setReviseFeedback] = useState("");
  const [submittingRevise, setSubmittingRevise] = useState(false);
  const [processOpenTaskIds, setProcessOpenTaskIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [expandedBodyMsgIds, setExpandedBodyMsgIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [localPreviewVariantByTask, setLocalPreviewVariantByTask] = useState<
    Record<string, string>
  >({});
  const previewVariantByTask =
    externalPreviewVariantByTask ?? localPreviewVariantByTask;
  const setPreviewVariantForTask = (taskId: string, variantId: string): void => {
    setLocalPreviewVariantByTask((prev) => ({
      ...prev,
      [taskId]: variantId,
    }));
    onPreviewTaskVariant?.(taskId, variantId);
  };
  const [selectingVariantTaskId, setSelectingVariantTaskId] = useState<
    string | null
  >(null);
  const [publishingDealTaskId, setPublishingDealTaskId] = useState<
    string | null
  >(null);
  const [collabMode, setCollabMode] = useState<CollabExecutionMode>("single");
  const [collabMenuOpen, setCollabMenuOpen] = useState(false);
  const [hoverMoreMsgId, setHoverMoreMsgId] = useState<string | null>(null);
  useEffect(() => {
    if (!hoverMoreMsgId) return;
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest(".bc-hover-bar"))) setHoverMoreMsgId(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("scroll", dismiss, true);
    };
  }, [hoverMoreMsgId]);
  const [coachOverlayVisible, setCoachOverlayVisible] = useState(false);
  const [cliThreadEventFilter, setCliThreadEventFilter] =
    useState<CliEventFilterTab>("all");
  const [busyCliThreadIntentId, setBusyCliThreadIntentId] = useState<
    string | null
  >(null);
  const [cliChatLogOpen, setCliChatLogOpen] = useState(false);
  const [requestingPulse, setRequestingPulse] = useState(false);
  const [expandedDocAttKeys, setExpandedDocAttKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const chatHeaderRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastTypingSentAt = useRef(0);
  const prevMsgCountRef = useRef(0);
  const prevThreadIdRef = useRef<string | null>(null);

  const isCliMemoryThreadForEffect = Boolean(
    thread &&
      ((cliMemoryOverview?.memory_thread_id &&
        thread.thread_id === cliMemoryOverview.memory_thread_id) ||
        isCliMemoryThreadTitle(thread.title)),
  );

  // Reset transient UI state when switching threads
  useEffect(() => {
    if (thread?.thread_id !== prevThreadIdRef.current) {
      prevThreadIdRef.current = thread?.thread_id ?? null;
      setQuote(null);
      setHoverMoreMsgId(null);
      setReplyTarget(null);
      setEditingMessageId(null);
      setEditingDraft("");
      setReviseTaskId(null);
      setReviseFeedback("");
      setHeaderMoreOpen(false);
      setHeaderMenuTopPx(null);
      setDevHeaderOpen(false);
      setCollabMode("single");
      setCollabMenuOpen(false);
      setCoachOverlayVisible(false);
      setCliThreadEventFilter("all");
      setBusyCliThreadIntentId(null);
      setCliChatLogOpen(false);
      setExpandedDocAttKeys(new Set());
      prevMsgCountRef.current = 0;
    }
  }, [thread?.thread_id]);

  useEffect(() => {
    if (!headerMoreOpen) return;
    const updateMenuTop = (): void => {
      const rect = chatHeaderRef.current?.getBoundingClientRect();
      if (rect && rect.bottom > 0) {
        setHeaderMenuTopPx(Math.round(rect.bottom + 6));
      }
    };
    updateMenuTop();
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        setHeaderMoreOpen(false);
      }
    };
    window.addEventListener("resize", updateMenuTop);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("resize", updateMenuTop);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [headerMoreOpen]);

  // Cursor identity stays stable during SSE refreshes. Only begin the
  // highlight after the authorized target has actually mounted.
  const cursor = messageWindow?.cursor;
  const focusId = messageWindow?.focusId;
  const [highlight, setHighlight] = useState<MessageCursor | null>(null);
  const highlightedMessageId = highlight === cursor && cursor?.kind === "hit"
    ? cursor.messageId : null;
  const inHistory = messageWindow?.throughSeq != null;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !cursor) return;
    if (cursor.kind === "latest") {
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (!focusId) return;
    const target = el.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(focusId)}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: "instant", block: "center" });
    if (cursor.kind !== "hit") return;
    setHighlight(cursor);
    const timer = window.setTimeout(() => setHighlight(null), 3500);
    return () => window.clearTimeout(timer);
  }, [cursor, focusId]);

  // Auto-scroll to bottom when opening a chat thread or when new messages arrive
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (cursor && cursor.kind !== "latest") {
      prevMsgCountRef.current = messages.length;
      return;
    }
    const isFirstLoad = prevMsgCountRef.current === 0 && messages.length > 0;
    if (
      isFirstLoad &&
      isCliMemoryThreadForEffect &&
      (cliMemoryOverview?.intents.length ?? 0) > 0 &&
      !highlightedMessageId
    ) {
      el.scrollTop = 0;
      prevMsgCountRef.current = messages.length;
      return;
    }
    if (!isFirstLoad && messages.length > prevMsgCountRef.current) {
      if (isCliMemoryThreadForEffect) {
        setCliChatLogOpen(true);
      }
    }
    const isNearBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight < 180;
    if (isFirstLoad || isNearBottom || (!privateSource && messages.length > prevMsgCountRef.current)) {
      el.scrollTop = el.scrollHeight;
    }
    prevMsgCountRef.current = messages.length;
  }, [
    messages,
    thread?.thread_id,
    isCliMemoryThreadForEffect,
    cliMemoryOverview?.intents.length,
    highlightedMessageId,
    cursor,
  ]);

  // Compute @mention autocomplete suggestions
  const mentionTrigger = useMemo(() => {
    const match = /(?:^|\s)@([a-zA-Z0-9_]*)$/.exec(draft);
    if (!match || !thread) return null;
    const query = (match[1] ?? "").toLowerCase();
    const candidates = thread.members.filter(
      (m) =>
        m.handle !== me?.handle &&
        (query.length === 0 ||
          m.handle.toLowerCase().includes(query) ||
          m.display_name.toLowerCase().includes(query)),
    );
    return candidates.length > 0 ? { query, candidates } : null;
  }, [draft, thread, me?.handle]);

  // Compute /slash command palette suggestions
  const slashTrigger = useMemo(() => {
    if (mentionTrigger !== null || !thread) return null;
    const match = /(?:^|\s)\/([a-zA-Z0-9_-]*)$/.exec(draft);
    if (!match) return null;
    const query = `/${(match[1] ?? "").toLowerCase()}`;
    const cmdMap = new Map<string, { cmd: string; desc: string; botHandle: string }>();
    for (const member of thread.members) {
      if (member.kind !== "bot") continue;
      for (const spec of member.slash_commands) {
        if (!cmdMap.has(spec.cmd)) {
          cmdMap.set(spec.cmd, {
            cmd: spec.cmd,
            desc: spec.desc,
            botHandle: member.handle,
          });
        }
      }
    }
    const builtins: readonly SlashCommandSpec[] = [
      { cmd: "/status", desc: "查看当前会话助手与电脑设备在线状态" },
      { cmd: "/help", desc: "显示当前会话可用快捷功能说明" },
    ];
    for (const b of builtins) {
      if (!cmdMap.has(b.cmd)) {
        cmdMap.set(b.cmd, { cmd: b.cmd, desc: b.desc, botHandle: "botcamp" });
      }
    }
    const items = [...cmdMap.values()].filter((c) =>
      c.cmd.toLowerCase().startsWith(query),
    );
    return items.length > 0 ? { query, items } : null;
  }, [draft, thread, mentionTrigger]);

  useEffect(() => {
    setPopoverIdx(0);
  }, [mentionTrigger?.query, slashTrigger?.query]);

  if (!thread) {
    return (
      <main className="bc-stage bc-im-stage">
        {onMobileBackToThreads ? (
          <header className="bc-stage-header bc-mobile-only-header">
            <button
              type="button"
              className="bc-btn sm bc-mobile-back-btn"
              data-testid="mobile-back-to-threads-btn"
              aria-label="返回会话列表"
              title="返回会话列表"
              onClick={onMobileBackToThreads}
            >
              ← 会话
            </button>
          </header>
        ) : null}
        <div className="bc-chat-empty">
          <MessageCircle size={24} strokeWidth={1.8} aria-hidden="true" />
          <h2>选择一个会话开始协作</h2>
          <p>也可以点击会话列表的「+」新建协作群。</p>
        </div>
      </main>
    );
  }

  const othersTyping = activeTypers.filter((t) => t.handle !== me?.handle);

  const isSavedMessagesThread = Boolean(thread.is_saved_messages);
  const isGuideDirectThread =
    thread.thread_kind === "direct" && thread.peer_actor?.handle === "guide";
  const screeningSession =
    thread.is_screening_thread && thread.screening_session
      ? thread.screening_session
      : null;
  const isScreeningHost = Boolean(
    screeningSession && me && screeningSession.host.handle === me.handle,
  );
  const isScreeningApplicant = Boolean(
    screeningSession && me && screeningSession.applicant.handle === me.handle,
  );

  const groupBots =
    thread.thread_kind === "group"
      ? thread.members.filter((m) => m.kind === "bot")
      : [];
  const hasGroupBots = groupBots.length > 0;
  const hasMultipleGroupBots = groupBots.length >= 2;
  const isSmartBotMode = (thread.bot_mode ?? "smart") === "smart";
  const isAutoReviewMode = (thread.collab_mode ?? "off") === "auto_review";

  const headerSubtitle =
    othersTyping.length > 0
      ? `${othersTyping.map((t) => t.display_name).join("、")} 正在输入...`
      : screeningSession
        ? `${
            !isScreeningHost && screeningSession.status === "matched"
              ? "已通过初筛 · 等待对方主理人接手"
              : !isScreeningHost && screeningSession.status === "borderline"
                ? "对方主理人正在确认中"
                : screeningSession.status_label_zh
          }${
            isScreeningHost && screeningSession.match_score !== null
              ? ` · 匹配度 ${String(screeningSession.match_score)} 分`
              : ""
          }`
        : thread.thread_kind === "direct" && thread.peer_actor
          ? thread.peer_actor.kind === "bot"
            ? thread.peer_actor.bot_engine === "local_oar" && !runnerOnline
              ? "等待电脑端助手连接 · 可先发资料或留言"
              : `${thread.peer_actor.role_title || "助手在线就绪"} · 直接发资料或说想做什么`
            : `@${thread.peer_actor.handle} · ${thread.peer_actor.role_title || "在线"}`
          : thread.thread_kind === "group" && hasGroupBots
            ? "助手在线就绪 · 直接发资料或说想做什么"
            : thread.subtitle;

  const insertMention = (handle: string): void => {
    const next = draft.replace(/(^|\s)@[a-zA-Z0-9_]*$/, `$1@${handle} `);
    onChangeDraft(thread.thread_id, next);
    textareaRef.current?.focus();
  };

  const insertSlashCommand = (cmd: string): void => {
    const next = draft.replace(/(^|\s)\/[a-zA-Z0-9_-]*$/, `$1${cmd} `);
    onChangeDraft(thread.thread_id, next);
    textareaRef.current?.focus();
  };

  const handleUploadSelectedFiles = async (
    files: FileList | readonly File[],
  ): Promise<void> => {
    if (!thread || sending || uploadingFiles) return;
    const selected = selectComposerFiles(files, pendingUploads.length, onNotifyError);
    if (selected.length === 0) return;
    onChangeUploads((prev) => ({ ...prev, busy: true }));
    const uploaded: PlatformUploadView[] = [];
    const errors: string[] = [];
    try {
      for (const file of selected) {
        try {
          validateUploadSizes([file]);
          uploaded.push(await onUploadFile(file, thread.thread_id));
        } catch (err) {
          errors.push(`${file.name}（${err instanceof Error ? err.message : "上传失败"}）`);
        }
      }
      if (errors.length) onNotifyError?.(`未加入：${errors.join("、")}`);
    } finally {
      onChangeUploads((prev) => ({ busy: false, files: [...prev.files, ...uploaded] }));
    }
  };

  const guardKey = "bc:confirm:" + buildAccountThreadScopeKey(me?.handle, thread.thread_id, getStoredApiBaseUrl());
  let clickOnly = manualSend.has(guardKey);
  try { clickOnly ||= sessionStorage.getItem(guardKey) === "1"; } catch { /* storage disabled */ }
  const requireClick = (active: boolean) => {
    setManualSend(prev => {
      const next = new Set(prev);
      if (active) next.add(guardKey);
      else next.delete(guardKey);
      return next;
    });
    try {
      if (active) sessionStorage.setItem(guardKey, "1");
      else sessionStorage.removeItem(guardKey);
    } catch { /* keep the in-memory guard */ }
  };

  const handleSubmit = async (): Promise<void> => {
    if (privateSource) return;
    const trimmed = draft.trim();
    const hasPendingFiles = pendingUploads.length > 0;
    if ((trimmed.length === 0 && !hasPendingFiles) || uploadingFiles || sending || sendingRef.current) {
      return;
    }
    sendingRef.current = true;
    const effectiveCollabMode = isSavedMessagesThread ? "single" : collabMode;
    setSending(true);
    try {
      const attachments = pendingUploads.map(uploadedAttachment);
      await onSendMessage({
        threadId: thread.thread_id,
        body: trimmed,
        ...(clickOnly ? { reviewed_group_draft: true } : {}),
        ...(replyTarget ? { replyToMessageId: replyTarget.message_id } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(effectiveCollabMode !== "single"
          ? { collab_execution_mode: effectiveCollabMode }
          : {}),
      });
      requireClick(false);
      onChangeDraft(thread.thread_id, "");
      setReplyTarget(null);
      onChangeUploads((prev) => ({
        ...prev,
        files: prev.files.filter((file) => !pendingUploads.includes(file)),
      }));
      setCollabMode("single");
      setCollabMenuOpen(false);
    } catch (err) {
      onNotifyError?.(
        err instanceof Error ? err.message : "消息发送失败，草稿与重试入口已保留",
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const scrollToMessage = (messageId: string): void => {
    const target = listRef.current?.querySelector(
      `[data-msg-id="${messageId}"]`,
    );
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const toggleTaskProcess = (taskId: string): void => {
    setProcessOpenTaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  };

  const toggleExpandedMessageBody = (messageId: string): void => {
    setExpandedBodyMsgIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  };

  const shouldRenderInlineTaskCard = (task: WorkspaceTask): boolean =>
    task.status === "queued" ||
    task.status === "running" ||
    task.status === "waiting_approval" ||
    task.status === "delivered" ||
    task.status === "accepted" ||
    task.status === "stop_requested" ||
    task.status === "verification_required" ||
    task.status === "failed" ||
    task.status === "stopped" ||
    task.apply_status !== "not_applicable" ||
    (task.reviews?.length ?? 0) > 0 ||
    task.artifacts.length > 0;

  const renderInlineTaskCard = (
    task: WorkspaceTask,
    isBubbleStreaming: boolean,
  ) => {
    const applyMeta = applyStatusMeta(task.apply_status);
    const stageBadge = resolveTaskStageBadge(task, {
      runnerOnline,
      localStopRequested: stopRequestedTaskIds?.has(task.task_id) === true,
    });
    const isDiskApplyApproval =
      Boolean(task.source_project_dir) &&
      (task.apply_status === "pending_apply" ||
        task.apply_status === "conflict");
    const isBlockedNonOwnerApproval = Boolean(
      task.authority_owner_handle &&
        me &&
        task.authority_owner_handle.toLowerCase() !== me.handle.toLowerCase(),
    );
    const isReviseOpen = reviseTaskId === task.task_id;
    const isProcessOpen = processOpenTaskIds.has(task.task_id);
    const isRunningTask =
      task.status === "queued" ||
      task.status === "running" ||
      task.status === "stop_requested";

    const variants = task.variant_candidates ?? [];
    const hasTwoVariants = variants.length >= 2;
    const activePreviewVariantId =
      previewVariantByTask[task.task_id] ??
      task.selected_variant_id ??
      variants[0]?.variant_id ??
      "";
    const activeVariant =
      variants.find((v) => v.variant_id === activePreviewVariantId) ??
      variants[0] ??
      null;

    const checkedText = (
      task.checked_items && task.checked_items.length > 0
        ? task.checked_items
        : ["章节结构完整性", "核心要点核对"]
    ).join(" · ");

    const hasPendingConfirmations = Boolean(
      task.pending_confirmations &&
        task.pending_confirmations.length > 0 &&
        task.status !== "accepted",
    );

    const isAdoptedActiveVariant = Boolean(
      activeVariant &&
        task.selected_variant_id === activeVariant.variant_id &&
        task.status === "accepted",
    );
    const canSelectActiveVariant = Boolean(
      hasTwoVariants &&
        activeVariant &&
        onSelectTaskVariant &&
        !isAdoptedActiveVariant &&
        (task.status === "waiting_approval" || task.status === "delivered"),
    );
    const canReviseInChat =
      task.status === "waiting_approval" || task.status === "delivered";
    const canPromoteOrSchedule =
      (task.status === "delivered" || task.status === "accepted") &&
      Boolean(onOpenPromoteTaskModal || onOpenScheduleFromTaskModal);
    const reviewCount = task.reviews?.length ?? 0;

    return (
      <div
        className="bc-inline-task-card bc-deliverable-card"
        data-testid="deliverable-card"
        data-task-id={task.task_id}
      >
        <div className="bc-deliverable-head">
          <span className="bc-deliverable-title-wrap">
            <FileText size={15} className="bc-deliverable-icon" style={{ flexShrink: 0 }} />
            <span className="bc-deliverable-title">{task.title}</span>
            <span className="bc-version-pill" data-testid={`task-revision-${task.task_id}`}>
              v{String(task.revision)}
            </span>
          </span>

          <div className="bc-deliverable-meta">
            {applyMeta ? (
              <span
                className={`bc-apply-badge ${applyMeta.tone}`}
                data-testid={`task-apply-status-${task.task_id}`}
              >
                {applyMeta.label}
              </span>
            ) : null}
            <span
              className={`bc-task-status-badge bc-task-status-quiet ${stageBadge.toneClass}`}
              data-testid="task-stage-badge"
              data-task-stage={stageBadge.stage}
              title={stageBadge.detail}
            >
              <span className={`bc-status-dot ${stageBadge.toneClass}`} aria-hidden="true" />
              {stageBadge.label}
            </span>
          </div>
        </div>

        {hasTwoVariants && activeVariant ? (
          <div className="bc-deliverable-variants">
            <div className="bc-variant-tabs bc-segmented" role="tablist">
              {variants.map((cand) => {
                const isSelectedTab = cand.variant_id === activeVariant.variant_id;
                const isAdoptedVariant =
                  task.selected_variant_id === cand.variant_id &&
                  task.status === "accepted";
                return (
                  <button
                    key={cand.variant_id}
                    type="button"
                    role="tab"
                    aria-selected={isSelectedTab}
                    className={`bc-variant-tab ${isSelectedTab ? "active" : ""}`}
                    data-testid={`variant-tab-${cand.variant_id}`}
                    onClick={() =>
                      setPreviewVariantForTask(task.task_id, cand.variant_id)
                    }
                  >
                    <span className="bc-variant-tab-label">{cand.label}</span>
                    {isAdoptedVariant ? (
                      <Check size={12} className="bc-variant-tab-check" aria-label="已采用" />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="bc-variant-preview-box">
              <div className="bc-variant-preview-meta">
                <span>由 {activeVariant.author_display_name} 起草</span>
                {isAdoptedActiveVariant ? (
                  <span className="bc-variant-adopted-pill">当前已采用</span>
                ) : null}
              </div>
              <div className="bc-variant-summary">
                {stripMarkdownToPlainPreview(activeVariant.summary)}
              </div>
              <div className="bc-variant-excerpt">
                {cleanVariantExcerpt(activeVariant.content)}
              </div>
            </div>
          </div>
        ) : null}

        <dl className="bc-deliverable-checklist">
          <div className="bc-deliverable-row">
            <dt className="bc-deliverable-label">交付文件</dt>
            <dd className="bc-deliverable-value">
              {task.artifacts.length > 0 ? (
                task.artifacts.map((art) => (
                  <button
                    key={art.artifact_id}
                    type="button"
                    className="bc-deliverable-doc-pill"
                    onClick={() => onOpenTaskInspector(task.task_id, art.filename)}
                  >
                    <FileText size={12} />
                    <span>{art.filename}</span>
                  </button>
                ))
              ) : (
                <span className="bc-deliverable-muted">
                  {isRunningTask
                    ? "正在整理并生成成果文档…"
                    : task.summary
                      ? stripMarkdownToPlainPreview(task.summary)
                      : "阶段说明"}
                </span>
              )}
            </dd>
          </div>

          <div className="bc-deliverable-row">
            <dt className="bc-deliverable-label">已核对</dt>
            <dd className="bc-deliverable-value bc-deliverable-muted">{checkedText}</dd>
          </div>

          {hasPendingConfirmations ||
          (task.status === "waiting_approval" && isBlockedNonOwnerApproval) ? (
            <div className="bc-deliverable-row">
              <dt className="bc-deliverable-label">待你确认</dt>
              <dd className={`bc-deliverable-value ${hasPendingConfirmations ? "amber" : ""}`}>
                {hasPendingConfirmations ? (
                  <span>{(task.pending_confirmations ?? []).join("；")}</span>
                ) : null}
                {task.status === "waiting_approval" && isBlockedNonOwnerApproval ? (
                  <span
                    className="bc-owner-approval-badge"
                    data-testid="owner-only-approval-badge"
                    title={`群成员可直接起草或提出修改建议；确认落盘/对外执行需由负责人 @${task.authority_owner_handle ?? ""} 拍板`}
                  >
                    <span>🔒 待 @{task.authority_owner_handle} 拍板</span>
                  </span>
                ) : null}
              </dd>
            </div>
          ) : null}
        </dl>

        {task.apply_error ? (
          <div className="bc-apply-error-box">{task.apply_error}</div>
        ) : null}

        <div className="bc-deliverable-actions">
          <div className="bc-deliverable-primary-btns">
            <button
              type="button"
              className="bc-btn sm primary"
              data-testid="open-deliverable-btn"
              onClick={() =>
                onOpenTaskInspector(task.task_id, task.artifacts[0]?.filename)
              }
            >
              <span>打开成果</span>
            </button>

            {canSelectActiveVariant && activeVariant && onSelectTaskVariant ? (
              <button
                type="button"
                className="bc-btn sm"
                data-testid="select-variant-btn"
                disabled={selectingVariantTaskId === task.task_id}
                onClick={() => {
                  if (selectingVariantTaskId === task.task_id) return;
                  setSelectingVariantTaskId(task.task_id);
                  void Promise.resolve(
                    onSelectTaskVariant(task.task_id, activeVariant.variant_id),
                  ).finally(() => setSelectingVariantTaskId(null));
                }}
              >
                <span>
                  {selectingVariantTaskId === task.task_id ? "采用中…" : "采用此方案"}
                </span>
              </button>
            ) : task.status === "delivered" ? (
              <button
                type="button"
                className="bc-btn sm"
                data-testid="accept-deliverable-btn"
                onClick={() => onAcceptTask(task.task_id)}
              >
                <Check size={13} />
                <span>确认采用</span>
              </button>
            ) : task.status === "waiting_approval" && !isBlockedNonOwnerApproval ? (
              <button
                type="button"
                className="bc-btn sm"
                data-testid="approve-task-btn"
                disabled={task.apply_status === "applying"}
                onClick={() => onApproveTask(task.task_id)}
              >
                <Check size={13} />
                <span>{isDiskApplyApproval ? "批准并写入本地目录" : "批准执行"}</span>
              </button>
            ) : null}

            {onPublishTaskToDealSpace &&
            !isBlockedNonOwnerApproval &&
            task.artifacts.length > 0 &&
            (task.status === "delivered" ||
              task.status === "accepted" ||
              task.status === "waiting_approval") ? (
              <button
                type="button"
                className="bc-btn sm"
                data-testid="publish-deal-space-btn"
                disabled={publishingDealTaskId === task.task_id}
                onClick={() => {
                  if (publishingDealTaskId === task.task_id) return;
                  setPublishingDealTaskId(task.task_id);
                  void Promise.resolve(onPublishTaskToDealSpace(task)).finally(
                    () => setPublishingDealTaskId(null),
                  );
                }}
              >
                <span>
                  {publishingDealTaskId === task.task_id
                    ? "开启合作空间中…"
                    : "🚀 发布至客户合作空间 (/?deal=)"}
                </span>
              </button>
            ) : null}

            {isRunningTask && !isBubbleStreaming ? (
              <button
                type="button"
                className="bc-btn sm ghost"
                data-testid="stop-bot-btn"
                onClick={() => onStopTask(task.task_id)}
              >
                <Square size={11} />
                <span>停止</span>
              </button>
            ) : null}

            {canReviseInChat ? (
              <button
                type="button"
                className={`bc-btn sm ghost ${isReviseOpen ? "active" : ""}`}
                data-testid="revise-task-btn"
                disabled={task.apply_status === "applying"}
                onClick={() => {
                  if (isReviseOpen) {
                    setReviseTaskId(null);
                    setReviseFeedback("");
                  } else {
                    setReviseTaskId(task.task_id);
                    setReviseFeedback("");
                  }
                }}
              >
                <Pencil size={12} />
                <span>继续修改</span>
              </button>
            ) : task.status === "accepted" ? (
              <button
                type="button"
                className="bc-btn sm ghost"
                data-testid="chat-reopen-task-btn"
                title="已验收成果处于只读保护状态，点击基于此版开启新一轮修订"
                onClick={() => {
                  if (onReopenTask) {
                    void Promise.resolve(onReopenTask(task.task_id)).then(() => {
                      setReviseTaskId(task.task_id);
                      setReviseFeedback("");
                    });
                  } else {
                    onOpenTaskInspector(task.task_id, task.artifacts[0]?.filename);
                  }
                }}
              >
                <span>🔓 基于此版开启新修订</span>
              </button>
            ) : null}
          </div>

          <button
            type="button"
            className={`bc-deliverable-process-toggle ${isProcessOpen ? "open" : ""}`}
            data-testid="deliverable-process-btn"
            aria-expanded={isProcessOpen}
            onClick={() => toggleTaskProcess(task.task_id)}
          >
            <span>
              更多与习惯
              {reviewCount > 0 ? ` · ${String(reviewCount)}` : ""}
            </span>
            <ChevronDown size={13} className="bc-chevron" />
          </button>
        </div>

        {canReviseInChat && isReviseOpen ? (
          <div className="bc-revise-box">
            <textarea
              className="bc-field-textarea"
              data-testid="revise-feedback-input"
              rows={2}
              placeholder="直接说哪里要改，或点「打开成果」选中段落/表格批注…"
              value={reviseFeedback}
              onChange={(e) => setReviseFeedback(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
              <button
                type="button"
                className="bc-btn sm ghost"
                onClick={() => {
                  setReviseTaskId(null);
                  setReviseFeedback("");
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="bc-btn sm primary"
                data-testid="submit-revise-btn"
                disabled={submittingRevise || reviseFeedback.trim().length === 0}
                onClick={() => {
                  if (!canReviseInChat) return;
                  const trimmedFeedback = reviseFeedback.trim();
                  if (!trimmedFeedback || submittingRevise) return;
                  setSubmittingRevise(true);
                  void onReviseTask(task.task_id, trimmedFeedback)
                    .then(() => {
                      setReviseTaskId(null);
                      setReviseFeedback("");
                    })
                    .finally(() => setSubmittingRevise(false));
                }}
              >
                {submittingRevise
                  ? "提交中…"
                  : `提交修改（生成 v${String(task.revision + 1)}）`}
              </button>
            </div>
          </div>
        ) : null}

        {isProcessOpen ? (
          <div className="bc-deliverable-process-panel">
            {canPromoteOrSchedule ||
            task.status === "waiting_approval" ||
            task.status === "delivered" ||
            task.status === "accepted" ||
            task.apply_status === "applied" ? (
              <div className="bc-deliverable-tray">
                {canPromoteOrSchedule && onOpenPromoteTaskModal ? (
                  <button
                    type="button"
                    className="bc-tray-item"
                    data-testid="promote-task-to-bot-btn"
                    onClick={() => onOpenPromoteTaskModal(task)}
                  >
                    <BookmarkPlus size={13} />
                    <span className="bc-tray-item-title">存为长期助手</span>
                    <span className="bc-tray-item-desc">以后同类的事直接交给它</span>
                  </button>
                ) : null}
                {canPromoteOrSchedule && onOpenScheduleFromTaskModal ? (
                  <button
                    type="button"
                    className="bc-tray-item"
                    data-testid="schedule-from-task-btn"
                    onClick={() => onOpenScheduleFromTaskModal(task)}
                  >
                    <Clock size={13} />
                    <span className="bc-tray-item-title">设为定时任务</span>
                    <span className="bc-tray-item-desc">按周期自动重做这件事</span>
                  </button>
                ) : null}
                {task.status === "waiting_approval" ||
                task.status === "delivered" ||
                task.status === "accepted" ? (
                  <button
                    type="button"
                    className="bc-tray-item"
                    data-testid="handoff-review-btn"
                    disabled={handoffingTaskId === task.task_id}
                    onClick={() => {
                      if (handoffingTaskId === task.task_id) return;
                      setHandoffingTaskId(task.task_id);
                      void Promise.resolve(onHandoffTask(task.task_id)).finally(
                        () => setHandoffingTaskId(null),
                      );
                    }}
                  >
                    <SearchCheck size={13} />
                    <span className="bc-tray-item-title">
                      {handoffingTaskId === task.task_id
                        ? "派发复核中…"
                        : "请另一助手复核"}
                    </span>
                    <span className="bc-tray-item-desc">独立检查要点与疏漏</span>
                  </button>
                ) : null}
                {task.apply_status === "applied" ? (
                  <button
                    type="button"
                    className="bc-tray-item"
                    data-testid="rollback-task-btn"
                    onClick={() => onRollbackTask(task.task_id)}
                  >
                    <RotateCcw size={13} />
                    <span className="bc-tray-item-title">回滚本地变更</span>
                    <span className="bc-tray-item-desc">恢复写入前的文件</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {task.source_project_dir ? (
              <div className="bc-deliverable-source-dir" title={task.source_project_dir}>
                关联本地目录：{task.source_project_dir}
              </div>
            ) : null}

            <TaskReviewsPanel
              task={task}
              compact
              onReviseFromReview={onReviseTask}
              onStopTask={onStopTask}
            />
          </div>
        ) : null}
      </div>
    );
  };

  const isChannelMember = thread.members.some(
    (m) => m.handle === me?.handle,
  );
  const isUnsubscribedPublicChannel =
    thread.thread_kind === "channel" && thread.is_public && !isChannelMember;

  const canPostInThread =
    thread.thread_kind !== "channel" ||
    thread.members.some(
      (m) =>
        m.handle === me?.handle && (m.role === "owner" || m.role === "admin"),
    );

  const isGroupOrChannelAdmin =
    (thread.thread_kind === "group" || thread.thread_kind === "channel") &&
    thread.members.some(
      (m) =>
        m.handle === me?.handle && (m.role === "owner" || m.role === "admin"),
    );
  const canPinInThread =
    thread.thread_kind === "direct" || isGroupOrChannelAdmin;

  const canBindProjectDir =
    !screeningSession &&
    !isGuideDirectThread &&
    (thread.thread_kind === "group" ||
      (thread.thread_kind === "direct" &&
        thread.peer_actor?.kind === "bot" &&
        thread.peer_actor.bot_engine === "local_oar"));
  const showDevHeaderControls =
    devHeaderOpen || Boolean(thread.source_project_dir) || isAutoReviewMode;
  const hasAnyDevHeaderControl = canBindProjectDir || hasMultipleGroupBots;

  const toggleExpandedDocAttachment = (docKey: string): void => {
    setExpandedDocAttKeys((prev) => {
      const next = new Set(prev);
      if (next.has(docKey)) {
        next.delete(docKey);
      } else {
        next.add(docKey);
      }
      return next;
    });
  };

  const isCliMemoryThread =
    Boolean(
      cliMemoryOverview?.memory_thread_id &&
        thread.thread_id === cliMemoryOverview.memory_thread_id,
    ) || isCliMemoryThreadTitle(thread.title);

  const {
    events: cliThreadAllEvents,
    preferences: cliThreadPreferences,
  } = resolveOverviewEventsAndPreferences(cliMemoryOverview);
  const cliThreadPresentCategories = CLI_EVENT_CATEGORY_ORDER.filter((cat) =>
    cliThreadAllEvents.some((event) => event.event_category === cat),
  );
  const effectiveCliThreadFilter: CliEventFilterTab =
    cliThreadEventFilter !== "all" &&
    cliThreadEventFilter !== "scheduled" &&
    !cliThreadAllEvents.some(
      (event) => event.event_category === cliThreadEventFilter,
    )
      ? "all"
      : cliThreadEventFilter;
  const cliThreadFilteredEvents = filterCliEventGroups(
    cliThreadAllEvents,
    effectiveCliThreadFilter,
  );
  const cliThreadScheduledEventCount = cliThreadAllEvents.filter((event) =>
    isCliEventGroupScheduled(event),
  ).length;
  const cliThreadAllTodos = cliThreadAllEvents.flatMap((event) => event.todos);
  const cliThreadScheduledCount = cliThreadAllTodos.filter(
    (item) =>
      item.status === "scheduled" || Boolean(item.linked_schedule_id),
  ).length;
  const cliThreadTotalActiveCount = cliThreadAllTodos.length;
  const pulse = describeCliMemoryPulse(cliMemoryOverview, requestingPulse);
  const triggerPulse = async () => {
    if (!onTriggerCliMemoryPulse || pulse?.busy) return;
    setRequestingPulse(true);
    try {
      await onTriggerCliMemoryPulse();
    } finally {
      setRequestingPulse(false);
    }
  };

  const pulseCallbackMessages = messages.filter((m) =>
    isCliMemoryPulseCallbackMessage(m, isCliMemoryThread),
  );
  const latestPulseCallbackMessage =
    pulseCallbackMessages[pulseCallbackMessages.length - 1] ?? null;
  const hasConversationalCliMessages = messages.some(
    (m) =>
      m.message_kind !== "system" &&
      !isCliMemoryPulseCallbackMessage(m, isCliMemoryThread),
  );
  const effectiveCliChatOpen =
    cliChatLogOpen ||
    hasConversationalCliMessages ||
    localOutboundMessages.length > 0 ||
    Boolean(cursor);

  const handleThreadScheduleIntent = async (
    intent: CliDiscoveredIntentView,
    scheduleInput: CliIntentScheduleInput,
  ): Promise<void> => {
    if (!onScheduleCliIntent) {
      onOpenCliMemoryHub?.("intents");
      return;
    }
    setBusyCliThreadIntentId(intent.intent_id);
    try {
      await Promise.resolve(onScheduleCliIntent(intent, scheduleInput));
    } finally {
      setBusyCliThreadIntentId(null);
    }
  };

  const handleThreadDelegateIntent = async (
    intent: CliDiscoveredIntentView,
    customMessage: string,
  ): Promise<void> => {
    const promptText =
      customMessage.trim() ||
      intent.suggested_prompt.trim() ||
      intent.summary.trim() ||
      intent.title;
    setBusyCliThreadIntentId(intent.intent_id);
    try {
      if (onDelegateCliIntent) {
        await Promise.resolve(onDelegateCliIntent(intent, promptText));
      } else {
        await onSendMessage({
          threadId: thread.thread_id,
          body: promptText,
        });
      }
    } finally {
      setBusyCliThreadIntentId(null);
    }
  };

  const handleThreadUpdateIntentStatus = async (
    intent: CliDiscoveredIntentView,
    nextStatus: CliIntentStatus,
  ): Promise<void> => {
    if (!onUpdateCliIntentStatus) {
      onOpenCliMemoryHub?.("intents");
      return;
    }
    setBusyCliThreadIntentId(intent.intent_id);
    try {
      await Promise.resolve(onUpdateCliIntentStatus(intent, nextStatus));
    } finally {
      setBusyCliThreadIntentId(null);
    }
  };

  const handleThreadChangeIntentTier = async (
    intent: CliDiscoveredIntentView,
    nextTier: CliEntryTier,
  ): Promise<void> => {
    if (!onUpdateCliIntentTier) {
      onOpenCliMemoryHub?.("intents");
      return;
    }
    setBusyCliThreadIntentId(intent.intent_id);
    try {
      await Promise.resolve(onUpdateCliIntentTier(intent, nextTier));
    } finally {
      setBusyCliThreadIntentId(null);
    }
  };

  const selectedCollabMeta =
    COLLAB_MODE_OPTIONS.find((opt) => opt.mode === collabMode) ??
    COLLAB_MODE_OPTIONS[0];

  return (
    <main
      className={`bc-stage bc-im-stage ${isDraggingFiles ? "dragging-files" : ""}`}
      onDragOver={(e) => {
        if (!canPostInThread || privateSource) return;
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setIsDraggingFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setIsDraggingFiles(false);
        }
      }}
      onDrop={(e) => {
        setIsDraggingFiles(false);
        if (!canPostInThread || privateSource) return;
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          void handleUploadSelectedFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Clean 60px Telegram Thread Header (Title + Optional Camp PiP + ⋯ Menu) */}
      <header ref={chatHeaderRef} className="bc-stage-header bc-chat-header">
        {onMobileBackToThreads ? (
          <button
            type="button"
            className="bc-btn sm bc-mobile-back-btn"
            data-testid="mobile-back-to-threads-btn"
            aria-label="返回会话列表"
            title="返回会话列表"
            onClick={onMobileBackToThreads}
          >
            ← 会话
          </button>
        ) : null}
        {onToggleSidebar ? (
          <button
            type="button"
            className={`bc-home-icon-btn bc-desktop-only ${sidebarCollapsed ? "active" : ""}`}
            data-testid="chat-toggle-sidebar-btn"
            title={sidebarCollapsed ? "展开会话侧栏" : "收起会话侧栏，专注当前任务"}
            aria-label={sidebarCollapsed ? "展开会话侧栏" : "收起会话侧栏"}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} strokeWidth={1.75} />
          </button>
        ) : null}
        <button
          type="button"
          className="bc-stage-header-left"
          onClick={() => {
            if (thread.thread_kind === "direct" && thread.peer_actor) {
              onOpenProfile(thread.peer_actor.handle);
            } else {
              onOpenGroupInfo(thread.thread_id);
            }
          }}
          title="点击查看会话成员与资料"
        >
          <Avatar
            hue={thread.avatar_hue}
            emoji={thread.avatar_emoji}
            label={thread.title.replace(/^[^\p{L}\p{N}#@]+/u, "").trim() || thread.title}
            size={32}
            kind={
              thread.thread_kind === "direct"
                ? (thread.peer_actor?.kind ?? "human")
                : thread.thread_kind
            }
            onlineState={thread.peer_actor?.online_state}
            villager={
              minimalistMode
                ? null
                : thread.thread_kind === "direct"
                  ? thread.peer_actor?.villager
                  : undefined
            }
          />
          <span className="bc-chat-identity">
            <span className="bc-stage-title">
              <span>
                {thread.title.replace(/^[^\p{L}\p{N}#@]+/u, "").trim() || thread.title}
              </span>
              {thread.pinned && !thread.is_saved_messages ? (
                <span
                  className="bc-thread-status-badge pin"
                  data-testid="active-thread-pinned-badge"
                  title="已置顶会话"
                  aria-label="已置顶"
                >
                  <Pin size={13} aria-hidden="true" />
                </span>
              ) : null}
              {thread.muted ? (
                <span
                  className="bc-thread-status-badge mute"
                  data-testid="active-thread-muted-badge"
                  title="已开启消息免打扰"
                  aria-label="已免打扰"
                >
                  <BellOff size={13} aria-hidden="true" />
                </span>
              ) : null}
            </span>
            <span
              className={`bc-stage-subtitle ${othersTyping.length > 0 ? "typing" : ""}`}
            >
              {headerSubtitle}
            </span>
          </span>
        </button>

        <div className="bc-stage-actions">
          {isUnsubscribedPublicChannel && onJoinChannel ? (
            <button
              type="button"
              className="bc-btn sm primary"
              data-testid="header-join-channel-btn"
              disabled={joiningChannel}
              onClick={() => {
                if (joiningChannel) return;
                setJoiningChannel(true);
                void Promise.resolve(onJoinChannel(thread.thread_id)).finally(
                  () => setJoiningChannel(false),
                );
              }}
            >
              <span>{joiningChannel ? "订阅中…" : "+ 订阅频道"}</span>
            </button>
          ) : null}
          {onReopenOnboarding ? (
            <button
              type="button"
              className="bc-btn sm ghost bc-desktop-only bc-chat-header-guide-btn"
              data-testid="chat-header-guide-btn"
              style={{ whiteSpace: "nowrap" }}
              title="重新打开 3 步使用引导"
              onClick={onReopenOnboarding}
            >
              <Compass size={14} strokeWidth={1.75} />
              <span>使用引导</span>
            </button>
          ) : null}

          <div className="bc-header-more-wrap">
            <button
              type="button"
              className={`bc-header-more-btn ${headerMoreOpen ? "active" : ""}`}
              data-testid="chat-header-more-btn"
              aria-label="会话操作与协作设置"
              aria-expanded={headerMoreOpen}
              title="会话操作与协作设置"
              onClick={() => {
                const rect = chatHeaderRef.current?.getBoundingClientRect();
                if (rect && rect.bottom > 0) {
                  setHeaderMenuTopPx(Math.round(rect.bottom + 6));
                }
                setHeaderMoreOpen((prev) => !prev);
              }}
            >
              <MoreHorizontal size={18} />
            </button>

            {headerMoreOpen ? (
              <>
                <div
                  className="bc-header-more-scrim"
                  style={{ position: "fixed", inset: 0, zIndex: 115 }}
                  onClick={() => setHeaderMoreOpen(false)}
                />
                <div
                  className="bc-header-more-popover bc-header-more-menu"
                  data-testid="chat-header-more-menu"
                  style={
                    headerMenuTopPx !== null
                      ? ({
                          "--bc-mobile-popover-top": `${String(headerMenuTopPx)}px`,
                        } as CSSProperties)
                      : undefined
                  }
                >
                  {(thread.thread_kind === "group" ||
                    (thread.thread_kind as string) === "supergroup") &&
                  (hasGroupBots ||
                    thread.shared_bot_policy === "group_draft_owner_approve") &&
                  !screeningSession ? (
                    <div
                      className="bc-header-policy-card"
                      data-testid="shared-bot-policy-banner"
                    >
                      <div>
                        🟢 群成员可直接请助理起草与提修改 · 🔒 确认写回/对外执行由负责人拍板
                      </div>
                      {thread.authority_owner_handle ? (
                        <div className="bc-header-policy-owner">
                          负责人：@{thread.authority_owner_handle}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {!thread.is_saved_messages && onToggleThreadPrefs ? (
                    <>
                      <button
                        type="button"
                        className="bc-rail-menu-item bc-touch-menu-item bc-dropdown-item"
                        data-testid="chat-menu-pin-thread-btn"
                        style={{ minHeight: 44 }}
                        onClick={() => {
                          setHeaderMoreOpen(false);
                          void onToggleThreadPrefs(thread.thread_id, {
                            pinned: !thread.pinned,
                          });
                        }}
                      >
                        <span className="bc-rail-menu-label">
                          <Pin size={16} aria-hidden="true" />
                          {thread.pinned ? "取消置顶" : "置顶会话"}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="bc-rail-menu-item bc-touch-menu-item bc-dropdown-item"
                        data-testid="chat-menu-mute-thread-btn"
                        style={{ minHeight: 44 }}
                        onClick={() => {
                          setHeaderMoreOpen(false);
                          void onToggleThreadPrefs(thread.thread_id, {
                            muted: !thread.muted,
                          });
                        }}
                      >
                        <span className="bc-rail-menu-label">
                          <BellOff size={16} aria-hidden="true" />
                          {thread.muted ? "取消免打扰" : "消息免打扰"}
                        </span>
                      </button>
                    </>
                  ) : null}

                  {thread.thread_kind === "group" && !screeningSession ? (
                    <button
                      type="button"
                      className="bc-rail-menu-item"
                      data-testid="invite-members-btn"
                      onClick={() => {
                        setHeaderMoreOpen(false);
                        onOpenInviteModal(thread.thread_id);
                      }}
                    >
                      <span className="bc-rail-menu-label">
                        <UserPlus
                          size={14}
                          style={{ verticalAlign: "middle", marginRight: 6 }}
                        />
                        <span>邀请</span>
                        <span>成员或助手</span>
                      </span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="bc-rail-menu-item"
                    data-testid="toggle-workspace-drawer-btn"
                    onClick={() => {
                      setHeaderMoreOpen(false);
                      onToggleWorkspaceDrawer();
                    }}
                  >
                    <span className="bc-rail-menu-label">
                      <FolderKanban
                        size={14}
                        style={{ verticalAlign: "middle", marginRight: 6 }}
                      />
                      <span>对接中心</span>
                      <span>与成果列表</span>
                    </span>
                  </button>

                  {hasGroupBots && !screeningSession ? (
                    <button
                      type="button"
                      className={`bc-rail-menu-item bc-bot-mode-btn ${isSmartBotMode ? "smart" : "mention-only"}`}
                      data-testid="group-bot-mode-btn"
                      data-bot-mode={isSmartBotMode ? "smart" : "mention_only"}
                      disabled={togglingBotMode}
                      title={
                        isSmartBotMode
                          ? "直接提问由群内就绪 Bot 协同回应；点击切换为仅 @助理 触发"
                          : "仅在 @助理 或引用回复时回应；点击开启智能接话"
                      }
                      onClick={() => {
                        if (togglingBotMode) return;
                        const nextMode: PlatformThreadBotMode = isSmartBotMode
                          ? "mention_only"
                          : "smart";
                        setTogglingBotMode(true);
                        void Promise.resolve(
                          onToggleGroupBotMode(thread.thread_id, nextMode),
                        ).finally(() => setTogglingBotMode(false));
                      }}
                    >
                      <span className="bc-rail-menu-label">群内自动接话模式</span>
                      <span
                        className="bc-rail-menu-pill"
                        aria-label={isSmartBotMode ? "🤖 智能接话" : "🔕 仅 @ 触发"}
                      >
                        {isSmartBotMode ? "智能接话" : "仅 @ 触发"}
                      </span>
                    </button>
                  ) : null}

                  {hasAnyDevHeaderControl ? (
                    <button
                      type="button"
                      className={`bc-rail-menu-item ${showDevHeaderControls ? "active" : ""}`}
                      data-testid="toggle-dev-header-btn"
                      onClick={() => setDevHeaderOpen((prev) => !prev)}
                    >
                      <span className="bc-rail-menu-label">
                        <Settings2
                          size={13}
                          style={{ verticalAlign: "middle", marginRight: 6 }}
                        />
                        <span>本地目录与多助手互审</span>
                      </span>
                      <span className="bc-rail-menu-pill">
                        {showDevHeaderControls ? "收起" : "展开"}
                      </span>
                    </button>
                  ) : null}

                  {showDevHeaderControls && hasAnyDevHeaderControl ? (
                    <div className="bc-header-dev-subpanel">
                      {canBindProjectDir ? (
                        <button
                          type="button"
                          className={`bc-btn sm bc-project-dir-btn ${thread.source_project_dir ? "bound" : ""}`}
                          data-testid="bind-project-dir-btn"
                          title={
                            thread.source_project_dir
                              ? `已绑定本机项目目录：${thread.source_project_dir}`
                              : "绑定本机目录以支持本地文件读写"
                          }
                          onClick={() => {
                            setHeaderMoreOpen(false);
                            onOpenBindProjectDirModal(thread);
                          }}
                        >
                          <FolderGit2 size={14} />
                          <span>
                            {thread.source_project_dir
                              ? basenameFromPath(thread.source_project_dir)
                              : "绑定本地目录"}
                          </span>
                        </button>
                      ) : null}
                      {hasMultipleGroupBots ? (
                        <button
                          type="button"
                          className={`bc-btn sm bc-collab-mode-btn ${isAutoReviewMode ? "active" : ""}`}
                          data-testid="group-collab-mode-btn"
                          data-collab-mode={isAutoReviewMode ? "auto_review" : "off"}
                          disabled={togglingCollabMode}
                          onClick={() => {
                            if (togglingCollabMode) return;
                            const nextMode: PlatformThreadCollabMode =
                              isAutoReviewMode ? "off" : "auto_review";
                            setTogglingCollabMode(true);
                            void Promise.resolve(
                              onToggleGroupCollabMode(thread.thread_id, nextMode),
                            ).finally(() => setTogglingCollabMode(false));
                          }}
                        >
                          <Handshake size={13} />
                          <span>
                            {isAutoReviewMode ? "自动互审已开" : "开启自动互审"}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </header>

      {onOpenCliMemoryHub && isCliMemoryThread ? (
        <div
          className="bc-cli-memory-thread-bar"
          data-testid="cli-memory-thread-bar"
        >
          <div className="bc-cli-memory-thread-summary">
            <span
              className={`bc-status-dot ${
                pulse?.phase === "failed"
                  ? "missing"
                  : pulse?.busy
                    ? "warn"
                    : runnerOnline
                      ? "ready"
                      : "missing"
              }`}
              aria-hidden="true"
            />
            <BrainCircuit size={14} strokeWidth={1.75} aria-hidden="true" />
            {pulse ? (
              <span
                className={`bc-cli-pulse-status ${pulse.phase}`}
                data-testid="cli-thread-pulse-status"
                role={pulse.phase === "failed" ? "alert" : "status"}
              >
                <strong>{pulse.title}</strong>
                {pulse.detail ? <span>{pulse.detail}</span> : null}
              </span>
            ) : (
              <span>
                我的小本本 · {cliThreadAllEvents.length} 个事件 / 共 {cliThreadTotalActiveCount} 项待办 / 到点自动盯 {cliThreadScheduledCount} 项
              </span>
            )}
          </div>
          <div className="bc-cli-memory-thread-actions">
            <button
              type="button"
              className="bc-btn sm"
              data-testid="cli-thread-open-triggers-btn"
              onClick={() => onOpenCliMemoryHub("intents")}
            >
              <Clock size={13} strokeWidth={1.8} />
              <span>全部记事贴</span>
            </button>
            <button
              type="button"
              className="bc-btn sm"
              data-testid="cli-thread-open-schedule-btn"
              onClick={() => onOpenCliMemoryHub("schedule")}
            >
              <span>几点整理</span>
            </button>
            <button
              type="button"
              className="bc-btn sm"
              data-testid="cli-thread-open-memory-btn"
              onClick={() => onOpenCliMemoryHub("memory")}
            >
              <FileText size={13} strokeWidth={1.8} />
              <span>翻看 MEMORY.md</span>
            </button>
            {onTriggerCliMemoryPulse ? (
              <button
                type="button"
                className={pulse?.phase === "failed" ? "bc-btn sm primary" : "bc-btn sm ghost"}
                data-testid="cli-thread-pulse-now-btn"
                disabled={pulse?.busy}
                onClick={() => void triggerPulse()}
              >
                <RefreshCw size={13} strokeWidth={1.8} />
                <span>{pulse?.button ?? "顺手整理一下"}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {coachOverlayVisible && coachBarState?.active && onCloseCoachBar ? (
        <OnboardingCoachBar
          state={coachBarState}
          onClose={() => {
            setCoachOverlayVisible(false);
            onCloseCoachBar();
          }}
          {...(onReopenOnboarding ? { onReopen: onReopenOnboarding } : {})}
        />
      ) : null}

      {/* Interactive 3-Step Onboarding Card for @guide (hidden once onboarding is completed) */}
      {isGuideDirectThread && !onboardingState?.is_all_completed ? (
        <section
          className="bc-guide-onboarding-card"
          data-testid="guide-onboarding-card"
        >
          <div className="bc-guide-card-top">
            <div className="bc-guide-card-title-row">
              <span className="bc-guide-card-title">
                <Compass size={17} aria-hidden="true" /> 1 分钟上手 · AI 帮你做信息初筛
              </span>
              <span className="bc-guide-progress-pill">
                已完成 {String(onboardingState?.completed_count ?? 0)} / 3 步
              </span>
              {onOpenSetupWizard ? (
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="guide-open-setup-wizard-btn"
                  onClick={onOpenSetupWizard}
                >
                  连接电脑上的助手（可跳过）
                </button>
              ) : null}
            </div>
            <div className="bc-guide-progress-track" aria-hidden="true">
              <div
                className="bc-guide-progress-fill"
                style={{
                  width: `${String(
                    Math.round(((onboardingState?.completed_count ?? 0) / 3) * 100),
                  )}%`,
                }}
              />
            </div>
          </div>

          <div className="bc-guide-steps-grid">
            <div className={`bc-guide-step-box ${onboardingState?.step1_demo_done ? "done" : ""}`}>
              <div className="bc-guide-step-head">
                <CheckCircle2
                  size={15}
                  color={
                    onboardingState?.step1_demo_done
                      ? "var(--accent-green)"
                      : "var(--text-muted)"
                  }
                />
                <span>Step 1 · 30秒体验「大锅饭 vs 月子餐」AI 初筛</span>
              </div>
              <div className="bc-guide-step-actions">
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="guide-try-mismatch-btn"
                  disabled={guideActionBusy !== null}
                  onClick={() => {
                    if (!onRunOnboardingAction || guideActionBusy) return;
                    setGuideActionBusy("try_mismatch_demo");
                    void onRunOnboardingAction("try_mismatch_demo").finally(() =>
                      setGuideActionBusy(null),
                    );
                  }}
                >
                  {guideActionBusy === "try_mismatch_demo"
                    ? "试演中..."
                    : "👩‍🍳 试演：我演月子餐厨师去应聘"}
                </button>
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="guide-try-match-btn"
                  disabled={guideActionBusy !== null}
                  onClick={() => {
                    if (!onRunOnboardingAction || guideActionBusy) return;
                    setGuideActionBusy("try_match_demo");
                    void onRunOnboardingAction("try_match_demo").finally(() =>
                      setGuideActionBusy(null),
                    );
                  }}
                >
                  {guideActionBusy === "try_match_demo"
                    ? "试演中..."
                    : "👨‍🍳 试演：我演10年大锅菜主厨去应聘"}
                </button>
              </div>
            </div>

            <div className={`bc-guide-step-box ${onboardingState?.step2_bot_adopted ? "done" : ""}`}>
              <div className="bc-guide-step-head">
                <CheckCircle2
                  size={15}
                  color={
                    onboardingState?.step2_bot_adopted
                      ? "var(--accent-green)"
                      : "var(--text-muted)"
                  }
                />
                <span>Step 2 · 10秒领养你的第一个专属助理</span>
              </div>
              <div className="bc-guide-step-actions">
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="guide-go-adopt-btn"
                  onClick={() => onGoAdoptBot?.()}
                >
                  ✨ 选卡片 10 秒领养
                </button>
                <button
                  type="button"
                  className="bc-btn sm"
                  data-testid="guide-prefill-create-btn"
                  onClick={() => {
                    onChangeDraft(
                      thread.thread_id,
                      "帮我建一个需求对接与预约接待助理，优先核清合作范围和交付时间，明显不符礼貌婉拒",
                    );
                    textareaRef.current?.focus();
                  }}
                >
                  💬 一句话让引导助手帮我建
                </button>
              </div>
            </div>

            <div className={`bc-guide-step-box ${onboardingState?.step3_post_published ? "done" : ""}`}>
              <div className="bc-guide-step-head">
                <CheckCircle2
                  size={15}
                  color={
                    onboardingState?.step3_post_published
                      ? "var(--accent-green)"
                      : "var(--text-muted)"
                  }
                />
                <span>Step 3 · 发一条带「AI 帮我初筛」的需求帖</span>
              </div>
              <div className="bc-guide-step-actions">
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="guide-go-post-btn"
                  onClick={() =>
                    onGoPublishScreeningPost?.(
                      onboardingState?.adopted_bot?.handle ?? null,
                    )
                  }
                >
                  📢 去发一条初筛需求帖
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Screening Thread Top Status & 1-Click Human Takeover Bar */}
      {screeningSession ? (
        <section
          className={`bc-screening-thread-bar status-${screeningSession.status}`}
          data-testid="screening-thread-bar"
        >
          <div className="bc-screening-bar-main">
            <div className="bc-screening-bar-top">
              <span className={`bc-scr-status-pill ${screeningSession.status}`}>
                {screeningSession.status === "matched"
                  ? !isScreeningHost || isScreeningApplicant
                    ? "✅ 已通过初筛 · 等待对方主理人接手"
                    : "✅ 高度匹配 · 推荐本人接手"
                  : screeningSession.status === "mismatched"
                    ? "❌ 方向不符 · AI 已礼貌说明"
                    : screeningSession.status === "handed_off"
                      ? "🤝 真人已接手直聊"
                      : screeningSession.status === "declined"
                        ? "🗂️ 已礼貌婉拒归档"
                        : screeningSession.status === "borderline"
                          ? !isScreeningHost || isScreeningApplicant
                            ? "⏳ 对方主理人正在确认中"
                            : "🤔 部分匹配 · 待人工确认"
                          : "⏳ AI 助理正在了解情况"}
              </span>
              {isScreeningHost && screeningSession.match_score !== null ? (
                <span className="bc-scr-score-chip">
                  匹配度 {String(screeningSession.match_score)} 分
                </span>
              ) : null}
              <span className="bc-scr-source-label">
                {screeningSession.source_post_title || screeningSession.title}
              </span>
            </div>
            {isScreeningHost && screeningSession.reason_summary ? (
              <div className="bc-screening-bar-reason">
                {screeningSession.reason_summary}
              </div>
            ) : null}
          </div>

          <div className="bc-screening-bar-actions">
            {isScreeningHost &&
            screeningSession.status !== "handed_off" &&
            screeningSession.status !== "declined" ? (
              <>
                <button
                  type="button"
                  className="bc-btn sm success"
                  data-testid="thread-takeover-btn"
                  disabled={screeningActionBusy}
                  onClick={() => {
                    if (!onTakeoverScreening || screeningActionBusy) return;
                    setScreeningActionBusy(true);
                    void onTakeoverScreening(screeningSession.session_id).finally(
                      () => setScreeningActionBusy(false),
                    );
                  }}
                >
                  <Handshake size={14} />
                  <span>
                    {screeningActionBusy ? "接手中..." : "本人一键接手直聊"}
                  </span>
                </button>
                {onDeclineScreening ? (
                  <button
                    type="button"
                    className="bc-btn sm"
                    disabled={screeningActionBusy}
                    onClick={() => {
                      if (screeningActionBusy) return;
                      setScreeningActionBusy(true);
                      void onDeclineScreening(screeningSession.session_id).finally(
                        () => setScreeningActionBusy(false),
                      );
                    }}
                  >
                    礼貌婉拒
                  </button>
                ) : null}
              </>
            ) : null}
            {isScreeningHost && onJumpToScreeningCenter ? (
              <button
                type="button"
                className="bc-btn sm"
                onClick={onJumpToScreeningCenter}
              >
                📋 对接中心
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {thread.pinned_message ? (
        <div
          className="bc-pinned-banner"
          data-testid="pinned-message-banner"
          onClick={() => scrollToMessage(thread.pinned_message?.message_id ?? "")}
        >
          <div className="bc-pinned-banner-body">
            <Pin size={14} color="var(--accent-sky)" style={{ flexShrink: 0 }} />
            <span className="bc-pinned-label">置顶消息</span>
            <span className="bc-pinned-author">
              {thread.pinned_message.sender_display_name}:
            </span>
            <span className="bc-pinned-text">
              {thread.pinned_message.body_preview}
            </span>
          </div>
          {canPinInThread ? (
            <button
              type="button"
              className="bc-hover-btn"
              title="取消置顶"
              onClick={(e) => {
                e.stopPropagation();
                void onPinMessage(thread.thread_id, null);
              }}
            >
              <X size={14} />
            </button>
          ) : null}
        </div>
      ) : null}

      {messageWindow && (messageWindow.hasOlder || inHistory || (cursor && cursor.kind !== "latest")) ? (
        <nav className="bc-message-pages" aria-label="会话历史">
          {messageWindow.hasOlder && messages[0] ? (
            <button type="button" data-testid="im-page-before" onClick={() => {
              const first = messages[0];
              if (first) onMessagePage(thread.thread_id, { kind: "before", seq: first.seq });
            }}>更早消息</button>
          ) : null}
          {inHistory ? (
            <button type="button" data-testid="im-page-after" onClick={() => {
              const last = messages.at(-1);
              if (last) onMessagePage(thread.thread_id, { kind: "after", seq: last.seq });
            }}>后续消息</button>
          ) : null}
          {cursor && cursor.kind !== "latest" ? (
            <button type="button" data-testid="im-page-latest" onClick={() =>
              onMessagePage(thread.thread_id, { kind: "latest" })}>
              回到最新{inHistory && thread.unread_count ? ` (${String(thread.unread_count)})` : ""}
            </button>
          ) : null}
        </nav>
      ) : null}

      {/* Message Stream (or Airy Interactive Intent Card Feed inside CLI Memory Callback Thread) */}
      <div
        className={`bc-chat-canvas ${isCliMemoryThread ? "bc-cli-memory-feed-canvas" : ""}`}
        ref={listRef}
        data-testid="im-message-list"
      >
        {(() => {
          const renderMessageRows = () => (
            <>
              {messages.length === 0 ? (
                <div className="bc-chat-empty">
                  {isSavedMessagesThread ? (
                    <>
                      <Bookmark size={24} strokeWidth={1.8} aria-hidden="true" />
                      <h2>把常用资料留在这里</h2>
                      <p>保存项目介绍、报价或备忘，聊天和发帖时可以直接引用。</p>
                    </>
                  ) : (
                    <p>
                      {isCliMemoryThread
                        ? "在下方直接发消息与本机 CLI 对话，补充近期事项或更新记忆账本。"
                        : "直接拖入参考资料，或用一句话告诉助手你想整理什么吧！"}
                    </p>
                  )}
                </div>
              ) : (
                messages.map((msg) => {
                  if (msg.message_kind === "system") {
                    return (
                      <div
                        key={msg.message_id}
                        className={`bc-system-pill ${highlightedMessageId === msg.message_id ? "highlighted" : ""}`}
                        data-msg-id={msg.message_id}
                      >
                        {msg.body}
                      </div>
                    );
                  }

                  const isMine = msg.sender.handle === me?.handle;
                  const isRetracted = msg.is_retracted === true;
                  const isPinnedThis =
                    thread.pinned_message?.message_id === msg.message_id;
                  const isHighlighted = highlightedMessageId === msg.message_id;
                  const isEditingThis = editingMessageId === msg.message_id;
                  const isHoverMoreOpen = hoverMoreMsgId === msg.message_id;

                  // Collapse notebook callback updates into a clean single-line receipt!
                  if (
                    !isRetracted &&
                    isCliMemoryPulseCallbackMessage(msg, isCliMemoryThread)
                  ) {
                    const receiptSummary = buildCliMemoryPulseReceiptSummary(
                      msg,
                      cliMemoryOverview,
                    );
                    const fallbackLedgerKey = `${msg.message_id}::botcamp_memory`;
                    const isFallbackLedgerExpanded =
                      expandedDocAttKeys.has(fallbackLedgerKey);
                    const memoryAttachment = msg.attachments.find((att) =>
                      isBotcampMemoryAttachment(att),
                    );
                    return (
                      <div
                        key={msg.message_id}
                        className={`bc-msg-row other bc-msg-row-pulse-receipt ${isHighlighted ? "highlighted" : ""}`}
                        data-msg-id={msg.message_id}
                        data-testid={`msg-${msg.message_id}`}
                      >
                        <div
                          className="bc-cli-pulse-receipt"
                          data-testid="cli-memory-pulse-receipt"
                        >
                          <div className="bc-cli-pulse-receipt-main">
                            <span
                              className="bc-cli-pulse-receipt-dot"
                              aria-hidden="true"
                            />
                            <span className="bc-cli-pulse-receipt-text">
                              {receiptSummary}
                            </span>
                            <span className="bc-cli-pulse-receipt-time">
                              {formatShortTime(msg.created_at)}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="bc-cli-pulse-receipt-btn"
                            data-testid={`cli-pulse-open-ledger-btn-${msg.message_id}`}
                            onClick={() => {
                              if (onOpenCliMemoryHub) {
                                onOpenCliMemoryHub("memory");
                              } else {
                                toggleExpandedDocAttachment(fallbackLedgerKey);
                              }
                            }}
                          >
                            <FileText size={13} strokeWidth={1.8} />
                            <span>翻看小本本 (MEMORY.md)</span>
                          </button>
                        </div>
                        {!onOpenCliMemoryHub &&
                        isFallbackLedgerExpanded &&
                        memoryAttachment?.content ? (
                          <div className="bc-doc-preview-expanded">
                            <MarkdownBody
                              text={stripBotcampMemoryIndexBlock(
                                memoryAttachment.content,
                              )}
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  }

                  const hasHeroDeliverable = Boolean(
                    msg.task_card &&
                      msg.task_card.artifacts.length > 0 &&
                      msg.streaming_state !== "streaming",
                  );
                  const collapseBodyAboveCard =
                    hasHeroDeliverable &&
                    shouldCollapseTaskMessageBody(msg.body);
                  const isBodyExpanded = expandedBodyMsgIds.has(msg.message_id);

                  return (
                    <div
                      key={msg.message_id}
                      className={`bc-msg-row ${isMine ? "mine" : "other"} ${isHighlighted ? "highlighted" : ""}`}
                      data-msg-id={msg.message_id}
                      data-testid={`msg-${msg.message_id}`}
                    >
                      {!isMine ? (
                        <Avatar
                          hue={msg.sender.avatar_hue}
                          emoji={msg.sender.avatar_emoji}
                          label={msg.sender.display_name}
                          size={28}
                          kind={msg.sender.kind}
                          onlineState={msg.sender.online_state}
                          villager={minimalistMode ? null : msg.sender.villager}
                          onClick={() => onOpenProfile(msg.sender.handle)}
                          title={`查看 ${msg.sender.display_name} 主页`}
                        />
                      ) : null}

                      <div className="bc-bubble-wrap">
                        {/* Hover quick action bar */}
                        {!isRetracted ? (
                          <div
                            className={`bc-hover-bar ${isHoverMoreOpen ? "expanded" : ""}`}
                          >
                            {(isHoverMoreOpen
                              ? QUICK_EMOJIS
                              : QUICK_EMOJIS.slice(0, 1)
                            ).map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                className="bc-hover-btn"
                                title={`添加 ${emoji}`}
                                aria-label={`添加 ${emoji}`}
                                onClick={() =>
                                  onReactMessage(msg.message_id, emoji)
                                }
                              >
                                {emoji}
                              </button>
                            ))}
                            <button
                              type="button"
                              className="bc-hover-btn"
                              disabled={Boolean(privateSource)}
                              aria-label="引用回复"
                              title="引用回复"
                              onClick={() => {
                                setReplyTarget(msg);
                                textareaRef.current?.focus();
                              }}
                            >
                              <CornerUpLeft size={13} />
                            </button>
                            {thread.thread_kind !== "group" && (
                            <button
                              type="button"
                              className="bc-hover-btn"
                              data-testid="save-message-btn"
                              title="收入「我的收藏」"
                              onClick={() =>
                                void onCollectMessageToSaved(msg.message_id)
                              }
                            >
                              <Star size={13} />
                            </button>
                            )}
                            <button
                              type="button"
                              className={`bc-hover-btn ${isHoverMoreOpen ? "active" : ""}`}
                              data-testid="msg-hover-more-btn"
                              aria-expanded={isHoverMoreOpen}
                              aria-label="更多操作"
                              title="更多操作"
                              onClick={e => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setMenuPosition({
                                  left: Math.max(8, Math.min(window.innerWidth - 174, rect.left - 60)),
                                  top: Math.max(8, Math.min(window.innerHeight - 195, rect.bottom + 4)),
                                });
                                setHoverMoreMsgId(isHoverMoreOpen ? null : msg.message_id);
                              }}
                            >
                              <MoreHorizontal size={13} />
                            </button>
                            {isHoverMoreOpen && thread.thread_kind === "group" && (
                              <div className="bc-draft-menu" style={menuPosition} onClick={() => setHoverMoreMsgId(null)}>
                                <button disabled={sending || uploadingFiles || msg.streaming_state !== "final" || !msg.body.trim()}
                                  onClick={() => {
                                    setEditingMessageId(null);
                                    setQuote(msg);
                                  }}>问我的 Agent</button>
                                <button data-testid="save-message-btn" onClick={() => void onCollectMessageToSaved(msg.message_id)}>收藏</button>
                                <button data-testid="pin-message-btn" disabled={!canPinInThread}
                                  onClick={() => void onPinMessage(thread.thread_id, isPinnedThis ? null : msg.message_id)}>
                                  {isPinnedThis ? "取消置顶" : "置顶"}
                                </button>
                                <button onClick={() => void navigator.clipboard.writeText(msg.body).catch(() => onNotifyError?.("复制失败"))}>复制</button>
                              </div>
                            )}
                            {isHoverMoreOpen && thread.thread_kind !== "group" && canPinInThread ? (
                              <button
                                type="button"
                                className="bc-hover-btn"
                                data-testid="pin-message-btn"
                                title={
                                  isPinnedThis ? "取消置顶" : "置顶此消息"
                                }
                                onClick={() =>
                                  void onPinMessage(
                                    thread.thread_id,
                                    isPinnedThis ? null : msg.message_id,
                                  )
                                }
                              >
                                <Pin size={13} />
                              </button>
                            ) : null}
                            {isHoverMoreOpen &&
                            isMine && !privateSource &&
                            msg.streaming_state !== "streaming" ? (
                              <button
                                type="button"
                                className="bc-hover-btn"
                                data-testid="edit-message-btn"
                                title="编辑消息"
                                onClick={() => {
                                  setHoverMoreMsgId(null);
                                  setEditingMessageId(msg.message_id);
                                  setEditingDraft(msg.body);
                                }}
                              >
                                <Pencil size={13} />
                              </button>
                            ) : null}
                            {isHoverMoreOpen &&
                            (isMine || isGroupOrChannelAdmin) &&
                            msg.streaming_state !== "streaming" ? (
                              <button
                                type="button"
                                className="bc-hover-btn"
                                data-testid="retract-message-btn"
                                title="撤回消息（物理抹除内容）"
                                onClick={() =>
                                  void onRetractMessage(msg.message_id)
                                }
                              >
                                <Undo2 size={13} />
                              </button>
                            ) : null}
                          </div>
                        ) : null}

                        <div
                          className={`bc-bubble ${isRetracted ? "retracted" : ""}`}
                        >
                          {!isMine ? (
                            <div className="bc-bubble-sender">
                              <span
                                className="bc-sender-name"
                                style={{
                                  color: "var(--text-primary)",
                                  fontWeight: 650,
                                }}
                                onClick={() =>
                                  onOpenProfile(msg.sender.handle)
                                }
                              >
                                {msg.sender.display_name}
                              </span>
                              {msg.sender.kind === "bot" ? (
                                <span className="bc-sender-role">
                                  {msg.sender.role_title || "智能助手"}
                                </span>
                              ) : (
                                <span className="bc-sender-handle">
                                  @{msg.sender.handle}
                                </span>
                              )}
                              <span className="bc-sender-time">
                                {formatShortTime(msg.created_at)}
                              </span>
                            </div>
                          ) : null}

                          {!isRetracted && msg.reply_to ? (
                            <div
                              className="bc-reply-quote"
                              onClick={() =>
                                scrollToMessage(
                                  msg.reply_to?.message_id ?? "",
                                )
                              }
                            >
                              <div className="bc-reply-quote-author">
                                {msg.reply_to.sender_display_name} (@
                                {msg.reply_to.sender_handle})
                              </div>
                              <div className="bc-reply-quote-body">
                                {stripMarkdownToPlainText(
                                  msg.reply_to.body_preview,
                                )}
                              </div>
                            </div>
                          ) : null}

                          {!isRetracted && msg.forwarded_message ? (
                            <div className="bc-forwarded-card">
                              <div className="bc-forwarded-label">
                                <Forward size={12} />
                                <span>
                                  收藏自「{msg.forwarded_message.thread_title}」
                                  · {msg.forwarded_message.sender_display_name}{" "}
                                  (@
                                  {msg.forwarded_message.sender_handle})
                                </span>
                              </div>
                              <div className="bc-forwarded-body">
                                {msg.forwarded_message.body_preview}
                              </div>
                            </div>
                          ) : null}

                          {!isRetracted && msg.forwarded_post ? (
                            <div
                              className="bc-forwarded-card"
                              style={{ cursor: "pointer" }}
                              onClick={() =>
                                onJumpToPlazaPost(
                                  msg.forwarded_post?.post_id ?? "",
                                )
                              }
                            >
                              <div className="bc-forwarded-label">
                                <Forward size={12} />
                                <span>
                                  转发自广场 ·{" "}
                                  {msg.forwarded_post.author_display_name} (@
                                  {msg.forwarded_post.author_handle})
                                </span>
                              </div>
                              {msg.forwarded_post.title ? (
                                <div className="bc-forwarded-title">
                                  {msg.forwarded_post.title}
                                </div>
                              ) : null}
                              <div className="bc-forwarded-body">
                                {msg.forwarded_post.body_preview}
                              </div>
                              {msg.forwarded_post.artifact ? (
                                <div
                                  style={{
                                    marginTop: 6,
                                    fontSize: "11.5px",
                                    color: "var(--ui-accent)",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 5,
                                  }}
                                >
                                  <FileText size={13} />
                                  <span>
                                    附带文档：
                                    {msg.forwarded_post.artifact.filename}
                                  </span>
                                </div>
                              ) : null}
                              {(() => {
                                const fwdTemplate =
                                  msg.forwarded_post.reusable_template ??
                                  reusableTemplatesByPostId?.[
                                    msg.forwarded_post.post_id
                                  ] ??
                                  null;
                                if (!fwdTemplate || !onOpenTemplateModal)
                                  return null;
                                return (
                                  <div style={{ marginTop: 8 }}>
                                    <button
                                      type="button"
                                      className="bc-btn sm success"
                                      data-testid="try-this-template-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenTemplateModal(fwdTemplate);
                                      }}
                                    >
                                      <span>✨ 照这个做</span>
                                    </button>
                                  </div>
                                );
                              })()}
                            </div>
                          ) : !isRetracted &&
                            (msg.forwarded_post_deleted === true ||
                              Boolean(msg.forwarded_post_id) ||
                              (msg.message_kind === "forward" &&
                                !msg.forwarded_message)) ? (
                            <div
                              className="bc-forwarded-card bc-forwarded-card-deleted"
                              data-testid="deleted-forwarded-post-card"
                            >
                              <div className="bc-forwarded-label">
                                <Forward size={12} />
                                <span>转发动态</span>
                              </div>
                              <div className="bc-forwarded-deleted-body">
                                该动态已被作者删除
                              </div>
                            </div>
                          ) : null}

                          {isRetracted ? (
                            <div className="bc-retracted-body">
                              一条消息已撤回
                            </div>
                          ) : isEditingThis ? (
                            <div className="bc-inline-edit-box">
                              <textarea
                                className="bc-field-textarea"
                                data-testid="edit-message-input"
                                rows={2}
                                value={editingDraft}
                                onChange={(e) =>
                                  setEditingDraft(e.target.value)
                                }
                              />
                              <div
                                style={{
                                  display: "flex",
                                  justifyContent: "flex-end",
                                  gap: 6,
                                }}
                              >
                                <button
                                  type="button"
                                  className="bc-btn sm"
                                  onClick={() => {
                                    setEditingMessageId(null);
                                    setEditingDraft("");
                                  }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  className="bc-btn sm primary"
                                  data-testid="save-edit-message-btn"
                                  disabled={
                                    savingEdit ||
                                    editingDraft.trim().length === 0
                                  }
                                  onClick={() => {
                                    const trimmedEdit = editingDraft.trim();
                                    if (!trimmedEdit || savingEdit) return;
                                    setSavingEdit(true);
                                    void onEditMessage(
                                      msg.message_id,
                                      trimmedEdit,
                                    )
                                      .then(() => {
                                        setEditingMessageId(null);
                                        setEditingDraft("");
                                      })
                                      .finally(() => setSavingEdit(false));
                                  }}
                                >
                                  {savingEdit ? "保存中..." : "保存修改"}
                                </button>
                              </div>
                            </div>
                          ) : !isRetracted &&
                            !msg.forwarded_post &&
                            (msg.forwarded_post_deleted === true ||
                              Boolean(msg.forwarded_post_id) ||
                              (msg.message_kind === "forward" &&
                                !msg.forwarded_message)) &&
                            (msg.body.startsWith("转发动态：") ||
                              msg.body.trim().startsWith("转发动态：") ||
                              msg.body.trim().startsWith("转发动态:")) ? null : collapseBodyAboveCard &&
                            !isBodyExpanded ? (
                            <div className="bc-bubble-summary-collapse">
                              <p className="bc-bubble-summary-text">
                                {firstCleanParagraph(msg.body)}
                              </p>
                              <button
                                type="button"
                                className="bc-summary-toggle-btn"
                                data-testid="toggle-full-msg-body-btn"
                                onClick={() =>
                                  toggleExpandedMessageBody(msg.message_id)
                                }
                              >
                                查看完整说明 ▾
                              </button>
                            </div>
                          ) : (
                            <>
                              <MarkdownBody
                                text={msg.body}
                                onClickMention={onOpenProfile}
                                streaming={msg.streaming_state === "streaming"}
                              />
                              {collapseBodyAboveCard && isBodyExpanded ? (
                                <button
                                  type="button"
                                  className="bc-summary-toggle-btn"
                                  onClick={() =>
                                    toggleExpandedMessageBody(msg.message_id)
                                  }
                                >
                                  收起完整说明 ▴
                                </button>
                              ) : null}
                            </>
                          )}

                          {msg.streaming_state === "streaming" ? (
                            <div className="bc-streaming-stop-bar">
                              <button
                                type="button"
                                className="bc-btn sm danger"
                                data-testid="stop-bot-btn"
                                onClick={() => {
                                  if (msg.task_card) {
                                    onStopTask(msg.task_card.task_id);
                                  } else {
                                    onStopMessage(msg.message_id);
                                  }
                                }}
                              >
                                <Square size={12} />
                                <span>停止</span>
                              </button>
                            </div>
                          ) : null}

                          {!isRetracted &&
                          msg.attachments.length > 0 &&
                          !msg.task_card ? (
                            <div
                              style={{
                                marginTop: 8,
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                              }}
                            >
                              {msg.attachments.map((att, idx) => {
                                if (att.kind === "bot_card" && att.bot_handle) {
                                  const cardHandle = att.bot_handle;
                                  return (
                                    <div
                                      key={`bot-card-${cardHandle}-${String(idx)}`}
                                      className="bc-bot-adopt-card"
                                      data-testid={`bot-card-${cardHandle}`}
                                    >
                                      <div className="bc-bot-adopt-card-head">
                                        <span className="bc-bot-adopt-emoji">
                                          {att.bot_avatar_emoji || "🤖"}
                                        </span>
                                        <div style={{ minWidth: 0, flex: 1 }}>
                                          <div className="bc-bot-adopt-name">
                                            {att.bot_display_name || att.title}
                                            <span className="bc-bot-adopt-handle">
                                              @{cardHandle}
                                            </span>
                                          </div>
                                          <div className="bc-bot-adopt-role">
                                            {att.bot_role_title ||
                                              "专属 AI 智能助理"}
                                          </div>
                                        </div>
                                        <span className="bc-scr-status-pill matched">
                                          ✨ 已上岗
                                        </span>
                                      </div>
                                      {att.bot_ask_questions ? (
                                        <div className="bc-bot-adopt-rule">
                                          <strong>重点提问：</strong>
                                          {att.bot_ask_questions}
                                        </div>
                                      ) : null}
                                      {att.bot_reject_rules ? (
                                        <div className="bc-bot-adopt-rule">
                                          <strong>婉拒规则：</strong>
                                          {att.bot_reject_rules}
                                        </div>
                                      ) : null}
                                      <div className="bc-bot-adopt-actions">
                                        <button
                                          type="button"
                                          className="bc-btn sm primary"
                                          onClick={() =>
                                            onStartDirectChat?.(cardHandle)
                                          }
                                        >
                                          <MessageCircle size={13} />
                                          <span>去和它试聊</span>
                                        </button>
                                        <button
                                          type="button"
                                          className="bc-btn sm"
                                          onClick={() =>
                                            onGoPublishScreeningPost?.(
                                              cardHandle,
                                            )
                                          }
                                        >
                                          <Sparkles size={13} />
                                          <span>用它发需求帖</span>
                                        </button>
                                      </div>
                                    </div>
                                  );
                                }
                                const authedUrl = att.url
                                  ? buildUploadRawUrl(att.url)
                                  : null;
                                if (att.kind === "image" && authedUrl) {
                                  return (
                                    <div
                                      key={att.upload_id ?? idx}
                                      className="bc-image-attachment"
                                    >
                                      <a
                                        href={authedUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        <img
                                          className="bc-msg-image"
                                          src={authedUrl}
                                          alt={att.filename || att.title}
                                        />
                                      </a>
                                      <div className="bc-attachment-caption">
                                        <span>
                                          🖼️ {att.filename || att.title}
                                        </span>
                                        {att.byte_length ? (
                                          <span>
                                            {formatByteSize(att.byte_length)}
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>
                                  );
                                }
                                if (att.upload_id && authedUrl) {
                                  return (
                                    <div
                                      key={att.upload_id}
                                      className="bc-file-attachment-card"
                                    >
                                      <FileText
                                        size={16}
                                        color="var(--accent-sky)"
                                        style={{ flexShrink: 0 }}
                                      />
                                      <div style={{ minWidth: 0, flex: 1 }}>
                                        <div className="bc-file-att-name">
                                          {att.filename || att.title}
                                        </div>
                                        <div className="bc-file-att-meta">
                                          {att.mime_type || "file"}
                                          {att.byte_length
                                            ? ` · ${formatByteSize(att.byte_length)}`
                                            : ""}
                                        </div>
                                      </div>
                                      <a
                                        href={authedUrl}
                                        download={att.filename || att.title}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="bc-btn sm"
                                      >
                                        <Download size={12} />
                                        <span>下载</span>
                                      </a>
                                    </div>
                                  );
                                }

                                // Clean 2-line clickable document preview card (zero raw #/** markdown <pre> dump)
                                const docKey = `${msg.message_id}::att-${String(idx)}`;
                                const isDocExpanded =
                                  expandedDocAttKeys.has(docKey);
                                const docTitle =
                                  att.title || att.filename || "附带文档";
                                const hasContent = Boolean(
                                  att.content && att.content.trim().length > 0,
                                );
                                const plainExcerpt = hasContent
                                  ? buildCleanDocAttachmentExcerpt(
                                      att.content ?? "",
                                    )
                                  : att.mime_type || "文档附件";

                                return (
                                  <div
                                    key={docKey}
                                    className={`bc-doc-preview-card ${isDocExpanded ? "expanded" : ""}`}
                                    data-testid="doc-attachment-preview-card"
                                  >
                                    <button
                                      type="button"
                                      className="bc-doc-preview-trigger"
                                      aria-expanded={isDocExpanded}
                                      disabled={!hasContent}
                                      onClick={() => {
                                        if (hasContent) {
                                          toggleExpandedDocAttachment(docKey);
                                        }
                                      }}
                                    >
                                      <FileText
                                        size={15}
                                        strokeWidth={1.8}
                                        className="bc-doc-preview-icon"
                                      />
                                      <div className="bc-doc-preview-copy">
                                        <div className="bc-doc-preview-head">
                                          <span className="bc-doc-preview-title">
                                            {docTitle}
                                          </span>
                                          {hasContent ? (
                                            <span className="bc-doc-preview-toggle-label">
                                              {isDocExpanded
                                                ? "收起 ▴"
                                                : "展开阅读 ▾"}
                                            </span>
                                          ) : null}
                                        </div>
                                        <div className="bc-doc-preview-excerpt">
                                          {plainExcerpt}
                                        </div>
                                      </div>
                                    </button>
                                    {hasContent && isDocExpanded ? (
                                      <div className="bc-doc-preview-expanded">
                                        <MarkdownBody
                                          text={stripBotcampMemoryIndexBlock(
                                            att.content ?? "",
                                          )}
                                        />
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}

                          {!isRetracted &&
                          msg.task_card &&
                          shouldRenderInlineTaskCard(msg.task_card)
                            ? renderInlineTaskCard(
                                msg.task_card,
                                msg.streaming_state === "streaming",
                              )
                            : null}

                          {!isRetracted && msg.reactions.length > 0 ? (
                            <div className="bc-reactions-row">
                              {msg.reactions.map((r) => (
                                <button
                                  key={r.emoji}
                                  type="button"
                                  className={`bc-reaction-pill ${
                                    me && r.handles.includes(me.handle)
                                      ? "active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    onReactMessage(msg.message_id, r.emoji)
                                  }
                                  title={r.handles
                                    .map((h) => `@${h}`)
                                    .join(", ")}
                                >
                                  <span>{r.emoji}</span>
                                  <span>{String(r.count)}</span>
                                </button>
                              ))}
                            </div>
                          ) : null}

                          <div
                            className={`bc-bubble-footer ${isMine ? "" : "bc-bubble-footer-quiet"}`}
                          >
                            {!isRetracted && msg.edited_at ? (
                              <span className="bc-edited-tag">(已编辑)</span>
                            ) : null}
                            {isMine ? (
                              <span>{formatShortTime(msg.created_at)}</span>
                            ) : null}
                            {isMine
                              ? (() => {
                                  const delivery = resolveMessageDeliveryStatus({
                                    readByCount: msg.read_by_count,
                                  });
                                  return (
                                    <span
                                      className="bc-delivery-pill"
                                      data-testid="msg-delivery-status"
                                      data-delivery-stage={delivery.stage}
                                      title={`${delivery.label} · ${delivery.detail}`}
                                      aria-label={delivery.label}
                                    >
                                      {msg.read_by_count > 0 ? (
                                        <CheckCheck
                                          size={13}
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Check size={13} aria-hidden="true" />
                                      )}
                                    </span>
                                  );
                                })()
                              : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}

              {localOutboundMessages.map((localMsg) => {
                const delivery = resolveMessageDeliveryStatus({
                  localState: localMsg.state,
                  errorMessage: localMsg.error_message,
                });
                return (
                  <div
                    key={localMsg.local_id}
                    className="bc-msg-row mine bc-msg-optimistic"
                    data-testid={`local-msg-${localMsg.local_id}`}
                  >
                    <div className="bc-bubble-wrap">
                      <div
                        className={`bc-bubble ${localMsg.state === "failed" ? "failed" : "sending"}`}
                      >
                        <MarkdownBody
                          text={localMsg.body || "(附件消息)"}
                          onClickMention={onOpenProfile}
                        />
                        <div className="bc-bubble-footer">
                          <span>{formatShortTime(localMsg.created_at)}</span>
                          <span
                            className={`bc-delivery-pill ${delivery.stage}`}
                            data-testid="msg-delivery-status"
                            data-delivery-stage={delivery.stage}
                            title={`${delivery.label} · ${delivery.detail}`}
                            aria-label={delivery.label}
                          >
                            {localMsg.state === "failed" ? (
                              <span>{delivery.label}</span>
                            ) : (
                              <Clock size={12} aria-hidden="true" />
                            )}
                          </span>
                          {localMsg.state === "failed" ? (
                            <span
                              style={{
                                display: "inline-flex",
                                gap: 6,
                                marginLeft: 4,
                              }}
                            >
                              {onRetryLocalMessage && !privateSource ? (
                                <button
                                  type="button"
                                  className="bc-btn sm primary"
                                  data-testid="retry-failed-msg-btn"
                                  onClick={() =>
                                    void onRetryLocalMessage(localMsg)
                                  }
                                >
                                  重试发送
                                </button>
                              ) : null}
                              {onDismissLocalMessage && !privateSource ? (
                                <button
                                  type="button"
                                  className="bc-btn sm"
                                  onClick={() => {
                                    onChangeDraft(
                                      thread.thread_id,
                                      localMsg.body,
                                    );
                                    onDismissLocalMessage(localMsg.local_id);
                                  }}
                                >
                                  回到输入框
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          );

          if (!isCliMemoryThread) {
            return renderMessageRows();
          }

          const topPulseSummary = latestPulseCallbackMessage
            ? buildCliMemoryPulseReceiptSummary(
                latestPulseCallbackMessage,
                cliMemoryOverview,
              )
            : cliThreadAllEvents.length > 0
              ? `已顺手帮你归拢出 ${String(cliThreadAllEvents.length)} 个事件（共 ${String(cliThreadTotalActiveCount)} 项待办）`
              : null;

          const threadFilterTabs: readonly {
            readonly key: CliEventFilterTab;
            readonly testId: string;
            readonly label: string;
            readonly count: number;
          }[] = [
            {
              key: "all",
              testId: "cli-thread-filter-all",
              label: "全部事件",
              count: cliThreadAllEvents.length,
            },
            ...cliThreadPresentCategories.map((cat) => ({
              key: cat,
              testId: `cli-thread-filter-${cat}`,
              label: CLI_EVENT_CATEGORY_LABELS_ZH[cat],
              count: cliThreadAllEvents.filter(
                (event) => event.event_category === cat,
              ).length,
            })),
            {
              key: "scheduled",
              testId: "cli-thread-filter-scheduled",
              label: "到点自动盯",
              count: cliThreadScheduledEventCount,
            },
          ];

          return (
            <div
              className="bc-cli-feed-shell"
              data-testid="cli-memory-intent-feed"
            >
              {topPulseSummary && !pulse && !effectiveCliChatOpen ? (
                <div
                  className="bc-cli-pulse-receipt"
                  data-testid="cli-memory-top-pulse-receipt"
                >
                  <div className="bc-cli-pulse-receipt-main">
                    <span
                      className="bc-cli-pulse-receipt-dot"
                      aria-hidden="true"
                    />
                    <span className="bc-cli-pulse-receipt-text">
                      {topPulseSummary}
                    </span>
                    {latestPulseCallbackMessage ? (
                      <span className="bc-cli-pulse-receipt-time">
                        {formatShortTime(latestPulseCallbackMessage.created_at)}
                      </span>
                    ) : null}
                  </div>
                  {onOpenCliMemoryHub ? (
                    <button
                      type="button"
                      className="bc-cli-pulse-receipt-btn"
                      data-testid="cli-feed-open-memory-ledger-btn"
                      onClick={() => onOpenCliMemoryHub("memory")}
                    >
                      <FileText size={13} strokeWidth={1.8} />
                      <span>翻看小本本 (MEMORY.md)</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div
                className="bc-cli-feed-toolbar"
                data-testid="cli-thread-filter-bar"
              >
                <div
                  className="bc-cli-feed-segmented"
                  role="tablist"
                  aria-label="事件分类筛选"
                >
                  {threadFilterTabs.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={effectiveCliThreadFilter === item.key}
                      className={`bc-cli-feed-segment-btn ${
                        effectiveCliThreadFilter === item.key ? "active" : ""
                      }`}
                      data-testid={item.testId}
                      onClick={() => setCliThreadEventFilter(item.key)}
                    >
                      <span>{item.label}</span>
                      <span className="bc-cli-feed-segment-count">
                        ({String(item.count)})
                      </span>
                    </button>
                  ))}
                </div>

                {onBatchScheduleCliIntents || onOpenCliMemoryHub ? (
                  <button
                    type="button"
                    className="bc-cli-feed-manage-link"
                    data-testid="cli-feed-batch-manage-btn"
                    onClick={() => onOpenCliMemoryHub?.("intents")}
                  >
                    <Clock size={13} strokeWidth={1.8} />
                    <span>统一设个提醒时间</span>
                  </button>
                ) : null}
              </div>

              {cliThreadFilteredEvents.length > 0 ? (
                <div
                  className="bc-cli-intent-stream"
                  data-testid="cli-thread-intent-stream"
                >
                  {cliThreadFilteredEvents.map((event) => (
                    <EventTaskPostCard
                      key={event.event_key}
                      event={event}
                      busyIntentId={busyCliThreadIntentId}
                      onScheduleIntent={handleThreadScheduleIntent}
                      onDelegateToCli={handleThreadDelegateIntent}
                      onUpdateStatus={handleThreadUpdateIntentStatus}
                      onChangeEntryTier={handleThreadChangeIntentTier}
                    />
                  ))}
                </div>
              ) : (
                <div
                  className="bc-cli-feed-empty-card"
                  data-testid="cli-thread-empty-intents"
                >
                  <BrainCircuit
                    size={22}
                    strokeWidth={1.6}
                    color="var(--text-muted)"
                  />
                  <div className="bc-cli-feed-empty-title">
                    {cliThreadAllEvents.length > 0
                      ? "这个分类下还没有待办事件"
                      : pulse?.busy
                        ? "整理结果会显示在这里"
                        : "小本本里还没有待办事件"}
                  </div>
                  <div className="bc-cli-feed-empty-desc">
                    {cliThreadAllEvents.length > 0
                      ? "可以切回「全部事件」看看其他事项，或者在下面随手说一句让助手记上。"
                      : pulse?.busy
                        ? "可以先处理其他事情，整理完成后这里会自动更新。"
                        : "在下方输入想记下的事，或让助手整理最近的记录。"}
                  </div>
                  <div className="bc-cli-feed-empty-actions">
                    {cliThreadAllEvents.length > 0 &&
                    effectiveCliThreadFilter !== "all" ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        onClick={() => setCliThreadEventFilter("all")}
                      >
                        <span>看全部事件</span>
                      </button>
                    ) : null}
                    {onTriggerCliMemoryPulse && !pulse?.busy && (!pulse || !onOpenCliMemoryHub) ? (
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        onClick={() => void triggerPulse()}
                      >
                        <RefreshCw size={13} />
                        <span>{pulse?.button ?? "顺手整理一下"}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              )}

              {cliThreadPreferences.length > 0 ? (
                <details
                  className="bc-cli-preferences-drawer"
                  data-testid="cli-memory-preferences-drawer"
                >
                  <summary className="bc-cli-preferences-summary">
                    ⚙️ 助手顺手记住的协作偏好与后台习惯（{String(cliThreadPreferences.length)} 条 · 不单独列为事件）
                  </summary>
                  <div className="bc-cli-preferences-list">
                    {cliThreadPreferences.map((pref) => {
                      const isBusy = busyCliThreadIntentId === pref.intent_id;
                      return (
                        <div
                          key={pref.intent_id}
                          className="bc-cli-preference-row"
                          data-testid={`cli-preference-row-${pref.intent_id}`}
                        >
                          <div className="bc-cli-preference-copy">
                            <div className="bc-cli-preference-head">
                              <span className="bc-cli-preference-title">
                                {pref.title}
                              </span>
                              <span className="bc-cli-source-badge">
                                来自: {formatCliFamilyLabel(pref.source_cli_family)}
                              </span>
                            </div>
                            {pref.summary ? (
                              <div className="bc-cli-preference-desc">
                                {pref.summary}
                              </div>
                            ) : null}
                          </div>
                          <div className="bc-cli-preference-actions">
                            <button
                              type="button"
                              className="bc-btn sm ghost"
                              data-testid={`cli-preference-promote-btn-${pref.intent_id}`}
                              disabled={isBusy}
                              onClick={() =>
                                void handleThreadChangeIntentTier(pref, "todo")
                              }
                            >
                              <span>转为待办事件</span>
                            </button>
                            <button
                              type="button"
                              className="bc-btn sm ghost"
                              data-testid={`cli-preference-dismiss-btn-${pref.intent_id}`}
                              disabled={isBusy}
                              onClick={() =>
                                void handleThreadUpdateIntentStatus(
                                  pref,
                                  "dismissed",
                                )
                              }
                            >
                              <span>擦掉</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </details>
              ) : null}

              <details
                className="bc-cli-thread-chat-section"
                data-testid="cli-thread-chat-section"
                open={effectiveCliChatOpen}
                onToggle={(ev) => {
                  setCliChatLogOpen(ev.currentTarget.open);
                }}
              >
                <summary className="bc-cli-thread-chat-summary">
                  <span className="bc-cli-thread-chat-summary-left">
                    <MessageCircle size={14} strokeWidth={1.8} />
                    <span>随手记与聊天记录</span>
                    <span className="bc-cli-thread-chat-count">
                      {String(messages.length + localOutboundMessages.length)}
                    </span>
                  </span>
                  <span className="bc-cli-thread-chat-hint">
                    在下面直接说句话，就能让助手记进小本本或改掉记错的事
                  </span>
                </summary>
                <div className="bc-cli-thread-chat-body">
                  {renderMessageRows()}
                </div>
              </details>
            </div>
          );
        })()}
      </div>

      {/* Clean Task-First Composer */}
      {privateSource ? (
        <PrivateDraftPanel key={privateSource.message_id}
          source={privateSource} title={thread.title} messages={messagesByThread}
          onClose={() => setQuote(null)}
          onOpen={id => { setQuote(null); onOpenDraftThread(id); }}
          onAdopt={body => {
            if ((draft || replyTarget || pendingUploads.length) &&
                !window.confirm("群里已有未发送的草稿、引用或附件。确定替换为这版正文吗？")) return;
            setReplyTarget(null);
            setCollabMode("single");
            onChangeUploads(() => ({ busy: false, files: [] }));
            requireClick(true);
            onChangeDraft(thread.thread_id, body);
            setQuote(null);
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
        />
      ) : canPostInThread ? (
        <div className="bc-composer-wrap">
          {mentionTrigger ? (
            <div className="bc-autocomplete-popover" data-testid="mention-popover">
              <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", padding: "4px 8px" }}>
                提及会话成员或助手（点击或回车补全）
              </div>
              {mentionTrigger.candidates.map((member, idx) => (
                <button
                  key={member.handle}
                  type="button"
                  className={`bc-autocomplete-item ${idx === popoverIdx ? "selected" : ""}`}
                  onClick={() => insertMention(member.handle)}
                >
                  <Avatar
                    hue={member.avatar_hue}
                    emoji={member.avatar_emoji}
                    label={member.display_name}
                    size={28}
                    kind={member.kind}
                    villager={minimalistMode ? null : member.villager}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "13px", fontWeight: 600 }}>
                      {member.display_name}{" "}
                      <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
                        @{member.handle}
                      </span>
                    </div>
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      {member.role_title || member.bio}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {slashTrigger ? (
            <div className="bc-autocomplete-popover" data-testid="slash-popover">
              <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", padding: "4px 8px" }}>
                快捷指令面板
              </div>
              {slashTrigger.items.map((item, idx) => (
                <button
                  key={item.cmd}
                  type="button"
                  className={`bc-autocomplete-item ${idx === popoverIdx ? "selected" : ""}`}
                  onClick={() => insertSlashCommand(item.cmd)}
                >
                  <code className="bc-inline-code" style={{ fontWeight: 700 }}>
                    {item.cmd}
                  </code>
                  <div style={{ flex: 1, minWidth: 0, fontSize: "12.5px", color: "var(--text-secondary)" }}>
                    {item.desc}
                  </div>
                </button>
              ))}
            </div>
          ) : null}

          {replyTarget ? (
            <div className="bc-composer-reply-bar">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: "var(--ui-accent)" }}>
                  正在回复 {replyTarget.sender.display_name} (@{replyTarget.sender.handle})
                </div>
                <div style={{ color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {stripMarkdownToPlainText(replyTarget.body)}
                </div>
              </div>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={() => setReplyTarget(null)}
              >
                <X size={15} />
              </button>
            </div>
          ) : null}

          {!isSavedMessagesThread && collabMode !== "single" && selectedCollabMeta ? (
            <div
              className="bc-composer-mode-chip"
              data-testid="composer-collab-active-chip"
            >
              <span>{selectedCollabMeta.chipLabel}</span>
              <button
                type="button"
                className="bc-hover-btn"
                title="恢复单助手默认模式"
                onClick={() => setCollabMode("single")}
              >
                <X size={12} />
              </button>
            </div>
          ) : null}

          {pendingUploads.length > 0 || uploadingFiles ? (
            <div className="bc-pending-uploads-bar">
              {pendingUploads.map((up) => (
                <div key={up.upload_id} className="bc-pending-upload-chip">
                  {up.is_image ? (
                    <img
                      className="bc-pending-upload-thumb"
                      src={buildUploadRawUrl(up.url)}
                      alt={up.filename}
                    />
                  ) : (
                    <FileText size={14} color="var(--accent-sky)" />
                  )}
                  <span className="bc-pending-upload-name" title={up.filename}>
                    {up.filename}
                  </span>
                  <span className="bc-pending-upload-size">
                    {formatByteSize(up.byte_length)}
                  </span>
                  <button
                    type="button"
                    className="bc-hover-btn"
                    title="移除附件"
                    onClick={() =>
                      onChangeUploads((prev) => ({
                        ...prev,
                        files: prev.files.filter((item) => item.upload_id !== up.upload_id),
                      }))
                    }
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
              {uploadingFiles ? (
                <span style={{ fontSize: "12px", color: "var(--ui-accent)" }}>
                  正在添加文件...
                </span>
              ) : null}
            </div>
          ) : null}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            data-testid="file-upload-input"
            style={{ display: "none" }}
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                void handleUploadSelectedFiles(files);
              }
              e.target.value = "";
            }}
          />

          {draft.trim().length > 0 ? (
            <div
              className="bc-composer-draft-hint"
              data-testid="composer-draft-saved-hint"
            >
              <span>草稿已暂存</span>
              <button
                type="button"
                className="bc-hover-btn"
                title="清空当前草稿"
                onClick={() => { requireClick(false); onChangeDraft(thread.thread_id, ""); }}
              >
                清空草稿
              </button>
            </div>
          ) : null}

          <div className="bc-composer-box">
            <div
              className="bc-composer-toolbar"
              data-testid="im-composer-toolbar"
            >
              <button
                type="button"
                className="bc-hover-btn"
                data-testid="upload-file-btn"
                title="拖入或选择资料文件"
                disabled={uploadingFiles || sending}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={16} />
              </button>

              {!isSavedMessagesThread ? (
                <div className="bc-composer-mode-wrap">
                  <button
                    type="button"
                    className={`bc-composer-mode-btn ${
                      collabMode !== "single" || collabMenuOpen ? "active" : ""
                    }`}
                    data-testid="composer-collab-mode-btn"
                    aria-expanded={collabMenuOpen}
                    title="选择本次任务由一位还是多位助手配合完成"
                    onClick={() => setCollabMenuOpen((prev) => !prev)}
                  >
                    <span>{selectedCollabMeta?.shortLabel ?? "单助手"}</span>
                    <ChevronDown size={13} />
                  </button>

                  {collabMenuOpen ? (
                    <>
                      <div
                        style={{ position: "fixed", inset: 0, zIndex: 80 }}
                        onClick={() => setCollabMenuOpen(false)}
                      />
                      <div
                        className="bc-composer-mode-popover"
                        data-testid="composer-collab-mode-popover"
                      >
                        {COLLAB_MODE_OPTIONS.map((opt) => (
                          <button
                            key={opt.mode}
                            type="button"
                            className={`bc-composer-mode-option ${
                              collabMode === opt.mode ? "selected" : ""
                            }`}
                            data-testid={`collab-option-${opt.mode}`}
                            onClick={() => {
                              setCollabMode(opt.mode);
                              setCollabMenuOpen(false);
                              textareaRef.current?.focus();
                            }}
                          >
                            <div className="bc-composer-mode-opt-title">
                              <span>{opt.shortLabel}</span>
                              {collabMode === opt.mode ? (
                                <Check size={14} color="var(--text-primary)" />
                              ) : null}
                            </div>
                            <div className="bc-composer-mode-opt-desc">
                              {opt.description}
                            </div>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}

              {!isSavedMessagesThread ? (
                <SavedNotesQuickPicker
                  savedNotes={savedNotes}
                  buttonClassName="bc-composer-mode-btn"
                  testIdPrefix="im"
                  onOpenSavedMessages={onOpenSavedMessages}
                  onInsertNote={(noteText) => {
                    const nextDraft =
                      draft.trim().length > 0
                        ? `${draft.trimEnd()}\n\n${noteText}`
                        : noteText;
                    onChangeDraft(thread.thread_id, nextDraft);
                    textareaRef.current?.focus();
                  }}
                />
              ) : null}
            </div>

            <div className="bc-composer-input-row">
              <textarea
                ref={textareaRef}
                className="bc-composer-textarea"
                data-testid="im-composer-input"
                aria-label={isSavedMessagesThread ? "记录收藏" : "输入消息"}
                rows={1}
                placeholder={
                  isSavedMessagesThread
                    ? "保存资料或备忘…"
                    : isCliMemoryThread
                      ? "直接说句话，让助手记进小本本、改掉记错的事，或者顺手帮你办了..."
                      : isGuideDirectThread
                        ? "直接打字问接待助手，或说“帮我建一个需求对接与日程接待助理”..."
                        : screeningSession
                          ? screeningSession.status === "handed_off"
                            ? "已转入真人直聊，直接发消息沟通细节..."
                            : isScreeningApplicant
                              ? "直接回复助理的问题，介绍你的经验或需求..."
                              : "发消息插话，或点击上方「🤝 本人一键接手直聊」..."
                          : "拖入资料，或直接说想做什么（如：整理成客户能看懂的产品介绍）..."
                }
                value={draft}
                onChange={(e) => {
                  onChangeDraft(thread.thread_id, e.target.value);
                  const now = Date.now();
                  if (now - lastTypingSentAt.current > 2500) {
                    lastTypingSentAt.current = now;
                    onTyping(thread.thread_id);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) {
                    return;
                  }
                  if (mentionTrigger) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setPopoverIdx(
                        (i) => (i + 1) % mentionTrigger.candidates.length,
                      );
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setPopoverIdx(
                        (i) =>
                          (i - 1 + mentionTrigger.candidates.length) %
                          mentionTrigger.candidates.length,
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      const picked = mentionTrigger.candidates[popoverIdx];
                      if (picked) insertMention(picked.handle);
                      return;
                    }
                  }
                  if (slashTrigger) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setPopoverIdx((i) => (i + 1) % slashTrigger.items.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setPopoverIdx(
                        (i) =>
                          (i - 1 + slashTrigger.items.length) %
                          slashTrigger.items.length,
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      const picked = slashTrigger.items[popoverIdx];
                      if (picked) insertSlashCommand(picked.cmd);
                      return;
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (!clickOnly) void handleSubmit();
                  }
                }}
              />
              <button
                type="button"
                className="bc-send-btn"
                data-testid="im-send-btn"
                disabled={
                  sending ||
                  uploadingFiles ||
                  (draft.trim().length === 0 && pendingUploads.length === 0)
                }
                onClick={() => void handleSubmit()}
                title={clickOnly ? "发送到群" : "发送消息 (Enter)"}
                style={clickOnly ? { width: "auto", paddingInline: 14, borderRadius: 18 } : undefined}
              >
                {clickOnly ? "发送到群" : <ArrowUp size={16} strokeWidth={2.4} />}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          className="bc-composer-wrap bc-channel-subscribe-bar"
          style={{
            textAlign: "center",
            fontSize: "13px",
            color: "var(--text-secondary)",
          }}
        >
          {isUnsubscribedPublicChannel && onJoinChannel ? (
            <div className="bc-channel-subscribe-cta">
              <span>这是一个公开广播频道 · 订阅后将在会话列表实时接收频道更新</span>
              <button
                type="button"
                className="bc-btn primary"
                data-testid="join-channel-btn"
                disabled={joiningChannel}
                onClick={() => {
                  if (joiningChannel) return;
                  setJoiningChannel(true);
                  void Promise.resolve(onJoinChannel(thread.thread_id)).finally(
                    () => setJoiningChannel(false),
                  );
                }}
              >
                <span>{joiningChannel ? "订阅中…" : "+ 订阅频道"}</span>
              </button>
            </div>
          ) : (
            <span>
              这是一个公开广播频道 · 前往「发现广场」可参与评论或转发进群
            </span>
          )}
        </div>
      )}
    </main>
  );
}
