import { SpecialistText } from "../specialist-entry.jsx";
import { useId } from "react";
import { Avatar } from "../avatar.jsx";

const toolMarks = {
  Codex: <path d="m3 4 5 5-5 5m6 0h6" strokeWidth="2.2" />,
  Claude: (
    <g strokeWidth="2.1">
      {[0, 30, 60, 90, 120, 150].map((angle) => (
        <path key={angle} transform={"rotate(" + angle + " 9 9)"} d="M9 1.7v14.6" />
      ))}
    </g>
  ),
  WorkBuddy: <path d="m2 4 3.5 10L9 6l3.5 8L16 4" strokeWidth="2.6" />,
  小豆: (
    <>
      <path d="M2 10C2 5 9 1 13 3c5 2 3 10-2 12-4 2-9 0-9-5Z" fill="currentColor" stroke="none" />
      <path d="M5 12C9 12 8 6 13 6" stroke="white" strokeWidth="1.5" />
    </>
  ),
  豆包办公: (
    <>
      <path d="M3 2h8l4 4v10H3z" fill="currentColor" stroke="none" />
      <path d="M11 2v4h4" fill="white" opacity=".6" stroke="none" />
      <path d="M6 9h6m-6 3h4" stroke="white" strokeWidth="1.4" />
    </>
  ),
};

function ToolTag({ name }) {
  const mark = toolMarks[name];
  return (
    <span className="tp-tool" data-tool={name} title={"使用的工具 · " + name}>
      {mark && (
        <svg
          viewBox="0 0 18 18"
          width="15"
          height="15"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {mark}
        </svg>
      )}
      {name}
    </span>
  );
}

function Glyph({ name, size = 16 }) {
  const icons = {
    arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    agent: (
      <>
        <rect x="3.7" y="6.5" width="16.6" height="13.5" rx="5" />
        <path d="M12 6.5V3m-1 0h2M9 12v2.5m6-2.5V12M1 12v3m22-3v3" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icons[name]}
    </svg>
  );
}

export default function TaskPost({ post, detailHref }) {
  const title = useId();
  return (
    <article className="tp" aria-labelledby={title}>
      <div className="tp-public">
        <div className="tp-by">
          <a className="tp-author" href={post.href} aria-label={"查看" + post.author + "的个人主页"}>
            <span className="tp-avatar" aria-hidden="true">
              {post.avatarSrc ? <img src={post.avatarSrc} alt="" /> : <Avatar id={post.avatar} />}
            </span>
            <strong>{post.author}</strong>
          </a>
          <span className="tp-tags">
            {post.tool && <ToolTag name={post.tool} />}
            {post.agent && (
              <span className="tp-agent-tag">
                <Glyph name="agent" size={15} />
                {post.agent}
              </span>
            )}
          </span>
          <span className="tp-time">{post.updated}</span>
        </div>
        <h2 id={title}>
          {detailHref ? (
            <a className="post-link" href={detailHref}>
              {post.title || "查看原帖"}
            </a>
          ) : (
            post.title
          )}
        </h2>
        <p className="tp-summary">
          <SpecialistText text={post.summary} />
        </p>
        {post.preview && <div className="tp-preview">{post.preview}</div>}
      </div>
    </article>
  );
}
