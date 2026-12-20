import { useEffect, useRef, useState } from "react";
import { request } from "./live-api.js";
import { useFeedbackQuote } from "./feedback.jsx";

// The server owns eligibility. Never cache rules or pending instructions in
// shared browser storage, including across sign-out and a change of account.
export function useFeedback(route, reload) {
  const reference = useFeedbackQuote();
  const [rules, setRules] = useState([]);
  const [receipt, acknowledge] = useState();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const version = useRef(0);
  const writing = useRef(false);
  const retry = useRef();
  const discover = (route.startsWith("#discover") && route !== "#discover/square") || !route;
  async function read() {
    if (writing.current) return;
    const serial = ++version.current;
    wait(true);
    try {
      const { feedbackRules } = await request("botrank", { kind: "feedbackList" });
      if (serial !== version.current) return;
      setRules(feedbackRules);
      acknowledge((old) => (old?.active ? feedbackRules.find((r) => r.id === old.id) : old));
      warn("");
    } catch (e) {
      if (serial === version.current) {
        setRules([]);
        warn(e.message);
      }
    } finally {
      if (serial === version.current) wait(false);
    }
  }
  useEffect(() => {
    if (!discover) return;
    read();
    function refresh() {
      if (document.hidden) return;
      read();
      reload();
    }
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      version.current++;
    };
  }, [route]);
  const expiry = Math.min(...rules.map((rule) => rule.until ?? Infinity));
  useEffect(() => {
    if (!discover || !Number.isFinite(expiry)) return;
    // An expiry only triggers another server check. It cannot revive a card.
    const timer = setTimeout(
      () => {
        read();
        reload();
      },
      Math.max(1000, expiry - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expiry, discover, rules]);
  async function change(action) {
    if (writing.current) return false;
    writing.current = true;
    version.current++;
    wait(true);
    warn("");
    const key = JSON.stringify(action);
    if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
    const body = { ...action, requestId: retry.current.requestId };
    try {
      const result = await request("botrank", body);
      setRules(result.feedbackRules);
      acknowledge(result.feedbackReceipt);
      retry.current = null;
      return true;
    } catch (e) {
      // The request may already have committed. Read back before offering
      // another action, and reuse the same request ID on an identical retry.
      try {
        const { feedbackRules } = await request("botrank", { kind: "feedbackList" });
        setRules(feedbackRules);
        if (action.kind === "feedbackRestore" && !feedbackRules.some((r) => r.id === action.id)) {
          acknowledge(undefined);
          return true;
        }
      } catch {
        setRules([]);
      }
      warn("未收到操作回执。请在管理推荐反馈中核对后重试。" + e.message);
      return false;
    } finally {
      writing.current = false;
      wait(false);
      reload();
    }
  }
  return {
    ...reference,
    rules,
    receipt,
    error,
    busy,
    onOpen: read,
    apply: (card, scope) =>
      scope === "tell"
        ? reference.tell({
            alias: card.alias,
            direction: card.direction,
            summary: card.summary,
            recommendationId: card.recommendationId,
          })
        : change({ kind: "feedbackSet", scope, recommendationId: card.recommendationId }),
    onRestore: (id) => change({ kind: "feedbackRestore", id }),
  };
}
