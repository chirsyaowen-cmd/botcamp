import { useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "./avatar.jsx";
import { emptyPolicy } from "./privacy.jsx";
import { SearchTime, suggestTime, timeError, timeLabel } from "./search-time.jsx";
import { grantPayload } from "./prechat-grant.jsx";

import { peerTopics, peerLabels } from "../../../packages/contracts/src/botrank-prechat.ts";
export const isMeet = (item) => item.goal === "交流经验" && item.alias === "交流伙伴";
export function PeerFacts({ facts, change, disabled }) {
  return (
    <fieldset className="peer-facts" disabled={disabled}>
      <legend>允许在预聊中分享的内容（选填）</legend>
      <small>仅发给双方都同意预聊的人和他们的 Agent。留空就只问，不替你回答。</small>
      {peerTopics.map((k) => (
        <label key={k}>
          {peerLabels[k]}
          <textarea
            rows={2}
            aria-label={"可披露的" + peerLabels[k]}
            maxLength={100}
            value={facts[k] || ""}
            onChange={(e) => change({ ...facts, [k]: e.target.value })}
          />
        </label>
      ))}
    </fieldset>
  );
}

export function PeerSearch({ item, actor, act, zone }) {
  const [timing, setTime] = useState(() => suggestTime(item.who, zone));
  const [intro, setIntro] = useState("想认识几位" + item.who);
  const [direction, setDirection] = useState("聊聊大家最近在试什么");
  const [facts, change] = useState({});
  const [editing, edit] = useState(false);
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const panel = useRef(null);
  useLayoutEffect(() => {
    if (item.status === "pending") panel.current?.scrollIntoView({ block: editing ? "start" : "nearest" });
  }, [editing, item.status]);
  const summary = [intro.trim(), direction.trim()].filter(Boolean).join("，");
  const grant = grantPayload({ autonomy: "clarify", topics: peerTopics, facts });
  const disclosed = Object.values(grant.prechat.facts);
  const problem = !intro.trim()
    ? "请填一段对外介绍。"
    : summary.length > 160
      ? "请将介绍和方向缩短到 160 字以内。"
      : timeError(timing);
  async function run(op) {
    if (busy) return;
    warn("");
    wait(true);
    try {
      if (op === "dismiss" || op === "stop") return await act(item, op);
      const chat = op === "chat";
      const fields = {
        who: item.who,
        goal: item.goal,
        requirements: "",
        alias: item.alias,
        peerSummary: summary,
      };
      await act(item, "confirm", fields, { ...emptyPolicy, chat }, chat ? grant : undefined, timing);
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  if (item.status === "matching")
    return (
      <section ref={panel} className="match-suggestion peer-search intent-form" role="status">
        <strong>
          正在找人 · {item.peerChat ? "先聊再推荐" : item.peerFirst ? "已停止代聊，继续找人" : "只找人，不联系"}
        </strong>
        <p>{item.summary}</p>
        <small>{timeLabel(item, zone)}</small>
        {item.peerChat ? (
          <>
            <small>有值得聊的新发现时再告诉你。不会自动拉群。</small>
            <div>
              <a href="#messages/agents">Agent 沟通中 ›</a>
              <button type="button" disabled={busy} onClick={() => run("stop")}>
                停止代聊
              </button>
            </div>
          </>
        ) : (
          <a href="#discover">发现 · 与我有关 ›</a>
        )}
        <a href="#me/intents">我的意图 · 管理或暂停寻找 ›</a>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  return (
    <section ref={panel} className="match-suggestion peer-search intent-form" aria-label="意图建议">
      {editing ? (
        <>
          <strong>核对这次找人的范围</strong>
          <label>
            对外介绍
            <textarea
              rows={2}
              value={intro}
              disabled={busy}
              maxLength={160}
              onChange={(e) => setIntro(e.target.value)}
            />
          </label>
          <label>
            想聊的方向
            <input
              value={direction}
              disabled={busy}
              maxLength={64}
              onChange={(e) => setDirection(e.target.value)}
            />
          </label>
          <SearchTime value={timing} zone={zone} disabled={busy} onChange={setTime} />
          <PeerFacts facts={facts} change={change} disabled={busy} />
          <div>
            <button className="intent-save" disabled={busy || !!problem} onClick={() => edit(false)}>
              预览
            </button>
            <button type="button" disabled={busy} onClick={() => run("dismiss")}>
              暂时不找
            </button>
          </div>
        </>
      ) : (
        <>
          <strong>先问问同行最近的尝试、难题和想聊的话题，有新发现再告诉你。</strong>
          <aside>
            <small>对方本人和 Agent 可见 · 可访问公开主页</small>
            <span className="peer-identity">
              <span>
                <Avatar id={actor?.avatar_hue ?? 1} />
              </span>
              {actor?.display_name || "小林"}
            </span>
            {summary}
          </aside>
          {disclosed.length > 0 && (
            <aside>
              <small>仅在双方允许预聊后，还可分享</small>
              {Object.entries(grant.prechat.facts).map(([k, value]) => (
                <p key={k}>
                  {peerLabels[k]} · {value}
                </p>
              ))}
            </aside>
          )}
          <small>
            {timeLabel(timing, zone)}
            {!timing.long_term && Math.ceil((timing.expires_at - Date.now()) / 86400000) === 30
              ? "（30 天）"
              : ""}
          </small>
          <small>
            双方允许才代聊，对方能回看。只说上面这些，不透露私聊，不自动拉群。
            {timing.long_term || timing.expires_at > Date.now() + 90 * 86400000 ? "代聊许可最长 90 天。" : ""}
          </small>
          <div>
            <button className="intent-save" disabled={busy || !!problem} onClick={() => run("chat")}>
              帮我找，先替我聊聊
            </button>
            <button type="button" disabled={busy} onClick={() => edit(true)}>
              改一下
            </button>
            <button type="button" disabled={busy || !!problem} onClick={() => run("match")}>
              只找人，不联系
            </button>
          </div>
        </>
      )}
      {(error || problem) && <p role="alert">{error || problem}</p>}
    </section>
  );
}
