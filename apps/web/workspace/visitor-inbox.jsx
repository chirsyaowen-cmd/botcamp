import { useLayoutEffect, useRef, useState } from "react";
import { Sheet } from "./identity/Portfolio.jsx";
import { useAuthorizedRead } from "./live-api.js";

const subject = (thread) => (thread.work_title ? "《" + thread.work_title + "》" : "个人主页");
const size = 10;

function Transcript({ thread, turns, total, start, turnPage }) {
  const log = useRef(null);
  useLayoutEffect(() => {
    log.current.focus({ preventScroll: true });
    log.current.closest("dialog").scrollTop = 0;
  }, [start]);
  return (
    <section className="pv-chat visitor-log" aria-label="问答记录" ref={log} tabIndex={-1}>
      <strong>
        {thread.visitor_name}
        {thread.visitor_handle && " @" + thread.visitor_handle} 与 {thread.agent_name} · {subject(thread)}
      </strong>
      <small>仅供回看，查看记录不会回复访客。</small>
      {turns.map((turn) => (
        <div key={turn.seq}>
          <div className="pv-message">
            <small>访客 · {thread.visitor_name}</small>
            {turn.question}
          </div>
          {turn.answer ? (
            <div className="pv-message pv-mine">
              <small>Agent · {thread.agent_name}</small>
              {turn.answer}
            </div>
          ) : (
            <small>Agent 尚未回复</small>
          )}
        </div>
      ))}
      {total > size && (
        <div className="pv-actions">
          <button disabled={!start} onClick={() => turnPage(start - size)}>
            上一页
          </button>
          <small>
            第 {start / size + 1} 页，共 {Math.ceil(total / size)} 页
          </small>
          <button disabled={start + size >= total} onClick={() => turnPage(start + size)}>
            下一页
          </button>
        </div>
      )}
    </section>
  );
}

function History({ close }) {
  // Keep only the requested page in state. A new selection, a failed check
  // or a lost connection must clear all previously visible names and turns.
  const [query, read] = useState({ action: "inbox" });
  const remote = useAuthorizedRead("visitor-questions", query);
  const data = remote?.data;
  const { id, offset } = query;
  const select = (id, offset = 0) => read({ action: "read", id, offset });
  return (
    <Sheet title={id ? "访客问答" : "访客提问"} close={close}>
      {id && (
        <div className="pv-actions">
          <button onClick={() => read({ action: "inbox" })}>返回列表</button>
        </div>
      )}
      {!remote ? (
        <p role="status">正在读取…</p>
      ) : !data || (id && data.thread?.id !== id) ? (
        <p role="status">{remote?.error || "这段问答已不可用。"}</p>
      ) : id ? (
        <Transcript {...data} start={offset} turnPage={(next) => select(id, next)} />
      ) : data.threads.length ? (
        data.threads.map((thread) => (
          <button className="id-entry visitor-thread" key={thread.id} onClick={() => select(thread.id)}>
            <span>
              {thread.visitor_name} 问 {thread.agent_name}
              <small>
                {thread.visitor_handle && "@" + thread.visitor_handle + " · "}
                {thread.owner_name}的 Agent · {subject(thread)}
              </small>
            </span>
            ›
          </button>
        ))
      ) : (
        <p role="status">暂无访客提问。</p>
      )}
    </Sheet>
  );
}

export function VisitorInbox() {
  const [open, show] = useState(false);
  return (
    <>
      <button
        className="id-entry visitor-inbox"
        aria-label="访客提问"
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        <span>
          访客提问<small>看看访客和我的 Agent 聊了什么</small>
        </span>
        ›
      </button>
      {open && <History close={() => show(false)} />}
    </>
  );
}
