import { API_ERROR_CODES, BotCampApiError, type DraftSource } from "@botcamp/contracts";
import type { WorkspaceTaskView } from "./platform-store.js";
import { digest } from "./review-recovery.js";

export interface ReviewTarget extends DraftSource {
  readonly delivery_id: string;
  readonly content_hash: string;
}

export function missingDraft(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409,
    "无法定位要核对的原文，请重新选择稿件或句子再回复。");
}

export function requestedVersion(body: string) {
  const numbers = [...body.matchAll(/第\s*([零一二三四五六七八九十百两]+|\d+)\s*版|\bV\s*(\d+)/giu)]
    .map(([, cn, v]) => Number(cn ?? v) || (cn?.length === 1 ? "零一二三四五六七八九十".indexOf(cn) : -1));
  if (new Set(numbers).size > 1 || numbers.some(n => n < 1 || !Number.isSafeInteger(n))) missingDraft();
  return numbers[0];
}

export function selectedText(content: string, input: unknown) {
  if (input === undefined) return;
  if (!input || typeof input !== "object" || Object.keys(input).some(k => k !== "start" && k !== "text")) missingDraft();
  const { start, text } = input as Record<string, unknown>;
  if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
      typeof text !== "string" || !text.trim() || content.slice(start, start + text.length) !== text ||
      /[\uD800-\uDFFF]/u.test(text)) missingDraft();
  return {start, text};
}

// The revision at submission is a concurrency guard, not the cited revision.
export function reviewText(task: WorkspaceTaskView, target: ReviewTarget) {
  if (task.task_id !== target.task_id || task.status !== "delivered" || task.revision !== target.expected_revision) return;
  const version = task.revision_history?.find(v => v.revision === target.revision);
  const artifact = version?.artifacts[0];
  if (!artifact || version?.artifacts.length !== 1 || artifact.artifact_id !== target.artifact_id ||
      digest(artifact.content) !== target.content_hash) return;
  return selectedText(artifact.content, target.selection)?.text ?? artifact.content;
}
