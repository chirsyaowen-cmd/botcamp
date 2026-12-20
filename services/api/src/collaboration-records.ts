import { API_ERROR_CODES, BotCampApiError, matchesCollaborationRecord, type CollaborationRecord } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";
import { historicalCollaborations } from "./private-history.js";

export type { CollaborationRecord };

function denied(): never {
  // Unknown, revoked and foreign record IDs are indistinguishable.
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "当前无法查看这条协作记录。");
}
function invalid(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请检查协作记录查询条件。");
}

// Resolve live permissions before filtering. Neither a saved work link nor a
// previous search result can serve as authority to reopen a source.
export function ownerRecords(store: PlatformStore, owner: string, assistant = false): CollaborationRecord[] {
  if (store.getActorById(owner)?.kind !== "human") denied();
  const current = store.collaborationEvents.list(owner, assistant);
  // A delegation for chat history does not grant access to a separate
  // project room, a signed agreement or private work links.
  return (assistant ? current : historicalCollaborations(store, owner, current))
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

function assistantView(record: CollaborationRecord, detail: boolean) {
  const { id, title, partner, date, contribution, partnerWork, review } = record;
  return { id, title, partner, date, contribution, partnerWork, ...(detail && review ? { review } : {}) };
}

export function collaborationRecords(
  store: PlatformStore, owner: string, input: Record<string, unknown>, assistant = false,
) {
  const { id, query, main_id: mainId, match_id: matchId } = input;
  if (matchId !== undefined) {
    if (Object.keys(input).some(key => key !== "match_id" && !(assistant && key === "main_id")) ||
        typeof matchId !== "string" || !/^brm_[\w-]{1,124}$/u.test(matchId)) invalid();
    if (assistant && (!mainId || store.projectReviews.main(owner)?.actor_id !== mainId)) denied();
    const reconnect = store.notices.reconnectStatus(owner, matchId);
    if (!reconnect) denied();
    return {reconnect};
  }
  if (Object.keys(input).some(key => key !== "query" && key !== "id" && !(assistant && key === "main_id")) ||
      (id !== undefined && (query !== undefined || typeof id !== "string" || !id.trim() || id.length > 256)) ||
      (query !== undefined && (typeof query !== "string" || query.length > 200))) invalid();
  if (assistant && (typeof mainId !== "string" || !mainId || store.projectReviews.main(owner)?.actor_id !== mainId ||
      (id === undefined && !query?.normalize("NFKC").trim()))) denied();

  const records = ownerRecords(store, owner, assistant);
  if (id !== undefined) {
    const record = records.find(row => row.id === id);
    if (!record) denied();
    return { records: [assistant ? assistantView(record, true) : record] };
  }

  // Search the projected fields only. An assistant cannot probe a withheld
  // review or discover a private source link via a search hit.
  const visible = assistant ? records.map(row => assistantView(row, false)) : records;
  return { records: query?.trim() ? visible.filter(row => matchesCollaborationRecord(row, query)) : visible };
}
