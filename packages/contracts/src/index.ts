export * from "./assistant-intent.js";
export * from "./envelopes.js";
export * from "./errors.js";
export * from "./capabilities.js";
export * from "./experience.js";
export * from "./v07-core.js";
export * from "./distribution.js";
export * from "./cloud-sync.js";
export * from "./oar-runtimes.js";
export * from "./cli-memory.js";
export * from "./commercial-deal-os.js";
export * from "./a2a.js";
export * from "./selected-message.js";
export * from "./visitor-questions.js";
export * from "./confirmed-post.js";
export * from "./forward-artifact.js";

export type PackageLayer = "app" | "service" | "package";

export type RuntimeTarget = "browser" | "node" | "universal";

export type ContractLifecycle = "scaffold" | "frozen";

export interface PackageBoundaryDescriptor {
  readonly name: `@botcamp/${string}`;
  readonly layer: PackageLayer;
  readonly runtimeTarget: RuntimeTarget;
  readonly contractLifecycle: ContractLifecycle;
  readonly responsibility: string;
}

export function definePackageBoundary<const T extends PackageBoundaryDescriptor>(
  descriptor: T,
): Readonly<T> {
  return Object.freeze({ ...descriptor });
}

export const CONTRACTS_PACKAGE = definePackageBoundary({
  name: "@botcamp/contracts",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "frozen",
  responsibility:
    "Frozen /v1 API contracts, event envelopes, error codes, capability evidence, permission profiles, and scoped data-plane schemas.",
});

export * from "./v55-discovery.js";
export * from "./v55.js";
export * from "./v55-shelf.js";

export * from "./region-work.js";
export * from "./region.js";
export * from "./circle-hub.js";
export * from "./circle-presets.js";
export * from "./botrank-intent.js";
export * from "./botrank-market.js";
export * from "./botrank-learning.js";
export * from "./botrank-capability.js";
export * from "./botrank.js";
export * from "./introductions.js";
export * from "./personal-agent.js";
export * from "./private-preference.js";
export * from "./contact-suggestions.js";
export * from "./recommendation-feedback-turn.js";
export * from "./review-consent.js";
export * from "./memory-import.js";
export * from "./memory-reconcile.js";
export * from "./memory-review.js";
export * from "./mobile-notify.js";
export * from "./memory-providers.js";
export * from "./memory-sync.js";
export * from "./memory-sync-bridge.js";
export { draftByline, draftSelection, draftReviewIntent, type DraftSource, type DraftActivity, type DraftContribution } from "./draft-activity.js";
export * from "./collaboration-suggestion.js";
export * from "./agent-timing.js";
export { extract as extractStyles, learn as learnStyle, mergeStyle, type StyleDecision } from "./specialist-learning.js";
export * from "./schedule.js";
export * from "./botrank-prechat.js";

export * from "./agent-timeline.js";
