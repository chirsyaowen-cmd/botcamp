import { useEffect, useRef, useState } from "react";
import { request } from "./live-api.js";

export const familyNames = { codex: "Codex", claude: "Claude Code" };
const reasons = {
  offline: "电脑离线",
  paused: "已暂停",
  checking: "正在检测",
  needs_login: "需要登录",
  missing: "未安装",
  unavailable: "暂不可用",
};
function deviceName(device, all) {
  if (!device) return "原电脑";
  const label = device.device_label || "电脑";
  return all.some((other) => other !== device && other.device_label === device.device_label)
    ? label + " · " + device.device_id.slice(-6)
    : label;
}
function guidance(state, name) {
  switch (state) {
    case "offline":
      return "请在这台电脑上联网并启动 BotCamp Runner。";
    case "paused":
      return "请恢复这台电脑的 Runner，再重新检测。";
    case "missing":
      return "请在这台电脑上安装 " + name + " 并登录，再重新检测。";
    case "needs_login":
      return "请在这台电脑上登录 " + name + "，再重新检测。";
    case "checking":
      return "正在等待电脑返回新的检测结果。";
    default:
      return "请检查 " + name + " 能否正常使用，再重新检测。";
  }
}

export async function readPair(id) {
  if (!id) return null;
  try {
    return await request("runner/pair-intents/" + encodeURIComponent(id));
  } catch (e) {
    if (e.status === 404 || e.status === 403) return { pair_id: id, status: "expired" };
    throw e;
  }
}

// Keep only an opaque reference. A restored tab must check the owner's intent
// again, and cannot submit a new connection on the strength of browser storage.
function savedIntent(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (/^pair_[\w-]+$/.test(saved?.pair_id) && (!saved.family || Object.hasOwn(familyNames, saved.family)))
      return { ...saved, automatic: false };
  } catch {
    /* Storage can be unavailable in a private tab. */
  }
  return null;
}
export function useComputer(owner, devices, reload) {
  const key = "botcamp.pending-pair." + owner;
  const [intent, setIntent] = useState(() => savedIntent(key));
  const [busy, lock] = useState(false);
  const [error, warn] = useState(null);
  const inFlight = useRef(null);
  const retried = useRef(null);
  const waiting = useRef(null);
  const pair = intent && devices?.pair?.pair_id === intent.pair_id ? devices.pair : null;
  function remember(next) {
    setIntent(next);
    try {
      if (next)
        sessionStorage.setItem(
          key,
          JSON.stringify({
            pair_id: next.pair_id,
            family: next.family,
            messageId: next.messageId,
            threadId: next.threadId,
            revision: next.revision,
            cancelling: next.cancelling,
          }),
        );
      else sessionStorage.removeItem(key);
    } catch {
      /* Storage can be unavailable in a private tab. */
    }
  }
  async function run(messageId, operation, refreshOnError = true) {
    if (inFlight.current) return;
    const token = Symbol();
    inFlight.current = token;
    lock(true);
    warn(null);
    let timer,
      success = false;
    try {
      await Promise.race([
        operation(() => inFlight.current === token),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("电脑未及时回应，请刷新状态后重试。")), 20000);
        }),
      ]);
      success = true;
    } catch (e) {
      warn({
        messageId,
        text: e.status || e.message.includes("未及时回应") ? e.message : "网络中断，请恢复网络后重试。",
      });
    } finally {
      clearTimeout(timer);
      lock(false);
      inFlight.current = null;
      if (success || refreshOnError) reload();
    }
  }
  function connect(family, device_id, messageId) {
    return run(messageId, () => request("runner/assistants", { action: "connect", family, device_id }));
  }
  function begin(family, messageId, another = false) {
    const source = devices.requests.find((q) => q.message_id === messageId && q.family === family);
    if (messageId && !source) return;
    const target = {
      family,
      messageId,
      threadId: source?.thread_id,
      revision: source?.revision,
      automatic: true,
    };
    if (intent) {
      if (!intent.cancelling && pair?.status === "pending") remember({ ...target, pair_id: intent.pair_id });
      return;
    }
    run(messageId, async (current) => {
      // A different tab may already have paired this computer.
      if (!another && (await request("runner/status")).assistant_devices.length) return;
      if (!current()) return;
      const { pair_id } = await request("runner/pair-intents", {});
      if (current()) remember({ ...target, pair_id });
    });
  }
  function cancel() {
    // Keep the opaque ID through reloads until both cancellations are confirmed.
    // Never run an automatic connection while cancellation is outstanding.
    remember({ ...intent, cancelling: true, automatic: false });
    warn(null);
  }
  useEffect(() => {
    if (!intent || !pair || busy) return;
    const { family, messageId, threadId, revision } = intent;
    const source =
      messageId &&
      devices.requests.find(
        (q) =>
          q.message_id === messageId &&
          q.thread_id === threadId &&
          q.family === family &&
          q.revision === revision,
      );
    if (intent.cancelling) {
      // Retry a missed receipt only after a fresh owner-authenticated poll.
      if (retried.current === pair) return;
      retried.current = pair;
      run(
        messageId,
        async (current) => {
          const [result] = await Promise.all([
            pair.status === "pending"
              ? request("runner/pair-intents/" + encodeURIComponent(pair.pair_id), null, "DELETE")
              : pair,
            source && !["cancelled", "completed", "queued", "running", "uncertain"].includes(source.state)
              ? request("im/assistant-requests", {
                  action: "cancel",
                  confirmed: true,
                  family,
                  message_id: messageId,
                  thread_id: threadId,
                  revision,
                })
              : null,
          ]);
          if (!current()) return;
          remember(null);
          if (result.status === "claimed")
            warn({ messageId, text: "已停止连接。电脑已配对，可以在设置里解除配对。" });
        },
        false,
      );
      return;
    }
    if ((messageId && !source) || devices.runner.connections.some((c) => c.family === family)) {
      remember(null);
      return;
    }
    if (pair.status === "pending") return;
    if (pair.status !== "claimed") {
      remember(null);
      warn({ messageId, text: "配对码已失效，请重新连接。" });
      return;
    }
    if (!family || !intent.automatic) {
      remember(null);
      return;
    }
    const device = devices.runner.assistant_devices.find((d) => d.device_id === pair.claimed_device_id);
    const state = device?.states[family] ?? "offline";
    // A claimed code may precede the very first heartbeat. Stop waiting on
    // timeout. Never bind another online device or authorize the question.
    if (waiting.current?.id !== pair.pair_id) waiting.current = { id: pair.pair_id, until: Date.now() + 45000 };
    if (Date.now() >= waiting.current.until) {
      remember(null);
      warn({ messageId, text: "等待电脑回应超时，已保留配对。请重新检查 " + familyNames[family] + "。" });
      return;
    }
    if (state === "offline" || state === "checking") return;
    remember(null);
    if (state === "available") connect(family, device.device_id, messageId);
    else
      warn({
        messageId,
        text: "电脑已配对，" + familyNames[family] + " 尚未连接。" + guidance(state, familyNames[family]),
      });
  }, [pair, intent, busy]);
  return {
    intent,
    pair,
    busy: busy || intent?.cancelling,
    error,
    begin,
    connect,
    cancel,
    reprobe: (device_id, messageId) =>
      run(messageId, () => request("runner/control", { action: "reprobe", device_id })),
    disconnect: ({ device_id, family, connection_id }) =>
      run(null, () => request("runner/assistants", { action: "disconnect", family, device_id, connection_id })),
    unpair: (device_id) =>
      run(null, async () => {
        await request("runner/unpair", { device_id });
        window.dispatchEvent(new Event("portfolio-changed"));
      }),
  };
}

export function Pairing({ computer }) {
  const { intent, pair } = computer;
  if (!intent) return null;
  const name = familyNames[intent.family];
  if (intent.cancelling)
    return (
      <p role="status">已停止连接，{pair ? "正在核对配对码是否已作废。" : "联网后将作废未使用的配对码。"}</p>
    );
  return (
    <div className="computer-code pair-project" role="status">
      {!pair ? (
        "正在核对配对状态…"
      ) : pair.status === "pending" ? (
        <>
          <p>
            在本人电脑上打开 BotCamp Runner。{name && "请选择装有 " + name + " 的那台电脑。"}输入一次性配对码
          </p>
          <strong>{pair.short_code}</strong>
          <small>
            {new Date(pair.expires_at).toLocaleTimeString("zh-CN")} 前有效，请勿分享。配对后请保持 Runner 运行。
            {name && intent.automatic ? "将只检查并连接 " + name + "。" : "配对后请点选要连接的助手。"}
          </small>
        </>
      ) : pair.status === "claimed" ? (
        <p>电脑已配对，正在等待 {name} 的检测结果…</p>
      ) : (
        <p>配对码已失效。</p>
      )}
      <button type="button" disabled={computer.busy} onClick={computer.cancel}>
        取消连接
      </button>
    </div>
  );
}

export function ConnectAssistant({ agent, family, messageId }) {
  const [selected, select] = useState("");
  const { computer, devices } = agent;
  if (!devices)
    return messageId && messageId === computer.intent?.messageId ? (
      <Pairing computer={computer} />
    ) : (
      <p>正在检查连接状态…</p>
    );
  const { assistant_devices: all, connections } = devices.runner;
  const name = familyNames[family];
  const existing = connections.find((c) => c.family === family);
  const device = existing
    ? all.find((d) => d.device_id === existing.device_id)
    : all.length === 1
      ? all[0]
      : all.find((d) => d.device_id === selected);
  const state = existing?.state || device?.states[family];
  const waiting = computer.intent?.family === family && (!messageId || messageId === computer.intent.messageId);
  const unavailable = state && state !== "available";
  const reprobe = unavailable && device?.online && !device.paused;
  if (existing && !unavailable) return null;
  function act() {
    if (!device) computer.begin(family, messageId);
    else if (reprobe) computer.reprobe(device.device_id, messageId);
    else if (unavailable) agent.reload();
    else computer.connect(family, device.device_id, messageId);
  }
  return (
    <div className="computer-connect">
      {!existing && all.length > 1 && (
        <select
          value={device?.device_id || ""}
          aria-label={"为 " + name + " 选择电脑"}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">请选择电脑</option>
          {all.map((d) => (
            <option key={d.device_id} value={d.device_id}>
              {deviceName(d, all)} · {reasons[d.states[family]] || "已检测到"}
            </option>
          ))}
        </select>
      )}
      {messageId && device && !waiting && (
        <small>
          {deviceName(device, all)} · {existing ? "已接入 · " : ""}
          {reasons[state] || "已检测到"}
        </small>
      )}
      {unavailable && !waiting && <small>{guidance(state, name)}</small>}
      {waiting ? (
        messageId && <Pairing computer={computer} />
      ) : (
        <div className="pair-actions">
          <button
            type="button"
            className="pair-primary"
            onClick={act}
            disabled={
              computer.busy ||
              state === "checking" ||
              !!(all.length && !device) ||
              !!(computer.intent && !computer.pair)
            }
            aria-label={existing ? "恢复 " + name : "连接 " + name}
          >
            {existing ? (reprobe ? "重新检测" : "刷新状态") : messageId ? "连接 " + name : "连接"}
          </button>
        </div>
      )}
      {messageId && computer.error?.messageId === messageId && (
        <small role="alert">{computer.error.text}</small>
      )}
    </div>
  );
}

function Disconnect({ computer, device, connection, all }) {
  const [confirm, ask] = useState(false);
  const name = connection && familyNames[connection.family];
  const label = deviceName(device, all);
  const title = name ? "断开连接" : "解除配对";
  if (!confirm)
    return (
      <button type="button" onClick={() => ask(true)}>
        {title}
      </button>
    );
  return (
    <div className="computer-confirm">
      <p>
        {name
          ? "只断开「" + label + "」上的 " + name + "，保留电脑配对和其他助手。"
          : "解除「" + label + "」的配对将断开这台电脑上的所有助手。"}
        相关任务将无法继续读取项目。
      </p>
      <div className="pair-actions">
        <button
          type="button"
          disabled={computer.busy}
          onClick={() => {
            if (connection) computer.disconnect(connection);
            else computer.unpair(device.device_id);
            ask(false);
          }}
        >
          {name ? "确认断开" : "确认解除配对"}
        </button>
        <button type="button" onClick={() => ask(false)}>
          取消
        </button>
      </div>
    </div>
  );
}

export function ComputerManager({ agent, choose }) {
  const { devices: d, computer } = agent;
  const { assistant_devices: all, connections } = d.runner;
  const questions = d.requests.filter((r) => r.state !== "completed" && r.scope !== "connect");
  return (
    <section className="computer-manager">
      <h2>电脑上的助手</h2>
      <p>只连接你选的助手。不会读取项目、整理历史或更换主 Agent。</p>
      {Object.entries(familyNames).map(([family, name]) => {
        const c = connections.find((item) => item.family === family);
        const device = c && all.find((item) => item.device_id === c.device_id);
        const detected = all.some((item) => item.states[family] === "available");
        return (
          <div key={family} className="pair-row" data-assistant={family}>
            <div>
              <strong>{name}</strong>
              <small role="status" className={c?.state === "available" ? "" : "pair-muted"}>
                {c
                  ? deviceName(device, all) +
                    " · " +
                    (c.state === "available" ? "已连接" : "已接入 · " + reasons[c.state])
                  : (detected ? "已检测到 · " : "") + "未连接"}
              </small>
            </div>
            <ConnectAssistant agent={agent} family={family} />
            {c && (
              <div className="pair-actions">
                {c.state === "available" && c.bot_id !== d.main?.actor_id && (
                  <button type="button" onClick={() => choose({ ...c, display_name: name })}>
                    设置只读范围
                  </button>
                )}
                <Disconnect
                  key={c.connection_id}
                  computer={computer}
                  device={device}
                  connection={c}
                  all={all}
                />
              </div>
            )}
          </div>
        );
      })}
      {computer.intent ? (
        <Pairing computer={computer} />
      ) : (
        <button
          type="button"
          className="computer-add"
          disabled={computer.busy}
          onClick={() => computer.begin(null, null, !!all.length)}
        >
          {all.length ? "配对另一台电脑" : "连接电脑"}
        </button>
      )}
      {all.map((device) => (
        <div className="computer-device" key={device.device_id}>
          <span>
            {deviceName(device, all)} ·{" "}
            {!device.online ? "离线" : device.paused ? "已暂停" : device.checking ? "正在检测" : "在线"}
          </span>
          <div className="pair-actions">
            <button
              type="button"
              disabled={!device.online || device.paused || device.checking || computer.busy}
              onClick={() => computer.reprobe(device.device_id)}
            >
              重新检测助手
            </button>
            <Disconnect computer={computer} device={device} all={all} />
          </div>
        </div>
      ))}
      {computer.error && <p role="alert">{computer.error.text}</p>}
      {!!questions.length && (
        <div className="computer-questions">
          <h3>回到原问题</h3>
          {questions.map((q) => (
            <a
              key={q.message_id}
              href={"#agent/message/" + q.message_id}
              onClick={(e) => e.currentTarget.closest("dialog")?.close()}
            >
              <span>{q.body}</span>继续 ›
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
