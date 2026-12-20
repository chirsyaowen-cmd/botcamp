import { resolveArtifact } from "./draft-diff.js";
import { createContext, useContext, useState } from "react";
import { useForward } from "./forward.jsx";
import { Sheet } from "./identity/Portfolio.jsx";
import { useAuthorizedRead } from "./live-api.js";
import { Excerpt } from "./search.jsx";

// Also recognize two-member private rooms that predate is_agent_task.
// The owner's timeline still determines whether a source can be opened.
export const AgentTaskIds = createContext(new Set());

function origin(hit) {
  const name = [...new Set([hit.thread_title, hit.task_title].filter(Boolean))].join(" · ");
  return name + " · V" + hit.revision;
}

function Preview({ hit, from, close }) {
  const [source, show] = useState(false);
  const privateTask = useContext(AgentTaskIds).has(hit.thread_id) || hit.is_agent_task;
  const result = useAuthorizedRead("workspace/tasks/" + encodeURIComponent(hit.task_id));
  const task = result?.data?.task;
  const file = resolveArtifact(task, hit);
  const forward = useForward();
  const send = privateTask && file && forward?.(task, hit, file);
  const href = ["#agent/source", from, hit.thread_id, hit.task_id, hit.artifact_id].join("/");
  return (
    <Sheet title={!file ? "查看稿件" : source ? task.title : file.filename} close={close}>
      {!file ? (
        <p role="status">{result ? "稿件已不可用或无权查看。" : "正在读取原稿…"}</p>
      ) : (
        <>
          <p>{origin(hit)}</p>
          {source && <p>{task.goal}</p>}
          <div className="recovered-content">{file.content || file.summary}</div>
          <p>
            {new Date(hit.created_at).toLocaleString("zh-CN")}
            {task.revision !== hit.revision && " · 最新为 V" + task.revision}
          </p>
          {send && (
            <button className="work-forward" onClick={send}>
              转发
            </button>
          )}
          {privateTask ? (
            <a className="tp-action" href={href} onClick={close}>
              回到原任务
            </a>
          ) : !source ? (
            <button className="tp-action" onClick={() => show(true)}>
              回到原任务
            </button>
          ) : (
            hit.thread_id && (
              <a
                className="tp-action"
                href={"#messages/chat/" + hit.thread_id + "/" + (task.message_id || "latest")}
              >
                回到原会话
              </a>
            )
          )}
        </>
      )}
    </Sheet>
  );
}

export function ArtifactResult({ hit, keyword, from = "search" }) {
  const [open, set] = useState(false);
  const words = keyword.toLowerCase().split(/\s+/);
  const excerpt = (value) => (
    <Excerpt value={value} keyword={words.find((word) => value.toLowerCase().includes(word)) || words[0]} />
  );
  return (
    <>
      <button
        className={from === "search" ? "search-result live-artifact" : "draft-source live-artifact"}
        onClick={() => set(true)}
      >
        {from === "search" ? (
          <div>
            <span>任务成果</span>
            <small>{excerpt(origin(hit))}</small>
          </div>
        ) : null}
        <strong>
          {excerpt(hit.filename)}
          {from === "chat" && " ↗"}
        </strong>
        {from === "chat" && <span>{excerpt(origin(hit))}</span>}
        <small className="draft-snippet">{excerpt(hit.snippet)}</small>
      </button>
      {open && <Preview hit={hit} from={from} close={() => set(false)} />}
    </>
  );
}
