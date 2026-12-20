import { Forwarding } from "./forward.jsx";
import { Grants } from "./privacy.jsx";
import { Access } from "./privacy-files.jsx";
import { useIntroductions } from "./live-introductions.jsx";
import { usePrivacy } from "./live-privacy.js";
import { Specialists } from "./specialists.jsx";
import { Favorites } from "./favorites.jsx";
import { useState, useEffect } from "react";
import { Account } from "./tasks.jsx";
import { session, logout } from "./task-api.js";
import { request, useAuthorizedRead } from "./live-api.js";
import { IntentPanel } from "./intent.jsx";
import { AgentChat } from "./agent.jsx";

import { LiveDiscover, IntentManager, useMatching, useSquarePost } from "./live-discover.jsx";
import { usePortfolio, PublicDetails } from "./live-profile.jsx";
import { useLiveAgent } from "./live-agent.jsx";
import { AgentTaskIds } from "./live-artifact.jsx";
import { useSocial, People, Profile, SocialMessages } from "./live-social.jsx";

const historyRequest = {};
function usePrivateHistory(portfolio, active) {
  const response = useAuthorizedRead(active ? "collaboration-records" : null, historyRequest);
  // Do not attach the private view to the public profile, matching or personal task inputs.
  const collaborations = (response?.data?.records || []).map((row) => ({
    ...row,
    date: new Date(row.date).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }),
  }));
  return {
    ...portfolio,
    data: { ...portfolio.data, collaborations, loadingHistory: !response, historyError: response?.error },
  };
}

export function Live({ Sidebar }) {
  const [account, set] = useState();
  const [error, warn] = useState("");
  useEffect(() => {
    session()
      .then(set)
      .catch((e) => warn(e.message));
  }, []);
  if (error)
    return (
      <button className="work-error" onClick={() => location.reload()}>
        {error} · 重试
      </button>
    );
  if (!account) return null;
  const invite = /^#invite\/([a-f0-9-]{36})$/.exec(location.hash)?.[1];
  if (!account.actor)
    return (
      <Account
        live
        invite={invite}
        close={() => {}}
        done={async (actor, created) => {
          if (created && invite) {
            try {
              const result = await request("im/inbox", { action: "join", token: invite });
              history.replaceState(null, "", "#messages/chat/" + result.room);
            } catch {
              // Keep the authenticated session and the explicit retry on the invitation.
              set({ ...account, actor });
              return;
            }
          }
          location.reload();
        }}
      />
    );
  return <SignedIn Sidebar={Sidebar} account={account} key={account.actor.actor_id} />;
}

function SignedIn({ Sidebar, account }) {
  const [actor, update] = useState(account.actor);
  const [route, navigate] = useState(location.hash);
  const [origin, remember] = useState(null);
  const [error, warn] = useState("");
  useEffect(() => {
    const change = () => {
      if (location.hash !== "#agent") remember(null);
      navigate(location.hash);
    };
    addEventListener("hashchange", change);
    const check = () => request("auth/me").catch(() => warn("会话检查失败，请检查网络"));
    addEventListener("focus", check);
    const timer = setInterval(check, 30000);
    return () => {
      removeEventListener("hashchange", change);
      removeEventListener("focus", check);
      clearInterval(timer);
    };
  }, []);
  async function leave() {
    try {
      await logout();
      sessionStorage.removeItem("inbox.query." + actor.actor_id);
      sessionStorage.removeItem("inbox.query." + actor.actor_id + ".groups");
      location.reload();
    } catch (e) {
      warn(e.message);
    }
  }
  const [page, section, from, threadId, taskId, artifactId] = route.slice(1).split("?")[0].split("/");
  const source =
    page === "agent" &&
    section === "source" &&
    [threadId, taskId, artifactId].every((id) => id && /^[\w-]+$/.test(id));
  const delivery = page === "agent" && section === "delivery" && /^[\w-]+$/.test(from || "");
  const message = page === "agent" && section === "message" && /^[\w-]+$/.test(from || "");
  const inAgent = page === "agent" && (!section || source || delivery || message || section === "schedules");
  const social = useSocial(actor, warn);
  const portfolio = usePortfolio(actor, update, warn, social.main?.display_name || "BotCamp");
  const personal = usePrivateHistory(
    portfolio,
    (page === "contacts" && (!section || section === "work")) ||
      (page === "me" && (!section || section === "works" || section === "collaborations")),
  );
  const privacy = usePrivacy(actor, portfolio.data, route);
  const intro = useIntroductions(warn, () => {
    social.reload();
    privacy.reload();
  });
  const matching = { ...useMatching(warn, route), privacy, intro };
  const agent = useLiveAgent(account, leave, social, portfolio, inAgent, matching);
  // Only the persistent entry can bring a single, currently open post into chat.
  // Keep that reader mounted so both the Back button and browser Back preserve it.
  const reading = route === "#agent" ? origin : null;
  const square = !!reading || (page === "discover" && section === "square");
  const postId = reading ? reading.id : square ? from : null;
  const detail = useSquarePost(postId);
  const post = reading?.quote ? detail.reference : null;
  const sidebar =
    square && !inAgent
      ? { ...agent, openFromSquare: () => remember({ id: postId, quote: !!detail.post }) }
      : agent;
  const id = page === "profile" ? section : social.me;
  if (!portfolio.ready)
    return portfolio.failed ? <button onClick={() => location.reload()}>{error} · 重试</button> : null;
  function close() {
    if (reading) history.back();
    else if (message) location.replace("#messages/search");
    else if (source || delivery) location.replace(from === "search" ? "#messages/search" : "#agent");
    else location.hash = "me";
  }
  const view = message
    ? { ...agent, focusMessageId: from }
    : delivery
      ? { ...agent, delivery: from }
      : source
        ? { ...agent, origin: { from, threadId, taskId, artifactId } }
        : agent;
  return (
    <Forwarding social={social}>
      <AgentTaskIds.Provider value={social.agentTasks}>
        <Specialists agent={agent}>
          <Sidebar agent={sidebar} active={page || "discover"} onClose={close} unread={social.unread} />
          <div className="page-slot" inert={inAgent}>
            {page === "access" && section ? (
              <Access token={section} run={privacy.run} />
            ) : page === "me" && section === "privacy" && from === "grants" ? (
              <Grants privacy={privacy} />
            ) : page === "messages" ? (
              <SocialMessages
                matching={matching}
                social={social}
                route={route.slice(1).split("/")}
                agent={agent}
                portfolio={portfolio}
              />
            ) : page === "contacts" ? (
              <People key={section} social={social} data={personal.data} section={section} />
            ) : page === "profile" || (page === "agent" && section === "me") ? (
              <Profile social={social} id={id} key={id}>
                <PublicDetails id={id} own={id === social.me} profile={portfolio.data} />
              </Profile>
            ) : page === "invite" ? (
              <main className="account">
                <button
                  className="tp-action"
                  onClick={async () => {
                    const result = await social.act("join", { token: section });
                    if (result) location.replace("#messages/chat/" + result.room);
                  }}
                >
                  加入协作群
                </button>
              </main>
            ) : page === "me" && section === "favorites" ? (
              <Favorites social={social} />
            ) : page === "me" && section === "intents" ? (
              <IntentManager
                key={route}
                zone={agent.notices?.timezone}
                actor={actor}
                matching={matching}
                warn={warn}
              />
            ) : page === "me" ? (
              <IntentPanel agent={agent} section={section} portfolio={personal} memory={matching} />
            ) : (
              <LiveDiscover
                actor={actor}
                square={square}
                id={postId}
                detail={detail}
                matching={matching}
                warn={warn}
              />
            )}
          </div>
          {/* Files, draft quotes and open permission dialogs belong to the selected assistant. */}
          {inAgent && <AgentChat key={view.mainId} post={post} agent={view} onClose={close} />}
          {error && (
            <button className="live-error" role="alert" onClick={() => warn("")}>
              {error} ×
            </button>
          )}
        </Specialists>
      </AgentTaskIds.Provider>
    </Forwarding>
  );
}
