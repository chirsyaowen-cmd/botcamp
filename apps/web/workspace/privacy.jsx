import { useState, useEffect, useRef } from "react";
import { Avatar } from "./avatar.jsx";
import { MatchHeader, MatchSummary } from "./evidence.jsx";
import { FileShare, Management } from "./privacy-files.jsx";

export const emptyPolicy = { chat: false, group: false, project: "", ceiling: "", notes: "" };

export function ContactOptions({ value, onChange }) {
  function change(key, v) {
    onChange({ ...value, [key]: v });
  }
  return (
    <section className="pv-options">
      <label>
        <input
          type="checkbox"
          name="prechat"
          checked={value.chat}
          onChange={(e) => change("chat", e.target.checked)}
        />
        允许主 Agent 预聊
      </label>
      <small>限本条意图。只核对可见条件，私密内容和私人文件需另行确认。</small>
      <label>
        <input
          type="checkbox"
          name="autoGroup"
          checked={value.group}
          onChange={(e) => change("group", e.target.checked)}
        />
        符合条件时自动拉群
      </label>
      <small>只对这条需求有效。双方都愿意、有空且已允许建群才可拉群。</small>
    </section>
  );
}

export function Visibility({ actor, value, onChange, children, options = true, extra }) {
  function change(key, v) {
    onChange({ ...value, [key]: v });
  }
  return (
    <section className="pv-editor">
      <section className="pv-out">
        <h3>对方可见</h3>
        <div className="pv-person">
          <span>
            <Avatar id={actor.avatar_hue} />
          </span>
          <strong>{actor.display_name}</strong>当前昵称和头像
        </div>
        {children}
        <small>对方本人和 Agent 看到相同内容，也可以查看你的公开主页。</small>
      </section>
      <section className="pv-in">
        <h3>仅自己可见</h3>
        <small>这些内容只留给你和你的主 Agent，未经同意不会用于对外回复。</small>
        {[
          ["project", "项目名", "例如，尚未公开的项目名称", 120],
          ["ceiling", "预算上限", "例如，最多 2500 元", 80],
          ["notes", "私人交代", "补充只想让主 Agent 知道的要求", 500],
        ].map(([key, title, hint, max]) => (
          <label key={key}>
            {title}
            <input
              maxLength={max}
              placeholder={hint}
              value={value[key]}
              onChange={(e) => change(key, e.target.value)}
            />
          </label>
        ))}
      </section>
      {options && <ContactOptions value={value} onChange={onChange} />}
      {extra}
    </section>
  );
}

function useAction(run) {
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const current = useRef();
  return [
    busy,
    error,
    async (body) => {
      if (busy) return;
      wait(true);
      warn("");
      try {
        const signature = JSON.stringify(body);
        if (current.current?.signature !== signature)
          current.current = { signature, clientId: crypto.randomUUID() };
        await run({ ...body, clientId: current.current.clientId, confirmed: true });
        current.current = null;
        return true;
      } catch (e) {
        warn(e.message);
      } finally {
        wait(false);
      }
    },
  ];
}

function Approval({ item: p, run }) {
  const [busy, error, act] = useAction(run);
  const [all, expand] = useState(false);
  const pending = p.status === "pending";
  const approved = p.status === "approved";
  return (
    <section className="pv-prompt">
      <small>
        仅你可见 · {p.peer.name} · {p.peer.id.slice(-6)}
      </small>
      <p>
        {p.reason} 可以告诉{p.peer.name}项目叫「{p.value}」吗？
      </p>
      {p.expiresAt && <small>有效期至 {new Date(p.expiresAt).toLocaleString("zh-CN")}</small>}
      {pending ? (
        <>
          <label>
            <input type="checkbox" checked={all} onChange={(e) => expand(e.target.checked)} />
            允许向本次所有候选人透露
          </label>
          <small>
            {all ? "包括之后匹配到的候选人，仅限该项目名。" : "默认只告诉当前对象。不答复就不会透露。"}
          </small>
          <div className="pv-actions">
            <button disabled={busy} onClick={() => act({ op: "decide", id: p.id, scope: "deny" })}>
              暂不透露
            </button>
            <button
              className="pv-primary"
              disabled={busy}
              onClick={async () => {
                if (await act({ op: "decide", id: p.id, scope: all ? "all" : "peer" }))
                  await act({ op: "deliver", id: p.id });
              }}
            >
              {all ? "确认本次意图授权" : "仅告诉" + p.peer.name}
            </button>
          </div>
        </>
      ) : (
        <div className="pv-actions">
          <span>
            {p.scope === "all" ? "本意图所有候选人" : "仅当前对象"} · {approved ? "待发送" : "已发送"}
          </span>
          {approved && (
            <button disabled={busy} onClick={() => act({ op: "deliver", id: p.id })}>
              继续发送
            </button>
          )}
          <button disabled={busy} onClick={() => act({ op: "cancel", id: p.id })}>
            撤销授权
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function Prompts({ privacy: p, manage = false }) {
  const { prompts = [], requests = [], run } = p;
  const pending = requests.filter((r) => r.status === "pending");
  return (
    <>
      {!manage && pending.length > 0 && (
        <a className="pv-prompt" href="#me/privacy/grants">
          {pending.length} 人申请查看你分享的文件 · 查看申请 ›
        </a>
      )}
      {prompts
        .filter((item) => manage || item.status !== "sent")
        .map((item) => (
          <Approval key={item.id} item={item} run={run} />
        ))}
    </>
  );
}

export function Grants({ privacy }) {
  return (
    <main className="account">
      <div className="account-inner">
        <div className="intent-toolbar">
          <a href="#me/privacy" aria-label="返回隐私设置">
            ‹
          </a>
          <h1>授权管理</h1>
        </div>
        {privacy.error ? (
          <p role="alert">{privacy.error}</p>
        ) : !privacy.policies ? (
          <p>正在核对授权…</p>
        ) : (
          <>
            {privacy.prompts?.length > 0 && (
              <>
                <h2>临时披露</h2>
                <Prompts privacy={privacy} manage />
              </>
            )}
            <Management {...privacy} />
          </>
        )}
      </div>
    </main>
  );
}

export function Prechat({
  card,
  privacy: p,
  expanded = false,
  showChoice = true,
  inline = false,
  menu,
  evidence,
  delegated,
}) {
  const { matchId, peer } = card;
  const [open, toggle] = useState(expanded);
  const [input, write] = useState("");
  const [busy, error, act] = useAction(p.run);
  const [view, show] = useState();
  const [failure, warn] = useState("");
  const run = useRef();
  run.current = p.run;
  useEffect(() => {
    if (!open) return;
    let serial = 0,
      timer;
    async function read() {
      const version = ++serial;
      try {
        const result = await run.current({ op: "view", matchId });
        if (version === serial) {
          show(result);
          warn("");
        }
      } catch (e) {
        if (version === serial) {
          show(null);
          warn(e.message);
        }
      } finally {
        if (version === serial) timer = setTimeout(read, 3000);
      }
    }
    function hide() {
      serial++;
      clearTimeout(timer);
      show(null);
    }
    function refresh() {
      if (document.hidden || !navigator.onLine) hide();
      else {
        clearTimeout(timer);
        read();
      }
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", hide);
    return () => {
      serial++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", hide);
    };
  }, [matchId, open, p.tick]);
  const partner = view?.peer || peer;
  const send = (op, extra) =>
    act({
      op,
      matchId,
      contactToken: view?.contactToken,
      ...(op === "say" || op === "ask" ? { expectedVersion: view?.version } : {}),
      ...extra,
    });
  const person = (
    <a className="pv-person" href={"#profile/" + partner.id}>
      <span>
        <Avatar id={partner.hue} />
      </span>
      <strong>{partner.name}</strong> · 公开主页 ›
    </a>
  );
  return (
    <article className="tp">
      <div className="tp-public pv-chat">
        {evidence ? <MatchHeader menu={menu}>{person}</MatchHeader> : person}
        <h2>{view?.summary || card.summary}</h2>
        {evidence || <MatchSummary card={card} />}
        {!inline && (card.prechatId || view?.automatic) && (
          <a className="pc-handback" href={"#messages/agents/" + (card.prechatId || matchId)}>
            查看完整预聊
          </a>
        )}
        {!open ? (
          <button className="tp-action" onClick={() => toggle(true)}>
            {card.prechatId ? (showChoice ? "查看分享与建群选项" : "查看分享选项") : "查看预聊"}
          </button>
        ) : (
          <>
            {failure && <p role="alert">{failure}</p>}
            {view && (
              <>
                <small>对方和对方的 Agent 都可查看已发送内容。</small>
                {view.messages.map((msg, i) => (
                  <div
                    className={"pv-message" + (msg.sender === partner.id ? "" : " pv-mine")}
                    key={msg.id || i}
                  >
                    <small>
                      {msg.sender === partner.id ? partner.name : p.actor.display_name}
                      {msg.agent ? "的 Agent" : " · 本人"}
                    </small>
                    {msg.text && <p>{msg.text}</p>}
                    {view.retractable?.includes(msg.id) && (
                      <button disabled={busy} onClick={() => send("retract", { messageId: msg.id })}>
                        撤回
                      </button>
                    )}
                    {msg.token && <a href={"#access/" + msg.token}>查看分享 ›</a>}
                  </div>
                ))}
                {view.automatic ? (
                  <div className="pv-actions">
                    {!inline && <small>发言、指导和交还请进入完整预聊记录。</small>}
                    {view.active && !view.takeover && (
                      <FileShare
                        matchId={matchId}
                        peer={partner}
                        works={p.portfolio.works}
                        revision={p.portfolio.revision}
                        run={(input) => p.run({ ...input, contactToken: view.contactToken })}
                      />
                    )}
                  </div>
                ) : !view.active ? (
                  <p>
                    双方分别授权预聊后才能代聊。<a href="#me/intents">查看我的意图</a>
                  </p>
                ) : (
                  <>
                    {view.recommendationStopped ? (
                      <small>推荐限制生效中，已停止自动追问。仍可本人联系。</small>
                    ) : view.takeover ? (
                      <div className="pv-actions">
                        <small>已由你接管，自动回复已暂停。</small>
                        <button disabled={busy} onClick={() => send("resume")}>
                          交还主 Agent
                        </button>
                      </div>
                    ) : (
                      <div className="pv-actions">
                        <button disabled={busy} onClick={() => send("ask", { topic: "terms" })}>
                          核对档期与预算
                        </button>
                        {evidence &&
                          (delegated ? (
                            <small>已委托主 Agent 深入沟通</small>
                          ) : (
                            <button
                              disabled={busy}
                              title="请主 Agent 核对档期与预算，并私下提醒我条件变化"
                              onClick={() => send("ask", { topic: "terms", delegate: true })}
                            >
                              委托主 Agent 深入沟通
                            </button>
                          ))}
                        <button disabled={busy} onClick={() => send("ask", { topic: "project" })}>
                          核对项目冲突
                        </button>
                        <button disabled={busy} onClick={() => send("ask", { topic: "other" })}>
                          询问个人喜好
                        </button>
                        <FileShare
                          matchId={matchId}
                          peer={partner}
                          works={p.portfolio.works}
                          revision={p.portfolio.revision}
                          run={(input) => p.run({ ...input, contactToken: view.contactToken })}
                        />
                      </div>
                    )}
                    <textarea
                      aria-label="预聊消息"
                      maxLength={500}
                      value={input}
                      onChange={(e) => write(e.target.value)}
                      placeholder="写给对方，或只告诉自己的主 Agent"
                    />
                    <div className="pv-actions">
                      {["guide", "say"].map((op, i) => (
                        <button
                          key={op}
                          className={i ? "pv-primary" : ""}
                          disabled={busy || !input.trim()}
                          onClick={async () => {
                            if (await send(op, { text: input.trim() })) write("");
                          }}
                        >
                          {i ? "本人发送并接管" : "私下指导"}
                        </button>
                      ))}
                    </div>
                    {view.guidance && <small>仅自己可见 · {view.guidance}</small>}
                  </>
                )}
                {showChoice && <GroupChoice group={view.group} send={send} busy={busy} />}
                {p.prompts?.some((v) => v.matchId === matchId && v.status !== "sent") && (
                  <a href="#agent">主 Agent 有事向你确认 ›</a>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </>
        )}
      </div>
    </article>
  );
}

function GroupChoice({ group, send, busy }) {
  if (!group || group.status === "unavailable") return null;
  if (group.room) return <a href={"#messages/chat/" + group.room}>打开匹配群 ›</a>;
  const respond = (decision) => send("group", { decision, version: group.version });
  const ready = group.status === "ready";
  const auto = group.status === "idle";
  return (
    <section className="pv-intro">
      <strong>
        {ready ? "你已同意认识" : group.status === "declined" ? "已选择暂时不用" : "现在有空认识一下吗？"}
      </strong>
      <small>
        {auto ? "已允许本条意图自动拉群。请核对是否符合这次需求。" : "只对这次匹配生效。双方同意、有空才建群。"}
      </small>
      <div className="pv-actions">
        {ready ? (
          <button disabled={busy} onClick={() => respond("withdraw")}>
            撤回同意
          </button>
        ) : (
          group.status !== "declined" && (
            <>
              <button disabled={busy} onClick={() => respond(auto ? "ready" : "agree")}>
                {auto ? "符合需求，现在有空交流" : "拉群认识一下"}
              </button>
              <button disabled={busy} onClick={() => respond("decline")}>
                暂时不用
              </button>
            </>
          )
        )}
      </div>
    </section>
  );
}
