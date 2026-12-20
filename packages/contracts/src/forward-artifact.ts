/** The destination and one immutable delivery, confirmed by the signed-in sender.
 * Never accept message text, file bytes or a replacement version from the client. */
export interface ForwardArtifactInput {
  readonly sender_actor_id: string;
  readonly thread_id: string;
  readonly task_id: string;
  readonly revision: number;
  readonly artifact_id: string;
  readonly client_message_id: string;
  readonly confirmed: true;
}

export function isForwardArtifact(input: unknown): input is ForwardArtifactInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const data = input as Record<string, unknown>;
  const ids = ["sender_actor_id", "thread_id", "task_id", "artifact_id", "client_message_id"];
  return Object.keys(data).length === 7 && data.confirmed === true &&
    typeof data.revision === "number" && Number.isSafeInteger(data.revision) && data.revision > 0 &&
    ids.every(key => typeof data[key] === "string" && /^[\w-]{1,160}$/.test(data[key]));
}

/** Same representation in the confirmation dialog and the destination IM. */
export function forwardArtifactKind(file: {
  filename: string; content: string; content_base64?: string | null; change_kind?: string | null;
}): "text" | "file" | null {
  if (file.filename === "workspace.patch" || file.change_kind === "deleted") return null;
  if (file.content_base64 != null) return file.content_base64.trim() ? "file" : null;
  if (!file.content?.trim()) return null;
  return /\.(md|txt|markdown)$/iu.test(file.filename) && file.content.length <= 16000 ? "text" : "file";
}
