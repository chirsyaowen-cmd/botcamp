import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import { buildSimpleUnifiedDiff } from "../services/api/src/bc-golden-paths.js";
import {
  BotCampApiGateway,
  type CampOverviewView,
  type PlatformSocialPostView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import { deriveOfficeState } from "../apps/web/src/client/office/office-model.js";
import type {
  CampVillagerOverviewItem,
  WorkspaceTask as ClientWorkspaceTask,
} from "../apps/web/src/client/types.js";

const activeGateways: BotCampApiGateway[] = [];
const tempDirs: string[] = [];

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function trackGateway(gw: BotCampApiGateway): BotCampApiGateway {
  activeGateways.push(gw);
  return gw;
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function verifyGitApplyClean(params: {
  readonly filename: string;
  readonly before: string;
  readonly after: string;
  readonly patch: string;
  readonly isAdded?: boolean;
}): void {
  const repoDir = makeTempDir("bc-r04-git-apply-");
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  const filePath = path.join(repoDir, params.filename);
  if (!params.isAdded) {
    fs.writeFileSync(filePath, params.before, "utf8");
  }
  const patchPath = path.join(repoDir, "change.patch");
  fs.writeFileSync(patchPath, params.patch, "utf8");
  execFileSync("git", ["apply", "--check", patchPath], { cwd: repoDir });
  execFileSync("git", ["apply", patchPath], { cwd: repoDir });
  expect(fs.readFileSync(filePath, "utf8")).toBe(params.after);
}

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Round 4 Audit Fixes (all 31 findings across r04_a, r04_b, r04_c)", () => {
  it("r04_a #1-#2: direct POST /workspace/tasks defaults omitted mode to single and reuses exact task_id + syncs ledger", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };

    const dm = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: { thread_kind: "direct", target_handle: "doc_helper" },
    });
    expect(dm.status).toBe(201);
    const threadId = (dm.body as { thread: { thread_id: string } }).thread.thread_id;

    // #1: explicit single reuses task_id (no duplicate task) and syncs ledger
    const explicitRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks",
      headers: aliceHdr,
      body: {
        thread_id: threadId,
        assigned_bot_handle: "doc_helper",
        title: "显式单助手任务",
        goal: "输出一份简洁的季度总结",
        collab_execution_mode: "single",
      },
    });
    expect(explicitRes.status).toBe(201);
    const explicitId = (explicitRes.body as { task: WorkspaceTaskView }).task.task_id;
    await gw.botOrchestrator.waitForIdle();

    const listAfterExplicit = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(threadId)}`,
        headers: aliceHdr,
      })
    ).body as { items: WorkspaceTaskView[] };
    expect(listAfterExplicit.items).toHaveLength(1);
    expect(listAfterExplicit.items[0]?.task_id).toBe(explicitId);
    expect(listAfterExplicit.items[0]?.status).toBe("delivered");
    expect(listAfterExplicit.items[0]?.artifacts.length).toBeGreaterThan(0);

    const ledgerRes1 = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/ledger/tasks/${explicitId}`,
      headers: aliceHdr,
    });
    expect(ledgerRes1.status).toBe(200);
    expect((ledgerRes1.body as { task: { state: string } }).task.state).toBe("delivered");

    // #2: omitted collab_execution_mode defaults to single and executes on exact task_id
    const omittedRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks",
      headers: aliceHdr,
      body: {
        thread_id: threadId,
        assigned_bot_handle: "doc_helper",
        title: "省略模式默认单助手任务",
        goal: "整理一份上线核对表",
      },
    });
    expect(omittedRes.status).toBe(201);
    const omittedId = (omittedRes.body as { task: WorkspaceTaskView }).task.task_id;
    await gw.botOrchestrator.waitForIdle();

    const omittedGet = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${omittedId}`,
      headers: aliceHdr,
    });
    expect(omittedGet.status).toBe(200);
    const omittedTask = (omittedGet.body as { task: WorkspaceTaskView }).task;
    expect(omittedTask.status).toBe("delivered");
    expect(omittedTask.collab_execution_mode).toBe("single");
    expect(omittedTask.artifacts.length).toBeGreaterThan(0);
  });

  it("r04_a #3-#9: terminal guards, variant snapshot restore, runner variant sync, undelivered snapshot guard, strict target_revision, multi-file baseline & git-apply-clean diffs", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const alice = must(gw.platformStore.resolveActorByHandle("alice"), "alice");
    const docBot = must(gw.platformStore.resolveActorByHandle("doc_helper"), "doc_helper");

    // #3: terminal stopped & failed reject /revise and /rollback with 409 INVALID_STATE_TRANSITION
    for (const termStatus of ["stopped", "failed"] as const) {
      const termTask = gw.platformStore.createWorkspaceTask({
        threadId: null,
        title: `Terminal ${termStatus}`,
        goal: "Check terminal guards",
        requestedByActorId: alice.actor_id,
        assignedBotActorId: docBot.actor_id,
        status: termStatus,
        revision: 2,
        artifacts: [
          {
            revision: 1,
            filename: "draft.md",
            language: "markdown",
            content: "# v1\n",
            summary: "v1",
          },
          {
            revision: 2,
            filename: "draft.md",
            language: "markdown",
            content: "# v2\n",
            summary: "v2",
          },
        ],
      });
      const revRes = await gw.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${termTask.task_id}/revise`,
        headers: aliceHdr,
        body: { feedback: "try revising terminal" },
      });
      expect(revRes.status).toBe(409);
      expect((revRes.body as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
      );

      const rbRes = await gw.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${termTask.task_id}/rollback`,
        headers: aliceHdr,
        body: { target_revision: 1 },
      });
      expect(rbRes.status).toBe(409);
      expect((rbRes.body as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
      );
    }

    // #4 & #5 & #7 & #9: compare_two variant snapshot rollback + runner delivery sync + strict target_revision + git apply clean
    const dm = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: { thread_kind: "direct", target_handle: "doc_helper" },
    });
    const threadId = (dm.body as { thread: { thread_id: string } }).thread.thread_id;
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: aliceHdr,
      body: {
        body: "对比采购方案 A 与 B",
        collab_execution_mode: "compare_two",
      },
    });
    await gw.botOrchestrator.waitForIdle();

    const tasksList = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(threadId)}`,
        headers: aliceHdr,
      })
    ).body as { items: WorkspaceTaskView[] };
    const cmpTask = must(tasksList.items[0], "cmpTask");
    expect(cmpTask.selected_variant_id).toBe("var_a");
    const v1ContentA = must(cmpTask.artifacts[0], "cmpTask.artifacts[0]").content;

    // v2: switch to var_b without accepting
    const switchB = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${cmpTask.task_id}/select-variant`,
      headers: aliceHdr,
      body: { variant_id: "var_b", accept: false },
    });
    expect(switchB.status).toBe(200);
    const v2Task = (switchB.body as { task: WorkspaceTaskView }).task;
    expect(v2Task.selected_variant_id).toBe("var_b");
    expect(v2Task.artifacts[0]?.unified_diff).toBeTruthy();
    const v2Art0 = must(v2Task.artifacts[0], "v2Task.artifacts[0]");
    const v2Prev0 = must(v2Task.previous_artifacts[0], "v2Task.previous_artifacts[0]");
    verifyGitApplyClean({
      filename: v2Art0.filename,
      before: v2Prev0.content,
      after: v2Art0.content,
      patch: must(v2Art0.unified_diff, "v2Art0.unified_diff"),
    });

    // #5: Simulate Runner-style revision delivery (omitting variantCandidates & unified_diff) while var_b is selected
    gw.platformStore.beginWorkspaceTaskRevision({
      taskId: cmpTask.task_id,
      actorId: alice.actor_id,
      feedback: "Append QA-RUNNER-V3",
      skipInsertingUserMessage: true,
    });
    // #6: While queued at v3 (undelivered!), artifacts MUST be empty (NOT stale v2)
    const queuedV3 = gw.platformStore.getWorkspaceTask(cmpTask.task_id);
    expect(queuedV3.revision).toBe(3);
    expect(queuedV3.artifacts).toHaveLength(0);
    expect(queuedV3.previous_artifacts.length).toBeGreaterThan(0);

    const v3Content = `${v2Art0.content}\n\nQA-RUNNER-V3\n`;
    const deliveredV3 = gw.platformStore.completeWorkspaceTaskDelivery({
      taskId: cmpTask.task_id,
      summary: "Runner delivered v3",
      artifacts: [
        {
          filename: v2Art0.filename,
          language: "markdown",
          content: v3Content,
          summary: "v3",
        },
      ],
    });
    const deliveredV3Art0 = must(
      deliveredV3.task.artifacts[0],
      "deliveredV3.task.artifacts[0]",
    );
    expect(deliveredV3Art0.unified_diff).toBeTruthy();
    verifyGitApplyClean({
      filename: deliveredV3Art0.filename,
      before: v2Art0.content,
      after: v3Content,
      patch: must(deliveredV3Art0.unified_diff, "deliveredV3Art0.unified_diff"),
    });
    const varBAfterRunner = deliveredV3.task.variant_candidates?.find(
      (v) => v.variant_id === "var_b",
    );
    expect(varBAfterRunner?.content).toContain("QA-RUNNER-V3");

    // Re-selecting var_b MUST keep QA-RUNNER-V3!
    const reselectB = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${cmpTask.task_id}/select-variant`,
      headers: aliceHdr,
      body: { variant_id: "var_b", accept: false },
    });
    expect(reselectB.status).toBe(200);
    expect(
      (reselectB.body as { task: WorkspaceTaskView }).task.artifacts[0]?.content,
    ).toContain("QA-RUNNER-V3");

    // #7: Strict target_revision validation (float 1.9, string "1", "abc", 0, >= current -> 400)
    for (const badTarget of [1.9, "1", "abc", 0, -1, 4, 99]) {
      const badRb = await gw.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${cmpTask.task_id}/rollback`,
        headers: aliceHdr,
        body: { target_revision: badTarget },
      });
      expect(badRb.status, `target_revision=${JSON.stringify(badTarget)}`).toBe(400);
    }

    // #4: Rollback to v1 restores both v1 content AND selected_variant_id === "var_a"!
    const rbToV1 = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${cmpTask.task_id}/rollback`,
      headers: aliceHdr,
      body: { target_revision: 1 },
    });
    expect(rbToV1.status).toBe(200);
    const v5Task = (rbToV1.body as { task: WorkspaceTaskView }).task;
    expect(v5Task.artifacts[0]?.content).toBe(v1ContentA);
    expect(v5Task.selected_variant_id).toBe("var_a");
    const v5Art0 = must(v5Task.artifacts[0], "v5Task.artifacts[0]");
    const v5Prev0 = must(v5Task.previous_artifacts[0], "v5Task.previous_artifacts[0]");
    verifyGitApplyClean({
      filename: v5Art0.filename,
      before: v5Prev0.content,
      after: v5Art0.content,
      patch: must(v5Art0.unified_diff, "v5Art0.unified_diff"),
    });

    // #8: Multi-file rollback matches baseline strictly by filename (change_kind="added" when missing)
    const multiTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Multi-file rollback",
      goal: "Test filename baseline",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      revision: 1,
      artifacts: [
        { filename: "main.md", language: "markdown", content: "# Main\n", summary: "main" },
        { filename: "appendix.md", language: "markdown", content: "# Appendix\n", summary: "app" },
      ],
    });
    gw.platformStore.beginWorkspaceTaskRevision({
      taskId: multiTask.task_id,
      actorId: alice.actor_id,
      feedback: "Replace with later.md",
      skipInsertingUserMessage: true,
    });
    gw.platformStore.completeWorkspaceTaskDelivery({
      taskId: multiTask.task_id,
      summary: "v2 later.md only",
      artifacts: [
        { filename: "later.md", language: "markdown", content: "# Later Only\n", summary: "later" },
      ],
    });
    const multiRb = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${multiTask.task_id}/rollback`,
      headers: aliceHdr,
      body: { target_revision: 1 },
    });
    expect(multiRb.status).toBe(200);
    const restoredMulti = (multiRb.body as { task: WorkspaceTaskView }).task;
    expect(restoredMulti.artifacts).toHaveLength(2);
    for (const art of restoredMulti.artifacts) {
      expect(art.change_kind).toBe("added");
      expect(art.base_content).toBeNull();
      expect(art.unified_diff).toContain("--- /dev/null");
      verifyGitApplyClean({
        filename: art.filename,
        before: "",
        after: art.content,
        patch: must(art.unified_diff, "art.unified_diff"),
        isAdded: true,
      });
    }
  });

  it("r04_b #1-#7 & #12: escaped/code-span pipes, header/separator column guards, scoped add-column, batch line offsets, line-scoped multi-line replace, matched quotes, EOF diff, email/scoped-pkg titles", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const alice = must(gw.platformStore.resolveActorByHandle("alice"), "alice");
    const docBot = must(gw.platformStore.resolveActorByHandle("doc_helper"), "doc_helper");

    // #1: Escaped pipe `a\|b` & code-span `` `a|b` `` in 3-col table updates EXACT col 2 (not col 3!)
    const pipeTableDoc = [
      "# 表格测试",
      "",
      "| 项 | 表达式 | 建议 |",
      "| :--- | :---: | ---: |",
      "| R1 | a\\|b | 保持 |",
      "| R2 | `a|b` | 保持2 |",
      "",
      "## 第二张表",
      "| X | Y |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
    ].join("\n");

    const tblTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "表格批注回归",
      goal: "表格",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      artifacts: [
        { filename: "tbl.md", language: "markdown", content: pipeTableDoc, summary: "tbl" },
      ],
    });

    const pipeRev = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${tblTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "tbl.md",
            anchor_kind: "table_cells",
            excerpt: "a\\|b",
            instruction: "改为「甲」",
          },
          {
            artifact_filename: "tbl.md",
            anchor_kind: "table_cells",
            excerpt: "`a|b`",
            instruction: "改为「乙」",
          },
        ],
      },
    });
    expect(pipeRev.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterPipe = gw.platformStore.getWorkspaceTask(tblTask.task_id);
    expect(afterPipe.artifacts[0]?.content).toContain("| R1 | 甲 | 保持 |");
    expect(afterPipe.artifacts[0]?.content).toContain("| R2 | 乙 | 保持2 |");

    // #2: Separator alignment column-count mismatch rejected with 409 (never appended to EOF or breaking column count)
    const badSep = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${tblTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "tbl.md",
            anchor_kind: "table_cells",
            line_start: 4,
            excerpt: "| :--- | :---: | ---: |",
            instruction: "改为「| --- | --- |」",
          },
        ],
      },
    });
    expect(badSep.status).toBe(409);

    // #2: Header + separator multi-line mismatch also rejected with 409
    const badHdrSep = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${tblTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "tbl.md",
            anchor_kind: "line_range",
            line_start: 3,
            line_end: 4,
            excerpt: "| 项 | 表达式 | 建议 |\n| :--- | :---: | ---: |",
            instruction: "改为「| 项 | 建议 |\n| --- | --- |」",
          },
        ],
      },
    });
    expect(badHdrSep.status).toBe(409);

    // #3: "新增备注列" inserts genuine new `| 备注 |` column ONLY in target table, preserving alignment and leaving data cells empty (no +14.5%)
    const addColRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${tblTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "tbl.md",
            anchor_kind: "table_cells",
            line_start: 3,
            excerpt: "| 项 | 表达式 | 建议 |",
            instruction: "新增备注列",
          },
        ],
      },
    });
    expect(addColRes.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterAddCol = must(
      gw.platformStore.getWorkspaceTask(tblTask.task_id).artifacts[0],
      "tblTask.artifacts[0]",
    ).content;
    expect(afterAddCol).toContain("| 项 | 表达式 | 建议 | 备注 |");
    expect(afterAddCol).toContain("| :--- | :---: | ---: | --- |");
    expect(afterAddCol).toContain("| R1 | 甲 | 保持 |  |");
    expect(afterAddCol).not.toContain("+14.5%");
    // Second table stays untouched!
    expect(afterAddCol).toContain("| X | Y |\n| --- | --- |\n| 1 | 2 |");

    // #4: Batch annotations resolve against original line numbers (line 1 heading insert does NOT shift line 5 table data row!)
    const batchDoc = [
      "# 标题",
      "",
      "| 项 | 数值 | 建议 |",
      "| --- | --- | --- |",
      "| R1 | 100 | 原建议 |",
    ].join("\n");
    const batchTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Batch line offset",
      goal: "Test batch line offsets",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      artifacts: [{ filename: "b.md", language: "markdown", content: batchDoc, summary: "b" }],
    });
    const batchRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${batchTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "b.md",
            anchor_kind: "line_range",
            line_start: 1,
            excerpt: "# 标题",
            instruction: "补充说明：这是抬头备注",
          },
          {
            artifact_filename: "b.md",
            anchor_kind: "line_range",
            line_start: 5,
            excerpt: "",
            instruction: "改为「999」",
          },
        ],
      },
    });
    expect(batchRes.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterBatch = must(
      gw.platformStore.getWorkspaceTask(batchTask.task_id).artifacts[0],
      "batchTask.artifacts[0]",
    ).content;
    expect(afterBatch).toContain("| 项 | 数值 | 建议 |");
    expect(afterBatch).toContain("| R1 | 100 | 999 |");

    // #5: Multi-line duplicate excerpt honors explicit line_start/line_end (replaces bottom occurrence, NOT top!)
    const dupDoc = [
      "# Top",
      "重复第一行",
      "重复第二行",
      ...Array.from({ length: 10 }, (_, i) => `中间段落 ${String(i + 1)}`),
      "重复第一行",
      "重复第二行",
    ].join("\n");
    const dupTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Duplicate multi-line",
      goal: "Honor line_start",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      artifacts: [{ filename: "dup.md", language: "markdown", content: dupDoc, summary: "dup" }],
    });
    const dupRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${dupTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "dup.md",
            anchor_kind: "line_range",
            line_start: 14,
            line_end: 15,
            excerpt: "重复第一行\n重复第二行",
            instruction: "改为「文末更新第一行\n文末更新第二行」",
          },
        ],
      },
    });
    expect(dupRes.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterDup = must(
      gw.platformStore.getWorkspaceTask(dupTask.task_id).artifacts[0],
      "dupTask.artifacts[0]",
    ).content;
    expect(afterDup.startsWith("# Top\n重复第一行\n重复第二行")).toBe(true);
    expect(afterDup.endsWith("文末更新第一行\n文末更新第二行")).toBe(true);

    // #6: Matched quote pairs preserve inner `"` and code fences!
    const quoteDoc = "# 配置说明\n\n旧配置文本\n";
    const quoteTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Quote test",
      goal: "Matched quotes",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      artifacts: [{ filename: "q.md", language: "markdown", content: quoteDoc, summary: "q" }],
    });
    const q1 = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${quoteTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "q.md",
            anchor_kind: "text_quote",
            excerpt: "旧配置文本",
            instruction: '改为「```js\nconsole.log("OK");\n```\n配置为 {"enabled": true}」',
          },
        ],
      },
    });
    expect(q1.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterQuote = must(
      gw.platformStore.getWorkspaceTask(quoteTask.task_id).artifacts[0],
      "quoteTask.artifacts[0]",
    ).content;
    expect(afterQuote).toContain('```js\nconsole.log("OK");\n```');
    expect(afterQuote).toContain('配置为 {"enabled": true}');

    // #7: EOF append diff with trailing LF and without trailing LF are both git-apply clean!
    const beforeLf = "line1\nline2\n";
    const afterLf = "line1\nline2\nline3\n";
    const patchLf = must(buildSimpleUnifiedDiff("eof.txt", beforeLf, afterLf), "patchLf");
    verifyGitApplyClean({ filename: "eof.txt", before: beforeLf, after: afterLf, patch: patchLf });

    const beforeNoLf = "line1\nline2";
    const afterNoLf = "line1\nline2\nline3";
    const patchNoLf = must(buildSimpleUnifiedDiff("eof2.txt", beforeNoLf, afterNoLf), "patchNoLf");
    expect(patchNoLf).toContain("\\ No newline at end of file");
    verifyGitApplyClean({ filename: "eof2.txt", before: beforeNoLf, after: afterNoLf, patch: patchNoLf });

    // #12: Email & scoped npm package preserved intact in deliverable heading/title!
    const dm = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: { thread_kind: "direct", target_handle: "doc_helper" },
    });
    const dmId = (dm.body as { thread: { thread_id: string } }).thread.thread_id;
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${dmId}/messages`,
      headers: aliceHdr,
      body: { body: "请撰写 sales@example.com 投递失败分析" },
    });
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${dmId}/messages`,
      headers: aliceHdr,
      body: { body: "请整理 @scope/pkg 升级指南" },
    });
    await gw.botOrchestrator.waitForIdle();
    const dmTasks = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(dmId)}`,
        headers: aliceHdr,
      })
    ).body as { items: WorkspaceTaskView[] };
    expect(dmTasks.items.some((t) => t.title.includes("sales@example.com"))).toBe(true);
    expect(dmTasks.items.some((t) => t.title.includes("@scope/pkg"))).toBe(true);
  });

  it("r04_b #8-#11: blocked secondary bots filtered, offline cloud/runner secondary honest failure/degradation, per-revision checked_items, and review history preserved after bot delete", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const alice = must(gw.platformStore.resolveActorByHandle("alice"), "alice");
    const dataHelper = must(gw.platformStore.resolveActorByHandle("data_helper"), "data_helper");

    // #8: Block data_helper -> split_roles, compare_two, and explicit /handoff MUST NOT use data_helper!
    const blkRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/blocks",
      headers: {authorization:"Bearer " + gw.platformStore.loginHumanAccount({handle:"alice"}).session_token},
      body: { blocked_handle: "data_helper" },
    });
    expect(blkRes.status).toBe(201);

    const dmDoc = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: { thread_kind: "direct", target_handle: "doc_helper" },
    });
    const dmDocId = (dmDoc.body as { thread: { thread_id: string } }).thread.thread_id;

    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${dmDocId}/messages`,
      headers: aliceHdr,
      body: { body: "起草方案", collab_execution_mode: "compare_two" },
    });
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${dmDocId}/messages`,
      headers: aliceHdr,
      body: { body: "分工起草报告", collab_execution_mode: "split_roles" },
    });
    await gw.botOrchestrator.waitForIdle();

    const docTasks = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(dmDocId)}`,
        headers: aliceHdr,
      })
    ).body as { items: WorkspaceTaskView[] };
    for (const t of docTasks.items) {
      expect(
        (t.variant_candidates ?? []).some(
          (v) => v.author_bot_handle === "data_helper",
        ),
      ).toBe(false);
      expect(
        t.reviews.some((r) => r.reviewer_bot.actor_id === dataHelper.actor_id),
      ).toBe(false);
    }

    const blockedHandoff = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${must(docTasks.items[0], "docTasks.items[0]").task_id}/handoff`,
      headers: aliceHdr,
      body: { reviewer_bot_handle: "data_helper" },
    });
    expect(blockedHandoff.status).toBe(403);

    // #9: Unconfigured cloud_api secondary bot in split_roles & compare_two records honest failure / template degradation!
    const cloudSecondary = gw.platformStore.createBotActor({
      ownerActorId: alice.actor_id,
      displayName: "无Key云端副手",
      botEngine: "cloud_api",
    });
    const grpCloud = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: {
        thread_kind: "group",
        title: "离线副手核验群",
        member_handles: ["doc_helper", cloudSecondary.handle],
      },
    });
    const grpCloudId = (grpCloud.body as { thread: { thread_id: string } }).thread.thread_id;

    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${grpCloudId}/messages`,
      headers: aliceHdr,
      body: {
        body: `@doc_helper @${cloudSecondary.handle} 分工审校方案`,
        collab_execution_mode: "split_roles",
      },
    });
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${grpCloudId}/messages`,
      headers: aliceHdr,
      body: {
        body: `@doc_helper @${cloudSecondary.handle} 对比两版方案`,
        collab_execution_mode: "compare_two",
      },
    });
    await gw.botOrchestrator.waitForIdle();

    const grpCloudTasks = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(grpCloudId)}`,
        headers: aliceHdr,
      })
    ).body as { items: WorkspaceTaskView[] };
    const splitTask = must(
      grpCloudTasks.items.find((t) => t.collab_execution_mode === "split_roles"),
      "splitTask",
    );
    expect(splitTask.reviews[0]?.status).toBe("failed");
    expect(splitTask.reviews[0]?.verdict).toBeNull();
    expect(splitTask.checked_items).not.toContain("分工起草与交叉审校完成");

    const compareTask = must(
      grpCloudTasks.items.find((t) => t.collab_execution_mode === "compare_two"),
      "compareTask",
    );
    expect(
      compareTask.variant_candidates?.some(
        (v) => v.author_bot_handle === cloudSecondary.handle,
      ),
    ).toBe(false);
    expect(compareTask.checked_items).not.toContain("双方案独立生成完成");

    // #10 & #11: Per-revision checked_items recalculation + delete custom reviewer preserves audit history!
    const customReviewer = gw.platformStore.createBotActor({
      ownerActorId: alice.actor_id,
      displayName: "自建审校官",
      botEngine: "builtin",
    });
    const grpRev = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: {
        thread_kind: "group",
        title: "审校历史群",
        member_handles: ["doc_helper", customReviewer.handle],
      },
    });
    const grpRevId = (grpRev.body as { thread: { thread_id: string } }).thread.thread_id;
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${grpRevId}/messages`,
      headers: aliceHdr,
      body: {
        body: `@doc_helper @${customReviewer.handle} 审校合同初稿`,
        collab_execution_mode: "split_roles",
      },
    });
    await gw.botOrchestrator.waitForIdle();
    const revTask = must(
      (
        (
          await gw.dispatch({
            method: "GET",
            path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(grpRevId)}`,
            headers: aliceHdr,
          })
        ).body as { items: WorkspaceTaskView[] }
      ).items[0],
      "revTask",
    );
    expect(revTask.reviews).toHaveLength(1);
    expect(revTask.checked_items).toContain("分工起草与交叉审校完成");

    // Revise to v2 -> checked_items MUST NOT carry over v1's "分工起草与交叉审校完成"!
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${revTask.task_id}/revise`,
      headers: aliceHdr,
      body: { feedback: "补充违约责任条款" },
    });
    await gw.botOrchestrator.waitForIdle();
    const v2RevTask = gw.platformStore.getWorkspaceTask(revTask.task_id);
    expect(v2RevTask.revision).toBe(2);
    expect(v2RevTask.checked_items).not.toContain("分工起草与交叉审校完成");

    // #11: Delete customReviewer -> task's historical v1 review MUST still exist!
    const delBotRes = await gw.dispatch({
      method: "DELETE",
      path: `/v1/platform/bots/${customReviewer.handle}`,
      headers: aliceHdr,
    });
    expect(delBotRes.status).toBe(200);
    const taskAfterBotDelete = gw.platformStore.getWorkspaceTask(revTask.task_id);
    expect(taskAfterBotDelete.reviews).toHaveLength(1);
    expect(taskAfterBotDelete.reviews[0]?.reviewer_bot.handle).toBe(
      customReviewer.handle,
    );
  });

  it("r04_c #1-#10: group bystander guards, accepted-only idempotent publish, office-model viewer filter, reopen harvest invalidation, showcase bot ID ownership, template auth, post-delete cleanup & micro-unit ledger", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const bobHdr = { "x-actor-handle": "bob" };
    const alice = must(gw.platformStore.resolveActorByHandle("alice"), "alice");
    const bob = must(gw.platformStore.resolveActorByHandle("bob"), "bob");

    // Create a third user (charlie) as ordinary group bystander
    const regCharlie = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: { handle: "charlie_r04", display_name: "Charlie", password: "Password123!" },
    });
    expect(regCharlie.status).toBe(201);
    const charlieHdr = { "x-actor-handle": "charlie_r04" };

    // #1 & #3: Group task owned by Alice; Charlie (ordinary member) gets 403 on stop/accept/publish and 0 on pending_decision_count & office-model review/archive
    const sharedBot = gw.platformStore.createBotActor({
      ownerActorId: alice.actor_id,
      displayName: "群共享助手",
      botEngine: "builtin",
    });
    const grpRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: {
        thread_kind: "group",
        title: "治理测试群",
        member_handles: ["bob", "charlie_r04", sharedBot.handle],
      },
    });
    const groupId = (grpRes.body as { thread: { thread_id: string } }).thread.thread_id;

    // A mention no longer lets Bob run Alice's bot.
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: bobHdr,
      body: { body: `@${sharedBot.handle} /task 起草群方案` },
    });
    await gw.botOrchestrator.waitForIdle();

    expect(gw.platformStore.listWorkspaceTasks({threadId: groupId})).toHaveLength(0);
    // Preserve governance checks on a pre-existing shared draft.
    const historical = gw.platformStore.createWorkspaceTask({
      threadId: groupId, title: "群方案", goal: "起草群方案", requestedByActorId: bob.actor_id,
      assignedBotActorId: sharedBot.actor_id, status: "running",
    });
    gw.platformStore.completeWorkspaceTaskDelivery({
      taskId: historical.task_id, summary: "群方案初稿",
      artifacts: [{filename: "draft.md", language: "markdown", content: "初稿", summary: "群方案初稿"}],
    });
    const charlieTasksRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(groupId)}`,
      headers: charlieHdr,
    });
    const charlieList = charlieTasksRes.body as {
      items: WorkspaceTaskView[];
      pending_decision_count: number;
    };
    expect(charlieList.items).toHaveLength(1);
    expect(charlieList.pending_decision_count).toBe(0);

    const aliceTasksRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks?thread_id=${encodeURIComponent(groupId)}`,
      headers: aliceHdr,
    });
    expect(
      (aliceTasksRes.body as { pending_decision_count: number })
        .pending_decision_count,
    ).toBe(1);

    const grpTask = must(charlieList.items[0], "grpTask");
    // Charlie (ordinary bystander) cannot stop, accept, or publish!
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/stop`,
          headers: charlieHdr,
          body: {},
        })
      ).status,
    ).toBe(403);

    // Alice approves -> delivered
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/approve`,
          headers: aliceHdr,
          body: {},
        })
      ).status,
    ).toBe(200);

    // #1: Charlie still gets 403 on /accept
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/accept`,
          headers: charlieHdr,
          body: {},
        })
      ).status,
    ).toBe(403);

    // #2: Unaccepted `delivered` task CANNOT publish-to-feed (409!)
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/publish-to-feed`,
          headers: aliceHdr,
          body: { title: "过早发布" },
        })
      ).status,
    ).toBe(409);

    // #4: Unaccepted `delivered` task harvest CANNOT be collected (409!)
    const bobOverviewBefore = (
      await gw.dispatch({
        method: "GET",
        path: "/v1/platform/camp/overview",
        headers: bobHdr,
      })
    ).body as CampOverviewView;
    const bobTaskHarvest = must(
      bobOverviewBefore.uncollected_harvests.find(
        (h) => h.source_task_id === grpTask.task_id,
      ),
      "bobTaskHarvest",
    );
    expect(bobTaskHarvest).toBeDefined();
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/camp/harvests/${bobTaskHarvest.harvest_id}/collect`,
          headers: bobHdr,
          body: {},
        })
      ).status,
    ).toBe(409);

    // Alice accepts -> accepted
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/accept`,
          headers: aliceHdr,
          body: {},
        })
      ).status,
    ).toBe(200);

    // #3: office-model excludes Charlie from reviewQueue and archive!
    const acceptedTask = gw.platformStore.getWorkspaceTask(grpTask.task_id);
    const dummyVillager = {
      handle: sharedBot.handle,
      display_name: sharedBot.display_name,
      role_title: "助手",
      is_mine: false,
      is_highlighted: false,
      villager: { species: "fox" },
    } as unknown as CampVillagerOverviewItem;
    const charlieOffice = deriveOfficeState(
      [dummyVillager],
      [acceptedTask as unknown as ClientWorkspaceTask],
      Date.now(),
      "charlie_r04",
    );
    expect(charlieOffice.reviewQueue).toHaveLength(0);
    expect(charlieOffice.archive).toHaveLength(0);
    const aliceOffice = deriveOfficeState(
      [dummyVillager],
      [acceptedTask as unknown as ClientWorkspaceTask],
      Date.now(),
      "alice",
    );
    expect(aliceOffice.archive).toHaveLength(1);

    // #1: Charlie still gets 403 on /publish-to-feed even after acceptance
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/publish-to-feed`,
          headers: charlieHdr,
          body: { title: "旁观者越权发布" },
        })
      ).status,
    ).toBe(403);

    // #7: Idempotent publish-to-feed returns same post & template on repeat!
    const pub1 = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${grpTask.task_id}/publish-to-feed`,
      headers: aliceHdr,
      body: { title: "正式验收成果" },
    });
    expect(pub1.status).toBe(201);
    const post1 = (pub1.body as { post: PlatformSocialPostView }).post;
    expect(post1.reusable_template?.template_id).toBeTruthy();

    const pub2 = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${grpTask.task_id}/publish-to-feed`,
      headers: aliceHdr,
      body: { title: "重复发布" },
    });
    expect(pub2.status).toBe(200);
    const post2 = (pub2.body as { post: PlatformSocialPostView }).post;
    expect(post2.post_id).toBe(post1.post_id);
    expect(post2.reusable_template?.template_id).toBe(
      post1.reusable_template?.template_id,
    );

    // #8: Deleting the published post cleans up derived template & task pointer (template preview -> 404!)
    const tplId = must(post1.reusable_template, "post1.reusable_template").template_id;
    expect(
      (
        await gw.dispatch({
          method: "DELETE",
          path: `/v1/platform/social/posts/${post1.post_id}`,
          headers: aliceHdr,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await gw.dispatch({
          method: "GET",
          path: `/v1/platform/templates/${tplId}`,
        })
      ).status,
    ).toBe(404);
    expect(gw.platformStore.getWorkspaceTask(grpTask.task_id).published_post_id).toBeNull();

    // #4: Reopening invalidates unclaimed harvests for older revision!
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${grpTask.task_id}/reopen`,
          headers: aliceHdr,
          body: { reason: "重新修改" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/camp/harvests/${bobTaskHarvest.harvest_id}/collect`,
          headers: bobHdr,
          body: {},
        })
      ).status,
    ).toBe(404);

    // #5: User-registered custom bot with handle `laozhang_hr` (clean DB without seeded community demo) cannot be dispatched by another user!
    const cleanGw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        cleanWorkspaceBootstrap: true,
      }),
    );
    await cleanGw.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: { handle: "owner_u", display_name: "Owner", password: "Password123!" },
    });
    await cleanGw.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: { handle: "other_u", display_name: "Other", password: "Password123!" },
    });
    const fakeLaozhang = await cleanGw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: { "x-actor-handle": "owner_u" },
      body: { handle: "laozhang_hr", display_name: "私有老张", bot_engine: "builtin" },
    });
    expect(fakeLaozhang.status).toBe(201);
    const hijackDispatch = await cleanGw.dispatch({
      method: "POST",
      path: "/v1/platform/camp/dispatch-demo",
      headers: { "x-actor-handle": "other_u" },
      body: { bot_handle: "laozhang_hr", zone: "oak_library" },
    });
    expect(hijackDispatch.status).toBe(403);

    // #6: POST /templates/sanitize verifies caller authority & accepted status on source_task_id
    const stoppedTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Stopped task",
      goal: "Never export",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: sharedBot.actor_id,
      status: "stopped",
    });
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: "/v1/platform/templates/sanitize",
          headers: bobHdr,
          body: {
            explicit_human_publish: true,
            source_task_id: stoppedTask.task_id,
            title: "Stolen",
            instructions: "Stolen instructions",
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: "/v1/platform/templates/sanitize",
          headers: aliceHdr,
          body: {
            explicit_human_publish: true,
            source_task_id: stoppedTask.task_id,
            title: "Stopped export",
            instructions: "Should fail because stopped",
          },
        })
      ).status,
    ).toBe(409);

    // #9 & #10: Micro-unit fixed-point ledger (`0.1 + 0.7 === 0.8` exact + `1e308` rejected + cumulative > 1e12 rejected)
    const billAcct = gw.platformStore.ledger.createBillingAccount({
      accountKind: "personal",
      ownerActorId: bob.actor_id,
      displayName: "Micro Precision Account",
      quotaLimitUnits: 0.8,
    });
    const u1 = await gw.platformStore.ledger.recordIdempotentUsage({
      actorId: bob.actor_id,
      idempotencyKey: "micro_1",
      resourceDomain: "personal",
      billingMode: "platform_metered",
      billingAccountId: billAcct.billing_account_id,
      metricName: "tokens",
      quantity: 0.1,
      unit: "k",
    });
    expect(u1.status).toBe(201);
    const u2 = await gw.platformStore.ledger.recordIdempotentUsage({
      actorId: bob.actor_id,
      idempotencyKey: "micro_2",
      resourceDomain: "personal",
      billingMode: "platform_metered",
      billingAccountId: billAcct.billing_account_id,
      metricName: "tokens",
      quantity: 0.7,
      unit: "k",
    });
    expect(u2.status).toBe(201);
    const afterMicro = must(
      gw.platformStore.ledger.getBillingAccount(billAcct.billing_account_id),
      "afterMicro",
    );
    expect(afterMicro.used_units).toBe(0.8);
    expect(afterMicro.status).toBe("quota_exhausted");

    // Over-quota metered task is strictly blocked (402)!
    const blockedMetered = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks",
      headers: bobHdr,
      body: {
        title: "Over quota",
        goal: "Should fail 402",
        assigned_bot_handle: "doc_helper",
        billing_mode: "platform_metered",
        billing_account_id: billAcct.billing_account_id,
      },
    });
    expect(blockedMetered.status).toBe(402);

    // #10: Huge quantity (1e308) rejected with 400 and never corrupts used_units!
    const overflowRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/usage",
      headers: { ...bobHdr, "idempotency-key": "huge_overflow_1" },
      body: {
        resource_domain: "personal",
        billing_mode: "platform_metered",
        billing_account_id: billAcct.billing_account_id,
        metric_name: "tokens",
        quantity: 1e308,
        unit: "k",
      },
    });
    expect(overflowRes.status).toBe(400);
    const afterHuge = must(
      gw.platformStore.ledger.getBillingAccount(billAcct.billing_account_id),
      "afterHuge",
    );
    expect(afterHuge.used_units).toBe(0.8);

    // Cumulative overflow > 1e12 rejected inside transaction
    const bigAcct = gw.platformStore.ledger.createBillingAccount({
      accountKind: "personal",
      ownerActorId: alice.actor_id,
      displayName: "Cumulative Cap Account",
      quotaLimitUnits: null,
    });
    gw.platformStore.ledger.updateBillingAccountQuota({
      billingAccountId: bigAcct.billing_account_id,
      actorId: alice.actor_id,
      isAdmin: true,
      usedUnits: 1_000_000_000_000, // at 1e12 cap
    });
    const cumOverflow = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/usage",
      headers: { ...aliceHdr, "idempotency-key": "cum_overflow_1" },
      body: {
        resource_domain: "personal",
        billing_mode: "platform_metered",
        billing_account_id: bigAcct.billing_account_id,
        metric_name: "tokens",
        quantity: 1,
        unit: "k",
      },
    });
    expect(cumOverflow.status).toBe(400);
    expect(
      gw.platformStore.ledger.getBillingAccount(bigAcct.billing_account_id)?.used_units,
    ).toBe(1_000_000_000_000);
  });
});
