import { useState, useEffect, useRef, useCallback } from "react";
import { request, useAuthorizedRead } from "./live-api.js";
import { SpecialistEntry } from "./specialist-entry.jsx";

const fields = [
  ["methods", "工作方法", 20, 500],
  ["examples", "使用示例", 10, 1000],
  ["references", "参考资料", 10, 12000],
];
const channels = { direct: "私聊", group: "群聊", link: "分享链接", square: "广场发帖", portfolio: "我的作品" };
async function targets() {
  const [threads, box] = await Promise.all([request("im/threads"), request("im/inbox")]);
  return threads.items
    .filter(
      (t) =>
        !t.is_public &&
        !t.is_screening_thread &&
        !t.is_saved_messages &&
        !t.is_agent_task &&
        !box.pending[t.thread_id] &&
        !box.declined[t.thread_id] &&
        (t.thread_kind === "direct"
          ? t.peer_actor?.kind === "human"
          : box.settings.some((s) => s.room === t.thread_id)),
    )
    .map((t) => ({
      id: t.thread_id,
      kind: t.thread_kind,
      name: t.peer_actor ? t.peer_actor.display_name + " @" + t.peer_actor.handle : t.title,
    }));
}

function Contents({ data }) {
  return (
    <div className="sp-payload">
      <h3>{data.name}</h3>
      {data.description && <p>{data.description}</p>}
      {fields.map(
        ([key, label]) =>
          data[key]?.length > 0 && (
            <section key={key}>
              <strong>{label}</strong>
              {data[key].map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </section>
          ),
      )}
    </div>
  );
}

function ShareList({ spec: [key, label, limit, max], items, set }) {
  const patch = (i, change) => set(items.map((row, j) => (i === j ? { ...row, ...change } : row)));
  return (
    <div>
      <div className="sp-share-row">
        <strong>{label}</strong>
        <button
          type="button"
          disabled={items.length >= limit}
          onClick={() => set([...items, { text: "", checked: true }])}
        >
          ＋ 添加{label}
        </button>
      </div>
      {items.map(({ text, checked }, i) => (
        <div key={i} className="sp-share-choice">
          <input
            type="checkbox"
            checked={checked}
            aria-label={"分享" + label + (i + 1)}
            onChange={(e) => patch(i, { checked: e.target.checked })}
          />
          <textarea
            aria-label={label + (i + 1)}
            maxLength={max}
            rows={key === "references" ? 4 : 2}
            value={text}
            onChange={(e) => patch(i, { text: e.target.value })}
          />
          <button aria-label={"移除" + label + (i + 1)} onClick={() => set(items.filter((_, j) => i !== j))}>
            移除
          </button>
        </div>
      ))}
    </div>
  );
}

function Receipt({ snapshot, id, close }) {
  const [status, notice] = useState("");
  const url = new URL(location.pathname, location.href);
  url.hash = "specialist/" + id;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url.href);
      notice("已复制链接");
    } catch {
      notice("请选中上方链接手动复制");
    }
  }
  return (
    <div className="sp-share">
      <h3>已完成 · {channels[snapshot.channel]}</h3>
      <p>链接沿用确认的可见范围。已添加的副本独立保存。</p>
      <input readOnly value={url.href} aria-label="助手分享链接" onFocus={(e) => e.target.select()} />
      <div className="sp-share-row">
        <button onClick={copy}>复制链接</button>
        <SpecialistEntry id={id} />
      </div>
      {status && <p role="status">{status}</p>}
      <button className="tp-action" onClick={close}>
        完成
      </button>
    </div>
  );
}

export function SpecialistShare({ assistant, call, close }) {
  const [name, rename] = useState(assistant.name);
  const [description, describe] = useState(assistant.description || "");
  const [list, update] = useState(() =>
    Object.fromEntries(
      fields.map(([key]) => [key, (assistant[key] || []).map((text) => ({ text, checked: false }))]),
    ),
  );
  const [channel, choose] = useState("link");
  const [thread, pick] = useState("");
  const [shared, show] = useState(false);
  const [choices, set] = useState(null);
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const [snapshot, review] = useState(null);
  const [receipt, finish] = useState(null);
  const focus = useRef(null);
  const chat = channel === "direct" || channel === "group";
  const options = choices?.filter((c) => c.kind === channel);
  const target = options?.find((c) => c.id === thread);
  const scope = chat
    ? "发送到" + channels[channel] + " · " + (target?.name || "请选择会话")
    : channel === "square"
      ? "发布后，广场上的所有人都可见"
      : channel === "portfolio"
        ? shared
          ? "保存作品并在个人主页公开展示"
          : "保存到我的作品，仅自己可见"
        : "持有链接且已登录的人可以预览和添加";
  useEffect(() => {
    if (!chat) return;
    let active = true;
    set(null);
    targets()
      .then((rows) => {
        if (active) set(rows);
      })
      .catch((e) => {
        if (active) warn(e.message);
      });
    return () => {
      active = false;
    };
  }, [channel]);
  useEffect(() => {
    focus.current?.scrollIntoView({ block: "nearest" });
  }, [snapshot, receipt]);
  function prepare() {
    const entries = {};
    for (const [key, label, count, max] of fields) {
      const selected = list[key].filter((row) => row.checked).map((row) => row.text.trim());
      if (selected.length > count || selected.some((v) => !v || v.length > max))
        return warn("请检查已勾选的" + label + "，每项需填 1 至 " + max + " 字。");
      entries[key] = selected;
    }
    if (!name.trim() || name.trim().length > 40 || description.trim().length > 240)
      return warn("请填写 40 字内的名称，介绍最多 240 字。");
    if (!description.trim() && !entries.methods.length) return warn("请填写能力介绍或选择工作方法。");
    warn("");
    review({
      id: assistant.id,
      client_id: crypto.randomUUID(),
      channel,
      shared: channel === "portfolio" && shared,
      ...(chat ? { thread_id: thread } : {}),
      name: name.trim(),
      description: description.trim(),
      ...entries,
    });
  }
  async function confirm() {
    if (busy) return;
    lock(true);
    warn("");
    try {
      const result = await call("share", { ...snapshot, confirmed: true });
      if (channel === "portfolio") window.dispatchEvent(new Event("portfolio-changed"));
      finish(result.share_id);
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  if (receipt) return <Receipt snapshot={snapshot} id={receipt} close={close} />;
  return (
    <div className="sp-share">
      <div ref={focus}>
        <p>只分享确认过的文字。请移除隐私信息和链接。私人记忆、聊天记录、密钥和授权不会随副本转移。</p>
      </div>
      {snapshot ? (
        <>
          <strong>{scope}</strong>
          <Contents data={snapshot} />
          <p>对方添加后可自行修改和培养。之后的更新互不影响。</p>
          <div className="sp-share-row">
            <button
              disabled={busy}
              onClick={() => {
                review(null);
                warn("");
              }}
            >
              返回编辑
            </button>
            <button disabled={busy} className="tp-action" onClick={confirm}>
              {busy
                ? "提交中…"
                : chat
                  ? "确认发送"
                  : channel === "portfolio"
                    ? "确认保存作品"
                    : channel === "square"
                      ? "确认发布"
                      : "确认生成链接"}
            </button>
          </div>
        </>
      ) : (
        <>
          <label>
            分享方式
            <select
              value={channel}
              onChange={(e) => {
                choose(e.target.value);
                pick("");
                warn("");
                show(false);
              }}
            >
              {Object.entries(channels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {chat && (
            <label>
              接收会话
              <select value={thread} onChange={(e) => pick(e.target.value)}>
                <option value="">
                  {!choices ? "正在读取会话…" : options.length ? "请选择会话" : "暂无可分享的会话"}
                </option>
                {options?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {channel === "portfolio" && (
            <label className="sp-check">
              <input type="checkbox" checked={shared} onChange={(e) => show(e.target.checked)} />
              在个人主页公开展示
            </label>
          )}
          <p>{scope}</p>
          <label>
            副本名称
            <input maxLength={40} value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          <label>
            能力介绍
            <textarea rows={2} maxLength={240} value={description} onChange={(e) => describe(e.target.value)} />
          </label>
          <p>勾选要分享的条目，可直接修改，不会改动原助手。</p>
          {fields.map((spec) => (
            <ShareList
              key={spec[0]}
              spec={spec}
              items={list[spec[0]]}
              set={(items) => update({ ...list, [spec[0]]: items })}
            />
          ))}
          <button className="tp-action" onClick={prepare} disabled={chat && !target}>
            预览分享内容
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function SpecialistPreview({ id, call, close, added }) {
  const [failure, warn] = useState("");
  const [busy, lock] = useState(false);
  const [revoking, ask] = useState(false);
  const [refresh, tick] = useState(0);
  const invoke = useRef(call);
  invoke.current = call;
  const read = useCallback(() => invoke.current("preview", { share_id: id }), [id, refresh]);
  // Closing a private chat or hiding a portfolio work can revoke a preview
  // that is already open. The service also checks it again before copying.
  const live = useAuthorizedRead(read);
  useEffect(() => {
    warn("");
    ask(false);
  }, [read]);
  const { data, error: readError } = live || {};
  const error = failure || readError;
  async function submit() {
    if (busy || !data) return;
    lock(true);
    warn("");
    try {
      const result = await call(revoking ? "unshare" : "add", { share_id: id, confirmed: true });
      if (revoking) close();
      else added(result.assistant);
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="sp-share">
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button onClick={() => tick((n) => n + 1)}>重新检查</button>
        </>
      ) : !data ? (
        <p role="status">正在核对分享范围…</p>
      ) : (
        <>
          <Contents data={data} />
          {revoking ? (
            <>
              <p>撤销后将无法再通过此分享添加助手。已添加的副本不受影响。</p>
              <div className="sp-share-row">
                <button disabled={busy} onClick={() => ask(false)}>
                  取消
                </button>
                <button disabled={busy} onClick={submit}>
                  确认撤销
                </button>
              </div>
            </>
          ) : (
            <>
              <p>添加的是独立副本，使用前请审阅方法与资料。需要的账号和权限由你自己提供。</p>
              <button className="tp-action" disabled={busy} onClick={submit}>
                {busy ? "正在添加…" : "添加到我的助手"}
              </button>
              {data.owned && (
                <button disabled={busy} onClick={() => ask(true)}>
                  撤销分享
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
