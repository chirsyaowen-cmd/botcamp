import { BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { assertAllowed, hiddenFeedback, resolveMatch, sharedSubject } from "./recommend.js";
import { access, decode, digest } from "./store.js";
import { visibleDiscovery } from "./peer-discovery.js";

// This projection is consumed only in a private notice. It is never part of
// a ranking feature, the public card, the prechat prompt or the peer's view.
export function reconnect(store: PlatformStore, owner: string, main: string, matchId: string,
  record?: string, since?: number) {
  const db = store.getDatabaseHandle();
  if (store.projectReviews.main(owner)?.actor_id !== main || store.isBlockedEitherDirection(owner, main)) return;
  try {
    const match = resolveMatch(db, owner, access(db, owner), matchId);
    const {mine, peer} = match;
    if (db.prepare("SELECT negotiation FROM br_matches WHERE id=?").get(matchId)?.negotiation) return;
    const intent = decode(mine);
    if (!intent.profileIdentity || !decode(peer).profileIdentity || intent.role === "supply" ||
        intent.domain === "agent") return;
    assertAllowed(db, mine, peer, since);
    if (hiddenFeedback(db, mine, peer, matchId)) return;
    // A conversation-first listing needs a current, assistant-readable
    // finding, including after a retraction, a human takeover or a decline.
    // Its prechat credentials already check both introductions' topics.
    const discovery=visibleDiscovery(store,mine,peer,matchId,true);
    if (discovery===null || (!discovery && !sharedSubject(match))) return;
    const previous = store.collaborationEvents.sharedWork(owner, peer.owner, main, record);
    if (!previous) return;
    // An edited listing or another offer by this person is not a fresh
    // search. A distinct, newly confirmed search has a new root.
    const root = db.prepare("SELECT root FROM br_prechat_revisions WHERE intent=?").get(mine.id)?.root ?? mine.id;
    return {
      source: "reconnect:" + digest(owner, String(root), peer.owner),
      record: previous.id,
      link: {match_id: matchId, intent_id: mine.id,
        label: "上次和你一起做「" + previous.work + "」的" + peer.alias + "，这次也挺合适。" +
          (discovery ? discovery.reason + discovery.pending.join("、") + "。" : "")},
    };
  } catch (error) {
    if (!(error instanceof BotCampApiError)) throw error;
  }
}
