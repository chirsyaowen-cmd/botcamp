import { useState } from "react";
import { matchesCollaborationRecord as matchesRecord } from "../../../packages/contracts/src/a2a.ts";
import { Detail } from "./identity/Portfolio.jsx";
import { Avatar } from "./avatar.jsx";

export const categories = [
  {
    id: "work",
    label: "合作过的人",
    href: "#contacts",
    prompt: "搜名字，或一起做过的事",
    detail: "一起做过的事",
  },
  {
    id: "following",
    label: "我关注的",
    href: "#contacts/following",
    prompt: "搜名字、职业或简介",
    detail: "个人简介",
  },
  {
    id: "friends",
    label: "好友",
    href: "#contacts/friends",
    prompt: "搜名字或认识的经历",
    detail: "我们怎么认识的",
  },
];

function Glyph({ name }) {
  const path = {
    search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15.5 15.5l5 5",
    next: "m9 6 6 6-6 6",
    close: "m6 6 12 12M6 18 18 6",
    chat: "M6 19l-3 1 1.3-4A9 9 0 1 1 6 19ZM8 11h8m-8 4h5",
  };
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path[name]} />
    </svg>
  );
}

export function PartnerList({ data, query, clear, people = [] }) {
  const [selection, select] = useState(null);
  const groups = new Map();
  for (const row of data.collaborations) {
    if (!row.partner) continue;
    const key = row.partnerKey || row.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const matching = [];
  for (const [key, rows] of groups) {
    const hit = rows.find((r) => matchesRecord(r, query));
    if (hit) matching.push({ key, rows, hit });
  }
  const show = (next) => select(next && { kind: next.kind, id: next.item.id });
  const item = selection && data[selection.kind].find((it) => it.id === selection.id);
  const others = item && selection.kind === "collaborations" && groups.get(item.partnerKey || item.id);
  return (
    <div className="people-list" role="region" aria-label={categories[0].label}>
      {matching.map(({ key, rows, hit }) => {
        const profile = hit.actorId && people.find((p) => p.actor_id === hit.actorId);
        const href = profile ? "#profile/" + profile.actor_id : null;
        const portrait = (
          <span className="portrait">
            <Avatar id={profile?.avatar_hue || 8} />
          </span>
        );
        return (
          <div key={key} className="person-row past-partner">
            <span className="people-identity">
              {href ? (
                <a href={href} className="avatar-link" aria-label={"查看" + hit.partner + "的个人主页"}>
                  {portrait}
                </a>
              ) : (
                portrait
              )}
              <span>
                <strong>{hit.partner}</strong>
                <small>{rows.length} 次协作</small>
              </span>
            </span>
            <button
              className="people-memory row-target"
              aria-haspopup="dialog"
              aria-label={hit.partner + "，" + hit.title}
              onClick={() => show({ kind: "collaborations", item: hit })}
            >
              <span>{hit.title}</span>
              <small>{hit.date}</small>
            </button>
            <Glyph name="next" />
          </div>
        );
      })}
      {!matching.length && (
        <div className="people-empty" role="status">
          {data.historyError ||
            (data.loadingHistory
              ? "正在读取协作记录…"
              : query.trim()
                ? "没有找到相关的合作伙伴"
                : "一起做过事的人会出现在这里")}
          {query && <button onClick={clear}>清空搜索</button>}
        </div>
      )}
      {item && (
        <Detail
          privateHistory
          data={data}
          selected={{ kind: selection.kind, item }}
          show={show}
          close={() => select(null)}
        >
          {others?.length > 1 && (
            <div className="record-switch" aria-label="一起做过的事">
              {others.map((r) => (
                <button
                  key={r.id}
                  aria-pressed={item.id === r.id}
                  onClick={() => show({ kind: "collaborations", item: r })}
                >
                  {r.title} · {r.date}
                </button>
              ))}
            </div>
          )}
        </Detail>
      )}
    </div>
  );
}
