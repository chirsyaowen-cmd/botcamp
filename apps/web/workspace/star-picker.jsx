import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuthorizedRead } from "./live-api.js";
import { createPortal } from "react-dom";

// Only the selected body crosses the boundary into the composer.
function StarPicker({ stars, close, insert }) {
  const dialog = useRef(null);
  const [failure, warn] = useState("");
  const [reading, setReading] = useState(false);
  const [retry, reload] = useState(0);
  const source = useRef(stars);
  source.current = stars;
  const list = useCallback(() => source.current.list(), [retry, stars.access]);
  const result = useAuthorizedRead(failure ? null : list);
  const items = result?.data?.filter(
    (item) =>
      !stars.recalled?.has(item.id) &&
      (!stars.items || stars.items.some((row) => row.star_id === item.id && row.status === "available")),
  );
  const latest = useRef(null);
  latest.current = items;
  const error = failure || (result?.error && "收藏加载失败，请重试。");
  useLayoutEffect(() => {
    dialog.current.showModal();
  }, []);
  async function choose(item) {
    if (reading) return;
    setReading(true);
    try {
      const text = await stars.read(item);
      // A later permission refresh may have invalidated an in-flight response.
      if (
        !text?.trim() ||
        document.hidden ||
        !latest.current?.some((row) => row.id === item.id && row.updated === item.updated)
      )
        throw Error();
      if (dialog.current?.open) insert(text);
    } catch {
      warn("暂时无法读取这条收藏，请刷新后重试。草稿已保留。");
      setReading(false);
    }
  }
  return (
    <dialog
      className="group-dialog"
      ref={dialog}
      aria-label="我的收藏"
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="group-panel">
        <div className="group-heading">
          <h2>我的收藏</h2>
          <button type="button" aria-label="取消选择" onClick={close}>
            ×
          </button>
        </div>
        <small role="status">{reading ? "正在核对原文…" : "点选文字插入草稿，编辑后再发送。"}</small>
        <div className="group-scroll">
          {error ? (
            <div role="alert">
              {error}{" "}
              <button
                type="button"
                className="star-retry"
                onClick={() => {
                  warn("");
                  reload((n) => n + 1);
                }}
              >
                刷新
              </button>
            </div>
          ) : !items ? (
            "正在读取…"
          ) : !items.length ? (
            "暂无可插入的文字。在消息的「更多」里点「收藏」。"
          ) : (
            items.map((item) => (
              <button
                type="button"
                className="star-item"
                key={item.id}
                disabled={reading}
                onClick={() => choose(item)}
              >
                <small>{item.source}</small>
                <span>{item.body}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </dialog>
  );
}

export function ComposerAdd({ input, stars, insert, attach, disabled }) {
  const [open, show] = useState(false);
  const [picking, pick] = useState(false);
  const root = useRef(null);
  const file = useRef(null);
  const focus = useRef(false);
  useLayoutEffect(() => {
    if (!picking && focus.current) {
      focus.current = false;
      const field = input.current;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      field.scrollTop = field.scrollHeight;
    }
  }, [picking]);
  useEffect(() => {
    if (!open) return;
    function outside(e) {
      if (!root.current.contains(e.target)) show(false);
    }
    function escape(e) {
      if (e.key === "Escape") {
        show(false);
        input.current.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  function close() {
    focus.current = true;
    pick(false);
  }
  return (
    <div className="composer-add" ref={root}>
      <button
        type="button"
        disabled={disabled}
        aria-label="添加"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        ＋
      </button>
      <input
        ref={file}
        hidden
        type="file"
        disabled={disabled}
        onChange={(e) => {
          if (e.target.files[0]) attach(e.target.files[0]);
          e.target.value = "";
        }}
      />
      {open && (
        <div className="add-options">
          <button
            type="button"
            onClick={() => {
              show(false);
              file.current.click();
            }}
          >
            文件
          </button>
          <button
            type="button"
            onClick={() => {
              show(false);
              pick(true);
            }}
          >
            我的收藏
          </button>
        </div>
      )}
      {picking &&
        createPortal(
          <StarPicker
            stars={stars}
            close={close}
            insert={(body) => {
              const draft = input.current.value;
              insert(draft + (draft && !draft.endsWith("\n") ? "\n" : "") + body);
              close();
            }}
          />,
          document.body,
        )}
    </div>
  );
}
