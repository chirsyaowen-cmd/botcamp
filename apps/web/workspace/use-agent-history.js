import { useState, useEffect, useRef } from "react";
import { request } from "./live-api.js";
import { getStoredSessionToken, submitTurn } from "./task-api.js";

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
export function useAgentHistory(agent) {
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
  useEffect(() => {
    if (!actor || !main || managing) return;
    let serial = 0,
      timer;
    async function read() {
      if (document.hidden) return;
      const id = ++serial;
      let wait = 3000;
      try {
        const data = await request(endpoint, { action: "read", main_id: main });
        if (id !== serial || token !== getStoredSessionToken()) return;
        if (
          data.rooms.some(
            (r) =>
              ["running", "queued"].includes(r.task?.status) ||
              r.messages.some(
                (m) => m.streaming_state === "streaming" || (m.recovery && m.recovery.state !== "settled"),
              ),
          )
        )
          wait = 450;
        setPage({ ...data, main, token });
        warn("");
      } catch (e) {
        if (id !== serial) return;
        if ([401, 403].includes(e.status)) setPage(null);
        warn(e.message);
      } finally {
        if (id === serial) timer = setTimeout(read, wait);
      }
    }
    function sync() {
      clearTimeout(timer);
      serial++;
      read();
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("online", sync);
    return () => {
      serial++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("online", sync);
    };
  }, [main, actor, token, rev, managing]);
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
    page: page?.token === token && page?.main === main ? page : null,
  };
}
