import { useState, useCallback } from "react";
import { Sheet } from "./identity/Portfolio.jsx";
import { request, useAuthorizedRead } from "./live-api.js";

const labels = { open: "审核中", dismissed: "举报不成立，帖子保留", actioned_removed: "举报成立，帖子已下架" };
export function usePostReports(active, refresh) {
  const [version, tick] = useState(0);
  const [review, show] = useState(false);
  const loadMine = useCallback(() => request("moderation/reports"), [version]);
  const loadQueue = useCallback(() => request("moderation/queue"), [version]);
  const mine = useAuthorizedRead(active ? loadMine : null);
  const operator = !!mine?.data?.can_review;
  const queue = useAuthorizedRead(operator && review ? loadQueue : null);
  return {
    operator,
    records: mine?.data?.items || [],
    queue: queue?.data?.items,
    review,
    show,
    choices: queue?.data?.choices,
    error: mine?.error || queue?.error,
    submit: async (post, details) => {
      await request("moderation/report", {
        target_kind: "post",
        target_id: post.id,
        reason_category: "other",
        details,
      });
      tick((n) => n + 1);
    },
    decide: async (row, choice) => {
      try {
        await request("moderation/admin-action", {
          target_kind: "post",
          target_id: row.target_id,
          report_id: row.report_id,
          version: row.version,
          action: choice.action,
          feedback_code: choice.code,
          reason: choice.reason,
        });
      } finally {
        tick((n) => n + 1);
        refresh();
      }
    },
  };
}

export function ReportPost({ reports, post }) {
  const [open, show] = useState(false);
  const [note, write] = useState("");
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  if (!reports) return null;
  const record = reports.records.find((row) => row.target_id === post.id);
  async function submit(e) {
    e.preventDefault();
    if (busy || !note.trim()) return;
    lock(true);
    warn("");
    try {
      await reports.submit(post, note.trim());
      show(false);
      write("");
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="post-report">
      {record ? (
        <small role="status">{labels[record.status]}</small>
      ) : (
        <button onClick={() => show(true)}>举报</button>
      )}
      {open && (
        <Sheet title="举报帖子" close={() => show(false)}>
          <form className="pf-form" onSubmit={submit}>
            <strong>{post.title || post.summary.slice(0, 60)}</strong>
            <p>平台运营人员会人工核实，审核期间帖子照常展示。处理结果可在广场的「我的举报」查看。</p>
            <label>
              举报原因
              <textarea
                required
                maxLength={500}
                rows={4}
                placeholder="请说明具体问题，避免填写私人联系方式"
                value={note}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <div className="pf-end">
              <button className="tp-action" disabled={busy || !note.trim()}>
                提交举报
              </button>
            </div>
          </form>
        </Sheet>
      )}
    </div>
  );
}

function Decision({ reports, row, finish }) {
  const [code, pick] = useState("");
  const [busy, lock] = useState(false);
  const choice = reports.choices.find((c) => c.code === code);
  async function decide() {
    if (!choice || busy) return;
    lock(true);
    try {
      await reports.decide(row, choice);
      finish("已处理，举报人可以查看结果。");
    } catch (e) {
      finish(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="pf-form">
      {row.post.title && !row.post.body?.startsWith(row.post.title) && <h2>{row.post.title}</h2>}
      <div className="review-body">{row.post.body}</div>
      {row.post.quote && <blockquote>{row.post.quote}</blockquote>}
      <p>举报原因 · {row.details}</p>
      <label>
        处理结果和反馈原因
        <select value={code} onChange={(e) => pick(e.target.value)}>
          <option value="">核实后选择</option>
          {reports.choices.map((c) => (
            <option key={c.code} value={c.code}>
              {c.action === "dismiss" ? "不成立" : "成立"} · {c.reason}
            </option>
          ))}
        </select>
      </label>
      {choice && <p>反馈给举报人 · {choice.reason}</p>}
      <div className="pf-end">
        <button className="tp-action" disabled={busy || !choice} onClick={decide}>
          {choice?.action === "admin_remove" ? "确认下架" : "确认结案"}
        </button>
      </div>
    </div>
  );
}

export function ReportCenter({ reports }) {
  const [mine, show] = useState(false);
  const [message, notify] = useState("");
  if (!reports) return null;
  const { operator, records, error, review, show: openQueue, queue } = reports;
  const done = records.filter((r) => r.status !== "open");
  return (
    <div className="report-tools">
      <button onClick={() => show(true)}>我的举报{done.length ? " · " + done.length + " 条结果" : ""}</button>
      {operator && (
        <button
          onClick={() => {
            notify("");
            openQueue(true);
          }}
        >
          平台审核
        </button>
      )}
      {mine && (
        <Sheet title="我的举报" close={() => show(false)}>
          {error ? (
            <p role="alert">{error}</p>
          ) : records.length === 0 ? (
            <p className="empty">还没有举报记录</p>
          ) : (
            records.map((r) => (
              <div className="pf-form" key={r.report_id}>
                <strong>{labels[r.status]}</strong>
                {r.reason && <p>{r.reason}</p>}
                <p>我的说明 · {r.details}</p>
              </div>
            ))
          )}
        </Sheet>
      )}
      {review && operator && (
        <Sheet title="平台审核" close={() => openQueue(false)}>
          {message && <p role="status">{message}</p>}
          {error ? (
            <p role="alert">{error}</p>
          ) : !queue ? (
            <p>正在读取…</p>
          ) : !queue.length ? (
            <p className="empty">暂无待审核帖子</p>
          ) : (
            queue.map((r) => (
              <Decision reports={reports} key={r.report_id + (r.version || "")} row={r} finish={notify} />
            ))
          )}
        </Sheet>
      )}
    </div>
  );
}
