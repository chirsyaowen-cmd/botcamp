import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const modes = [
  ["all", "全部消息", "每条群消息都提醒我"],
  ["mentions", "仅 @ 我", "只有直接 @ 我时才提醒"],
  ["mute", "免打扰", "即使有人 @ 我也不提醒"],
];

export function shouldNotify(mode = "all", mentioned = false, eligible = true) {
  return eligible && (mode === "all" || (mode === "mentions" && mentioned));
}

export function GroupReadOnly() {
  return (
    <div className="dm-status" role="status">
      群聊已暂停互动，仍可查看历史消息。
    </div>
  );
}

function Bell({ muted = false }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d={
          muted
            ? "M3 3l18 18M9 4a6 6 0 0 1 9 5v4M6 7c-1 3 0 6-3 10h14"
            : "M6 9a6 6 0 0 1 12 0c0 4 1 6 3 8H3c2-2 3-4 3-8Z"
        }
      />
      <path d="M10 20q2 3 4 0" />
    </svg>
  );
}

export function ModeMark({ mode }) {
  if (!mode || mode === "all") return null;
  const label = mode === "mentions" ? "仅 @ 我" : "免打扰";
  return (
    <span className="ga-mark" role="img" aria-label={label} title={label}>
      {mode === "mentions" ? "@" : <Bell muted />}
    </span>
  );
}

function Options({ mode = "all", choose, compact = false }) {
  return (
    <div className="ga-options" role={compact ? "menu" : "group"} aria-label="消息提醒">
      {modes.map(([id, label, description]) => (
        <button
          key={id}
          role={compact ? "menuitemradio" : undefined}
          aria-checked={compact ? mode === id : undefined}
          aria-pressed={compact ? undefined : mode === id}
          onClick={() => choose(id)}
        >
          <span>
            {label}
            {!compact && <small>{description}</small>}
          </span>
          {mode === id && (
            <span className="ga-check" aria-hidden="true">
              ✓
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function GroupMenu({ point, mode, choose, close }) {
  const [expanded, expand] = useState(false);
  const menu = useRef(null);
  const trigger = useRef(null);
  useLayoutEffect(() => {
    trigger.current.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (expanded) menu.current.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [expanded]);
  useEffect(() => {
    function dismiss(e) {
      if (!menu.current?.contains(e.target)) close();
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", close);
    };
  }, [close]);
  function navigate(e) {
    if (e.key === "Escape" || e.key === "ArrowLeft") {
      if (expanded) {
        expand(false);
        trigger.current.focus();
      } else close();
    } else if (e.key === "ArrowRight") expand(true);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = [...menu.current.querySelectorAll('[role="menuitemradio"]')];
      if (!items.length) expand(true);
      else
        items[
          (items.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
        ].focus();
    } else return;
    e.preventDefault();
  }
  // 右侧留不下子菜单时向左展开，窄屏改为上下排列。
  const stacked = innerWidth < 360;
  const flip = !stacked && point.x > innerWidth - 348;
  const left = Math.max(flip ? 182 : 8, Math.min(point.x, innerWidth - 172));
  const top = Math.max(8, Math.min(point.y, innerHeight - (stacked ? 212 : 158)));
  return createPortal(
    <div
      className="ga-menu"
      ref={menu}
      role="menu"
      aria-label="会话菜单"
      style={{ left, top }}
      data-flip={flip}
      onKeyDown={navigate}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        ref={trigger}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={expanded}
        onClick={() => expand(true)}
      >
        <Bell />
        消息提醒<span aria-hidden="true">›</span>
      </button>
      {expanded && (
        <Options
          mode={mode}
          compact
          choose={(value) => {
            choose(value);
            close();
          }}
        />
      )}
    </div>,
    document.body,
  );
}

export function AlertSettings({ mode, choose }) {
  return (
    <section className="ga-settings">
      <h4>
        <Bell />
        消息提醒
      </h4>
      <Options mode={mode} choose={choose} />
    </section>
  );
}

export function GroupBanner({ message }) {
  return (
    <div className="ga-banner" role="status">
      <Bell />
      <span>
        {message.sender}：{message.text}
      </span>
    </div>
  );
}
