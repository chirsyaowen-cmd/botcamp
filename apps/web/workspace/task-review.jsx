import { useState } from "react";
import { taskCall } from "./task-api.js";

export function ReviewPermission({ consent: c, recovery, refresh }) {
  const [reads, setReads] = useState(3);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const waiting = recovery && recovery.state !== "settled";
  if (!c && !waiting) return null;
  async function respond(action) {
    if (busy) return;
    wait(true);
    warn("");
    try {
      await taskCall(
        "/v1/platform/im/review-consent",
        action === "cancel_recovery"
          ? { action, task_id: recovery.task_id, message_id: recovery.message_id }
          : { action, consent_id: c.consent_id, ...(action === "allow" ? { limit_reads: reads } : {}) },
      );
      refresh();
    } catch (e) {
      warn(e.message);
      refresh();
    } finally {
      wait(false);
    }
  }
  const active = c?.status === "allowed";
  return (
    <section className="task-permission" aria-label="任务读取许可">
      {c?.status === "pending" ? (
        <>
          <strong>允许 {c.assistant.split(" · @")[0]} 为这项任务只读资料吗？</strong>
          <p>
            {c.device} · {c.directory}
          </p>
          <p>
            {c.purpose}。仅本任务有效，最晚至{" "}
            {new Date(c.expires_at).toLocaleString("zh-CN", { hour12: false })}。
          </p>
          {c.change && <p className="review-change">{c.change}</p>}
          <label>
            {"使用你的助手额度，外部费用由服务商结算"} · 最多
            <select aria-label="允许读取次数" value={reads} onChange={(e) => setReads(Number(e.target.value))}>
              {[1, 3, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n} 次
                </option>
              ))}
            </select>
          </label>
          <div>
            <button disabled={busy} className="task-allow" onClick={() => respond("allow")}>
              本任务内允许
            </button>
            <button disabled={busy} onClick={() => respond("decline")}>
              暂不允许
            </button>
          </div>
        </>
      ) : active ? (
        <div>
          <span>
            {c.assistant.split(" · @")[0]} · 本任务已读 {c.used_reads}/{c.limit_reads} 次
          </span>
          <button disabled={busy} onClick={() => respond("revoke")}>
            撤销授权
          </button>
        </div>
      ) : c ? (
        <span>
          {{ expired: "许可已失效", revoked: "已撤销授权", declined: "未授权，未执行核对" }[c.status]}
        </span>
      ) : null}
      {waiting && (
        <div>
          <span>
            V{recovery.revision} · {recovery.state === "waiting" ? "等待电脑上线" : "正在查验执行记录"}
          </span>
          <button disabled={busy} onClick={() => respond("cancel_recovery")}>
            取消补查
          </button>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
