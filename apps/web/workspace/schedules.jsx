import { useState, useRef, useEffect } from "react";
import { request } from "./live-api.js";
import { isSchedule, parseSchedule as parse } from "../../../packages/contracts/src/schedule.ts";
export { isSchedule };

const chatBase = "#agent/schedules";
const days = "日一二三四五六";
const cadence = { daily: "每天", weekdays: "工作日", weekly: "每周" };
const personalSample = "每天下午 6 点，整理我的私人任务进展";
const sample = "每周五下午 5 点，整理这周 BotCamp 的开发进展，发到项目群";
function when(plan) {
  return (
    (cadence[plan.cadence_kind] || "") +
    (plan.cadence_kind === "weekly" ? days[plan.weekday] : "") +
    " " +
    plan.run_time_local
  );
}
function stamp(iso, zone) {
  return new Date(iso).toLocaleString("zh-CN", {
    timeZone: zone,
    hourCycle: "h23",
    dateStyle: "medium",
    timeStyle: "short",
  });
}
function next(plan) {
  if (!plan.cadence_kind || !plan.run_time_local) return;
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: plan.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const local = (ms) => Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
    const now = Date.now(),
      d = local(now);
    for (let i = 0; i < 9; i++) {
      const date = new Date(d.year + "-" + d.month + "-" + d.day + "T" + plan.run_time_local + ":00Z");
      date.setUTCDate(date.getUTCDate() + i);
      const day = date.getUTCDay();
      if (
        (plan.cadence_kind === "weekly" && plan.weekday !== day) ||
        (plan.cadence_kind === "weekdays" && [0, 6].includes(day))
      )
        continue;
      let ms = date.getTime();
      for (let j = 0; j < 3; j++) {
        const p = local(ms);
        const delta =
          date.getTime() -
          Date.parse(p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute + ":00Z");
        if (!delta && ms > now) return new Date(ms).toISOString();
        ms += delta;
      }
    }
  } catch {
    return null;
  }
}
function Clock() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.8"
      fill="none"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6v6l4 2" />
    </svg>
  );
}
export function ScheduleLink({ confirmed }) {
  const visible = confirmed;
  return visible ? (
    <a className="sc-link" href={chatBase}>
      <Clock />
      定时任务
    </a>
  ) : null;
}

// Keep the original form, chat selection and scroll container mounted while managing schedules.
export function ScheduleSurface({ agent, manage = false, children }) {
  const origin = manage ? "#me/agent" : "#agent";
  const base = origin + "/schedules";
  const active = location.hash === base || location.hash.startsWith(base + "/");
  const [id, run] = location.hash.slice(base.length + 1).split("/");
  return (
    <>
      <div className="page-slot" inert={active}>
        {children}
      </div>
      {active && <Schedules key={id} {...{ agent, origin, base, id, run }} />}
    </>
  );
}
function Editor({ existing, initial, options, perform, busy, close }) {
  const [p, set] = useState(initial);
  const [sentence, write] = useState("");
  const [read, allow] = useState(false),
    [send, grant] = useState(false);
  const [preview, show] = useState("");
  const update = (patch) => {
    set({ ...p, ...patch });
    grant(false);
    allow(false);
    show("");
  };
  const field = (key) => ({ value: p[key], onChange: (e) => update({ [key]: e.target.value }) });
  const assistant = options.assistants.find((a) => a.handle === p.bot_handle);
  const room = (id) => options.groups.find((g) => g.id === id);
  const groups = options.groups.map((g) => (
    <option key={g.id} value={g.id}>
      {g.name} · {g.id.slice(-6)}
    </option>
  ));
  const due = next(p);
  const shareable = ["github", "group"].includes(p.source);
  const missing =
    !p.title.trim() || !p.instruction.trim()
      ? "请补充任务名称和内容"
      : !due
        ? "请确认频率、时间和时区"
        : !assistant
          ? "请选择助手"
          : !p.source || (p.source === "group" && !room(p.source_id)) || (p.source === "github" && !p.source_id)
            ? "请选择要读取的资料"
            : p.target && !shareable
              ? "私人资料不能外发，请将结果去向改为只通知我"
              : p.target && p.source === "group" && p.source_id !== p.target
                ? "群内进展只能发回原群，请核对接收群"
                : p.target && !room(p.target)
                  ? "请选择接收群，或改为只给我"
                  : p.end_at && Date.parse(p.end_at) <= Date.parse(due)
                    ? "结束时间应晚于首次执行"
                    : p.target && p.grant_until && Date.parse(p.grant_until) <= Date.parse(due)
                      ? "首次执行前授权已到期"
                      : "";
  function date(key, label) {
    const date = new Date(p[key]);
    return (
      <label>
        {label}（本机时间，可选）
        <input
          type="datetime-local"
          value={p[key] ? new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ""}
          onChange={(e) => update({ [key]: e.target.value ? new Date(e.target.value).toISOString() : "" })}
        />
      </label>
    );
  }
  return (
    <fieldset disabled={busy} className="sc-edit">
      {!existing && !initial.title && (
        <div className="sc-ask">
          <label>
            让助手定期做什么？
            <textarea rows="2" placeholder={sample} value={sentence} onChange={(e) => write(e.target.value)} />
          </label>
          <button
            className="sc-link"
            disabled={!sentence.trim()}
            onClick={() => update(parse(sentence, options))}
          >
            填入下方确认卡 ↓
          </button>
        </div>
      )}
      <label>
        任务名称
        <input maxLength={120} {...field("title")} />
      </label>
      <label>
        要做什么
        <textarea rows="2" maxLength={2000} {...field("instruction")} />
      </label>
      <div className="sc-grid">
        <label>
          频率
          <select
            value={p.cadence_kind === "weekly" ? "w" + p.weekday : p.cadence_kind}
            onChange={(e) => {
              const v = e.target.value;
              update(
                /^w\d$/.test(v)
                  ? { cadence_kind: "weekly", weekday: Number(v[1]) }
                  : { cadence_kind: v, weekday: null },
              );
            }}
          >
            <option value="">选择频率</option>
            <option value="daily">每天</option>
            <option value="weekdays">工作日</option>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <option key={d} value={"w" + d}>
                每周{days[d]}
              </option>
            ))}
          </select>
        </label>
        <label>
          执行时间
          <input type="time" {...field("run_time_local")} />
        </label>
        <label>
          时区
          <input list="sc-zones" {...field("timezone")} />
          <datalist id="sc-zones">
            {["Asia/Shanghai", "Asia/Tokyo", "UTC", "America/New_York", "Europe/London"].map((z) => (
              <option key={z}>{z}</option>
            ))}
          </datalist>
        </label>
        <label>
          执行助手
          <select {...field("bot_handle")}>
            {!assistant && <option value={p.bot_handle}>原助手不可用，请重选</option>}
            {options.assistants.map((a) => (
              <option key={a.handle} value={a.handle}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="sc-note">
        {due ? "下一次 " + stamp(due, p.timezone) + " · " + p.timezone : "等待补充时间"}
        <br />
        预计费用（试跑或正式执行每次） · {assistant?.cost || "暂无计价信息，按实际用量计费"}
      </p>
      <label>
        资料来源
        <select
          value={p.source}
          onChange={(e) => update({ source: e.target.value, source_id: "", target: "" })}
        >
          <option value="">需要读取哪些资料？</option>
          <option value="group">群内进展</option>
          <option value="github">GitHub 公开仓库提交</option>
          <option value="tasks">我的私人任务进展</option>
          <option value="matches">已确认意图的合作机会</option>
        </select>
      </label>
      {p.source === "group" && (
        <label>
          读取群
          <select {...field("source_id")}>
            <option value="">选择群聊</option>
            {groups}
          </select>
        </label>
      )}
      {p.source === "group" && !groups.length && (
        <p role="status">还没有可选群聊。请先在「消息」创建或加入群聊，也可以改选私人任务。</p>
      )}
      {p.source === "github" && (
        <label>
          公开仓库
          <input placeholder="owner/repository" {...field("source_id")} />
        </label>
      )}
      <p className="sc-note">
        每期最多整理最近 30 条，每条最多 180 字。
        {
          {
            group: "只读该群的真人文字，不读附件和转发。",
            github: "只读所填公开仓库的提交标题。",
            matches: "只查已获授权的本地匹配卡片。",
            tasks: "只查主 Agent 的私人任务交稿进展。",
          }[p.source]
        }
        {assistant?.cost.startsWith("内置")
          ? "内置助手按进展、完成和待跟进分类汇总。"
          : "使用外部助手时，任务说明和资料会发给所选助手。"}
      </p>
      <label>
        结果去向
        <select {...field("target")}>
          <option value="">只在主 Agent 私聊通知我</option>
          {p.target && (!shareable || !room(p.target)) && (
            <option disabled value={p.target}>
              {shareable ? "请确认接收群" : "私人资料不能外发"}
            </option>
          )}
          {shareable && groups}
        </select>
      </label>
      <details open={!!p.end_at || !!p.grant_until}>
        <summary>补做与期限</summary>
        <label>
          错过执行时间
          <select {...field("purpose")}>
            <option value="report">进展报告 · 补做最近一期</option>
            <option value="meeting">会前材料 · 迟到超过 30 分钟跳过</option>
          </select>
        </label>
        {date("end_at", "任务结束")}
        {p.target && date("grant_until", "自动发送截至")}
      </details>
      <label className="sc-consent">
        <input type="checkbox" checked={read} onChange={(e) => allow(e.target.checked)} />
        允许所选助手读取上述资料并生成结果。试跑只给我预览一次，不外发、不启用。
      </label>
      {shareable && room(p.target) && (
        <label className="sc-consent">
          <input type="checkbox" checked={send} onChange={(e) => grant(e.target.checked)} />
          授权主 Agent {when(p)} 向「{room(p.target).name} · {p.target.slice(-6)}
          」自动发送按所选资料整理的进展清单（不含私稿和指令），
          {p.grant_until ? "截至 " + stamp(p.grant_until) : "至任务结束或我取消"}。
        </label>
      )}
      {existing && <p className="sc-note">试跑修改后的设置会保存待确认版本，原计划暂停。确认启用后继续。</p>}
      {missing && <p role="status">{missing}</p>}
      {preview && (
        <article className="sc-result">
          <strong>试跑结果 · 仅你可见</strong>
          {"\n"}
          {preview}
        </article>
      )}
      {busy && <p role="status">正在处理，请稍候…</p>}
      <div className="sc-actions">
        <button onClick={close}>取消</button>
        <button
          disabled={!!missing || !read}
          onClick={async () => {
            const r = await perform("trial", p);
            if (r) show(r.preview);
          }}
        >
          先试跑一次
        </button>
        <button
          className="sc-primary"
          disabled={!!missing || !read || (!!p.target && !send)}
          onClick={() => perform("confirm", p)}
        >
          确认启用
        </button>
      </div>
    </fieldset>
  );
}
const status = { active: "执行中", paused: "已暂停", ended: "已结束", draft: "待确认" };
function Schedules({ agent, origin, base, id, run }) {
  const [data, load] = useState(null);
  const [page, setPage] = useState(0);
  const [refresh, reset] = useState(0);
  const saved = useRef(null);
  const attempt = useRef({});
  const [editing, edit] = useState(false);
  const [error, warn] = useState(""),
    [busy, wait] = useState(false);
  const lock = useRef(false);
  const item = data?.items.find((i) => i.schedule_id === id);
  const plan = item?.plan;
  const fromChat = base === chatBase && id === "new";
  const creating = fromChat || id === "create";
  const proposal = fromChat ? agent.draft : run === "personal" ? personalSample : run === "group" ? sample : "";
  const back = fromChat || !id ? origin : base;
  const title = creating ? "确认定时任务" : editing ? "编辑定时任务" : plan?.title || "定时任务";
  useEffect(() => {
    if (editing || busy) return;
    let active = true,
      timer;
    async function read() {
      try {
        const { managed } = await request("schedules");
        if (!managed) throw Error("当前服务尚不支持定时任务，请更新后重试。");
        if (id && !creating && managed.items.some((i) => i.schedule_id === id)) {
          const h = await request(
            "schedules/" + id + "/runs?" + (run ? "run_id=" + encodeURIComponent(run) : "offset=" + page * 20),
          );
          Object.assign(managed, { runs: h.items, more: h.has_more });
        }
        if (active) load(managed);
      } catch (e) {
        if (active) warn(e.message);
      } finally {
        if (active && !creating) timer = setTimeout(read, 6000);
      }
    }
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, run, page, refresh, editing, busy]);
  async function submit(action, p) {
    const path = (i) => "schedules/" + i.schedule_id;
    if (!p) {
      if (action === "delete") return request(path(item), undefined, "DELETE");
      return (await request(path(item), { action, version: item.version }, "PATCH")).schedule;
    }
    // Hold request IDs across a lost response. A changed form is a new proposal.
    const key = JSON.stringify(p);
    if (attempt.current.key !== key)
      attempt.current = { key, draft: crypto.randomUUID(), trial: crypto.randomUUID() };
    const ids = attempt.current;
    const previous = saved.current || item;
    if (!saved.current || saved.current.key !== key) {
      const { schedule } = await request(
        previous ? path(previous) : "schedules",
        { action: "draft", request_id: ids.draft, plan: p, version: previous?.version },
        previous ? "PATCH" : "POST",
      );
      saved.current = { ...schedule, key };
    }
    const { version } = saved.current,
      url = path(saved.current);
    if (action === "trial") {
      const result = await request(url + "/test-run", { request_id: ids.trial, version, read: true });
      ids.trial = crypto.randomUUID();
      return result;
    }
    return (
      await request(url, { action: "confirm", version, confirmed: true, read: true, send: !!p.target }, "PATCH")
    ).schedule;
  }
  async function perform(action, p) {
    if (lock.current) return;
    if (
      ["delete", "end"].includes(action) &&
      !confirm(action === "end" ? "确定结束这个任务？" : "删除任务及其全部执行记录？")
    )
      return;
    lock.current = true;
    wait(true);
    warn("");
    try {
      const r = await submit(action, p);
      if (action === "trial") return r;
      if (action !== "delete")
        load({ ...data, items: [r, ...data.items.filter((i) => i.schedule_id !== r.schedule_id)] });
      saved.current = null;
      attempt.current = {};
      edit(false);
      reset((n) => n + 1);
      if (fromChat) agent.write("");
      location.replace(action === "delete" ? base : base + "/" + r.schedule_id);
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
      lock.current = false;
    }
  }
  function cancel() {
    saved.current = null;
    attempt.current = {};
    warn("");
    if (editing) {
      edit(false);
      reset((n) => n + 1);
    } else location.replace(back);
  }
  const target = data?.options.groups.find((g) => g.id === plan?.target);
  return (
    <main className="pal-screen" aria-label="定时任务">
      <div className="pal-window sc-page">
        <header className="pal-header">
          <a href={back} className="pal-back" aria-label="返回">
            <svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" fill="none">
              <path d="m14.5 5-7 7 7 7" />
            </svg>
          </a>
          <div className="pal-title">
            <h1>{title}</h1>
            <span>我的 Agent · 仅本人管理</span>
          </div>
          {!id && (
            <a className="sc-primary" href={base + "/create"}>
              ＋ 新建
            </a>
          )}
        </header>
        <div className="sc-scroll" key={editing ? "edit" : "view"}>
          {!data ? (
            <p>正在读取定时任务…</p>
          ) : creating || editing ? (
            <Editor
              existing={editing}
              initial={plan || parse(proposal, data.options)}
              options={data.options}
              perform={perform}
              busy={busy}
              close={cancel}
            />
          ) : plan ? (
            <section>
              <div className="sc-card">
                <strong className="sc-state">{status[item.status]}</strong>
                <h2>
                  {when(plan)} · {plan.timezone}
                </h2>
                <p>{plan.instruction}</p>
                <p className="sc-note">
                  来源 ·{" "}
                  {
                    {
                      group: data.options.groups.find((g) => g.id === plan.source_id)?.name || "群聊不可用",
                      github: plan.source_id,
                      tasks: "私人任务进展",
                      matches: "合作机会",
                    }[plan.source]
                  }
                  {plan.end_at && " · 结束于 " + stamp(plan.end_at, plan.timezone)}
                </p>
                <p className="sc-note">
                  {item.status === "active" && item.next_run_at
                    ? "下一次 " + stamp(item.next_run_at, plan.timezone) + " · "
                    : ""}
                  {data.options.assistants.find((a) => a.handle === plan.bot_handle)?.name} ·{" "}
                  {plan.target
                    ? (item.status === "draft" ? "拟发送至 " : "自动发送至 ") +
                      (target?.name || "原群聊") +
                      (plan.grant_until ? " · 授权至 " + stamp(plan.grant_until, plan.timezone) : "")
                    : "仅本人可见"}
                </p>
                <fieldset className="sc-actions" disabled={busy}>
                  {item.status !== "ended" && (
                    <>
                      <button onClick={() => edit(true)}>
                        {item.status === "draft" ? "检查并确认" : "编辑"}
                      </button>
                      {item.status !== "draft" && (
                        <button onClick={() => perform(item.status === "active" ? "pause" : "resume")}>
                          {item.status === "active" ? "暂停任务" : "恢复任务"}
                        </button>
                      )}
                      {plan.target && item.status !== "draft" && (
                        <button onClick={() => perform("revoke")}>取消自动发送</button>
                      )}
                      <button onClick={() => perform("end")}>结束任务</button>
                    </>
                  )}
                  <button className="sc-danger" onClick={() => perform("delete")}>
                    删除
                  </button>
                </fieldset>
              </div>
              {item.reason && <p className="sc-note">{item.reason}</p>}
              <h2>执行历史</h2>
              {run && (
                <a className="sc-link" href={base + "/" + id}>
                  全部记录
                </a>
              )}
              {!data.runs?.length && <p className="sc-note">还没有执行记录。每期结果会单独保存在这里。</p>}
              {data.runs?.map((r) => (
                <details className="sc-card" key={r.run_id} open={run === r.run_id}>
                  <summary>
                    {stamp(r.slot, plan.timezone)} · {r.trigger_kind === "test_run" ? "试跑 · " : ""}
                    {r.summary_zh}
                  </summary>
                  <p>{r.suggestion}</p>
                  {r.executor && (
                    <small>
                      执行助手 ·{" "}
                      {data.options.assistants.find((a) => a.handle === r.executor)?.name || "原助手"}
                    </small>
                  )}
                  {r.result && <article className="sc-result">{r.result}</article>}
                </details>
              ))}
              {!run && (
                <div className="sc-actions">
                  {page > 0 && <button onClick={() => setPage((n) => n - 1)}>较新记录</button>}
                  {data.more && <button onClick={() => setPage((n) => n + 1)}>更早记录</button>}
                </div>
              )}
            </section>
          ) : id ? (
            <p>未找到该任务</p>
          ) : data.items.length ? (
            data.items.map((i) => (
              <a key={i.schedule_id} className="sc-card" href={base + "/" + i.schedule_id}>
                <strong className="sc-state">{status[i.status]}</strong>
                <h2>{i.plan.title}</h2>
                <p>
                  {when(i.plan)} · {i.plan.timezone}
                </p>
                <p className="sc-note">
                  {i.next_run_at && i.status === "active"
                    ? "下次 " + stamp(i.next_run_at, i.plan.timezone) + " · "
                    : ""}
                  {i.plan.target ? (i.status === "draft" ? "外发待确认" : "自动发送") : "仅本人可见"}
                </p>
              </a>
            ))
          ) : (
            <section className="sc-empty">
              <div className="sc-clock">
                <Clock />
              </div>
              <h2>把重复的事交给助手</h2>
              <p>
                在私聊里说出时间和任务，确认后按时执行。
                <br />
                没有新内容时，只记下检查结果。
              </p>
              <div className="sc-examples">
                {[personalSample, sample].map((text) => (
                  <button
                    key={text}
                    onClick={() => {
                      location.hash = base + "/create/" + (text === sample ? "group" : "personal");
                    }}
                  >
                    <span>{text}</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
        {error && (
          <p role="alert">
            {error}{" "}
            <button
              onClick={() => {
                warn("");
                reset((n) => n + 1);
              }}
            >
              重新读取
            </button>
          </p>
        )}
      </div>
    </main>
  );
}
