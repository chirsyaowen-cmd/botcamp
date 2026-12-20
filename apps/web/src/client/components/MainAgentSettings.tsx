import { useRef, useState } from "react";
import { Settings } from "lucide-react";
import { platformApi } from "../api.js";
import type { ActorView } from "../types.js";

export function MainAgentSettings() {
  const modal = useRef<HTMLDialogElement>(null);
  const [agents, setAgents] = useState<ActorView[]>([]);
  const [data, setData] = useState<Awaited<ReturnType<typeof platformApi.projectReviews>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "设置失败，请重试。"); }
    finally { setBusy(false); }
  }

  function open() {
    modal.current?.showModal();
    setData(undefined);
    void run(async () => {
      const [choices, config] = await Promise.all([platformApi.draftAgents(), platformApi.projectReviews()]);
      setAgents(choices.agents);
      setData(config);
    });
  }
  const others = data?.bots.filter(bot => bot.actor_id !== data.main?.actor_id) ?? [];
  return <>
    <button type="button" className="bc-btn sm ghost" title="主 Agent 设置" aria-label="主 Agent 设置"
      onClick={open} disabled={busy}><Settings size={16} /><span>主 Agent 设置</span></button>
    <dialog ref={modal} aria-label="主 Agent 设置" className="bc-main-settings">
      <header><strong>主 Agent 设置</strong>
        <button className="bc-btn sm ghost" onClick={() => modal.current?.close()}>关闭</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">处理中…</p>}
      {data && <fieldset disabled={busy}>
        <label>主 Agent
          <select value={data.main?.actor_id ?? ""} onChange={e => {
            const id = e.target.value;
            void run(async () => {
              await platformApi.openDraftAgent(id);
              setData(await platformApi.projectReviews());
            });
          }}>
            {!agents.some(a => a.actor_id === data.main?.actor_id) &&
              <option disabled value={data.main?.actor_id ?? ""}>{data.main?.display_name ?? "请选择"}</option>}
            {agents.map(a => <option key={a.actor_id} value={a.actor_id}>{a.display_name} · @{a.handle}</option>)}
          </select>
        </label>
        <p>切换主 Agent 会撤销原有的项目读取授权，并终止尚未完成的助手读取。</p>
        <strong>项目只读授权</strong>
        <p>仅限下一项需要核对的任务。助手在指定电脑上查看项目只读副本，收到核对问题和必要的引文，结论交给主 Agent 汇总。</p>
        {data.scopes.map(scope => <section key={scope.grant_id}>
          <b>{data.bots.find(b => b.actor_id === scope.bot_id)?.display_name} · {
            data.devices.find(d => d.device_id === scope.device_id)?.device_label ?? "设备已移除"}</b>
          <div>{scope.directory}</div>
          <div>{scope.task_id ? "已用于指定任务" : "待使用"} · 有效至 {new Date(scope.expires_at).toLocaleString()}</div>
          <button className="bc-btn sm" onClick={() => void run(async () => {
            setData(await platformApi.projectReviews({action: "revoke", grant_id: scope.grant_id}));
          })}>撤销授权</button>
        </section>)}
        {others.length && data.devices.length && data.main ?
          <form key={data.main.actor_id} onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const value = (name: string) => String(form.get(name) ?? "");
            const main = data.main;
            if (main) void run(async () => {
              setData(await platformApi.projectReviews({action: "grant", main_id: main.actor_id,
                bot_id: value("bot"), device_id: value("device"), directory: value("directory"),
                expires_at: new Date(value("expires")).toISOString()}));
            });
          }}>
            <label>项目助手<select name="bot" required>{others.map(b =>
              <option key={b.actor_id} value={b.actor_id}>{b.display_name} · {b.oar_runtime_family}</option>)}</select></label>
            <label>电脑<select name="device" required>{data.devices.map(d =>
              <option key={d.device_id} value={d.device_id}>{d.device_label} · {d.online ? "在线" : "离线"}</option>)}</select></label>
            <label>项目目录<input required name="directory" placeholder="电脑上的完整项目路径" /></label>
            <label>有效至<input required name="expires" type="datetime-local" /></label>
            <button className="bc-btn primary">保存并替换该助手的只读授权</button>
          </form> : <p>可通过「助手状态」连接电脑和其他项目助手。</p>}
      </fieldset>}
    </dialog>
  </>;
}
