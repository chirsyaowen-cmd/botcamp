import { peerTopics } from "../../../packages/contracts/src/botrank-prechat.ts";
import { PeerFacts } from "./peer-search.jsx";
import { useFeedback } from "./live-feedback.js";
import { FeedbackManager, CardFeedback } from "./feedback.jsx";
import { PreChats } from "./prechat.jsx";
import { GrantFields, grantError, grantPayload, initialGrant } from "./prechat-grant.jsx";
import { Evidence, MatchHeader, MatchSummary } from "./evidence.jsx";
import { LiveRecommendation } from "./live-evidence.jsx";
import { Visibility, emptyPolicy, Prechat } from "./privacy.jsx";
import {
  GrantFields as IntroductionFields,
  initialGrant as initialIntroduction,
  checkedGrant,
  GrantManager,
  IntroductionRecord,
  IntroductionsPause,
} from "./live-introductions.jsx";
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { SearchTime, suggestTime, timeLabel, timeError } from "./search-time.jsx";
import { EndReason, FinishSearch } from "./search-actions.jsx";
import { request, useAuthorizedRead } from "./live-api.js";
import { usePostReports, ReportCenter, ReportPost } from "./post-reports.jsx";
import { Composer, PublicPost, Reader } from "./task-post/compose.jsx";
import TaskPost from "./task-post/TaskPost.jsx";

const rank = (body) => request("botrank", body);
export function useMatching(warn, route) {
  const [result, set] = useState();
  const view = result?.route === route ? result.view : { cards: [], intents: [] };
  const [refresh, tick] = useState(0);
  const [, intent, focus] = route.match(/^#discover\/match\/([\w-]+)(?:\/([\w-]+))?$/) || [];
  const [selected, setSelected] = useState();
  function select(value) {
    if (intent && value) location.hash = "#discover/match/" + value;
    else setSelected(value);
  }
  const [busy, lock] = useState(false);
  const [notice, notify] = useState("");
  const reload = () => tick((n) => n + 1);
  useEffect(() => {
    let active = true,
      timer;
    const managing = route.split("?")[0] === "#me/intents";
    const history = managing || route === "#me";
    if (route && !history && !/^#(?:discover(?:\/match\/.*)?|messages\/agents(?:\/.*)?)$/.test(route)) return;
    async function load() {
      try {
        const view = await rank(
          history ? { kind: "searchHistory" } : { kind: "list", intentId: intent || selected, readOnly: true },
        );
        if (active) {
          set({ route, view });
          if (managing) timer = setTimeout(load, 5000);
        }
      } catch (e) {
        if (active) {
          set(undefined);
          warn(e.message);
          select(undefined);
        }
      }
    }
    load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [route, selected, refresh]);
  async function apply(body) {
    if (busy) return;
    lock(true);
    try {
      const r = await rank({ ...body, confirmed: true });
      if (r.notice) notify(r.notice);
      select(undefined);
      reload();
      return r;
    } catch (e) {
      warn(e.message);
      reload();
    } finally {
      lock(false);
    }
  }
  const feedback = useFeedback(route, reload);
  return {
    view,
    ready: result?.route === route,
    focus,
    busy,
    apply,
    select,
    reload,
    feedback,
    notice,
    items: [],
    counts: { matching: view.intents.length },
  };
}

function policyFields(saved) {
  return Object.fromEntries(Object.keys(emptyPolicy).map((k) => [k, saved[k]]));
}

function updateGrant(intent, privacy, grant) {
  return {
    kind: "prechatGrant",
    intentId: intent.intentId,
    version: intent.grantVersion || 0,
    previousRevision: intent.policyRevision,
    privacy,
    ...grant,
  };
}

function searchAction(item, op, extra) {
  return { kind: "search", op, intentId: item.intentId, revision: item.revision, ...extra };
}

function RemoveHistory({ busy, remove }) {
  const [check, show] = useState(false);
  if (!check)
    return (
      <div className="intent-grant-actions">
        <button className="intent-revoke" disabled={busy} onClick={() => show(true)}>
          删除旧需求
        </button>
      </div>
    );
  return (
    <section className="intent-form">
      删除后不能再从这里或主 Agent 找回这些条件。
      <div>
        <button type="button" disabled={busy} onClick={() => show(false)}>
          取消
        </button>
        <button disabled={busy} onClick={remove}>
          确认删除旧需求
        </button>
      </div>
    </section>
  );
}

export function IntentManager({ matching: m, actor, warn, zone }) {
  const [edit, open] = useState(null);
  const [saving, wait] = useState(false);
  const { intents, paused = [], ended = [] } = m.view;
  const p = m.privacy;
  const [privacy, setPolicy] = useState(emptyPolicy);
  const [grant, change] = useState(initialGrant);
  const [intro, setIntro] = useState(initialIntroduction);
  const [summary, write] = useState("");
  const [timing, setTiming] = useState({});
  const [chosen, pick] = useState(false);
  const [filter, filterBy] = useState("all");
  const [params] = useState(() => new URLSearchParams(location.hash.split("?")[1]));
  const opened = useRef(false);
  const requestId = useRef();
  const preview = useRef();
  const text = summary.trim();
  const problem = privacy.chat ? grantError(grant, text) : "";
  const proactive = privacy.chat && grant.autonomy !== "none";
  const busy = saving || m.busy || m.intro.busy;
  const current = edit?.intentId && intents.find((i) => i.intentId === edit.intentId);
  const stale =
    edit?.intentId &&
    (!current ||
      current.revision !== edit.revision ||
      current.grantVersion !== edit.grantVersion ||
      (edit.managed &&
        p.policies?.find((v) => v.intentId === edit.intentId)?.revision !== edit.policyRevision));
  const sameText = edit?.intentId && edit.summary === text;
  const changedTime =
    edit?.intentId &&
    (!!edit.longTerm !== !!timing.long_term || (!timing.long_term && edit.expiresAt !== timing.expires_at));
  const samePolicy =
    edit && JSON.stringify([privacy, grant, intro]) === JSON.stringify([edit.policy, edit.grant, edit.intro]);
  const onlyTime = sameText && samePolicy && changedTime;
  const sourceGone = edit?.source && !ended.some((i) => i.intentId === edit.source);
  const filters = {
    all: ["全部", [...intents, ...paused, ...ended]],
    matching: ["正在匹配", intents],
    paused: ["已暂停", paused],
    ended: ["已结束", ended],
  };
  const same =
    edit?.managed &&
    (!edit.introduction || intro.managed) &&
    text === edit.summary &&
    intro.topic.trim() === (edit.introduction?.topic || "");
  const privateOnly = same && !!edit.introduction;
  const peerIntent = (i) =>
    i?.managed &&
    i.role === "buddy" &&
    i.domain === "custom" &&
    (i.peerFirst ||
      i.prechat?.topics.some((t) => peerTopics.includes(t)) ||
      (!i.prechat &&
        !m.intro.view?.grants[i.intentId] &&
        !p.policies?.find((v) => v.intentId === i.intentId)?.chat));
  const peerEdit = edit?.peerEdit;
  function allowPeer(enabled) {
    setPolicy({ ...privacy, chat: enabled, group: false });
    change(enabled ? { autonomy: "clarify", topics: peerTopics, facts: {} } : initialGrant());
  }
  function updateIntent(summaryText, next) {
    // A replacement intent gets new grants. Never carry over reviewed facts or automatic contact.
    if (edit.intentId && (summaryText !== summary || next.topic !== intro.topic)) {
      updatePolicy({ ...privacy, chat: false, group: false });
      next = { ...initialIntroduction(), topic: next.topic };
    }
    if (!chosen && summaryText !== summary) setTiming(suggestTime(summaryText, zone));
    write(summaryText);
    setIntro(next);
  }
  function updatePolicy(next) {
    if (!next.chat) change(initialGrant());
    setPolicy(next);
  }
  function begin(item) {
    const saved = p.policies?.find((policy) => policy.intentId === item.intentId);
    if (item.managed && (!saved || !m.intro.view)) return warn("请稍等，正在核对授权");
    const introduction = m.intro.view?.grants[item.intentId];
    const intro = initialIntroduction(introduction);
    setIntro(intro);
    const policy = saved ? policyFields(saved) : emptyPolicy;
    const grant = saved?.chat ? initialGrant(item) : initialGrant();
    setPolicy(policy);
    change(grant);
    write(item.summary || "");
    setTiming(
      item.intentId
        ? item.longTerm
          ? { long_term: true }
          : { long_term: false, expires_at: item.expiresAt }
        : suggestTime(item.summary, zone),
    );
    pick(!!item.intentId);
    preview.current = null;
    open({
      ...item,
      policy,
      grant,
      intro,
      introduction,
      policyRevision: saved?.revision,
      peerEdit: peerIntent(item),
    });
  }
  async function restart(item, request) {
    if (item.personalBound) return warn("这条需求关联的资料必须重新选择，请新增需求。");
    if (requestId.current?.intentId !== item.intentId)
      requestId.current = { intentId: item.intentId, id: request || crypto.randomUUID() };
    const result = await m.apply(searchAction(item, "restart", { requestId: requestId.current.id }));
    if (!result?.draftId) return;
    requestId.current = null;
    begin({ source: item.intentId, draftId: result.draftId, summary: item.summary });
  }
  useEffect(() => {
    if (opened.current || !m.ready || busy || edit) return;
    const source = params.get("restart");
    const id = source || params.get("id");
    if (!id) return;
    const item = (source ? ended : intents).find((i) => i.intentId === id);
    if (!source && item?.managed && (!m.intro.view || !p.policies?.some((policy) => policy.intentId === id)))
      return;
    opened.current = true;
    if (!item) return warn("这条需求已变化，请在列表中重新核对。");
    if (source) restart(item, params.get("request"));
    else begin(item);
  }, [m.ready, m.view, p.policies, m.intro.view, busy, edit]);
  function close() {
    open(null);
    if (params.has("id") || params.has("restart")) location.replace("#me/intents");
  }
  async function cancel() {
    if (
      edit.draftId &&
      !sourceGone &&
      !(await m.apply({ kind: "search", op: "cancel", intentId: edit.draftId }))
    )
      return;
    close();
  }
  async function revoke(item, saved) {
    if (!item.managed)
      return m.apply({
        kind: "prechatGrant",
        intentId: item.intentId,
        version: item.grantVersion,
        autonomy: "none",
      });
    if (!saved) return warn("请稍等，正在核对授权");
    const policy = { ...policyFields(saved), chat: false };
    if (await m.apply(updateGrant({ ...item, policyRevision: saved.revision }, policy, { autonomy: "none" }))) {
      p.reload();
      m.intro.reload();
    }
  }
  async function submit(e) {
    e.preventDefault();
    if (!text || busy || stale || sourceGone || problem || timeError(timing)) return;
    if ((edit.managed && sameText && samePolicy && !changedTime) || (edit.personalBound && !onlyTime))
      return close();
    wait(true);
    try {
      const payload = proactive ? grantPayload(grant) : { autonomy: "none" };
      const time = timing.long_term ? { longTerm: true } : { longTerm: false, expiresAt: timing.expires_at };
      const introduction = privateOnly || peerEdit ? undefined : checkedGrant(intro, privacy);
      if (onlyTime) {
        if (!(await m.apply(searchAction(edit, "time", time)))) return;
      } else if (same && (privateOnly || !introduction)) {
        if (changedTime && !(await m.apply(searchAction(edit, "time", time)))) return;
        if (proactive || edit.prechat) {
          if (!(await m.apply(updateGrant(edit, privacy, payload)))) return;
          p.reload();
        } else {
          await p.run({
            op: "configure",
            intentId: edit.intentId,
            revision: edit.policyRevision,
            privacy,
            confirmed: true,
          });
          m.reload();
        }
      } else {
        // Keep the same draft across a lost response, including a restart from history.
        const mode = edit.intentId
          ? { domain: edit.domain, role: edit.role }
          : introduction?.topic
            ? { domain: "custom", role: "buddy" }
            : {};
        const key = JSON.stringify([text, mode]);
        if (!edit.draftId && preview.current?.key !== key) {
          const { draftId } = await rank({ kind: "preview", text, previousId: edit.intentId, ...mode });
          preview.current = { key, draftId };
        }
        const draftId = edit.draftId || preview.current.draftId;
        if (
          !(await m.apply({
            kind: "publish",
            draftId,
            summary: text,
            previousRevision: edit.policyRevision,
            disclosed: [],
            privacy,
            ...payload,
            ...time,
            introduction,
            ...(edit.intentId
              ? {
                  previousGrantVersion: edit.grantVersion || 0,
                  previousSearchRevision: edit.revision,
                  previousIntroductionRevision: edit.introduction?.revision || 0,
                }
              : {}),
          }))
        )
          return;
        p.reload();
      }
      m.intro.reload();
      filterBy("all");
      close();
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  async function finish(item, matchId) {
    if (!(await m.apply(searchAction(item, matchId ? "found" : "stop", { matchId })))) return;
    p.reload();
    m.intro.reload();
    filterBy("ended");
  }
  return (
    <main className="account">
      <div className="account-inner">
        <div className="intent-toolbar">
          <a href="#me">‹</a>
          <h1>我的意图</h1>
          <button onClick={() => begin({})} disabled={!!edit || busy}>
            ＋ 新增
          </button>
        </div>
        <div className="intent-filters" role="group" aria-label="按状态筛选">
          {Object.entries(filters).map(([id, [label, rows]]) => (
            <button
              key={id}
              aria-pressed={id === filter}
              disabled={busy || !!edit}
              onClick={() => filterBy(id)}
            >
              {label}
              {id !== "all" && <span> {rows.length}</span>}
            </button>
          ))}
        </div>
        {edit &&
          (sourceGone || stale ? (
            <section className="intent-form">
              <p role="alert">需求已变化或失效，请重新核对。</p>
              <button type="button" onClick={close}>
                返回列表
              </button>
            </section>
          ) : (
            <form className="intent-form" onSubmit={submit}>
              {edit.draftId && <p>再次寻找 · 请核对新日期、预算和对方可见的内容。预聊及建群需要重新授权。</p>}
              <SearchTime
                value={timing}
                onChange={(value) => {
                  pick(true);
                  setTiming(value);
                }}
                disabled={busy}
                zone={zone}
              />
              {edit.personalBound ? (
                <>
                  <strong>{edit.summary}</strong>
                  <p>此需求关联了授权资料。这里只修改寻找期限，原资料过期或撤回后会停止使用。</p>
                </>
              ) : (
                <>
                  {peerEdit ? (
                    <section className="pv-editor">
                      <label>
                        对外介绍与方向
                        <textarea
                          name="text"
                          maxLength={160}
                          required
                          aria-label="修改意图"
                          value={summary}
                          disabled={busy}
                          onChange={(e) => updateIntent(e.target.value, intro)}
                        />
                      </label>
                      <small>
                        对方本人和 Agent 可见你的昵称、头像与以上文字，可查看公开主页。修改介绍后要重新授权。
                      </small>
                      <label>
                        <input
                          type="checkbox"
                          checked={privacy.chat}
                          disabled={busy}
                          onChange={(e) => allowPeer(e.target.checked)}
                        />
                        先替我聊聊，有新发现再推荐
                      </label>
                      {privacy.chat && (
                        <>
                          <p>双方允许才问最近的尝试、难题和愿聊的话题。不透露私聊，不自动拉群。</p>
                          <PeerFacts
                            facts={grant.facts}
                            disabled={busy}
                            change={(facts) => change({ ...grant, facts })}
                          />
                          {problem && <small role="alert">{problem}</small>}
                        </>
                      )}
                    </section>
                  ) : (
                    <>
                      <Visibility
                        actor={actor}
                        value={privacy}
                        onChange={updatePolicy}
                        options={!privateOnly}
                        extra={
                          <IntroductionFields
                            values={intro}
                            set={(next) => updateIntent(summary, next)}
                            busy={busy}
                            privateOnly={privateOnly}
                            proactive={proactive}
                          />
                        }
                      >
                        <textarea
                          name="text"
                          placeholder="合作需求与可公开的条件"
                          aria-label="修改意图"
                          required
                          autoFocus
                          maxLength={160}
                          value={summary}
                          disabled={busy}
                          onChange={(e) => updateIntent(e.target.value, intro)}
                        />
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
                  )}
                  {(privacy.chat || privacy.group) &&
                    (timing.long_term || timing.expires_at > Date.now() + 90 * 86400000) && (
                      <p>预聊和自动建群授权最长 90 天，不随长期寻找自动续期。</p>
                    )}
                  {onlyTime ? (
                    <p>仅修改寻找期限。不会延长代聊、建群和资料授权。</p>
                  ) : (
                    <p>
                      确认后开始匹配，不会发帖。
                      {edit.intentId && !edit.managed
                        ? "旧意图保留原化名，确认更新后才使用当前身份。"
                        : edit.intentId
                          ? "修改后请重新核对临时披露，旧许可将失效。"
                          : ""}
                    </p>
                  )}
                </>
              )}
              <div>
                <button type="button" disabled={busy} onClick={cancel}>
                  取消
                </button>
                <button className="intent-save" disabled={busy || !!problem || !!timeError(timing) || !text}>
                  {proactive && !onlyTime
                    ? edit.intentId
                      ? "保存预聊授权"
                      : "确认匹配并授权预聊"
                    : edit.intentId
                      ? "确认更新并匹配"
                      : "确认并开始匹配"}
                </button>
              </div>
            </form>
          ))}
        <ul className="intent-list">
          {filters[filter][1].map((i) => {
            const stopped = paused.includes(i);
            const done = ended.includes(i);
            const saved = p.policies?.find((v) => v.intentId === i.intentId);
            const loading = i.managed && (!saved || !m.intro.view);
            const mode = peerIntent(i)
              ? i.prechat
                ? "先聊再推荐"
                : i.peerFirst
                  ? "已停止代聊"
                  : "只找人，不联系"
              : i.prechat
                ? i.autonomy === "propose"
                  ? "预聊并拟方案"
                  : "只核实条件"
                : saved?.chat
                  ? "已允许预聊"
                  : "仅匹配";
            const disabled = busy || !!edit;
            const revokeButton = i.prechat && (
              <button
                className="intent-revoke"
                type="button"
                disabled={disabled || (i.managed && !saved)}
                onClick={() => revoke(i, saved)}
              >
                {peerIntent(i) ? "停止代聊" : "撤销预聊授权"}
              </button>
            );
            return (
              <li key={i.intentId + "-" + i.revision}>
                <div className="intent-line">
                  <button
                    className="intent-copy"
                    disabled={done || stopped || disabled || loading}
                    onClick={() => begin(i)}
                  >
                    <strong>{i.summary}</strong>
                    {done ? (
                      <EndReason reason={i.endReason} count={i.closedCount} />
                    ) : (
                      <span className={"intent-meta " + (stopped ? "paused" : "matching")}>
                        {stopped ? "已暂停" : "正在匹配"} · {i.alias} · {mode}
                      </span>
                    )}
                    <small>{timeLabel(i, zone)}</small>
                  </button>
                  {done ? (
                    !i.personalBound && (
                      <button className="intent-review" disabled={disabled} onClick={() => restart(i)}>
                        再次寻找
                      </button>
                    )
                  ) : (
                    <button
                      className="intent-toggle"
                      disabled={disabled}
                      onClick={async () => {
                        if (
                          await m.apply({
                            kind: stopped ? "resume" : "pause",
                            intentId: i.intentId,
                            revision: i.revision,
                          })
                        ) {
                          p.reload();
                          m.intro.reload();
                        }
                      }}
                    >
                      {stopped ? "恢复" : "暂停"}
                    </button>
                  )}
                </div>
                {done ? (
                  <RemoveHistory
                    busy={disabled}
                    remove={() => m.apply({ kind: "withdraw", intentId: i.intentId, revision: i.revision })}
                  />
                ) : stopped ? (
                  revokeButton && <div className="intent-grant-actions">{revokeButton}</div>
                ) : (
                  <FinishSearch
                    candidates={i.candidates}
                    busy={disabled}
                    finish={(matchId) => finish(i, matchId)}
                  >
                    {!i.personalBound &&
                      (peerIntent(i) || !m.intro.view?.grants[i.intentId] || saved?.chat) && (
                        <button
                          className="intent-grant"
                          type="button"
                          disabled={disabled || loading}
                          onClick={() => begin(i)}
                        >
                          {saved?.chat || i.prechat ? "修改预聊授权" : "授权预聊"}
                        </button>
                      )}
                    {revokeButton}
                  </FinishSearch>
                )}
                {!done && !edit && !peerIntent(i) && (
                  <GrantManager intro={m.intro} item={i} disabled={stopped || busy} onSave={m.reload} />
                )}
              </li>
            );
          })}
          {!filters[filter][1].length && (
            <li className="intent-empty">{m.ready ? "暂无意图" : "正在核对需求…"}</li>
          )}
        </ul>
        {p.error && <p role="alert">{p.error}</p>}
        {!edit && <IntroductionsPause intro={m.intro} />}
      </div>
    </main>
  );
}

function Match({ card: c, m, menu, evidence }) {
  const [talk, show] = useState(null);
  const [text, write] = useState("");
  const [pending, wait] = useState(false);
  const [error, warn] = useState("");
  const op = (action) => rank({ kind: "negotiate", confirmed: true, matchId: c.matchId, action });
  async function send(action) {
    if (pending) return;
    wait(true);
    warn("");
    try {
      const latest = talk;
      const scope = text.trim();
      const result = (
        await op({
          op: action,
          version: latest?.version,
          ...(action === "offer" ? { formal: false, proposals: [{ scope }] } : {}),
        })
      ).negotiation;
      show(result);
      if (action === "offer") write("");
      if (action !== "view") m.reload();
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <article className="tp">
      <div className="tp-public">
        {evidence || c.external ? (
          <MatchHeader menu={menu}>
            <strong>{c.alias}</strong>
          </MatchHeader>
        ) : (
          <strong>{c.alias}</strong>
        )}
        <h2>{c.summary}</h2>
        {c.external ? (
          <Evidence card={c} data={{ sources: [] }}>
            <small>对方通过介绍信分享，只能核对信中披露的内容。签名不能证明交易或能力。</small>
          </Evidence>
        ) : (
          evidence || <MatchSummary card={c} />
        )}
        {c.questions?.map((q) => (
          <p key={q}>{q}</p>
        ))}
        {c.prechatId && (
          <a className="pc-handback" href={"#messages/agents/" + c.prechatId}>
            查看完整预聊
          </a>
        )}
        {c.negotiationId ? (
          <button className="tp-action" disabled={pending} onClick={() => send("view")}>
            {talk ? "刷新沟通记录" : "查看沟通记录"}
          </button>
        ) : (
          !c.prechatId &&
          !c.external && (
            <a className="pc-handback" href="#me/intents">
              {m.view.intents.find((i) => i.intentId === m.view.intentId)?.prechat
                ? "管理预聊授权"
                : "仅匹配 · 设置预聊授权"}
            </a>
          )
        )}
        {talk?.rounds.map((r) => (
          <p key={r.round}>
            {r.mine ? "我" : "对方"}
            {r.source === "agent" ? "的 Agent" : ""} · {r.proposals.map((p) => p.terms.scope).join(" / ")}
          </p>
        ))}
        {talk?.state === "open" && (
          <div className="pf-form">
            <label>
              以本人身份回复
              <textarea value={text} onChange={(e) => write(e.target.value)} />
            </label>
            <div className="pf-end">
              <button disabled={pending || !text.trim()} onClick={() => send("offer")}>
                本人发送
              </button>
            </div>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
  );
}

export function Opportunities({ matching: m, talks }) {
  const filters = !m.focus && m.view.intents.length > 1 && (
    <div className="recent-filters feedback-filters">
      {m.view.intents.map((i) => (
        <button
          key={i.intentId}
          title={i.summary}
          aria-pressed={m.view.intentId === i.intentId}
          onClick={() => m.select(i.intentId)}
        >
          {i.summary}
        </button>
      ))}
    </div>
  );
  const records = new Map(m.intro.records.map((r) => [r.matchId, r]));
  const cards = m.view.cards.filter((c) =>
    m.focus
      ? c.matchId === m.focus
      : (!records.has(c.matchId) || records.get(c.matchId)?.peerDiscovery) &&
        (talks === undefined || !!c.negotiationId === talks),
  );
  if (talks) {
    const threads = new Map((m.privacy.threads || []).map((c) => [c.matchId, c]));
    // Preserve earlier negotiations even when a rule excludes them from discovery.
    for (const c of [...cards, ...(m.view.history || [])])
      if (!c.prechatId && !threads.has(c.matchId)) threads.set(c.matchId, c);
    function renderExtra(chat, expanded) {
      const r = records.get(chat.matchId);
      if (r?.room)
        return (
          <a className="pc-handback" href={"#messages/chat/" + r.room}>
            打开匹配群 ›
          </a>
        );
      const share = threads.get(chat.matchId) || r;
      return (
        <>
          {r && <IntroductionRecord record={r} intro={m.intro} transcript={false} />}
          {expanded && share?.peer?.id && (
            <Prechat
              card={{ ...share, prechatId: chat.matchId }}
              privacy={m.privacy}
              inline
              showChoice={!r && !!m.intro.view}
            />
          )}
        </>
      );
    }
    function renderLegacy(automatic) {
      // Use one conversation per match, even if files or introduction decisions also exist.
      const rows = [];
      for (const r of records.values()) {
        if (r.room || automatic.has(r.matchId)) continue;
        rows.push(
          <IntroductionRecord key={r.id} record={r} intro={m.intro}>
            {r.peer.id && r.state !== "expired" && (
              <Prechat card={threads.get(r.matchId) || r} privacy={m.privacy} showChoice={false} />
            )}
          </IntroductionRecord>,
        );
      }
      for (const c of threads.values()) {
        if (records.has(c.matchId) || automatic.has(c.matchId)) continue;
        rows.push(
          c.peer ? (
            <Prechat key={c.matchId} card={c} privacy={m.privacy} showChoice={!!m.intro.view} />
          ) : (
            <Match key={c.matchId} card={c} m={m} />
          ),
        );
      }
      return rows.length ? rows : null;
    }
    return (
      <>
        {m.intro.error && <p role="alert">{m.intro.error}</p>}
        {m.view.intents.some((i) => !i.managed) && filters}
        <PreChats renderExtra={renderExtra} renderLegacy={renderLegacy} />
      </>
    );
  }
  const menu = (c) =>
    c.canGiveFeedback && c.recommendationId && <CardFeedback card={c} feedback={m.feedback} />;
  return (
    <>
      {m.focus && (
        <a className="tp-action" href="#discover">
          全部智能匹配
        </a>
      )}
      {filters}
      <FeedbackManager {...m.feedback} />
      {m.notice && <p role="status">{m.notice}</p>}
      {cards.map((c) =>
        c.external ? (
          <Match menu={menu(c)} key={c.matchId} card={c} m={m} />
        ) : (
          <LiveRecommendation key={c.matchId} card={c} tick={m.privacy.tick} reload={m.reload}>
            {(evidence, data) =>
              c.peer ? (
                <Prechat
                  menu={menu(c)}
                  card={c}
                  privacy={m.privacy}
                  showChoice={!records.has(c.matchId) && !!m.intro.view}
                  evidence={evidence}
                  delegated={data.delegated}
                />
              ) : c.managed ? (
                <article className="tp">
                  <div className="tp-public">
                    <MatchHeader menu={menu(c)}>
                      <strong>{c.alias}</strong>
                    </MatchHeader>
                    <h2>{c.summary}</h2>
                    <small>保留原匹配身份，双方确认新隐私设置后可预聊。</small>
                    {evidence}
                  </div>
                </article>
              ) : (
                <Match menu={menu(c)} card={c} m={m} evidence={evidence} />
              )
            }
          </LiveRecommendation>
        ),
      )}
      {!cards.length &&
        (m.view.intents.find((i) => i.intentId === m.view.intentId)?.peerFirst ? (
          <p className="empty">
            还没有可推荐的新发现 · <a href="#messages/agents">查看预聊进展</a>
          </p>
        ) : (
          <p className="empty">
            暂无匹配 · <a href="#me/intents">我的意图</a>
          </p>
        ))}
    </>
  );
}

// 普通帖子已有自己的标题、作者主页和附件展示规则。
function isQuotedPost(post) {
  const file = post.artifact;
  return (
    !post.source_task_id &&
    file?.title === "引用正文" &&
    file.filename === "quote.txt" &&
    !file.task_id &&
    !file.unified_diff &&
    !!file.content
  );
}

function publicCopy(post) {
  return {
    author: post.author.display_name,
    avatar: post.author.avatar_hue,
    text: post.body,
    quote: post.artifact?.content ?? null,
  };
}

function inSquare(post) {
  return post && !post.channel && !post.circle && !post.author.is_demo_account;
}

export function useSquarePost(id) {
  const result = useAuthorizedRead(id ? "social/posts/" + encodeURIComponent(id) : null);
  const row = result?.data?.post;
  const post = inSquare(row) && row.post_id === id ? row : null;
  const visible = post && (isQuotedPost(post) ? post.body : post.title || post.body);
  const reference = post
    ? {
        id,
        revision: post.edited_at || post.created_at,
        author: post.author.display_name,
        title:
          visible
            .replace(/(?:^|\s)#specialist\/[a-f0-9]{32}$/, "")
            .trim()
            .slice(0, 90) || "专属助手",
      }
    : {
        id,
        unavailable: true,
        checking: !result,
        title: result ? "无法查看原帖，请检查权限或网络" : "正在核对原帖…",
      };
  return { post, reference };
}

export function LiveDiscover({ square, id, detail, matching, actor }) {
  const reader = useRef();
  const position = useRef({ id: null, top: 0 });
  useLayoutEffect(() => {
    if (id !== position.current.id) position.current = { id, top: 0 };
    if (detail.post) reader.current.scrollTop = position.current.top;
  }, [id, !!detail.post]);
  const [version, tick] = useState(0);
  const [reading, read] = useState(null);
  const refresh = () => tick((n) => n + 1);
  const reports = usePostReports(square, refresh);
  const load = useCallback(() => request("social/feed").then((r) => r.items), [version]);
  // The current post and the private question share a single permission-checked
  // detail. Never fall back to an earlier feed snapshot if detail access is lost.
  const feed = useAuthorizedRead(square && !id ? load : null);
  const posts = (feed?.data || []).filter(inSquare);
  function published(post) {
    refresh();
    read(post.post_id);
  }
  useEffect(() => {
    read(null);
  }, [square, id]);
  const shown = id ? (detail.post ? [detail.post] : []) : posts;
  const selected = reading && shown.find((p) => p.post_id === reading && p.author.actor_id === actor.actor_id);
  const preview = selected && publicCopy(selected);
  const link = (p) => (id ? null : "#discover/square/" + encodeURIComponent(p.post_id));
  return (
    <main className="discover" aria-label="发现">
      <div className="feed-tabs" role="navigation" aria-label="发现内容">
        <a href="#discover" aria-current={!square ? "page" : undefined}>
          与我有关
        </a>
        <a href="#discover/square" aria-current={square ? "page" : undefined}>
          广场
        </a>
        {square && !id && (
          <Composer
            actorId={actor.actor_id}
            owner={{ owner: actor.display_name, avatar: actor.avatar_hue }}
            publish={published}
          />
        )}
      </div>
      {square && reading && preview && <Reader live post={preview} close={() => read(null)} />}
      <div
        className="feed-reader"
        ref={reader}
        onScroll={(event) => {
          if (detail.post) position.current.top = event.currentTarget.scrollTop;
        }}
      >
        <div className="feed">
          {square ? (
            <>
              {id && <button onClick={() => history.back()}>‹ 返回</button>}
              <ReportCenter reports={reports} />
              {shown.map((p) => {
                const own = p.author.actor_id === actor.actor_id;
                const post = {
                  id: p.post_id,
                  author: p.author.display_name,
                  href: "#profile/" + p.author.actor_id,
                  avatar: p.author.avatar_hue,
                  title: p.title,
                  summary: p.body,
                  updated: new Date(p.updated_at).toLocaleDateString(),
                };
                return (
                  <div key={p.post_id} className="square-post">
                    {isQuotedPost(p) ? (
                      <>
                        <PublicPost post={publicCopy(p)} detailHref={link(p)} />
                        {own && <button onClick={() => read(p.post_id)}>读者视角</button>}
                      </>
                    ) : (
                      <TaskPost post={post} detailHref={link(p)} />
                    )}
                    {!own && <ReportPost reports={reports} post={post} />}
                  </div>
                );
              })}
              {(id || feed) && !shown.length && (
                <p className="empty">
                  {id ? detail.reference.title : feed.error ? "帖子已不可见或暂时无法读取" : "暂无公开帖子"}
                </p>
              )}
            </>
          ) : (
            <Opportunities matching={matching} />
          )}
        </div>
      </div>
    </main>
  );
}
