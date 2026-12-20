import { resolveArtifact } from "./draft-diff.js";
import { useAuthorizedRead } from "./live-api.js";
import { forwardArtifactKind } from "../../../packages/contracts/src/forward-artifact.ts";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

// Both search hits and the task timeline pass the exact revision and file.
// The server resolves the identifiers under the current account.
const ForwardContext = createContext(null);
export function Forwarding({ social, children }) {
  const [source, open] = useState(null);
  return (
    <ForwardContext.Provider value={{ open }}>
      {children}
      {source && <ForwardDialog source={source} social={social} close={() => open(null)} />}
    </ForwardContext.Provider>
  );
}

export function useForward(local = false) {
  const context = useContext(ForwardContext);
  if (!context || local) return null;
  return (task, version, file) => {
    const kind = forwardArtifactKind(file);
    if (!kind) return null;
    return () =>
      context.open({
        task_id: task.task_id,
        thread_id: task.thread_id,
        revision: version.revision,
        artifact_id: file.artifact_id,
      });
  };
}

const mimeTypes = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  pdf: "application/pdf",
};
function mime(file) {
  return mimeTypes[file.filename.split(".").pop().toLowerCase()] || "application/octet-stream";
}
export function artifactURL(file) {
  return file.content_base64 != null
    ? "data:" + mime(file) + ";base64," + file.content_base64
    : "data:text/plain;charset=utf-8," + encodeURIComponent(file.content);
}

function Preview({ file, revision, attachment }) {
  const media = file.content_base64 != null && mime(file).split("/")[0];
  return (
    <>
      <div className="forward-file">
        V{revision} · {file.filename}
      </div>
      <div className="forward-preview" tabIndex={0} aria-label="转发内容">
        {media === "image" ? (
          <img src={artifactURL(file)} alt={file.filename} />
        ) : media === "video" ? (
          <video controls src={artifactURL(file)} aria-label={file.filename} />
        ) : file.content_base64 != null ? (
          <a download={file.filename} href={artifactURL(file)}>
            下载核对 · {file.filename} ↓
          </a>
        ) : (
          file.content
        )}
      </div>
      <small>
        {attachment
          ? file.content?.length > 16000
            ? "长文将作为文件发送"
            : "仅发送这个文件"
          : "仅发送这一版的完整正文"}
        ，不附带私聊或其他稿件。
      </small>
    </>
  );
}

function Recipient({ room }) {
  return (
    <>
      <strong>{room.name}</strong>
      <small>
        {room.group ? "群聊" : "私聊"}
        {room.detail && " · " + room.detail}
      </small>
    </>
  );
}

function ForwardDialog({ source, social, close }) {
  const ref = useRef();
  const sending = useRef(false);
  const [query, search] = useState("");
  const [recipient, select] = useState(null);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [sent, finish] = useState(false);
  const { task_id, revision } = source;
  const [invalid, invalidate] = useState(false);
  const read = useAuthorizedRead(sent || invalid ? null : "workspace/tasks/" + encodeURIComponent(task_id));
  const file = !invalid && resolveArtifact(read?.data?.task, source);
  const kind = file && forwardArtifactKind(file);
  const attachment = kind === "file";
  const missing = !kind && (invalid || read);
  const sourceError = read?.error || (missing ? "所选版本或文件已不可用，请重新打开原稿。" : "");
  const rooms = social.forwardRooms;
  const filtered = rooms.filter((r) =>
    (r.name + " " + (r.detail || "")).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const unavailable =
    recipient &&
    !rooms.some((r) => r.id === recipient.id && r.name === recipient.name && r.detail === recipient.detail);
  const attempt = useRef(new Map());
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    window.addEventListener("hashchange", close);
    return () => {
      window.removeEventListener("hashchange", close);
      dialog.close();
    };
  }, []);
  async function send() {
    if (!kind || !recipient || sending.current || sent || unavailable) return;
    sending.current = true;
    lock(true);
    warn("");
    const thread_id = recipient.id;
    // A lost acknowledgement must survive a reload. Store only opaque IDs in this tab,
    // scoped to the original account, delivery and destination. No automatic sending.
    const request = { task_id, revision, artifact_id: file.artifact_id, thread_id };
    const key = "botcamp.forward." + JSON.stringify([social.me, request]);
    let id = attempt.current.get(thread_id);
    if (!id)
      try {
        id = sessionStorage.getItem(key);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
    request.client_message_id = id || crypto.randomUUID();
    attempt.current.set(thread_id, request.client_message_id);
    try {
      try {
        sessionStorage.setItem(key, request.client_message_id);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
      await social.forwardArtifact(request);
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
      finish(true);
    } catch (e) {
      if ([403, 404, 409].includes(e.status)) invalidate(true);
      warn(e instanceof TypeError ? "未收到发送回执，请检查网络后重试。" : e.message || "发送失败，请重试。");
    } finally {
      sending.current = false;
      lock(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="pal-dialog forward-dialog"
      aria-label="转发"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>{sent ? "转发成功" : recipient ? "发送给" : "转发给"}</h2>
        {!sent && (
          <button disabled={busy} onClick={close}>
            取消
          </button>
        )}
      </header>
      {sent ? (
        <div role="status">已发送给 {recipient.name}</div>
      ) : recipient ? (
        <>
          <div className="forward-to">
            <div>
              <Recipient room={recipient} />
            </div>
            <button
              disabled={busy}
              onClick={() => {
                select(null);
                invalidate(false);
                warn("");
              }}
            >
              重新选择
            </button>
          </div>
          {kind ? (
            <Preview {...{ file, revision, attachment }} />
          ) : (
            !missing && <p role="status">正在核对原稿…</p>
          )}
          {(unavailable || error || sourceError) && (
            <div role="alert">{unavailable ? "会话已变化，请重新选择收件人。" : error || sourceError}</div>
          )}
        </>
      ) : (
        <>
          <input
            type="search"
            aria-label="搜索会话"
            placeholder="搜索名字、账号或群聊"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="forward-rooms">
            {filtered.map((room) => (
              <button key={room.id} onClick={() => select(room)}>
                <Recipient room={room} />
              </button>
            ))}
            {!filtered.length && <p>{query.trim() ? "没找到相关会话" : "还没有可以转发的私聊或群聊。"}</p>}
          </div>
        </>
      )}
      {recipient && (
        <div className="pal-actions">
          {sent ? (
            <button onClick={close}>完成</button>
          ) : (
            <button type="submit" disabled={busy || unavailable || !kind} onClick={send}>
              {busy ? "发送中…" : error && !invalid ? "重试发送" : "发送"}
            </button>
          )}
        </div>
      )}
    </dialog>
  );
}
