import { useState, useEffect, useRef } from "react";
import { request } from "./live-api.js";
import { getStoredSessionToken, submitTurn } from "./task-api.js";

import { expandTimelineRoom } from "../../../packages/contracts/src/agent-timeline.ts";
import { assistantIntent } from "../../../packages/contracts/src/assistant-intent.ts";

// Keep only an opaque request key across a lost response, reload or sign-in.
// Do not store the original question, local directory or account credential.
async function pendingKey(owner, main, text) {
  if (!crypto.subtle) return;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([owner, main, text])),
  );
  return (
    "botcamp.assistant.turn." +
    Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("")
  );
}

const endpoint = "im/main-agent/timeline";
const firstPage = 8;

function needsFastRefresh(rooms) {
  return rooms.some(
    (r) =>
      ["running", "queued"].includes(r.task?.status) ||
      r.messages.some(
        (m) => m.streaming_state === "streaming" || (m.recovery && m.recovery.state !== "settled"),
      ),
  );
}

export function useAgentHistory(agent, deepLink = false) {
  const account = agent.account;
  const [page, setPage] = useState();
  const [error, warn] = useState("");
  const [rev, tick] = useState(0);
  const attempt = useRef(null);
  const actor = account?.actor;
  const main = agent.mainId;
  const token = getStoredSessionToken();
  const managing = location.hash.startsWith("#agent/schedules");
  const refresh = () => {
    tick((i) => i + 1);
    agent.reload?.();
  };
  // A deep link, a move or an ambiguous request can involve any room. Once
  // expanded, keep those rooms while returning to the chat and locating a row.
  const [count, setCount] = useState(firstPage);
  const limit = deepLink ? null : count;
  const loadAll = () => setCount(null);
  const loadMore = () => setCount((n) => (n && n < 100 ? Math.min(100, n * 2) : null));
  useEffect(() => {
    if (deepLink) loadAll();
  }, [deepLink]);
  useEffect(() => {
    if (!actor || !main || !token || managing) {
      setPage(null);
      return;
    }
    let timer, controller, snapshot, legacy = false;
    const base = { action: "read", main_id: main };
    async function read() {
      const { signal } = (controller = new AbortController());
      const version = snapshot?.version || "";
      const query = { ...base, compact: true, if_version: version, ...(limit ? { limit } : {}) };
      let wait = 3000;
      try {
        // Older gateways either ignore the two optional fields or reject them.
        // Never retry a denial with a different request.
        let data;
        try {
          data = await request(endpoint, legacy ? base : query, "POST", signal);
        } catch (e) {
          if (legacy || signal.aborted || e.status !== 400) throw e;
          legacy = true;
          data = await request(endpoint, base, "POST", signal);
        }
        if (signal.aborted || token !== getStoredSessionToken()) return;
        if (data.unchanged) {
          if (!version || data.version !== version) throw Error("时间线已变化，请重新读取。");
        } else {
          if (!Array.isArray(data.rooms)) throw Error("无法读取任务记录，请重试。");
          if (!data.version && !data.has_more) legacy = true;
          const rooms = data.rooms.map(expandTimelineRoom);
          snapshot = { ...data, rooms, main, token, limit, active: needsFastRefresh(rooms) };
          setPage(snapshot);
        }
        if (snapshot.active) wait = 450;
        warn("");
      } catch (e) {
        if (signal.aborted) return;
        snapshot = null;
        setPage(null);
        warn(e.message);
      } finally {
        if (!signal.aborted && token === getStoredSessionToken()) timer = setTimeout(read, wait);
      }
    }
    function stop() {
      clearTimeout(timer);
      controller?.abort();
      snapshot = null;
    }
    function sync() {
      stop();
      setPage(null);
      if (!document.hidden && navigator.onLine !== false) read();
    }
    if (!document.hidden && navigator.onLine !== false) read();
    else setPage(null);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    window.addEventListener("inbox-invalidated", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
      window.removeEventListener("inbox-invalidated", sync);
    };
  }, [main, actor, token, rev, managing, limit]);
  async function send(text, quote, files, confirm) {
    if (!main) throw Error("正在检查主 Agent，请稍候重试。");
    const previous = attempt.current;
    if (
      !previous ||
      previous.text !== text ||
      previous.files !== files ||
      previous.quote !== quote ||
      previous.confirm !== confirm ||
      previous.main !== main ||
      previous.token !== token
    ) {
      // A clarification has not bound the files yet. Reuse the same uploads
      // only for this account and this selection.
      const reuse =
        previous?.clarifying && previous.files === files && previous.main === main && previous.token === token;
      attempt.current = {
        id: crypto.randomUUID(),
        uploads: reuse ? previous.uploads : new Map(),
        text,
        quote,
        files,
        confirm,
        main,
        token,
      };
    }
    const current = attempt.current;
    const key =
      !files.length &&
      !quote &&
      !confirm &&
      assistantIntent(text) &&
      (await pendingKey(actor.actor_id, main, text));
    if (key)
      try {
        current.id = sessionStorage.getItem(key) || current.id;
        sessionStorage.setItem(key, current.id);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
    const result = await submitTurn(current);
    if (token !== getStoredSessionToken()) throw Error("账号已切换");
    if (result.status === "clarify") {
      loadAll();
      current.clarifying = true;
      return result;
    }
    if (key)
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
    attempt.current = null;
    agent.receive?.(result, text, current.id);
    refresh();
    return result;
  }
  async function move(message_id, thread_id) {
    await request(endpoint, { action: "move", main_id: main, message_id, thread_id });
    refresh();
  }
  return {
    account,
    actor,
    leave: agent.leave,
    send,
    move,
    refresh,
    error,
    loadAll,
    loadMore,
    expanding: !!page && page.limit !== limit,
    page: !managing && page?.token === token && page?.main === main ? page : null,
  };
}
