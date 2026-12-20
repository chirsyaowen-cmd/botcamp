export const halfDayMs = 12 * 60 * 60 * 1000;

// Only dates with an explicit offset are portable between devices. JS rolls
// non-existent days into the next month, so validate the local date too.
export function zonedTime(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/iu.test(raw) ||
      raw.endsWith("-00:00")) return;
  const at = Date.parse(raw);
  const local = raw.slice(0, 10);
  if (Number.isFinite(at) && at > 0 && new Date(local + "T00:00:00Z").toISOString().startsWith(local)) return at;
}

function observed(raw: unknown): number | undefined {
  if (typeof raw === "string" && /^\d{1,13}(\.\d+)?$/u.test(raw)) raw = Number(raw);
  if (typeof raw !== "number") return zonedTime(raw);
  if (!Number.isFinite(raw) || raw <= 0 || raw >= 10_000_000_000_000) return;
  return Math.round(raw < 10_000_000_000 ? raw * 1000 : raw);
}

// Imported events may have a timestamp on both the event and its message.
// A conflicting or invalid time must not be hidden by the other envelope.
export function messageTime(...messages: Record<string, unknown>[]): number | undefined {
  const values = messages.flatMap(message => ["create_time", "created_at", "timestamp", "createdAt"]
    .filter(key => Object.hasOwn(message, key)).map(key => observed(message[key])));
  return values.every(at => at === values[0]) ? values[0] : undefined;
}
