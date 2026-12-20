import { SuggestedPosts } from "./task-post/post-inbox.jsx";
import { isMeet } from "./peer-search.jsx";
import { PostQuote, usePostTurn } from "./post-discussion.jsx";
import { FeedbackUndo } from "./feedback.jsx";
import { IntroductionRecord, IntroductionsPause } from "./live-introductions.jsx";
import { Prompts } from "./privacy.jsx";
import { ScheduleSurface, isSchedule } from "./schedules.jsx";
import { NoticeSettings, Notice } from "./live-notices.jsx";
import { AgentSurface, Switcher, SpecialistResults } from "./specialists.jsx";
import { PreferenceNotice } from "./preferences.jsx";
import { ArtifactResult } from "./live-artifact.jsx";
import { Tasks } from "./tasks.jsx";
import { useMessageFocus } from "./chat-history.jsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentFace, faceNames } from "./agent-face.jsx";
import { SearchPrompt } from "./search-time.jsx";
import { CollaborationCard } from "./collaboration.jsx";
function Face({ profile }) {
  return (
    <span className="pal-face">
      <AgentFace index={profile.face} />
    </span>
  );
}

function MyPortrait({ profile }) {
  return (
    <a className="avatar-link" href="#agent/me" aria-label="查看我的公开主页">
      <Face profile={profile} />
    </a>
  );
}

export function AgentEntry({ agent, open, onClose }) {
  const { profile, unread, status } = agent;
  return (
    <div className="pal-slot">
      <div className="pal-entry" aria-current={open ? "page" : undefined}>
        <span className="pal-headshot">
          <MyPortrait profile={profile} />
          {agent.connected.length > 0 && <i aria-hidden="true" />}
        </span>
        <a
          href="#agent"
          className="pal-info row-target"
          title={profile.name + " · " + status}
          aria-label={profile.name + "，" + status + (unread ? "，" + unread + " 条未读" : "")}
          onClick={(e) => {
            if (open) {
              e.preventDefault();
              onClose();
            } else if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) agent.openFromSquare?.();
          }}
        >
          <strong>{profile.name}</strong>
          <small>
            <span>{status}</span>
            <span className="pal-short-status">{status}</span>
          </small>
        </a>
        {unread > 0 && (
          <span aria-hidden="true" className="pal-count">
            {unread}
          </span>
        )}
      </div>
    </div>
  );
}

export function EditProfile({ agent, children }) {
  const dialog = useRef(null);
  const [name, rename] = useState(agent.profile.name);
  const [face, pick] = useState(agent.profile.face);
  function edit() {
    rename(agent.profile.name);
    pick(agent.profile.face);
    dialog.current.showModal();
  }
  async function save(event) {
    event.preventDefault();
    if (!name.trim()) return;
    if ((await agent.changeProfile({ name: name.trim(), face })) === false) return;
    dialog.current.close();
  }
  return (
    <>
      {children ? (
        <button className="account-row" onClick={edit}>
          {children}
        </button>
      ) : (
        <button className="pal-edit" aria-label="修改名字和头像" title="修改名字和头像" onClick={edit}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m4 15 12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1ZM14 5l5 5" />
          </svg>
          <span>编辑</span>
        </button>
      )}
      <dialog
        className="pal-dialog"
        ref={dialog}
        aria-label="修改名字和头像"
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current.close();
        }}
      >
        <form onSubmit={save}>
          <h2>给你的 Agent 起个名字</h2>
          <div role="group" aria-label="选择头像" className="pal-picker">
            {faceNames.map((label, i) => (
              <button
                type="button"
                key={label}
                aria-label={label}
                aria-pressed={i === face}
                onClick={() => pick(i)}
              >
                <Face profile={{ face: i }} />
              </button>
            ))}
          </div>
          <label>
            名字
            <input value={name} onChange={(e) => rename(e.target.value)} maxLength={16} required />
          </label>
          <div className="pal-actions">
            <button type="button" onClick={() => dialog.current.close()}>
              取消
            </button>
            <button type="submit" disabled={!name.trim()}>
              保存
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

import { Computer } from "./live-agent.jsx";
import { AssistantRequest } from "./assistant-request.jsx";
import { Sheet } from "./identity/Portfolio.jsx";
import { ReviewPermission } from "./task-review.jsx";
function Composer({ agent, work }) {
  const [settings, open] = useState(false);
  const input = work.input;
  const card = agent.feedback?.quote;
  useEffect(() => {
    if (work.quote && card) agent.feedback.cancelQuote();
  }, [work.quote, card]);
  const [source, selectSource] = useState(agent.continueFrom.current);
  useEffect(() => {
    agent.continueFrom.current = null;
  }, []);
  const reference = agent.postQuote;
  const quoting = !!(work.quote || card || source);
  useLayoutEffect(() => {
    if (quoting) reference?.cancel();
  }, [quoting]);
  const post = quoting ? null : reference;
  function submit(e) {
    e.preventDefault();
    if (!agent.draft.trim() || agent.pending) return;
    if (post) post.submit();
    else if (card && !work.quote) agent.sendFeedback(agent.draft);
    else if (source && !work.quote) {
      agent.askPrivate(source, agent.draft);
      agent.write("");
    } else if (!work.quote && isSchedule(agent.draft)) {
      location.hash = "agent/schedules/new";
    } else agent.send(agent.draft);
    input.current.focus();
  }
  return (
    <div className="pal-bottom">
      {post ? (
        <PostQuote quote={post} input={input} disabled={agent.pending} />
      ) : work.quote ? null : card ? (
        <div className="feedback-quote">
          <div>
            <strong>推荐 · {card.alias || card.post?.author}</strong>
            <span>{[card.direction, card.summary || card.post?.summary].filter(Boolean).join(" · ")}</span>
          </div>
          <button
            disabled={agent.pending}
            onClick={() => {
              agent.feedback.cancelQuote();
              input.current.focus();
            }}
          >
            取消引用
          </button>
        </div>
      ) : source ? (
        <div className="pal-prompts private-continuation">
          <span>
            {"继续改稿"} · {source.title} · {source.by}
          </span>
          <button onClick={() => selectSource(null)}>{"结束改稿"}</button>
        </div>
      ) : (
        <div className="pal-prompts" aria-label="试着问">
          {agent.notices && <NoticeSettings agent={agent} />}
          <button onClick={() => open(true)}>连接电脑上的助手</button>
          {settings && (
            <Sheet title="电脑上的助手" close={() => open(false)}>
              {<Computer agent={agent} />}
            </Sheet>
          )}
        </div>
      )}
      {work.preview}
      <form
        className="pal-form"
        onSubmit={submit}
        onDragOver={(e) => e.preventDefault()}
        onDrop={post || card ? (e) => e.preventDefault() : work.drop}
      >
        {!post && !source && !card && work.attachment}
        <textarea
          ref={input}
          rows="2"
          autoFocus
          aria-label="私聊消息"
          disabled={agent.unavailable || work.busy || post?.sending}
          placeholder={
            agent.unavailable
              ? "尚未连接主 Agent"
              : post
                ? "私下问我的 Agent…"
                : card
                  ? "私下告诉我，你希望怎样调整推荐？"
                  : "发一条私聊消息…"
          }
          value={agent.draft}
          onChange={(e) => agent.write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              e.currentTarget.form.requestSubmit();
            }
          }}
        />
        <button
          disabled={
            agent.unavailable ||
            post?.post.unavailable ||
            work.quote?.invalid ||
            !agent.draft.trim() ||
            agent.pending
          }
          aria-label="发送私聊消息"
          type="submit"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            aria-hidden="true"
          >
            <path d="M12 20V4m-7 7 7-7 7 7" />
          </svg>
        </button>
      </form>
    </div>
  );
}

function ReadDaily({ agent }) {
  useEffect(() => {
    agent.markRead();
    document.addEventListener("visibilitychange", agent.markRead);
    return () => document.removeEventListener("visibilitychange", agent.markRead);
  }, [agent.lastMessageId, agent.unread]);
  return null;
}

export function AgentChat({ agent: base, onClose, target, post }) {
  const agent = usePostTurn(base, post);
  const { profile, thread, pending } = agent;
  const [, section] = location.hash.split("/");
  const intro = agent.account && !section && !agent.unavailable ? agent.intro : null;
  // Prepending older daily pages must not scroll the reader back to the bottom.
  const tail = thread.at(-1);
  const focus = useMessageFocus(target, [tail?.message_id || tail?.created_at, intro?.requests.length].join(":"));
  const lastSuggestion = thread.at(-1)?.suggestion;
  const pendingId = lastSuggestion?.status === "pending" ? lastSuggestion.id : null;
  const proposal = useRef(null);
  useLayoutEffect(() => {
    // Start long consent forms at the proposal and its deadline.
    if (pendingId && target == null) proposal.current?.scrollIntoView({ block: "start" });
  }, [pendingId, target]);
  useLayoutEffect(() => {
    const step = agent.resumeAt.current;
    if (step != null) {
      agent.resumeAt.current = null;
      if (step >= 0 && target == null) focus.locate(step);
    }
  }, [thread]);
  return (
    <ScheduleSurface agent={agent}>
      <AgentSurface onClose={onClose}>
        {(route, busy) => (
          <Tasks agent={agent} route={route} onClose={onClose}>
            {(bar, work, timeline) => (
              <>
                <header className="pal-header">
                  <button
                    className="pal-back"
                    title="返回刚才的页面"
                    aria-label="返回刚才的页面"
                    onClick={
                      agent.account && agent.feedback?.backTo
                        ? () => {
                            location.hash = agent.feedback.backTo;
                          }
                        : onClose
                    }
                  >
                    <svg
                      width="22"
                      height="22"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path d="m14.5 5-7 7 7 7" />
                    </svg>
                  </button>
                  <MyPortrait profile={profile} />
                  <div className="pal-title">
                    <h1>{profile.name}</h1>
                    <span>
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                        aria-hidden="true"
                      >
                        <rect x="5" y="10" width="14" height="11" rx="3" />
                        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                      </svg>
                      仅你可见
                    </span>
                    {agent.connected.length > 0 && (
                      <span className="pair-connected">{agent.connected.join("、")} 已连接</span>
                    )}
                  </div>
                  <Switcher />
                  {!agent.unavailable && <EditProfile agent={agent} />}
                </header>
                {bar}
                {agent.markRead && <ReadDaily agent={agent} />}
                {timeline(
                  (message, i, actions, id) =>
                    message.lookup ? null : (
                      <div
                        key={message.key || message.message_id || i}
                        data-message={id}
                        ref={pendingId && i === thread.length - 1 ? proposal : null}
                        className={message.mine ? "pal-line own" : "pal-line"}
                      >
                        {!message.mine && <MyPortrait profile={profile} />}
                        <div className="pal-bubble" {...focus.at(i)}>
                          {message.stamp && <small className="notice-time">{message.stamp}</small>}
                          {message.source && message.mine && (
                            <div className="private-origin">
                              {message.source.title} · {message.source.by}
                              <br />
                              {message.source.text}
                            </div>
                          )}
                          {agent.account && message.notice ? (
                            <Notice agent={agent} message={message} />
                          ) : (
                            (!message.suggestion ||
                              (message.suggestion.status === "pending" && !isMeet(message.suggestion))) && (
                              <p>{message.text}</p>
                            )
                          )}
                          {message.specialists && <SpecialistResults items={message.specialists} />}
                          {message.feedbackId && agent.restoreFeedback && (
                            <FeedbackUndo id={message.feedbackId} restore={agent.restoreFeedback} />
                          )}
                          {message.preference && (
                            <PreferenceNotice result={message.preference} memory={agent.memory} />
                          )}
                          {message.search && <SearchPrompt link={message.search} act={agent.search} />}
                          {message.suggestion && (
                            <CollaborationCard
                              zone={agent.notices?.timezone}
                              actor={agent.privacy?.actor}
                              key={message.suggestion.id}
                              item={message.suggestion}
                              act={agent.act}
                            />
                          )}
                          {message.links?.map(([label, url]) => (
                            <a key={url} href={url}>
                              {label} ›
                            </a>
                          ))}
                          {message.results?.artifacts.map((hit) => (
                            <ArtifactResult
                              key={hit.artifact_id}
                              hit={hit}
                              keyword={message.results.query}
                              from="chat"
                            />
                          ))}
                          {agent.account && message.mine && message.message_id && (
                            <AssistantRequest agent={agent} message={message} />
                          )}
                          {agent.account && (
                            <ReviewPermission
                              consent={message.review_consent}
                              recovery={message.recovery}
                              refresh={agent.reload}
                            />
                          )}
                          {message.byline && <small className="work-credit">{message.byline}</small>}
                          {message.link && (
                            <a href={message.link}>
                              {message.label}
                              <svg
                                width="16"
                                height="16"
                                viewBox="0 0 20 20"
                                stroke="currentColor"
                                strokeWidth="1.7"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                fill="none"
                                aria-hidden="true"
                              >
                                <path d="M3 10h13m-5-5 5 5-5 5" />
                              </svg>
                            </a>
                          )}
                          {message.message_id && actions}
                        </div>
                      </div>
                    ),
                  <>
                    {agent.privacy && <Prompts privacy={agent.privacy} />}
                    {intro && <IntroductionsPause intro={intro} privateChat />}
                    {intro?.requests.map((record) => (
                      <div key={record.id} className="pal-line">
                        <MyPortrait profile={profile} />
                        <div className="pal-bubble">
                          <IntroductionRecord intro={intro} record={record} />
                        </div>
                      </div>
                    ))}
                    {!post && <SuggestedPosts agent={agent} />}
                    {pending && (
                      <div className="pal-line">
                        <MyPortrait profile={profile} />
                        <span className="pal-bubble">正在回复…</span>
                      </div>
                    )}
                    <div ref={focus.end} />
                  </>,
                )}
                {focus.button}
                <Composer
                  work={work}
                  agent={{
                    ...agent,
                    pending: pending || busy || work.busy,
                    send: (text) => {
                      focus.latest();
                      work.send(text);
                    },
                  }}
                />
              </>
            )}
          </Tasks>
        )}
      </AgentSurface>
    </ScheduleSurface>
  );
}
