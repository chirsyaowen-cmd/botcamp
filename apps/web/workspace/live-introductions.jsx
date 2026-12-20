import { useState } from "react";
import { ContactOptions } from "./privacy.jsx";
import { request, useAuthorizedRead } from "./live-api.js";

// Only this owner's server projection is shown. It stays out of IM, search,
// assistant transcripts and browser storage.
const query = () => ({ kind: "introductions", op: "list" });
export function useIntroductions(warn, refreshInbox) {
  const [body, set] = useState(query);
  const [busy, wait] = useState(false);
  const result = useAuthorizedRead("botrank", body);
  const view = result?.data?.introductions;
  const records = view?.records || [];
  const requests = records.filter((r) => r.state === "ask" && !r.recommendationStopped && !r.peerDiscovery);
  const reload = () => set(query());
  async function submit(action) {
    if (busy) return;
    wait(true);
    try {
      const response = await request("botrank", { kind: "introductions", ...action, confirmed: true });
      return response.introductions;
    } catch (e) {
      warn(e.message);
    } finally {
      // Include the lost-receipt case. A refreshed owner revision supersedes
      // any in-flight response from before this write.
      reload();
      refreshInbox();
      wait(false);
    }
  }
  return { view, records, requests, submit, reload, busy, error: result?.error };
}

function localInput(timestamp) {
  const d = new Date(timestamp);
  return new Date(timestamp - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const stamp = (t) =>
  new Date(t).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function initialGrant(saved) {
  return {
    managed: !!saved,
    topic: saved?.topic || "",
    willing: !!saved?.willing,
    available: !!saved?.available,
    confirmBy: saved?.confirmBy ? localInput(saved.confirmBy) : "",
  };
}

export function checkedGrant(values, privacy) {
  const { topic, confirmBy, willing, available } = values;
  if (!topic.trim() && !willing && !available && !confirmBy && !values.managed) return;
  const end = confirmBy ? new Date(confirmBy).getTime() : undefined;
  if (confirmBy && (!Number.isFinite(end) || end <= Date.now()))
    throw Error("请核对建群确认截止时间，或留空。");
  return {
    prechat: privacy.chat,
    autoGroup: privacy.group,
    topic: topic.trim(),
    willing,
    available,
    confirmBy: end,
  };
}

export function GrantFields({ values, set, busy, fixed = false, privateOnly = false, proactive = false }) {
  const check = (name, label) => (
    <label>
      <input
        name={name}
        type="checkbox"
        checked={values[name]}
        onChange={(e) => set({ ...values, [name]: e.target.checked })}
      />
      {label}
    </label>
  );
  return (
    <fieldset className="intro-grant" disabled={busy}>
      <legend>认识意愿和时间</legend>
      <label>
        交流主题
        <input
          name="topic"
          value={values.topic}
          placeholder="选填，例如社区冷启动"
          maxLength={60}
          readOnly={fixed}
          onChange={(e) => set({ ...values, topic: e.target.value })}
        />
      </label>
      {privateOnly ? (
        <small>如需调整预聊、建群或档期，请使用「管理授权」。修改主题或意图后需重新授权。</small>
      ) : (
        <>
          <small>
            {values.topic.trim()
              ? "双方交流主题相同、条件相符，且都愿意、有空时才介绍。"
              : "合作条件相符且都愿意、有空时才介绍。只想交流经验，可以填写共同的主题。"}
            {proactive
              ? "沿用本条意图的主动预聊，无需另开对话。"
              : "允许预聊后，介绍时 Agent 可以转达公开摘要。"}
          </small>
          {check("willing", "愿意认识符合条件的人")}
          {check("available", "目前有空")}
          <label>
            建群确认截止时间
            <input
              type="datetime-local"
              name="confirmBy"
              value={values.confirmBy}
              onChange={(e) => set({ ...values, confirmBy: e.target.value })}
            />
          </label>
          <small>可留空。建群确认和预聊分别到期。{fixed && "更换主题请编辑意图。"}</small>
        </>
      )}
    </fieldset>
  );
}

export function GrantManager({ intro, item, disabled, onSave }) {
  const [edit, open] = useState();
  const [values, set] = useState();
  const [error, warn] = useState("");
  const saved = intro.view?.grants[item.intentId];
  function start() {
    set(initialGrant(saved));
    open({ revision: saved.revision, chat: saved.prechat, group: saved.autoGroup });
    warn("");
  }
  async function save(e) {
    e.preventDefault();
    try {
      const grant = checkedGrant(values, edit);
      if (await intro.submit({ op: "grant", intentId: item.intentId, revision: edit.revision, grant })) {
        open(null);
        onSave();
      }
    } catch (e) {
      warn(e.message);
    }
  }
  if (!saved && !edit) return null;
  return (
    <div className="intro-manage">
      {edit ? (
        <form className="intent-form pv-editor" onSubmit={save}>
          <ContactOptions value={edit} onChange={open} />
          {item.prechat && !edit.chat && (
            <small>撤销后也会停止主动预聊。重新开启主动预聊需再次核对允许的话题。</small>
          )}
          <GrantFields
            values={values}
            set={set}
            busy={intro.busy}
            fixed
            proactive={item.prechat && edit.chat}
          />
          {error && <p role="alert">{error}</p>}
          <div>
            <button type="button" onClick={() => open(null)}>
              取消
            </button>
            <button disabled={disabled || intro.busy || !saved} className="intent-save">
              保存授权
            </button>
          </div>
        </form>
      ) : (
        <div className="intro-actions">
          <span>
            {[
              saved.topic,
              saved.autoGroup ? "可自动拉群" : "不自动拉群",
              !saved.willing ? "暂不认识" : !saved.available ? "暂无档期" : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <button type="button" disabled={disabled} onClick={start}>
            管理授权
          </button>
        </div>
      )}
    </div>
  );
}

export function IntroductionsPause({ intro, privateChat }) {
  const [ignored, ignore] = useState("");
  const [until, set] = useState("");
  const view = intro.view;
  if (!view) return !privateChat && intro.error ? <p role="alert">{intro.error}</p> : null;
  const { paused, resumeAt, suggestion } = view;
  if (privateChat && !paused && (!suggestion || ignored === suggestion)) return null;
  return (
    <div className="intro-pause">
      <p>{paused ? "已暂停认识新人" : privateChat ? suggestion : "认识新人"}</p>
      <small>
        {paused
          ? (resumeAt ? stamp(resumeAt) + " 自动恢复。" : "等你主动恢复。") + "继续找人，暂停预聊和建群。"
          : "忙的时候可以暂停预聊和建群。已有群聊不受影响。"}
      </small>
      {!privateChat && !paused && (
        <label>
          恢复时间（留空则手动恢复）
          <input type="datetime-local" value={until} onChange={(e) => set(e.target.value)} />
        </label>
      )}
      <div className="intro-actions">
        <button
          type="button"
          disabled={intro.busy}
          onClick={() =>
            intro.submit({
              op: paused ? "resume" : "pause",
              clientId: crypto.randomUUID(),
              until: !paused && until ? new Date(until).getTime() : undefined,
            })
          }
        >
          {paused ? "恢复认识新人" : "暂停认识新人"}
        </button>
        {privateChat && !paused && (
          <button type="button" onClick={() => ignore(suggestion)}>
            先不用
          </button>
        )}
      </div>
    </div>
  );
}

export function IntroductionSummary({ record: r, transcript = true }) {
  return (
    <section className="handoff intro-summary">
      <b>
        {r.peerDiscovery
          ? r.peerDiscovery.mine
            ? "你与" + r.peer.name + "的交流"
            : "我觉得你和" + r.peer.name + "有件事值得聊"
          : "沟通摘要 · " + r.peer.name}
      </b>
      <p>{r.reason}</p>
      {r.peer.id && <a href={"#profile/" + r.peer.id}>查看对方资料</a>}
      {transcript && r.messages.length > 0 && (
        <details
          onToggle={(e) => {
            if (e.currentTarget.open)
              e.currentTarget.querySelector(".peer-origin")?.scrollIntoView({ block: "nearest" });
          }}
        >
          <summary>{r.peerDiscovery ? "看看两个 Agent 聊了什么" : "查看沟通原文"}</summary>
          <div className="transcript">
            {r.messages.map((m, i) => (
              <div
                key={i}
                className={
                  r.peerDiscovery?.messageId && r.peerDiscovery.messageId === m.messageId ? "peer-origin" : ""
                }
              >
                <b>
                  {m.mine ? "我" : r.peer.name}
                  {m.agent ? "的 Agent" : ""} · {stamp(m.at)}
                </b>
                {m.body}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

export function IntroductionRecord({ intro, record: r, children, transcript = true }) {
  const decide = (choice) => intro.submit({ op: "decide", id: r.id, choice, revision: r.revision });
  return (
    <article className="intro-record">
      <IntroductionSummary record={r} transcript={transcript} />
      {children}
      {r.state === "withdrawn" && <strong>你已撤回同意</strong>}
      {r.recommendationStopped && (r.state === "ask" || r.state === "withdrawn") ? (
        <small>已停止推荐，保留已有沟通。</small>
      ) : r.state === "ask" || r.state === "withdrawn" ? (
        <>
          <p>想和{r.peer.name}认识一下吗？仅这一次有效。</p>
          <div className="intro-actions">
            <button disabled={intro.busy || intro.view.paused} onClick={() => decide("agree")}>
              拉群认识一下
            </button>
            <button disabled={intro.busy} onClick={() => decide("decline")}>
              {r.peerDiscovery ? "这次先不了" : "暂时不用"}
            </button>
          </div>
        </>
      ) : r.state === "agreed" ? (
        <div className="intro-actions">
          <strong>你已同意认识</strong>
          <button disabled={intro.busy} onClick={() => decide("withdraw")}>
            撤回
          </button>
        </div>
      ) : (
        <strong>{{ declined: "你已选择暂时不用", expired: "本次未建立联系" }[r.state]}</strong>
      )}
      {r.expiresAt && ["ask", "withdrawn", "agreed"].includes(r.state) && (
        <small>建群确认截止于 {stamp(r.expiresAt)}</small>
      )}
    </article>
  );
}
