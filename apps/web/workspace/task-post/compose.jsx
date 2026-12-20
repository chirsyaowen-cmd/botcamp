import { SpecialistText } from "../specialist-entry.jsx";
import { DraftList, receiveSelection, watchSelection, updateDraft, usePostInbox } from "./post-inbox.jsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePostSearch, usePostDraft, submitPost } from "./live-post.js";
import { Avatar } from "../avatar.jsx";
import { Excerpt } from "../search.jsx";

function Icon({ name }) {
  const paths = {
    edit: "M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h8M8 16h5",
    back: "M15 5l-7 7 7 7",
    close: "M6 6l12 12M6 18L18 6",
    next: "M9 5l7 7-7 7",
  };
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

// 预览、广场和读者视角只接收公开副本，不通过任务引用回读原文。
export function PublicPost({ post, detailHref }) {
  return (
    <article className="tp square-copy" aria-label="广场帖子">
      <div className="tp-public">
        <div className="tp-by">
          <span className="tp-avatar">
            <Avatar id={post.avatar} />
          </span>
          <strong>{post.author}</strong>
          {detailHref && (
            <a className="post-link" href={detailHref}>
              查看原帖 ›
            </a>
          )}
        </div>
        <p>
          <SpecialistText text={post.text} />
        </p>
        {post.quote && <blockquote>{post.quote}</blockquote>}
      </div>
    </article>
  );
}

function Panel({ title, back, close, children, actions, busy }) {
  const ref = useRef();
  useLayoutEffect(() => {
    ref.current.showModal();
    const field = ref.current.querySelector("textarea,input");
    if (field && !matchMedia("(pointer:coarse)").matches) field.focus();
    else ref.current.focus();
  }, []);
  return (
    <dialog
      className="tp-dialog square-dialog"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) (back || close)();
      }}
    >
      <header>
        {back && (
          <button disabled={busy} aria-label="返回" onClick={back}>
            <Icon name="back" />
          </button>
        )}
        <h2>{title}</h2>
        <button disabled={busy} aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="square-body">{children}</div>
      <footer>{actions}</footer>
    </dialog>
  );
}

export function Reader({ post, close }) {
  return (
    <Panel
      title="读者视角"
      close={close}
      actions={
        <>
          <small>已发布到广场</small>
          <button className="tp-action" onClick={close}>
            回到广场
          </button>
        </>
      }
    >
      <PublicPost post={post} />
    </Panel>
  );
}

function Results({ query, search, choose }) {
  const keyword = query.trim().toLowerCase();
  const { items, loading, error } = usePostSearch(keyword);
  const refs = items;
  return (
    <>
      <label className="square-search">
        <Icon name="search" />
        <input
          type="search"
          aria-label="搜索任务成果"
          placeholder="搜索任务名、文件名或正文"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <p role="status">
        {loading
          ? "正在查找…"
          : error
            ? "搜索失败，请重试"
            : keyword
              ? "找到 " + refs.length + " 份成果"
              : "最近的成果"}{" "}
        · 仅自己可见
      </p>
      {!refs.length && !loading && !error && (
        <p>{keyword ? "没有匹配的成果，换个关键词试试。" : "暂无可引用的成果"}</p>
      )}
      {refs.map((ref) => {
        const { task, filename, content, revision } = ref;
        return (
          <button key={ref.artifact_id || ref.id} className="square-result" onClick={() => choose(ref)}>
            <Icon name="file" />
            <span>
              <strong>
                <Excerpt value={filename} keyword={keyword} />
              </strong>
              <small>
                <Excerpt value={task?.title || ref.title} keyword={keyword} />
                {task && " · 共 " + task.versions.length + " 版"}
              </small>
              <span>
                V{revision} · <Excerpt value={content} keyword={keyword} />
              </span>
            </span>
            <Icon name="next" />
          </button>
        );
      })}
    </>
  );
}

function Versions({ draft, choose }) {
  const { task, revision, filename, content } = draft;
  const latest = task.versions.at(-1).revision;
  return (
    <>
      <strong>{filename}</strong>
      <p>
        {task.title} · 最新为 V{latest}
      </p>
      <div className="square-versions" role="group" aria-label="选择版本">
        {task.versions.toReversed().map((v) => (
          <button
            key={v.revision}
            aria-pressed={revision === v.revision}
            onClick={() =>
              choose({
                id: task.id,
                thread_id: task.thread_id,
                revision: v.revision,
                artifact_id: v.artifacts[0].artifact_id,
              })
            }
          >
            V{v.revision}
          </button>
        ))}
      </div>
      <blockquote>{content}</blockquote>
    </>
  );
}

export function Composer(props) {
  const { items, enabled, refresh } = usePostInbox(props.actorId);
  const [listing, list] = useState(false);
  const [chosen, choose] = useState(null);
  useEffect(() => {
    function receive() {
      const selected = receiveSelection(items);
      if (selected) choose(selected);
    }
    receive();
    return watchSelection(receive);
  }, [items]);
  useEffect(() => {
    if (enabled === false) {
      choose(null);
      list(false);
    }
  }, [enabled]);
  function finish() {
    choose(null);
    refresh();
  }
  return (
    <>
      {!!items.length && (
        <button className="square-inbox" onClick={() => list(true)}>
          草稿 · {items.length}
        </button>
      )}
      {listing && (
        <Panel title="我的广场草稿" close={() => list(false)} actions={<small>确认发布前仅自己可见</small>}>
          <DraftList
            items={items}
            onChoose={(item) => {
              list(false);
              choose(item);
            }}
          />
        </Panel>
      )}
      <Editor {...props} />
      {chosen && (
        <Editor
          key={chosen.id}
          {...props}
          suggestion={chosen}
          finish={finish}
          missing={enabled === true && !items.some((item) => item.id === chosen.id)}
        />
      )}
    </>
  );
}

function Editor({ owner: { owner: author, avatar }, publish, actorId, suggestion, finish, missing }) {
  const [current, replace] = useState(suggestion);
  const [step, go] = useState(suggestion ? "edit" : null);
  const [text, write] = useState(suggestion?.body ?? "");
  const [quote, attach] = useState(suggestion?.quote ?? null);
  const [query, search] = useState("");
  const [candidate, choose] = useState(null);
  const [preview, show] = useState(null);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const attempt = useRef(null);
  const submitting = useRef(false);
  const awaitingReceipt = useRef(false);
  // A successful publication also removes the item from the inbox. Let the
  // author retry the same confirmation if the server's response was lost.
  useEffect(() => {
    if (missing && !busy && !awaitingReceipt.current) finish();
  }, [missing, busy, finish]);
  const edit = () => {
    awaitingReceipt.current = false;
    show(null);
    choose(null);
    warn("");
    go("edit");
  };
  const close = () => (current ? finish() : go(null));
  const pick = () => {
    search("");
    go("search");
  };
  const select = (ref) => {
    choose(ref);
    go("version");
  };
  const active = step === "version" ? candidate : step === "edit" || step === "preview" ? quote : null;
  const { loading, draft: liveDraft } = usePostDraft(actorId ? active : null);
  const draft = liveDraft;
  const invalid =
    quote && !loading && (!draft || draft.artifact_id !== quote.artifact_id || draft.content !== quote.content);
  async function save() {
    if (
      !current.quote_unavailable &&
      current.body === text.trim() &&
      JSON.stringify(current.quote ?? null) === JSON.stringify(quote)
    )
      return current;
    const { item } = await updateDraft(actorId, current, "save", { body: text.trim(), quote });
    replace(item);
    return item;
  }
  async function action(kind) {
    if (submitting.current || busy) return;
    if (kind !== "discard" && (loading || invalid || !text.trim())) return;
    submitting.current = true;
    warn("");
    lock(true);
    try {
      if (kind === "discard") {
        await updateDraft(actorId, current, "discard", { confirmed: true });
        return close();
      }
      const item = current ? await save() : null;
      if (kind === "save") return close();
      const proof = item && actorId ? (await updateDraft(actorId, item, "preview")).preview : null;
      show({
        author: proof?.author || author,
        avatar,
        text: proof?.body || text.trim() + (item ? "\n\n整理助手 · " + item.assistant : ""),
        quote: proof ? proof.quote : (quote?.content ?? null),
        token: proof?.token,
      });
      go("preview");
    } catch (e) {
      warn(e.status ? e.message : "未能保存，请检查网络后重试。");
    } finally {
      submitting.current = false;
      lock(false);
    }
  }
  async function confirm() {
    if (submitting.current || loading || invalid) return;
    submitting.current = true;
    lock(true);
    warn("");
    try {
      if (current) {
        awaitingReceipt.current = true;
        const { post } = await updateDraft(actorId, current, "publish", {
          token: preview.token,
          confirmed: true,
        });
        publish(post);
      } else publish(await submitPost(actorId, preview, quote, attempt));
      attempt.current = null;
      write("");
      attach(null);
      search("");
      show(null);
      close();
    } catch (e) {
      if (current && e.status && e.status < 500) awaitingReceipt.current = false;
      if (current && e.status === 409) {
        edit();
        warn(e.message);
      } else if ([401, 403, 404, 409].includes(e.status)) {
        edit();
        attach(null);
        attempt.current = null;
        warn("无法确认原稿或发布权限，未继续发布。请重新选择。");
      } else warn(e.status ? e.message : "未收到发布回执，请检查网络后重试。");
    } finally {
      submitting.current = false;
      lock(false);
    }
  }
  return (
    <>
      {!current && (
        <button className="tp-action square-start" onClick={edit}>
          <Icon name="edit" />
          发帖
        </button>
      )}
      {step === "discard" && (
        <Panel
          title="放弃这条草稿？"
          busy={busy}
          close={edit}
          actions={
            <>
              <button disabled={busy} onClick={edit}>
                继续编辑
              </button>
              <button disabled={busy} onClick={() => action("discard")}>
                确认放弃
              </button>
            </>
          }
        >
          <p>这条不会发布，再次整理相同的进展也不会重新起草。</p>
          {error && <p role="alert">{error}</p>}
        </Panel>
      )}
      {step === "edit" && (
        <Panel
          title={current ? "编辑广场草稿" : "广场发帖"}
          busy={busy}
          close={close}
          actions={
            <>
              {current ? (
                <>
                  <button disabled={busy} onClick={() => go("discard")}>
                    放弃草稿
                  </button>
                  <button disabled={busy || !text.trim() || invalid || loading} onClick={() => action("save")}>
                    保存草稿
                  </button>
                </>
              ) : (
                <small>确认发布前仅自己可见</small>
              )}
              <button
                className="tp-action"
                disabled={busy || !text.trim() || invalid || loading}
                onClick={() => action("preview")}
              >
                预览帖子
              </button>
            </>
          }
        >
          {current && <p className="square-scope">{current.assistant} 整理 · 仅自己可见，预览时保存修改</p>}
          {current?.quote_unavailable && !quote && (
            <p role="alert">原引用已失效，保存或预览时将移除。也可重新选择。</p>
          )}
          <fieldset disabled={busy} className="square-fields">
            <textarea
              aria-label="帖子文字"
              placeholder="想和大家聊点什么？"
              value={text}
              onChange={(e) => write(e.target.value)}
            />
            {error && <p role="alert">{error}</p>}
            {!quote ? (
              <button className="square-link" onClick={pick}>
                <Icon name="file" />
                引用任务成果
              </button>
            ) : (
              <div className="square-quote">
                {loading ? (
                  <p role="status">正在核对原稿…</p>
                ) : invalid ? (
                  <p role="alert">原稿已变化或无法查看，请重新选择。</p>
                ) : (
                  <>
                    <strong>
                      {draft.filename} · V{quote.revision}
                    </strong>
                    <blockquote>{quote.content}</blockquote>
                  </>
                )}
                {!loading && !invalid && <button onClick={() => select(quote)}>换一版</button>}
                <button onClick={pick}>重新选择</button>
                <button onClick={() => attach(null)}>移除引用</button>
              </div>
            )}
          </fieldset>
        </Panel>
      )}
      {step === "search" && (
        <Panel title="引用任务成果" back={edit} close={edit} actions={<button onClick={edit}>取消选择</button>}>
          <Results query={query} search={search} choose={select} />
        </Panel>
      )}
      {step === "version" && (
        <Panel
          title="选择版本"
          back={() => go("search")}
          close={edit}
          actions={
            <>
              <button onClick={edit}>取消选择</button>
              <button
                className="tp-action"
                disabled={!draft?.content?.trim()}
                onClick={() => {
                  attach({
                    id: draft.task.id,
                    thread_id: draft.task.thread_id,
                    revision: draft.revision,
                    artifact_id: draft.artifact_id,
                    content: draft.content,
                  });
                  edit();
                }}
              >
                引用 V{candidate.revision}
              </button>
            </>
          }
        >
          {loading ? (
            <p role="status">正在读取原稿…</p>
          ) : draft ? (
            <Versions draft={draft} choose={choose} />
          ) : (
            <p role="alert">找不到这一版，请返回重新选择。</p>
          )}
        </Panel>
      )}
      {step === "preview" && (
        <Panel
          title="发布预览"
          busy={busy}
          back={edit}
          close={edit}
          actions={
            <>
              <button disabled={busy} onClick={edit}>
                返回编辑
              </button>
              <button className="tp-action" disabled={busy || loading || invalid} onClick={confirm}>
                {busy ? "发布中…" : "确认发布"}
              </button>
            </>
          }
        >
          <p className="square-scope">广场上的其他人将看到以下内容</p>
          {loading ? (
            <p role="status">正在核对原稿…</p>
          ) : invalid ? (
            <p role="alert">原稿已变化或无法查看，请返回编辑并重新选择。</p>
          ) : (
            <PublicPost post={preview} />
          )}
          {error && <p role="alert">{error}</p>}
          {preview.quote && (
            <p>私聊、其他版本、修改记录和附件都不会公开。发帖不授权模板复用。以后再改稿，帖子内容不变。</p>
          )}
        </Panel>
      )}
    </>
  );
}
