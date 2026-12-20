/** A human-approved square post. The source identifiers are private input only. */
export interface ConfirmedPostInput {
  readonly confirmed: true;
  readonly author_actor_id: string;
  readonly client_post_id: string;
  readonly body: string;
  readonly draft_source: {
    readonly task_id: string;
    readonly artifact_id: string;
    readonly revision: number;
    /** Exact text shown to the author, never trusted as the publication source. */
    readonly content: string;
  } | null;
}

const id = (s: unknown) => typeof s === "string" && /^[\w-]{1,160}$/.test(s);

export function isConfirmedPost(input: unknown): input is ConfirmedPostInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const post = input as Record<string, unknown>;
  if (Object.keys(post).length !== 5 || post.confirmed !== true ||
      !id(post.author_actor_id) || !id(post.client_post_id) ||
      typeof post.body !== "string" || !post.body.trim()) return false;
  return isPostQuote(post.draft_source);
}

/** Validate an optional snapshot without conferring publication consent. */
export function isPostQuote(source: unknown): source is ConfirmedPostInput["draft_source"] {
  if (source === null) return true;
  if (!source || typeof source !== "object" || Array.isArray(source)) return false;
  const file = source as Record<string, unknown>;
  return Object.keys(file).length === 4 && id(file.task_id) && id(file.artifact_id) &&
    typeof file.revision === "number" && Number.isSafeInteger(file.revision) && file.revision > 0 &&
    typeof file.content === "string" && !!file.content.trim();
}
