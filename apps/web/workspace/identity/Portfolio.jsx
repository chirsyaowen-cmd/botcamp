import { VisitorQuestion } from "../visitor-question.jsx";
import { SpecialistEntry } from "../specialist-entry.jsx";
import { useAuthorizedRead } from "../live-api.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ContactArt } from "../contact-art.jsx";
import { FilmBoard } from "../task-post/studio.jsx";
import { NameCards, Funnel } from "../task-post/previews.jsx";

export function Sheet({ title, close, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current.showModal();
    ref.current.scrollTop = 0;
    ref.current.focus();
  }, [title]);
  return (
    <dialog
      ref={ref}
      className="tp-dialog id-modal id-work"
      aria-label={title}
      onClick={(e) => {
        if (e.target === ref.current) ref.current.close();
      }}
      onClose={close}
    >
      <div className="id-modal-body">
        <div className="tp-dialog-head">
          <h3>{title}</h3>
          <button aria-label="关闭" onClick={() => ref.current.close()}>
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M4 4l12 12M4 16 16 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function Art({ work, full }) {
  if (work.filename && !work.image) return <span>{work.filename}</span>;
  const Sample = { film: FilmBoard, card: NameCards, site: Funnel }[work.id];
  if (work.image) return <img src={work.file} alt={work.title} />;
  if (work.preview) return work.preview;
  if (full && Sample) return <Sample />;
  return work.art ? <ContactArt id={work.art} /> : <span>{work.title}</span>;
}

export function Detail({ data, selected, show, close, privateHistory = !!data.info, children }) {
  const { owner = data.info?.owner, works = [], collaborations = [] } = data;
  const { kind } = selected;
  // Opening a private entry is a fresh authorization check. Never fall back
  // to the selected object on a delayed or rejected response.
  const id = data.live && kind === "collaborations" ? selected.item.id : null;
  const body = useMemo(() => (id ? { id } : null), [id]);
  const check = useAuthorizedRead(id ? "collaboration-records" : null, body);
  const fresh = check?.data?.records?.find((row) => row.id === id);
  const item = id ? fresh && { ...fresh, date: selected.item.date } : selected.item;
  if (!item)
    return check?.error ? (
      <Sheet title="协作记录" close={close}>
        <p role="status">记录暂时不可用。</p>
      </Sheet>
    ) : null;
  const work = kind === "works" ? item : works.find((w) => w.id === item.workId);
  const related = privateHistory && work ? collaborations.filter((c) => c.workId === work.id) : [];
  return (
    <Sheet title={item.title} close={close}>
      {children}
      {kind === "works" ? (
        <>
          {(data.visitor || data.question_target) && (
            <VisitorQuestion
              key={item.id}
              live={data.live}
              work
              target={item.question_target}
              summary={item.summary}
            />
          )}
          <p>{item.summary}</p>
          {item.id.startsWith("specialist_") ? (
            <SpecialistEntry id={item.id.slice(11)} close={close} />
          ) : (
            <div className="tp-preview">
              <Art work={item} full />
            </div>
          )}
          {item.url && (
            <a className="tp-action" href={item.url} target="_blank" rel="noopener noreferrer">
              打开作品链接 ↗
            </a>
          )}
          {item.file && (
            <a className="tp-action" href={item.file} download={item.filename}>
              下载 {item.filename}
            </a>
          )}
          {item.id === "match" && (
            <a className="tp-action" href="#messages">
              体验新匹配
            </a>
          )}
          {related.map((c) => (
            <button key={c.id} className="id-entry" onClick={() => show({ kind: "collaborations", item: c })}>
              <span>
                查看协作记录
                <small>
                  {c.partner && "与 " + c.partner + " · "}
                  {c.title}
                </small>
              </span>
              ›
            </button>
          ))}
        </>
      ) : (
        <>
          {!item.partner ? (
            <p>
              {item.date} · {item.contribution}
            </p>
          ) : (
            <>
              <p>
                {owner} 与 {item.partner}
                {item.date && " · " + item.date}
              </p>
              <dl className="pf-duties">
                <dt>{owner}</dt>
                <dd>{item.contribution}</dd>
                <dt>{item.partner}</dt>
                <dd>{item.partnerWork}</dd>
              </dl>
              {item.review && (
                <blockquote className="pf-quote">
                  <b>{item.partner}的评价</b>
                  {item.review}
                </blockquote>
              )}
            </>
          )}
          {work && (
            <button className="id-entry" onClick={() => show({ kind: "works", item: work })}>
              <span>
                查看作品<small>{work.title}</small>
              </span>
              ›
            </button>
          )}
          {item.chat && (
            <a className="id-entry" href={"#messages/chat/" + item.chat}>
              回到原会话 <span>›</span>
            </a>
          )}
        </>
      )}
    </Sheet>
  );
}

export function Collection({ data, kind, manage, edit, items = data[kind] || [] }) {
  // A refreshed public collection can lose a work while its sheet is open.
  // Resolve the selection against the latest visible items on every render.
  const [selection, select] = useState(null);
  const show = (next) => select(next && { kind: next.kind, id: next.item.id });
  const selected =
    selection &&
    (selection.kind === kind ? items : data[selection.kind] || []).find((item) => item.id === selection.id);
  const works = kind === "works";
  return (
    <>
      <div className={works ? "pf-gallery" : "pf-history"}>
        {items.map((item) => (
          <article key={item.id}>
            <button
              className={"pf-open" + (works && !item.preview ? " pf-cover" : "")}
              onClick={() => show({ kind, item })}
            >
              {works ? (
                <>
                  <span className="pf-art">
                    <Art work={item} />
                  </span>
                  <strong>{item.title}</strong>
                  {!manage && items.length === 1 && !item.preview && (
                    <span className="pf-by">{item.summary}</span>
                  )}
                </>
              ) : (
                <>
                  <strong>{item.title}</strong>
                  <span className="pf-by">
                    {item.partner ? "与 " + item.partner + " 合作" : item.contribution}
                    {item.date && " · " + item.date}
                  </span>
                  {item.review && (
                    <span className="pf-comment">
                      <b>{item.partner}的评价</b>
                      {item.review}
                    </span>
                  )}
                </>
              )}
            </button>
            {works && manage && (
              <div className="pf-controls">
                <label>
                  <input
                    type="checkbox"
                    checked={item.shared}
                    onChange={() => manage(kind, item.id)}
                    aria-label={item.title + "在主页展示"}
                  />
                  主页展示
                </label>
                {edit && <button onClick={() => edit(item)}>编辑</button>}
              </div>
            )}
          </article>
        ))}
      </div>
      {!items.length && (
        <p>
          暂时没有{works && !manage ? "公开的" : ""}
          {works ? "作品" : "协作记录"}。
        </p>
      )}
      {selected && (
        <Detail
          privateHistory={!works || !!manage}
          data={data}
          selected={{ kind: selection.kind, item: selected }}
          show={show}
          close={() => show(null)}
        />
      )}
    </>
  );
}
