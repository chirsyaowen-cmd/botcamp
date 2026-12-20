import { useState, useEffect } from "react";
import { getStoredSessionToken, clearStoredSession } from "../src/client/api.ts";

export async function request(path, body, method = body ? "POST" : "GET", cancel) {
  const token = getStoredSessionToken();
  if (!token) throw Error("请重新登录");
  // Clear protected views on a stalled authorization check as well as on disconnect.
  const protectedRead =
    path === "botrank" &&
    (body?.kind === "evidence" || (body?.op === "list" && ["prechat", "introductions"].includes(body.kind)));
  const guarded =
    (method === "GET" && /^(social|moderation|portfolio|workspace\/tasks)\//.test(path)) ||
    (path === "visitor-questions" && body?.action !== "send") ||
    path === "collaboration-records" ||
    (path === "im/inbox" && ["favorites", "list_starred_text", "read_starred_text"].includes(body?.action)) ||
    (method === "GET" && path.startsWith("search?")) ||
    path === "im/main-agent/turn?lookup_only=1" ||
    protectedRead;
  const timeout = guarded ? 4000 : path === "visitor-questions" ? 75000 : cancel ? 15000 : 0;
  const deadline = timeout && AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined;
  const signal = cancel && deadline && AbortSignal.any ? AbortSignal.any([cancel, deadline]) : cancel || deadline;
  const res = await fetch("/v1/platform/" + path, {
    method,
    signal,
    cache: "no-store",
    credentials: "same-origin",
    headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  signal?.throwIfAborted();
  if (token !== getStoredSessionToken()) throw Error("账号已切换");
  if (res.status === 401) {
    clearStoredSession();
    location.reload();
  }
  if (!res.ok) throw Object.assign(Error(data?.error?.message || "操作失败，请重试"), { status: res.status });
  // A 2xx header can precede a dropped body. Keep the draft and its original
  // request ID until the server actually returns a JSON receipt.
  if (!data || typeof data !== "object") throw Error("未收到完整回执，请重试。");
  if (path === "im/main-agent/turn" && !data.thread_id &&
      !(typeof data.body === "string" && ["clarify", "final"].includes(data.status)))
    throw Error("未收到完整回执，请重试。");
  return data;
}

// 搜索结果和稿件只保留在当前视图。切页、换词或失去权限时丢弃旧响应。
export function useAuthorizedRead(path, body, delay = 0, initial) {
  const [state, set] = useState(null);
  useEffect(() => {
    const first = initial?.current;
    if (initial) initial.current = null;
    if (!path) {
      set(null);
      return;
    }
    let serial = 0,
      timer;
    async function read() {
      const id = ++serial;
      try {
        const token = getStoredSessionToken();
        const data = typeof path === "function" ? await path() : await request(path, body);
        if (token !== getStoredSessionToken()) throw Error("账号已切换");
        if (id === serial) set({ path, body, data });
      } catch (error) {
        if (id === serial) set({ path, body, error: error.message });
      } finally {
        if (id === serial) timer = setTimeout(read, 3000);
      }
    }
    function reset() {
      serial++;
      clearTimeout(timer);
      set(navigator.onLine ? null : { path, body, error: "网络已断开，恢复后将重新读取。" });
      if (!document.hidden && navigator.onLine) timer = setTimeout(read, delay);
    }
    if (first && first.body === body && !document.hidden) {
      set({ path, body, data: first.data });
      timer = setTimeout(read, 3000);
    } else reset();
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("focus", reset);
    window.addEventListener("inbox-invalidated", reset);
    window.addEventListener("offline", reset);
    window.addEventListener("online", reset);
    return () => {
      serial++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("focus", reset);
      window.removeEventListener("inbox-invalidated", reset);
      window.removeEventListener("offline", reset);
      window.removeEventListener("online", reset);
    };
  }, [path, body, delay, initial]);
  return state?.path === path && state?.body === body ? state : null;
}

// Subscribe with the current tab's bearer token. Never put it in the URL.
// A reconnect always fetches current state instead of replaying previews.
export function watchRetractions(invalidate) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  async function connect() {
    const token = getStoredSessionToken();
    if (!token || signal.aborted) return;
    try {
      const res = await fetch("/v1/platform/events", {
        signal,
        cache: "no-store",
        headers: { authorization: "Bearer " + token },
      });
      if (!res.ok) return;
      const stream = res.body.pipeThrough(new TextDecoderStream());
      let buffer = "";
      for await (const chunk of stream) {
        if (token !== getStoredSessionToken()) return;
        const frames = (buffer + chunk).split("\n\n");
        buffer = frames.pop();
        for (const frame of frames) {
          const data = frame.split("\n").find((line) => line.startsWith("data: "));
          if (!data) continue;
          const { type, payload } = JSON.parse(data.slice(6));
          if (type === "im.message.updated" && ["retracted", "message_retracted"].includes(payload.update_kind))
            invalidate(payload.message_id);
          if (type === "connected") invalidate();
        }
      }
    } catch {
      // Normal inbox polling continues while the stream is unavailable.
    } finally {
      if (!signal.aborted) timer = setTimeout(connect, 5000);
    }
  }
  connect();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
