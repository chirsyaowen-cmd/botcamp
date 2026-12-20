import { matchesCollaborationRecord as matchesRecord } from "../../../packages/contracts/src/a2a.ts";
import { Switcher } from "./specialists.jsx";
import { useState } from "react";
import { Avatar } from "./avatar.jsx";
import { Collection, Sheet } from "./identity/Portfolio.jsx";

import { RecentSuggestion } from "./live-profile.jsx";
import { AgentPreferences } from "./live-agent.jsx";

const fields = [
  ["owner", "昵称", 16],
  ["bio", "一句话介绍", 60],
  ["doing", "正在做", 100],
  ["seek", "正在寻找", 100],
  ["education", "教育背景", 60],
  ["career", "工作经历", 120],
];

function ProfileEditor({ data, save }) {
  const [avatar, pick] = useState(data.info.avatar);
  const [saved, notify] = useState(false);
  return (
    <form
      className="pf-form"
      onChange={() => notify(false)}
      onSubmit={async (e) => {
        e.preventDefault();
        const inputs = new FormData(e.currentTarget);
        const info = Object.fromEntries(fields.map(([id]) => [id, (inputs.get(id) || "").trim()]));
        if (!info.owner || !info.bio) return;
        if ((await save({ info: { ...info, avatar } })) === false) return;
        notify(true);
      }}
    >
      <div className="pf-avatars" role="group" aria-label="个人头像">
        {[22, 15, 5, 12, 16, 7].map((id, i) => (
          <button
            key={id}
            type="button"
            aria-label={"头像 " + (i + 1)}
            aria-pressed={avatar === id}
            onClick={() => {
              pick(id);
              notify(false);
            }}
          >
            <Avatar id={id} />
          </button>
        ))}
      </div>
      <p>
        昵称和简介会显示在主页上。
        {!data.basic && (
          <>
            其余内容可留空，也可以在<a href="#me/privacy">隐私设置</a>中隐藏。
          </>
        )}
      </p>
      {(data.basic ? fields.slice(0, 2) : fields).map(([id, label, max]) => (
        <label key={id}>
          {label}
          {data.hidden.includes(id) && <small> · 仅自己可见</small>}
          <input
            name={id}
            maxLength={max}
            defaultValue={data.info[id]}
            required={id === "owner" || id === "bio"}
            pattern=".*\S.*"
          />
        </label>
      ))}
      <div className="pf-end">
        <span role="status">{saved ? "个人资料已保存" : ""}</span>
        <button className="tp-action">保存资料</button>
      </div>
    </form>
  );
}

function Privacy({ data, save, memory }) {
  return (
    <>
      {data.live && (
        <a className="id-entry" href="#me/privacy/grants">
          授权管理 <span>临时披露与文件访问 ›</span>
        </a>
      )}
      <section className="pf-form">
        <h2>公开主页</h2>
        <p>勾选要展示的内容。作品可以单独设置，协作记录仅自己可见。</p>
        {[...fields.slice(2), ["experience", "Agent 介绍"]].map(([id, label]) => (
          <label className="pf-check" key={id}>
            <input
              type="checkbox"
              checked={!data.hidden.includes(id)}
              onChange={(e) =>
                save({ hidden: e.target.checked ? data.hidden.filter((k) => k !== id) : [...data.hidden, id] })
              }
            />
            {label}
          </label>
        ))}
        <div className="pf-end">
          <a href="#me/works">管理作品</a>
        </div>
      </section>
      <section className="pf-form">
        <h2>匹配隐私</h2>
        {data.live ? (
          <p>
            匹配使用当前昵称、头像和你确认的对外内容。<a href="#me/intents">管理我的意图</a>
          </p>
        ) : (
          <p>只控制匹配时能否提到项目名。匹配中的意图不会自动公开或发帖。</p>
        )}
        {memory.items
          .filter((item) => item.status !== "pending")
          .map((item) => (
            <label className="pf-scope" key={item.id}>
              <span>{item.text}</span>
              <span>
                <input
                  type="checkbox"
                  checked={!!item.shareProject}
                  onChange={(e) => memory.replace({ ...item, shareProject: e.target.checked })}
                />
                允许提到 BotCamp
              </span>
            </label>
          ))}
      </section>
    </>
  );
}

function WorkEditor({ work, save, close, live, records, engine, agentName }) {
  const allowCredit = live && engine?.agent_id && !work.id?.startsWith("specialist_");
  const [picked, pick] = useState();
  const available = records.filter((r) => !r.workId || r.workId === work.id);
  const linked = work.id && records.find((row) => row.workId === work.id)?.id;
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const title = form.get("title").trim(),
      summary = form.get("summary").trim(),
      url = form.get("url").trim();
    if (!title || !summary) return fail("请填写作品名和介绍。");
    if (url && !/^https?:\/\//i.test(url)) return fail("请使用 http 或 https 链接。");
    const file = form.get("attachment");
    if (file.size > 1024 * 1024) return fail("支持 1 MB 以内的文件，也可以改填链接。");
    const next = {
      ...work,
      id: work.id || crypto.randomUUID(),
      title,
      summary,
      url,
      shared: form.has("shared"),
    };
    if (allowCredit) {
      next.agent_id = form.has("credit") ? engine.agent_id : "";
      if (!next.agent_id || file.size || form.has("remove")) delete next.credit_source;
    }
    if (live && picked !== undefined) {
      if (picked && !available.some((r) => r.id === picked))
        return fail("这条协作记录已不可用，请重新选择或取消关联。");
      next.collaborationId = picked;
    }
    if (form.has("remove")) {
      delete next.image;
      delete next.file;
      delete next.filename;
    }
    if (file.size) {
      setBusy(true);
      try {
        next.file = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        next.filename = file.name;
        next.image = /^image\/(png|jpeg|webp)$/.test(file.type);
      } catch {
        setBusy(false);
        return fail("无法读取文件，请重新选择。");
      }
    }
    setBusy(true);
    if ((await save(next)) === false) {
      setBusy(false);
      fail("未能保存，请检查文件格式或刷新资料。");
    }
  }
  return (
    <Sheet title={work.id ? "编辑作品" : "添加作品"} close={close}>
      <form className="pf-form" onSubmit={submit}>
        <label>
          作品名
          <input name="title" defaultValue={work.title} maxLength={50} required />
        </label>
        <label>
          作品介绍与分工
          <textarea name="summary" rows={3} maxLength={500} defaultValue={work.summary} required />
        </label>
        <label>
          作品链接（选填）
          <input type="url" name="url" defaultValue={work.url} placeholder="https://" />
        </label>
        <label>
          本地文件（选填，最多 1 MB）
          <input type="file" name="attachment" />
        </label>
        {work.file && (
          <label className="pf-check">
            <input type="checkbox" name="remove" />
            移除 {work.filename}
          </label>
        )}
        {live && (available.length > 0 || picked !== undefined) && (
          <label>
            关联协作记录（仅自己可见）
            <select
              name="collaborationId"
              value={picked ?? linked ?? ""}
              onChange={(e) => pick(e.target.value)}
            >
              <option value="">不关联</option>
              {picked && !available.some((r) => r.id === picked) && (
                <option value={picked} disabled>
                  记录已不可用
                </option>
              )}
              {available.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} · {r.partner || "历史记录"} · {r.date}
                </option>
              ))}
            </select>
          </label>
        )}
        {allowCredit && (
          <label className="pf-check">
            <input name="credit" type="checkbox" defaultChecked={work.agent_id === engine.agent_id} />
            为参与创作的 {agentName || "我的 Agent"} 署名，公开时可向它提问
          </label>
        )}
        <label className="pf-check">
          <input name="shared" type="checkbox" defaultChecked={work.shared} />
          在公开主页展示
        </label>
        <p>文件将保存在服务器。勾选公开展示后，其他用户可下载。</p>
        {error && <p role="alert">{error}</p>}
        <button className="tp-action" disabled={busy}>
          保存作品
        </button>
      </form>
    </Sheet>
  );
}

function Library({ kind, data, save, toggle, actor }) {
  const [editing, edit] = useState(null);
  const [query, search] = useState("");
  const works = kind === "works";
  const items = data[kind].filter((item) =>
    !works
      ? matchesRecord(item, query)
      : [item.title, item.summary].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="pf-tools">
        <input
          type="search"
          aria-label={works ? "搜索作品" : "搜索协作记录"}
          placeholder={works ? "搜索作品" : "搜索事项、伙伴或分工"}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {works && (
          <button className="tp-action" onClick={() => edit({})}>
            添加作品
          </button>
        )}
      </div>
      {works && data.live && <RecentSuggestion actor={actor} works={data.works} edit={edit} />}
      <p className="pf-hint">
        {works
          ? "勾选后才在公开主页展示。协作记录始终仅自己可见。"
          : "仅自己可见 · 我的 Agent 会根据获准查看的内容自动记录分工。"}
      </p>
      {!works && (data.historyError || data.loadingHistory) ? (
        <p role="status" className="pf-hint">
          {data.historyError || "正在读取协作记录…"}
        </p>
      ) : items.length ? (
        <Collection
          data={{ ...data, owner: data.info.owner }}
          kind={kind}
          manage={works ? toggle : null}
          edit={works ? edit : null}
          items={items}
        />
      ) : (
        <p className="pf-hint">没有符合条件的{works ? "作品" : "协作记录"}。</p>
      )}
      {editing && (
        <WorkEditor
          engine={data.question_engine}
          agentName={data.name}
          records={data.collaborations}
          live={data.live}
          work={editing}
          close={() => edit(null)}
          save={async (item) => {
            const list = editing.id
              ? data.works.map((w) => (w.id === item.id ? item : w))
              : [item, ...data.works];
            if ((await save({ works: list })) === false) return false;
            if (data.live && item.collaborationId !== undefined)
              window.dispatchEvent(new Event("inbox-invalidated"));
            search("");
            edit(null);
          }}
        />
      )}
    </>
  );
}

export const sections = {
  profile: "个人资料",
  agent: "我的 Agent",
  works: "我的作品",
  collaborations: "协作记录",
  privacy: "隐私设置",
};
export function AccountSection({ section, portfolio, agent, memory }) {
  return (
    <>
      <div className="pf-toolbar">
        <a href="#me" aria-label="返回我的">
          ‹
        </a>
        <h1>{sections[section]}</h1>
        {section === "collaborations" ? <span /> : <a href="#agent/me">预览主页</a>}
      </div>
      {section === "profile" && <ProfileEditor {...portfolio} />}
      {section === "agent" && (
        <div className="account-list">
          <Switcher manage />
          <a className="account-row" href="#me/agent/schedules">
            <strong>定时任务</strong>
            <span>创建与管理 ›</span>
          </a>
        </div>
      )}
      {section === "agent" && <AgentPreferences agent={agent} portfolio={portfolio} />}
      {section === "privacy" && <Privacy memory={memory} {...portfolio} />}
      {["works", "collaborations"].includes(section) && <Library kind={section} {...portfolio} />}
    </>
  );
}
