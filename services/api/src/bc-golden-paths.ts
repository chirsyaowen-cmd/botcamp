import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const BC_GOLDEN_PATHS_ERROR_CODES = Object.freeze({
  PAIR_CODE_EXPIRED: "PAIR_CODE_EXPIRED",
  PAIR_CODE_ALREADY_USED: "PAIR_CODE_ALREADY_USED",
  OWNER_APPROVAL_REQUIRED: "OWNER_APPROVAL_REQUIRED",
  ANNOTATION_TARGET_NOT_FOUND: "ANNOTATION_TARGET_NOT_FOUND",
} as const);

export type BcGoldenPathsErrorCode =
  (typeof BC_GOLDEN_PATHS_ERROR_CODES)[keyof typeof BC_GOLDEN_PATHS_ERROR_CODES];

export class BcGoldenPathsError extends Error {
  readonly code: BcGoldenPathsErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: BcGoldenPathsErrorCode,
    httpStatus: number,
    message: string,
    options?: {
      readonly retryable?: boolean;
      readonly details?: Readonly<Record<string, unknown>>;
    },
  ) {
    super(message);
    this.name = "BcGoldenPathsError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = options?.retryable ?? false;
    this.details = options?.details ? Object.freeze({ ...options.details }) : undefined;
  }

  toEnvelope(correlationId: string): {
    readonly error: {
      readonly code: BcGoldenPathsErrorCode;
      readonly message: string;
      readonly correlation_id: string;
      readonly retryable: boolean;
      readonly details?: Readonly<Record<string, unknown>>;
    };
  } {
    return Object.freeze({
      error: Object.freeze({
        code: this.code,
        message: this.message,
        correlation_id: correlationId,
        retryable: this.retryable,
        ...(this.details !== undefined ? { details: this.details } : {}),
      }),
    });
  }
}

// ─── P0: Zero-Copy Runner Pairing (`XXXX-XXXX` + `#offer`) ──────────────────

export type RunnerPairIntentStatus = "pending" | "claimed" | "expired";

export interface RunnerPairIntentCreatedView {
  readonly pair_id: string;
  readonly short_code: string;
  readonly device_label: string;
  readonly status: RunnerPairIntentStatus;
  readonly expires_at: string;
  readonly qr_pairing_uri: string;
  readonly cli_command: string;
}

export interface RunnerPairIntentStatusView {
  readonly pair_id: string;
  readonly short_code: string;
  readonly device_label: string;
  readonly status: RunnerPairIntentStatus;
  readonly claimed_device_id: string | null;
  readonly expires_at: string;
  readonly created_at: string;
}

export interface RunnerPairExchangeResultView {
  readonly device_id: string;
  readonly credential_token: string;
  readonly owner_handle: string;
  readonly expires_in: null;
}

export interface PairedDeviceCredentialLookup {
  readonly device_id: string;
  readonly owner_actor_id: string;
  readonly device_label: string;
}

// Unambiguous uppercase alphanumeric without 0, O, 1, I (32 symbols)
const UNAMBIGUOUS_PAIR_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const DEFAULT_PAIR_CODE_TTL_MS = 5 * 60 * 1000;

export function sha256HexUtf8(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateUnambiguousShortCode(): string {
  const bytes = randomBytes(8);
  let left = "";
  let right = "";
  for (let i = 0; i < 4; i += 1) {
    left += UNAMBIGUOUS_PAIR_ALPHABET[(bytes[i] ?? 0) % UNAMBIGUOUS_PAIR_ALPHABET.length] ?? "A";
    right +=
      UNAMBIGUOUS_PAIR_ALPHABET[(bytes[i + 4] ?? 0) % UNAMBIGUOUS_PAIR_ALPHABET.length] ?? "2";
  }
  return `${left}-${right}`;
}

export function normalizePairShortCode(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, "");
  if (cleaned.length === 8) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
  }
  return raw.trim().toUpperCase();
}

export function extractOfferTokenFromInput(raw: string): string {
  const trimmed = raw.trim();
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    const fragment = trimmed.slice(hashIdx + 1);
    const params = new URLSearchParams(fragment);
    const fromOffer = params.get("offer");
    if (fromOffer && fromOffer.trim().length > 0) {
      return fromOffer.trim();
    }
  }
  if (trimmed.startsWith("offer=")) {
    return decodeURIComponent(trimmed.slice("offer=".length)).trim();
  }
  return trimmed;
}

// ─── P0: Anchored In-Place Artifact Revisions (`annotations`) ───────────────

export type ArtifactAnchorKind =
  | "text_quote"
  | "line_range"
  | "table_cells"
  | "dom_element";

/** Half-open UTF-16 offsets in the stored artifact, never in a rendered preview. */
export interface ArtifactTextSelection {
  readonly artifact_id: string;
  readonly source_revision: number;
  readonly expected_revision: number;
  readonly start: number;
  readonly end: number;
  readonly request_id: string;
  readonly ask?: boolean;
}

function parseSelection(raw: unknown): ArtifactTextSelection {
  const s = raw as Partial<ArtifactTextSelection> | null;
  if (!s || typeof s.artifact_id !== "string" || !s.artifact_id.trim() ||
      typeof s.request_id !== "string" || !s.request_id.trim() || s.request_id.length > 200 ||
      ![s.source_revision, s.expected_revision, s.start, s.end].every(Number.isSafeInteger) ||
      (s.ask !== undefined && typeof s.ask !== "boolean")) {
    throw new BcGoldenPathsError("ANNOTATION_TARGET_NOT_FOUND", 400, "选区信息不完整，请重新选中文字。");
  }
  return Object.freeze({
    artifact_id: s.artifact_id, source_revision: Number(s.source_revision), expected_revision: Number(s.expected_revision),
    start: Number(s.start), end: Number(s.end), request_id: s.request_id, ask: s.ask === true,
  });
}

export interface ArtifactAnnotationItem {
  readonly selection?: ArtifactTextSelection;
  readonly annotation_id?: string;
  readonly artifact_filename: string;
  readonly anchor_kind: ArtifactAnchorKind;
  readonly excerpt: string;
  readonly line_start?: number;
  readonly line_end?: number;
  readonly selector?: string;
  readonly instruction: string;
}

const VALID_ANCHOR_KINDS = new Set<ArtifactAnchorKind>([
  "text_quote",
  "line_range",
  "table_cells",
  "dom_element",
]);

export function parseArtifactAnnotations(
  raw: unknown,
): readonly ArtifactAnnotationItem[] {
  if (!Array.isArray(raw)) {
    return Object.freeze([]);
  }
  const items: ArtifactAnnotationItem[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const selection = "selection" in obj ? parseSelection(obj["selection"]) : undefined;
    const filename =
      typeof obj["artifact_filename"] === "string"
        ? obj["artifact_filename"].trim()
        : "";
    const rawKind = obj["anchor_kind"];
    const anchorKind: ArtifactAnchorKind =
      typeof rawKind === "string" &&
      VALID_ANCHOR_KINDS.has(rawKind as ArtifactAnchorKind)
        ? (rawKind as ArtifactAnchorKind)
        : "text_quote";
    const excerpt = typeof obj["excerpt"] === "string"
      ? selection ? obj["excerpt"] : obj["excerpt"].trim() : "";
    const instruction =
      typeof obj["instruction"] === "string" ? obj["instruction"].trim() : "";
    if (selection && (raw.length !== 1 || rawKind !== "text_quote" || !filename || !instruction || !excerpt.trim() ||
        obj["line_start"] !== undefined || obj["line_end"] !== undefined || obj["selector"] !== undefined)) {
      throw new BcGoldenPathsError("ANNOTATION_TARGET_NOT_FOUND", 400, "请只引用同一份稿件中的一处原文。");
    }
    if (filename.length === 0 || instruction.length === 0) {
      continue;
    }
    const annotationId =
      typeof obj["annotation_id"] === "string" &&
      obj["annotation_id"].trim().length > 0
        ? obj["annotation_id"].trim()
        : `ann_${String(idx + 1)}`;
    const lineStart =
      typeof obj["line_start"] === "number" &&
      Number.isInteger(obj["line_start"]) &&
      obj["line_start"] >= 1
        ? obj["line_start"]
        : undefined;
    const lineEnd =
      typeof obj["line_end"] === "number" &&
      Number.isInteger(obj["line_end"]) &&
      obj["line_end"] >= 1
        ? obj["line_end"]
        : undefined;
    const selector =
      typeof obj["selector"] === "string" && obj["selector"].trim().length > 0
        ? obj["selector"].trim()
        : undefined;

    items.push(
      Object.freeze({
        annotation_id: annotationId,
        ...(selection ? {selection} : {}),
        artifact_filename: filename,
        anchor_kind: anchorKind,
        excerpt: excerpt.length > 0 ? excerpt : filename,
        ...(lineStart !== undefined ? { line_start: lineStart } : {}),
        ...(lineEnd !== undefined ? { line_end: lineEnd } : {}),
        ...(selector !== undefined ? { selector } : {}),
        instruction,
      }),
    );
  }
  return Object.freeze(items);
}

export function synthesizeFeedbackFromAnnotations(
  annotations: readonly ArtifactAnnotationItem[],
): string {
  if (annotations.length === 0) {
    return "";
  }
  const lines = annotations.map((ann, idx) => {
    const locParts: string[] = [ann.artifact_filename];
    if (ann.line_start !== undefined) {
      locParts.push(
        ann.line_end && ann.line_end !== ann.line_start
          ? `L${String(ann.line_start)}-L${String(ann.line_end)}`
          : `L${String(ann.line_start)}`,
      );
    }
    if (ann.selector) {
      locParts.push(ann.selector);
    }
    return `${String(idx + 1)}. 「${ann.excerpt}」→ ${ann.instruction}（${locParts.join(" · ")}）`;
  });
  return `请针对以下选中位置修改：\n${lines.join("\n")}`;
}

export function formatAnnotationsForPrompt(
  annotations: readonly ArtifactAnnotationItem[],
): string {
  if (annotations.length === 0) {
    return "";
  }
  const rows = annotations.map((ann, idx) => {
    const meta = [
      `文件: ${ann.artifact_filename}`,
      `锚点类型: ${ann.anchor_kind}`,
      ...(ann.line_start !== undefined
        ? [`行号: ${String(ann.line_start)}-${String(ann.line_end ?? ann.line_start)}`]
        : []),
      ...(ann.selector ? [`选择器: ${ann.selector}`] : []),
    ].join(" | ");
    return [
      `### 批注 #${String(idx + 1)} (${meta})`,
      `- 选中原文：「${ann.excerpt}」`,
      `- 修改指令：${ann.instruction}`,
    ].join("\n");
  });
  return `[局部锚点精确批注清单（请仅精准修改对应位置，保持未选中段落稳定）]\n${rows.join("\n\n")}`;
}

function splitLinesPreservingEof(text: string): {
  readonly lines: readonly string[];
  readonly endsWithNewline: boolean;
} {
  if (text.length === 0) {
    return { lines: [], endsWithNewline: false };
  }
  if (text.endsWith("\n")) {
    return { lines: text.slice(0, -1).split("\n"), endsWithNewline: true };
  }
  return { lines: text.split("\n"), endsWithNewline: false };
}

export function buildSimpleUnifiedDiff(
  filename: string,
  beforeContent: string,
  afterContent: string,
  options?: {
    readonly isAdded?: boolean;
    readonly isDeleted?: boolean;
  },
): string | null {
  if (beforeContent === afterContent) {
    return null;
  }

  const before = splitLinesPreservingEof(beforeContent);
  const after = splitLinesPreservingEof(afterContent);
  const beforeKeys = before.lines.map((line, idx) =>
    idx === before.lines.length - 1 && !before.endsWithNewline
      ? `${line}\0NO_NL`
      : `${line}\n`,
  );
  const afterKeys = after.lines.map((line, idx) =>
    idx === after.lines.length - 1 && !after.endsWithNewline
      ? `${line}\0NO_NL`
      : `${line}\n`,
  );

  let prefix = 0;
  while (
    prefix < beforeKeys.length &&
    prefix < afterKeys.length &&
    beforeKeys[prefix] === afterKeys[prefix]
  ) {
    prefix += 1;
  }

  let beforeSuffix = beforeKeys.length - 1;
  let afterSuffix = afterKeys.length - 1;
  while (
    beforeSuffix >= prefix &&
    afterSuffix >= prefix &&
    beforeKeys[beforeSuffix] === afterKeys[afterSuffix]
  ) {
    beforeSuffix -= 1;
    afterSuffix -= 1;
  }

  const contextLines = 3;
  const ctxStart = Math.max(0, prefix - contextLines);
  const beforeEnd = Math.min(before.lines.length - 1, beforeSuffix + contextLines);
  const afterEnd = Math.min(after.lines.length - 1, afterSuffix + contextLines);

  const hunkLines: string[] = [];
  let oldCount = 0;
  let newCount = 0;

  // Leading context
  for (let i = ctxStart; i < prefix; i += 1) {
    hunkLines.push(` ${before.lines[i] ?? ""}`);
    oldCount += 1;
    newCount += 1;
  }

  // Removed lines
  for (let i = prefix; i <= beforeSuffix; i += 1) {
    hunkLines.push(`-${before.lines[i] ?? ""}`);
    oldCount += 1;
    if (i === before.lines.length - 1 && !before.endsWithNewline) {
      hunkLines.push("\\ No newline at end of file");
    }
  }

  // Added lines
  for (let i = prefix; i <= afterSuffix; i += 1) {
    hunkLines.push(`+${after.lines[i] ?? ""}`);
    newCount += 1;
    if (i === after.lines.length - 1 && !after.endsWithNewline) {
      hunkLines.push("\\ No newline at end of file");
    }
  }

  // Trailing context
  const trailingCount = Math.min(
    Math.max(0, beforeEnd - beforeSuffix),
    Math.max(0, afterEnd - afterSuffix),
  );
  for (let offset = 1; offset <= trailingCount; offset += 1) {
    const bIdx = beforeSuffix + offset;
    const aIdx = afterSuffix + offset;
    hunkLines.push(` ${before.lines[bIdx] ?? ""}`);
    oldCount += 1;
    newCount += 1;
    if (
      bIdx === before.lines.length - 1 &&
      !before.endsWithNewline &&
      aIdx === after.lines.length - 1 &&
      !after.endsWithNewline
    ) {
      hunkLines.push("\\ No newline at end of file");
    }
  }

  const oldStart = oldCount === 0 ? ctxStart : ctxStart + 1;
  const newStart = newCount === 0 ? ctxStart : ctxStart + 1;
  const fromHeader = options?.isAdded === true ? "--- /dev/null" : `--- a/${filename}`;
  const toHeader = options?.isDeleted === true ? "+++ /dev/null" : `+++ b/${filename}`;

  return (
    [
      fromHeader,
      toHeader,
      `@@ -${String(oldStart)},${String(oldCount)} +${String(newStart)},${String(newCount)} @@`,
      ...hunkLines,
    ].join("\n") + "\n"
  );
}

const MATCHED_QUOTE_CLOSERS: Readonly<Record<string, string>> = Object.freeze({
  "「": "」",
  "『": "』",
  "“": "”",
  '"': '"',
  "'": "'",
});

export function extractMatchedQuotedSegment(rawAfterKeyword: string): string | null {
  const trimmed = rawAfterKeyword.trimStart();
  if (trimmed.length < 2) {
    return null;
  }
  const opener = trimmed[0] ?? "";
  const closer = MATCHED_QUOTE_CLOSERS[opener];
  if (!closer) {
    return null;
  }
  if (opener !== closer) {
    let depth = 1;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i] ?? "";
      if (ch === opener) {
        depth += 1;
      } else if (ch === closer) {
        depth -= 1;
        if (depth === 0) {
          return trimmed.slice(1, i);
        }
      }
    }
    return null;
  }

  // Symmetric quote (`"` or `'`): prefer closing quote at end of clause/string (ignoring escaped quotes)
  let lastValidEnd = -1;
  for (let i = 1; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && i + 1 < trimmed.length) {
      i += 1;
      continue;
    }
    if (ch === closer) {
      const rest = trimmed.slice(i + 1).trim();
      if (rest.length === 0 || /^[。；;，,！!？?\s]/u.test(rest)) {
        lastValidEnd = i;
      } else if (lastValidEnd === -1) {
        lastValidEnd = i;
      }
    }
  }
  if (lastValidEnd > 0) {
    return trimmed.slice(1, lastValidEnd);
  }
  return null;
}

function extractExplicitReplacement(instruction: string): string | null {
  const kwMatch =
    /(?:改为|改成|替换为|变成|换为|换成|修改为)\s*[：:]?\s*/u.exec(instruction);
  if (kwMatch) {
    const after = instruction.slice(kwMatch.index + kwMatch[0].length);
    const matched = extractMatchedQuotedSegment(after);
    if (matched !== null && matched.trim().length > 0) {
      return matched.trim();
    }
  }
  const plainAfter = /^(?:改为|改成|替换为)[：:\s]+([\s\S]+)$/u.exec(
    instruction.trim(),
  );
  if (plainAfter?.[1]) {
    return plainAfter[1].trim();
  }
  return null;
}

export function extractNewColumnName(instruction: string): string {
  const cleanedInst = instruction.trim().replace(/[。；;！!？?\s]+$/u, "");
  const quotedCol =
    /(?:补上|加上|新增|添加|补充)\s*(?:一列|一个|新的)?\s*[「『“"']([^」』”"']{1,24})[」』”"']\s*(?:列|字段)?/u.exec(
      cleanedInst,
    );
  if (quotedCol?.[1]?.trim()) {
    return quotedCol[1].trim();
  }
  const colMatch =
    /(?:补上|加上|新增|添加|补充)\s*(?:一列|一个|新的)?\s*([^，,。；;\s]{1,18}?)(?:列|字段)?$/u.exec(
      cleanedInst,
    );
  if (colMatch?.[1]) {
    const candidate = colMatch[1]
      .replace(/^(?:一列|一个|新的)/u, "")
      .replace(/(?:列|字段)$/u, "")
      .trim();
    if (candidate.length > 0) {
      return candidate;
    }
  }
  if (cleanedInst.includes("同比")) {
    return "同比变化";
  }
  return "备注";
}

function findClosingBacktickRun(
  text: string,
  startIdx: number,
  runLen: number,
): number {
  let i = startIdx;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      let len = 1;
      while (i + len < text.length && text[i + len] === "`") {
        len += 1;
      }
      if (len === runLen) {
        return i;
      }
      i += len;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Checks whether a single line contains at least one unescaped `|` outside inline backtick spans.
 * Matches frontend `hasUnescapedGfmPipe` in MarkdownBody.tsx / ArtifactAnnotatableViewer.tsx.
 */
export function hasUnescapedGfmPipe(line: string): boolean {
  const deadBacktickLens = new Set<number>();
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let runLen = 1;
      while (i + runLen < line.length && line[i + runLen] === "`") {
        runLen += 1;
      }
      if (!deadBacktickLens.has(runLen)) {
        const closePos = findClosingBacktickRun(line, i + runLen, runLen);
        if (closePos !== -1) {
          i = closePos + runLen;
          continue;
        }
        deadBacktickLens.add(runLen);
      }
      i += runLen;
      continue;
    }
    if (ch === "|") {
      return true;
    }
    i += 1;
  }
  return false;
}

export function hasUnescapedTrailingPipe(trimmedLine: string): boolean {
  if (!trimmedLine.endsWith("|")) {
    return false;
  }
  let trailingBackslashes = 0;
  for (
    let i = trimmedLine.length - 2;
    i >= 0 && trimmedLine[i] === "\\";
    i -= 1
  ) {
    trailingBackslashes += 1;
  }
  return trailingBackslashes % 2 === 0;
}

/**
 * Splits a GFM pipe table row into raw cell strings (preserving `\|` escapes so
 * cell-level rewrites keep untouched escaped pipes intact).
 * Supports both outer-piped (`| A | B |`) and outer-pipe-less (`A | B`) rows.
 */
export function splitGfmPipeRowRaw(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const rawSegments: string[] = [];
  const deadBacktickLens = new Set<number>();
  let current = "";
  let startedWithPipe = false;
  let endedWithUnescapedPipe = false;
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && i + 1 < trimmed.length) {
      endedWithUnescapedPipe = false;
      current += ch + (trimmed[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (ch === "`") {
      endedWithUnescapedPipe = false;
      let runLen = 1;
      while (i + runLen < trimmed.length && trimmed[i + runLen] === "`") {
        runLen += 1;
      }
      if (!deadBacktickLens.has(runLen)) {
        const closePos = findClosingBacktickRun(trimmed, i + runLen, runLen);
        if (closePos !== -1) {
          current += trimmed.slice(i, closePos + runLen);
          i = closePos + runLen;
          continue;
        }
        deadBacktickLens.add(runLen);
      }
      current += "`".repeat(runLen);
      i += runLen;
      continue;
    }
    if (ch === "|") {
      if (i === 0) {
        startedWithPipe = true;
      }
      rawSegments.push(current);
      current = "";
      endedWithUnescapedPipe = true;
      i += 1;
      continue;
    }
    endedWithUnescapedPipe = false;
    current += ch;
    i += 1;
  }
  rawSegments.push(current);
  let startSlice = 0;
  let endSlice = rawSegments.length;
  if (startedWithPipe && endSlice > startSlice) {
    startSlice += 1;
  }
  if (endedWithUnescapedPipe && endSlice > startSlice) {
    endSlice -= 1;
  }
  return rawSegments.slice(startSlice, endSlice).map((c) => c.trim());
}

export function parseGfmTableSeparatorCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !hasUnescapedGfmPipe(trimmed)) {
    return null;
  }
  const parts = splitGfmPipeRowRaw(trimmed);
  if (parts.length < 1) {
    return null;
  }
  if (!parts.every((p) => /^:?-{1,}:?$/.test(p))) {
    return null;
  }
  return parts;
}

export function isGfmTableSeparatorLine(line: string): boolean {
  return parseGfmTableSeparatorCells(line) !== null;
}

export function isGfmTableRowCandidate(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0 || !hasUnescapedGfmPipe(trimmed)) {
    return false;
  }
  return !isGfmTableSeparatorLine(trimmed);
}

export interface MarkdownTableLineRange {
  readonly headerIdx: number;
  readonly separatorIdx: number;
  readonly endIdx: number;
}

function parseSimpleCodeFenceOpen(
  line: string,
): { readonly char: "`" | "~"; readonly len: number } | null {
  const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  if (!m?.[1]) return null;
  const ch = m[1][0] === "~" ? "~" : "`";
  return { char: ch, len: m[1].length };
}

function isSimpleCodeFenceClose(
  line: string,
  open: { readonly char: "`" | "~"; readonly len: number },
): boolean {
  const trimmed = line.trim();
  if (trimmed.length < open.len) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== open.char) return false;
  }
  return true;
}

export function findAllGfmMarkdownTables(
  lines: readonly string[],
): MarkdownTableLineRange[] {
  const tables: MarkdownTableLineRange[] = [];
  let activeFence: { readonly char: "`" | "~"; readonly len: number } | null =
    null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (activeFence) {
      if (isSimpleCodeFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }
    const fenceOpen = parseSimpleCodeFenceOpen(line);
    if (fenceOpen) {
      activeFence = fenceOpen;
      continue;
    }
    if (
      i + 1 < lines.length &&
      isGfmTableRowCandidate(line) &&
      isGfmTableSeparatorLine(lines[i + 1] ?? "")
    ) {
      let endIdx = i + 1;
      while (endIdx + 1 < lines.length) {
        const nextRow = lines[endIdx + 1] ?? "";
        if (parseSimpleCodeFenceOpen(nextRow)) {
          break;
        }
        if (!isGfmTableRowCandidate(nextRow)) {
          break;
        }
        if (
          endIdx + 2 < lines.length &&
          isGfmTableSeparatorLine(lines[endIdx + 2] ?? "")
        ) {
          break;
        }
        endIdx += 1;
      }
      tables.push({ headerIdx: i, separatorIdx: i + 1, endIdx });
      i = endIdx;
    }
  }
  return tables;
}

export function findTargetMarkdownTableRange(
  lines: readonly string[],
  ann: ArtifactAnnotationItem,
): MarkdownTableLineRange | null {
  const tables = findAllGfmMarkdownTables(lines);
  if (tables.length === 0) {
    return null;
  }
  if (ann.line_start !== undefined) {
    if (ann.line_start < 1 || ann.line_start > lines.length) {
      return null;
    }
    const targetStart = ann.line_start - 1;
    const targetEnd = Math.max(
      targetStart,
      Math.min(lines.length - 1, (ann.line_end ?? ann.line_start) - 1),
    );
    const byLine = tables.find(
      (tbl) => tbl.headerIdx <= targetEnd && tbl.endIdx >= targetStart,
    );
    // Explicit line anchor must match a real GFM table — NEVER silently fall back to tables[0]!
    return byLine ?? null;
  }
  const cleanExcerpt = ann.excerpt.trim();
  const hasExplicitExcerpt =
    cleanExcerpt.length > 0 && cleanExcerpt !== ann.artifact_filename;
  if (hasExplicitExcerpt) {
    const unescapedExcerpt = cleanExcerpt.replace(/\\\|/g, "|");
    const matching = tables.filter((tbl) => {
      const block = lines.slice(tbl.headerIdx, tbl.endIdx + 1).join("\n");
      return (
        block.includes(cleanExcerpt) ||
        block.replace(/\\\|/g, "|").includes(unescapedExcerpt)
      );
    });
    if (matching.length === 1) {
      return matching[0] ?? null;
    }
    // 0 matches or ambiguous multi-table match without line_start: never guess tables[0]
    return null;
  }
  if (ann.selector !== undefined && ann.selector.trim().length > 0) {
    return tables.length === 1 ? (tables[0] ?? null) : null;
  }
  return tables[0] ?? null;
}

export function tryAppendColumnToMarkdownTable(
  content: string,
  ann: ArtifactAnnotationItem,
): { readonly updated: string; readonly applied: boolean } {
  const lines = content.split("\n");
  const targetTable = findTargetMarkdownTableRange(lines, ann);
  if (!targetTable) {
    return { updated: content, applied: false };
  }
  const colName = extractNewColumnName(ann.instruction);
  const nextLines = [...lines];
  const headerTrimmed = (nextLines[targetTable.headerIdx] ?? "").trim();
  const tableUsesOuterPipes =
    headerTrimmed.startsWith("|") && hasUnescapedTrailingPipe(headerTrimmed);
  for (let i = targetTable.headerIdx; i <= targetTable.endIdx; i += 1) {
    const line = nextLines[i] ?? "";
    const trimmedEnd = line.trimEnd();
    if (trimmedEnd.trim().length === 0) {
      continue;
    }
    const rowEndsWithPipe = hasUnescapedTrailingPipe(trimmedEnd);
    if (rowEndsWithPipe) {
      if (i === targetTable.headerIdx) {
        nextLines[i] = `${trimmedEnd} ${colName} |`;
      } else if (i === targetTable.separatorIdx) {
        nextLines[i] = `${trimmedEnd} --- |`;
      } else {
        nextLines[i] = `${trimmedEnd}  |`;
      }
    } else if (tableUsesOuterPipes) {
      if (i === targetTable.headerIdx) {
        nextLines[i] = `${trimmedEnd} | ${colName} |`;
      } else if (i === targetTable.separatorIdx) {
        nextLines[i] = `${trimmedEnd} | --- |`;
      } else {
        nextLines[i] = `${trimmedEnd} |  |`;
      }
    } else {
      if (i === targetTable.headerIdx) {
        nextLines[i] = `${trimmedEnd} | ${colName}`;
      } else if (i === targetTable.separatorIdx) {
        nextLines[i] = `${trimmedEnd} | ---`;
      } else {
        nextLines[i] = `${trimmedEnd} | `;
      }
    }
  }
  return { updated: nextLines.join("\n"), applied: true };
}

export function appendColumnToMarkdownTable(
  content: string,
  ann: ArtifactAnnotationItem,
): string {
  return tryAppendColumnToMarkdownTable(content, ann).updated;
}

function applySingleAnnotationToContent(
  content: string,
  language: string,
  filename: string,
  ann: ArtifactAnnotationItem,
  nextRevision: number,
): string {
  const explicit = extractExplicitReplacement(ann.instruction);

  // 1. Table cells (`.csv`, `.tsv`, or Markdown table)
  if (ann.anchor_kind === "table_cells") {
    const wantsAddColumn = /(?:补上|加上|新增|添加|补充).*(?:列|同比|环比|占比|字段|变化)/u.test(
      ann.instruction,
    );
    const lines = content.split("\n");
    const isMarkdownTable = findAllGfmMarkdownTables(lines).length > 0;

    if (isMarkdownTable && wantsAddColumn) {
      const appended = tryAppendColumnToMarkdownTable(content, ann);
      if (!appended.applied) {
        throw new BcGoldenPathsError(
          BC_GOLDEN_PATHS_ERROR_CODES.ANNOTATION_TARGET_NOT_FOUND,
          409,
          "批注未能定位到有效的目标 Markdown 表格，无法新增列，请检查行号或表格锚点。",
        );
      }
      return appended.updated;
    }

    if (
      (filename.endsWith(".csv") ||
        filename.endsWith(".tsv") ||
        language === "csv") &&
      wantsAddColumn
    ) {
      const sep = filename.endsWith(".tsv") ? "\t" : ",";
      const colName = extractNewColumnName(ann.instruction);
      return lines
        .map((line, idx) => {
          if (line.trim().length === 0) return line;
          if (idx === 0) return `${line}${sep}${colName}`;
          return `${line}${sep}`;
        })
        .join("\n");
    }

    if (ann.excerpt && content.includes(ann.excerpt)) {
      const replacement =
        explicit ?? `${ann.excerpt}（${ann.instruction} · v${String(nextRevision)}）`;
      return content.replace(ann.excerpt, replacement);
    }
  }

  // 2. Webpage / DOM element (`.html`, `.htm`, `.svg`)
  if (
    ann.anchor_kind === "dom_element" ||
    filename.endsWith(".html") ||
    filename.endsWith(".htm") ||
    language === "html"
  ) {
    const styleAdditions: string[] = [];
    if (/(?:深一点|深色|变深|加深|颜色)/u.test(ann.instruction)) {
      styleAdditions.push("background-color: #1d4ed8; color: #ffffff");
    }
    if (/(?:字号调大|调大|放大|醒目|加粗)/u.test(ann.instruction)) {
      styleAdditions.push("font-size: 1.25rem; font-weight: 700");
    }
    const stylePatch =
      styleAdditions.length > 0
        ? styleAdditions.join("; ")
        : "outline: 2px solid #2563eb";

    const tagHint = ann.selector
      ? (/^[a-zA-Z0-9-]+/.exec(ann.selector.trim())?.[0] ?? "")
      : "";

    if (ann.excerpt.startsWith("<") && content.includes(ann.excerpt)) {
      const updatedTag = ann.excerpt.includes('style="')
        ? ann.excerpt.replace(/style="([^"]*)"/, `style="$1; ${stylePatch}"`)
        : ann.excerpt.replace(/^<([a-zA-Z0-9-]+)/, `<$1 style="${stylePatch}"`);
      return content.replace(ann.excerpt, explicit ?? updatedTag);
    }

    if (ann.excerpt.length > 0 && content.includes(ann.excerpt)) {
      const escapedExcerpt = ann.excerpt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const openTagRegex = new RegExp(
        `<(${tagHint || "[a-zA-Z0-9-]+"})([^>]*)>([\\s\\S]{0,120}?${escapedExcerpt}[\\s\\S]{0,120}?)</\\1>`,
      );
      if (openTagRegex.test(content)) {
        return content.replace(
          openTagRegex,
          (_whole, tag: string, attrs: string, inner: string) => {
            const nextAttrs = attrs.includes('style="')
              ? attrs.replace(/style="([^"]*)"/, `style="$1; ${stylePatch}"`)
              : `${attrs} style="${stylePatch}"`;
            const nextInner = explicit
              ? inner.replace(ann.excerpt, explicit)
              : inner;
            return `<${tag}${nextAttrs} data-revised="v${String(nextRevision)}">${nextInner}</${tag}>`;
          },
        );
      }
      return content.replace(
        ann.excerpt,
        explicit ?? `${ann.excerpt} (${ann.instruction})`,
      );
    }
  }

  // 3. Explicit line range (`line_range`)
  if (ann.anchor_kind === "line_range" && ann.line_start !== undefined) {
    const lines = content.split("\n");
    const startIdx = Math.max(0, Math.min(lines.length - 1, ann.line_start - 1));
    const endIdx = Math.max(
      startIdx,
      Math.min(lines.length - 1, (ann.line_end ?? ann.line_start) - 1),
    );
    const originalSlice = lines.slice(startIdx, endIdx + 1).join("\n");
    const updatedSlice =
      explicit ??
      (ann.excerpt && originalSlice.includes(ann.excerpt)
        ? originalSlice.replace(
            ann.excerpt,
            `${ann.excerpt}（已按批注修订：${ann.instruction}）`,
          )
        : `${originalSlice} <!-- v${String(nextRevision)}: ${ann.instruction} -->`);
    const nextLines = [
      ...lines.slice(0, startIdx),
      ...updatedSlice.split("\n"),
      ...lines.slice(endIdx + 1),
    ];
    return nextLines.join("\n");
  }

  // 4. Text quote (`text_quote` or general fallback)
  if (ann.excerpt.length > 0 && content.includes(ann.excerpt)) {
    if (explicit !== null) {
      return content.replace(ann.excerpt, explicit);
    }
    if (/(?:精炼|简洁|缩短|简短)/u.test(ann.instruction)) {
      const compact =
        ann.excerpt.length > 18
          ? `${ann.excerpt.slice(0, Math.max(10, Math.floor(ann.excerpt.length * 0.65))).trim()}（精炼版 v${String(nextRevision)}）`
          : `${ann.excerpt}（精炼版 v${String(nextRevision)}）`;
      return content.replace(ann.excerpt, compact);
    }
    if (/(?:大白话|通俗|易懂)/u.test(ann.instruction)) {
      return content.replace(
        ann.excerpt,
        `${ann.excerpt}（通俗说明：${ann.instruction} · v${String(nextRevision)}）`,
      );
    }
    return content.replace(
      ann.excerpt,
      `${ann.excerpt}（✨ v${String(nextRevision)} 修订：${ann.instruction}）`,
    );
  }

  // Fallback if excerpt was normalized/trimmed differently: append targeted revision note
  return `${content.trimEnd()}\n\n> ✨ v${String(nextRevision)} 针对「${ann.excerpt}」修订：${ann.instruction}\n`;
}

export interface RevisionArtifactSeed {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly summary: string;
}

export interface AppliedRevisionArtifactOutput {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly summary: string;
  readonly change_kind: "modified";
  readonly base_sha256: string;
  readonly next_sha256: string;
  readonly base_content: string;
}

export function applyAnchoredAnnotationsToArtifacts(params: {
  readonly prevArtifacts: readonly RevisionArtifactSeed[];
  readonly annotations: readonly ArtifactAnnotationItem[];
  readonly feedback: string;
  readonly nextRevision: number;
}): readonly AppliedRevisionArtifactOutput[] {
  const { prevArtifacts, annotations, feedback, nextRevision } = params;
  if (prevArtifacts.length === 0) {
    const fallbackContent = `# 修订交付物 (v${String(nextRevision)})\n\n已根据反馈更新：${feedback}\n`;
    return Object.freeze([
      Object.freeze({
        filename: "deliverable.md",
        language: "markdown",
        content: fallbackContent,
        unified_diff: null,
        summary: `v${String(nextRevision)} 修订交付物`,
        change_kind: "modified" as const,
        base_sha256: sha256HexUtf8(""),
        next_sha256: sha256HexUtf8(fallbackContent),
        base_content: "",
      }),
    ]);
  }

  // Filter out synthetic workspace.patch meta-entries when carrying forward real files
  const realPrev = prevArtifacts.filter((a) => a.filename !== "workspace.patch");
  const baseList = realPrev.length > 0 ? realPrev : prevArtifacts;

  const annotationsByFile = new Map<string, ArtifactAnnotationItem[]>();
  for (const ann of annotations) {
    const existing = annotationsByFile.get(ann.artifact_filename);
    if (existing) {
      existing.push(ann);
    } else {
      annotationsByFile.set(ann.artifact_filename, [ann]);
    }
  }

  let anyMatched = false;
  const outputs: AppliedRevisionArtifactOutput[] = baseList.map((art, idx) => {
    const fileAnns =
      annotationsByFile.get(art.filename) ??
      (annotations.length > 0 && baseList.length === 1 ? [...annotations] : []);

    let nextContent = art.content;
    if (fileAnns.length > 0) {
      anyMatched = true;
      for (const ann of fileAnns) {
        nextContent = applySingleAnnotationToContent(
          nextContent,
          art.language,
          art.filename,
          ann,
          nextRevision,
        );
      }
    } else if (annotations.length === 0 && idx === 0) {
      anyMatched = true;
      const explicit = extractExplicitReplacement(feedback);
      nextContent = explicit
        ? `${art.content.trimEnd()}\n\n## v${String(nextRevision)} 修订更新\n${explicit}\n`
        : `${art.content.trimEnd()}\n\n## v${String(nextRevision)} 修订更新\n- 已按意见调整：${feedback}\n`;
    }

    const baseSha = sha256HexUtf8(art.content);
    const nextSha = sha256HexUtf8(nextContent);
    const diff = buildSimpleUnifiedDiff(art.filename, art.content, nextContent);
    const summary =
      fileAnns.length > 0
        ? `v${String(nextRevision)} 已精准修订 ${String(fileAnns.length)} 处批注（${art.filename}）`
        : nextContent !== art.content
          ? `v${String(nextRevision)} 已按反馈更新 ${art.filename}`
          : art.summary;

    return Object.freeze({
      filename: art.filename,
      language: art.language,
      content: nextContent,
      unified_diff: diff,
      summary,
      change_kind: "modified" as const,
      base_sha256: baseSha,
      next_sha256: nextSha,
      base_content: art.content,
    });
  });

  if (!anyMatched && outputs.length > 0 && annotations.length > 0) {
    const first = outputs[0];
    if (first) {
      let updated = first.content;
      for (const ann of annotations) {
        updated = applySingleAnnotationToContent(
          updated,
          first.language,
          first.filename,
          ann,
          nextRevision,
        );
      }
      outputs[0] = Object.freeze({
        ...first,
        content: updated,
        next_sha256: sha256HexUtf8(updated),
        unified_diff: buildSimpleUnifiedDiff(
          first.filename,
          first.base_content,
          updated,
        ),
        summary: `v${String(nextRevision)} 已精准修订 ${String(annotations.length)} 处批注`,
      });
    }
  }

  return Object.freeze(outputs);
}

// ─── P1: `[✨ 照这个做]` Reusable Sanitized Templates & Two-Tier Group Policy ─

export type SharedBotPolicyKind = "group_draft_owner_approve";

export const TEMPLATE_PRIVACY_GUARANTEE_ZH =
  "已剥离原作者账号凭据、私密附件与目录授权；将使用你自己的身份与配额运行";

export interface ReusableTemplateSlotSpec {
  readonly key: string;
  readonly label_zh: string;
  readonly placeholder_zh: string;
  readonly default_value: string;
}

export interface PublicReusableTemplateSummary {
  readonly template_id: string;
  readonly title: string;
  readonly summary: string;
  readonly slots: readonly ReusableTemplateSlotSpec[];
  readonly stripped_items_notice_zh: string;
  readonly use_count: number;
}

export function buildDefaultSlotsForTaskTemplate(params: {
  readonly title: string;
  readonly goal: string;
}): readonly ReusableTemplateSlotSpec[] {
  const cleanTitle = params.title.replace(/^工作台成果发布[：:]\s*/u, "").trim();
  return Object.freeze([
    Object.freeze({
      key: "topic",
      label_zh: "你的主题或目标",
      placeholder_zh: "例如：下周产品发布复盘 / 客户周报整理",
      default_value: cleanTitle || "我的协作任务",
    }),
    Object.freeze({
      key: "focus_points",
      label_zh: "重点关注事项",
      placeholder_zh: "例如：突出关键指标变化、风险点与下一步行动",
      default_value: "结构清晰、重点突出、可直接交付使用",
    }),
  ]);
}

export function buildBuiltinDeliverableForPrompt(params: {
  readonly title: string;
  readonly goal: string;
  readonly botDisplayName: string;
}): {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly summary: string;
} {
  const lower = `${params.title} ${params.goal}`.toLowerCase();
  if (lower.includes("html") || lower.includes("网页") || lower.includes("落地页")) {
    const html = [
      "<!doctype html>",
      '<html lang="zh-CN">',
      "<head>",
      '  <meta charset="utf-8" />',
      `  <title>${params.title}</title>`,
      "</head>",
      "<body>",
      '  <main class="card">',
      `    <h1>${params.title}</h1>`,
      `    <p>${params.goal}</p>`,
      '    <button class="cta-btn">立即开始体验</button>',
      "  </main>",
      "</body>",
      "</html>",
      "",
    ].join("\n");
    return {
      filename: "landing-preview.html",
      language: "html",
      content: html,
      summary: `由 ${params.botDisplayName} 生成的可点选网页预览草稿`,
    };
  }

  if (lower.includes("csv") || lower.includes("表格") || lower.includes("预算表")) {
    const mdTable = [
      `# ${params.title}`,
      "",
      `> 任务说明：${params.goal}`,
      "",
      "| 项目模块 | 当前数值 | 负责人说明 |",
      "| --- | --- | --- |",
      "| 核心业务指标 | 128,000 | 保持稳健增长 |",
      "| 重点推进事项 | 96.4% | 按里程碑推进中 |",
      "",
    ].join("\n");
    return {
      filename: "summary-table.md",
      language: "markdown",
      content: mdTable,
      summary: `由 ${params.botDisplayName} 整理的表格交付物`,
    };
  }

  const md = [
    `# ${params.title}`,
    "",
    "## 一、核心背景与目标",
    `${params.goal}`,
    "",
    "## 二、关键执行方案",
    "1. **明确核心结论**：优先提炼最关键的业务结论与可量化指标，方便团队快速对齐。",
    "2. **拆解落地步骤**：按优先级列出负责人、时间节点与验收标准。",
    "3. **风险与兜底预案**：提前识别潜在卡点并准备可回退方案。",
    "",
    "## 三、下一步行动清单",
    "- [ ] 核对核心数据口径与选中段落措辞",
    "- [ ] 由负责人确认无误后正式同步或归档",
    "",
  ].join("\n");
  return {
    filename: "deliverable-draft.md",
    language: "markdown",
    content: md,
    summary: `由 ${params.botDisplayName} 起草的结构化交付文档`,
  };
}

// ─── P2: `[📌 以后交给它]` & `[⏰ 设为定时任务 · 先试跑一次]` ─────────────────

export type TaskToBotPromoteMode = "create_bot" | "attach_to_existing_bot";

export type BotScheduleCadenceKind =
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval_hours";

export type BotSchedulePrecheckMode = "skip_if_unchanged" | "always_run";
export type BotScheduleStatus = "active" | "paused";
export type BotScheduleRunOutcome =
  | "executed_succeeded"
  | "skipped_zero_token_precheck"
  | "failed";

export interface ExtractedPromotionMemorySeed {
  readonly rule_kind: "pitfall_avoid" | "must_ask";
  readonly rule_text: string;
}

export function extractPromotionMemorySeeds(params: {
  readonly taskTitle: string;
  readonly taskGoal: string;
  readonly artifactFilenames: readonly string[];
  readonly annotations: readonly ArtifactAnnotationItem[];
  readonly logMessages: readonly string[];
  readonly triggerHint?: string;
}): readonly ExtractedPromotionMemorySeed[] {
  const seeds: ExtractedPromotionMemorySeed[] = [];
  const seen = new Set<string>();

  const pushUnique = (
    kind: "pitfall_avoid" | "must_ask",
    text: string,
  ): void => {
    const clean = text.trim().slice(0, 260);
    if (clean.length === 0 || seen.has(clean)) {
      return;
    }
    seen.add(clean);
    seeds.push(Object.freeze({ rule_kind: kind, rule_text: clean }));
  };

  for (const ann of params.annotations) {
    const isAsk = /(?:确认|询问|先问|核实|\?|？)/u.test(ann.instruction);
    pushUnique(
      isAsk ? "must_ask" : "pitfall_avoid",
      `产出 ${ann.artifact_filename} 时注意：针对「${ann.excerpt.slice(0, 36)}」务必遵循「${ann.instruction}」`,
    );
  }

  for (const msg of params.logMessages) {
    const revMatch = /提出返工修订意见，进入\s*v\d+[：:]\s*(.+)$/u.exec(msg);
    if (revMatch?.[1]) {
      const fb = revMatch[1].trim();
      if (fb.length > 0 && !fb.startsWith("请针对以下选中位置修改：")) {
        const isAsk = /(?:确认|询问|先问|核实|\?|？)/u.test(fb);
        pushUnique(
          isAsk ? "must_ask" : "pitfall_avoid",
          `历史修订避坑经验：${fb}`,
        );
      }
    }
  }

  if (params.triggerHint && params.triggerHint.trim().length > 0) {
    pushUnique(
      "must_ask",
      `适用触发场景与前置核对：${params.triggerHint.trim()}`,
    );
  }

  if (seeds.length === 0) {
    const fmtHint =
      params.artifactFilenames.length > 0
        ? `保持「${params.artifactFilenames.join("、")}」结构化交付格式`
        : "直接输出清晰、可审阅的结构化交付物";
    pushUnique(
      "pitfall_avoid",
      `执行「${params.taskTitle.slice(0, 32)}」同类任务时：${fmtHint}，避免遗漏关键结论`,
    );
  }

  return Object.freeze(seeds);
}

// ─── Idempotent SQLite Schema & Seed Initialization ──────────────────────────

export function ensureGoldenPathsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_device_pair_codes (
      pair_id TEXT PRIMARY KEY,
      short_code TEXT NOT NULL UNIQUE,
      offer_token_sha256 TEXT NOT NULL UNIQUE,
      owner_actor_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'expired')),
      claimed_device_id TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_device_pair_codes_owner ON platform_device_pair_codes(owner_actor_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS platform_paired_device_credentials (
      credential_sha256 TEXT PRIMARY KEY,
      device_id TEXT NOT NULL UNIQUE,
      owner_actor_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      revoked_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_reusable_template_meta (
      template_id TEXT PRIMARY KEY,
      summary TEXT NOT NULL DEFAULT '',
      slots_json TEXT NOT NULL DEFAULT '[]',
      stripped_items_notice_zh TEXT NOT NULL DEFAULT '',
      use_count INTEGER NOT NULL DEFAULT 0,
      source_post_id TEXT DEFAULT NULL,
      backing_share_id TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_bot_schedules (
      schedule_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_task_id TEXT DEFAULT NULL,
      bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      bot_handle TEXT NOT NULL,
      target_thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      cadence_kind TEXT NOT NULL CHECK (cadence_kind IN ('daily', 'weekdays', 'weekly', 'interval_hours')),
      run_time_local TEXT NOT NULL DEFAULT '09:00',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      weekday INTEGER DEFAULT NULL,
      interval_hours INTEGER DEFAULT NULL,
      precheck_mode TEXT NOT NULL DEFAULT 'skip_if_unchanged' CHECK (precheck_mode IN ('skip_if_unchanged', 'always_run')),
      quiet_when_empty INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'paused' CHECK (status IN ('active', 'paused')),
      dry_run_passed INTEGER NOT NULL DEFAULT 0,
      last_fingerprint TEXT DEFAULT NULL,
      last_run_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_schedules_owner ON platform_bot_schedules(owner_actor_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS platform_bot_schedule_runs (
      run_id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL REFERENCES platform_bot_schedules(schedule_id) ON DELETE CASCADE,
      owner_actor_id TEXT NOT NULL,
      trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('test_run', 'scheduled')),
      outcome TEXT NOT NULL CHECK (outcome IN ('executed_succeeded', 'skipped_zero_token_precheck', 'failed')),
      fingerprint_before TEXT DEFAULT NULL,
      fingerprint_after TEXT DEFAULT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      created_task_id TEXT DEFAULT NULL,
      created_message_id TEXT DEFAULT NULL,
      summary_zh TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_schedule_runs_sched ON platform_bot_schedule_runs(schedule_id, created_at DESC);
  `);
}

export function ensureSeedStarterReusableTemplates(db: DatabaseSync): void {
  const nowIso = new Date().toISOString();
  const seeds: readonly {
    readonly postId: string;
    readonly templateId: string;
    readonly exportedByActorId: string;
    readonly title: string;
    readonly summary: string;
    readonly category: string;
    readonly instructions: string;
    readonly slots: readonly ReusableTemplateSlotSpec[];
    readonly strippedNoticeZh: string;
  }[] = [
    {
      postId: "post_seed_agy_diff_showcase",
      templateId: "tpl_seed_agy_diff_showcase",
      exportedByActorId: "act_alice",
      title: "受控代码重构与安全审阅清单生成",
      summary: "输入你的模块名称与改进目标，一键生成结构化重构方案与验收清单。",
      category: "tech",
      instructions:
        "请围绕模块「{{module_name}}」完成以下改进目标：{{goal_detail}}，输出清晰的结构化方案、关键边界检查点与可审阅交付文档。",
      slots: [
        {
          key: "module_name",
          label_zh: "目标模块或文档名",
          placeholder_zh: "例如：订单状态同步模块 / 接口重试逻辑",
          default_value: "实时通知重连缓冲模块",
        },
        {
          key: "goal_detail",
          label_zh: "希望解决的问题",
          placeholder_zh: "例如：防止弱网重复推送并补充边界自检项",
          default_value: "补充断线重连防丢消息机制与回归验收清单",
        },
      ],
      strippedNoticeZh:
        "已自动剥离原作者本机工程路径、Runner 设备绑定与工作区审批凭据",
    },
    {
      postId: "post_seed_maya_workflow",
      templateId: "tpl_seed_maya_workflow",
      exportedByActorId: "act_maya",
      title: "讨论纪要一键提炼团队执行 Checklist",
      summary: "填入会议或方案主题与参与角色，10 秒产出带负责人与截止节点的行动清单。",
      category: "general",
      instructions:
        "请将关于「{{topic}}」的讨论重点（适用团队/场景：{{audience}}）提炼为一页清晰的团队执行 Checklist，包含核心结论、行动项与风险提醒。",
      slots: [
        {
          key: "topic",
          label_zh: "纪要或方案主题",
          placeholder_zh: "例如：本周双周迭代复盘 / 新客接待SOP升级",
          default_value: "本周跨部门项目同步与重点待办",
        },
        {
          key: "audience",
          label_zh: "同步对象与侧重点",
          placeholder_zh: "例如：给产品与运营同学看，突出时间节点",
          default_value: "团队全员同步，突出优先级与明确结论",
        },
      ],
      strippedNoticeZh:
        "已自动剥离原作者群聊私密上下文、个人附件与账号额度绑定",
    },
  ];

  for (const seed of seeds) {
    const postRow = db
      .prepare(
        "SELECT post_id, sanitized_template_id FROM social_posts WHERE post_id = ?",
      )
      .get(seed.postId) as
      | { readonly post_id: string; readonly sanitized_template_id: string | null }
      | undefined;
    if (!postRow) {
      continue;
    }

    const placeholders = seed.slots.map((s) => ({
      key: s.key,
      label: s.label_zh,
      required: false,
      example: s.default_value,
    }));
    const redactionReport = {
      api_keys_redacted: 0,
      bearer_tokens_redacted: 0,
      botcamp_tokens_redacted: 0,
      local_paths_redacted: 1,
      private_keys_or_jwts_redacted: 0,
      stripped_private_attachment_count: 0,
      stripped_approval_grant_count: 1,
      stripped_author_bindings: ["author_device_id", "author_billing_account_id"],
    };

    db.prepare(
      `INSERT OR IGNORE INTO bc_sanitized_templates (
         template_id, source_task_id, source_artifact_version_id, exported_by_actor_id,
         title, description, category, public_instructions, steps_json,
         input_placeholders_json, redaction_report_json, moderation_status, created_at
       ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, '[]', ?, ?, 'active', ?)`,
    ).run(
      seed.templateId,
      seed.exportedByActorId,
      seed.title,
      seed.summary,
      seed.category,
      seed.instructions,
      JSON.stringify(placeholders),
      JSON.stringify(redactionReport),
      nowIso,
    );

    db.prepare(
      `INSERT OR IGNORE INTO platform_reusable_template_meta (
         template_id, summary, slots_json, stripped_items_notice_zh, use_count, source_post_id, backing_share_id, updated_at
       ) VALUES (?, ?, ?, ?, 0, ?, NULL, ?)`,
    ).run(
      seed.templateId,
      seed.summary,
      JSON.stringify(seed.slots),
      seed.strippedNoticeZh,
      seed.postId,
      nowIso,
    );

    if (!postRow.sanitized_template_id) {
      db.prepare(
        "UPDATE social_posts SET sanitized_template_id = ? WHERE post_id = ?",
      ).run(seed.templateId, seed.postId);
    }
  }
}

export function randomIdWithPrefix(prefix: string, hexChars = 14): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, hexChars)}`;
}
