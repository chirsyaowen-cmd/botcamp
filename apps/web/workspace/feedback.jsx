import { useEffect, useState } from "react";
import { Sheet } from "./identity/Portfolio.jsx";

export function feedbackDescription({ scope, direction, until }) {
  if (scope === "opportunity")
    return "已跳过这次机会" + (direction ? "「" + direction + "」" : "") + "，其他合作照常推荐";
  if (scope === "direction") return "不再推荐「" + direction + "」";
  if (scope === "person") return "所有需求都不再推荐";
  const date = new Date(until).toLocaleString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return "暂停推荐 7 天，" + date + " 恢复筛选";
}

export function FeedbackMenu({ name, direction, onChoose, busy }) {
  const [open, show] = useState(false);
  const items = [
    ["opportunity", "跳过", "只跳过这次机会，仍会推荐和" + name + "的其他合作。"],
    ["tell", "告诉我的 Agent", "引用这条推荐，在私聊里说说你的想法。"],
  ];
  return (
    <>
      <button
        className="feedback-more"
        disabled={busy}
        aria-label={"推荐反馈 · " + name}
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        ⋯
      </button>
      {open && (
        <Sheet title={"推荐反馈 · " + name} close={() => show(false)}>
          {direction && <p>{direction}</p>}
          <div className="feedback-options">
            {items.map(([scope, title, hint]) => (
              <button
                key={scope}
                disabled={busy}
                onClick={() => {
                  show(false);
                  onChoose(scope);
                }}
              >
                <strong>{title}</strong>
                <small>{hint}</small>
              </button>
            ))}
          </div>
          <p>仅你可见。跳过后可在「管理推荐反馈」中恢复。</p>
        </Sheet>
      )}
    </>
  );
}

// Keep the selected card in memory for this visit to the owner's private chat.
export function useFeedbackQuote() {
  const [quote, set] = useState(null);
  const [backTo, remember] = useState(null);
  useEffect(() => {
    if (!backTo) return;
    const leave = () => {
      if (location.hash !== "#agent") {
        set(null);
        remember(null);
      }
    };
    window.addEventListener("hashchange", leave);
    return () => window.removeEventListener("hashchange", leave);
  }, [backTo]);
  return {
    quote,
    backTo,
    cancelQuote: () => set(null),
    tell(card) {
      remember(location.hash || "#discover");
      set(card);
      location.hash = "agent";
    },
  };
}

export function CardFeedback({ card, feedback }) {
  return (
    <FeedbackMenu
      name={card.alias ?? card.post.author}
      direction={card.direction}
      busy={feedback.busy}
      onChoose={(scope) => feedback.apply(card, scope)}
    />
  );
}

export function FeedbackManager({ rules = [], onRestore, onOpen, busy, receipt, error }) {
  const [open, show] = useState(false);
  const [dismissed, dismiss] = useState(null);
  const current = receipt && receipt.id !== dismissed;
  const failure = error && <div role="alert">{error}</div>;
  return (
    <>
      <div className="feedback-actions">
        <strong>智能匹配</strong>
        <button
          onClick={() => {
            show(true);
            onOpen?.();
          }}
        >
          管理推荐反馈
        </button>
        {open && (
          <Sheet title="管理推荐反馈" close={() => show(false)}>
            {failure}
            {!rules.length && !error && <p>{busy ? "正在读取…" : "暂无生效中的推荐反馈"}</p>}
            {rules.map((rule) => (
              <div className="feedback-rule" key={rule.id}>
                <div>
                  <strong>{rule.name}</strong>
                  <small>{feedbackDescription(rule)}</small>
                  {rule.opportunitySummary && <small>原推荐 · {rule.opportunitySummary}</small>}
                  {rule.startedAt && (
                    <small>
                      {new Date(rule.startedAt).toLocaleString("zh-CN", {
                        month: "long",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}{" "}
                      设置 · 编号 {rule.id.slice(-8)}
                    </small>
                  )}
                </div>
                <button disabled={busy} onClick={() => onRestore(rule.id)}>
                  恢复
                </button>
              </div>
            ))}
            {!!rules.length && <p>恢复后按最新条件重新筛选。其他限制和授权保持不变。</p>}
          </Sheet>
        )}
      </div>
      {current && (
        <div className="feedback-receipt" role="status">
          <span>
            {receipt.name} ·{" "}
            {receipt.active === false ? "已解除这条限制，其他限制保持不变。" : feedbackDescription(receipt)}
          </span>
          {receipt.active !== false && (
            <button disabled={busy} onClick={() => onRestore(receipt.id)}>
              撤销
            </button>
          )}
          <button aria-label="关闭反馈提示" onClick={() => dismiss(receipt.id)}>
            ×
          </button>
        </div>
      )}
      {!open && failure}
    </>
  );
}

export function FeedbackUndo({ id, restore }) {
  const [busy, wait] = useState(false);
  const [done, finish] = useState(false);
  const [failed, fail] = useState(false);
  async function undo() {
    wait(true);
    try {
      if (await restore(id)) finish(true);
      else fail(true);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  if (done) return <small role="status">已撤销这条反馈</small>;
  return (
    <div className="feedback-undo">
      {failed && <span role="alert">请在「管理推荐反馈」中核对当前状态。</span>}
      <button disabled={busy} onClick={undo}>
        撤销
      </button>
    </div>
  );
}
