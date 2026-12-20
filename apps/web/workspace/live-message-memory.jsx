import { useEffect, useRef, useState } from "react";
import { request } from "./live-api.js";

const prompt = "把这条消息记为私人记忆";

// Only the user's complete instruction can open a review. Never parse the quote.
function instruction(value) {
  const text = value.trim().replace(/[。！!]+$/, "");
  if (
    /^(?:请你?|请帮我|帮我|我希望你)?(?:把这条消息记为私人记忆|记住这条(?:消息|要求)?|记住这句话|记住这两条)$/.test(
      text,
    )
  )
    return "review";
  if (/(?:不用|无需|不要|不必|别)记/.test(text)) return "skip";
  if (/记住|记下|记为|记忆/.test(text) && !/总结|概括|归纳/.test(text)) {
    return /仅|只在|项目|宣传片|范围/.test(text) ? "scoped" : "unclear";
  }
}

export function useMessageMemory(source) {
  const [item, setItem] = useState(null);
  const [review, setReview] = useState(false);
  const [notice, notify] = useState("");
  const [busy, lock] = useState(false);
  const serial = useRef(0);
  const ref = { threadId: source.room, messageId: source.id, updatedAt: source.updated };
  useEffect(() => {
    const id = ++serial.current;
    request("personal-agent", { kind: "get-message", ...ref })
      .then((view) => {
        if (id === serial.current) setItem(view.items[0]);
      })
      .catch(() => {
        if (id === serial.current) notify("未能核对私人记忆，请重新打开面板。");
      });
    return () => {
      serial.current++;
    };
  }, [source]);
  function handle(value) {
    setReview(false);
    notify("");
    const intent = instruction(value);
    if (!intent) return false;
    if (intent === "review") {
      if (item) notify("这条消息已记住。");
      else setReview(true);
    } else if (intent === "skip") notify("好的，这次不添加记忆。");
    else if (intent === "scoped") notify("未保存。当前不能将记忆限定到某个项目，也不会把它改成通用偏好。");
    else notify("未保存。如需记住整条正文，请说「" + prompt + "」。");
    return true;
  }
  async function change(event) {
    // A second click on the confirmation must never hit the new delete action.
    if ((item && event.detail > 1 && !notice) || busy || (!review && !item)) return;
    lock(true);
    const id = ++serial.current;
    try {
      const view = await request(
        "personal-agent",
        item
          ? { kind: "delete", id: item.id, version: item.version, confirmed: true }
          : { kind: "save-message", ...ref, confirmed: true },
      );
      if (id !== serial.current) return;
      setItem(item ? null : view.items[0]);
      setReview(false);
      notify(item ? "已删除这条私人记忆。" : "");
    } catch (e) {
      if (id === serial.current)
        notify(e instanceof TypeError ? "未收到操作结果，请重试或重新打开面板核对。" : e.message);
    } finally {
      lock(false);
    }
  }
  const card = (
    <>
      {notice && <p role="status">{notice}</p>}
      {(review || item) && (
        <div className="film-memory" role="group" aria-label="私人记忆">
          <strong>{item ? "已记住" : "待确认"} · 私人记忆</strong>
          <p>{source.text}</p>
          <small>
            仅自己可见 ·{" "}
            {item ? "有效至 " + new Date(item.expiresAt).toLocaleDateString("zh-CN") : "保存 30 天 · 不限项目"}{" "}
            · 不用于匹配
          </small>
          <div>
            {!item && (
              <button
                disabled={busy}
                onClick={() => {
                  setReview(false);
                  notify("已取消，未添加记忆。");
                }}
              >
                取消
              </button>
            )}
            <button disabled={busy} className={item ? "" : "film-confirm"} onClick={change}>
              {item ? "删除记忆" : "确认记住"}
            </button>
          </div>
        </div>
      )}
    </>
  );
  return { card, handle, busy, review, item, notice, prompt, cancelReview: () => setReview(false) };
}
