import { useLayoutEffect, useRef, useState } from "react";
import { request, useAuthorizedRead } from "./live-api.js";

// Only a pending delivery gets a retry key. Reopening a sheet after a
// disconnect can reuse it without keeping any draft or transcript in storage.
const pending = new Map();
async function deliveryKey(target, question) {
  const bytes = new TextEncoder().encode(target + "\n" + question);
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).join(".");
  const key = "visitor.send." + fingerprint;
  const now = Date.now();
  let receipt = pending.get(key);
  try {
    receipt = JSON.parse(sessionStorage.getItem(key)) || receipt;
  } catch {
    /* Storage can be unavailable in a private tab. */
  }
  if (!receipt?.id || receipt.expires < now) {
    receipt = { id: crypto.randomUUID(), expires: now + 24 * 60 * 60 * 1000 };
    pending.set(key, receipt);
    try {
      sessionStorage.setItem(key, JSON.stringify(receipt));
    } catch {
      /* Storage can be unavailable in a private tab. */
    }
  }
  return {
    client_message_id: receipt.id,
    clear() {
      pending.delete(key);
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
    },
  };
}

export function VisitorQuestion({ target, work = false }) {
  const [opened, toggle] = useState(null);
  if (!target)
    return (
      <p className="pf-hint">
        {work ? "没有可用的 Agent 署名，暂时无法就这件作品提问。" : "这位 Agent 暂时无法回答问题。"}
      </p>
    );
  const byline = target.agent_name + " · " + target.owner_name + "的 Agent";
  const key = JSON.stringify([target.target_id, byline, target.work_id]);
  return (
    <div className="ask-byline">
      {work && <strong>{byline}</strong>}
      <button type="button" className="id-secondary" onClick={() => toggle(key)}>
        问问{target.agent_name}
      </button>
      {opened === key && <QuestionSheet key={key} {...{ target, byline }} close={() => toggle(null)} />}
    </div>
  );
}

function QuestionSheet({ target, byline, close }) {
  const dialog = useRef(null);
  const log = useRef(null);
  const [draft, write] = useState("");
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const { owner_id, agent_id, work_id, target_id } = target;
  const address = { owner_id, agent_id, work_id, target_id };
  const [query, select] = useState({ action: "history", ...address });
  const remote = useAuthorizedRead("visitor-questions", query);
  const data = remote?.data;
  const turns = data?.turns || [];
  const offset = turns[0]?.seq - 1;
  useLayoutEffect(() => {
    dialog.current.showModal();
  }, []);
  useLayoutEffect(() => {
    log.current.scrollTop = query.action === "history" ? log.current.scrollHeight : 0;
  }, [query, turns.at(-1)?.seq]);
  async function send(e) {
    e.preventDefault();
    const question = draft.trim();
    if (!question || busy) return;
    if (!data) return;
    lock(true);
    warn("");
    try {
      const receipt = await deliveryKey(target_id, question);
      if (!dialog.current?.open) return;
      await request("visitor-questions", {
        action: "send",
        ...address,
        question,
        client_message_id: receipt.client_message_id,
      });
      receipt.clear();
      write("");
      select({ action: "history", ...address });
    } catch (e) {
      warn(e.status ? e.message : "没收到发送结果，请重试。同一条问题不会重复投递。");
      if (e.status === 403) select({ action: "history", ...address });
    } finally {
      lock(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="tp-dialog id-modal id-chat"
      aria-label={byline}
      onClose={(e) => {
        e.stopPropagation();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close();
      }}
    >
      <div className="id-modal-body">
        <div className="tp-dialog-head">
          <h3>{byline}</h3>
          <button aria-label="关闭" onClick={() => dialog.current.close()}>
            ×
          </button>
        </div>
        {target.work_title && <p className="ask-work">关于《{target.work_title}》</p>}
        {data?.total > 10 && (
          <div className="pv-actions">
            <button
              disabled={!offset}
              onClick={() => select({ action: "read", id: data.thread.id, offset: Math.max(0, offset - 10) })}
            >
              更早的问答
            </button>
            <button
              disabled={turns.at(-1)?.seq === data.total}
              onClick={() => select({ action: "history", ...address })}
            >
              最新问答
            </button>
          </div>
        )}
        <div ref={log} role="log" aria-label={"和" + target.agent_name + "的对话"}>
          {turns.map(({ seq, question, answer }) => (
            <div key={seq}>
              <div className="bubble mine">{question}</div>
              <div className="bubble">
                <b>{target.agent_name}</b>
                {answer}
              </div>
            </div>
          ))}
        </div>
        <form onSubmit={send}>
          <label>
            想问的问题
            <textarea
              value={draft}
              disabled={busy}
              maxLength={2000}
              placeholder={"向" + target.agent_name + "提问"}
              onChange={(e) => {
                write(e.target.value);
                warn("");
              }}
            />
          </label>
          <p className="ask-privacy">
            你和{target.agent_name}的对话，{target.owner_name}本人也能查看。
          </p>
          {!data && <p role="status">{remote?.error || "正在核对提问权限…"}</p>}
          {error && <p role="alert">{error}</p>}
          <button className="tp-action" disabled={!draft.trim() || busy || !data}>
            {busy ? "正在发送…" : error ? "重试" : "发送"}
          </button>
        </form>
      </div>
    </dialog>
  );
}
