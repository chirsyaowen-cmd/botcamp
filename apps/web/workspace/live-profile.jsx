import { VisitorQuestion } from "./visitor-question.jsx";
import { useState, useEffect } from "react";
import { recent } from "./task-api.js";
import { request, useAuthorizedRead } from "./live-api.js";
import { Collection } from "./identity/Portfolio.jsx";
import { AgentFace } from "./agent-face.jsx";

// Older servers can return both publication flags and stale proof summaries.
// They don't belong in profile state, public previews, or an edit request.
function profileFields({ records, collaborations, ...fields }) {
  return fields;
}

export function usePortfolio(actor, update, warn, primary) {
  const path = "portfolio/" + actor.actor_id;
  const [profile, set] = useState(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    const reload = () =>
      request(path)
        .then((next) => {
          if (active) set((old) => (old?.revision > next.revision ? old : profileFields(next)));
        })
        .catch((e) => {
          if (active) {
            warn(e.message);
            fail(true);
          }
        });
    reload();
    window.addEventListener("portfolio-changed", reload);
    return () => {
      active = false;
      window.removeEventListener("portfolio-changed", reload);
    };
  }, [path]);
  const data = {
    works: [],
    hidden: [],
    collaborations: [],
    ...profile,
    live: true,
    primary,
    info: {
      owner: actor.display_name,
      bio: actor.bio,
      avatar: actor.avatar_hue,
      doing: profile?.doing,
      seek: profile?.seek,
      education: profile?.education,
      career: profile?.career,
    },
  };
  async function save(patch) {
    const { info, ...other } = patch;
    if (!profile) return false;
    try {
      const next = await request(path, { ...profile, ...profileFields(other), ...info, records: [] });
      set(profileFields(next));
      if (info) {
        const response = await request(
          "auth/me",
          { display_name: info.owner, bio: info.bio, avatar_hue: info.avatar },
          "PATCH",
        );
        update(response.actor);
      }
      return true;
    } catch (e) {
      warn(e.message);
      return false;
    }
  }
  function toggle(kind, id) {
    if (kind === "works")
      return save({
        works: data.works.map((item) => (item.id === id ? { ...item, shared: !item.shared } : item)),
      });
  }
  return { data, save, toggle, actor, ready: !!profile, failed };
}

export function PublicDetails({ id, own, profile, evidence = false }) {
  const remote = useAuthorizedRead(own ? null : "portfolio/" + id);
  const data = own ? profile : remote?.data;
  if (!data)
    return remote?.error ? (
      <p className="pf-hint" role="status">
        无法查看这份资料。
      </p>
    ) : null;
  const works = evidence ? [] : (data.works || []).filter((w) => w.shared === true);
  const visible = (key) => !data.hidden?.includes(key) && data[key];
  return (
    <div className="id-details">
      <section className="pf-now">
        {[
          ["doing", "正在做"],
          ["seek", "正在寻找"],
        ].map(
          ([key, label]) =>
            visible(key) && (
              <div key={key}>
                <h2>{label}</h2>
                <p>{data[key]}</p>
              </div>
            ),
        )}
      </section>
      {!evidence && (
        <section>
          <h2>我的作品</h2>
          <Collection data={{ works, visitor: !own, live: true }} kind="works" />
        </section>
      )}
      <section>
        <h2>我的 Agent</h2>
        <span className="pf-agent-face">
          <AgentFace index={data.face} />
        </span>
        <strong>{data.name || data.question_target?.agent_name || "我的 Agent"}</strong>
        <p>{visible("experience")}</p>
        {!own && <VisitorQuestion live target={data.question_target} />}
        {own && !evidence && (
          <a href="#agent" className="id-entry">
            和我的 Agent 聊聊 <span>›</span>
          </a>
        )}
      </section>
      <section>
        {[
          ["education", "教育背景"],
          ["career", "工作经历"],
        ].map(
          ([key, label]) =>
            visible(key) && (
              <div key={key}>
                <h2>{label}</h2>
                <p>{data[key]}</p>
              </div>
            ),
        )}
      </section>
    </div>
  );
}

// Only the works page needs draft content. Stop as soon as one unsaved file is found.
export function RecentSuggestion({ actor, works, edit }) {
  const [candidate, choose] = useState(null);
  const [error, warn] = useState("");
  useEffect(() => {
    let active = true;
    choose(null);
    warn("");
    async function find() {
      for (const { thread, task: summary } of await recent(actor)) {
        if (!active) return;
        if (summary.status !== "delivered") continue;
        const { items } = await request("workspace/tasks?thread_id=" + encodeURIComponent(thread.thread_id));
        if (!active) return;
        const task = items
          .filter((t) => t.thread_id === thread.thread_id && t.requested_by.actor_id === actor.actor_id)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
        if (task?.status !== "delivered") continue;
        const credit = task.revision_history?.find((v) => v.revision === task.revision)?.byline;
        for (const a of task.artifacts) {
          if (!a.content || a.revision !== task.revision) continue;
          const blob = new Blob([a.content], { type: "text/plain" });
          if (blob.size > 1024 * 1024) continue;
          const file = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(Error("无法读取稿件"));
            reader.readAsDataURL(blob);
          });
          if (!active) return;
          if (!works.some((w) => w.file === file)) {
            choose({
              filename: a.filename,
              file,
              shared: false,
              agent_id: task.assigned_bot?.actor_id,
              credit_source: { task_id: task.task_id, artifact_id: a.artifact_id, revision: a.revision },
              title: (thread.title || a.filename).slice(0, 50),
              summary: ["V" + a.revision, credit, a.summary || a.content]
                .filter(Boolean)
                .join(" · ")
                .slice(0, 500),
            });
            return;
          }
        }
      }
    }
    find().catch((e) => {
      if (active) warn(e.message);
    });
    return () => {
      active = false;
    };
  }, [actor.actor_id, works]);
  if (error) return <p role="alert">{error}</p>;
  return (
    candidate && (
      <div className="pf-suggest">
        <div>
          <small>最近完成的稿件 · {candidate.filename}</small>
          <strong>{candidate.title}</strong>
        </div>
        <button onClick={() => edit(candidate)}>查看建议</button>
      </div>
    )
  );
}
