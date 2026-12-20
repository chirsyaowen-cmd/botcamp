import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { request, useAuthorizedRead } from "./live-api.js";
import { download } from "./task-api.js";

const unavailable = { forbidden: "你已无权查看该内容", retracted: "原消息已撤回" };

export function Favorites({ social }) {
  const [query, search] = useState("");
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const [revision, refresh] = useState(0);
  const retry = () => refresh((n) => n + 1);
  // Invalidate pending reads as soon as the inbox stops reporting a visible star.
  const visible = JSON.stringify(social?.stars);
  const body = useMemo(() => ({ action: "favorites" }), [visible, revision]);
  const response = useAuthorizedRead("im/inbox", body);
  const result = response;
  const items = response?.data?.items;
  const term = query.trim().toLowerCase();
  const rows = items?.filter((item) => {
    if (item.status !== "available") return !term && unavailable[item.status];
    return [item.body, item.source, ...item.attachments.map((f) => f.filename)].some((value) =>
      value.toLowerCase().includes(term),
    );
  });
  const serial = useRef(0);
  const available = JSON.stringify(items?.filter((i) => i.status === "available").map((i) => i.star_id));
  useLayoutEffect(() => {
    const cancel = () => {
      serial.current++;
      lock(false);
    };
    cancel();
    document.addEventListener("visibilitychange", cancel);
    return () => {
      serial.current++;
      document.removeEventListener("visibilitychange", cancel);
    };
  }, [body, available]);
  async function saveFile(file) {
    const id = serial.current;
    try {
      await download(file, () => id === serial.current);
    } catch {
      if (id === serial.current) {
        warn("附件暂时无法下载。");
        retry();
      }
    }
  }
  async function remove(item) {
    const id = ++serial.current;
    lock(true);
    warn("");
    try {
      const data = await request("im/inbox", { action: "unstar", star_id: item.star_id });
      if (id !== serial.current) return;
      if (!data?.ok) throw Error();
      social.reload();
      retry();
    } catch {
      if (id === serial.current) warn("移除失败，请重试。");
    } finally {
      if (id === serial.current) lock(false);
    }
  }
  const list = (
    <div className="favorites">
      <input
        className="query"
        type="search"
        autoComplete="off"
        aria-label="搜索收藏"
        placeholder="搜索收藏"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      {!result ? (
        <p role="status">正在加载…</p>
      ) : !rows ? (
        <p role="alert">
          {navigator.onLine ? "暂时无法加载收藏" : "网络已断开"} <button onClick={retry}>重试</button>
        </p>
      ) : !rows.length ? (
        <p className="empty">{term ? "没有找到相关收藏" : "暂无收藏"}</p>
      ) : (
        <ul className="account-list">
          {rows.map((item) => {
            const content = (
              <>
                <small>{item.source}</small>
                <span>{item.body}</span>
              </>
            );
            return (
              <li key={item.star_id}>
                {item.status !== "available" ? (
                  <span className="star-notice">{unavailable[item.status]}</span>
                ) : (
                  <div className="star-content">
                    <a
                      href={
                        item.href || "#messages/chat/" + item.thread_id + "/" + item.message_id + "/favorites"
                      }
                    >
                      {content}
                    </a>
                    {item.attachments.map((f) => (
                      <button className="file-message" key={f.upload_id} onClick={() => saveFile(f)}>
                        {f.filename} ↓
                      </button>
                    ))}
                  </div>
                )}
                <button className="star-remove" disabled={busy} onClick={() => remove(item)}>
                  移除
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
  return (
    <main className="account">
      <div className="account-inner">
        <div className="pf-toolbar">
          <a href="#me" aria-label="返回我的">
            ‹
          </a>
          <h1>我的收藏</h1>
        </div>
        {list}
      </div>
    </main>
  );
}
