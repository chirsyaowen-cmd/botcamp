import { useState } from "react";
import { Sheet } from "./identity/Portfolio.jsx";

const names = {
  statement: "本人声明",
  profile: "本人介绍",
  work: "作品",
  prechat: "预聊原话",
  negotiation: "沟通原话",
};
export function SourceSheet({ source: s, close, profile }) {
  return (
    <Sheet
      title={s.kind === "work" ? s.label : s.kind === "profile" ? "公开主页" : names[s.kind]}
      close={close}
    >
      <div className="ev-original">
        {s.author && <strong>{s.author}</strong>}
        {s.round && <small>第 {s.round} 轮</small>}
        <p data-message-id={s.messageId}>{s.text}</p>
        {profile}
        {s.preview && <pre>{s.preview}</pre>}
        {s.image && <img src={s.image} alt={s.label} />}
        {s.url && (
          <a className="tp-action" href={s.url} target="_blank" rel="noopener noreferrer">
            打开作品链接 ↗
          </a>
        )}
        {s.file && (
          <a className="tp-action" href={s.file} download={s.filename}>
            下载 {s.filename}
          </a>
        )}
        <button className="tp-action" onClick={close}>
          返回推荐卡
        </button>
      </div>
    </Sheet>
  );
}

export function MatchHeader({ children, menu }) {
  return (
    <header className="ev-head">
      {children}
      <span className="ev-tag">智能匹配</span>
      {menu}
    </header>
  );
}

// A confirmed reply is a source, not necessarily a satisfied condition.
// Keep the speaker and the actual words even for a negative answer.
export function MatchSummary({ card, data }) {
  const unique = (items) => [...new Set(items.filter(Boolean))];
  // Show BotRank's plain-language role explanation in place of the
  // technical role label, once. Evidence already refines the missing fields.
  const role = data?.reason && card.satisfied?.includes("供需角色") && card.reasons?.[0];
  const reasons = unique([data?.reason, ...(card.reasons || []).filter((text) => text !== role)]);
  const satisfied = unique((card.satisfied || []).map((text) => (text === "供需角色" && role ? role : text)));
  const pending = unique(data?.pending ?? card.missing ?? []);
  return (
    <>
      {reasons.length > 0 && <p className="tp-summary ev-reason">{reasons.join(" · ")}</p>}
      {satisfied.length > 0 && (
        <p className="ev-met">
          <strong>已满足</strong>
          {satisfied.join("、")}
        </p>
      )}
      {pending.length > 0 && (
        <p className="ev-pending">
          <strong>待确认</strong>
          {pending.join(" · ")}
        </p>
      )}
    </>
  );
}

export function Evidence({ card, data: d, open, save, busy, children }) {
  const [expanded, toggle] = useState(false);
  return (
    <section className="ev" aria-label="推荐依据">
      <MatchSummary card={card} data={d} />
      {d.sources
        .filter((s) => s.condition === "discovery")
        .map((s) => (
          <button className="ev-confirm" key={s.sourceId} onClick={() => open(s.sourceId)}>
            {s.label} ›
          </button>
        ))}
      {d.sources
        .filter((s) => s.confirmed)
        .map((s) => (
          <button className="ev-confirm" key={s.sourceId} onClick={() => open(s.sourceId)}>
            {s.label} · {s.author}
            {s.speaker === "agent" ? " " : ""}已确认
          </button>
        ))}
      <div className="ev-toolbar">
        <button aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {expanded ? "收起推荐依据" : "查看推荐依据"}
          <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
        </button>
        {save && (
          <button disabled={busy} aria-pressed={d.favorite} onClick={() => save(!d.favorite)}>
            <span aria-hidden="true">{d.favorite ? "★" : "☆"}</span>
            {d.favorite ? "取消收藏" : "收藏推荐"}
          </button>
        )}
      </div>
      {expanded && (
        <div className="ev-detail">
          {d.sources.map((s) => (
            <div key={s.sourceId} className="ev-row">
              {s.kind === "statement" ? (
                <>
                  <small>{names[s.kind]}</small>
                  <p>{s.label}</p>
                </>
              ) : (
                <button aria-label={s.label} onClick={() => open(s.sourceId)}>
                  <small>{names[s.kind]}</small>
                  <span>{s.label} ›</span>
                </button>
              )}
              {s.metric && <p>{s.metric}</p>}
            </div>
          ))}
          {d.inference && (
            <div className="ev-guess">
              <strong>Agent 推测</strong>
              <p>{d.inference.text}</p>
              <p>仍未知 · {d.inference.unknown}</p>
            </div>
          )}
          {children}
          {save && <small>收藏只用于跟进这次合作的变化，不会记为偏好、代聊或建群。</small>}
        </div>
      )}
    </section>
  );
}
