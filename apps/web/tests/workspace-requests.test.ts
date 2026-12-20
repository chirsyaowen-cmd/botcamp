import { afterEach, expect, it, vi } from "vitest";
import { setStoredSession } from "../src/client/api.js";

const { request } = await vi.importActual<{
  request: (path: string, body?: object) => Promise<unknown>;
}>("../workspace/live-api.js");

function setup() {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  setStoredSession("first-token", "first");
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it.each(["", "{}", "[]", '{"thread_id":', "null"])("keeps pending turns retryable after a broken 200 response (%j)", async (partial) => {
  const fetch = setup();
  const turn = { main_id: "bot", client_message_id: "same-id", body: "draft" };
  fetch.mockResolvedValueOnce(new Response(partial));
  await expect(request("im/main-agent/turn", turn)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(Response.json({ thread_id: "thread" }));
  await expect(request("im/main-agent/turn", turn)).resolves.toEqual({ thread_id: "thread" });
  expect(fetch.mock.calls[1]?.[1]?.body).toBe(fetch.mock.calls[0]?.[1]?.body);
});

it("keeps a denial distinct from a dropped receipt and rejects an earlier account's response", async () => {
  const fetch = setup();
  fetch.mockResolvedValueOnce(Response.json({ error: { message: "权限已撤销" } }, { status: 403 }));
  await expect(request("workspace/tasks/private")).rejects.toMatchObject({ status: 403, message: "权限已撤销" });
  fetch.mockResolvedValueOnce(Response.json({ task: "private" }));
  const pending = request("workspace/tasks/private");
  setStoredSession("second-token", "second");
  await expect(pending).rejects.toThrow("账号已切换");
});

it("follows V2 only while waiting for the first change to the selected V1 artifact", async () => {
  const { firstRevisionPair } = await vi.importActual<{
    firstRevisionPair: (pair: object, rooms: unknown[]) => unknown;
  }>("../workspace/draft-diff.js");
  const original = { revision: 1, task_id: "task", artifact_id: "a", filename: "draft" };
  const target = { revision: 1, artifacts: [original] };
  const second = { revision: 2, source_revision: 1, artifacts: [{ ...original, revision: 2, artifact_id: "b" }] };
  const pair = { taskId: "task", versions: [target], target };
  const rooms = (task_id: string, artifact_id: string) => [{ messages: [{ task_card: {
    task_id, revision: 2, revision_history: [{ ...target, artifacts: [{ ...original, artifact_id }] }, second],
  } }] }];
  expect(firstRevisionPair(pair, rooms("other", "a"))).toBeUndefined();
  expect(firstRevisionPair(pair, rooms("task", "changed"))).toBeUndefined();
  expect(firstRevisionPair(pair, rooms("task", "a"))).toMatchObject({ target: { revision: 2, from: 1 } });
  expect(firstRevisionPair({ ...pair, versions: [target, second] }, rooms("task", "a"))).toBeUndefined();
});

it("loads one daily page by default in chat, and can retrieve older messages in order", async () => {
  const { historyFor } = await vi.importActual<{
    historyFor: (room: string, signal: AbortSignal, maxPages?: number) => Promise<unknown>;
  }>("../workspace/live-social.jsx");
  const fetch = setup();
  const page = (seq: number, has_older: boolean) =>
    Response.json({ thread: { thread_id: "daily" }, messages: [{ seq }], has_older });
  const { signal } = new AbortController();
  fetch.mockResolvedValueOnce(page(3, true));
  await expect(historyFor("daily", signal, 1)).resolves.toEqual({ rows: [{ seq: 3 }], hasOlder: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(page(3, true)).mockResolvedValueOnce(page(2, true)).mockResolvedValueOnce(page(1, false));
  await expect(historyFor("daily", signal)).resolves.toEqual({ rows: [{ seq: 1 }, { seq: 2 }, { seq: 3 }], hasOlder: false });
  expect(fetch.mock.calls[2]?.[0]).toBe("/v1/platform/im/threads/daily/messages?before_seq=3");
  expect(fetch.mock.calls[3]?.[0]).toBe("/v1/platform/im/threads/daily/messages?before_seq=2");
  fetch.mockResolvedValueOnce(page(3, true)).mockResolvedValueOnce(page(3, true));
  await expect(historyFor("daily", signal)).rejects.toThrow("历史记录不完整");
});
