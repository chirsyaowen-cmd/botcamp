import { IntroductionRecord } from "./live-introductions.jsx";
import { SearchPrompt } from "./search-time.jsx";
import { createPortal } from "react-dom";
import { useState } from "react";
import { request } from "./live-api.js";
import { Sheet } from "./identity/Portfolio.jsx";

export function NoticeSettings({ agent }) {
  const [form, edit] = useState();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [changes, change] = useState({});
  async function show() {
    warn("");
    change({});
    edit(agent.notices);
    wait(true);
    try {
      edit(await request("im/notice-settings"));
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  function update(key, value) {
    edit({ ...form, [key]: value });
    change({ ...changes, [key]: value });
  }
  async function save(e) {
    e.preventDefault();
    wait(true);
    try {
      agent.setNotices(await request("im/notice-settings", changes));
      edit(null);
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <button onClick={show} disabled={busy}>
        提醒与简报
      </button>
      {form &&
        createPortal(
          <Sheet
            title="提醒与简报"
            close={() => {
              if (!busy) edit(null);
            }}
          >
            <form className="notice-settings" onSubmit={save}>
              <p>
                特别符合你需求的机会，或等到下次简报可能错过的机会，我会立即私下提醒你。其他机会和进展放进每日简报，每天最多一份。会议、交付和再遇合适的老搭档也会单独提醒。
              </p>
              <button
                type="button"
                disabled={busy || agent.pending || !!agent.draft}
                onClick={() => {
                  edit(null);
                  agent.write("查看我的提醒与简报安排");
                }}
              >
                在私聊中查看安排 ›
              </button>
              <p>想单独调整一类事项？试试说「以后开会提前半小时提醒我」。也可以说「恢复智能安排」。</p>
              <label>
                会议提前分钟数（手动改动会统一所有事项）
                <input
                  disabled={busy}
                  type="number"
                  required
                  min={form.lead_minutes === 0 ? 0 : 1}
                  max={Math.max(1440, form.lead_minutes)}
                  value={form.lead_minutes}
                  onChange={(e) => update("lead_minutes", e.target.value === "" ? "" : Number(e.target.value))}
                />
              </label>
              <label>
                每日简报时间
                <input
                  disabled={busy}
                  type="time"
                  required
                  value={form.brief_time}
                  onChange={(e) => update("brief_time", e.target.value)}
                />
              </label>
              <label>
                时区
                <input
                  disabled={busy}
                  required
                  value={form.timezone}
                  placeholder="Asia/Shanghai"
                  onChange={(e) => update("timezone", e.target.value)}
                />
              </label>
              {error && <p role="alert">{error}</p>}
              <button className="tp-action" disabled={busy}>
                保存时间
              </button>
            </form>
          </Sheet>,
          document.body,
        )}
    </>
  );
}

export function Notice({ message, agent }) {
  const { notice: n } = message;
  // A discovery and its one-off decision belong to this delivery, including
  // in a daily brief. Don't synthesize a second message or mark it unread twice.
  const records = n.links.map(
    (l) =>
      l.match_id &&
      agent.intro?.records.find(
        (r) => r.matchId === l.match_id && r.peerDiscovery?.delivered && !r.recommendationStopped && !r.room,
      ),
  );
  function href(item) {
    // Keep the complete ranking, including better matches, in its original order.
    if (n.kind === "reconnect" && item.intent_id) return "#discover/match/" + item.intent_id;
    if (item.match_id) return "#discover/match/" + item.intent_id + "/" + item.match_id;
    if (item.task_thread_id) return "#agent/delivery/" + item.task_thread_id;
    if (item.thread_id === message.thread_id) return null;
    return "#messages/chat/" + item.thread_id + (item.message_id ? "/" + item.message_id : "");
  }
  return (
    <>
      <small className="notice-time">
        {n.date} · {n.time}
      </small>
      {!(n.kind === "match" && records[0]) && <p>{message.text}</p>}
      {n.links.map((l, i) =>
        records[i] ? (
          <div key={i}>
            <IntroductionRecord record={records[i]} intro={agent.intro} />
            <a href={href(l)}>查看智能匹配与依据 ›</a>
          </div>
        ) : l.search ? (
          <SearchPrompt
            key={l.intent_id + "-" + l.revision + "-" + l.search}
            zone={agent.notices?.timezone}
            link={l}
            act={agent.search}
          />
        ) : href(l) ? (
          <a key={i} href={href(l)}>
            {l.label} ›
          </a>
        ) : (
          <p key={i}>{l.label}</p>
        ),
      )}
      {n.actionable && (
        <div className="notice-actions">
          {[message.text.includes("已经发了吗") ? "已经发了" : "已完成", "改到明天", "取消了"].map((text) => (
            <button
              key={text}
              disabled={agent.pending}
              onClick={() => agent.replyNotice(text, message.message_id)}
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
