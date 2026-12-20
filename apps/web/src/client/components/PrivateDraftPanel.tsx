import { DraftLine } from "./DraftLine.js";
import { LockKeyhole, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { platformApi } from "../api.js";
import type { ActorView, MessageView } from "../types.js";

interface Turn {
  id: string;
  body: string;
  request?: MessageView;
  reply?: MessageView;
}

interface Props {
  source: MessageView;
  title: string;
  messages: Readonly<Record<string, readonly MessageView[]>>;
  onClose: () => void;
  onOpen: (id: string) => void;
  onAdopt: (body: string) => void;
}

async function timed<T>(request: Promise<T>): Promise<T> {
  let timer = 0;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("连接超时，请重试")), 15000);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}

export function PrivateDraftPanel({ source, title, messages, onClose, onOpen, onAdopt }: Props) {
  const [agents, setAgents] = useState<ActorView[]>();
  const [bot, setBot] = useState("");
  const [dm, setDm] = useState("");
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<Turn>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const running = useRef(false);
  const alive = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const adopt = useRef(onAdopt);
  useLayoutEffect(() => { adopt.current = onAdopt; });
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError("");
    void timed(platformApi.draftAgents()).then(data => {
      if (cancelled) return;
      setAgents(data.agents);
      setBot(data.agents.find(a => a.actor_id === data.selected)?.actor_id ?? "");
    }).catch(() => { if (!cancelled) setError("加载助手失败"); });
    return () => { cancelled = true; };
  }, [reload]);

  const last = turns.at(-1);
  const pending = last?.request && last.reply?.streaming_state !== "final" &&
    last.reply?.streaming_state !== "error" ? last.request : undefined;
  const matches = (m: MessageView) => m.thread_id === dm && m.sender.actor_id === bot &&
    m.reply_to?.message_id === pending?.message_id && !m.is_retracted;
  const live = pending ? messages[dm]?.find(matches) : undefined;

  // The stream can arrive before the POST response. Correlate by the server ID, never by position.
  useEffect(() => {
    if (!pending || !last || retry) return;
    let cancelled = false;
    let timer = 0;
    const finish = (reply: MessageView) => {
      if (cancelled) return;
      setTurns(prev => prev.map(t => t.id === last.id ? { ...t, reply } : t));
      if (reply.streaming_state === "error") setError(reply.body);
    };
    if (live && live.streaming_state !== "streaming") {
      finish(live);
      return;
    }
    // Recover missed events after a disconnect, without posting another message.
    const poll = async () => {
      try {
        const page = await timed(platformApi.listMessages(dm, { afterSeq: pending.seq }));
        if (cancelled) return;
        const reply = page.messages.find(matches);
        if (reply && reply.streaming_state !== "streaming") return finish(reply);
        if (reply) finish(reply);
        if (!reply && Date.now() - Date.parse(pending.created_at) > 120000) {
          setError("未找到回复，请在完整私聊中核对。");
          setRetry(last);
          return;
        }
        timer = window.setTimeout(() => void poll(), 4000);
      } catch {
        if (!cancelled) {
          setError("连接中断，请重试");
          setRetry(last);
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 3000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [pending, live, dm, bot, retry]);

  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, live]);

  const reference = {
    source_thread_id: source.thread_id, source_updated_at: source.updated_at, bot_actor_id: bot,
  };

  async function run(action: () => Promise<void>) {
    if (running.current || !bot) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : "连接失败");
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function direct() {
    if (dm) return dm;
    const { thread } = await timed(platformApi.openMainAgent());
    if (thread.thread_kind !== "direct" || !thread.members.some(m => m.actor_id === bot)) {
      throw new Error("无法确认私聊对象");
    }
    if (alive.current) setDm(thread.thread_id);
    return thread.thread_id;
  }

  function send() {
    if (!retry && (pending || (!text.trim() && last && last.reply?.streaming_state !== "error"))) return;
    const failed = last?.reply?.streaming_state === "error";
    const turn = retry ?? {
      id: crypto.randomUUID(), body: text.trim() || (failed ? last.body : "请根据这条消息帮我起草一版。"),
    };
    const previous = turns.findLast(t => t.reply?.streaming_state === "final")?.reply;
    void run(async () => {
      setRetry(undefined);
      try {
        const id = await direct();
        if (!alive.current) return;
        const { message } = await timed(platformApi.sendMessage(id, {
          private_draft: reference, forwarded_message_id: source.message_id,
          body: turn.body, client_message_id: turn.id,
          ...(previous ? { reply_to_message_id: previous.message_id } : {}),
        }));
        if (!alive.current) return;
        if (!message) throw new Error("未收到起草消息，请核对后重试。");
        setTurns(prev => [...prev.filter(t => t.id !== turn.id), { ...turn, request: message }]);
        setText("");
      } catch (err) {
        if (alive.current) setRetry(turn);
        throw err;
      }
    });
  }

  return <section className="bc-private" aria-label="私下起草">
    <header>
      <strong>我的 Agent</strong><span><LockKeyhole size={13} />仅自己可见</span>
      <button disabled={!bot || busy} onClick={() => void run(async () => {
        const id = await direct();
        if (alive.current) onOpen(id);
      })}>完整私聊 ↗</button>
      <button aria-label="收起私密面板" onClick={onClose}><X size={16} /></button>
    </header>
    <blockquote><b>{source.sender.display_name} · {title}</b>{source.body}</blockquote>
    {agents && agents.length > 0 && !bot && <span>请先在新任务页的「主 Agent 设置」中指定主 Agent。</span>}
    {!agents && !error && <span>加载中…</span>}
    {agents?.length === 0 && <span>请先在通讯录中连接本人的云端或本机助手。</span>}
    <div ref={log} role="log">
      {turns.map(t => {
        const reply = (t === last ? live : undefined) ?? t.reply;
        return <article key={t.id}>
          <b>我</b> {t.body}
          {reply && <p><b>我的 Agent</b>{"\n"}{reply.body}</p>}
          {reply?.draft_activity && <DraftLine activity={reply.draft_activity} />}
          {reply?.streaming_state === "final" && !!reply.draft_count && (reply.draft_count === 2 ? [0, 1] : [0])
            .map(version => <button key={version} disabled={busy} onClick={() => void run(async () => {
            const result = await timed(platformApi.draftBody(dm, {
              ...reference, forwarded_message_id: source.message_id, reply_id: reply.message_id, version,
            }));
            if (alive.current) adopt.current(result.body);
          })}>{reply.draft_count === 2 ? `第${version + 1}版放入群草稿` : "放入群草稿"}</button>)}
        </article>;
      })}
    </div>
    {pending && !retry && !(live ?? last?.reply)?.draft_activity && <span role="status">生成中…</span>}
    {error && <div role="alert">{error} {!agents
      ? <button onClick={() => setReload(n => n + 1)}>重试</button>
      : (retry || last?.reply?.streaming_state === "error") && <button disabled={busy} onClick={send}>重试</button>}</div>}
    <footer>
      <textarea autoFocus aria-label="私密要求" placeholder="补充要求或修改意见…" value={text}
        readOnly={busy || Boolean(retry)} onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!e.repeat) send();
          }
        }} />
      <button className="bc-btn primary" disabled={!bot || busy || Boolean(pending || retry) || Boolean(last && !text.trim())}
        onClick={send}>{busy ? "处理中…" : "只发给 Agent"}</button>
    </footer>
  </section>;
}
