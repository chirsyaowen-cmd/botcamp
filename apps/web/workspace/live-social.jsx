import { VisitorInbox } from "./visitor-inbox.jsx";
import { SpecialistText } from "./specialist-entry.jsx";
import { ComposerAdd } from "./star-picker.jsx";
import { useState, useEffect, useRef, useMemo } from "react";
import { request, useAuthorizedRead, watchRetractions } from "./live-api.js";
import { ArtifactResult } from "./live-artifact.jsx";
import { IntroductionSummary } from "./live-introductions.jsx";
import { Opportunities } from "./live-discover.jsx";
import { PrivatePanel } from "./live-agent.jsx";
import { Heading, SymbolIcon, Tile } from "./messages.jsx";
import { categories, PartnerList } from "./contacts.jsx";
import { Avatar } from "./avatar.jsx";
import { Detail, Sheet } from "./identity/Portfolio.jsx";
import { InvitationTile, DirectActions } from "./invitations.jsx";
import { GroupReadOnly, GroupMenu, AlertSettings, ModeMark, shouldNotify } from "./GroupAlerts.jsx";
import { useConversationTools } from "./message-actions.jsx";
import { useMessageFocus } from "./chat-history.jsx";
import { download } from "./task-api.js";
import { readFileAsBase64 } from "../src/client/utils.ts";
import { uploadedAttachment } from "../src/client/composer-uploads.ts";

const chat = (id) => "#messages/chat/" + id;
const roomName = (t) => t.peer_actor?.display_name || t.title;
// Keep ordinary unread messages visible even when the viewer should not be alerted.
const notifies = (t, setting) =>
  !t.is_read_only &&
  shouldNotify(setting?.alerts || "all", !!t.unread_mention_count, !!(t.unread_alert_count ?? t.unread_count));
const lastPreview = (social, room) =>
  social.recalled.has(room.last_message?.message_id) ? "消息已撤回" : room.last_message?.body;
const match = (text, q) => text?.toLowerCase().includes(q.trim().toLowerCase());
async function directoryWithFollows() {
  const path = "profiles?kind=human&limit=500";
  const { items } = await request(path);
  if (items.length < 500) return items;
  // A full discovery page can omit an existing contact. Page only through
  // the signed-in user's follows, independent of discovery order.
  const people = new Map(items.map((p) => [p.actor.actor_id, p]));
  let after = "";
  for (;;) {
    const page = await request(path + "&following=1" + (after ? "&after=" + encodeURIComponent(after) : ""));
    for (const item of page.items) people.set(item.actor.actor_id, item);
    const last = page.items.at(-1)?.actor.actor_id;
    if (page.items.length < 500 || last === after) break;
    after = last;
  }
  return [...people.values()];
}
function personalTask(t, actor, main) {
  if (t.is_public || t.is_saved_messages || t.is_screening_thread || t.members.length !== 2) return false;
  const owner = t.members.find((m) => m.actor_id === actor.actor_id);
  const bot = t.members.find((m) => m.kind === "bot");
  if (
    !owner ||
    !bot ||
    (bot.actor_id !== main?.actor_id &&
      bot.owner_handle !== actor.handle &&
      bot.actor_id !== "act_bot_doc_writer")
  )
    return false;
  return t.thread_kind === "direct"
    ? t.is_agent_task && t.peer_actor?.actor_id === bot.actor_id
    : t.thread_kind === "group" && owner.role === "owner" && t.description === "personal-task-v1";
}
export function useSocial(actor, warn) {
  const [state, set] = useState({
    people: [],
    blocked: [],
    rooms: [],
    agentTasks: new Set(),
    invites: [],
    contacts: [],
    settings: [],
    pending: {},
    declined: {},
    stars: [],
  });
  const agentSearch = useRef("");
  const [refresh, tick] = useState(0);
  const me = actor.actor_id;
  const [recalled, setRecalled] = useState(() => new Set());
  useEffect(() => {
    // Clear the legacy message search on login, even if search stays closed.
    sessionStorage.removeItem("inbox.query." + me);
    function invalidate(id) {
      if (id) setRecalled((old) => new Set(old).add(id));
      tick((n) => n + 1);
      window.dispatchEvent(new Event("inbox-invalidated"));
    }
    const stop = watchRetractions(invalidate);
    const reset = () => invalidate();
    window.addEventListener("online", reset);
    window.addEventListener("offline", reset);
    window.addEventListener("pageshow", reset);
    return () => {
      stop();
      window.removeEventListener("online", reset);
      window.removeEventListener("offline", reset);
      window.removeEventListener("pageshow", reset);
    };
  }, [me]);
  useEffect(() => {
    let active = true,
      timer;
    async function sync() {
      try {
        const [directory, threads, box, blocks, review] = await Promise.all([
          directoryWithFollows(),
          request("im/threads"),
          request("im/inbox"),
          request("blocks"),
          request("im/project-reviews"),
        ]);
        if (!active) return;
        const people = directory
          .filter((x) => !x.actor.is_demo_account && x.actor.actor_id !== me)
          .map((x) => ({
            ...x.actor,
            following: x.is_following,
            ...box.contacts.find((c) => c.id === x.actor.actor_id),
          }));
        const agentTasks = new Set(
          threads.items.filter((t) => personalTask(t, actor, review.main)).map((t) => t.thread_id),
        );
        const rooms = threads.items.filter(
          (t) =>
            !t.is_saved_messages &&
            !t.is_agent_task &&
            !agentTasks.has(t.thread_id) &&
            (t.peer_actor?.kind === "human" || box.settings.some((s) => s.room === t.thread_id)),
        );
        const daily =
          review.main &&
          threads.items.find(
            (t) =>
              !t.is_agent_task && t.thread_kind === "direct" && t.peer_actor?.actor_id === review.main.actor_id,
          );
        set({ ...box, people, rooms, blocked: blocks.items, main: review.main, daily, agentTasks });
      } catch {
        if (active) warn("同步失败，正在重试");
      } finally {
        if (active) timer = setTimeout(sync, 2500);
      }
    }
    sync();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [refresh, me]);
  const reload = () => tick((n) => n + 1);
  const mutate = async (fn) => {
    try {
      const result = await fn();
      reload();
      return result;
    } catch (e) {
      warn(e.message);
      return null;
    }
  };
  const act = (action, params) => mutate(() => request("im/inbox", { action, ...params }));
  const invitations = state.invites.filter((i) => i.recipient === me);
  const requests = state.contacts.filter((i) => !i.friends && i.sender !== me);
  const incoming = (t) => state.pending[t.thread_id] && state.pending[t.thread_id] !== me;
  const count = invitations.length + requests.length + state.rooms.filter(incoming).length;
  const setting = (id) => state.settings.find((s) => s.room === id);
  const unread =
    count +
    state.rooms.filter((t) => !state.declined[t.thread_id] && !incoming(t) && notifies(t, setting(t.thread_id)))
      .length;
  const forwardRooms = state.rooms.flatMap((t) => {
    const id = t.thread_id;
    if (t.is_read_only || t.is_public || t.is_screening_thread || state.pending[id] || state.declined[id])
      return [];
    if (
      t.thread_kind === "group" &&
      setting(id) &&
      t.members.some((m) => m.kind === "human" && m.actor_id !== me)
    )
      return [{ id, name: t.title, group: true, detail: "群号 " + id.slice(-6) }];
    const peer = t.peer_actor;
    if (t.thread_kind !== "direct" || peer?.kind !== "human" || peer.actor_id === me) return [];
    const friend = state.contacts.some((c) => c.id === peer.actor_id && c.friends);
    if (!friend && !t.last_message) return [];
    return [{ id, name: roomName(t), group: false, detail: "@" + peer.handle }];
  });
  async function forwardArtifact(selection) {
    try {
      const receipt = await request("im/forward-artifact", {
        ...selection,
        sender_actor_id: me,
        confirmed: true,
      });
      if (!receipt?.message?.message_id) throw Error();
      reload();
    } catch (error) {
      if (error.status) throw error;
      throw Error("未收到发送回执，请重试。同一条只会送达一次。", { cause: error });
    }
  }
  return {
    ...state,
    agentSearch,
    recalled,
    refresh,
    actor,
    me,
    act,
    mutate,
    reload,
    invitations,
    requests,
    incoming,
    count,
    setting,
    unread,
    warn,
    forwardRooms,
    forwardArtifact,
  };
}

function Person({ person: p }) {
  return (
    <a className="person-row" href={"#profile/" + p.actor_id}>
      <span className="people-identity">
        <span className="portrait">
          <Avatar id={p.avatar_hue} />
        </span>
        <strong>{p.display_name}</strong>
      </span>
      <span className="people-memory">@{p.handle}</span>
    </a>
  );
}

export function People({ social: s, section, data }) {
  const [q, write] = useState("");
  const directory = section === "directory";
  const category = categories.find((c) => c.id === section) || categories[0];
  const history = !directory && category.id === "work";
  const prompt = directory ? "搜名字或账号" : history ? category.prompt : "在「" + category.label + "」中搜索";
  const list = history
    ? []
    : s.people.filter(
        (p) => (directory ? q.trim() : p[category.id]) && match(p.handle + " " + p.display_name, q),
      );
  const blocked = directory
    ? s.blocked.filter((b) => q.trim() && match(b.handle + " " + b.display_name, q))
    : [];
  return (
    <main className="people" aria-label="联系人">
      <div className="feed-tabs" role="navigation" aria-label="联系人分类">
        {categories.map((c) => (
          <a key={c.id} href={c.href} aria-current={!directory && category === c ? "page" : undefined}>
            {c.label}
          </a>
        ))}
      </div>
      <div className="people-find">
        <SymbolIcon name="search" />
        <input aria-label={prompt} placeholder={prompt} value={q} onChange={(e) => write(e.target.value)} />
        <a className="directory-link" href={directory ? "#contacts" : "#contacts/directory"}>
          {directory ? "返回联系人" : "找新朋友"}
        </a>
      </div>
      {history ? (
        <PartnerList data={data} query={q} clear={() => write("")} people={s.people} />
      ) : (
        <div className="people-list">
          {list.map((p) => (
            <Person key={p.actor_id} person={p} />
          ))}
          {blocked.map((b) => (
            <div key={b.blocked_actor_id} className="person-row">
              <strong>{b.display_name}</strong>
              <button
                onClick={() => s.mutate(() => request("blocks/" + b.blocked_actor_id, undefined, "DELETE"))}
              >
                解除拉黑
              </button>
            </div>
          ))}
          {!list.length && !blocked.length && (
            <p className="people-empty">{directory && !q.trim() ? "输入名字或账号查找新朋友" : "暂无联系人"}</p>
          )}
        </div>
      )}
    </main>
  );
}

export function Profile({ social: s, id, children }) {
  const p = id === s.me ? s.actor : s.people.find((p) => p.actor_id === id);
  const [more, show] = useState(false);
  const [confirming, confirmBlock] = useState(false);
  async function direct() {
    const result = await s.mutate(() =>
      request("im/threads", { thread_kind: "direct", target_handle: p.handle }),
    );
    if (result) location.hash = chat(result.thread.thread_id);
  }
  return (
    <main className="account">
      <div className="account-inner">
        <div className="pf-toolbar">
          <button onClick={() => history.back()}>‹ 返回</button>
          <h1>个人主页</h1>
          {p && id !== s.me && (
            <button aria-label="更多" onClick={() => show(!more)}>
              ⋯
            </button>
          )}
        </div>
        {!p ? (
          <p className="empty">无法查看资料</p>
        ) : (
          <>
            <div className="account-user">
              <span>
                <Avatar id={p.avatar_hue} />
              </span>
              <div>
                <strong>{p.display_name}</strong>
                <small>@{p.handle}</small>
              </div>
            </div>
            <p className="pf-hint">{p.bio}</p>
            {id !== s.me && (
              <div className="pf-end">
                <button
                  onClick={() =>
                    s.mutate(() =>
                      request("profiles/" + p.handle + "/" + (p.following ? "unfollow" : "follow"), {}),
                    )
                  }
                >
                  {p.following ? "取消关注" : "关注"}
                </button>
                <button className="tp-action" onClick={direct}>
                  发消息
                </button>
              </div>
            )}
            {more && (
              <div className="account-list">
                <button
                  className="account-row"
                  disabled={!!p.sender && !p.friends}
                  onClick={() => s.act(p.friends ? "unfriend" : "request", { actor_id: id })}
                >
                  {p.friends ? "删除好友" : p.sender ? "等待回应" : "加好友"}
                </button>
                <button
                  className="account-row"
                  onClick={() => navigator.clipboard.writeText(location.href).catch(() => s.warn("复制失败"))}
                >
                  分享名片
                </button>
                <button className="account-row" onClick={() => confirmBlock(true)}>
                  拉黑
                </button>
                {confirming && (
                  <Sheet title={"拉黑" + p.display_name + "？"} close={() => confirmBlock(false)}>
                    <div className="pf-form">
                      <p>双方将无法查看彼此的主页和广场帖子，也不能私聊、邀请、匹配或通过 Agent 联系。</p>
                      <p>
                        已有共同群的历史消息仍然可见。只有你们两位真人时，双方和各自的 Agent
                        都不能再互动。还有其他真人时，群消息照常显示，对方 @ 你不会提醒。
                      </p>
                      <p>想解除拉黑时，可在「联系人 → 找新朋友」搜索对方。</p>
                      <div className="pf-end">
                        <button onClick={() => confirmBlock(false)}>取消</button>
                        <button
                          className="tp-action"
                          onClick={async () => {
                            if (await s.mutate(() => request("blocks", { blocked_actor_id: id })))
                              location.hash = "contacts";
                          }}
                        >
                          确认拉黑
                        </button>
                      </div>
                    </div>
                  </Sheet>
                )}
              </div>
            )}
            {children}
          </>
        )}
      </div>
    </main>
  );
}

function Manage({ s, t, close }) {
  const [title, name] = useState("");
  const [members, select] = useState([]);
  const [query, search] = useState("");
  const [category, choose] = useState(s.people.some((p) => p.friends) ? "friends" : "following");
  const contacts = s.people.filter(
    (p) => (p.following || p.friends || p.work) && !t?.members.some((m) => m.actor_id === p.actor_id),
  );
  const shown = contacts.filter((p) =>
    query.trim() ? match(p.handle + " " + p.display_name, query) : p[category],
  );
  const [busy, lock] = useState(false);
  const [link, setLink] = useState("");
  const [error, warn] = useState("");
  const key = useRef(crypto.randomUUID());
  const room = t?.thread_id;
  const readOnly = t?.is_read_only;
  const owner = t?.members.some((m) => m.actor_id === s.me && m.role === "owner");
  const admin = t?.members.some((m) => m.actor_id === s.me && ["owner", "admin"].includes(m.role));
  const settings = s.setting(room);
  const act = (action, data) => request("im/inbox", { action, thread_id: room, ...data });
  async function run(fn) {
    lock(true);
    try {
      await fn();
      s.reload();
      warn("");
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  }
  async function submit() {
    const { room: id } = await act(t ? "invite" : "create", {
      title: title.trim() || "协作群",
      members,
      client_thread_id: key.current,
    });
    close();
    location.hash = chat(id);
  }
  return (
    <Sheet title={t ? "群设置" : "新建协作群"} close={close}>
      <div className="pf-form">
        {t ? (
          <>
            <h2>{roomName(t)}</h2>
            <AlertSettings
              mode={settings?.alerts || "all"}
              choose={(alerts) => run(() => act("alerts", { alerts }))}
            />
            {admin && !readOnly && (
              <label className="pf-check">
                <input
                  type="checkbox"
                  checked={!!settings.restricted}
                  onChange={(e) => run(() => act("restrict", { restricted: e.target.checked }))}
                />
                仅群主和管理员可以置顶
              </label>
            )}
            {t.members.map((m) => (
              <div key={m.actor_id} className="pf-end">
                {m.display_name} ·{" "}
                {m.kind === "bot"
                  ? "Agent"
                  : m.role === "owner"
                    ? "群主"
                    : m.role === "admin"
                      ? "管理员"
                      : "成员"}
                {!readOnly && owner && m.kind === "human" && m.role !== "owner" && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(() =>
                        request(
                          "im/threads/" + room + "/members/" + m.actor_id,
                          { role: m.role === "admin" ? "member" : "admin" },
                          "PATCH",
                        ),
                      )
                    }
                  >
                    {m.role === "admin" ? "取消管理员" : "设为管理员"}
                  </button>
                )}
                {m.kind === "human" && m.role !== "owner" && (admin || m.actor_id === s.me) && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await request("im/threads/" + room + "/members/" + m.actor_id, undefined, "DELETE");
                        if (m.actor_id === s.me) {
                          close();
                          location.hash = "messages";
                        }
                      })
                    }
                  >
                    {m.actor_id === s.me ? "退出群聊" : "移除"}
                  </button>
                )}
              </div>
            ))}
            {!readOnly && (
              <button
                onClick={() =>
                  run(async () => {
                    const { token } = await act("link");
                    const url = location.origin + "/#invite/" + token;
                    setLink(url);
                    await navigator.clipboard.writeText(url);
                  })
                }
              >
                复制群邀请链接
              </button>
            )}
            {!readOnly && link && <input readOnly value={link} />}
          </>
        ) : (
          <label>
            群名称
            <input maxLength={80} value={title} onChange={(e) => name(e.target.value)} />
          </label>
        )}
        {readOnly ? (
          <GroupReadOnly />
        ) : (
          <>
            <h2>邀请成员</h2>
            <input
              className="query"
              type="search"
              aria-label="搜索全部联系人"
              placeholder="搜名字或账号"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <div className="group-tabs">
              {categories.map((c) => (
                <button
                  key={c.id}
                  aria-pressed={!query.trim() && category === c.id}
                  onClick={() => {
                    choose(c.id);
                    search("");
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {!!members.length && (
              <div className="group-picked">
                {members.map((id) => (
                  <button key={id} onClick={() => select(members.filter((m) => m !== id))}>
                    {s.people.find((p) => p.actor_id === id)?.display_name} ×
                  </button>
                ))}
              </div>
            )}
            {!shown.length && <small>没有可邀请的联系人</small>}
            {shown.map((p) => {
              const id = p.actor_id;
              const pending = t && s.invites.some((i) => i.room === room && i.recipient === id);
              return (
                <label key={id} className="pf-check">
                  <input
                    type="checkbox"
                    disabled={pending}
                    checked={members.includes(id)}
                    onChange={(e) =>
                      select(e.target.checked ? [...members, id] : members.filter((m) => m !== id))
                    }
                  />
                  {p.display_name} · {pending ? "已邀请" : p.friends ? "直接加入" : "需对方同意"}
                </label>
              );
            })}
            <button className="tp-action" disabled={busy || !members.length} onClick={() => run(submit)}>
              {t ? "邀请成员" : "创建群聊"}
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Sheet>
  );
}

function DirectInvitation({ s, t, onDecline }) {
  const [busy, setBusy] = useState(false);
  const room = t.thread_id;
  async function decline() {
    if (busy) return;
    setBusy(true);
    const result = await s.act("decline_direct", { thread_id: room });
    if (result?.status === "declined") onDecline(roomName(t));
    else {
      setBusy(false);
      s.reload();
    }
  }
  return (
    <article className="request-card">
      <div className="request-from">
        <a
          className="portrait"
          href={"#profile/" + t.peer_actor.actor_id}
          aria-label={"查看" + roomName(t) + "的个人主页"}
        >
          <Avatar id={t.peer_actor.avatar_hue} />
        </a>
        <strong>{roomName(t)}</strong>
        <span>私聊邀请</span>
      </div>
      <p>
        <a href={chat(room)}>{lastPreview(s, t) || "查看邀请"}</a>
      </p>
      <DirectActions
        busy={busy}
        decline={decline}
        reply={() => {
          location.hash = chat(room);
        }}
      />
    </article>
  );
}

function Invitations({ s }) {
  const [declined, setDeclined] = useState("");
  return (
    <>
      <Heading title="新的邀请" back="/" />
      {declined && (
        <div className="request-status" role="status">
          已婉拒{declined}的私聊邀请
        </div>
      )}
      {s.requests.map((r) => (
        <div className="thread" key={r.id}>
          <strong>{s.people.find((p) => p.actor_id === r.id)?.display_name} · 好友申请</strong>
          <button onClick={() => s.act("accept", { actor_id: r.id })}>通过</button>
          <button onClick={() => s.act("reject", { actor_id: r.id })}>拒绝</button>
        </div>
      ))}
      {s.invitations.map((i) => (
        <div className="thread" key={i.room}>
          <strong>{i.title} · 入群邀请</strong>
          <button
            onClick={async () => {
              if (await s.act("agree", { thread_id: i.room })) location.hash = chat(i.room);
            }}
          >
            接受
          </button>
          <button onClick={() => s.act("decline", { thread_id: i.room })}>拒绝</button>
        </div>
      ))}
      {s.rooms.filter(s.incoming).map((t) => (
        <DirectInvitation key={t.thread_id} s={s} t={t} onDecline={setDeclined} />
      ))}
      {!s.count && <p className="empty">暂无新的邀请</p>}
    </>
  );
}

function RoomRow({ s, t, search, context }) {
  const room = t.thread_id,
    setting = s.setting(room);
  const notify = notifies(t, setting);
  return (
    <div
      className="thread"
      key={room}
      onContextMenu={(e) => {
        if (setting) {
          e.preventDefault();
          context({ id: room, x: e.clientX, y: e.clientY });
        }
      }}
    >
      <span className="portrait">
        <Avatar id={t.peer_actor?.avatar_hue} />
      </span>
      <a className="text-block row-target" href={chat(room) + (search ? "/latest" : "")}>
        <strong>
          {roomName(t)}
          <ModeMark mode={setting?.alerts} />
        </strong>
        <small>{lastPreview(s, t)}</small>
      </a>
      {!!t.unread_count && (
        <span className="meta">
          {t.unread_count}
          <span className={notify ? "dot" : "dot ga-quiet"} aria-label={notify ? "未读" : "静默未读"} />
        </span>
      )}
    </div>
  );
}

export function SocialMessages({ social: s, route, agent, portfolio, matching }) {
  const [, section, id, target, origin] = route;
  const [manage, open] = useState(false);
  const [menu, context] = useState(null);
  const search = section === "search";
  const searchKey = "inbox.query." + s.me;
  const [q, write] = useState(
    () => s.agentSearch.current || sessionStorage.getItem(searchKey + ".artifacts") || "",
  );
  const [detail, show] = useState(null);
  const [groups, filter] = useState(() => sessionStorage.getItem(searchKey + ".groups") === "1");
  const query = q.trim();
  const access = JSON.stringify(s.stars);
  const readSearch = useMemo(
    () => () => request("search?q=" + encodeURIComponent(query) + (groups ? "&scope=messages" : "")),
    [query, groups, access],
  );
  const result = useAuthorizedRead(search && query ? readSearch : null, undefined, 220);
  const hits = result?.data;
  const current = section === "chat" ? s.rooms.find((t) => t.thread_id === id) : null;
  // Use the same account-scoped inbox snapshot for placement, badge and back navigation.
  const fresh = (t) => s.setting(t.thread_id)?.new_match;
  const matches = s.rooms.filter(fresh);
  const unread = s.unread_new_matches;
  const list = s.rooms.filter(
    (t) =>
      ((search && query) || !fresh(t)) &&
      (!search || !groups || s.setting(t.thread_id)) &&
      (!search || match(roomName(t), query)) &&
      !s.pending[t.thread_id] &&
      !s.declined[t.thread_id] &&
      (!!t.last_message || !!s.setting(t.thread_id)),
  );
  useEffect(() => {
    if (!search) return;
    // Only artifact searches survive a reload. Message searches stay in memory.
    s.agentSearch.current = "";
    if (hits?.artifacts.length) sessionStorage.setItem(searchKey + ".artifacts", q);
    else sessionStorage.removeItem(searchKey + ".artifacts");
    sessionStorage.setItem(searchKey + ".groups", groups ? "1" : "0");
  }, [q, search, groups, hits]);
  const inAgent = (m) => s.daily?.thread_id === m.thread_id || s.agentTasks.has(m.thread_id);
  const messages =
    hits?.messages.filter(
      (m) =>
        !s.recalled.has(m.message_id) &&
        (inAgent(m)
          ? !groups
          : s.rooms.some((t) => t.thread_id === m.thread_id) && (!groups || s.setting(m.thread_id))),
    ) || [];
  const people = groups ? [] : s.people.filter((p) => match(p.display_name + " " + p.handle, query));
  const works = groups
    ? []
    : portfolio.data.works.filter((w) => match([w.title, w.summary, w.filename].join(" "), query));
  const empty =
    !list.length &&
    !messages.length &&
    !people.length &&
    !works.length &&
    (groups || (!hits?.posts.length && !hits?.artifacts.length));
  const create = (
    <button aria-label="新建协作群" onClick={() => open(true)}>
      <SymbolIcon name="group" size={23} />
    </button>
  );
  const entries = [
    ["matches", "新匹配"],
    ...(s.count ? [["invitations", "新的邀请"]] : []),
    ["agents", "Agent 沟通中"],
  ];
  const extra = entries.find(([key]) => key === section);
  return (
    <div className="message-view">
      <main className="messages">
        <section className={"inbox" + (current ? " conversation" : "")}>
          {section === "chat" ? (
            current ? (
              <Conversation
                key={id}
                {...{ s, t: current, target, agent, origin }}
                record={matching.intro.records.find((r) => r.room === id)}
                manage={() => open(true)}
              />
            ) : (
              <Heading back="/" title="会话不可用" />
            )
          ) : section === "invitations" ? (
            <Invitations s={s} />
          ) : extra ? (
            <>
              <Heading back="/" title={extra[1]} />
              {section === "agents" ? (
                <div className="pv-threads">
                  <VisitorInbox live />
                  <Opportunities matching={matching} talks />
                </div>
              ) : matches.length ? (
                matches.map((t) => <RoomRow key={t.thread_id} {...{ s, t, search, context }} />)
              ) : (
                <p className="empty">暂无新匹配</p>
              )}
            </>
          ) : (
            <>
              {search ? (
                <div className="recent-search">
                  <div className="inbox-head">
                    <input
                      className="query"
                      autoFocus
                      aria-label="搜索关键词"
                      autoComplete="off"
                      type="search"
                      placeholder={groups ? "搜群聊、消息和附件" : "搜消息、任务成果、作品…"}
                      value={q}
                      onChange={(e) => write(e.target.value)}
                    />
                    <button
                      onClick={() => {
                        filter(false);
                        write("");
                        sessionStorage.removeItem(searchKey + ".artifacts");
                        sessionStorage.removeItem(searchKey + ".groups");
                        location.hash = "messages";
                      }}
                    >
                      取消
                    </button>
                    {create}
                  </div>
                  <div className="recent-filters">
                    {["全部", "群聊"].map((label, i) => (
                      <button key={label} aria-pressed={!!i === groups} onClick={() => filter(!!i)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <Heading title="消息">
                    <button aria-label="搜索" onClick={() => (location.hash = "messages/search")}>
                      <SymbolIcon name="search" />
                    </button>
                    {create}
                  </Heading>
                  <div className="portals">
                    {entries.map(([key, label]) => (
                      <a className="thread" key={key} href={"#messages/" + key}>
                        {key === "invitations" ? <InvitationTile /> : <Tile agent={key === "agents"} />}
                        <strong>{label}</strong>
                        {key === "matches" && !!unread && (
                          <span className="match-count" aria-label={unread + " 个新匹配未读"}>
                            {unread}
                          </span>
                        )}
                        {key === "agents" && !!matching.intro.requests.length && (
                          <span className="activity">{matching.intro.requests.length}</span>
                        )}
                        {key === "invitations" && <span className="activity">{s.count}</span>}
                        <SymbolIcon name="right" />
                      </a>
                    ))}
                  </div>
                </>
              )}
              {search && query ? (
                <h2 role="status">
                  {result?.error
                    ? "搜索失败，请重试"
                    : !hits
                      ? "正在搜索…"
                      : empty
                        ? "没有找到相关结果"
                        : "搜索结果"}
                </h2>
              ) : (
                <h2>最近会话</h2>
              )}
              {!groups &&
                hits?.artifacts.map((hit) => (
                  <ArtifactResult key={hit.artifact_id} hit={hit} keyword={query} />
                ))}
              {list.map((t) => (
                <RoomRow key={t.thread_id} {...{ s, t, search, context }} />
              ))}
              {!list.length && (!search || !query) && <p className="empty">暂无会话</p>}
              {search && hits && (
                <>
                  {messages.map((m) => (
                    <a
                      key={m.message_id}
                      className="thread"
                      href={
                        inAgent(m) ? "#agent/message/" + m.message_id : chat(m.thread_id) + "/" + m.message_id
                      }
                      onClick={() => {
                        if (inAgent(m)) s.agentSearch.current = q;
                      }}
                    >
                      <span className="text-block">
                        <strong>{m.thread_title} · 消息</strong>
                        <small>{m.snippet}</small>
                      </span>
                    </a>
                  ))}
                  {!groups && (
                    <>
                      {people.map((p) => (
                        <Person key={p.actor_id} person={p} />
                      ))}
                      {works.map((w) => (
                        <button
                          type="button"
                          key={w.id}
                          className="thread"
                          onClick={() => show({ kind: "works", item: w })}
                        >
                          作品 · {w.title}
                        </button>
                      ))}
                      {detail && (
                        <Detail data={portfolio.data} selected={detail} show={show} close={() => show(null)} />
                      )}
                      {hits.posts.map((p) => (
                        <a key={p.post_id} className="thread" href={"#discover/square/" + p.post_id}>
                          广场 · {p.title}
                        </a>
                      ))}
                    </>
                  )}
                </>
              )}
            </>
          )}
          {menu && (
            <GroupMenu
              point={menu}
              close={() => context(null)}
              mode={s.setting(menu.id)?.alerts || "all"}
              choose={(alerts) => s.act("alerts", { thread_id: menu.id, alerts })}
            />
          )}
        </section>
        {manage && (section !== "chat" || current) && <Manage s={s} t={current} close={() => open(false)} />}
      </main>
    </div>
  );
}

export async function historyFor(room, signal, maxPages = Infinity) {
  const path = "im/threads/" + encodeURIComponent(room) + "/messages";
  const pages = [];
  let before;
  for (;;) {
    const url = before ? path + "?before_seq=" + before : path;
    const page = await request(url, undefined, "GET", signal);
    if (page.thread?.thread_id !== room || !Array.isArray(page.messages))
      throw Error("会话已变化，请重新打开。");
    pages.push(page.messages);
    if (!page.has_older || pages.length >= maxPages)
      return { rows: pages.reverse().flat(), hasOlder: !!page.has_older };
    const next = page.messages[0]?.seq;
    if (!Number.isSafeInteger(next) || next < 1 || (before && next >= before))
      throw Error("历史记录不完整，请重试。");
    before = next;
  }
}

function starredText(rooms, visible, recalled) {
  return {
    access: JSON.stringify(visible),
    recalled,
    async list() {
      const { items } = await request("im/inbox", { action: "list_starred_text" });
      const sources = new Map(rooms.map((t) => [t.thread_id, roomName(t)]));
      return items
        .filter((item) => sources.has(item.thread_id))
        .map((item) => ({
          id: item.message_id,
          source: sources.get(item.thread_id),
          body: item.preview,
          thread: item.thread_id,
          updated: item.updated_at,
        }));
    },
    async read(item) {
      const { body } = await request("im/inbox", {
        action: "read_starred_text",
        message_id: item.id,
        thread_id: item.thread,
        updated_at: item.updated,
      });
      return body;
    },
  };
}

function Conversation({ s, t, target, manage, agent, origin, record }) {
  const room = t.thread_id;
  const setting = s.setting(room);
  const [rows, set] = useState([]);
  const [text, write] = useState("");
  const [quote, reply] = useState(null);
  const [edit, change] = useState(null);
  const [busy, lock] = useState(false);
  const [file, attach] = useState(null);
  const [refresh, tick] = useState(0);
  const [source, select] = useState(null);
  const [reviewed, mark] = useState(false);
  const [inserted, confirmInsert] = useState(false);
  const [dismiss, ask] = useState(false);
  const input = useRef();
  const attempt = useRef();
  const focus = useMessageFocus(target, rows.length);
  const base = "im/threads/" + room;
  const reload = () => tick((n) => n + 1);
  const readOnly = !!t.is_read_only;
  const declined = !!s.declined[room];
  const locked = readOnly || declined || s.pending[room] === s.me;
  useEffect(() => {
    if (readOnly || declined) {
      attempt.current = null;
      select(null);
      reply(null);
      change(null);
      attach(null);
      mark(false);
    }
  }, [readOnly, declined]);
  useEffect(() => {
    let active = true,
      timer;
    const controller = new AbortController();
    async function sync() {
      try {
        const { rows: data } = await historyFor(room, controller.signal);
        if (!active) return;
        set(data.filter((m) => m.message_kind !== "system"));
        reply((old) =>
          old && data.some((m) => m.message_id === old.id && !m.is_retracted && m.body === old.text)
            ? old
            : null,
        );
        select((old) =>
          old && data.some((m) => m.message_id === old.id && !m.is_retracted && m.updated_at === old.updated)
            ? old
            : null,
        );
        if (t.unread_count && data.length && document.visibilityState === "visible") {
          await request(base + "/read", { last_read_seq: data.at(-1).seq });
          if (active) s.reload();
        }
      } catch (e) {
        if (active) {
          set([]);
          reply(null);
          select(null);
          s.warn(e.message);
        }
      } finally {
        if (active) timer = setTimeout(sync, 1800);
      }
    }
    sync();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [room, refresh, t.unread_count, s.recalled]);
  useEffect(() => {
    if (quote && s.recalled.has(quote.id)) reply(null);
    if (source && s.recalled.has(source.id)) select(null);
    if (edit && s.recalled.has(edit)) {
      change(null);
      write("");
    }
  }, [s.recalled, quote, source, edit]);
  const act = (action, message_id) => s.act(action, { thread_id: room, message_id });
  const pin = !s.recalled.has(setting?.pin?.message_id) && setting?.pin;
  const admin = t.members.some((m) => m.actor_id === s.me && ["admin", "owner"].includes(m.role));
  const canPin = !readOnly && setting && (!setting.restricted || admin);
  const actions = {
    readOnly: locked,
    ask:
      setting && !readOnly
        ? ({ id, by, text }) => {
            if (!text.trim()) return s.warn("请选择有正文的群消息。");
            select({ id, by, text, room, updated: rows.find((m) => m.message_id === id).updated_at });
          }
        : null,
    retract: async (id) => {
      if (!window.confirm("确定撤回这条消息吗？")) return;
      if (await s.mutate(() => request("im/messages/" + id, undefined, "DELETE"))) reload();
    },
    quote,
    update: ({ quote }) => reply(quote),
    edit: (id) => {
      change(id);
      reply(null);
      write(rows.find((m) => m.message_id === id).body);
      input.current?.focus();
    },
    pinAction: (id, close) =>
      canPin ? (
        <button
          onClick={() => {
            close();
            act(pin?.message_id === id ? "unpin" : "pin", id);
          }}
        >
          {pin?.message_id === id ? "取消置顶" : "置顶"}
        </button>
      ) : (
        <></>
      ),
    change: (id, data) => {
      if ("favorite" in data) {
        act(data.favorite ? "star" : "unstar", id).then((result) => {
          if (result?.ok) tools.notify(data.favorite ? "已收藏" : "已取消收藏");
        });
      } else
        s.mutate(() =>
          request("im/messages/" + id + "/react", { emoji: data.emoji || actions[id].emoji }),
        ).then(reload);
    },
  };
  for (const m of rows) {
    const mine = m.reactions?.find((r) => r.reacted_by_me);
    actions[m.message_id] = {
      favorite: s.stars.includes(m.message_id),
      emoji: mine?.emoji,
      count: mine?.count,
    };
  }
  const tools = useConversationTools(actions, input, focus, null, !locked && !source);
  async function send(e) {
    e.preventDefault();
    if (source || busy || locked || (inserted && !e.nativeEvent.submitter) || (!text.trim() && !file)) return;
    lock(true);
    try {
      if (edit) await request("im/messages/" + edit, { body: text }, "PATCH");
      else {
        const key = JSON.stringify([text, quote?.id]);
        if (attempt.current?.key !== key || attempt.current.file !== file)
          attempt.current = { key, file, id: crypto.randomUUID() };
        const pending = attempt.current;
        if (file && !pending.upload) {
          if (file.size > 2097152) throw Error("文件不能超过 2 MB");
          const { upload } = await request("uploads", {
            filename: file.name,
            mime_type: file.type || undefined,
            content_base64: await readFileAsBase64(file),
            thread_id: room,
          });
          pending.upload = uploadedAttachment(upload);
        }
        await request(base + "/messages", {
          client_message_id: pending.id,
          body: text,
          reviewed_group_draft: reviewed,
          reply_to_message_id: quote?.id,
          attachments: pending.upload ? [pending.upload] : [],
        });
      }
      attempt.current = null;
      mark(false);
      confirmInsert(false);
      write("");
      reply(null);
      attach(null);
      change(null);
      focus.latest();
      reload();
      s.reload();
    } catch (e) {
      s.warn(e.message);
    } finally {
      lock(false);
    }
  }
  const first =
    !setting && !rows.length && !s.people.find((p) => p.actor_id === t.peer_actor?.actor_id)?.friends;
  return (
    <>
      <Heading
        back={
          origin === "favorites"
            ? "#me/favorites"
            : target
              ? "/search"
              : setting?.new_match
                ? "/matches"
                : s.incoming(t)
                  ? "/invitations"
                  : "/"
        }
        title={
          setting ? (
            <button className="group-title" onClick={manage}>
              {roomName(t)} ({t.members.length}) <SymbolIcon name="down" />
            </button>
          ) : (
            roomName(t)
          )
        }
      />
      {pin && setting.hidden !== pin.message_id && (
        <div className="chat-pin">
          <button onClick={() => focus.locate(pin.message_id)}>置顶 · {pin.body}</button>
          <button onClick={() => ask(!dismiss)}>×</button>
          {dismiss && (
            <>
              <button onClick={() => act("hide", pin.message_id)}>仅对我隐藏</button>
              {canPin && <button onClick={() => act("unpin", pin.message_id)}>为全群取消置顶</button>}
            </>
          )}
        </div>
      )}
      <div className="chat-body" onScroll={tools.onScroll}>
        {record && <IntroductionSummary record={record} />}
        {rows.map((m) =>
          m.is_retracted || s.recalled.has(m.message_id) ? (
            <div key={m.message_id} className="thread-notice">
              消息已撤回
            </div>
          ) : (
            tools.message({
              id: m.message_id,
              by: m.sender.display_name,
              text: m.body,
              mine: m.sender.actor_id === s.me,
              agent: m.sender.kind === "bot",
              children: (
                <>
                  {m.reply_to && (
                    <button className="quoted-message" onClick={() => focus.locate(m.reply_to.message_id)}>
                      {s.recalled.has(m.reply_to.message_id)
                        ? "消息已撤回"
                        : m.reply_to.body_preview || "查看原消息"}
                    </button>
                  )}
                  {m.message_kind === "forward" ? m.body : <SpecialistText text={m.body} />}
                  {m.edited_at && <small> · 已编辑</small>}
                  {m.attachments?.map((f) => (
                    <button
                      className="file-message"
                      key={f.upload_id}
                      onClick={(e) => {
                        const button = e.currentTarget;
                        download(f, () => button.isConnected).catch((e) => s.warn(e.message));
                      }}
                    >
                      {f.filename} ↓
                    </button>
                  ))}
                  {m.reactions
                    ?.filter((r) => !r.reacted_by_me)
                    .map((r) => (
                      <small key={r.emoji}>
                        {r.emoji} {r.count}
                      </small>
                    ))}
                </>
              ),
            })
          ),
        )}
        <div ref={focus.end} />
      </div>
      {readOnly ? (
        <GroupReadOnly />
      ) : source ? (
        <PrivatePanel
          key={JSON.stringify([source.id, source.updated, agent.mainId])}
          agent={agent}
          source={source}
          close={() => select(null)}
          hasDraft={!!(text || file || quote || edit)}
          place={(body) => {
            write(body);
            attach(null);
            reply(null);
            change(null);
            mark(true);
            select(null);
          }}
        />
      ) : (
        <>
          {tools.preview}
          {tools.status}
          {focus.button}
          {locked ? (
            <div className="dm-status" role="status">
              {declined ? "私聊邀请已结束，无法继续发消息。" : "邀请已发送，等待对方回复"}
            </div>
          ) : (
            <>
              {edit && (
                <button
                  onClick={() => {
                    change(null);
                    write("");
                  }}
                >
                  取消编辑
                </button>
              )}
              {file && <button onClick={() => attach(null)}>{file.name} ×</button>}
              {setting && text.endsWith("@") && (
                <div className="pal-prompts">
                  {t.members
                    .filter(
                      (m) => (m.kind === "human" && m.actor_id !== s.me) || m.actor_id === s.main?.actor_id,
                    )
                    .map((m) => (
                      <button
                        key={m.actor_id}
                        onClick={() => {
                          write(text + m.handle + " ");
                          input.current.focus();
                        }}
                      >
                        {m.kind === "bot" ? "我的 Agent" : m.display_name}
                      </button>
                    ))}
                </div>
              )}
              <form className="compose dm-compose" onSubmit={send}>
                {!edit && (
                  <ComposerAdd
                    input={input}
                    disabled={busy}
                    stars={starredText(s.rooms, s.stars, s.recalled)}
                    attach={attach}
                    insert={(value) => {
                      write(value);
                      confirmInsert(true);
                    }}
                  />
                )}
                <textarea
                  ref={input}
                  rows={1}
                  disabled={busy}
                  aria-label="消息正文"
                  value={text}
                  onChange={(e) => write(e.target.value)}
                  placeholder={first ? "你可以发一条邀请，对方回复后就能继续聊" : "输入消息"}
                  onKeyDown={(e) => {
                    if (
                      !reviewed &&
                      !inserted &&
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing &&
                      e.keyCode !== 229
                    ) {
                      e.preventDefault();
                      e.currentTarget.form.requestSubmit();
                    }
                  }}
                />
                <button
                  disabled={busy || (!text.trim() && !file)}
                  aria-label={reviewed ? "发送到群" : edit ? "保存编辑" : "发送"}
                >
                  {reviewed ? "发送到群" : <SymbolIcon name="send" />}
                </button>
              </form>
            </>
          )}
        </>
      )}
    </>
  );
}
