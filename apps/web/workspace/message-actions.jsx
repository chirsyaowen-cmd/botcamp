import { useEffect, useLayoutEffect, useRef, useState } from "react";

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
    }
  }
}

export function useConversationTools(actions, input, focus, group, canReply, draftLog) {
  const [active, activate] = useState(null);
  const [notice, notify] = useState(null);
  const { pin, quote, update } = actions;
  // 只在稿件里捕获选区。点按工具栏会收起系统选区，提前记下相对正文的位置。
  useEffect(() => {
    if (!draftLog) return;
    function selected() {
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      const paragraph = (
        range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
      )?.closest("[data-draft]");
      if (!paragraph || !draftLog.current?.contains(paragraph)) return;
      const node = paragraph.closest(".chat-line");
      const prefix = range.cloneRange();
      prefix.selectNodeContents(paragraph);
      prefix.setEnd(range.startContainer, range.startOffset);
      const text = range.toString();
      const excerpt =
        selection.rangeCount === 1 && paragraph.contains(range.endContainer) && text.trim()
          ? { start: prefix.toString().length, text, range: range.cloneRange() }
          : null;
      activate({
        id: paragraph.dataset.delivery ?? Number(paragraph.dataset.draft),
        node,
        locked: true,
        excerpt,
        scrollTop: draftLog.current.scrollTop,
      });
    }
    document.addEventListener("selectionchange", selected);
    return () => document.removeEventListener("selectionchange", selected);
  }, [draftLog]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(null), 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!active) return;
    function outside(e) {
      if (!active.node.contains(e.target)) activate(null);
    }
    function escape(e) {
      if (e.key === "Escape") {
        activate(null);
        active.node.querySelector(".bubble")?.focus({ preventScroll: true });
      }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [active]);
  function reply(item) {
    if (draftLog && item) {
      item = active.excerpt === null ? { ...item, invalid: true, text: "" } : { ...item, ...active.excerpt };
      window.getSelection()?.removeAllRanges();
    }
    if (group) group.write({ quote: item.id });
    else if (item && actions.useDraft) actions.useDraft(item);
    else update({ quote: item });
    input.current?.focus();
  }
  const tools = {
    actions,
    active,
    activate,
    reply,
    group,
    canReply,
    focus,
    notify: (text) => notify({ text }),
  };
  return {
    // 定位旧消息后，scroll 可能比点按更晚到达。只在菜单打开后真的滚动时关闭。
    onScroll: (e) => {
      if (
        active &&
        active.scrollTop !== e.currentTarget.scrollTop &&
        !(active.excerpt !== undefined && !window.getSelection()?.isCollapsed)
      )
        activate(null);
    },
    header: !group && pin && (
      <div className="chat-pin">
        <button onClick={() => focus.locate(pin.id)} title="定位原消息">
          <strong>置顶</strong>
          {pin.by}：{pin.text}
        </button>
        <button onClick={() => update({ pin: null })}>取消置顶</button>
      </div>
    ),
    preview: canReply && !group && quote && (
      <div className="chat-citation">
        {quote.invalid ? (
          <div role="alert">无法确定选区，请在同一版稿件内重新选字并点「回复」。</div>
        ) : (
          <div>
            <b>
              {quote.thread
                ? quote.by + " · 引用第 " + quote.source.revision + " 版"
                : quote.start != null
                  ? "引用第 " + (quote.source?.revision ?? quote.id) + " 版"
                  : (draftLog && !quote.source ? "引用第 " + quote.id + " 版 · 整稿 · " : "回复 ") + quote.by}
            </b>
            {quote.text}
          </div>
        )}
        <button aria-label="取消引用" onClick={() => reply(null)}>
          ×
        </button>
      </div>
    ),
    notify: tools.notify,
    status: notice && (
      <div className="chat-feedback" role="status">
        {notice.text}
      </div>
    ),
    message: (props) => <Message key={props.id} tools={tools} {...props} />,
  };
}

function Message({ tools, id, by, text, mine, children, time, agent, source, thread, filename, forward }) {
  const { actions, active, activate, group, canReply, focus, notify } = tools;
  const { pin, update } = actions;
  const { favorite, emoji } = actions[id] || {};
  const nodeRef = useRef();
  const open = active?.id === id && active.node === nodeRef.current;
  const isPinned = pin?.id === id;
  function show(node, locked = false) {
    if (!locked && active?.locked) return;
    activate({ id, node, locked, scrollTop: node.closest(".chat-body").scrollTop });
  }
  function change(data) {
    if (actions.change) return actions.change(id, data);
    update({ [id]: { ...actions[id], ...data } });
  }
  return (
    <div
      ref={nodeRef}
      className={"chat-line" + (mine ? " outgoing" : "")}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") show(e.currentTarget);
      }}
      onPointerLeave={() => {
        if (open && !active.locked) activate(null);
      }}
    >
      {!mine && (
        <div className={agent ? "chat-sender agent-speaker" : "chat-sender"}>
          {by}
          {time && <time>{time}</time>}
        </div>
      )}
      <div
        className={"bubble" + (mine ? " mine" : "")}
        role="button"
        tabIndex={0}
        {...focus.at(id)}
        aria-label={by + "：" + text}
        aria-expanded={open}
        onClick={(e) => {
          if (!e.target.closest("button,a") && !window.getSelection()?.toString())
            show(e.currentTarget.parentElement, true);
        }}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            show(e.currentTarget.parentElement, true);
          }
        }}
      >
        {children}
      </div>
      {(favorite || emoji) && (
        <div className="chat-marks">
          {emoji && (
            <button
              disabled={actions.readOnly}
              aria-label={"取消表情 " + emoji}
              onClick={() => {
                activate(null);
                change({ emoji: null });
              }}
            >
              {emoji} {actions[id]?.count || 1}
            </button>
          )}
          {favorite && <span>★ 已收藏</span>}
        </div>
      )}
      {open && (
        <Toolbar
          active={active}
          favorite={favorite}
          emoji={emoji}
          isPinned={isPinned}
          lock={() => activate({ ...active, locked: true })}
          ask={
            (group?.ask || actions.ask) &&
            (() => {
              activate(null);
              (group?.ask || actions.ask)({ id, by, text });
            })
          }
          reply={
            canReply
              ? () => {
                  activate(null);
                  tools.reply({ id, by, text, source, thread, filename });
                }
              : null
          }
          forward={
            forward &&
            active.excerpt === undefined &&
            (() => {
              activate(null);
              forward();
            })
          }
          retract={
            mine &&
            actions.retract &&
            (() => {
              activate(null);
              actions.retract(id);
            })
          }
          edit={
            mine &&
            !actions.readOnly &&
            actions.edit &&
            (() => {
              activate(null);
              actions.edit(id);
            })
          }
          pinAction={actions.readOnly ? <></> : actions.pinAction?.(id, () => activate(null))}
          react={
            !actions.readOnly &&
            ((value) => {
              activate(null);
              change({ emoji: actions.change ? value : emoji === value ? null : value });
            })
          }
          save={
            (!actions.readOnly || mine || favorite) &&
            (() => {
              activate(null);
              change({ favorite: !favorite });
              if (!actions.change) notify(favorite ? "已取消收藏" : "已收藏");
            })
          }
          pin={() => {
            activate(null);
            update({ pin: isPinned ? null : { id, by, text } });
            notify(isPinned ? "已取消置顶" : "已置顶");
          }}
          copy={async () => {
            activate(null);
            notify((await copyText(text)) ? "已复制原文" : "复制失败，请选中原文复制");
          }}
        />
      )}
    </div>
  );
}

function Toolbar({
  active,
  favorite,
  emoji,
  isPinned,
  lock,
  reply,
  ask,
  forward,
  react,
  save,
  pin,
  pinAction,
  copy,
  edit,
  retract,
}) {
  const [panel, setPanel] = useState(null);
  const ref = useRef(null);
  function toggle(next) {
    lock();
    setPanel(panel === next ? null : next);
  }
  useLayoutEffect(() => {
    const { node } = active;
    const bar = ref.current;
    const body = node.closest(".chat-body");
    function place() {
      const area = body.getBoundingClientRect();
      const line = node.getBoundingClientRect();
      const above = line.top - area.top;
      const below = area.bottom - line.bottom;
      const height = bar.offsetHeight;
      const up = below < height && above > below;
      bar.classList.toggle("above", up);
      // 长消息可能同时超出上下边界，让操作栏始终处于可见区域。
      const desired = up ? above - height : above + line.height;
      const top = Math.max(0, Math.min(desired, area.height - height));
      bar.style.top = top - above + "px";
      // 在接近边界时把下拉框翻到工具栏另一侧，保持工具栏本身不动。
      const menu = bar.querySelector(".chat-options");
      if (!menu) return;
      const bottom = area.height - height - top;
      const flip = bottom < menu.scrollHeight + 6 && top > bottom;
      menu.classList.toggle("above", flip);
      menu.style.maxHeight = Math.max(0, (flip ? top : bottom) - 6) + "px";
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [active, panel]);
  return (
    <div className="chat-tools" ref={ref} onFocus={lock}>
      <div className="chat-bar" role="group" aria-label="消息操作">
        <button
          disabled={!react}
          aria-label="表情"
          aria-expanded={!!react && panel === "emoji"}
          onClick={() => toggle("emoji")}
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9.2" />
            <path d="M9 9h.2M15 9h.2M8 13a4.4 4.4 0 0 0 8 0" />
          </svg>
        </button>
        <button
          disabled={!reply}
          onMouseDown={(e) => {
            if (active.excerpt) e.preventDefault();
          }}
          onClick={reply}
        >
          回复
        </button>
        <button aria-expanded={panel === "more"} onClick={() => toggle("more")}>
          更多 <span>⋯</span>
        </button>
      </div>
      {panel === "more" && (
        <div className="chat-options" role="group" aria-label="更多操作">
          {forward && <button onClick={forward}>转发</button>}
          {edit && <button onClick={edit}>编辑</button>}
          {ask && <button onClick={ask}>问我的 Agent</button>}
          {save && <button onClick={save}>{favorite ? "取消收藏" : "收藏"}</button>}
          {pinAction || <button onClick={pin}>{isPinned ? "取消置顶" : "置顶"}</button>}
          <button onClick={copy}>复制</button>
          {retract && <button onClick={retract}>撤回</button>}
        </div>
      )}
      {react && panel === "emoji" && (
        <div className="chat-options reactions" role="group" aria-label="选择表情">
          {["👍", "❤️", "😄", "🎉", "👀"].map((value) => (
            <button key={value} aria-pressed={emoji === value} onClick={() => react(value)}>
              {value}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
