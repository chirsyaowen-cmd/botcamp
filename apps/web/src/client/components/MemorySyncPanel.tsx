import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import {
  memorySyncStatementLimit, memoryTextKey, reviewMemory, type MemorySyncAction, type MemorySyncView,
  type PersonalMemory, type PersonalRef, type SyncDraft, type SyncSource,
} from "@botcamp/contracts";
import { ApiHttpError, platformApi, resolveApiUrl } from "../api.js";
import { ConfirmSheet } from "./OpportunityKit.js";
import { basis, kinds } from "./PersonalMemoryImport.js";
import MemorySyncImport, { assistants, coverages, operations } from "./MemorySyncImport.js";

const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format;
const channels = { manual: "手动提交", connector: "接收密钥", mcp: "外部助手" };
type Send = (action: MemorySyncAction) => Promise<boolean>;

function Draft({ draft, archive, busy, send, error }: {
  draft: SyncDraft; archive: PersonalMemory[]; busy: boolean; send: Send; error: string;
}) {
  const { id, item } = draft;
  const [text, setText] = useState(item.text);
  const [ref, setRef] = useState<PersonalRef>();
  const [deleting, setDeleting] = useState(false);
  // Never bind a still-selected id to a newer version on background refresh.
  const target = ref && archive.find(row => row.id === ref.id && row.version === ref.version);
  const key=memoryTextKey(item.op==="add"?text:item.previous??"");
  const same=archive.filter(row=>memoryTextKey(row.text)===key);
  const retire = item.op === "retire";
  const review = reviewMemory(item.quote, text.trim());
  const enabled = !busy && !!text.trim() && text.trim().length <= memorySyncStatementLimit &&
    review.status !== "blocked" && (item.op === "add" || !!target);
  function accept() {
    if (!enabled) return;
    void send({ kind: "decide", decision: "accept", id, confirmed: true,
      ...(target ? { target: { id: target.id, version: target.version } } : {}),
      ...(!retire && text.trim() !== item.text ? { text: text.trim() } : {}) });
  }
  return <article className="v55-panel pa-card v55-form" data-testid="sync-draft">
    <h3>{operations[item.op]} · {kinds[item.kind]} · {assistants[draft.source]}</h3>
    <small>{channels[draft.channel]} · {basis[item.basis]} · {coverages[draft.coverage]}</small>
    <small>{date(draft.receivedAt)} 收到，{date(draft.expiresAt)} 过期</small>
    <div className="v55-soft v55-pre">草稿引文 · {item.quote}</div>
    {item.previous && <small className="v55-pre">草稿中的旧内容 · {item.previous}</small>}
    {!!same.length && <small>相同原话已在档案中 · {same.map(r=>r.source).join("、")}。
      {item.op==="add"?"可忽略重复草稿。":"请核对来源和版本后自行选择。"}</small>}
    {retire ? <p className="v55-pre">撤回说明 · {item.text}</p> : <label>准备存入私有档案的内容
      <textarea rows={3} data-testid="sync-text" value={text} autoComplete="off" spellCheck={false}
        disabled={busy} onChange={e => setText(e.target.value)} />
    </label>}
    {item.op !== "add" && <>
      <label>请选择要{operations[item.op]}的档案<select data-testid="sync-target" disabled={busy}
        value={target?.id ?? ""} onChange={e => {
          const row = archive.find(r => r.id === e.target.value);
          setRef(row && { id: row.id, version: row.version });
        }}>
        <option value="">{archive.length ? "请选择当前版本" : "没有可选的档案"}</option>
        {archive.map(row => <option key={row.id} value={row.id}>{kinds[row.kind]} · {row.source} · {row.text}</option>)}
      </select></label>
      {target && <p className="v55-soft v55-pre">已选档案 · {target.text}</p>}
      {target && item.previous && !same.includes(target) && <p className="v55-alert">所选档案与草稿中的旧内容不同，请再次核对。</p>}
      {ref && !target && <p className="v55-alert">原档案已更改，请重新选择。</p>}
      {target?.scope === "matching" && <small>此操作会停止相关匹配，已签约的履约记录保留。</small>}
    </>}
    {!retire && <small>仅自己可见，保存 30 天。用于匹配需另行授权。</small>}
    {text.trim().length > memorySyncStatementLimit && <small>最多 {memorySyncStatementLimit} 个字符。</small>}
    {review.issues.map((issue, i) => <p className={issue.blocking ? "v55-alert" : "v55-soft"} key={i}>
      {issue.message}。{issue.question}</p>)}
    <div className="v55-row">
      <button type="button" className="v55-primary" data-testid="sync-accept" disabled={!enabled}
        onClick={() => retire ? setDeleting(true) : accept()}>
        {retire ? "核对撤回" : item.op === "add" ? "保存到私有档案" : "确认替换"}
      </button>
      <button type="button" className="v55-link" data-testid="sync-dismiss" disabled={busy}
        onClick={() => void send({ kind: "decide", id, decision: "dismiss", confirmed: true })}>忽略</button>
    </div>
    {deleting && target && <ConfirmSheet title="从当前档案中删除这条资料？" label="确认撤回并删除"
      busy={busy} error={error} close={() => setDeleting(false)} confirm={accept}>
      <div className="v55-soft v55-pre">{target.text}</div>
      <p>删除后无法恢复。相关匹配将停止，已签约的履约记录保留。</p>
    </ConfirmSheet>}
  </article>;
}

function Connection({ view, busy, error, send, forget }: {
  view: MemorySyncView; busy: boolean; error: string; send: Send; forget: () => void;
}) {
  const [source, setSource] = useState<SyncSource>("chatgpt");
  const [days, setDays] = useState(7);
  const [confirm, setConfirm] = useState<"issue" | "revoke">();
  const expires = view.sources.find(info => info.source === source)?.connectionExpiresAt;
  const issuing = confirm === "issue";
  const endpoint = resolveApiUrl("/v1/memory-sync/inbox");
  const url = typeof window === "undefined" ? endpoint : new URL(endpoint, window.location.href).href;
  return <details className="v55-panel" data-testid="sync-advanced" onToggle={e => { if (!e.currentTarget.open) forget(); }}>
    <summary>可选 · 连接受信任的快捷指令</summary>
    <div className="v55-form pa-card">
      <p>接收密钥只能向本范围的待核对箱写入草稿，不能读取或批准档案。请勿把密钥发给聊天助手或放到提示词、网址中。</p>
      <small>仅向受信任的 HTTPS 地址或本机回环地址发送请求。POST 到 {url}，将密钥放入 Authorization 的 Bearer 请求头，正文为整理后的 JSON。</small>
      <div className="pa-modes">
        <label>接收来源<select data-testid="sync-connector-source" disabled={busy} value={source}
          onChange={e => { forget(); setSource(e.target.value as SyncSource); }}>
          {Object.entries(assistants).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>有效天数<input type="number" inputMode="numeric" data-testid="sync-days" disabled={busy}
          min={1} max={30} value={days || ""} onChange={e => setDays(Number(e.target.value))} /></label>
      </div>
      {expires && <small>有效至 {date(expires)}，重新生成会立即停用旧密钥。</small>}
      {view.writeKey && <label>接收密钥 · 仅显示一次，请保存到受信任的工具
        <textarea readOnly data-testid="sync-key" rows={3} autoComplete="off" spellCheck={false}
          onFocus={e => e.target.select()} value={view.writeKey} />
        <button type="button" onClick={forget}>隐藏密钥</button>
      </label>}
      <div className="v55-row">
        <button type="button" data-testid="sync-issue" disabled={busy || !Number.isInteger(days) || days < 1 || days > 30}
          onClick={() => setConfirm("issue")}>{expires ? "重新生成" : "生成接收密钥"}</button>
        {expires && <button type="button" data-testid="sync-revoke" disabled={busy}
          onClick={() => setConfirm("revoke")}>撤销接收授权</button>}
      </div>
    </div>
    {confirm && <ConfirmSheet title={issuing ? "生成接收密钥？" : "立即停用接收密钥？"}
      label={issuing ? "确认生成" : "确认撤销"} error={error} busy={busy} close={() => setConfirm(undefined)}
      confirm={async () => {
        if (await send(issuing ? { kind: "issue", source, days, confirmed: true } : { kind: "revoke", source, confirmed: true })) {
          setConfirm(undefined);
        }
      }}>
      <p>{assistants[source]} · {issuing ? "授权 " + days + " 天。持有者可提交草稿，原密钥将失效。" : "原密钥无法再提交草稿，已收到的草稿保留。"}</p>
    </ConfirmSheet>}
  </details>;
}

export default function MemorySyncPanel({ initialText, name, circleId, scopeName, archive, archiveBusy, archiveError, refresh, back }: {
  initialText: string; name: string; circleId: string | undefined; scopeName: string | null;
  archive: PersonalMemory[]; archiveBusy: boolean; archiveError: string; refresh: () => Promise<void>; back: (original: boolean) => void;
}) {
  const [view, setView] = useState<MemorySyncView>();
  const [dirty, setDirty] = useState(!!initialText);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<"clear" | "discard">();
  const sequence = useRef(0);
  const writing = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const top = () => scroller.current?.scrollTo({ top: 0 });
  const forget = useCallback(() => setView(current => current?.writeKey ?
    { pending: current.pending, sources: current.sources } : current), []);
  useEffect(() => {
    if (!view?.writeKey) return;
    const timeout = window.setTimeout(forget, 60_000);
    window.addEventListener("pagehide", forget);
    return () => { window.clearTimeout(timeout); window.removeEventListener("pagehide", forget); };
  }, [view?.writeKey, forget]);
  const request = useCallback(async (action: MemorySyncAction) => {
    if (writing.current) return false;
    writing.current = action.kind !== "list";
    const seq = ++sequence.current;
    setBusy(true); setError(""); setNotice(""); forget();
    try {
      const reply = await platformApi.memorySync(circleId ? { ...action, circleId } : action);
      if (seq !== sequence.current) return false;
      setView(reply);
      if (action.kind === "submit") {
        setNotice(action.packet.items.length ? "已提交。请在待核对箱逐条确认，重复内容会自动跳过。" : "已登记本次结果，档案保持不变。");
        top();
      }
      if (action.kind === "revoke") setNotice("已撤销接收授权。");
      if (action.kind === "decide") setNotice(action.decision === "accept" ? "已更新私有档案。" : "已忽略草稿。");
      return true;
    } catch (err) {
      if (seq !== sequence.current) return false;
      if (err instanceof ApiHttpError && [401, 403, 404].includes(err.status)) setView(undefined);
      setError(err instanceof Error ? err.message : "无法读取待核对箱，请稍后刷新。");
      top(); return false;
    } finally {
      if (seq === sequence.current) { setBusy(false); writing.current = false; }
    }
  }, [circleId, forget]);
  useEffect(() => {
    void request({ kind: "list" });
    return () => { ++sequence.current; };
  }, [request]);
  const send: Send = async action => {
    const ok = await request(action);
    if (ok && action.kind === "decide" && action.decision === "accept") await refresh();
    return ok;
  };
  const disabled = busy || archiveBusy;
  return <main className="bc-stage v55-home pa-home" data-testid="memory-sync">
    <header className="v55-toolbar">
      <button type="button" className="v55-link" data-testid="sync-back" disabled={disabled}
        onClick={() => dirty ? setDialog("discard") : back(false)}><ArrowLeft /> AI 档案</button>
      <div className="v55-row">
        <small>{name} · {scopeName ?? "当前圈子"}</small>
        <button type="button" className="v55-icon" aria-label="刷新待核对箱" data-testid="sync-refresh" disabled={disabled}
          onClick={() => { void request({ kind: "list" }); void refresh(); }}><RefreshCw /></button>
      </div>
    </header>
    <div className="v55-scroll" ref={scroller}>
      <div className="v55-content">
        <h1>记忆同步</h1>
        {notice && <p className="v55-quote" role="status">{notice}</p>}
        {(error || archiveError) && <p role="alert" className="v55-alert">{error || archiveError}</p>}
        <MemorySyncImport initialText={initialText} busy={disabled || !view || !!archiveError} setDirty={setDirty} top={top}
          useOriginal={() => back(true)} submit={packet => send({ kind: "submit", packet, confirmed: true })} />
        {view && <>
          <div className="v55-between">
            <h2>待核对箱 · {view.pending.length}</h2>
            {!!view.pending.length && <button type="button" className="v55-link" disabled={disabled}
              onClick={() => setDialog("clear")}>清空待核对箱</button>}
          </div>
          {!view.pending.length && <small>暂无待核对草稿。</small>}
          {view.pending.map(draft => <Draft key={draft.id} draft={draft} archive={archive} busy={disabled || !!archiveError}
            send={send} error={error} />)}
          {view.sources.map(info => info.receivedAt !== undefined &&
            <small key={info.source}>{assistants[info.source]} · 最近收到 {date(info.receivedAt)} · {info.coverage && coverages[info.coverage]}</small>)}
          <Connection view={view} busy={disabled} error={error} send={send} forget={forget} />
        </>}
      </div>
    </div>
    {dialog && <ConfirmSheet title={dialog === "clear" ? "清空当前范围内所有待核对草稿？" : "放弃本次同步？"}
      label={dialog === "clear" ? "确认清空" : "放弃同步"} busy={disabled} error={error} close={() => setDialog(undefined)}
      confirm={async () => {
        if (dialog === "discard") back(false);
        else if (await send({ kind: "clear", confirmed: true })) setDialog(undefined);
      }}>
      {dialog === "clear" ? "仅清空待核对箱，已存档案不受影响。" : "本机原文和未提交的选择会清空。"}
    </ConfirmSheet>}
  </main>;
}
