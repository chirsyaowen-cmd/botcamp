import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  NAV_POSITION_STORAGE_KEY,
  THEME_STORAGE_KEY,
  loadNavPosition,
  loadStoredTheme,
  type StorageLike,
} from "../apps/web/src/client/ux-state.js";

function collectFiles(dirPath: string, exts: readonly string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function createMemoryStore(initial: Record<string, string>): StorageLike & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

/**
 * Mirrors `ensureUiShellV16Session()` (+ `bc_ui_shell_v20` refresh) in App.tsx
 * against an in-memory store so the migration contract can be verified without a DOM.
 */
function simulateUiShellV20Migration(store: StorageLike): void {
  if (store.getItem("bc_ui_shell_version") !== "v1.6") {
    store.setItem(THEME_STORAGE_KEY, "daylight");
    store.removeItem(NAV_POSITION_STORAGE_KEY);
    store.removeItem("bc_v16_first_run_done");
    store.setItem("bc_ui_shell_version", "v1.6");
  }
  if (store.getItem("bc_ui_shell_v20") !== "1") {
    store.setItem(THEME_STORAGE_KEY, "daylight");
    store.removeItem(NAV_POSITION_STORAGE_KEY);
    store.removeItem("bc_v16_first_run_done");
    store.setItem("bc_ui_shell_version", "v1.6");
    store.setItem("bc_ui_shell_v20", "1");
  }
}

describe("BotCamp v1.6 + v2.0 (`v20-craft-shell` & `v20-craft-workbench`): 2-Column Frosted Welcome Studio, Clean Pairing Sheet, Centered Task Home & Cohesive Sidebar", () => {
  const repoRoot = process.cwd();
  const clientRoot = path.join(repoRoot, "apps/web/src/client");
  const componentsRoot = path.join(clientRoot, "components");
  const read = (p: string): string => fs.readFileSync(p, "utf8");

  it("1) keeps the whole web client clean-room (no node:*, no raw URLs, session storage only, no internal IDs)", () => {
    const files = collectFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(files.length).toBeGreaterThanOrEqual(26);
    const storageWord = ["local", "Storage"].join("");
    for (const filePath of files) {
      const src = read(filePath);
      expect(src, `node:* import in ${filePath}`).not.toMatch(/from\s+["']node:/);
      expect(src, `packages-optional in ${filePath}`).not.toContain("packages-optional");
      expect(src, `@botcamp/oar-host in ${filePath}`).not.toContain("@botcamp/oar-host");
      expect(src, `@botiverse/oar in ${filePath}`).not.toContain("@botiverse/oar");
      expect(src, `${storageWord} in ${filePath}`).not.toContain(storageWord);
      expect(src, `pr_alice in ${filePath}`).not.toContain("pr_alice");
      expect(src, `dom_alice_work in ${filePath}`).not.toContain("dom_alice_work");
    }
    for (const name of [
      "App.tsx",
      "styles.css",
      "components/FirstRunOnboardingModal.tsx",
      "components/NewTaskHomeStage.tsx",
      "components/ContextSidebar.tsx",
      "components/ImStage.tsx",
      "components/GlobalRail.tsx",
      "components/DeterministicSetupModal.tsx",
    ]) {
      const filePath = path.join(clientRoot, name);
      expect(fs.existsSync(filePath), `Missing ${filePath}`).toBe(true);
      expect(read(filePath), `http(s):// in ${filePath}`).not.toMatch(/https?:\/\//i);
    }
  });

  it("2) migrates stale existing tabs (including v1.6 tabs -> v2.0) exactly once: night theme -> daylight, legacy nav cleared, Welcome Studio re-armed", () => {
    const store = createMemoryStore({
      [THEME_STORAGE_KEY]: "night",
      [NAV_POSITION_STORAGE_KEY]: JSON.stringify({
        section: "im",
        selectedThreadId: "thr_hq_supergroup",
        imFolder: "all",
      }),
      bc_ui_shell_version: "v1.6",
      bc_v16_first_run_done: "1",
    });
    expect(loadStoredTheme(store)).toBe("night");
    expect(loadNavPosition(store).selectedThreadId).toBe("thr_hq_supergroup");

    simulateUiShellV20Migration(store);
    expect(store.getItem(THEME_STORAGE_KEY)).toBe("daylight");
    expect(loadNavPosition(store).selectedThreadId).toBeNull();
    expect(store.getItem("bc_v16_first_run_done")).toBeNull();
    expect(store.getItem("bc_ui_shell_version")).toBe("v1.6");
    expect(store.getItem("bc_ui_shell_v20")).toBe("1");

    // Second pass is a no-op: user choices made under v2.0 are preserved
    store.setItem(THEME_STORAGE_KEY, "night");
    store.setItem("bc_v16_first_run_done", "1");
    simulateUiShellV20Migration(store);
    expect(store.getItem(THEME_STORAGE_KEY)).toBe("night");
    expect(store.getItem("bc_v16_first_run_done")).toBe("1");

    const appSrc = read(path.join(clientRoot, "App.tsx"));
    expect(appSrc).toContain("export function ensureUiShellV16Session()");
    expect(appSrc).toContain('UI_SHELL_V20_STORAGE_KEY = "bc_ui_shell_v20"');
    expect(appSrc).toContain('window.sessionStorage.setItem(THEME_STORAGE_KEY, "daylight");');
    expect(appSrc).toContain("window.sessionStorage.removeItem(NAV_POSITION_STORAGE_KEY);");
    expect(appSrc).toContain('window.sessionStorage.removeItem("bc_v16_first_run_done");');
    expect(appSrc).toContain('window.sessionStorage.setItem("bc_ui_shell_version", "v1.6");');
    expect(appSrc).toContain('window.sessionStorage.setItem(UI_SHELL_V20_STORAGE_KEY, "1");');
    // Called before any useState initializer runs
    const appBodyIdx = appSrc.indexOf("export function App() {");
    const ensureCallIdx = appSrc.indexOf("ensureUiShellV16Session();", appBodyIdx);
    const firstUseStateIdx = appSrc.indexOf("useState", appBodyIdx);
    expect(ensureCallIdx).toBeGreaterThan(appBodyIdx);
    expect(ensureCallIdx).toBeLessThan(firstUseStateIdx);
    // v1.5 contracts kept
    expect(appSrc).toContain("window.sessionStorage.getItem(THEME_STORAGE_KEY)");
    expect(appSrc).toContain('return "daylight";');
    expect(appSrc).toContain('"thr_v15_product_showcase"');
    expect(appSrc).toContain('"thr_hq_supergroup"');
  });

  it("3) wires App.tsx state: firstRunOpen, imHomeMode, sidebarCollapsed, isWorkbenchOpen (`bc-shell-workbench-open`), coachBarState and guide entry points", () => {
    const appSrc = read(path.join(clientRoot, "App.tsx"));
    expect(appSrc).toContain('window.sessionStorage.getItem("bc_v16_first_run_done") !== "1"');
    expect(appSrc).toContain("const [firstRunOpen, setFirstRunOpen]");
    expect(appSrc).toContain("const [imHomeMode, setImHomeMode]");
    expect(appSrc).toContain("() => !initialNavRef.current.selectedThreadId");
    expect(appSrc).toContain("const [sidebarCollapsed, setSidebarCollapsed]");
    expect(appSrc).toContain("const [coachBarState, setCoachBarState]");
    expect(appSrc).toContain('const isWorkbenchOpen = drawer.kind === "workspace_task";');
    expect(appSrc).toContain("bc-shell-workbench-open");
    expect(appSrc).toContain("<FirstRunOnboardingModal");
    expect(appSrc).toContain("<NewTaskHomeStage");
    expect(appSrc).toContain("imHomeMode ? (");
    expect(appSrc).toContain("selectedThreadId: imHomeMode ? null : selectedThreadId");
    expect(appSrc).toContain("platformApi.openMainAgent()");
    for (const name of ["FirstRunOnboardingModal", "NewTaskHomeStage", "ImStage"]) {
      expect(read(path.join(componentsRoot, name + ".tsx"))).not.toMatch(/单助手|分工完成|比较两个方案|collabMode|collab_execution_mode/);
    }
    expect(appSrc).toContain("onOpenGuide={() => handleOpenGuide(1)}");
    expect(appSrc).toContain("onOpenNewTaskHome={handleOpenNewTaskHome}");
    expect(appSrc).toContain('markCoachStep("openedDeliverable")');
    expect(appSrc).toContain('markCoachStep("revisedOrAdopted")');
    expect(appSrc).toContain('markCoachStep("savedHabit")');
    expect(appSrc).toContain("bc-sidebar-collapsed");
    // Mobile drill-down & existing anchors preserved
    expect(appSrc).toContain('useState<"threads" | "chat">("chat")');
    expect(appSrc).toContain("onMobileBackToThreads");
    expect(appSrc).toContain("handleSelectTaskVariant");
  });

  it("4) renders the 2-Column Frosted Welcome Studio (`FirstRunOnboardingModal`) & Clean Pairing Sheet (`DeterministicSetupModal`) without emoji/bracket clutter", () => {
    const src = read(path.join(componentsRoot, "FirstRunOnboardingModal.tsx"));
    for (const anchor of [
      'data-testid="first-run-onboarding-modal"',
      'data-testid="first-run-skip-btn"',
      'data-testid="first-run-detected-assistants"',
      'data-testid="first-run-to-step2-btn"',
      'data-testid="first-run-task-input"',
      'data-testid="first-run-view-showcase-btn"',
      'data-testid="first-run-submit-task-btn"',
      "data-testid={`first-run-starter-card-${String(index)}`}",
      'className="bc-welcome-studio-grid"',
      'className="bc-welcome-studio-main"',
      'className="bc-welcome-studio-preview"',
      "bc-welcome-preview-card",
      "bc-status-dot",
    ]) {
      expect(src, `Missing ${anchor}`).toContain(anchor);
    }
    for (const copy of [
      '"01"',
      '"连接助手"',
      '"02"',
      '"开始任务"',
      '"03"',
      '"点选修改"',
      "跳过",
      "欢迎来到 BotCamp · 像发消息一样把工作交给助手",
      "不用填命令路径、端口或模型名。系统已自动检测这台电脑上的助手，首次不安装任何工具也能直接开始：",
      "已就绪",
      "待登录",
      "未检测到",
      "去登录 / 配对",
      "扫码或短码配对",
      "内置产品与表格助手（小文 / 小数）",
      "免安装就绪",
      "跳过引导，直接进入首页",
      "下一步：试做第一件事 →",
      "挑一件小事马上试跑（点选模板或直接输入你的目标）",
      "三份资料整理成客户产品介绍",
      "生成竞品优劣势对比与推进表",
      "制作新品内测活动网页草稿",
      "产品核心亮点.md",
      "客户常见疑问.md",
      "Q3试点数据.csv",
      "客户产品一页纸介绍.md",
      "你的资料与一句话目标",
      "已连接助手自动准备环境",
      "可划词批注的成果文档",
      "“把这段改得更简洁直接”",
      "自动生成 v2",
      "← 上一步",
      "直接打开现成双方案成果示例 →",
      "发送并生成我的成果卡",
      '"oar-antigravity-local"',
      '"oar-claude-local"',
      '"oar-codex-local"',
      '"bc_v16_first_run_done"',
    ]) {
      expect(src, `Missing copy: ${copy}`).toContain(copy);
    }
    // Zero geeky jargon or `[✓ 已连接]` bracket clutter in the onboarding surface
    expect(src).not.toContain("[✓ 已连接]");
    expect(src).not.toContain("needs_login)");
    expect(src).not.toContain("pnpm start:runner");
    expect(src).not.toContain("Runner");

    // Clean Pairing Sheet folds heavy BC07 diagnostics inside `<details className="bc-setup-advanced-details">`
    const setupSrc = read(path.join(componentsRoot, "DeterministicSetupModal.tsx"));
    expect(setupSrc).toContain("扫码或输入 8 位配对码连接电脑助手");
    expect(setupSrc).toContain('className="bc-setup-advanced-details"');
    expect(setupSrc).toContain("查看高级诊断、数据路径与计费归属说明");
  });

  it("5) renders the Linear / Claude-grade Centered NewTaskHomeStage with Lucide icons, concise starter chips & horizontal recent deliverable strip", () => {
    const src = read(path.join(componentsRoot, "NewTaskHomeStage.tsx"));
    for (const anchor of [
      'data-testid="new-task-home-stage"',
      'data-testid="toggle-sidebar-btn"',
      'data-testid="home-assistant-status-btn"',
      'data-testid="home-open-onboarding-btn"',
      'data-testid="home-composer-card"',
      'data-testid="home-composer-input"',
      'data-testid="home-composer-send-btn"',
      'data-testid="home-recent-deliverable-card"',
      'data-testid="home-open-deliverable-btn"',
      'data-testid="home-open-showcase-thread-btn"',
      'className={`bc-stage bc-home-stage',
      "<PanelLeft",
      "<ArrowUp",
      "bc-status-dot",
    ]) {
      expect(src, `Missing ${anchor}`).toContain(anchor);
    }
    for (const copy of [
      "新任务工作台",
      "使用引导",
      "今天想把什么事交给助手？",
      "直接拖入资料说目标，生成成果卡后可划词批注修改，满意再一键存为长期助手或定时任务",
      "例如：把这三份资料整理成一份客户能看懂的产品介绍，做成两个方案对比...",
      "<span>添加资料</span>",
      "整理产品介绍",
      "竞品对比表格",
      "活动网页草稿",
      "每周行业简报",
      "方案 A / B 待确认",
      "项报价待确认",
      "打开双栏工作台",
      "进入对话",
      "需要你处理 · ",
      "+ 内置助手已就绪",
    ]) {
      expect(src, `Missing copy: ${copy}`).toContain(copy);
    }
  });

  it("6) folds legacy & recruitment demos in ContextSidebar for a cohesive workspace list while keeping 待处理 & 收藏 one click away", () => {
    const src = read(path.join(componentsRoot, "ContextSidebar.tsx"));
    expect(src).toContain('data-testid="sidebar-new-task-home-btn"');
    expect(src).toContain("<span>新任务</span>");
    expect(src).toContain('data-testid="toggle-archived-demos-btn"');
    expect(src).toContain("<span>更多示例与历史会话</span>");
    expect(src).toContain('imFolder === "all" && q.length === 0 && !needsActionOnly');
    expect(src).toContain("export function isRecruitmentDemoThread");
    expect(src).toContain("export function isLegacyDemoThread");
    expect(src).toContain("export function partitionThreadsForCalmSidebar");
    for (const legacy of [
      '"thr_hq_supergroup"',
      '"guide"',
      '"zhang_recruit_bot"',
      '"agy_coder"',
      '"王师傅"',
      '"李姐"',
      '"莫干山"',
      '"急聘"',
      '"mismatched"',
      '"collecting"',
      "周末生活",
      "同城招工",
    ]) {
      expect(src, `Missing legacy marker ${legacy}`).toContain(legacy);
    }
    // Primary list keep-rules & compact 30px sidebar rows
    expect(src).toContain('t.thread_id === "thr_v15_product_showcase"');
    expect(src).toContain("t.is_saved_messages === true");
    expect(src).toContain("t.pending_decision_count > 0");
    expect(src).toContain('t.screening_session?.status === "matched"');
    expect(src).toContain('t.screening_session?.status === "borderline"');
    expect(src).toContain("size={30}");
    expect(src).toContain("villager={null}");
    // v1.5 anchors untouched
    expect(src).toContain('data-testid="im-thread-list"');
    expect(src).toContain('data-testid="filter-needs-action-btn"');
    expect(src).toContain('data-testid="sidebar-saved-shortcut-btn"');
    expect(src).toContain("<span>连接电脑上的助手</span>");
    expect(src).toContain("function cleanPreviewText");
    expect(src).not.toContain('data-testid="matched-screening-banner"');
    expect(src).not.toContain('data-testid="pending-approval-banner"');
  });

  it("7) adds the clean Step 3 coach bar + 使用引导 header entry to ImStage without dropping v1.5 anchors", () => {
    const src = read(path.join(componentsRoot, "ImStage.tsx"));
    for (const anchor of [
      'data-testid="first-run-coach-bar"',
      'data-testid="close-coach-bar-btn"',
      'data-testid="chat-header-guide-btn"',
      "export function OnboardingCoachBar",
      "export interface OnboardingCoachState",
      "重新打开引导",
      "完成引导 ×",
      "<span>使用引导</span>",
      "[1] 点「打开成果」，在右侧纸面划选段落或点表格批注",
      "[2] 对比后点「采用此方案」或「继续修改」",
      "[3] 满意后在「更多与习惯」里存为长期助手或设为定时任务",
      // v1.5 anchors preserved
      'data-testid="chat-header-more-btn"',
      'data-testid="deliverable-card"',
      'data-testid="open-deliverable-btn"',
      'data-testid="deliverable-process-btn"',
      'data-testid="select-variant-btn"',
      'data-testid="shared-bot-policy-banner"',
      "shouldRenderInlineTaskCard",
      "task.artifacts.length > 0",
    ]) {
      expect(src, `Missing ${anchor} in ImStage.tsx`).toContain(anchor);
    }
    expect(src).not.toContain("<span>工作台产物</span>");
    expect(src).not.toContain("<Code2");

    const railSrc = read(path.join(componentsRoot, "GlobalRail.tsx"));
    expect(railSrc).toContain('data-testid="open-guide-btn"');
    expect(railSrc).toContain("<span>新手引导 · 3 步上手</span>");
    expect(railSrc).toContain('data-testid="rail-settings-btn"');
    expect(railSrc).toContain('data-testid="rail-plaza"');
    expect(railSrc).not.toContain('data-testid="rail-camp"');
    expect(railSrc).not.toContain("<span>工作室</span>");
  });

  it("8) styles the v2.0 Warm-Stone surfaces (home stage, 2-column frosted Welcome Studio, 56% paper workbench, calm sidebar) with mobile rules intact", () => {
    const css = read(path.join(clientRoot, "styles.css"));
    for (const selector of [
      ".bc-home-stage",
      ".bc-home-hero",
      "max-width: 740px;",
      ".bc-home-composer-card",
      ".bc-first-run-backdrop",
      "backdrop-filter: blur(18px);",
      ".bc-first-run-modal",
      ".bc-welcome-studio-grid",
      ".bc-welcome-studio-main",
      ".bc-welcome-studio-preview",
      ".bc-welcome-preview-card",
      ".bc-setup-advanced-details",
      ".bc-first-run-step-pill",
      ".bc-coach-bar",
      ".bc-sidebar-new-task-btn",
      ".bc-archived-demos-toggle",
      ".bc-status-dot",
      ".bc-segmented",
      ".bc-shell.bc-shell-workbench-open",
      ".bc-workbench-paper",
      ".bc-shell.bc-sidebar-collapsed .bc-sidebar",
      ".bc-shell.mobile-im-list-active .bc-home-stage",
      "@media (max-width: 768px)",
      ".bc-btn",
      ".bc-stage-actions",
    ]) {
      expect(css, `Missing ${selector} in styles.css`).toContain(selector);
    }
  });
});
