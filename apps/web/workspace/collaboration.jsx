import { PeerSearch, isMeet } from "./peer-search.jsx";
import { SearchTime, timeError, suggestTime, timeLabel } from "./search-time.jsx";
import { GrantFields, grantError, grantPayload, initialGrant } from "./prechat-grant.jsx";
import {
  GrantFields as IntroductionFields,
  initialGrant as initialIntroduction,
  checkedGrant,
} from "./live-introductions.jsx";
import { Visibility, emptyPolicy } from "./privacy.jsx";
import { useLayoutEffect, useRef, useState } from "react";
import { collaborationSummary } from "../../../packages/contracts/src/collaboration-suggestion.ts";

const rows = [
  ["who", "寻找什么人", 32],
  ["goal", "希望一起做什么", 64],
  ["requirements", "具体要求", 56],
  ["alias", "匹配化名", 32],
];

export function CollaborationCard({ item, act, actor, zone }) {
  const [timing, changeTime] = useState(() =>
    suggestTime([item.goal, item.requirements, item.who].join(" "), zone),
  );
  const [intro, setIntro] = useState(initialIntroduction);
  const [privacy, setPolicy] = useState(emptyPolicy);
  const [grant, change] = useState(initialGrant);
  function updatePolicy(next) {
    if (!next.chat) change(initialGrant());
    setPolicy(next);
  }
  const [editing, edit] = useState(false);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [fields, set] = useState(() => Object.fromEntries(rows.map(([k]) => [k, item[k]])));
  const panel = useRef(null);
  useLayoutEffect(() => {
    if (editing) panel.current?.scrollIntoView({ block: "start" });
  }, [editing]);
  const summary = collaborationSummary(fields);
  const problem = privacy.chat ? grantError(grant, summary) : "";
  async function run(action) {
    if (busy) return;
    wait(true);
    warn("");
    try {
      if (action !== "confirm") await act(item, action);
      else if (actor)
        await act(
          item,
          action,
          fields,
          privacy,
          privacy.chat ? grantPayload(grant) : undefined,
          timing,
          checkedGrant(intro, privacy),
        );
      else await act(item, action, fields, null, null, timing);
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  if (
    (item.status === "pending" && isMeet(item)) ||
    (item.status === "matching" && (item.peerSearch || item.peerFirst))
  )
    return <PeerSearch {...{ item, actor, act, zone }} />;
  if (item.status === "dismissed") return <p role="status">好的，这次不匹配了。</p>;
  if (item.status !== "pending")
    return (
      <section className="match-suggestion" role="status">
        <strong>
          {item.status === "matching"
            ? "已开始匹配"
            : item.status === "paused"
              ? "已暂停匹配"
              : (item.endReason || item.end_reason) === "found"
                ? "已找到人"
                : (item.endReason || item.end_reason) === "expired"
                  ? "到期未找到"
                  : "匹配已结束"}
        </strong>
        {item.summary && (
          <p>
            {item.alias} · {item.summary}
          </p>
        )}
        <small>{timeLabel(item, zone)}</small>
        <div>
          <a href="#me/intents">查看我的意图</a>
          {item.status === "matching" && (
            <button className="intent-toggle" disabled={busy} onClick={() => run("pause")}>
              暂停匹配
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  return (
    <section ref={panel} className="match-suggestion intent-form" aria-label="意图建议">
      <strong>合作意图</strong>
      <span className="intent-meta pending">待确认</span>
      {rows
        .filter(([key]) => !actor || key !== "alias")
        .map(([key, label, max]) =>
          editing ? (
            <label key={key}>
              {label}
              <input
                value={fields[key]}
                maxLength={max}
                disabled={busy}
                onChange={(e) => set({ ...fields, [key]: e.target.value })}
              />
            </label>
          ) : (
            <dl key={key}>
              <dt>{label}</dt>
              <dd>{fields[key] || "暂无"}</dd>
            </dl>
          ),
        )}
      <SearchTime value={timing} onChange={changeTime} disabled={busy} zone={zone} />
      {actor ? (
        <>
          <Visibility
            actor={actor}
            value={privacy}
            onChange={updatePolicy}
            extra={
              <IntroductionFields
                values={intro}
                set={setIntro}
                busy={busy}
                proactive={privacy.chat && grant.autonomy !== "none"}
              />
            }
          >
            <p>{summary}</p>
          </Visibility>
          {privacy.chat && (
            <GrantFields
              draft={grant}
              onChange={change}
              disabled={busy}
              error={problem}
              introducing={intro.willing && intro.available}
            />
          )}
        </>
      ) : (
        <>
          <aside>
            允许用于匹配的信息
            <p>
              {fields.alias.trim()} · {summary}
            </p>
          </aside>
          <small>对方只能看到以上化名和摘要。不会自动联系对方或在广场发帖。</small>
        </>
      )}
      {(privacy.chat || privacy.group) &&
        (timing.long_term || timing.expires_at > Date.now() + 90 * 86400000) && (
          <small>预聊和自动建群授权最长 90 天，不随寻找期限自动延长。</small>
        )}
      {summary.length > 160 && <p role="alert">请将摘要缩短到 160 字以内。</p>}
      {error && <p role="alert">{error}</p>}
      <div>
        <button
          className="intent-save"
          disabled={
            busy ||
            !!timeError(timing) ||
            !!problem ||
            !fields.who.trim() ||
            !fields.goal.trim() ||
            !fields.alias.trim() ||
            summary.length > 160
          }
          onClick={() => run("confirm")}
        >
          {privacy.chat && grant.autonomy !== "none"
            ? "开始匹配并授权预聊"
            : editing
              ? "确认并开始匹配"
              : "开始匹配"}
        </button>
        <button type="button" disabled={busy} onClick={() => edit(!editing)}>
          {editing ? "预览" : "编辑"}
        </button>
        <button type="button" disabled={busy} onClick={() => run("dismiss")}>
          暂不需要
        </button>
      </div>
    </section>
  );
}
