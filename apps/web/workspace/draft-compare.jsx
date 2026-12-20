import { readComparison } from "./task-api.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { compareDrafts, comparisonSource } from "./draft-diff.js";

function VersionPicker({ label, versions, value, onChange, exclude }) {
  return (
    <label>
      {label}
      <select value={value ?? ""} onChange={(e) => onChange(Number(e.target.value))}>
        {!value && (
          <option value="" disabled>
            选择版本
          </option>
        )}
        {versions.map((v) => (
          <option key={v.revision} value={v.revision} disabled={v.revision === exclude}>
            第 {v.revision} 版
          </option>
        ))}
      </select>
    </label>
  );
}

function Paragraph({ row, active }) {
  if (!row.kind) return <p>{row.text}</p>;
  return (
    <div className="compare-change" data-active={active}>
      <span className="compare-tag" data-kind={row.kind}>
        {row.kind}
      </span>
      {row.parts ? (
        <p>
          {row.parts.map(({ added, removed, value }, i) =>
            added ? <ins key={i}>{value}</ins> : removed ? <del key={i}>{value}</del> : value,
          )}
        </p>
      ) : (
        <div>
          {row.before !== undefined && (
            <p>
              <del>{row.before || "空行"}</del>
            </p>
          )}
          {row.after !== undefined && (
            <p>
              <ins>{row.after || "空行"}</ins>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Changes({ before, after }) {
  const body = useRef();
  const rows = useMemo(() => compareDrafts(before, after), [before, after]);
  const changed = rows.filter((r) => r.kind);
  const count = changed.length;
  const removed = changed.some((r) => r.kind !== "新增");
  const added = changed.some((r) => r.kind !== "删除");
  const [current, go] = useState(-1);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    const observer = new ResizeObserver(() => setOverflow(node.scrollHeight > node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  function jump(step) {
    const next = current < 0 ? (step > 0 ? 0 : count - 1) : (current + step + count) % count;
    go(next);
    const row = body.current.querySelectorAll(".compare-change")[next];
    row.scrollIntoView({ block: row.clientHeight > body.current.clientHeight ? "start" : "center" });
  }
  return (
    <>
      <div className="compare-summary" role="status">
        {count ? (
          <>
            <strong>{current < 0 ? count + " 段有改动" : current + 1 + " / " + count}</strong>
            {removed && <span className="compare-removed">− 删除</span>}
            {added && <span className="compare-added">＋ 新增</span>}
            {overflow && (
              <>
                {count > 1 && (
                  <button aria-label="上一处改动" onClick={() => jump(-1)}>
                    ↑
                  </button>
                )}
                <button aria-label="下一处改动" onClick={() => jump(1)}>
                  ↓
                </button>
              </>
            )}
          </>
        ) : (
          "两个版本的正文相同"
        )}
      </div>
      <div className="compare-body" ref={body} tabIndex={0} aria-label="对比正文">
        {rows.map((row, i) => (
          <Paragraph key={i} row={row} active={row === changed[current]} />
        ))}
      </div>
    </>
  );
}

function SavedChanges({ taskId, from, to }) {
  const [pair, setPair] = useState(null);
  const [error, warn] = useState("");
  useEffect(() => {
    let active = true;
    readComparison(taskId, from, to)
      .then((result) => {
        if (active) setPair(result);
      })
      .catch(() => {
        if (active) warn("无法读取这两版稿件，请检查访问权限或重新打开任务。");
      });
    return () => {
      active = false;
    };
  }, [taskId, from, to]);
  if (error)
    return (
      <p className="compare-note" role="alert">
        {error}
      </p>
    );
  if (!pair)
    return (
      <p className="compare-note" role="status">
        正在读取稿件…
      </p>
    );
  return <Changes before={pair.from.content} after={pair.to.content} />;
}

export function DraftCompare({ versions, target, taskId, close }) {
  const dialog = useRef();
  const [left, setLeft] = useState(() => comparisonSource(versions, target)?.revision);
  const [right, setRight] = useState(target.revision);
  const base = versions.find((v) => v.revision === left);
  const result = versions.find((v) => v.revision === right);
  const source = comparisonSource(versions, result);
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    node.querySelector("h2").focus({ preventScroll: true });
    return () => node.close();
  }, []);
  // 选到另一侧的版本时直接交换，始终比较不同版本。
  return (
    <dialog
      ref={dialog}
      className="pal-dialog draft-compare"
      aria-labelledby="compare-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <h2 tabIndex={-1} id="compare-title">
          改动对比
        </h2>
        <span>{target.artifacts[0].filename}</span>
        <button aria-label="关闭改动对比" onClick={close}>
          ×
        </button>
      </header>
      {versions.length < 2 ? (
        <p className="compare-note">目前只有一版，改稿后就能对比。</p>
      ) : (
        <>
          <div className="compare-pair">
            <VersionPicker
              label="对比基准"
              versions={versions}
              value={left}
              exclude={base ? undefined : right}
              onChange={(n) => {
                if (n === right) setRight(left);
                setLeft(n);
              }}
            />
            <span aria-hidden="true">→</span>
            <VersionPicker
              label="查看版本"
              versions={versions}
              value={right}
              onChange={(n) => {
                if (n === left) setLeft(right);
                setRight(n);
              }}
            />
          </div>
          <div className="compare-note">
            {source ? (
              <>
                第 {right} 版基于第 {source.revision} 版修改
                {left !== source.revision && (
                  <button onClick={() => setLeft(source.revision)}>与原稿对比</button>
                )}
              </>
            ) : right === 1 ? (
              "第 1 版是初稿，没有更早的原稿。"
            ) : (
              "第 " + right + " 版的原稿来源不明。"
            )}
            {!base && "请选择对比基准。"}
          </div>
          {base &&
            (taskId ? (
              <SavedChanges
                key={left + "-" + right}
                taskId={taskId}
                from={base.artifacts[0]}
                to={result.artifacts[0]}
              />
            ) : (
              <Changes
                key={left + "-" + right}
                before={base.artifacts[0].content}
                after={result.artifacts[0].content}
              />
            ))}
        </>
      )}
    </dialog>
  );
}
