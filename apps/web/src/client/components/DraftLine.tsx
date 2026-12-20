import type { DraftActivity } from "@botcamp/contracts";

const roles = { draft: "起草", revision: "改稿", summary: "汇总", review: "核对功能", feedback: "提供核对意见" };

export function DraftLine({ activity }: { activity: DraftActivity }) {
  const line = activity.progress ?? activity.contributors
    .map(c => c.name + " " + roles[c.role]).join(" · ");
  if (!line) return null;
  return <div className="bc-draft-line" role={activity.progress ? "status" : undefined}
    title={line} style={{ fontSize: "0.85em", lineHeight: 1.6, color: "var(--bc-text-secondary, inherit)",
      marginTop: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
    {line}
  </div>;
}
