import { useEffect, useRef, useState } from "react";
import { Copy, FileUp, LockKeyhole } from "lucide-react";
import {
  inspectMemorySync, memoryProviderNames, memorySyncItemLimit, memorySyncPacketLimit, memorySyncPrompt, parseMemorySync, personalKinds,
  reviewSyncItem, supplementMemorySync, type PersonalKind, type SyncMode, type SyncClock, type SyncItem, type SyncPacket, type SyncSource,
} from "@botcamp/contracts";
import { basis, kinds, readPersonalFile } from "./PersonalMemoryImport.js";

export const assistants = memoryProviderNames;
export const operations = { add: "新增", update: "修改", retire: "撤回" };
export const coverages = { current: "当前对话", partial: "部分内容", none: "没有可用依据" };
const localTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format;
type Input = { text: string; error: string; packet?: SyncPacket; clock?: SyncClock };
const empty: Input = { text: "", error: "" };

// Never clamp pasted strings or replace the controlled textarea when validation
// fails. Browsers can undo the last character only if the original node survives.
function inspect(raw: string, draft = ""): Input {
  try { return { ...inspectMemorySync(raw), ...empty }; }
  catch (err) {
    return { text: draft || (raw.length <= memorySyncPacketLimit ? raw : ""),
      error: err instanceof Error ? err.message : "请核对回复格式。" };
  }
}

function Supplement({ packet, append, cancel }: {
  packet: SyncPacket; append: (next: SyncPacket) => void; cancel: () => void;
}) {
  const [op, setOp] = useState<SyncItem["op"]>("add");
  const [kind, setKind] = useState<PersonalKind>("need");
  const [original, setOriginal] = useState("");
  const [previous, setPrevious] = useState("");
  const [error, setError] = useState("");
  function add() {
    try {
      const supplement = supplementMemorySync({ source: packet.source, op, kind, original,
        ...(op !== "add" ? { previous } : {}) });
      const change = supplement.items[0];
      if (!change) throw new Error("未识别到可补录的内容，请核对原话。");
      if (packet.items.some(item => item.op === op && item.kind === kind && item.quote === change.quote &&
          item.text === change.text && item.previous === change.previous)) {
        throw new Error("已有相同内容，请直接勾选。");
      }
      append(parseMemorySync({ ...packet, coverage: "partial", items: [...packet.items, change] }));
    } catch (err) { setError(err instanceof Error ? err.message : "请核对原话。"); }
  }
  return <fieldset className="v55-panel">
    <h3>补录漏掉的变化</h3>
    <p>只填你亲自说过的话。加入预览后还需单独勾选。</p>
    <div className="pa-modes">
      <label>操作<select data-testid="sync-recover-op" value={op} onChange={e => setOp(e.target.value as SyncItem["op"])}>
        {Object.entries(operations).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      <label>类型<select data-testid="sync-recover-kind" value={kind} onChange={e => setKind(e.target.value as PersonalKind)}>
        {personalKinds.map(k => <option key={k} value={k}>{kinds[k]}</option>)}
      </select></label>
    </div>
    {op !== "add" && <label>之前的内容<textarea data-testid="sync-recover-previous" rows={2} autoComplete="off"
      spellCheck={false} value={previous} onChange={e => setPrevious(e.target.value)} /></label>}
    <label>本人原话<textarea data-testid="sync-recover-original" rows={3} autoComplete="off"
      spellCheck={false} value={original} onChange={e => setOriginal(e.target.value)} /></label>
    {error && <p role="alert" className="v55-alert">{error}</p>}
    <div className="v55-row">
      <button type="button" data-testid="sync-recover-add" onClick={add}
        disabled={!original.trim() || (op !== "add" && !previous.trim())}>加入本机预览</button>
      <button type="button" className="v55-link" onClick={cancel}>取消补录</button>
    </div>
  </fieldset>;
}

type Selection = { checked: boolean; original: string };
const unchecked = { checked: false, original: "" };
type ReviewProps = {
  initial: SyncPacket; clock: SyncClock | undefined; busy: boolean; edit: (packet: SyncPacket) => void;
  submit: (packet: SyncPacket) => void; useOriginal: () => void;
};
function Review({ initial, clock, busy, edit, submit, useOriginal }: ReviewProps) {
  const [packet, setPacket] = useState(initial);
  const [choices, setChoices] = useState<Selection[]>([]);
  const [adding, setAdding] = useState(false);
  const selected = packet.items.filter((_row, i) => choices[i]?.checked);
  const noRows = !packet.items.length;
  function update(index: number, choice: Selection) {
    setChoices(prev => { const next = [...prev]; next[index] = choice; return next; });
  }
  return <section className="v55-form pa-review">
    <h2>本机核对 · {assistants[packet.source]}</h2>
    <small>{coverages[packet.coverage]} · 共 {packet.items.length} 条。助手可能看不到其他对话，请核对原话、否定词和遗漏。</small>
    {clock ? <p className="v55-quote" data-testid="sync-clock">
      按回复提供的时间筛选，已排除 {clock.excluded} 条。设备时间 {localTime(Date.parse(clock.from))} 至 {localTime(Date.parse(clock.through))}。
    </p> : <small data-testid="sync-clock">尚未核实时间范围，请自行核对。</small>}
    {packet.coverage === "partial" && <p className="v55-soft" data-testid="sync-partial">
      可能还有未处理的修改或撤回。请对照现有档案，必要时用本人原话补录。
    </p>}
    {noRows && <>
      <p className="v55-soft">没有可用依据，不代表没有变化。登记空结果不会清空已有档案。</p>
      <button type="button" data-testid="sync-use-original" disabled={busy || adding} onClick={useOriginal}>改用本人原话</button>
    </>}
    {packet.items.map((item, index) => {
      const choice = choices[index] ?? unchecked;
      const manual = index >= initial.items.length;
      const review = reviewSyncItem(item, manual ? item.quote : choice.original || undefined);
      const mismatch = review.status === "mismatch";
      return <fieldset className="v55-panel" data-testid="sync-preview-item" key={index} disabled={busy}>
        <label className="v55-check">
          <input type="checkbox" disabled={mismatch} checked={choice.checked}
            onChange={e => update(index, { ...choice, checked: e.target.checked })} />
          {operations[item.op]} · {kinds[item.kind]} · {manual ? "本人补录" : basis[item.basis]}
        </label>
        <p className="v55-pre">{item.text}</p>
        {item.previous && <small className="v55-pre">草稿中的旧内容 · {item.previous}</small>}
        <div className="v55-soft v55-pre">草稿引文 · {item.quote}</div>
        {!manual && <label>对照原话（可选，仅本机核对）
          <textarea data-testid="sync-original" rows={2} spellCheck={false} autoComplete="off" value={choice.original}
            onChange={e => update(index, { original: e.target.value, checked: false })} />
        </label>}
        {mismatch && <small>对照不一致，请修正或补录。</small>}
        {review.status === "matched" && !manual && <small>引文与对照相符，仍需核对含义。</small>}
        {review.warnings.map((warning, i) => <p key={i} className={mismatch ? "v55-alert" : "v55-soft"}>{warning}</p>)}
      </fieldset>;
    })}
    {adding ? <Supplement packet={packet} cancel={() => setAdding(false)} append={next => {
      setPacket(next); setAdding(false);
    }} /> : <button type="button" disabled={busy || packet.items.length >= memorySyncItemLimit}
      data-testid="sync-recover" onClick={() => setAdding(true)}>漏掉了新增、修改或撤回？用原话补录</button>}
    <footer>
      <small>{noRows ? "仅登记来源和覆盖范围。" : "仅上传勾选的 " + selected.length + " 条草稿、引文及旧内容。"}入箱后需你逐条批准。</small>
      <div className="v55-row">
        <button type="button" disabled={busy || adding} onClick={() => edit(packet)}>返回修改</button>
        <button type="button" data-testid="sync-submit" className="v55-primary" disabled={busy || adding || (!noRows && !selected.length)}
          onClick={() => submit({ ...packet, coverage: selected.length === packet.items.length ? packet.coverage : "partial", items: selected })}>
          {noRows ? "登记本次结果" : "送入待核对箱"}
        </button>
      </div>
    </footer>
  </section>;
}

export default function MemorySyncImport({ initialText, busy, setDirty, submit, useOriginal, top }: {
  initialText: string; busy: boolean; setDirty: (value: boolean) => void; submit: (packet: SyncPacket) => Promise<boolean>;
  useOriginal: () => void; top: () => void;
}) {
  const [input, setInput] = useState<Input>(() => initialText ? inspect(initialText) : empty);
  const [source, setSource] = useState<SyncSource>("chatgpt");
  const [mode, setMode] = useState<SyncMode>("halfday");
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");
  const details = useRef<HTMLDetailsElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const prompt = memorySyncPrompt(source, mode);
  const dirty = !!(input.packet || input.text || reading);
  useEffect(() => { setDirty(dirty); }, [dirty, setDirty]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setNotice("已复制，请在相关对话中发送提示词。");
    } catch {
      if (details.current) details.current.open = true;
      setNotice("请长按或选中提示词，手动复制。");
    }
  }
  async function read(selected: File) {
    setReading(true); setNotice("");
    try {
      const raw = await readPersonalFile(selected);
      setInput(inspect(raw, input.text));
    } catch (err) {
      setInput({ ...input, error: err instanceof Error ? err.message : "文件读取失败。" });
    } finally { setReading(false); top(); }
  }
  if (input.packet) return <Review initial={input.packet} clock={input.clock} busy={busy} useOriginal={useOriginal}
    edit={packet => { setInput({ text: JSON.stringify(packet), error: "" }); setSource(packet.source); top(); }}
    submit={async packet => { if (await submit(packet)) { setInput(empty); setSource(packet.source); } }} />;
  return <article className="v55-panel v55-hero v55-form">
    <h2>从助手对话整理变化</h2>
    <p>把提示词发到对应对话，再将回复分享到 BotCamp 或粘贴到下方。本站不能读取手机里的历史聊天。</p>
    <div className="pa-modes">
      <label>来源助手<select data-testid="sync-source" value={source}
        onChange={e => { setSource(e.target.value as SyncSource); setNotice(""); }}>
        {Object.entries(assistants).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>整理方式<select data-testid="sync-mode" value={mode}
        onChange={e => { setMode(e.target.value as SyncMode); setNotice(""); }}>
        <option value="once">当前对话</option>
        <option value="halfday">最近 12 小时</option>
        <option value="scheduled">每天早晚定时</option>
      </select></label>
    </div>
    <button type="button" onClick={() => void copy()}><Copy /> 复制提示词</button>
    {notice && <p role="status" className="v55-quote">{notice}</p>}
    <details ref={details}>
      <summary>查看提示词和 iPhone 提醒设置</summary>
      <p>如果助手支持定时任务，请在助手内确认每天 09:00 和 21:00 执行。否则在 iPhone「提醒事项」中设两条每日提醒，届时手动发送最近 12 小时的提示词。复制提示词不会自动设置任务。</p>
      <textarea readOnly rows={6} data-testid="sync-prompt" aria-label="同步提示词" value={prompt} onFocus={e => e.target.select()} />
    </details>
    <label>助手回复
      <textarea data-testid="sync-paste" spellCheck={false} autoComplete="off" rows={4} readOnly={reading}
        placeholder="粘贴助手返回的完整 JSON" value={input.text} onChange={e => setInput({ text: e.target.value, error: "" })} />
    </label>
    <small><LockKeyhole /> 先在本机预览，最多 {memorySyncPacketLimit} 个字符。请删除敏感信息。</small>
    {input.error && <p className="v55-alert" role="alert">{input.error}</p>}
    <div className="v55-row">
      <button className="v55-primary" type="button" data-testid="sync-preview" disabled={reading || !input.text.trim()}
        onClick={() => { setNotice(""); setInput(inspect(input.text, input.text)); top(); }}>在本机核对</button>
      {input.text && <button type="button" className="v55-link" disabled={reading} onClick={() => setInput(empty)}>清空回复</button>}
    </div>
    <div className="pa-upload">
      <input type="file" hidden ref={file} data-testid="sync-file" aria-label="选择同步文件" accept=".txt,.json,text/plain,application/json"
        onChange={e => { const selected = e.target.files?.[0]; e.target.value = ""; if (selected) void read(selected); }} />
      <button type="button" disabled={reading} onClick={() => file.current?.click()}><FileUp /> 选择同步文件</button>
      <small>也可选择 TXT 或 JSON 格式的助手回复。</small>
    </div>
  </article>;
}
