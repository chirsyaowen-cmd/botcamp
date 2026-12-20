import { useState } from "react";

export function EndReason({ reason, count }) {
  return (
    <span className="intent-meta">
      {reason === "found" ? "已找到人" : reason === "expired" ? "到期未找到" : "已停止寻找"}
      {reason === "found" && (count > 0 ? " · 主 Agent 已礼貌结束 " + count + " 段预聊" : " · 未发送结束消息")}
    </span>
  );
}

export function FinishSearch({ candidates = [], busy, finish, children }) {
  const [step, show] = useState("");
  const [selection, select] = useState("");
  const found = step === "found";
  const peer = candidates.find((c) => c.matchId === selection);
  if (!step)
    return (
      <div className="intent-grant-actions">
        {children}
        <button disabled={busy} onClick={() => show("found")}>
          已经找到了
        </button>
        <button disabled={busy} onClick={() => show("stop")}>
          停止寻找
        </button>
      </div>
    );
  return (
    <section className="intent-form" aria-label="结束寻找">
      {found ? (
        <>
          {candidates.length ? (
            <div className="prechat-grant">
              <label>
                选择已谈妥的人
                <select value={selection} disabled={busy} onChange={(e) => select(e.target.value)}>
                  <option value="">请核实人选</option>
                  {candidates.map((c) => (
                    <option key={c.matchId} value={c.matchId}>
                      {c.alias}
                      {candidates.some((other) => other !== c && other.alias === c.alias)
                        ? " · " + c.matchId.slice(-6)
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : (
            <p>暂时无法核实人选。可以先停止寻找，不发结束消息。</p>
          )}
          {peer?.summary && (
            <p>
              {peer.alias} · {peer.summary}
            </p>
          )}
          {peer && (
            <p>
              确认后停止找人。主 Agent
              只向其他仍获准代聊的候选人礼貌告别，不透露你选了谁。已有群聊和好友关系不变。
            </p>
          )}
        </>
      ) : (
        <p>停止后不再匹配，也不发结束消息。以后可用原条件再次寻找。</p>
      )}
      <div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            show("");
            select("");
          }}
        >
          取消
        </button>
        {found && !candidates.length ? (
          <button disabled={busy} onClick={() => show("stop")}>
            停止寻找
          </button>
        ) : (
          <button
            className="intent-save"
            disabled={busy || (found && !peer)}
            onClick={() => finish(found ? selection : undefined)}
          >
            {found ? "确认已找到" : "确认停止寻找"}
          </button>
        )}
      </div>
    </section>
  );
}
