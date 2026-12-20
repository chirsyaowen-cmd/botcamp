import { useEffect, useMemo, useRef, useState } from "react";
import { Sheet } from "./identity/Portfolio.jsx";
import { useAuthorizedRead } from "./live-api.js";

const states = {
  available: "生效中",
  pending: "待处理",
  approved: "已批准",
  denied: "已拒绝",
  expired: "已过期",
  revoked: "已撤销",
  restricted: "尚未授权",
};
const date = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const peerName = (peer) => peer.name + " · " + peer.id.slice(-6);
const mode = (item) => (item.download ? "可预览、下载" : "仅预览");
const risk = "预览仍可截图或录屏。授权失效后，已保存的副本无法收回。";

function Limits({ extend, canDownload = true }) {
  return (
    <>
      <label>
        {extend ? "延长至" : "有效期至"}
        <input name="expiry" type="datetime-local" required />
      </label>
      {!extend && canDownload && (
        <label className="pv-check">
          <input type="checkbox" name="download" />
          允许下载原文件
        </label>
      )}
      <p>
        {extend ? "延期不会改变下载权限。" : canDownload ? "默认仅预览。" : ""}
        {risk}
      </p>
    </>
  );
}

function expiry(form, previous) {
  const time = Date.parse(form.get("expiry"));
  if (!(time > Date.now())) throw Error("请选择未来的截止时间");
  if (previous && !(time > Date.parse(previous))) throw Error("新截止时间需晚于原截止时间");
  return new Date(time).toISOString();
}

function readFile(file) {
  if (!file?.size || file.size > 1024 * 1024) throw Error("请选择 1 MB 以内的非空文件");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = reader.result;
      const supported =
        /^data:(text\/(plain|markdown)|image\/(png|jpeg|webp)|application\/(pdf|octet-stream));base64,/.test(
          data,
        );
      resolve(supported ? data : data.replace(/^data:[^,]*,/, "data:application/octet-stream;base64,"));
    };
    reader.onerror = () => reject(Error("文件读取失败，请重新选择"));
    reader.readAsDataURL(file);
  });
}

// The recipient only gets this rendered copy. Never fall back to the original image.
async function thumbnail(source) {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(source)) return;
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(0.85, 480 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.floor(image.width * scale));
    canvas.height = Math.max(1, Math.floor(image.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#15213abf";
    ctx.fillRect(canvas.width - 68, canvas.height - 28, 68, 28);
    ctx.fillStyle = "white";
    ctx.font = "14px sans-serif";
    ctx.fillText("预览", canvas.width - 48, canvas.height - 9);
    return canvas.toDataURL("image/jpeg", 0.75);
  } catch {
    return undefined;
  }
}

function CopyLink({ token }) {
  const [notice, tell] = useState("");
  const url = new URL(location.pathname, location.href);
  url.hash = "access/" + token;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url.href);
      tell("已复制链接");
    } catch {
      tell("请手动复制链接");
    }
  }
  return (
    <div className="pv-row">
      <button type="button" onClick={copy}>
        复制链接
      </button>
      {notice && <small role="status">{notice}</small>}
      {notice === "请手动复制链接" && (
        <input readOnly aria-label="分享链接" onFocus={(e) => e.target.select()} value={url.href} />
      )}
    </div>
  );
}

function ShareForm({ matchId, peer, works = [], revision, run, close }) {
  const [workId, select] = useState("");
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [receipt, done] = useState(null);
  const key = useRef();
  const work = works.find((item) => item.id === workId);
  async function send(event) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    lock(true);
    warn("");
    try {
      const file = form.get("attachment");
      const selected = work ? { workId, revision } : { filename: file.name, file: await readFile(file) };
      const limits = work?.shared ? {} : { expiresAt: expiry(form), download: form.has("download") };
      if (!work?.shared) selected.thumbnail = await thumbnail(work?.file || selected.file);
      key.current ??= crypto.randomUUID();
      const result = await run({
        op: "share",
        matchId,
        peerId: peer.id,
        clientId: key.current,
        ...selected,
        ...limits,
        confirmed: true,
      });
      done({ ...result, ...limits });
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  if (receipt)
    return (
      <div className="pv-files">
        <strong>已分享给 {peerName(peer)}</strong>
        {receipt.expiresAt && (
          <p>
            {mode(receipt)} · 至 {date(receipt.expiresAt)}
          </p>
        )}
        {receipt.token && <CopyLink token={receipt.token} />}
        <button type="button" className="tp-action" onClick={close}>
          完成
        </button>
      </div>
    );
  return (
    <form
      className="pv-files"
      onSubmit={send}
      onChange={() => {
        key.current = null;
        warn("");
      }}
    >
      <strong>发给 {peerName(peer)}</strong>
      <label>
        分享内容
        <select name="source" value={workId} disabled={busy} onChange={(e) => select(e.target.value)}>
          <option value="">选择私人文件</option>
          {works.map((w) => (
            <option key={w.id} value={w.id}>
              {w.shared ? "公开" : "私人"} · {w.title}
            </option>
          ))}
        </select>
      </label>
      {work ? (
        <div className="pv-note">
          <strong>{work.title}</strong>
          <p>{work.summary}</p>
          {work.filename && <p>{work.filename}</p>}
        </div>
      ) : (
        <label>
          私人文件（最多 1 MB）
          <input type="file" name="attachment" required disabled={busy} />
        </label>
      )}
      {work?.shared ? (
        <p>这份作品已在你的主页公开，Agent 可以直接分享。</p>
      ) : (
        <>
          <p>可预览文本片段和图片缩略图，其他格式只显示资料说明。私人作品的外链不会发送。</p>
          <fieldset disabled={busy}>
            <Limits key={workId} canDownload={!work || !!work.file} />
          </fieldset>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="tp-action" disabled={busy}>
        {busy ? "正在分享…" : work?.shared ? "分享公开作品" : "确认分享"}
      </button>
    </form>
  );
}

export function FileShare(props) {
  const [open, show] = useState(false);
  return (
    <>
      <button className="pv-share" type="button" onClick={() => show(true)}>
        分享作品或文件
      </button>
      {open && (
        <Sheet title="分享作品或文件" close={() => show(false)}>
          <ShareForm
            key={[props.matchId, props.peer.id, props.revision].join(".")}
            {...props}
            close={() => show(false)}
          />
        </Sheet>
      )}
    </>
  );
}

function Entry({ item, run, request }) {
  const [action, choose] = useState(null);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const { id, status, title, peer, expiresAt, token } = item;
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    lock(true);
    warn("");
    try {
      const form = new FormData(event.currentTarget);
      const patch =
        action === "extend"
          ? { expiresAt: expiry(form, expiresAt) }
          : action === "approve"
            ? { expiresAt: expiry(form), download: form.has("download") }
            : {};
      await run({ op: action, id, confirmed: true, ...patch });
      choose(null);
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <article className="pv-files">
      <div className="pv-row">
        <strong>{title}</strong>
        <small data-state={status}>{states[status]}</small>
      </div>
      <p>
        {peerName(peer)}
        {!request && " · " + mode(item)}
      </p>
      {expiresAt && <p>有效期至 {date(expiresAt)}</p>}
      {action ? (
        <form onSubmit={submit} className="pv-files">
          {action === "approve" || action === "extend" ? (
            <Limits extend={action === "extend"} canDownload={item.canDownload} />
          ) : (
            <p>
              {action === "revoke"
                ? "撤销后，该用户将无法再通过链接访问。" + risk
                : "拒绝后，该用户仍无法访问。"}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="pv-row">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                choose(null);
                warn("");
              }}
            >
              取消
            </button>
            <button className="tp-action" disabled={busy}>
              确认{{ revoke: "撤销", deny: "拒绝", approve: "批准", extend: "延期" }[action]}
            </button>
          </div>
        </form>
      ) : status === "pending" && request ? (
        <div className="pv-row">
          <button onClick={() => choose("deny")}>拒绝</button>
          <button className="tp-action" onClick={() => choose("approve")}>
            批准访问
          </button>
        </div>
      ) : status === "available" && !request ? (
        <div className="pv-row">
          {token && <CopyLink token={token} />}
          <button onClick={() => choose("extend")}>延期</button>
          <button className="pv-stop" onClick={() => choose("revoke")}>
            撤销
          </button>
        </div>
      ) : null}
    </article>
  );
}

export function Management({ grants = [], requests = [], run }) {
  return (
    <div className="pv-list">
      <h2>访问申请</h2>
      {requests.map((item) => (
        <Entry key={item.id + item.status} item={item} run={run} request />
      ))}
      {!requests.length && <p>暂无访问申请</p>}
      <h2>我分享的私人资料</h2>
      <p>撤销或延期只影响选中的授权。{risk}</p>
      {grants.map((item) => (
        <Entry key={item.id + item.status + item.expiresAt} item={item} run={run} />
      ))}
      {!grants.length && <p>暂无私人资料授权</p>}
    </div>
  );
}

function saveFile({ file, filename }) {
  if (!file?.startsWith("data:") || !file.includes(";base64,")) throw Error("未取得文件，请刷新后重试");
  const bytes = Uint8Array.from(atob(file.split(",")[1]), (ch) => ch.charCodeAt(0));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  link.download = filename || "文件";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function recheck(read, token) {
  // A stalled permission check must not leave an old preview visible indefinitely.
  let timer;
  try {
    return await Promise.race([
      read({ op: "access", token }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("暂时无法核对访问权限，请检查网络。")), 4000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function Reader({ token, run }) {
  const api = useRef(run);
  api.current = run;
  const [version, refresh] = useState(0);
  const [inactive, hide] = useState(!navigator.onLine || document.hidden);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [expired, expire] = useState(null);
  const load = useMemo(() => () => recheck(api.current, token), [token, version]);
  const result = useAuthorizedRead(inactive ? null : load);
  const data = result?.data;
  const until = data?.expiresAt;
  useEffect(() => {
    const reset = () => {
      hide(document.hidden || !navigator.onLine);
      refresh((n) => n + 1);
    };
    const clear = () => hide(true);
    addEventListener("pageshow", reset);
    addEventListener("pagehide", clear);
    addEventListener("online", reset);
    addEventListener("offline", clear);
    document.addEventListener("visibilitychange", reset);
    return () => {
      removeEventListener("pageshow", reset);
      removeEventListener("pagehide", clear);
      removeEventListener("online", reset);
      removeEventListener("offline", clear);
      document.removeEventListener("visibilitychange", reset);
    };
  }, []);
  useEffect(() => {
    if (!until) return;
    const delay = Date.parse(until) - Date.now();
    if (delay > 2147483647) return;
    const timer = setTimeout(() => expire(until), Math.max(0, delay));
    return () => clearTimeout(timer);
  }, [until]);
  async function act(op) {
    if (busy) return;
    lock(true);
    warn("");
    try {
      const response = await run({ op, token });
      if (op === "download") saveFile(response);
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
      refresh((n) => n + 1);
    }
  }
  if (inactive) return <p>页面恢复在线后重新核对授权。</p>;
  if (result?.error)
    return (
      <>
        <p role="alert">{result.error}</p>
        <button onClick={() => refresh((n) => n + 1)}>重试</button>
      </>
    );
  if (!data) return <p>正在核对授权…</p>;
  const status = until && (expired === until || Date.parse(until) <= Date.now()) ? "expired" : data.status;
  return (
    <>
      {status === "available" ? (
        <>
          <h2>{data.title}</h2>
          <p>
            {data.public ? "公开作品" : mode(data)}
            {until && " · 至 " + date(until)}
          </p>
          {data.summary && <p>{data.summary}</p>}
          {data.public && /^https?:\/\//i.test(data.url) && (
            <a href={data.url} target="_blank" rel="noreferrer">
              打开作品链接 ↗
            </a>
          )}
          {data.image && <img src={data.image} alt={data.title} />}
          {data.preview && <pre>{data.preview}</pre>}
          {data.filename && !data.image && !data.preview && <p>此文件暂不支持安全预览。</p>}
          <div className="pv-row">
            <CopyLink token={token} />
            {data.download && (
              <button className="tp-action" disabled={busy} onClick={() => act("download")}>
                下载原文件
              </button>
            )}
          </div>
          {!data.public && <p>转发链接不会转移权限，其他人需要单独申请。</p>}
        </>
      ) : (
        <>
          <h2>{status === "pending" ? "申请待处理" : states[status] || "无法访问"}</h2>
          {status === "restricted" && (
            <>
              <p>链接不包含访问权限。资料所有人批准后才能查看。</p>
              <button className="tp-action" disabled={busy} onClick={() => act("request")}>
                申请访问
              </button>
            </>
          )}
          {status === "pending" && <p>对方批准后，这里会自动更新。</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function Access({ token, run }) {
  return (
    <main className="account">
      <div className="account-inner">
        <div className="intent-toolbar">
          <a href="#messages" aria-label="返回消息">
            ‹
          </a>
          <h1>查看分享</h1>
        </div>
        <section className="pv-files">
          <Reader key={token} token={token} run={run} />
        </section>
      </div>
    </main>
  );
}
