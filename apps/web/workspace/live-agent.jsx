import { RecentWork } from "./task-post/post-inbox.jsx";
import { previousSearch, restartRequest } from "./search-time.jsx";
import { isSchedule } from "./schedules.jsx";
import { PrivateMemories } from "./preferences.jsx";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { request, useAuthorizedRead } from "./live-api.js";
import { useMessageMemory } from "./live-message-memory.jsx";
import { historyFor } from "./live-social.jsx";
import { ReviewPermission } from "./task-review.jsx";
import { EditProfile } from "./agent.jsx";
import { AgentFace } from "./agent-face.jsx";
import { Pairing, ComputerManager, familyNames, readPair, useComputer } from "./live-computer.jsx";

const builtin = "act_bot_doc_writer";
export function useLiveAgent(account, leave, s, portfolio, inChat, matching) {
  const [discussing, discuss] = useState(false);
  const visible = inChat || discussing;
  const [notices, setNotices] = useState();
  useEffect(() => {
    let active = true;
    request("im/notice-settings", {
      initialize: true,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
      .then((data) => {
        if (active) setNotices(data);
      })
      .catch((e) => {
        if (active) s.warn(e.message);
      });
    return () => {
      active = false;
    };
  }, [s.me]);
  const [draft, write] = useState("");
  const [dailyPage, setDailyPage] = useState(null);
  const [chatPages, showChatPages] = useState(1);
  // A search hit or a private draft can refer to a much older daily message.
  const deepLink = location.hash.startsWith("#agent/message/");
  const pages = discussing || deepLink ? Infinity : chatPages;
  const thread = dailyPage?.rows || [];
  const [privateTurns, showTurns] = useState([]);
  useEffect(() => {
    showTurns([]);
  }, [inChat, s.main?.actor_id]);

  const [failed, offline] = useState(false);
  const [pending, wait] = useState(false);
  const [devices, configure] = useState(null);
  const managing = location.hash === "#me/agent";
  const [refresh, tick] = useState(0);
  const retry = useRef();
  const room = useRef(null);
  const current = s.main?.actor_id;
  const [lookup, remember] = useState(null);
  const initialAnswer = useRef(null);
  const lookupTime = useRef(null);
  const active = visible && lookup && lookup.main_id === current;
  const answer = useAuthorizedRead(
    active ? "im/main-agent/turn?lookup_only=1" : null,
    lookup,
    0,
    initialAnswer,
  );
  // Keep preference turns out of persisted transcripts, preserving their
  // position relative to IM messages while this private chat is open.
  const history = privateTurns.length ? [...thread] : thread;
  const restored = new Set();
  for (const turn of privateTurns.slice().reverse()) {
    if (turn.main === current) {
      const receipt = turn.feedback?.feedbackReceipt;
      if (receipt?.active === false) restored.add(receipt.id);
      history.splice(
        turn.position,
        0,
        { mine: true, text: turn.input, created_at: turn.created_at, key: turn.clientId + "-input" },
        {
          text: turn.body,
          created_at: turn.created_at,
          preference: turn.specialists || turn.feedback || turn.introduction ? null : turn,
          specialists: turn.specialists,
          key: turn.clientId,
          feedbackId: receipt?.active && !restored.has(receipt.id) ? receipt.id : undefined,
          ...(turn.feedback?.feedbackRules ? { links: [["管理推荐反馈", "#discover"]] } : {}),
        },
      );
    }
  }
  const displayed =
    active && answer
      ? [
          ...history,
          { mine: true, text: lookup.body, created_at: lookupTime.current },
          {
            created_at: lookupTime.current,
            text: answer.data?.body || "暂时无法查询，请重试。",
            results: answer.data?.artifact_search,
          },
        ]
      : history;
  const { data, save } = portfolio;
  const reload = () => tick((n) => n + 1);
  const computer = useComputer(account.actor.actor_id, devices, reload);
  const pairId = computer.intent?.pair_id;
  // Refresh private source permissions before showing cached history again.
  useEffect(() => {
    const reset = () => {
      setDailyPage(null);
      tick((n) => n + 1);
    };
    if (!visible) {
      setDailyPage(null);
      showChatPages(1);
    }
    window.addEventListener("focus", reset);
    window.addEventListener("online", reset);
    window.addEventListener("offline", reset);
    window.addEventListener("inbox-invalidated", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      window.removeEventListener("focus", reset);
      window.removeEventListener("online", reset);
      window.removeEventListener("offline", reset);
      window.removeEventListener("inbox-invalidated", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [visible]);
  useEffect(() => {
    let active = true,
      timer;
    const controller = new AbortController();
    const get = (path) => request(path, undefined, "GET", controller.signal);
    async function sync() {
      if (document.hidden || navigator.onLine === false) return;
      try {
        const [runner, review, agents, { requests }, pair] = await Promise.all([
          get("runner/status"),
          get("im/project-reviews"),
          get("im/draft-agent"),
          get("im/assistant-requests"),
          readPair(pairId),
        ]);
        if (!active) return;
        configure({
          runner,
          ...review,
          ...agents,
          requests,
          pair,
          byMessage: new Map(requests.map((q) => [q.message_id, q])),
        });
        offline(false);
        if (!current || current !== review.main?.actor_id) {
          room.current = null;
          setDailyPage(null);
          return;
        }
        if (document.hidden || !visible) return;
        if (room.current?.peer_actor.actor_id !== current) {
          const { thread } = await request("im/main-agent", {}, "POST", controller.signal);
          if (!active || thread.peer_actor.actor_id !== current) return;
          room.current = thread;
        }
        const { rows, hasOlder } = await historyFor(room.current.thread_id, controller.signal, pages);
        if (active)
          setDailyPage({
            hasOlder,
            pages,
            rows: rows
              .filter((m) => m.message_kind !== "system")
              .map((m) => {
                const link =
                  m.sender.actor_id === current && m.body.match(/\n\[定时任务:(sched_[\w-]+):(run_[\w-]+)\]$/);
                return {
                  ...m,
                  mine: m.sender.actor_id === s.me,
                  text: link ? m.body.slice(0, link.index) : m.body,
                  ...(link ? { links: [["查看本期结果", "#agent/schedules/" + link[1] + "/" + link[2]]] } : {}),
                };
              }),
          });
      } catch (e) {
        if (active) {
          setDailyPage(null);
          configure(null);
          offline(true);
          s.warn(e.message);
        }
      } finally {
        if (active) timer = setTimeout(sync, pairId ? 1200 : visible || managing ? 2200 : 10000);
      }
    }
    sync();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [visible, managing, current, refresh, pairId, pages]);
  // Clear the previous account before the composer accepts the first keystroke.
  useLayoutEffect(() => {
    setDailyPage(null);
    showChatPages(1);
    write("");
    remember(null);
    retry.current = null;
  }, [current]);
  const connected =
    devices?.runner.connections.filter((c) => c.state === "available").map((c) => familyNames[c.family]) || [];
  function receive(response, text, clientId) {
    const created_at = new Date().toISOString();
    const feedback = response.recommendationFeedback;
    if (feedback) matching.reload();
    if (response.introduction) {
      matching.intro.reload();
      matching.privacy.reload();
    }
    if (response.specialists || response.introduction || feedback) {
      showTurns((rows) => [
        ...rows,
        {
          input: text,
          body: response.body,
          feedback,
          specialists: response.specialists,
          introduction: response.introduction,
          main: current,
          clientId,
          created_at,
          position: thread.length,
        },
      ]);
    }
    if (response.preference) {
      const turn = {
        ...response.preference,
        input: response.preference.status === "blocked" ? "已隐藏敏感内容" : text,
        main: current,
        clientId,
        created_at,
        position: thread.length,
      };
      showTurns((rows) => [...rows, turn]);
    }
    const turn = response.artifact_search
      ? { main_id: current, client_message_id: clientId, body: text }
      : null;
    lookupTime.current = created_at;
    initialAnswer.current = turn ? { body: turn, data: response } : null;
    remember(turn);
  }
  async function askPost(body, post_id, client_message_id) {
    const answer = await request("im/main-agent/turn", { main_id: current, client_message_id, body, post_id });
    if (answer.status !== "final" || answer.post_id !== post_id || !answer.body)
      throw Error("未能核对原帖，请重试");
    return answer.body;
  }
  async function send(text, source, noticeId, recommendationId) {
    if (pending || !current) return false;
    if (!recommendationId && !source && !noticeId && isSchedule(text)) {
      location.hash = "agent/schedules/new";
      return true;
    }
    wait(true);
    try {
      if (!recommendationId && !source && !noticeId && restartRequest(text)) {
        const { ended } = await request("botrank", { kind: "searchHistory" });
        const previous = previousSearch(
          text,
          ended.filter((i) => !i.personalBound),
        );
        if (!previous) {
          s.warn("请从已结束的需求中选择要再次寻找的那一条。");
          location.hash = "me/intents";
        } else {
          location.hash =
            "me/intents?restart=" + encodeURIComponent(previous.intentId) + "&request=" + crypto.randomUUID();
        }
        write("");
        return true;
      }
      const { thread: dm } = await request("im/main-agent", {});
      if (dm.peer_actor.actor_id !== current) throw Error("主 Agent 已变化，请重试");
      const key = JSON.stringify([current, text, source, noticeId, recommendationId]);
      if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
      const extra = recommendationId
        ? { recommendation_id: recommendationId }
        : source
          ? {
              private_draft: {
                source_thread_id: source.room,
                source_updated_at: source.updated,
                bot_actor_id: current,
              },
              forwarded_message_id: source.id,
              reply_to_message_id: source.previous,
            }
          : noticeId
            ? { reply_to_message_id: noticeId }
            : {};
      const response = await request("im/threads/" + dm.thread_id + "/messages", {
        main_agent: true,
        body: text,
        client_message_id: retry.current.id,
        ...extra,
      });
      if (!source) receive(response, text, retry.current.id);
      if (recommendationId && !response.recommendationFeedback?.clarification) matching.feedback.cancelQuote();
      retry.current = null;
      if (!source && !noticeId) write("");
      reload();
      return true;
    } catch (e) {
      s.warn(e.message);
      return false;
    } finally {
      wait(false);
    }
  }
  async function search(link, op, timing) {
    try {
      return await request("botrank", {
        kind: "search",
        op,
        intentId: link.intent_id,
        revision: link.revision,
        confirmed: true,
        ...(op === "time" ? { expiresAt: timing.expires_at } : {}),
        ...(op === "found" ? { matchId: link.match_id } : {}),
      });
    } finally {
      reload();
      matching.reload();
      matching.privacy.reload();
      matching.intro.reload();
    }
  }
  async function act(item, decision, fields, privacy, grant, timing, introduction) {
    try {
      await request(
        "botrank",
        decision === "stop"
          ? {
              kind: "prechatGrant",
              intentId: item.intentId,
              version: item.grantVersion,
              autonomy: "none",
              confirmed: true,
            }
          : decision === "pause"
            ? { kind: "pause", intentId: item.intentId, revision: item.revision, confirmed: true }
            : {
                kind: "suggestion",
                id: item.id,
                decision,
                fields,
                privacy,
                ...grant,
                introduction,
                confirmed: true,
                longTerm: timing?.long_term,
                expiresAt: timing?.expires_at,
              },
      );
    } finally {
      reload();
      if (decision !== "dismiss") {
        matching.reload();
        matching.privacy.reload();
        matching.intro.reload();
      }
    }
  }
  const daily = s.daily;
  const last = thread.at(-1);
  function markRead() {
    if (daily?.unread_count && last?.thread_id === daily.thread_id && document.visibilityState === "visible") {
      request("im/threads/" + daily.thread_id + "/read", { last_read_seq: last.seq })
        .then(s.reload)
        .catch((e) => s.warn(e.message));
    }
  }
  const memory = {
    update(turn, patch) {
      showTurns((rows) => rows.map((row) => (row.clientId === turn.clientId ? { ...row, ...patch } : row)));
    },
    change: (body) => request("personal-agent", body),
    async confirm({ main, input, clientId, revision }) {
      const view = await request("personal-agent", {
        kind: "confirm-preference",
        main,
        input,
        clientId,
        revision,
        confirmed: true,
      });
      return view.preference;
    },
  };
  return {
    account,
    receive,
    askPost,
    mainId: current,
    feedback: matching.feedback,
    sendFeedback: (text) => send(text, null, null, matching.feedback.quote.recommendationId),
    restoreFeedback: matching.feedback.onRestore,
    privacy: matching.privacy,
    intro: matching.intro,
    leave,
    act,
    search,
    discuss,
    memory,
    notices,
    setNotices,
    replyNotice: (text, id) => send(text, null, id),
    thread: displayed,
    hasOlderChat: dailyPage?.hasOlder,
    expandingChat: dailyPage?.hasOlder && dailyPage.pages !== pages,
    showChatPages,
    lastMessageId: last?.message_id,
    draft,
    write,
    send,
    pending,
    connected,
    devices,
    computer,
    reload,
    unavailable: !current || failed,
    unread: (daily?.unread_count || 0) + matching.intro.requests.length,
    markRead,
    resumeAt: useRef(null),
    continueFrom: useRef(null),
    profile: { name: data.name || "我的 Agent", face: data.face || 0 },
    changeProfile: save,
    status: failed ? "连接中断" : pending ? "正在发送" : s.main?.display_name || "检查连接中",
    askPrivate: (source, text) => send(text, source),
    warn: s.warn,
    refresh: () => {
      s.reload();
      reload();
    },
  };
}

export function Computer({ agent }) {
  const { devices: d } = agent;
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [scope, choose] = useState(null);
  async function call(path, data) {
    lock(true);
    warn("");
    try {
      const result = await request(path, data);
      if (path === "im/draft-agent") window.dispatchEvent(new Event("portfolio-changed"));
      agent.refresh();
      return result;
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  if (!d)
    return (
      <>
        <p className="pf-hint">正在检查电脑连接…</p>
        <Pairing computer={agent.computer} />
      </>
    );
  // The existing whole-history review is separately authorized and chooses a
  // runtime on the active computer. Detection here grants no project access.
  const reviewTools = Object.keys(familyNames)
    .filter((family) =>
      d.runner.assistant_devices.some(
        (device) => device.device_id === d.runner.device_id && device.states[family] === "available",
      ),
    )
    .map((family) => familyNames[family]);
  const options = [{ actor_id: builtin, display_name: "BotCamp" }, ...d.agents];
  return (
    <>
      <div className="account-list">
        <label className="account-row">
          <strong>主 Agent</strong>
          <select
            disabled={busy}
            value={d.main?.actor_id || ""}
            onChange={(e) => call("im/draft-agent", { bot_actor_id: e.target.value })}
          >
            {options.map((bot) => (
              <option key={bot.actor_id} value={bot.actor_id}>
                {bot.display_name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="pf-form">
        <p>切换主 Agent 会撤销原有的项目读取授权，并终止尚未完成的助手读取。</p>
        <ComputerManager agent={agent} choose={choose} />
        <RecentWork agent={{ ...agent, connected: reviewTools }} />
        {scope &&
          d.runner.connections.some(
            (c) => c.connection_id === scope.connection_id && c.state === "available",
          ) && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                if (
                  await call("im/project-reviews", {
                    action: "grant",
                    bot_id: scope.bot_id,
                    main_id: d.main.actor_id,
                    device_id: scope.device_id,
                    directory: form.get("directory"),
                    expires_at: new Date(form.get("until")).toISOString(),
                  })
                )
                  choose(null);
              }}
            >
              <p>设置只读范围仅用于单项任务复核，每次复核仍需单独确认。</p>
              <label>
                {scope.display_name} · 项目路径
                <input name="directory" required />
              </label>
              <label>
                有效期至
                <input type="datetime-local" name="until" required />
              </label>
              <button disabled={busy}>保存范围</button>
              <button type="button" onClick={() => choose(null)}>
                取消
              </button>
            </form>
          )}
        {d.scopes.map((r) => (
          <div key={r.grant_id} className="pf-end">
            {r.directory}
            <button
              disabled={busy}
              onClick={() => call("im/project-reviews", { action: "revoke", grant_id: r.grant_id })}
            >
              撤销范围
            </button>
          </div>
        ))}
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  );
}
export function AgentPreferences({ agent, portfolio }) {
  const engine = portfolio.data.question_engine;
  return (
    <>
      <div className="account-list">
        <EditProfile agent={agent}>
          <span className="pf-agent-face">
            <AgentFace index={agent.profile.face} />
          </span>
          <strong>{agent.profile.name}</strong>
          <small>修改名字和头像 ›</small>
        </EditProfile>
      </div>
      <PrivateMemories memory={agent.memory} />
      <Computer agent={agent} />
      {engine && (engine.granted || engine.engine !== "builtin") && (
        <div className="pf-form">
          <h2>访客提问</h2>
          <p>{engine.label}。只向模型发送问题类别和选项编号，答复限于公开资料。使用云模型可能产生费用。</p>
          <button
            disabled={!engine.granted && !engine.available}
            onClick={() => portfolio.save({ question_grant: engine.granted ? "" : engine.id })}
          >
            {engine.granted ? "撤销访客提问授权" : "允许当前助手回答访客"}
          </button>
        </div>
      )}
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          portfolio.save({ experience: e.currentTarget.elements.description.value });
        }}
      >
        <label>
          Agent 介绍
          <textarea name="description" maxLength={220} defaultValue={portfolio.data.experience} />
        </label>
        <button>确认更新</button>
      </form>
    </>
  );
}

export function PrivatePanel({ agent, source, close, place, hasDraft }) {
  const [text, write] = useState("");
  const [take, choose] = useState(null);
  const [busy, lock] = useState(false);
  const memory = useMessageMemory(source);
  const transferId = useRef(0);
  useLayoutEffect(() => () => {
    // A late receipt must never overwrite a group draft after this panel closes.
    transferId.current++;
  }, []);
  const log = useRef();
  const field = useRef();
  useEffect(() => {
    agent.discuss(true);
    return () => agent.discuss(false);
  }, [agent.discuss]);
  useEffect(() => {
    log.current.scrollTop = log.current.scrollHeight;
  }, [memory.review, memory.item, memory.notice]);
  const inputs = agent.thread.filter((m) => m.mine && m.forwarded_message?.message_id === source.id);
  const replies = agent.thread.filter(
    (m) =>
      m.message_id?.startsWith("msg_draft_") && inputs.some((i) => i.message_id === m.reply_to?.message_id),
  );
  async function submit(e) {
    e.preventDefault();
    if (!text.trim() || busy || memory.busy || agent.pending) return;
    if (memory.handle(text)) {
      write("");
      return;
    }
    if (agent.unavailable || agent.devices?.main?.bot_engine === "builtin") {
      agent.warn("自由起草需要已接入的写作助手。私人记忆可单独使用。");
      return;
    }
    const previous = replies.filter((m) => m.streaming_state === "final").at(-1)?.message_id;
    if (await agent.askPrivate({ ...source, previous }, text))
      write((current) => (current === text ? "" : current));
  }
  async function transfer(m, version) {
    if (busy) return;
    const id = ++transferId.current;
    lock(true);
    try {
      const result = await request("im/threads/" + m.thread_id + "/draft-body", {
        source_thread_id: source.room,
        source_updated_at: source.updated,
        forwarded_message_id: source.id,
        bot_actor_id: m.sender.actor_id,
        reply_id: m.message_id,
        version,
      });
      if (id === transferId.current) place(result.body);
    } catch (e) {
      if (id === transferId.current) agent.warn(e.message);
    } finally {
      if (id === transferId.current) lock(false);
    }
  }
  return (
    <section className="private-sheet" aria-label="私下起草">
      <div className="private-heading">
        <strong>仅自己可见</strong>
        <a href="#agent">完整私聊 ↗</a>
        <button onClick={close}>收起</button>
      </div>
      <div ref={log} className="private-log">
        <div className="private-origin">
          {source.by} · {source.text}
        </div>
        {inputs.map((i) => (
          <article key={i.message_id}>
            <p className="private-question">{i.body}</p>
            <ReviewPermission consent={i.review_consent} recovery={i.recovery} refresh={agent.reload} />
            {replies
              .filter((m) => m.reply_to.message_id === i.message_id)
              .map((m) => (
                <div key={m.message_id}>
                  <p>{m.body}</p>
                  {m.streaming_state === "final" &&
                    Array.from({ length: Math.min(2, m.draft_count || 0) }, (_, index) => (
                      <button
                        key={index}
                        disabled={busy || !!take}
                        onClick={() => hasDraft ? choose({ m, version: index }) : transfer(m, index)}
                      >
                        放入群草稿 · {index + 1}
                      </button>
                    ))}
                </div>
              ))}
          </article>
        ))}
        {memory.card}
      </div>
      {take ? (
        <div className="private-replace">
          <button onClick={() => {
            transferId.current++;
            lock(false);
            choose(null);
          }}>取消</button>
          <button disabled={busy} onClick={() => transfer(take.m, take.version)}>
            确认替换
          </button>
        </div>
      ) : (
        <form className="private-form" onSubmit={submit}>
          {!text && !memory.item && !memory.review && source.text.trim() && (
            <div className="film-prompts">
              <button
                type="button"
                onClick={() => {
                  write(memory.prompt);
                  field.current.focus();
                }}
              >
                {memory.prompt}
              </button>
            </div>
          )}
          <textarea
            ref={field}
            autoFocus
            value={text}
            disabled={memory.busy}
            onChange={(e) => {
              memory.cancelReview();
              write(e.target.value);
            }}
            aria-label="私下补充要求"
            placeholder="私下告诉 Agent 你的要求…"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
            }}
          />
          <div>
            <small>仅引用这一条</small>
            <button disabled={!text.trim() || agent.pending || memory.busy || busy}>只发给 Agent</button>
          </div>
        </form>
      )}
    </section>
  );
}
