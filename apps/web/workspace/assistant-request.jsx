import { useRef, useState } from "react";
import { request } from "./live-api.js";
import { ConnectAssistant, familyNames, Pairing } from "./live-computer.jsx";

const notes = {
  cancelled: "已取消，原问题已保留。不会自动执行。",
  declined: "暂未允许，原问题已保留。",
  revoked: "已撤销授权。已开始的调用可能仍会产生费用。",
  expired: "授权已过期或设备已变化，没有收到有效结果。",
  failed: "未收到有效结果。请检查项目路径和这台电脑的文本模型配置。",
  uncertain: "执行回执尚未核实。请先在电脑上核对执行和费用，不会重复派发。",
};

export function AssistantRequest({ agent, message }) {
  const item = agent.devices?.byMessage.get(message.message_id);
  if (!item || item.thread_id !== message.thread_id)
    return agent.computer.intent?.messageId === message.message_id ? (
      <Pairing computer={agent.computer} />
    ) : null;
  const connection = agent.devices.runner.connections.find((c) => c.family === item.family);
  // A different connection or revision needs a fresh decision, including path.
  return <Decision key={item.revision + "-" + connection?.connection_id} {...{ agent, item, connection }} />;
}

function Decision({ agent, item, connection }) {
  const [directory, edit] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const sending = useRef(false);
  const { family, state, message_id, thread_id, revision, scope } = item;
  const name = familyNames[family];
  const project = scope === "week_commits";
  const active = state === "queued" || state === "running";
  const available = connection?.state === "available";
  const projectName = directory.trim().split(/[\\/]/).filter(Boolean).at(-1);
  const pairing = agent.computer.intent?.messageId === message_id;
  const target = agent.devices.runner.assistant_devices.find(
    (d) => d.device_id === (active ? item.device_id : connection?.device_id),
  );
  async function respond(action) {
    if (sending.current) return;
    sending.current = true;
    wait(true);
    warn("");
    try {
      await request("im/assistant-requests", {
        action,
        message_id,
        thread_id,
        family,
        revision,
        confirmed: true,
        ...(action === "allow"
          ? { connection_id: connection.connection_id, ...(project ? { directory: directory.trim() } : {}) }
          : {}),
      });
    } catch (e) {
      warn(e.status ? e.message : "没有收到回执，正在核对进度。请勿重复发送问题。");
    } finally {
      sending.current = false;
      wait(false);
      agent.reload();
    }
  }
  if (state === "completed")
    return (
      <small className="assistant-receipt">
        {scope === "connect" ? name + " 已连接，未授权项目访问。" : name + " 已回复 · 本次授权已结束"}
      </small>
    );
  return (
    <section className="assistant-request" aria-label={name + " · 原问题"}>
      {notes[state] && (
        <p role="status">
          {notes[state]}
          {project && ["expired", "failed", "uncertain"].includes(state) && "本周改动尚未核实。"}
        </p>
      )}
      {state === "uncertain" ? null : active ? (
        <>
          <strong>
            {name} · {state === "queued" ? "等待电脑领取" : "正在处理"}
          </strong>
          {state === "queued" && !available && (
            <small>电脑或助手暂不可用。可在授权到期前恢复连接，或撤销本次授权。</small>
          )}
          <small>
            {item.directory || "仅本条问题"} · {new Date(item.expires_at).toLocaleTimeString("zh-CN")} 前有效
          </small>
          <button disabled={busy} onClick={() => respond("revoke")}>
            撤销授权
          </button>
        </>
      ) : !available ? (
        <>
          {!pairing && <strong>{connection ? name + " 暂不可用" : "需要连接 " + name}</strong>}
          {!pairing && !connection && <small>只连接这位助手。查看项目需要单独允许。</small>}
          <ConnectAssistant agent={agent} family={family} messageId={message_id} />
          {!pairing && !connection && state === "pending" && (
            <button disabled={busy || agent.computer.busy} onClick={() => respond("cancel")}>
              暂不连接
            </button>
          )}
        </>
      ) : scope === "connect" ? (
        <strong>{name} 已连接</strong>
      ) : (
        <>
          <strong>
            {name} 已连接 · {target?.device_label || "电脑"} {connection.device_id.slice(-6)}
          </strong>
          {project ? (
            <label>
              Git 项目根目录
              <input
                aria-label="Git 项目根目录"
                autoComplete="off"
                placeholder="填写这台电脑上的绝对路径"
                value={directory}
                disabled={busy}
                onChange={(event) => edit(event.target.value)}
              />
              <small>
                仅为回答原问题，读取{projectName ? "「" + projectName + "」" : "该项目"}
                当前分支本周一至授权时的提交编号、时间和标题，最多 100 条。不读取文件内容或其他工作记录。
              </small>
            </label>
          ) : (
            <p>只发送这条问题，不读取项目文件或聊天历史。</p>
          )}
          <small>
            使用这台电脑为 {name} 配置的纯文本模型。授权后 10 分钟内限 1 次。平台免费，模型费用由服务商结算。
          </small>
          <div className="pair-actions">
            <button
              className="pair-primary"
              disabled={busy || (project && !directory.trim())}
              onClick={() => respond("allow")}
            >
              本任务内允许
            </button>
            {state !== "declined" && (
              <button disabled={busy} onClick={() => respond("decline")}>
                暂不允许
              </button>
            )}
          </div>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
