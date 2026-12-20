import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Download, ExternalLink, Import, LockKeyhole, RefreshCw, Trash2 } from "lucide-react";
import { exportMemory, isMemorySyncText, mergePersonalView, personalText, reviewMemory, type PersonalAction, type PersonalMemory, type PersonalRef, type PersonalView } from "@botcamp/contracts";
import MemorySyncPanel from "./MemorySyncPanel.js";
import PersonalMemoryImport, { basis, entry, Fields, kinds, type ImportStage } from "./PersonalMemoryImport.js";
import { ApiHttpError, platformApi, resolveApiUrl } from "../api.js";
import { ConfirmSheet, Sheet } from "./OpportunityKit.js";
import { MobileNotifications } from "./MobileNotifications.js";
import "../styles/personal-agent.css";

const withdrawal = "关联需求将停止匹配。已签约的履约记录保留，无法收回他人已保存的副本。";
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format;
const pageSize = 20;
type Dialog = { kind: "clear" | "discard" | "export" | "suggestions" } |
  { kind: "edit" | "grant" | "revoke" | "delete"; memory: PersonalMemory };
interface Props {
  name: string;
  scopeName: string | null;
  circleId?: string | undefined;
  sharedText: string | undefined;
  loadedShare?: () => void;
  back: () => void;
  match: (item: PersonalMemory) => void;
}

function Modify({ dialog, busy, error, close, send }: {
  dialog: Extract<Dialog, { memory: PersonalMemory }>; busy: boolean; error: string;
  close: () => void; send: (operation: PersonalAction) => void;
}) {
  const { memory, kind } = dialog;
  const [item, setItem] = useState(() => entry(memory, "private"));
  const { id, version } = memory;
  const grant = kind === "grant";
  const verb = grant ? "允许匹配" : kind === "revoke" ? "撤回" : "删除";
  const save = () => send({ kind: "replace", item: entry(item, grant ? "matching" : "private"), id, version, confirmed: true });
  const issue = kind === "edit" ? reviewMemory(item.text, item.text).issues.find(i => i.blocking) : undefined;
  const needsRewrite = fromSuggestion(memory) && item.text.trim() === memory.text;
  if (kind === "edit") return <Sheet title="编辑档案" busy={busy} error={error} close={close}>
    <form className="v55-form" onSubmit={e => { e.preventDefault(); if (!issue && !needsRewrite) save(); }}>
      <p>来源 · {memory.source}</p>
      <Fields index={1} item={item} change={setItem} />
      {issue && <p role="alert" className="v55-alert">{issue.message}。{issue.question}</p>}
      {needsRewrite && <small>请先用自己的话重新描述，保存后将移除建议的核验信息。</small>}
      <small>修改后有效期重新计算，资料恢复为私有。{memory.scope === "matching" && withdrawal}</small>
      <button className="v55-primary" disabled={!!issue || needsRewrite || busy}>保存修改</button>
    </form>
  </Sheet>;
  return <ConfirmSheet title={grant ? "允许用这条资料起草匹配需求？" : kind === "delete" ? "删除这条资料？" : "撤回这条资料的匹配授权？"}
    label={"确认" + verb} busy={busy} error={error} close={close}
    confirm={() => kind === "delete" ? send({ kind, id, version, confirmed: true }) : save()}>
    <div className="v55-soft v55-pre">{memory.text}</div>
    {grant && <>
      <p>{memory.basis === "inferred" ? "这条内容来自推断，请先确认准确。" : ""}只允许带入本人草稿。你还需要在智能匹配里核对可见范围、公开字段并确认发布。</p>
      <p>编辑、删除、过期或撤回授权都会停止相关匹配。</p>
    </>}
    {kind === "delete" && <p>删除后无法恢复。{memory.scope === "matching" && withdrawal}</p>}
    {kind === "revoke" && <p>资料将恢复为私有。{withdrawal}</p>}
    {kind !== "delete" && <p>当前有效期至 {date(memory.expiresAt)}，授权变更不延长有效期。</p>}
  </ConfirmSheet>;
}

export default function PersonalAgentPanel({ name, scopeName, circleId, sharedText, loadedShare, back, match }: Props) {
  const [data, setData] = useState<PersonalView>();
  const [importing, setImporting] = useState(!!sharedText);
  const [direct, setDirect] = useState(false);
  const [syncInput, setSyncInput] = useState(() => sharedText && isMemorySyncText(sharedText) ? sharedText : undefined);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [stage, setStage] = useState<ImportStage>(sharedText ? "draft" : "empty");
  // Keep only this editable copy once the chunk loads. Closing, clearing or
  // saving the import must not leave a second raw copy in the parent view.
  useEffect(() => {
    if (sharedText) loadedShare?.();
  }, [sharedText, loadedShare]);
  useEffect(() => { if (syncInput) setSyncInput(""); }, [syncInput]);
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const version = useRef(0);
  const sending = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const current = data?.items.filter(item => item.expiresAt > now) ?? [];
  const keyword = query.trim().toLowerCase();
  const visible = keyword ? current.filter(item =>
    [kinds[item.kind], item.source, item.text].some(t => t.toLowerCase().includes(keyword))) : current;
  const reviewing = stage === "review";
  const top = () => scroller.current?.scrollTo({ top: 0 });
  function reset() {
    setDirect(false);
    setQuery(""); setLimit(pageSize); setStage("empty"); setError(""); setNotice(""); setDialog(undefined); setImporting(false); top();
  }
  const request = useCallback(async (action: PersonalAction, previous?: PersonalView) => {
    if (sending.current) return;
    const reading = action.kind === "list" || action.kind === "suggestions";
    const seq = ++version.current;
    sending.current = !reading;
    setBusy(true); setError(""); setNotice("");
    try {
      if (action.kind === "save") for (const row of action.items) {
        personalText(row.text, 800);
        if (!Number.isInteger(row.days) || row.days < 1 || row.days > 365) {
          throw new Error("请为选中的资料填写 1 到 365 之间的整数天数。");
        }
      }
      if (action.kind === "replace") personalText(action.item.text, 800);
      // For small archives a full write response avoids extra database reads.
      // Keep the baseline in this component only. Home remounts it on a scope change.
      const incremental = previous && (action.kind === "list" || previous.items.length > pageSize);
      const original = circleId ? { ...action, circleId } : action;
      const wire = incremental ? { ...original, ifRevision: previous.revision,
        ...(previous.items.length > pageSize ? {
          known: previous.items.map(({ id, version }) => ({ id, version })),
        } : {}) } : original;
      // An escaped 30-entry import can approach the service request limit.
      // Never let optional projection hints crowd out a valid user selection.
      const reply = await platformApi.personalAgent(
        action.kind === "save" && JSON.stringify(wire).length > 60_000 ? original : wire);
      if (seq !== version.current) return;
      let next: PersonalView;
      try { next = mergePersonalView(incremental ? previous : undefined, reply, circleId); }
      catch (error) { setData(undefined); setDialog(undefined); throw error; }
      setData(next); setNow(Date.now());
      if (!reading) {
        reset();
        setNotice(next.notice ?? (action.kind === "save" ? "已保存，仅自己可见。" : "档案已更新。"));
      } else if (action.kind === "list" && !next.items.length) setImporting(true);
    } catch (err) {
      if (seq !== version.current) return;
      if (action.kind === "list" || (err instanceof ApiHttpError && [401, 403, 404].includes(err.status))) {
        setData(undefined); setDialog(undefined);
      }
      setError(err instanceof Error ? err.message : "未能读取档案，请刷新后再试。");
      top();
    } finally {
      if (seq === version.current) { sending.current = false; setBusy(false); }
    }
  }, [circleId]);
  const send = (action: PersonalAction) => request(action, data);
  useEffect(() => {
    void request({ kind: "list" });
    return () => { ++version.current; };
  }, [request]);
  useEffect(() => {
    if (!data?.items.length) return;
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [data]);

  const leave = () => {
    if (stage !== "empty") setDialog({ kind: "discard" });
    else if (importing && current.length) reset();
    else back();
  };
  const close = () => {
    if (dialog?.kind === "suggestions" && data?.suggestions) {
      const { suggestions: _, ...rest } = data;
      setData(rest);
    }
    setDialog(undefined); setError("");
  };
  if (syncInput !== undefined) return <MemorySyncPanel initialText={syncInput} name={name} circleId={circleId}
    scopeName={scopeName} archive={current} archiveBusy={busy} archiveError={error}
    refresh={() => send({ kind: "list" })} back={original => {
      reset(); setSyncInput(undefined); setImporting(original || !current.length); setDirect(original);
    }} />;
  return <main className="bc-stage v55-home pa-home" data-testid="personal-agent">
    <header className="v55-toolbar">
      <button type="button" className="v55-link" onClick={leave} disabled={busy}>
        <ArrowLeft /> {importing && current.length ? "已存档案" : "合作机会"}
      </button>
      <div className="v55-row">
        <small><LockKeyhole /> 仅自己可见 · {name}</small>
        <button type="button" className="v55-icon" aria-label="刷新档案" disabled={busy}
          onClick={() => void send({ kind: "list" })}><RefreshCw /></button>
      </div>
    </header>
    <div className="v55-scroll" ref={scroller}>
      <div className="v55-content">
        <div className="v55-between v55-heading">
          <h1>{reviewing ? "核对导入内容" : "AI 档案"}</h1>
          {!importing && !!data && <button className="v55-primary" type="button" disabled={busy} onClick={() => { reset(); setImporting(true); }}>
            <Import /> 导入摘要
          </button>}
        </div>
        {notice && <p className="v55-quote" role="status">{notice}</p>}
        {!dialog && error && <p className="v55-alert" role="alert">{error}</p>}
        {!data && busy && <p role="status">正在读取你的档案…</p>}
        {!data && !busy && <button onClick={() => void send({ kind:"list" })}>重新连接</button>}
        <div className="v55-between">
          <small>当前档案 · {scopeName ?? "此圈暂不支持智能匹配"}</small>
          {data && stage === "empty" && <div className="v55-row">
            <button className="v55-link" type="button" disabled={busy} onClick={() => {
              setDialog({ kind: "suggestions" }); void send({ kind: "suggestions" });
            }}>查看建议</button>
            {!importing && !!current.length && <button className="v55-link" type="button" disabled={busy}
              onClick={() => setDialog({ kind: "export" })}><Download /> 导出档案</button>}
          </div>}
        </div>
        {stage === "empty" && data && <button className="v55-soft pa-sync-entry" data-testid="open-memory-sync"
          type="button" disabled={busy} onClick={() => setSyncInput("")}>
          <RefreshCw /> 同步助手记忆 <ArrowRight />
        </button>}
        {importing && <PersonalMemoryImport archive={current} sharedText={sharedText} busy={busy || !data} top={top} onStage={setStage}
          initialDirect={direct} openSync={setSyncInput}
          clearError={() => setError("")} save={items => void send({ kind: "save", items, confirmed: true })} />}
        {!importing && data && <>
          <p>你有 {current.length} 条有效资料。允许匹配后可逐条用来起草需求，发布前仍要由你确认。</p>
          {(current.length > 4 || query) && <input type="search" placeholder="搜索内容、来源或类型"
            aria-label="搜索档案" autoComplete="off" spellCheck={false} value={query} onChange={e => { setQuery(e.target.value); setLimit(pageSize); }} />}
          {!!keyword && !visible.length && <p className="v55-empty">没有找到这条资料。</p>}
          {visible.slice(0, limit).map(item => <article className="v55-panel pa-card" key={item.id} data-testid="personal-memory">
            <div className="v55-between">
              <h3>{kinds[item.kind]}</h3>
              <span className="v55-pill" data-tone={item.scope === "matching" ? "green" : "muted"}>
                {item.scope === "matching" ? "已允许匹配" : "私有"}
              </span>
            </div>
            <p className="v55-pre">{item.text}</p>
            <small>{item.source} · {basis[item.basis]} · {item.evidence?.verified ? "平台记录可核验" : "未经平台核验"}</small>
            <small className="pa-dates"><span>更新于 {date(item.updatedAt)}</span><span>有效至 {date(item.expiresAt)}</span></small>
            <Evidence memory={item} />
            <div className="v55-row">
              {item.scope === "matching" ? <>
                <button className="v55-primary" disabled={busy || !scopeName} onClick={() => {
                  if (item.expiresAt <= Date.now()) { setNow(Date.now()); return; }
                  match(item);
                }}>去匹配 <ArrowRight /></button>
                <button disabled={busy} onClick={() => setDialog({ kind: "revoke", memory: item })}>撤回授权</button>
              </> : fromSuggestion(item) ? <small>如需用于匹配，请先编辑正文，改为自己的陈述。</small>
                : <button disabled={busy} onClick={() => setDialog({ kind: "grant", memory: item })}>允许匹配</button>}
              <button className="v55-link" disabled={busy} onClick={() => setDialog({ kind: "edit", memory: item })}>编辑</button>
              <button className="v55-link" disabled={busy} onClick={() => setDialog({ kind: "delete", memory: item })}>删除</button>
            </div>
          </article>)}
          {visible.length > limit && <button type="button" className="v55-link" onClick={() => setLimit(limit + pageSize)}>
            显示更多资料（还有 {visible.length - limit} 条）
          </button>}
          {!!current.length && !keyword && <button className="v55-link" disabled={busy} onClick={() => setDialog({ kind: "clear" })}>
            <Trash2 /> 清空档案
          </button>}
        </>}
        {!reviewing && <section className="pa-settings" aria-label="通知与外部助手">
          <MobileNotifications />
          {data?.remoteEnabled && <a href={resolveApiUrl("/v1/mcp/mobile/grants")} rel="noopener noreferrer" target="_blank">
            管理外部助手授权 <ExternalLink />
          </a>}
        </section>}
      </div>
    </div>
    {dialog?.kind === "export" && <ExportSheet items={current} circleId={circleId} close={close} />}
    {dialog?.kind === "suggestions" && <Sheet title="合作记录与偏好建议" busy={busy} error={error} close={close}>
      <div className="v55-form">
        <p>仅根据当前范围内的合作与反馈整理，采纳后保存为私有档案。关闭即可跳过。</p>
        {busy && <small role="status">正在处理…</small>}
        {!busy && !error && !data?.suggestions?.length && <p className="v55-empty">暂无可采纳的建议。</p>}
        {data?.suggestions?.map(suggestion => <article className="v55-soft pa-card" key={suggestion.id} data-testid="memory-suggestion">
          <h3>{kinds[suggestion.item.kind]}</h3>
          <p className="v55-pre">{suggestion.item.text}</p>
          <small>{suggestion.reason} · {date(suggestion.observedAt)} · 保存 {suggestion.item.days} 天</small>
          <button className="v55-primary" disabled={busy} onClick={() => {
            void send({ kind: "adopt", suggestionId: suggestion.id, confirmed: true });
          }}>采纳为私有档案</button>
        </article>)}
      </div>
    </Sheet>}
    {dialog && "memory" in dialog && <Modify dialog={dialog} busy={busy} close={close} send={send} error={error} />}
    {dialog?.kind === "discard" && <ConfirmSheet title="放弃本次导入？" label="放弃导入" busy={busy} error="" close={close}
      confirm={() => { reset(); if (!current.length) back(); }}>本机原文和未保存的修改会清空。</ConfirmSheet>}
    {dialog?.kind === "clear" && data && <ConfirmSheet title="清空当前范围的档案？" label="确认清空" busy={busy} error={error}
      close={close} confirm={() => void send({ kind: "clear", revision: data.revision, confirmed: true })}>
      将删除{scopeName ?? "本圈"}内的本人档案，无法恢复。{withdrawal}
    </ConfirmSheet>}
  </main>;
}

const origins = {
  original: "原文摘录", chat: "对话摘录", summary: "助手摘要", manual: "手动录入", transfer: "档案迁移",
  outcome: "合作记录", preference: "合作反馈", legacy: "早期档案", edit: "本人修订",
};
const events = { created: "新建", edited: "修订", linked: "合并来源", granted: "允许匹配", revoked: "撤回授权", adopted: "采纳建议", legacy: "原有档案" };

function fromSuggestion(item: PersonalMemory) {
  return item.evidence?.origin === "outcome" || item.evidence?.origin === "preference";
}

function Evidence({ memory }: { memory: PersonalMemory }) {
  const { evidence, history } = memory;
  if (!evidence && !history?.length) return null;
  return <details className="pa-evidence">
    <summary>查看来源与修订</summary>
    {evidence && <>
      <small>{origins[evidence.origin]} {evidence.locator} · 记录于 {date(evidence.observedAt)} · 确认于 {date(evidence.confirmedAt)}</small>
      {evidence.alsoFrom?.map(ref=><small key={ref.source}>同一内容也来自 {ref.source} · {origins[ref.origin]} {ref.locator} · 确认于 {date(ref.confirmedAt)}</small>)}
      {evidence.comparison && <small>{evidence.comparison === "exact" ? "已在本机对照，保存内容与所选原话一致。" : "已在本机对照，保存内容经过改写。"}</small>}
      {!!evidence.redactions && <small>导入时已遮盖 {evidence.redactions} 处内容</small>}
      {!!evidence.spans.length && <>
        <p>已保存正文中的依据 · {Array.from(new Set(evidence.spans.map(s => s.quote))).join("、")}</p>
        <small>摘录仅来自你保存的文字，无法核实历史对话原文。</small>
      </>}
    </>}
    {history?.map(revision => <small key={revision.version}>
      第 {revision.version} 版 · {events[revision.event]} · {revision.scope === "matching" ? "已允许匹配" : "私有"} · {date(revision.at)}
    </small>)}
  </details>;
}

function ExportSheet({ items, circleId, close }: { items: PersonalMemory[]; circleId: string | undefined; close: () => void }) {
  const [refs, setRefs] = useState<PersonalRef[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function download() {
    if (busy) return;
    setBusy(true);
    try {
      // A second device may have revoked a receipt or edited the selected
      // version while the sheet was open. Never silently substitute a new one.
      const view = await platformApi.personalAgent(circleId ? { kind: "list", circleId } : { kind: "list" });
      if (!mounted.current) return;
      if (view.circleId !== circleId || view.items.some(item => item.circleId !== circleId))
        throw new Error("档案范围已改变，请刷新后重选。");
      const transfer = exportMemory(view.items, refs);
      const link = document.createElement("a");
      const url = URL.createObjectURL(new Blob([JSON.stringify(transfer, null, 2)], { type: "application/json;charset=utf-8" }));
      link.href = url;
      link.download = "botcamp-memory.json";
      link.hidden = true;
      document.body.appendChild(link);
      try { link.click(); }
      finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 2000); }
      close();
    } catch (err) { setError(err instanceof Error ? err.message : "未能导出，请重试。"); }
    finally { if (mounted.current) setBusy(false); }
  }
  return <Sheet title="导出档案" busy={busy} error={error} close={close}>
    <div className="v55-form">
      <p>仅将勾选条目的内容、类型和有效期下载为明文 JSON，不含授权、验证或修订记录。请妥善保管。</p>
      <small>在目标档案中点击「选择对话文件」重新导入，有效期不足一天的条目无法迁移。</small>
      {items.map(({ id, version, text }, i) => <label key={id} className="v55-check">
        <input type="checkbox" disabled={busy} aria-label={"导出第 " + (i+1) + " 条"} checked={refs.some(ref => ref.id === id)}
          onChange={e => setRefs(e.target.checked ? [...refs, { id, version }] : refs.filter(ref => ref.id !== id))} />
        {text}
      </label>)}
    </div>
    <footer className="v55-between">
      <small>已选 {refs.length} 条</small>
      <button type="button" className="v55-primary" disabled={busy || !refs.length} onClick={() => void download()}><Download /> 下载所选档案</button>
    </footer>
  </Sheet>;
}
