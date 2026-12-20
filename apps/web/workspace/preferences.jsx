import { useEffect, useState } from "react";
import { preferencePlan } from "../../../packages/contracts/src/private-preference.ts";
function fields({ kind, text, basis, days, source }) {
  return { kind, text, basis, days, source, scope: "private" };
}

export function PreferenceNotice({ result, memory }) {
  const { item, previous, status, busy, error, retry } = result;
  const update = (patch) => memory.update(result, patch);
  async function run(confirm) {
    if (busy) return;
    update({ busy: true, error: "" });
    try {
      if (confirm) {
        const receipt = await memory.confirm(result);
        update({ ...receipt, busy: false });
      } else {
        const ref = { id: item.id, version: item.version, confirmed: true };
        await memory.change(
          previous ? { ...ref, kind: "replace", item: fields(previous) } : { ...ref, kind: "delete" },
        );
        update({ status: "undone", item: null, previous: null, busy: false });
      }
    } catch (e) {
      // The server may have committed before the connection failed.
      update({
        busy: false,
        retry: true,
        error: e instanceof TypeError ? "未收到操作结果，请重试或到私人记忆核对。" : e.message,
      });
    }
  }
  if (!["confirmation", "saved", "updated", "undone", "dismissed"].includes(status)) return null;
  return (
    <div className="pref-notice" role="status">
      {status === "confirmation" ? (
        <>
          <span className="pref-proposal">
            拟保存「{preferencePlan(result.input, [])?.change?.text || result.input}」
          </span>
          <span>仅自己可见 · 保存 365 天</span>
          {!retry && (
            <button disabled={busy} onClick={() => update({ status: "dismissed" })}>
              不保存
            </button>
          )}
          <button disabled={busy} onClick={() => run(true)}>
            {retry ? "重试确认" : "同意记住"}
          </button>
        </>
      ) : item ? (
        <>
          <span>✓ {status === "updated" ? "已更新偏好" : "已记住偏好"}</span>
          <button disabled={busy} onClick={() => run(false)}>
            撤销
          </button>
        </>
      ) : (
        <span>{status === "undone" ? "已撤销" : "未保存"}</span>
      )}
      {error && (
        <span role="alert">
          {error} <a href="#me/agent">查看私人记忆</a>
        </span>
      )}
    </div>
  );
}

export function PrivateMemories({ memory }) {
  const [items, set] = useState(null);
  const [note, write] = useState("");
  const [edit, select] = useState(null);
  const [draft, type] = useState("");
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  async function change(action) {
    lock(true);
    warn("");
    try {
      const view = await memory.change(action);
      set(view.items);
      select(null);
      if (action.kind === "save") write("");
    } catch (e) {
      warn(e instanceof TypeError ? "未收到操作结果，请刷新核对。" : e.message);
    } finally {
      lock(false);
    }
  }
  const load = () => change({ kind: "list" });
  useEffect(() => {
    load();
  }, []);
  return (
    <section className="pf-form pref-list" aria-label="私人记忆">
      <h2>私人记忆</h2>
      <p>{"主 Agent 从私聊记住的偏好保留 365 天，仅自己可见，不自动发起匹配。"}</p>
      {error && (
        <p role="alert">
          {error}{" "}
          <button disabled={busy} onClick={load}>
            刷新记忆
          </button>
        </p>
      )}
      {items?.length === 0 && <p className="pref-empty">还没有私人记忆</p>}
      {items?.map((item) => (
        <article key={item.id}>
          {edit === item ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                change({
                  kind: "replace",
                  id: item.id,
                  version: item.version,
                  item: { ...fields(item), text: draft.trim(), basis: "explicit" },
                  confirmed: true,
                });
              }}
            >
              <textarea
                autoFocus
                aria-label="修改记忆"
                value={draft}
                rows={3}
                maxLength={800}
                onChange={(e) => type(e.target.value)}
              />
              <p>
                保存后仅自己可见 · 重新计时 {item.days} 天{item.scope === "matching" && " · 将撤回关联匹配"}
              </p>
              <div>
                <button type="button" disabled={busy} onClick={() => select(null)}>
                  取消
                </button>
                <button disabled={busy || !draft.trim() || draft.trim() === item.text}>保存修改</button>
              </div>
            </form>
          ) : (
            <>
              <strong>{item.text}</strong>
              {item.scope === "matching" && <p>已授权匹配 · 删除会撤回关联匹配</p>}
              <p>
                {item.source.startsWith("群消息 ·") ? "群消息" : item.source} · 更新于{" "}
                {new Date(item.updatedAt).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}
              </p>
              <div>
                <button
                  disabled={busy}
                  onClick={() => {
                    select(item);
                    type(item.text);
                  }}
                >
                  编辑
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    change({ kind: "delete", id: item.id, version: item.version, confirmed: true })
                  }
                >
                  删除
                </button>
              </div>
            </>
          )}
        </article>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          change({
            kind: "save",
            items: [
              {
                text: note.trim(),
                scope: "private",
                kind: "preference",
                basis: "explicit",
                source: "本人填写",
                days: 30,
              },
            ],
            confirmed: true,
          });
        }}
      >
        <label>
          偏好
          <input value={note} maxLength={800} onChange={(e) => write(e.target.value)} />
        </label>
        <button disabled={busy || !note.trim()}>仅自己可见 · 记住 30 天</button>
      </form>
    </section>
  );
}
