import { useLayoutEffect, useRef, useState } from "react";

// The reference belongs to this visit to the main chat. Never store the post
// or its answer in the chat cache, quote a second time, or route it to a task.
export function usePostTurn(agent, post) {
  const [dismissed, dismiss] = useState(false);
  const [reply, show] = useState(null);
  const [received, accept] = useState(null);
  const [sending, wait] = useState(false);
  const [error, warn] = useState("");
  const retry = useRef();
  const inFlight = useRef();
  useLayoutEffect(() => {
    dismiss(false);
    show(null);
    accept(null);
    wait(false);
    warn("");
    retry.current = null;
    return () => {
      inFlight.current = null;
    };
  }, [post?.id, agent.mainId]);
  useLayoutEffect(() => {
    // A focus change hides the excerpt until the same revision is verified.
    // Do not clear a draft for a receipt that arrived during that check.
    if (post?.checking) return;
    if (post?.unavailable || (reply && reply.revision !== post?.revision)) show(null);
    const attempt = inFlight.current;
    if (!attempt) return;
    if (post?.unavailable || attempt.revision !== post?.revision) {
      inFlight.current = null;
      accept(null);
      wait(false);
      warn("原帖已变化或无法查看，请返回核对 · 已保留输入");
    } else if (received?.attempt === attempt) {
      show({ revision: attempt.revision, position: agent.thread.length, lines: received.lines });
      cancel();
      agent.write((draft) => (draft === attempt.text ? "" : draft));
    }
  }, [post?.checking, post?.unavailable, post?.revision, received, reply]);
  function cancel() {
    inFlight.current = null;
    accept(null);
    wait(false);
    dismiss(true);
    warn("");
  }
  async function submit() {
    if (inFlight.current || !post || post.unavailable || dismissed || agent.pending) return;
    const text = agent.draft;
    const key = JSON.stringify([agent.mainId, post.id, post.revision, text]);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    const attempt = { id: retry.current.id, revision: post.revision, text };
    inFlight.current = attempt;
    wait(true);
    warn("");
    try {
      const answer = await agent.askPost(text, post.id, attempt.id);
      if (inFlight.current !== attempt || location.hash !== "#agent") return;
      const created_at = new Date().toISOString();
      accept({
        attempt,
        lines: [
          { mine: true, text, created_at, key: attempt.id },
          { text: answer, created_at, key: attempt.id + "-answer" },
        ],
      });
    } catch (e) {
      if (inFlight.current === attempt) {
        inFlight.current = null;
        wait(false);
        const denied = e.status === 403 || e.status === 404;
        warn(
          (denied ? "原帖已不可见，请返回核对" : e.status ? e.message : "未收到回复，请重试") + " · 已保留输入",
        );
        if (denied) window.dispatchEvent(new Event("inbox-invalidated"));
      }
    }
  }
  let thread = agent.thread;
  if (reply && !post?.unavailable && reply.revision === post?.revision) {
    thread = thread.slice();
    thread.splice(reply.position, 0, ...reply.lines);
  }
  return {
    ...agent,
    pending: agent.pending || sending,
    postQuote: post && !dismissed ? { post, cancel, submit, error, sending } : null,
    thread,
  };
}

export function PostQuote({ quote, input, disabled }) {
  const { post, cancel, error } = quote;
  return (
    <>
      <div className="feedback-quote" aria-label="引用广场原帖">
        <div>
          <strong>广场原帖{post.author && " · " + post.author}</strong>
          <span>{post.title}</span>
        </div>
        <button
          disabled={disabled}
          onClick={() => {
            cancel();
            input.current.focus();
          }}
        >
          移除引用
        </button>
      </div>
      {error && (
        <small className="work-error" role="alert">
          {error}
        </small>
      )}
    </>
  );
}
