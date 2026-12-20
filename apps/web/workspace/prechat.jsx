import { useEffect, useRef, useState } from "react";
import { request } from "./live-api.js";

const labels = {
  closed: "已结束",
  open: "预聊中",
  stalled: "条件未谈拢",
  limit: "已达 8 轮",
  expired_unanswered: "到期未回复",
  expired: "已到期",
  revoked: "授权已失效",
  review: "待本人决定",
  paused: "已暂停",
  unavailable: "已停止",
};
const stamp = (at) =>
  new Date(at).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

function Conversation({ chat: c, update, reload }) {
  const [mode, change] = useState("guide");
  const [draft, edit] = useState({ guide: "", say: "" });
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [retry, uncertain] = useState(null);
  const history = useRef(null);
  const follow = useRef(true);
  const guiding = mode === "guide";
  const active = c.state === "open";
  const canSay = active || (["stalled", "limit", "review"].includes(c.state) && Date.now() < c.expiresAt);
  useEffect(() => {
    const node = history.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [c.messages.length]);
  async function submit(op, previous, messageId) {
    if (busy) return;
    const input = previous || {
      kind: "prechat",
      op,
      confirmed: true,
      matchId: c.matchId,
      version: c.version,
      clientId: crypto.randomUUID(),
      ...(op === "retract" ? { messageId } : op === "handback" ? {} : { text: draft[op].trim() }),
    };
    lock(true);
    warn("");
    try {
      const { preChat } = await request("botrank", input);
      update(preChat);
      if (op === "say" || op === "guide") edit((d) => ({ ...d, [op]: "" }));
      uncertain(null);
      if (op === "say" || op === "guide")
        requestAnimationFrame(() => {
          if (history.current) history.current.scrollTop = history.current.scrollHeight;
        });
    } catch (e) {
      if (e instanceof TypeError || e.status >= 500 || e.status === 408) {
        uncertain(input);
        warn("暂时无法确认结果。请核对记录，重试会沿用这次发送编号。");
      } else {
        uncertain(null);
        warn(e.message);
      }
    } finally {
      lock(false);
      reload();
    }
  }
  return (
    <div className="pc-detail">
      <div className="pc-state">
        {active && (
          <span>
            {c.mineHuman ? "我正在接管" : "我的 Agent 代聊"} ·{" "}
            {c.peerHuman ? "对方本人已接管" : "对方 Agent 代聊"}
          </span>
        )}
        <span>{stamp(c.expiresAt)} 到期</span>
      </div>
      <ol
        className="pc-log"
        aria-label="完整预聊记录"
        ref={history}
        tabIndex={0}
        onScroll={({ currentTarget: node }) => {
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
        }}
      >
        {c.messages.map((msg, i) => (
          <li key={msg.messageId || i} data-message-id={msg.messageId} className={msg.mine ? "pc-own" : ""}>
            <small>
              {msg.mine ? "我" : c.alias}
              {msg.source === "agent" ? "的 Agent" : "本人"} · {stamp(msg.at)}
            </small>
            <div>{msg.text}</div>
            {msg.mine && msg.messageId && !msg.retracted && (
              <button
                className="pc-retract"
                disabled={busy || !!retry}
                onClick={() => submit("retract", null, msg.messageId)}
              >
                撤回
              </button>
            )}
          </li>
        ))}
      </ol>
      {!c.messages.length && active && <p>等待首条消息</p>}
      {active && c.messages.at(-1)?.mine && <p className="pc-wait">等待对方回复，Agent 不会自动追问。</p>}
      {c.report && (
        <div className="pc-report">
          <strong>给你的进展</strong>
          <p>{c.report}</p>
        </div>
      )}
      <div className="pc-tools">
        {c.guidance.length > 0 && (
          <details className="pc-notes">
            <summary>
              私下指导（{c.guidance.length}）<span> · 仅我可见</span>
            </summary>
            {c.guidance.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </details>
        )}
        {active && c.mineHuman && (
          <button className="pc-handback" disabled={busy || !!retry} onClick={() => submit("handback")}>
            交还给 Agent
          </button>
        )}
      </div>
      {canSay && !active && guiding && (
        <button className="pc-handback" onClick={() => change("say")}>
          直接发言
        </button>
      )}
      {canSay && (active || !guiding) && (
        <form
          className="pc-compose"
          onSubmit={(e) => {
            e.preventDefault();
            submit(mode);
          }}
        >
          {active && (
            <div className="recent-filters">
              <button type="button" aria-pressed={guiding} onClick={() => change("guide")}>
                私下指导
              </button>
              <button type="button" aria-pressed={!guiding} onClick={() => change("say")}>
                直接发言
              </button>
            </div>
          )}
          <label>
            {guiding
              ? "只给我的 Agent 看，不能扩大授权。"
              : active && !c.mineHuman
                ? "对方将看到原文。发送后你的 Agent 会暂停，原文会标明本人身份。"
                : "以本人身份直接发给对方。"}
            <textarea
              key={mode}
              rows={2}
              maxLength={1000}
              disabled={busy || !!retry}
              value={draft[mode]}
              placeholder={guiding ? "例如，先问档期，再核对范围" : "输入要发送的消息"}
              onChange={(e) => edit({ ...draft, [mode]: e.target.value })}
            />
          </label>
          <button className="tp-action" disabled={busy || !!retry || !draft[mode].trim()}>
            {guiding ? "仅告诉我的 Agent" : "本人发送"}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {retry && (
        <button className="pc-handback" disabled={busy} onClick={() => submit(retry.op, retry)}>
          核对并重试
        </button>
      )}
    </div>
  );
}

export function PreChats({ renderLegacy, renderExtra }) {
  const [items, set] = useState(null);
  const [error, warn] = useState("");
  const [serial, tick] = useState(0);
  const [selected, choose] = useState(location.hash.split("/")[2]);
  const reload = () => tick((x) => x + 1);
  useEffect(() => {
    let live = true,
      timer;
    async function read() {
      try {
        const { preChats } = await request("botrank", { kind: "prechat", op: "list" });
        if (live) {
          set((rows) =>
            preChats.map((item) => {
              const old = rows?.find((row) => row.matchId === item.matchId);
              return old && old.version > item.version ? old : item;
            }),
          );
          warn("");
        }
      } catch (e) {
        if (live) {
          set(null);
          warn(e.message);
        }
      } finally {
        if (live) timer = setTimeout(read, 2500);
      }
    }
    function invalidate() {
      live = false;
      clearTimeout(timer);
      set(null);
      if (!document.hidden && navigator.onLine) reload();
      else if (!navigator.onLine) warn("网络已断开，恢复后将重新读取。");
    }
    document.addEventListener("visibilitychange", invalidate);
    window.addEventListener("offline", invalidate);
    window.addEventListener("online", invalidate);
    if (!document.hidden && navigator.onLine) read();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", invalidate);
      window.removeEventListener("offline", invalidate);
      window.removeEventListener("online", invalidate);
    };
  }, [serial]);
  const legacy = items || error ? renderLegacy(new Set(items?.map((c) => c.matchId))) : null;
  return (
    <>
      {error && (
        <button role="alert" onClick={reload}>
          {error} · 重试
        </button>
      )}
      {items?.length > 0 && (
        <div className="pc-intro">
          <span>预聊需双方授权，合作由本人决定。</span>
          <a href="#me/intents">管理授权</a>
        </div>
      )}
      {items?.map((c) => {
        const expanded = selected === c.matchId;
        return (
          <article key={c.matchId} className="pc-item">
            <button
              className="pc-head"
              aria-expanded={expanded}
              onClick={() => choose(expanded ? null : c.matchId)}
            >
              <span>
                <strong>{c.alias}</strong>
                <small>{c.summary}</small>
              </span>
              <span>
                <b>
                  {c.state === "open" && c.mineHuman
                    ? "本人沟通中"
                    : c.state === "limit" && c.rounds < 8
                      ? "已达通信上限"
                      : labels[c.state]}
                </b>
                <small>
                  {c.rounds} / 8 轮 {expanded ? "⌃" : "⌄"}
                </small>
              </span>
            </button>
            {expanded && (
              <Conversation
                chat={c}
                reload={reload}
                update={(next) =>
                  set((rows) =>
                    rows?.map((row) =>
                      row.matchId === next.matchId && next.version >= row.version ? next : row,
                    ),
                  )
                }
              />
            )}
            {renderExtra(c, expanded)}
          </article>
        );
      })}
      {legacy}
      {!legacy && !items?.length && !error && (
        <p className="empty">
          {items ? "暂无沟通记录 · 双方授权后可在这里查看预聊" : "正在读取…"}{" "}
          {items && <a href="#me/intents">我的意图</a>}
        </p>
      )}
    </>
  );
}
