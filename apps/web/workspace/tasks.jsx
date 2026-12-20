import { useForward, artifactURL } from "./forward.jsx";
import { restartRequest } from "./search-time.jsx";
import { SaveSpecialist } from "./specialists.jsx";
import { ScheduleLink } from "./schedules.jsx";
import { draftVersions, firstRevisionPair, resolveArtifact } from "./draft-diff.js";
import { DraftCompare } from "./draft-compare.jsx";
import { useConversationTools } from "./message-actions.jsx";
import { useMessageFocus } from "./chat-history.jsx";
import { ReviewPermission } from "./task-review.jsx";
import { DraftLine } from "../src/client/components/DraftLine.tsx";
import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { AgentFace } from "./agent-face.jsx";
import { signIn, selectComposerFiles, validateUploadSizes, download } from "./task-api.js";

function Sheet({ title, close, children, locked, detail = false }) {
  const ref = useRef();
  useLayoutEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog
      className={detail ? "pal-dialog work-detail" : "pal-dialog work-sheet"}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="work-heading">
        <h2>{title}</h2>
        {!locked && (
          <button onClick={close} aria-label={detail ? "返回私聊" : "关闭"}>
            ×
          </button>
        )}
      </div>
      {children}
    </dialog>
  );
}

export function Account({ register, done, close, invite }) {
  const [create, toggle] = useState(register);
  const [error, warn] = useState("");
  const [busy, setBusy] = useState(false);
  async function authenticate(e) {
    e.preventDefault();
    if (busy) return;
    const { handle, password } = e.currentTarget.elements;
    setBusy(true);
    try {
      const actor = await signIn(create, handle.value.trim(), password.value);
      await done(actor, create);
    } catch (e) {
      warn(e.status === 409 ? "账号已存在，请登录" : e.status === 401 ? "账号或密码不正确" : e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet locked title={create ? "注册 BotCamp" : "登录 BotCamp"} close={() => !busy && close()}>
      <form onSubmit={authenticate}>
        {invite && create && <p>注册后将加入链接中的协作群，主 Agent 会随你一起加入。</p>}
        <label>
          账号
          <input
            autoFocus
            required
            name="handle"
            autoComplete="username"
            pattern="[a-z0-9_]{2,32}"
            placeholder="2–32 位小写字母、数字或下划线"
          />
        </label>
        <label>
          密码
          <input
            required
            type="password"
            name="password"
            minLength={6}
            maxLength={256}
            autoComplete={create ? "new-password" : "current-password"}
            placeholder="至少 6 位"
          />
        </label>
        {error && <small role="alert">{error}</small>}
        <div className="pal-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              toggle(!create);
              warn("");
            }}
          >
            {create ? "已有账号" : "注册账号"}
          </button>
          <button type="submit" disabled={busy}>
            {create ? "注册并继续" : "登录"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function Paperclip() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.9"
      fill="none"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="m20 11-9 9a6 6 0 0 1-8-9l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8" />
    </svg>
  );
}
function status(task) {
  return (
    { running: "进行中", delivered: "已交付", failed: "执行失败", approved: "已确认", queued: "排队中" }[
      task?.status
    ] ||
    task?.status_label_zh ||
    "等待回复"
  );
}
function Byline({ message }) {
  if (!message?.draft_activity || message.is_retracted) return null;
  return <DraftLine activity={message.draft_activity} />;
}

function FinalMark() {
  return (
    <span className="work-final">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="m3 8 3.3 3.3L13 4.6"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      已定稿
    </span>
  );
}

// 部分触屏浏览器把长按当作普通点击。优先保留原生选区，否则选中按下的那一句。
function DraftText({ revision, delivery, children }) {
  const touch = useRef(null);
  function selectSentence(e) {
    const down = touch.current;
    touch.current = null;
    if (!down || e.timeStamp - down.time < 500 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12)
      return;
    const selection = window.getSelection();
    if (!selection?.isCollapsed) return;
    const pos = document.caretPositionFromPoint?.(down.x, down.y);
    const range = pos ? null : document.caretRangeFromPoint?.(down.x, down.y);
    const node = pos?.offsetNode ?? range?.startContainer;
    if (node !== e.currentTarget.firstChild) return;
    const offset = pos?.offset ?? range.startOffset;
    const sentence = [...children.matchAll(/[^。！？\n]+[。！？]?/gu)].find(
      (m) => m.index <= offset && offset < m.index + m[0].length,
    );
    if (sentence) selection.setBaseAndExtent(node, sentence.index, node, sentence.index + sentence[0].length);
  }
  return (
    <p
      className="work-selectable"
      data-draft={revision}
      data-delivery={delivery}
      onPointerDown={(e) => {
        touch.current = e.pointerType === "touch" ? { time: e.timeStamp, x: e.clientX, y: e.clientY } : null;
      }}
      onPointerCancel={() => {
        touch.current = null;
      }}
      onClick={selectSentence}
    >
      {children}
    </p>
  );
}

// Reuse the room's lookup tables across renders and both copies of the log.
function taskRows(room) {
  const byId = new Map();
  const lastBot = new Map();
  for (const m of room.messages) {
    byId.set(m.message_id, m);
    if (m.sender.kind === "bot" && m.task_card && !m.draft_activity?.contributors.some((c) => c.role === "summary"))
      lastBot.set(m.task_card.task_id, m.message_id);
  }
  const data = { ...room, byId, lastBot };
  return room.messages.map((m) => ({ data, m, id: m.message_id, time: Date.parse(m.created_at) }));
}

function TaskMessage({ data, m, profile, refresh, reply, onCompare, actions, warn }) {
  const forward = useForward(false);
  function forwardButton(card, v, file) {
    const start = forward?.(card, v, file);
    return (
      start && (
        <button className="work-forward" onClick={start}>
          转发
        </button>
      )
    );
  }
  function compareButton(card, v, a) {
    if (!onCompare || card.source_project_dir || a.content_base64 != null) return null;
    return (
      <button className="compare-open" onClick={() => onCompare(card, v, a)}>
        改动对比
      </button>
    );
  }
  function draft(card, v, a) {
    const delivery = data.messages.find(
      (m) =>
        m.sender.kind === "bot" &&
        m.task_card?.task_id === card.task_id &&
        m.streaming_state === "final" &&
        !m.is_retracted &&
        !m.edited_at &&
        m.draft_activity?.revision === v.revision &&
        m.draft_activity.contributors.some((c) => c.role === "draft" || c.role === "revision"),
    );
    if (a.content_base64 != null) return null;
    if (v.artifacts.length !== 1 || card.source_project_dir || !a.content) return <p>{a.content}</p>;
    const legacy =
      data.thread.thread_kind === "group" &&
      data.messages.find(
        (item) => item.sender.kind === "bot" && item.task_card?.task_id === card.task_id && !item.is_retracted,
      );
    if (!delivery && !legacy) return <p>{a.content}</p>;
    const item = {
      id: delivery?.message_id || legacy.message_id,
      filename: a.filename,
      thread: data.thread.thread_id,
      by: data.thread.title + " · V" + v.revision,
      text: a.content,
      source: {
        task_id: card.task_id,
        revision: v.revision,
        artifact_id: a.artifact_id,
        expected_revision: card.revision,
      },
    };
    return (
      <>
        {reply.tools.message({
          ...item,
          forward: forward?.(card, v, a),
          children: (
            <DraftText revision={v.revision} delivery={item.id}>
              {a.content}
            </DraftText>
          ),
        })}
        <button className="work-continue" onClick={() => reply.use(item)}>
          继续修改
        </button>
      </>
    );
  }
  const mine = m.sender.kind === "human";
  const parent = data.byId.get(m.reply_to?.message_id);
  const request = !mine && parent?.sender.kind === "human" && parent;
  const origin = data.byId.get(m.review_target?.delivery_id ?? m.reply_to?.message_id);
  const original = mine && !m.body.startsWith("🔄 ") && origin?.draft_activity ? origin : undefined;
  const quoted = original?.task_card?.revision_history?.find(
    (v) => v.revision === original.draft_activity.revision,
  );
  const card = m.task_card;
  const finalRevision = card?.final_revision;
  const latest =
    card &&
    data.lastBot.get(card.task_id) === m.message_id &&
    (!m.draft_activity || m.draft_activity.revision === card.revision);
  const delivered = latest && m.streaming_state === "final" && !m.draft_activity?.progress;
  const version = (v) =>
    data.messages.find(
      (candidate) =>
        candidate.sender.kind === "bot" &&
        candidate.task_card?.task_id === card.task_id &&
        candidate.draft_activity?.revision === v.revision,
    );
  const body = mine
    ? m.body.replace(/^@[\w-]+ (\/task )?/, "").replace(/^🔄 .*?提出修订要求：/, "")
    : delivered && card.artifacts.length
      ? m.body.replace(/```artifact:[^\n]+\n[\s\S]*?```/g, "").trim()
      : m.body.replace(/```artifact:[^\n]+\n([\s\S]*?)```/g, "$1");
  return (
    <div data-message={m.message_id} className={mine ? "pal-line own" : "pal-line"}>
      {!mine && (
        <span className="pal-face">
          <AgentFace index={profile.face} />
        </span>
      )}
      <div className="pal-bubble">
        {quoted && (
          <button
            className="quoted-message"
            onClick={() => reply.locate(original.message_id)}
          >
            V{quoted.revision} · {m.review_target?.selection?.text || m.excerpt || quoted.artifacts[0].content}
          </button>
        )}
        {body && <p>{body}</p>}
        {request && (
          <ReviewPermission
            key={request.review_consent?.consent_id}
            consent={request.review_consent}
            recovery={request.recovery}
            refresh={refresh}
          />
        )}
        {m.attachments
          .filter((a) => a.upload_id)
          .map((a) => (
            <button
              className="work-download"
              key={a.upload_id}
              onClick={() => download(a).catch((e) => warn(e.message))}
            >
              <Paperclip />
              {a.filename || a.title} ↓
            </button>
          ))}
        {delivered &&
          card.artifacts.map((a) => (
            <section key={a.artifact_id} className="work-result" data-file={a.artifact_id}>
              <strong>
                {a.filename} · V{card.revision}
                {finalRevision && finalRevision === card.revision && <FinalMark />}
              </strong>
              <Source version={card.revision_history?.find((v) => v.revision === card.revision)} />
              {draft(card, card, a)}
              {forwardButton(card, card, a)}
              {compareButton(card, card, a)}
              {a.content && !a.content_base64 && !card.source_project_dir && (
                <SaveSpecialist
                  source={{
                    task_id: card.task_id,
                    artifact_id: a.artifact_id,
                    revision: card.revision,
                    text: a.content,
                    feedback: data.messages.filter((r) => r.sender.kind === "human").map((r) => r.body),
                  }}
                />
              )}
              <a href={artifactURL(a)} download={a.filename}>
                {a.content_base64 != null ? "下载附件" : "下载稿件"} ↓
              </a>
            </section>
          ))}
        {request?.review_consent?.status !== "pending" && <Byline message={m} />}
        {delivered &&
          card.revision_history
            ?.filter((v) => v.revision < card.revision)
            .map((v) => (
              <details
                key={v.revision}
                data-revision={v.revision}
                data-delivery={version(v)?.message_id}
                data-file={v.artifacts[0]?.artifact_id}
                onToggle={(e) => {
                  if (reply && e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest" });
                }}
              >
                <summary>
                  查看 V{v.revision}
                  {finalRevision && finalRevision === v.revision && <FinalMark />}
                </summary>
                <Source version={v} />
                {v.artifacts.map((a) => (
                  <div key={a.artifact_id} data-file={a.artifact_id}>
                    {(v.artifacts.length > 1 || a.content_base64 != null) && <strong>{a.filename}</strong>}
                    {draft(card, v, a)}
                    {forwardButton(card, v, a)}
                    {compareButton(card, v, a)}
                    {a.content_base64 != null && (
                      <a href={artifactURL(a)} download={a.filename}>
                        下载附件 ↓
                      </a>
                    )}
                  </div>
                ))}
                {v.byline ? <small className="work-credit">{v.byline}</small> : <Byline message={version(v)} />}
              </details>
            ))}
        {actions}
      </div>
    </div>
  );
}
function Source({ version }) {
  return version?.source_revision ? (
    <small className="work-credit">基于 V{version.source_revision} 修改</small>
  ) : null;
}

import { useAgentHistory } from "./use-agent-history.js";

function summary(room) {
  const draft = room.draft;
  const final = draft?.final_revision ?? room.finalRevision;
  if (draft?.revision > 1 || final)
    return draft.revision + " 个版本" + (final ? " · 第 " + final + " 版已定稿" : "");
  return draft?.artifacts[0]?.filename || room.messages.at(-1)?.body || status(room.task);
}

function Directory({ rooms, open, close, remote }) {
  const [all, expand] = useState(false);
  const box = useRef();
  useEffect(() => {
    function outside(e) {
      if (!box.current?.parentElement.contains(e.target)) close();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return (
    <div className="work-recent" ref={box}>
      {!rooms.length && <p>在私聊里说说想做的事，相关讨论会自动整理到这里。</p>}
      {rooms.slice(0, all ? rooms.length : 3).map((room) => (
        <button key={room.thread.thread_id} onClick={() => open(room.thread.thread_id)}>
          <strong>{room.thread.title}</strong>
          <small>{summary(room)}</small>
          <time>
            {new Date(room.thread.last_message_at).toLocaleString("zh-CN", {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        </button>
      ))}
      {!all && (rooms.length > 3 || remote.page?.has_more) && (
        <button className="work-all" onClick={() => {
          expand(true);
          if (remote.page?.has_more) remote.loadAll();
        }}>
          查看全部任务
        </button>
      )}
      {all && remote.expanding && <p role="status">正在读取全部任务…</p>}
    </div>
  );
}

function detailRoute(agent) {
  const [, section, id] = location.hash.split("/");
  return agent.origin?.threadId || agent.delivery || (section === "tasks" ? id : null);
}

// Entries keep their original room for execution, permission checks and draft lineage.
// Changing a directory association never changes the context passed to an assistant.
export function Tasks({ agent, children, onClose, route }) {
  const [selected, select] = useState(() => detailRoute(agent));
  const [editing, edit] = useState(null);
  const remote = useAgentHistory(agent, !!(detailRoute(agent) || agent.focusMessageId || selected || editing));
  const { actor, page } = remote;
  const rooms = page?.rooms || [];
  const moves = page?.moves || {};
  const [clarify, ask] = useState(null);
  const sending = useRef(false);
  const nearEnd = useRef(true);
  const [open, show] = useState(false);
  const [pair, compare] = useState(null);
  useLayoutEffect(() => {
    const next = firstRevisionPair(pair, rooms);
    if (next) compare(next);
  }, [pair, rooms]);
  const [error, warn] = useState("");
  const [files, attach] = useState([]);
  const [actions, setActions] = useState({});
  const [busy, setBusy] = useState(false);
  const input = useRef(),
    log = useRef(),
    detail = useRef(),
    picker = useRef();
  const savedTop = useRef(null);
  const [highlight, mark] = useState(null);
  const tasks = useMemo(() => rooms.flatMap(taskRows), [rooms]);
  const rows = useMemo(() => {
    const daily = agent.thread.map((m, i) => {
      const id = m.message_id || "chat-" + i;
      return { id, m, i, time: Date.parse(m.created_at) || i };
    });
    return daily.concat(tasks).sort((a, b) => a.time - b.time);
  }, [agent.thread, tasks]);
  // Only expand daily chat for a missing message moved into this task.
  // Opening a recent delivery must not start polling the entire daily history.
  useEffect(() => {
    if (!selected || remote.expanding || !agent.hasOlderChat || !page) return;
    const loaded = new Set(rows.map((r) => r.id));
    if (Object.entries(moves).some(([id, target]) => target === selected && !loaded.has(id)))
      agent.showChatPages(Infinity);
  }, [selected, remote.expanding, agent.hasOlderChat, page, rows, moves, agent.showChatPages]);
  const focus = useMessageFocus("latest", 0);
  const update = (patch) => setActions((prev) => ({ ...prev, ...patch }));
  const { quote } = actions;
  const quoteMissing = quote?.thread && !quote.invalid && !rooms.some((r) => {
    if (r.thread.thread_id !== quote.thread) return false;
    const delivery = r.messages.find((m) => m.message_id === quote.id && !m.is_retracted);
    const file = resolveArtifact(delivery?.task_card, { ...quote.source, thread_id: quote.thread });
    return typeof file?.content === "string" &&
      (quote.start == null ? file.content === quote.text : file.content.startsWith(quote.text, quote.start));
  });
  useEffect(() => {
    if (quoteMissing && page?.has_more) remote.loadAll();
  }, [quoteMissing, page?.has_more]);
  const room = !remote.expanding && rooms.find((r) => r.thread.thread_id === selected);
  const patchRoute = () => {
    if (detailRoute(agent)) location.replace("#agent");
  };
  const path = detailRoute(agent);
  useEffect(() => {
    select(path);
  }, [path]);
  const last = rows.at(-1)?.m;
  const assistant = last?.mine && agent.devices?.byMessage.get(last.message_id);
  const connection = assistant && agent.devices.runner.connections.find((c) => c.family === assistant.family);
  useLayoutEffect(() => {
    if (!open && !selected && !highlight && nearEnd.current)
      focus.end.current?.scrollIntoView({ block: "nearest" });
  }, [
    last?.body,
    last?.streaming_state,
    last?.task_card?.revision,
    last?.review_consent?.status,
    assistant?.state,
    connection?.state,
    agent.computer?.pair?.status,
  ]);
  useEffect(() => {
    ask(null);
  }, [agent.draft, quote, files]);
  useLayoutEffect(() => {
    if (!selected || !detail.current) return;
    const anchor = agent.origin?.artifactId;
    const rev = location.hash.split("/")[4];
    const el = anchor
      ? detail.current.querySelector('[data-file="' + CSS.escape(anchor) + '"]')
      : rev
        ? detail.current.querySelector('details[data-revision="' + CSS.escape(rev) + '"]')
        : null;
    const folded = el?.closest("details");
    if (folded) folded.open = true;
    if (el) el.scrollIntoView({ block: "center" });
    else detail.current.scrollTop = detail.current.scrollHeight;
  }, [selected, !!room]);
  function returnToChat() {
    show(false);
    select(null);
    edit(null);
    patchRoute();
  }
  function closeDetail() {
    if (agent.origin?.from === "search" || location.hash.includes("/search/")) return onClose();
    returnToChat();
  }
  function useDraft(item) {
    warn("");
    returnToChat();
    update({ quote: item });
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }
  const activeLog = selected ? detail : log;
  function locateDraft(id) {
    returnToChat();
    requestAnimationFrame(() => {
      const item = log.current?.querySelector('[data-draft][data-delivery="' + CSS.escape(id) + '"]');
      if (!item) return locate(id);
      const section = item.closest("details");
      if (section) section.open = true;
      mark(id);
      item.scrollIntoView({ block: "center" });
    });
  }
  function locate(id) {
    returnToChat();
    savedTop.current = null;
    mark(id);
    requestAnimationFrame(() => {
      const node = log.current?.querySelector('[data-message="' + CSS.escape(id) + '"]');
      node?.animate([{ backgroundColor: "#ffedbc" }, { backgroundColor: "transparent" }], 1500);
      node?.scrollIntoView({ block: "center" });
    });
  }
  const found = agent.focusMessageId && rows.some((r) => r.id === agent.focusMessageId);
  useEffect(() => {
    if (found) locate(agent.focusMessageId);
  }, [found, agent.focusMessageId]);
  const tools = useConversationTools(
    { ...actions, update, useDraft },
    input,
    { ...focus, locate, at: (id) => (id === highlight ? { "data-found": true } : {}) },
    null,
    true,
    activeLog,
  );
  useLayoutEffect(() => {
    const range = quote?.range;
    if (!range || !window.CSS?.highlights) return;
    CSS.highlights.set("work-quote", new Highlight(range));
    return () => CSS.highlights.delete("work-quote");
  }, [quote]);
  useLayoutEffect(() => {
    if (open || selected) {
      savedTop.current ??= log.current?.scrollTop;
    } else if (savedTop.current != null) {
      log.current.scrollTop = savedTop.current;
      savedTop.current = null;
    }
  }, [open, selected, rows.length]);
  function add(list) {
    warn("");
    const next = selectComposerFiles(list, files.length, warn);
    try {
      validateUploadSizes(next);
      attach([...files, ...next]);
    } catch (e) {
      warn(e.message);
    }
  }
  async function send(text, confirm) {
    if (quoteMissing || quote?.invalid || sending.current || busy) return;
    if (quote && files.length) return warn("引用稿件时请先移除附件。");
    warn("");
    mark(null);
    try {
      sending.current = true;
      if (actor) setBusy(true);
      if (!quote && !files.length && !confirm && restartRequest(text)) return agent.send(text);
      const result = await remote.send(text.trim(), quote, files, confirm);
      if (!result) return route(text);
      if (result.status === "clarify") {
        ask(result);
        return;
      }
      if (result.error) return warn(result.error);
      update({ quote: null });
      attach([]);
      agent.write((current) => (current === text ? "" : current));
      ask(null);
      nearEnd.current = true;
      focus.latest();
    } catch (e) {
      warn(e.message + " · 草稿已保留");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const props = {
    input,
    busy,
    send,
    quote: quoteMissing ? { invalid: true } : quote,
    attachment: (
      <>
        <input
          type="file"
          ref={picker}
          multiple
          hidden
          onChange={(e) => {
            add(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          className="work-attach"
          title="添加附件"
          aria-label="添加附件"
          disabled={busy || !!quote}
          onClick={() => picker.current.click()}
        >
          <Paperclip />
        </button>
      </>
    ),
    drop: (e) => {
      e.preventDefault();
      if (!busy && !quote) add(e.dataTransfer.files);
    },
    preview: (
      <>
        {quoteMissing ? (
          <div className="chat-citation">
            <span>引用稿件暂不可用，已保留输入。</span>
            <button aria-label="取消引用" onClick={() => update({ quote: null })}>×</button>
          </div>
        ) : tools.preview}
        {clarify && (
          <div className="work-confirm">
            <p>{clarify.body}</p>
            {rooms
              .filter((r) => clarify.candidates.includes(r.thread.thread_id))
              .map((r) => (
                <button
                  type="button"
                  key={r.thread.thread_id}
                  disabled={busy}
                  onClick={() => {
                    if (clarify.candidates.length > 1) return send(agent.draft, r.thread.thread_id);
                    ask(null);
                    select(r.thread.thread_id);
                  }}
                >
                  {r.thread.title} · {new Date(r.thread.last_message_at).toLocaleString("zh-CN")}
                  <small>
                    {r.messages.find((m) => m.sender.kind === "human")?.body.slice(0, 80)} · {summary(r)}
                  </small>
                </button>
              ))}
            <button type="button" onClick={() => ask(null)}>
              取消
            </button>
          </div>
        )}
        {!!files.length && (
          <div className="work-files">
            {files.map((file, i) => (
              <button
                type="button"
                key={i}
                disabled={busy}
                onClick={() => attach(files.filter((_, j) => i !== j))}
              >
                <Paperclip />
                {file.name} ×
              </button>
            ))}
          </div>
        )}
        {error && <small role="alert">{error}</small>}
      </>
    ),
  };
  async function change(row, id) {
    try {
      if (actor) await remote.move(row.id, id);
      edit(null);
    } catch (e) {
      edit(null);
      warn(e.message);
    }
  }
  const group = (row) => (Object.hasOwn(moves, row.id) ? moves[row.id] : row.data?.thread.thread_id);
  function render(row, plain, inDetail) {
    const { i, m, data, id } = row;
    const actions = (
      <div className="work-links">
        {inDetail && <button onClick={() => locate(id)}>定位原消息</button>}
        <button aria-label="纠正归类" title="纠正归类" onClick={() => edit(row)}>
          {inDetail ? "纠正归类" : "•••"}
        </button>
      </div>
    );
    if (!data) return plain(m, i, actions, id);
    function compareVersion(card, v, file) {
      const versions = draftVersions(card, file);
      const target = versions.find(
        (item) => item.revision === v.revision && item.artifacts[0].artifact_id === file.artifact_id,
      );
      if (!target) return warn("找不到对应的稿件版本，请重新打开任务。");
      compare({ versions, target, taskId: card.task_id });
    }
    return (
      <TaskMessage
        key={id}
        {...{ data, m, actions, warn }}
        profile={agent.profile}
        onCompare={compareVersion}
        refresh={remote.refresh}
        reply={{ tools, use: useDraft, locate: locateDraft }}
      />
    );
  }
  const hasDirectory = rooms.length > 0;
  const expanding = remote.expanding || agent.expandingChat;
  const bar = (
    <section className="work-bar">
      <div className="work-heading">
        {hasDirectory && (
          <button className="work-toggle" aria-expanded={open} onClick={() => show(!open)}>
            最近在做
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
              <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
        )}
        <ScheduleLink live={!!agent.account} confirmed={page?.has_confirmed_schedule} />
        {agent.account && (
          <button title="退出账号" onClick={remote.leave}>
            <span>@{actor.handle}</span> · 退出
          </button>
        )}
        {hasDirectory && open && (
          <Directory
            remote={remote}
            rooms={rooms}
            open={(id) => {
              select(id);
              show(false);
            }}
            close={() => show(false)}
          />
        )}
      </div>
      {remote.error && (
        <button className="work-error" onClick={remote.refresh}>
          {remote.error} · 重试
        </button>
      )}
    </section>
  );
  function timeline(plain, extra) {
    return (
      <>
        {tools.header}
        <div
          className="pal-log chat-body sample-log"
          role="log"
          aria-label="私聊记录"
          tabIndex={0}
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget;
            nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            tools.onScroll(e);
          }}
        >
          {(page?.has_more || agent.hasOlderChat) && (
            <button
              className="work-older"
              disabled={expanding}
              onClick={() => {
                nearEnd.current = false;
                if (page?.has_more) remote.loadMore();
                if (agent.hasOlderChat) agent.showChatPages((n) => n + 1);
              }}
            >
              {expanding ? "正在读取…" : "查看更早的记录"}
            </button>
          )}
          {rows.map((row) => render(row, plain, false))}
          {extra}
          <div ref={focus.end} />
        </div>
        {tools.status}
        {highlight && (
          <button
            className="latest-message"
            onClick={() => {
              mark(null);
              focus.end.current?.scrollIntoView();
            }}
          >
            回到最新 ↓
          </button>
        )}
        {selected && (
          <Sheet detail title={room?.thread.title || "原任务"} close={closeDetail}>
            <div
              className="pal-log chat-body sample-log"
              role="log"
              aria-label="任务记录"
              ref={detail}
              onScroll={tools.onScroll}
            >
              {room ? (
                rows.filter((row) => group(row) === selected).map((row) => render(row, plain, true))
              ) : (
                <p className="work-loading">{remote.error || (page && !remote.expanding ? "原稿已不可用或无权访问" : "正在查找原任务…")}</p>
              )}
            </div>
          </Sheet>
        )}
      </>
    );
  }
  return (
    <main
      aria-label="我的 Agent 私聊"
      className="pal-screen"
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.nativeEvent.isComposing &&
          !e.target.closest("dialog") &&
          !e.currentTarget.querySelector(".chat-tools")
        ) {
          if (open) show(false);
          else onClose();
        }
      }}
    >
      <div className="pal-window">
        {children(bar, props, timeline)}
        {editing && (
          <Sheet title="纠正归类" close={() => edit(null)}>
            <div className="work-options">
              <p>只调整这条消息在目录中的位置。原消息、版本和助手授权保持不变。</p>
              {rooms.map((r) => (
                <button
                  key={r.thread.thread_id}
                  disabled={group(editing) === r.thread.thread_id}
                  onClick={() => change(editing, r.thread.thread_id)}
                >
                  {r.thread.title}
                  <small>{summary(r)}</small>
                </button>
              ))}
              <button onClick={() => change(editing, null)}>仅保留在私聊</button>
            </div>
          </Sheet>
        )}

        {pair && <DraftCompare key={pair.target.artifacts[0].artifact_id} {...pair} close={() => compare(null)} />}
      </div>
    </main>
  );
}
