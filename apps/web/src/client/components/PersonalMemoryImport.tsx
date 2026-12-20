import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Copy, FileUp, LockKeyhole } from "lucide-react";
import {
  eventFormat, importMemory, memoryProviders, inspectMemorySync, isMemorySyncText, memoryImportMaxBytes, parsePersonalSummary, personalKinds, personalPrompt, projectCautions, reconcileMemory, reviewMemory,
  type PersonalEntry, type PersonalKind,
} from "@botcamp/contracts";

export const kinds: Record<PersonalKind, string> = {
  need: "我的需求", offer: "我能提供", ability: "工作经历", preference: "合作偏好", interest: "兴趣爱好", boundary: "限制条件",
};
export const basis = { explicit: "本人表达", inferred: "助手推断" };
const sources = [...memoryProviders.map(p => p.name), "DeepSeek", "千问", "Kimi", "Gemini", "其他 AI", "手机分享", "本人填写"];
// Construct a new payload. A versioned server row and any extra fields in a shared
// message must never be submitted as editable properties or a permission grant.
export function entry(item: PersonalEntry, scope: PersonalEntry["scope"]): PersonalEntry {
  return { text: item.text.trim(), source: item.source, days: item.days, basis: item.basis, kind: item.kind, scope };
}

export function Fields({ index, item, change }: { index: number; item: PersonalEntry; change: (v: PersonalEntry) => void }) {
  return <>
    <label>内容
      <textarea aria-label={"第 " + index + " 条内容"} value={item.text} rows={3} required maxLength={800} spellCheck={false}
        onChange={e => change({ ...item, text: e.target.value })} />
    </label>
    {(projectCautions("",item.text).length > 0 || /私人底价|预算底线|内部报价|不得外传|不许对外|保密|confidential|do not disclose/iu.test(item.text)) &&
      <p role="alert" className="v55-alert">可能含有网址、联系方式或保密内容。保存会把这一条发送到本站，请先删除不愿上传的部分。</p>}
    <div className="pa-fields">
      <label>类型<select value={item.kind} onChange={e => change({ ...item, kind: e.target.value as PersonalKind })}>
        {personalKinds.map(k => <option value={k} key={k}>{kinds[k]}</option>)}
      </select></label>
      <label>依据<select value={item.basis} onChange={e => change({ ...item, basis: e.target.value as PersonalEntry["basis"] })}>
        <option value="explicit">{basis.explicit}</option>
        <option value="inferred">{basis.inferred}</option>
      </select></label>
      <label>有效天数<input value={item.days || ""} type="number" inputMode="numeric" min={1} max={365} required
        onChange={e => change({ ...item, days: Number(e.target.value) })} /></label>
    </div>
  </>;
}

export type ImportStage = "empty" | "draft" | "review";
type Capture = NonNullable<PersonalEntry["capture"]>;
type Row = {
  item: PersonalEntry;
  original: string | undefined;
  capture: Capture | undefined;
  review: ReturnType<typeof reviewMemory>;
  checked: boolean;
  searchText: string;
  missing?: boolean;
  changed?: boolean;
};
type Batch = { rows: Row[]; warnings: string[] };

function candidate(item: PersonalEntry, original?: string, capture?: Capture): Row {
  return {
    item, original, capture, checked: false, review: reviewMemory(original, item.text),
    searchText: [kinds[item.kind], item.text, original].join(" ").toLowerCase(),
  };
}

function fromFile(text: string, direct: boolean, recent: boolean, fileSource: string,
  known: string[], summary?: string): Batch {
  const source = direct ? "本人填写" : fileSource;
  const compared = summary === undefined ? undefined : reconcileMemory({text,source,recent,known,summary});
  const result = compared ?? importMemory(text, source, { recent,known });
  if (!result.items.length) throw new Error(result.warnings[0] || "没有可整理的本人陈述。请检查对话格式或直接使用原话。");
  const warnings = [...result.warnings];
  if (result.skipped) warnings.push("已跳过 " + result.skipped + " 条。");
  if (result.redactions) warnings.push("已遮盖 " + result.redactions + " 处可能的隐私，请逐条核对。");
  if (result.truncated) warnings.push("预览未包含全部内容，请拆成小文件分批导入。");
  // Only explicitly paired, safe drafts may be shown alongside the original.
  // File imports always start with source text, never a proposed paraphrase.
  const drafts = compared?.checks.some(c=>c.summaryIndex!==undefined) && summary
    ? parsePersonalSummary(summary, source) : [];
  const rows = result.items.map(({ item, origin, locator, observedAt, redactions },i) => {
    const check=compared?.checks[i];
    const draft=check?.summaryIndex===undefined ? undefined : drafts[check.summaryIndex];
    // The owner supplied this paragraph for comparison only. Its position
    // belongs to the local editor, not to the assistant's summary.
    if (draft && origin==="original") {
      return candidate(draft,item.text,{origin:"summary",reviewed:true,...(redactions?{redactions}:{})});
    }
    const capture:Capture = {
      origin, locator, redactions, reviewed: true, ...(observedAt !== undefined ? { observedAt } : {}),
    };
    const row=candidate(direct && origin === "original" ? { ...item, basis: "explicit" } : item, item.text, capture);
    if (check?.status==="missing") row.missing=true;
    if (check?.status==="changed") row.changed=true;
    return row;
  });
  return { rows, warnings };
}

function fromSummary(text: string, source: string): Batch {
  const items = parsePersonalSummary(text, source);
  if (!items.length) throw new Error("没有可整理的资料。请选择「本人填写」，把下方摘要换成自己的需求原话，再点「在本机整理」。");
  return { rows: items.map(item => candidate(item)), warnings: [] };
}

function reviewedEntry({ item, capture, original }: Row): PersonalEntry {
  // Keep legacy summary requests compatible. Local source text and review
  // evidence must never be spread into the API request.
  const saved = entry(item, "private");
  if (!capture) return saved;
  if (capture.origin === "summary" && original !== undefined) {
    return { ...saved, capture: { ...capture, comparison: original.trim() === saved.text ? "exact" : "edited" } };
  }
  if (capture.origin !== "summary" && original !== saved.text) {
    return { ...saved, capture: { origin: "manual", reviewed: true } };
  }
  return { ...saved, capture };
}

const pageSize = 10;
function Review({ batch, back, save, busy, top }: {
  batch: Batch; back: () => void; save: (items: PersonalEntry[]) => void; busy: boolean; top: () => void;
}) {
  const [rows, setRows] = useState(batch.rows);
  const [query, setQuery] = useState("");
  const [onlyChecked, setOnlyChecked] = useState(false);
  const [page, setPage] = useState(0);
  const selected = rows.filter(row => row.checked);
  const keyword = query.trim().toLowerCase();
  // Search the original batch so an edit doesn't hide the focused textarea.
  const matches = rows.flatMap((row, index) =>
    (!onlyChecked || row.checked) && row.searchText.includes(keyword) ? [{ row, index }] : []);
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const visible = matches.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const hidden = selected.length - visible.filter(({ row }) => row.checked).length;
  const canSave = !busy && !!selected.length && selected.length <= 30 && selected.every(row => row.review.status !== "blocked");
  function update(index: number, next: Row) {
    setRows(prev => prev.map((row, i) => i === index ? next : row));
  }
  return <form className="v55-form pa-review" noValidate onSubmit={e => {
    e.preventDefault();
    if (canSave) save(selected.map(reviewedEntry));
  }}>
    <p>来自{rows[0]?.item.source}，共 {rows.length} 条。请核对时间、数量、例外条件和个人贡献，编辑后请重新勾选。未勾选项留在本机。</p>
    {batch.warnings.length > 0 && <p className="v55-quote" role="status">{batch.warnings.join(" ")}</p>}
    {rows.length > 1 && <div className="pa-filter">
      <input type="search" autoComplete="off" spellCheck={false} aria-label="筛选导入内容" placeholder="按原文、类型筛选"
        value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}
        onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
      <button type="button" aria-pressed={onlyChecked} onClick={() => {
        setQuery(""); setOnlyChecked(!onlyChecked); setPage(0);
      }}>只看已勾选</button>
    </div>}
    {!matches.length && <p className="v55-empty">没有符合筛选条件的条目。</p>}
    {visible.map(({ row, index }) => {
      const { item, checked, original, review } = row;
      const blocked = review.status === "blocked";
      const questions = review.issues.length > 0 && <div className={blocked ? "v55-alert" : "v55-soft"} role={blocked ? "alert" : "note"}>
        {review.issues.slice(0, 2).map((issue, i) => <div key={i}>{issue.message}。{issue.question}</div>)}
      </div>;
      const change = (next: PersonalEntry) => {
        const result = reviewMemory(original, next.text);
        update(index, { ...row, item: next, review: result, checked: false });
      };
      return <fieldset className="v55-panel" key={index} disabled={busy}>
        <label className="v55-check"><input type="checkbox" aria-label={"保存第 " + (index+1) + " 条"}
          disabled={blocked || (!checked && selected.length >= 30)} checked={checked}
          onChange={e => update(index, { ...row, checked: e.target.checked })} />
          保存第 {index+1} 条 · {kinds[item.kind]}
          {blocked ? <span className="v55-pill" data-tone="amber">请先修正</span>
            : item.basis === "inferred" && <span className="v55-pill" data-tone="amber">待核对</span>}
        </label>
        {row.missing && <small>摘要可能遗漏 · 已补入本人原话，尚未保存</small>}
        {row.changed && <small>摘要与原话有差异 · 已按原话整理，请复核</small>}
        {blocked && questions}
        {original && original !== item.text && <div className="v55-soft">
          <small>本机对照 · 仅供你核对{row.capture?.origin !== "summary" && "，改写后按手动录入保存"}</small>
          <p className="v55-pre">{original}</p>
          <button type="button" className="v55-link" onClick={() => change({ ...item, text: original })}>使用原话</button>
        </div>}
        <Fields item={item} index={index+1} change={change} />
        {!blocked && questions}
      </fieldset>;
    })}
    {pages > 1 && <div className="v55-between">
      <button type="button" disabled={!currentPage} onClick={() => { setPage(currentPage - 1); top(); }}>上一页</button>
      <small>{currentPage + 1} / {pages} 页</small>
      <button type="button" disabled={currentPage + 1 >= pages} onClick={() => { setPage(currentPage + 1); top(); }}>下一页</button>
    </div>}
    <footer>
      <small>不同助手中已核对的相同原话会在同一私有档案合并来源，不延长有效期。</small>
      <small>已选 {selected.length} 条{hidden ? "（含本页外 " + hidden + " 条）" : ""}，仅上传勾选项，每次最多 30 条。</small>
      <div className="v55-row">
        <button type="button" disabled={busy} onClick={back}>返回原文</button>
        <button className="v55-primary" disabled={!canSave}><CheckCircle2 /> 保存到私有档案</button>
      </div>
    </footer>
  </form>;
}

export async function readPersonalFile(selected: File, events = false): Promise<string> {
  const jsonLines = /\.jsonl$/iu.test(selected.name);
  if (jsonLines && !events) throw new Error("请选择对应的助手文件来源，再导入 JSONL 对话片段。");
  if (!/\.(txt|json|jsonl)$/iu.test(selected.name) || selected.size > memoryImportMaxBytes) {
    throw new Error("请选择不超过 8 MB 的对话文件。");
  }
  let contents: string;
  try {
    contents = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
  } catch {
    throw new Error("文件读取失败。请使用 UTF-8 编码的对话文件。");
  }
  if (jsonLines && !contents.trimStart().startsWith("{")) throw new Error("请选择完整的 JSONL 对话片段。");
  return contents;
}

export default function PersonalMemoryImport({ sharedText, busy, save, top, onStage, clearError, initialDirect, openSync, archive }: {
  archive: PersonalEntry[];
  sharedText: string | undefined; busy: boolean; save: (items: PersonalEntry[]) => void;
  initialDirect: boolean; openSync: (raw: string) => void;
  top: () => void; onStage: (stage: ImportStage) => void; clearError: () => void;
}) {
  const [source, setSource] = useState(sharedText ? "手机分享" : "ChatGPT");
  const [text, setText] = useState(sharedText ?? "");
  const [direct, setDirect] = useState(initialDirect);
  const [compare, setCompare] = useState(false);
  const [fileSource, setFileSource] = useState("本地文件");
  const eventFile=!!eventFormat(fileSource);
  const [recent, setRecent] = useState(false);
  const [incremental,setIncremental] = useState(false);
  const [reference, setReference] = useState("");
  const [batch, setBatch] = useState<Batch>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const promptDetail = useRef<HTMLDetailsElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const assistant = source === "手机分享" || source === "本人填写" ? "常用的 AI" : source;
  const prompt = personalPrompt(assistant);
  const stage = batch ? "review" : text.trim() || reference.trim() || reading ? "draft" : "empty";
  useEffect(() => { onStage(stage); }, [onStage, stage]);
  useEffect(() => () => { ++request.current; }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setNotice("已复制。请发给" + assistant + "，再将回复粘贴到下方。");
    } catch {
      if (promptDetail.current) promptDetail.current.open = true;
      setNotice("未能复制，请长按或选中下方提示词手动复制。");
    }
  }
  function parse(value: string, mode: "file" | "direct" | "summary") {
    setNotice(""); setError(""); clearError();
    try {
      // Do not interpret sync envelopes (including malformed ones) as
      // personal statements. Validate before unmounting this editor so
      // rejected pastes and files retain the original text and undo stack.
      if (isMemorySyncText(value)) {
        inspectMemorySync(value);
        openSync(value); return;
      }
      const known=incremental?archive.map(item=>item.text):[];
      if (mode==="summary") {
        setBatch(compare ? fromFile(reference,false,false,source,known,value) : fromSummary(value,source));
      } else {
        const summary = mode==="file" && !direct && compare ? text : undefined;
        setBatch(fromFile(value,mode==="direct",mode==="file" && recent,
          summary!==undefined && fileSource==="本地文件" ? source : fileSource,known,summary));
      }
    } catch (err) { setError(err instanceof Error ? err.message : "请检查资料格式。"); }
    top();
  }
  async function readFile(selected: File) {
    const seq = ++request.current;
    setReading(true); setError("");
    try {
      const raw = await readPersonalFile(selected, eventFile);
      if (seq === request.current) parse(raw, "file");
    } catch (err) {
      if (seq === request.current) setError(err instanceof Error ? err.message : "文件读取失败。");
    } finally {
      if (seq === request.current) setReading(false);
    }
  }
  if (batch) return <Review batch={batch} busy={busy} top={top} save={save}
    back={() => { setBatch(undefined); clearError(); top(); }} />;
  function switchMode(next: boolean) {
    setDirect(next); setError(""); setNotice("");
  }
  return <article className="v55-panel v55-hero v55-form">
    <h2>把关键条件留在档案里</h2>
    <div className="pa-modes">
      <button type="button" aria-pressed={direct} onClick={() => switchMode(true)}>直接用原话</button>
      <button type="button" aria-pressed={!direct} onClick={() => switchMode(false)}>导入 AI 摘要</button>
    </div>
    {error && <p className="v55-alert" role="alert">{error}</p>}
    {notice && <p className="v55-quote" role="status">{notice}</p>}
    {direct ? <p>粘贴你亲自说过的话，无需调用 AI。每个目标写一段，段间空一行。</p> : <>
      <p>把提示词发到相关对话，再将摘要贴到下方。可以同时贴上原话核对遗漏。</p>
      <div className="pa-prompt">
        <label>来源助手<select value={source} onChange={e => { setSource(e.target.value); setNotice(""); }}>
          {sources.map(label => <option value={label} key={label}>{label}</option>)}
        </select></label>
        <button type="button" onClick={() => void copy()}><Copy /> 复制提示词</button>
      </div>
      <details ref={promptDetail}>
        <summary>查看提示词</summary>
        <textarea aria-label="提示词" readOnly rows={6} value={prompt} onFocus={e => e.target.select()} />
      </details>
    </>}
    <label>{direct ? "本人原话" : "AI 摘要"}
      <textarea aria-label={direct ? "本人原话" : "AI 摘要"} rows={4} autoComplete="off" spellCheck={false} value={text} readOnly={reading}
        placeholder="杭州周六上午，想找 3.5 级网球单打搭子。" onChange={e => setText(e.target.value)} />
    </label>
    {!direct && <div>
      <button type="button" className="v55-link" aria-expanded={compare} onClick={() => setCompare(!compare)}>
        {compare ? "取消核对" : "核对原话"}
      </button>
      {compare && <>
        <label>对照原话<textarea aria-label="对照原话" rows={3} autoComplete="off" spellCheck={false} value={reference}
          placeholder="每段原话间空一行，也可选择下方的对话文件。" onChange={e => setReference(e.target.value)} /></label>
        <small>摘要遗漏的原话会补到本机预览。选择文件时以文件为准，请先确认文件和摘要来自同一助手。</small>
      </>}
    </div>}
    {!!archive.length && (direct || compare || !text) && <label className="v55-check">
      <input type="checkbox" checked={incremental} disabled={reading} onChange={e=>setIncremental(e.target.checked)} />
      只整理当前档案中没有的原话
    </label>}
    <small><LockKeyhole /> 只在本机整理，不会访问链接。请移除客户名称、联系方式和敏感信息。</small>
    <div className="v55-row">
      <button className="v55-primary" type="button" disabled={reading || (!direct && compare ? !reference.trim() : !text.trim())}
        onClick={() => parse(text, direct ? "direct" : "summary")}>
        在本机整理 <ArrowRight />
      </button>
      {(text || reference) && <button className="v55-link" type="button" disabled={reading} onClick={() => {
        setText(""); setReference(""); setError(""); setCompare(false);
      }}>清空原文</button>}
    </div>
    <div className="pa-upload">
      <label>文件来源<select data-testid="memory-file-source" disabled={reading} value={fileSource}
        onChange={e => { setFileSource(e.target.value); setError(""); }}>
        <option value="本地文件">通用对话或档案</option>
        {memoryProviders.map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
      </select></label>
      <input ref={file} type="file" hidden aria-label="选择对话文件" accept=".txt,.json,.jsonl,text/plain,application/json,application/x-ndjson" onChange={e => {
        const selected = e.target.files?.[0];
        e.target.value = "";
        if (selected) void readFile(selected);
      }} />
      <button type="button" disabled={reading} onClick={() => file.current?.click()}>
        <FileUp /> {reading ? "正在本机整理…" : "选择对话文件"}
      </button>
      <small>{!eventFile ? "导入本机对话或 BotCamp 档案，支持 TXT 和 JSON，最大 8 MB。" :
        "可导入你选出的 JSONL 对话片段，最大 8 MB。只提取本人发言，请勿导入完整工作日志。"}</small>
    </div>
    <label className="v55-check">
      <input type="checkbox" data-testid="memory-recent" checked={recent} disabled={reading} onChange={e => setRecent(e.target.checked)} />
      只整理对话文件中最近 12 小时的本人发言（跳过时间不明的内容）
    </label>
  </article>;
}
