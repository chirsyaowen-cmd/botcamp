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

const roles = { draft: "起草", revision: "改稿", summary: "汇总", review: "核对功能", feedback: "提供核对意见" };

export function draftByline(contributors: readonly DraftContribution[]): string {
  return contributors.map(c => c.name + " " + roles[c.role]).join(" · ");
}
