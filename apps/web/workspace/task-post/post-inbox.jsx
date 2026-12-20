import { useState } from "react";
import { request, useAuthorizedRead } from "../live-api.js";

const updateEvent = "square-drafts-changed";
const editorItem = (item) =>
  !item.quote
    ? item
    : {
        ...item,
        quote: {
          id: item.quote.task_id,
          artifact_id: item.quote.artifact_id,
          revision: item.quote.revision,
          content: item.quote.content,
        },
      };
const changed = () => window.dispatchEvent(new Event(updateEvent));
const title = (item) => (item.kind === "recruit" ? "寻找合作" : "分享进展");
const errorMessage = (e) => (e.status ? e.message : "网络中断，请稍后重试。");

// The handoff carries only an opaque selector. Fetch the draft again in the square.
let selectedId = null;
function open(id) {
  selectedId = id;
  location.hash = "discover/square";
  changed();
}
export function usePostInbox(actorId) {
  const [tick, refresh] = useState(0);
  const [reader] = useState(() => () => request("post-drafts"));
  const result = useAuthorizedRead(actorId ? reader : null, tick);
  return {
    items: actorId ? result?.data?.items.map(editorItem) || [] : [],
    enabled: result?.data?.enabled,
    error: result?.error,
    refresh: () => refresh((n) => n + 1),
  };
}

export function SuggestedPosts({ agent }) {
  const { items } = usePostInbox(agent.account?.actor?.actor_id);
  if (!items.length) return null;
  return (
    <div className="pal-line">
      <div className="pal-bubble square-suggestions">
        <strong>我整理了 {items.length} 条广场草稿</strong>
        <p>只有你能看到。逐条核对后再决定是否发布。</p>
        {items.slice(0, 3).map((item) => (
          <button key={item.id} onClick={() => open(item.id)}>
            <small>
              {title(item)} · {item.assistant}
            </small>
            <span>{item.body}</span>
            <b>去广场编辑 ›</b>
          </button>
        ))}
      </div>
    </div>
  );
}

export function RecentWork({ agent }) {
  const { enabled, error, refresh } = usePostInbox(agent.account.actor.actor_id);
  const [busy, lock] = useState(false);
  const [message, say] = useState("");
  async function run(kind, family) {
    lock(true);
    say("");
    try {
      await request("post-drafts", { kind, confirmed: true, ...(family ? { family } : {}) });
      say(
        kind === "revoke"
          ? "已撤销授权，未发布的草稿将隐藏。已开始的整理会请求停止。"
          : "已请求整理。助手回传后，有合适内容会在私聊里提醒你。",
      );
      refresh();
    } catch (e) {
      say(errorMessage(e));
    } finally {
      lock(false);
    }
  }
  return (
    <section className="square-review">
      <h3>整理近期工作</h3>
      <p>允许电脑上的助手一起回顾近期各项工作，在私聊里准备广场草稿。每条都需要你另行确认才会发布。</p>
      {agent.connected.map((label) => (
        <button
          key={label}
          disabled={busy || enabled == null}
          onClick={() => run("review", label === "Codex" ? "codex" : "claude")}
        >
          {enabled ? "再次整理" : "允许并整理"} · {label}
        </button>
      ))}
      {!agent.connected.length && <p>助手离线，连接后可整理。</p>}
      {enabled && (
        <button disabled={busy} onClick={() => run("revoke")}>
          撤销整理授权
        </button>
      )}
      {(message || error) && <p role="status">{message || error}</p>}
    </section>
  );
}

export function DraftList({ items, onChoose }) {
  return (
    <>
      {items.map((item) => (
        <button key={item.id} className="square-result" onClick={() => onChoose(item)}>
          <span>
            <strong>
              {title(item)} · {item.assistant}
            </strong>
            <span>{item.body}</span>
          </span>
          ›
        </button>
      ))}
      {!items.length && <p>没有待确认的草稿</p>}
    </>
  );
}

export function receiveSelection(items) {
  const item = items.find((row) => row.id === selectedId);
  if (item) selectedId = null;
  return item;
}

export function watchSelection(listener) {
  window.addEventListener(updateEvent, listener);
  return () => window.removeEventListener(updateEvent, listener);
}

export async function updateDraft(actorId, item, kind, data = {}) {
  const { id, version } = item;
  if (actorId) {
    const quote = data.quote;
    const payload = { kind, id, version, ...data };
    if (quote)
      payload.quote = {
        task_id: quote.id,
        artifact_id: quote.artifact_id,
        revision: quote.revision,
        content: quote.content,
      };
    const result = await request("post-drafts", payload);
    return result.item ? { item: editorItem(result.item) } : result;
  }
  throw Error("请先登录");
}
