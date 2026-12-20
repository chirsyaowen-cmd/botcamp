// Shared, side-effect-free codecs for stored text and JSON fields.
export function codePointLength(str: string): number {
  return Array.from(str).length;
}

export function sliceByCodePoints(str: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) {
    return "";
  }
  const cps = Array.from(str);
  if (cps.length <= maxCodePoints) {
    return str;
  }
  return cps.slice(0, maxCodePoints).join("");
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizePlaybookRuleTextForDedup(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
