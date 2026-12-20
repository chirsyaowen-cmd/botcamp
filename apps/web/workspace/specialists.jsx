import { request } from "./live-api.js";
import { createContext, useContext, useState, useEffect, useRef } from "react";
import { AgentFace } from "./agent-face.jsx";
import { SpecialistPreview, SpecialistShare } from "./specialist-share.jsx";

const Context = createContext(null);
const uid = () => crypto.randomUUID();
const blank = () => ({
  name: "",
  description: "",
  methods: [],
  references: [],
  examples: [],
  memories: [],
  general: false,
  enabled: true,
  auto: true,
});
const hashShare = () => location.hash.match(/^#specialist\/([\w-]+)$/)?.[1];
const call = (action, fields) => request("specialists", { action, ...fields });

export function Specialists({ agent, children }) {
  const [catalog, set] = useState({ assistants: [] });
  const [modal, show] = useState(null);
  const [current, select] = useState(null);
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const pending = useRef(false);
  const serial = useRef(0);
  async function refresh() {
    const id = ++serial.current;
    const result = await call("list", {});
    if (id === serial.current) set(result);
  }
  useEffect(() => {
    // An assistant may have been created on another device while this chat was open.
    function sync() {
      if (!document.hidden && navigator.onLine) refresh().catch((e) => warn(e.message));
    }
    sync();
    const timer = setInterval(() => {
      if (location.hash === "#agent" && !pending.current && !catalog.assistants.length) sync();
    }, 6000);
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [!!catalog.assistants.length]);
  useEffect(() => {
    const preview = (e) => show({ type: "preview", id: e.detail });
    const navigate = () => {
      if (hashShare()) preview({ detail: hashShare() });
      else if (location.hash !== "#agent") {
        select(null);
        show(null);
      }
    };
    navigate();
    addEventListener("specialist-preview", preview);
    addEventListener("hashchange", navigate);
    return () => {
      removeEventListener("specialist-preview", preview);
      removeEventListener("hashchange", navigate);
    };
  }, []);
  async function run(fn) {
    if (pending.current) return;
    pending.current = true;
    lock(true);
    warn("");
    try {
      return await fn();
    } catch (e) {
      warn(e.message);
    } finally {
      pending.current = false;
      lock(false);
    }
  }
  function close() {
    warn("");
    show(null);
    if (hashShare()) location.replace("#agent");
  }
  function open(assistant, focus) {
    select({ ...assistant, focus });
    close();
    if (location.hash !== "#agent") location.hash = "agent";
    refresh().catch((e) => warn(e.message));
  }
  function read(id, focus) {
    run(async () => open((await call("read", { id })).assistant, focus));
  }
  function edit(id) {
    run(async () => show({ type: "edit", value: (await call("read", { id })).assistant }));
  }
  function promote(source) {
    run(async () => {
      const { task_id, artifact_id, revision, turn_id } = source;
      const result = await call("extract", { task_id, artifact_id, revision, turn_id });
      show({ type: "edit", value: { ...blank(), ...result }, source });
    });
  }
  function route(text) {
    return agent.send(text);
  }
  const value = {
    ...catalog,
    busy,
    error,
    run,
    show,
    close,
    open,
    edit,
    read,
    current,
    select,
    promote,
    route,
    agent,
    refresh,
  };
  return (
    <Context.Provider value={value}>
      {children}
      {modal ? (
        <Modal key={modal.type} close={close} busy={busy} error={error}>
          {modal.type === "list" && <List />}
          {modal.type === "edit" && <Edit {...modal} />}
          {modal.type === "handoff" && <Handoff target={modal.target} />}
          {modal.type === "share" && <h2>分享专属助手</h2>}
          {modal.type === "preview" && <h2>预览专属助手</h2>}
          {modal.type === "share" && <SpecialistShare assistant={modal.value} call={call} close={close} />}
          {modal.type === "preview" && (
            <SpecialistPreview id={modal.id} call={call} close={close} added={(a) => open(a)} />
          )}
        </Modal>
      ) : (
        error && (
          <button className="live-error" role="alert" onClick={() => warn("")}>
            {error} ×
          </button>
        )
      )}
    </Context.Provider>
  );
}

function Modal({ children, close, busy, error }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sp-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <button className="sp-close" disabled={busy} aria-label="关闭专属助手" onClick={close}>
        ×
      </button>
      <fieldset disabled={busy}>{children}</fieldset>
      {error && (
        <div className="sp-error" role="alert">
          {error}
        </div>
      )}
    </dialog>
  );
}
function Face({ name }) {
  return (
    <span className="pal-face">
      <AgentFace index={1 + (name.charCodeAt(0) % 3)} />
    </span>
  );
}
export function Switcher({ manage = false }) {
  const { show, refresh, run, assistants, current } = useContext(Context);
  if (!manage && !current && !assistants.length) return null;
  return (
    <button
      className={manage ? "account-row" : "pal-edit sp-switch"}
      onClick={() =>
        run(async () => {
          await refresh();
          show({ type: "list" });
        })
      }
    >
      {manage ? (
        <>
          <strong>专属助手</strong>
          <span>创建与管理 ›</span>
        </>
      ) : (
        "切换助手⌄"
      )}
    </button>
  );
}
export function SpecialistResults({ items }) {
  const { read } = useContext(Context);
  return items.map((t) => (
    <button key={t.turn_id} className="sp-pick" onClick={() => read(t.id, t.turn_id)}>
      查看{t.name}的原任务 ›
    </button>
  ));
}
export function SaveSpecialist({ source }) {
  const { promote } = useContext(Context);
  return (
    <button className="sp-link" onClick={() => promote(source)}>
      保存为专属助手
    </button>
  );
}

function List() {
  const { assistants, show, agent, read, edit, close, select, current } = useContext(Context);
  return (
    <>
      <h2>我的 Agent</h2>
      <p>切换对话不会更换代表你对外沟通的主 Agent。</p>
      <button
        className="sp-pick"
        onClick={() => {
          select(null);
          close();
          location.hash = "agent";
        }}
      >
        <span className="pal-face">
          <AgentFace index={agent.profile.face} />
        </span>
        <strong>{agent.profile.name}</strong>
        <small>主 Agent ›</small>
      </button>
      <h3>专属助手</h3>
      {assistants
        .filter((a) => !a.deleted)
        .map((a) => (
          <div className="sp-row" key={a.id}>
            <button className="sp-pick" onClick={() => read(a.id)}>
              <Face name={a.name} />
              <span>
                <strong>{a.name}</strong>
                <small>{a.id === current?.id ? "当前对话" : a.enabled ? a.description : "已停用"}</small>
              </span>
            </button>
            {a.enabled && (
              <button className="sp-link" onClick={() => show({ type: "handoff", target: a })}>
                交接
              </button>
            )}
            <button className="sp-link" onClick={() => edit(a.id)}>
              管理
            </button>
          </div>
        ))}
      {!assistants.some((a) => !a.deleted) && <p>在满意的任务稿件下点「保存为专属助手」，也可以从这里开始。</p>}
      <div className="sp-buttons">
        <button className="sp-primary" onClick={() => show({ type: "edit", value: blank() })}>
          ＋ 创建专属助手
        </button>
      </div>
      {assistants.some((a) => a.deleted) && <h3>只读历史</h3>}
      {assistants
        .filter((a) => a.deleted)
        .map((a) => (
          <button key={a.id} className="sp-pick" onClick={() => read(a.id)}>
            {a.name} · 已删除 ›
          </button>
        ))}
    </>
  );
}
function Lines({ label, items, onChange, max = 500 }) {
  return (
    <section>
      <h3>{label}</h3>
      {items.map((item, i) => (
        <div className="sp-row" key={i}>
          <textarea
            maxLength={max}
            aria-label={label + (i + 1)}
            value={item}
            rows={item.length > 80 ? 5 : 2}
            onChange={(e) => onChange(items.map((old, j) => (j === i ? e.target.value : old)))}
          />
          <button
            className="sp-link"
            aria-label={"移除" + label + (i + 1)}
            onClick={() => onChange(items.filter((_, j) => i !== j))}
          >
            移除
          </button>
        </div>
      ))}
      <button className="sp-link" onClick={() => onChange([...items, ""])}>
        ＋ 补充{label}
      </button>
    </section>
  );
}
function Edit({ value, source }) {
  const { open, show, run, refresh, select, engine, agent, close } = useContext(Context);
  const [form, change] = useState(value);
  const [confirm, ask] = useState(false);
  const [client_id] = useState(uid);
  const patch = (fields) => change({ ...form, ...fields });
  const { id, name, description, version, enabled, general, auto, engineId } = form;
  function save() {
    run(async () => {
      const lists = Object.fromEntries(
        ["methods", "references", "memories", "examples"].map((k) => [
          k,
          (form[k] || []).map((s) => s.trim()).filter(Boolean),
        ]),
      );
      const { assistant } = await call("save", {
        id,
        name,
        description,
        version,
        enabled,
        general,
        auto,
        engineId: engineId === engine?.id ? engineId : null,
        ...lists,
        confirmed: true,
        client_id,
        source: source?.turn_id
          ? { turn_id: source.turn_id }
          : source?.task_id
            ? { task_id: source.task_id, artifact_id: source.artifact_id, revision: source.revision }
            : undefined,
      });
      open(assistant);
    });
  }
  if (confirm)
    return (
      <>
        <h2>删除「{name}」？</h2>
        <p>
          将停止执行，删除助手、授权和专业记忆。会话、署名、成果和历史版本只读保留，可选稿交给其他助手。通用记忆和他人的副本不受影响。
        </p>
        <div className="sp-buttons">
          <button onClick={() => ask(false)}>取消</button>
          <button
            className="sp-danger"
            onClick={() =>
              run(async () => {
                await call("delete", { id, version, confirmed: true });
                sessionStorage.removeItem("specialist.draft." + agent.account.actor.actor_id + "." + id);
                select(null);
                await refresh();
                show({ type: "list" });
              })
            }
          >
            确认删除
          </button>
        </div>
      </>
    );
  return (
    <>
      <h2>{id ? "管理专属助手" : source ? "确认提炼的经验" : "创建专属助手"}</h2>
      <p>
        {id
          ? "修改只对这位助手生效，专业记忆不会进入分享清单。"
          : "仅保存下方内容。原对话、文件和已有授权不会自动带入。"}
      </p>
      <label>
        名称
        <input value={name} maxLength={40} onChange={(e) => patch({ name: e.target.value })} />
      </label>
      <label>
        能力介绍
        <textarea
          value={description}
          maxLength={240}
          onChange={(e) => patch({ description: e.target.value })}
        />
      </label>
      <Lines label="工作方法" items={form.methods} onChange={(methods) => patch({ methods })} />
      <Lines
        label="参考资料"
        items={form.references}
        max={12000}
        onChange={(references) => patch({ references })}
      />
      {source && (
        <label>
          <input
            type="checkbox"
            checked={form.references.includes(source.text)}
            onChange={(e) =>
              patch({
                references: e.target.checked
                  ? [...form.references, source.text]
                  : form.references.filter((t) => t !== source.text),
              })
            }
          />
          附上本版原稿（仅自己可用）
        </label>
      )}
      {!!form.examples?.length && (
        <Lines label="使用示例" items={form.examples} max={1000} onChange={(examples) => patch({ examples })} />
      )}
      {id && <Lines label="专业记忆" items={form.memories} onChange={(memories) => patch({ memories })} />}
      <h3>使用权限</h3>
      <label>
        <input type="checkbox" checked={enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
        允许执行私人任务
      </label>
      <label>
        <input type="checkbox" checked={!!auto} onChange={(e) => patch({ auto: e.target.checked })} />
        允许主 Agent 自动分工，仅传当次指令
      </label>
      <label>
        <input type="checkbox" checked={general} onChange={(e) => patch({ general: e.target.checked })} />
        允许读取主 Agent 的通用表达偏好
      </label>
      {engine && engine.engine !== "builtin" && (
        <label>
          <input
            type="checkbox"
            checked={!!engine.id && engineId === engine.id}
            disabled={!engine.available && engineId !== engine.id}
            onChange={(e) => patch({ engineId: e.target.checked ? engine.id : null })}
          />
          允许使用 {engine.label} 处理稿件和偏好（可能产生费用）
        </label>
      )}
      <div className="sp-buttons">
        <button
          className="sp-primary"
          disabled={!name.trim() || (!description.trim() && (!id || !form.methods.some((t) => t.trim())))}
          onClick={save}
        >
          {id ? "保存修改" : "确认创建"}
        </button>
        {!id && (
          <button className="sp-link" onClick={close}>
            取消
          </button>
        )}
        {id && (
          <>
            <button className="sp-link" onClick={() => show({ type: "share", value: form })}>
              分享助手
            </button>
            <button className="sp-danger" onClick={() => ask(true)}>
              删除助手
            </button>
          </>
        )}
      </div>
    </>
  );
}
function Handoff({ target }) {
  const { agent, run, open, close } = useContext(Context);
  const [client_id] = useState(uid);
  const [items, change] = useState(() => {
    const last = agent.thread.findLast(
      (m) => m.mine && !m.source && !m.preference && !m.key && /定位|目标读者|受众|背景|目标用户/.test(m.text),
    );
    return (
      last?.text
        .split(/[。！？\n]/)
        .filter((s) => /定位|目标读者|受众|背景|目标用户/.test(s) && !learnSensitive(s))
        .map((s) => s.slice(0, 180))
        .slice(-3) || []
    );
  });
  return (
    <>
      <h2>交接给{target.name}</h2>
      <p>从主 Agent 对话中整理的背景。核对后只发送下列内容，不传递整段聊天。</p>
      <Lines label="背景和资料" max={12000} items={items} onChange={change} />
      <div className="sp-buttons">
        <button onClick={close}>取消交接</button>
        <button
          className="sp-primary"
          disabled={!items.some((t) => t.trim())}
          onClick={() =>
            run(async () => {
              const r = await call("handoff", {
                id: target.id,
                items: items.filter((t) => t.trim()),
                confirmed: true,
                client_id,
              });
              open(r.assistant);
            })
          }
        >
          确认交接
        </button>
      </div>
    </>
  );
}
function learnSensitive(s) {
  return /密码|电话|密钥|隐私|私密|机密|@|https?:|\d{6}|token|secret/i.test(s);
}

export function AgentSurface({ children, onClose }) {
  const { current, route, busy } = useContext(Context);
  return current ? <Conversation key={current.id} onClose={onClose} /> : children(route, busy);
}
function Conversation({ onClose }) {
  const {
    current: a,
    agent,
    show,
    open,
    edit,
    run,
    busy,
    assistants,
    engine,
    error,
    select,
  } = useContext(Context);
  const key = "specialist.draft." + agent.account.actor.actor_id + "." + a.id;
  const [draft, write] = useState(() => (a.deleted ? "" : sessionStorage.getItem(key) || ""));
  const [quote, choose] = useState(null);
  const [proposal, ask] = useState("");
  const [learned, notify] = useState("");
  const [moving, move] = useState(null);
  const end = useRef();
  const retry = useRef();
  const writing = a.turns.find((t) => t.status === "running");
  useEffect(() => {
    const el = document.getElementById("sp-" + a.focus) || end.current;
    el?.scrollIntoView({ block: "nearest" });
  }, [a]);
  useEffect(() => {
    if (a.deleted) return;
    let active = true;
    // Re-read the owner-scoped record after a second tab changes a grant.
    // A poll must never navigate back to an assistant the owner has left.
    async function recheck() {
      try {
        const { assistant } = await call("read", { id: a.id });
        if (
          active &&
          (a.version !== assistant.version || writing || assistant.turns.length !== a.turns.length)
        ) {
          select((old) => (old === a ? assistant : old));
        }
      } catch {
        /* Auth changes are handled by request(). */
      }
    }
    const timer = setInterval(recheck, writing ? 1800 : 9000);
    addEventListener("focus", recheck);
    return () => {
      active = false;
      clearInterval(timer);
      removeEventListener("focus", recheck);
    };
  }, [a]);
  function update(text) {
    write(text);
    sessionStorage.setItem(key, text);
    ask("");
  }
  function send(consent) {
    if (!draft.trim() || busy || writing) return;
    run(async () => {
      const input = { id: a.id, text: draft.trim(), previous: quote?.id };
      const token = JSON.stringify(input);
      if (retry.current?.token !== token) retry.current = { token, client_id: uid() };
      const r = await call("turn", {
        ...input,
        consent,
        background: engine?.engine !== "builtin",
        client_id: retry.current.client_id,
      });
      if (r.proposal) return ask(r.proposal);
      notify(r.assistant.memories?.find((item) => !a.memories.includes(item)) || "");
      update("");
      choose(null);
      retry.current = null;
      open(r.assistant);
    });
  }
  return (
    <main className="pal-screen" aria-label="专属助手会话">
      <div className="pal-window">
        <header className="pal-header">
          <button className="pal-back sp-back" aria-label="返回" onClick={onClose}>
            ‹
          </button>
          <Face name={a.name} />
          <div className="pal-title">
            <h1>{a.name}</h1>
            <span>{a.deleted ? "已删除 · 只读历史" : "专属助手 · 私聊"}</span>
          </div>
          <Switcher />
          {!a.deleted && (
            <button className="pal-edit sp-manage" onClick={() => edit(a.id)}>
              管理
            </button>
          )}
        </header>
        <div className="pal-log" role="log">
          {!a.turns.length && (
            <div className="sp-start">
              <Face name={a.name} />
              <h2>{a.name}</h2>
              <p>{a.description}</p>
              <small>只处理私人任务。对外沟通请找主 Agent。</small>
              {a.examples?.map((s, i) => (
                <button className="sp-pick" onClick={() => update(s)} key={i}>
                  {s}
                </button>
              ))}
            </div>
          )}
          {a.turns.map((t, i) => (
            <section className="sp-turn" id={"sp-" + t.id} key={t.id}>
              <div className="pal-line own">
                <div className="pal-bubble">{t.input}</div>
              </div>
              <div className="pal-line">
                <Face name={a.name} />
                <div className="pal-bubble">
                  <small>
                    {t.author || a.name} · {t.summary}
                  </small>
                  <p>{t.output}</p>
                  {t.status === "done" && (
                    <>
                      {!a.deleted && (
                        <SaveSpecialist
                          source={{ turn_id: t.id, text: t.output, feedback: [a.name, t.input] }}
                        />
                      )}
                      <button className="sp-link" onClick={() => move({ ...t, transfer: uid() })}>
                        交给其他助手
                      </button>
                      {!a.deleted && (
                        <button className="sp-link" onClick={() => choose(t)}>
                          引用此稿
                        </button>
                      )}
                      <a
                        href={"data:text/plain;charset=utf-8," + encodeURIComponent(t.output)}
                        download={a.name + "-" + (i + 1) + ".txt"}
                      >
                        下载稿件 ↓
                      </a>
                    </>
                  )}
                  {t.status === "running" && (
                    <button
                      className="sp-link"
                      onClick={() =>
                        run(async () => {
                          open((await call("cancel", { id: a.id, turn_id: t.id, confirmed: true })).assistant);
                        })
                      }
                    >
                      取消执行
                    </button>
                  )}
                </div>
              </div>
            </section>
          ))}
          {busy && !writing && <p role="status">正在处理…</p>}
          <div ref={end} />
        </div>
        {moving && (
          <Modal close={() => move(null)} error={error} busy={busy}>
            <h2>交给其他助手继续改</h2>
            <p>仅交接选中的稿件。新稿单独保存，保留原版和署名。</p>
            <p className="sp-text">{moving.output}</p>
            {assistants
              .filter((r) => r.id !== a.id && r.enabled)
              .map((target) => (
                <button
                  className="sp-pick"
                  key={target.id}
                  onClick={() =>
                    run(async () => {
                      const result = await call("handoff", {
                        id: target.id,
                        previous: moving.id,
                        items: [moving.output],
                        confirmed: true,
                        client_id: moving.transfer,
                      });
                      open(result.assistant);
                    })
                  }
                >
                  确认交给{target.name}
                </button>
              ))}
            <button
              className="sp-link"
              onClick={() => {
                move(null);
                show({ type: "list" });
              }}
            >
              查看或创建助手
            </button>
          </Modal>
        )}
        <div className="pal-bottom">
          {a.deleted ? (
            <p className="sp-note">会话只读 · 仅保留历史与成果</p>
          ) : !a.enabled ? (
            <p>已停用，请在管理中重新授权。</p>
          ) : (
            <>
              {quote && (
                <button className="sp-link" onClick={() => choose(null)}>
                  引用「{quote.output.slice(0, 18)}…」 ×
                </button>
              )}
              {learned && a.memories.includes(learned) && (
                <button className="sp-learn" onClick={() => edit(a.id)}>
                  ✓ 已记住「{learned}」 · 查看或修改
                </button>
              )}
              {proposal && (
                <div className="sp-note">
                  涉及私人信息，是否记住「{proposal}」？
                  <button className="sp-link" onClick={() => send("skip")}>
                    仅本次
                  </button>
                  <button className="sp-link" onClick={() => send("save")}>
                    同意记住
                  </button>
                </div>
              )}
              <div className="sp-row sp-tools">
                <small>{engine?.label}</small>
                <button className="sp-link" onClick={() => edit(a.id)}>
                  专业记忆 · {a.memories.length}
                </button>
                <button className="sp-link" onClick={() => show({ type: "share", value: a })}>
                  分享助手
                </button>
              </div>
              <form
                className="pal-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  send();
                }}
              >
                <textarea
                  aria-label="专属助手消息"
                  placeholder={"发给" + a.name + "…"}
                  rows="2"
                  disabled={busy || !!writing}
                  value={draft}
                  onChange={(e) => update(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      send();
                    }
                  }}
                />
                <button disabled={busy || !!writing || !draft.trim()} aria-label="发送给专属助手">
                  ↑
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
