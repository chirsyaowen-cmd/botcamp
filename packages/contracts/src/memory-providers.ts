/**
 * Trusted, data-only adapters. A provider identifies the format of user-selected
 * text. It cannot supply code, credentials, a URL, a clock, or an authorization.
 * The same allowlist drives the owner UI, CLI, MCP schemas and server validation.
 */
export const memoryProviders = Object.freeze([
  Object.freeze({ id: "chatgpt", name: "ChatGPT", conversation: "mapping" }),
  Object.freeze({ id: "doubao", name: "豆包", conversation: "messages" }),
  Object.freeze({ id: "claude", name: "Claude", conversation: "chat_messages", events: "claude-code" }),
  Object.freeze({ id: "codex", name: "Codex", conversation: "messages", events: "codex-cli" }),
] as const);

export type SyncSource = typeof memoryProviders[number]["id"];
export const syncSources = Object.freeze(memoryProviders.map(p => p.id));
export const syncModes = Object.freeze(["once", "halfday", "scheduled"] as const);
export type SyncMode = typeof syncModes[number];
export const memoryProviderNames = Object.freeze(Object.fromEntries(
  memoryProviders.map(p => [p.id, p.name]),
) as Record<SyncSource, string>);

export function isSyncSource(input: unknown): input is SyncSource {
  return typeof input === "string" && Object.hasOwn(memoryProviderNames, input);
}

export function isSyncMode(input: unknown): input is SyncMode {
  return syncModes.some(mode => mode === input);
}

// Importing an ordinary transcript with an older, free-form source label must
// still work. Only an explicit supported source enables its event-file parser.
export function eventFormat(label: string) {
  const provider = memoryProviders.find(p => label === p.name || label === p.id);
  return provider && "events" in provider ? provider.events : undefined;
}
