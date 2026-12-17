/** A single reply is an immutable edition, including when it has no task card. */
export interface DraftContribution {
  readonly actor_id: string;
  readonly name: string;
  readonly role: "draft" | "revision" | "summary" | "review" | "feedback";
}

export interface DraftActivity {
  readonly revision: number;
  readonly progress: string | null;
  readonly contributors: readonly DraftContribution[];
  readonly review: "none" | "incomplete" | "partial" | "verified";
  readonly issue: string | null;
  readonly review_topic?: "release" | "feature" | "statement";
}
