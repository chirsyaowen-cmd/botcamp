import type { DatabaseSync } from "node:sqlite";

// Changing the search window never prolongs a communication grant.
export function grantDeadline(db: DatabaseSync, id: string) {
  const row=db.prepare("SELECT grant_until FROM br_searches WHERE intent=?").get(id);
  return Number(row?.grant_until ?? Number.MAX_SAFE_INTEGER);
}
