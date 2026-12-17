import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  CollabExecutionMode,
  DeliverableVariantCandidate,
  WorkspaceTask,
} from "../apps/web/src/client/types.js";
import {
  THEME_STORAGE_KEY,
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

describe("BotCamp v1.5 + v2.0 Crafted UI (`v20-craft-workbench`): Shared home theme, Editorial Chat, Restrained Deliverable Card & 56% Split-Screen Paper Workbench", () => {
  const repoRoot = process.cwd();
  const webRoot = path.join(repoRoot, "apps/web");
  const clientRoot = path.join(webRoot, "src/client");
  const componentsRoot = path.join(clientRoot, "components");

  it("1) enforces strict clean-room rules across ALL apps/web/src/client files (zero node:*, packages-optional, localStorage, http(s)://, or raw internal IDs)", () => {
    const allClientFiles = collectFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(allClientFiles.length).toBeGreaterThanOrEqual(24);

    for (const filePath of allClientFiles) {
      const src = fs.readFileSync(filePath, "utf8");
      expect(src, `node:* import in ${filePath}`).not.toMatch(
        /from\s+["']node:/,
      );
      expect(src, `packages-optional in ${filePath}`).not.toContain(
        "packages-optional",
      );
      expect(src, `@botcamp/oar-host in ${filePath}`).not.toContain(
        "@botcamp/oar-host",
      );
      expect(src, `@botiverse/oar in ${filePath}`).not.toContain(
        "@botiverse/oar",
      );
      expect(src, `localStorage in ${filePath}`).not.toContain("localStorage");
      expect(src, `external asset URL in ${filePath}`).not.toMatch(
        /(?:src|href|url)\s*[=(]\s*["']?https?:\/\//i,
      );
      expect(src, `pr_alice in ${filePath}`).not.toContain("pr_alice");
      expect(src, `dom_alice_work in ${filePath}`).not.toContain(
        "dom_alice_work",
      );
    }

    const v15ClientFiles = [
      path.join(clientRoot, "types.ts"),
      path.join(clientRoot, "api.ts"),
      path.join(clientRoot, "App.tsx"),
      path.join(clientRoot, "styles.css"),
      path.join(componentsRoot, "GlobalRail.tsx"),
      path.join(componentsRoot, "ContextSidebar.tsx"),
      path.join(componentsRoot, "ImStage.tsx"),
      path.join(componentsRoot, "InspectorDrawer.tsx"),
    ];
    for (const filePath of v15ClientFiles) {
      expect(fs.existsSync(filePath), `Missing ${filePath}`).toBe(true);
      const src = fs.readFileSync(filePath, "utf8");
      expect(src, `http(s):// in ${filePath}`).not.toMatch(/https?:\/\//i);
      expect(src, `localStorage in ${filePath}`).not.toContain("localStorage");
    }
  });

  it("2) defaults App.tsx to the shared opportunity home Daylight theme, wires 56% Split-Screen Workbench class, and keeps ux-state loadStoredTheme untouched", () => {
    const emptyStore: StorageLike = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(THEME_STORAGE_KEY).toBe("botcamp_v08_theme");
    expect(loadStoredTheme(emptyStore)).toBe("night");

    const appSrc = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    expect(appSrc).toContain("THEME_STORAGE_KEY");
    expect(appSrc).toContain("window.sessionStorage.getItem(THEME_STORAGE_KEY)");
    expect(appSrc).toContain('return "daylight";');
    expect(appSrc).toContain('"thr_v15_product_showcase"');
    expect(appSrc).toContain('"thr_hq_supergroup"');
    expect(appSrc).toContain("handleSelectTaskVariant");
    expect(appSrc).toContain("已采用所选方案");
    expect(appSrc).toContain('drawer.kind === "workspace_task"');
    expect(appSrc).toContain("bc-shell-workbench-open");

    const stylesSrc = fs.readFileSync(
      path.join(clientRoot, "styles.css"),
      "utf8",
    );
    const theme = fs.readFileSync(path.join(clientRoot, "styles/theme.css"), "utf8");
    expect(stylesSrc).toContain('@import "./styles/theme.css"');
    const daylight = theme.match(/\[data-theme="daylight"\][^{]*\{([^}]+)\}/)?.[1];
    const night = theme.match(/\[data-theme="night"\][^{]*\{([^}]+)\}/)?.[1];
    expect(daylight).toContain("--ui-canvas: #fbfaf7;");
    expect(daylight).toContain("--ui-surface: #fff;");
    expect(daylight).toContain("--ui-light: #f6f7f3;");
    expect(daylight).toContain("--ui-ink: #1c2c25;");
    expect(daylight).toContain("--ui-primary: #175940;");
    expect(daylight).toContain("--ui-wash: #eaf4eb;");
    expect(night).toContain("--ui-primary: #116044;");
    expect(night).toContain("--ui-accent: #8de0b5;");
    expect(theme).toContain("--bg-stage: var(--ui-canvas);");
    expect(theme).toContain("--bg-input: var(--ui-surface);");
    expect(theme).toContain("--bg-bubble-me: var(--ui-wash);");
    expect(theme).toContain("--bg-bubble-other: var(--ui-surface);");
    expect(theme).toContain("--text-primary: var(--ui-ink);");
    expect(theme).toContain("--chat-pattern: none;");
    expect(stylesSrc).toMatch(/\.bc-btn\.primary\s*\{[^}]*background: var\(--ui-primary\)/);
    // Preserve the 56% split-screen paper workbench.
    expect(stylesSrc).toContain(".bc-shell.bc-shell-workbench-open .bc-sidebar");
    expect(stylesSrc).toContain(".bc-shell.bc-shell-workbench-open .bc-im-stage");
    expect(stylesSrc).toContain(".bc-shell.bc-shell-workbench-open .bc-drawer");
    expect(stylesSrc).toContain("flex: 1 1 56%;");
    expect(stylesSrc).toContain(".bc-workbench-paper");
  });

  it("3) verifies GlobalRail (4 top items + 设置 popover + Avatar) and banner-free ContextSidebar with 待处理 & 收藏 filters", () => {
    const railSrc = fs.readFileSync(
      path.join(componentsRoot, "GlobalRail.tsx"),
      "utf8",
    );
    for (const anchor of [
      'data-testid="global-rail"',
      'data-testid="rail-im"',
      'data-testid="rail-plaza"',
      'data-testid="rail-workspace"',
      'data-testid="rail-settings-btn"',
      'data-testid="rail-settings-popover"',
      'data-testid="open-setup-wizard-btn"',
      'data-testid="rail-directory"',
      'data-testid="runner-indicator"',
      'data-testid="theme-toggle"',
      'data-testid="toggle-minimalist-mode-btn"',
      'data-testid="open-guide-btn"',
      'data-testid="open-governance-export-btn"',
      'data-testid="account-switcher-btn"',
      'data-testid="open-register-modal"',
    ]) {
      expect(railSrc, `Missing ${anchor} in GlobalRail.tsx`).toContain(anchor);
    }
    expect(railSrc).not.toContain('data-testid="rail-camp"');
    expect(railSrc).not.toContain("<span>工作室</span>");
    expect(railSrc).toContain("对接中心");
    expect(railSrc).toContain("人脉助理");
    expect(railSrc).toContain("bc-status-dot");

    const sidebarSrc = fs.readFileSync(
      path.join(componentsRoot, "ContextSidebar.tsx"),
      "utf8",
    );
    expect(sidebarSrc).toContain('data-testid="filter-needs-action-btn"');
    expect(sidebarSrc).toContain("<span>待处理</span>");
    expect(sidebarSrc).toContain('data-testid="sidebar-saved-shortcut-btn"');
    expect(sidebarSrc).toContain("<span>收藏</span>");
    expect(sidebarSrc).toContain("<span>连接电脑上的助手</span>");
    expect(sidebarSrc).toContain("function cleanPreviewText");
    // Stacked promo/warning banners above thread list are eliminated
    expect(sidebarSrc).not.toContain('data-testid="matched-screening-banner"');
    expect(sidebarSrc).not.toContain('data-testid="pending-approval-banner"');
    expect(sidebarSrc).not.toContain("我的收藏（零 Agent 直达）");
  });

  it("4) verifies Editorial Chat Stream, Restrained Deliverable Card, Segmented Variant Switcher, Paper-First Workbench Drawer & Clean Composer", () => {
    const imSrc = fs.readFileSync(
      path.join(componentsRoot, "ImStage.tsx"),
      "utf8",
    );

    // Subtractive header & ⋯ menu
    expect(imSrc).toContain('data-testid="chat-header-more-btn"');
    expect(imSrc).toContain('data-testid="chat-header-more-menu"');
    expect(imSrc).toContain("助手在线就绪 · 直接发资料或说想做什么");
    // Daylight sender contrast fixed (never washed-out pastel hsl(..., 82%, 72%))
    expect(imSrc).not.toContain("82%, 72%)");
    expect(imSrc).toContain('color: "var(--text-primary)"');

    // Restrained Deliverable Card & Segmented Variant Switcher
    for (const anchor of [
      'data-testid="deliverable-card"',
      'data-testid="open-deliverable-btn"',
      'data-testid="revise-task-btn"',
      'data-testid="deliverable-process-btn"',
      'data-testid="select-variant-btn"',
    ]) {
      expect(imSrc, `Missing ${anchor} in ImStage.tsx`).toContain(anchor);
    }
    expect(imSrc).toContain("variant-tab-");
    expect(imSrc).toContain("bc-segmented");
    expect(imSrc).toContain("<span>打开成果</span>");
    expect(imSrc).toContain("采用此方案");
    expect(imSrc).toContain("<span>继续修改</span>");
    expect(imSrc).toContain("<span>确认采用</span>");
    expect(imSrc).toContain("更多与习惯");
    expect(imSrc).toContain("交付文件");
    expect(imSrc).toContain("已核对");
    expect(imSrc).not.toContain('["章节结构完整性", "核心要点核对"]');
    expect(imSrc).toContain('hasHeroDeliverable && thread.thread_kind !== "direct"');
    expect(imSrc).toContain("待你确认");
    expect(imSrc).toContain("查看完整说明 ▾");
    expect(imSrc).toContain("firstCleanParagraph");

    // Developer jargon button & raw code-snippet button removed from ImStage
    expect(imSrc).not.toContain("查看产物 / 审阅 Diff");
    expect(imSrc).not.toContain("<span>工作台产物</span>");
    expect(imSrc).not.toContain("<Code2");

    expect(imSrc).not.toMatch(/composer-collab|COLLAB_MODE_OPTIONS|collab_execution_mode/);
    expect(imSrc).toContain("<ArrowUp");
    expect(imSrc).toContain(
      "拖入资料，或直接说想做什么（如：整理成客户能看懂的产品介绍）...",
    );

    // Paper-First Workbench in InspectorDrawer (document rendered BEFORE collapsible metadata details!)
    const drawerSrc = fs.readFileSync(
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).toContain("成果阅读与直接批注");
    expect(drawerSrc).not.toContain("工作台产物与 Diff 审阅");
    const paperIdx = drawerSrc.indexOf('className="bc-workbench-paper"');
    const detailsIdx = drawerSrc.indexOf('className="bc-workbench-details"');
    expect(paperIdx).toBeGreaterThan(-1);
    expect(detailsIdx).toBeGreaterThan(paperIdx);
    expect(drawerSrc).toContain("任务详情、权限说明与保存为长期习惯");

    // Refined segmented mode bar & hover-reveal block pill in ArtifactAnnotatableViewer
    const viewerSrc = fs.readFileSync(
      path.join(componentsRoot, "ArtifactAnnotatableViewer.tsx"),
      "utf8",
    );
    expect(viewerSrc).toContain("bc-viewer-modebar");
    expect(viewerSrc).toContain("阅读与批注");
    expect(viewerSrc).toContain("改动对比");
    expect(viewerSrc).toContain("<span>源码</span>");
    expect(viewerSrc).toContain("bc-block-annotate-btn");

    const apiSrc = fs.readFileSync(path.join(clientRoot, "api.ts"), "utf8");
    expect(apiSrc).toContain("collab_execution_mode?: CollabExecutionMode");
    expect(apiSrc).toContain("selectTaskVariant(");
    expect(apiSrc).toContain("/select-variant");

    // Compile-time type contract check for CollabExecutionMode & DeliverableVariantCandidate
    const sampleMode: CollabExecutionMode = "compare_two";
    const sampleVariant: DeliverableVariantCandidate = {
      variant_id: "var_a",
      label: "方案 A · 商务简洁版",
      author_bot_handle: "writer_a",
      author_display_name: "方案助手 A",
      summary: "突出核心商业收益与三步落地",
      filename: "product-intro-a.md",
      language: "markdown",
      content: "# 产品介绍\n\n核心价值清晰。",
    };
    const partialTaskCheck: Pick<
      WorkspaceTask,
      | "checked_items"
      | "pending_confirmations"
      | "collab_execution_mode"
      | "variant_candidates"
      | "selected_variant_id"
    > = {
      checked_items: ["章节结构完整性", "核心要点核对"],
      pending_confirmations: ["请核对报价区间"],
      collab_execution_mode: sampleMode,
      variant_candidates: [sampleVariant],
      selected_variant_id: "var_a",
    };
    expect(partialTaskCheck.variant_candidates?.[0]?.variant_id).toBe("var_a");
  });
});
