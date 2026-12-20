import { Avatar } from "./avatar.jsx";
import { ScheduleSurface } from "./schedules.jsx";
import { AccountSection, sections } from "./account.jsx";

const paths = {
  favorites: "M12 3l3 6 6.5 1-4.7 4.6 1.1 6.4-5.9-3-5.9 3 1.1-6.4L2.5 10 9 9Z",
  profile: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0",
  collaborations: "M14 9a6 6 0 1 1-12 0 6 6 0 0 1 12 0M22 15a6 6 0 1 1-12 0 6 6 0 0 1 12 0",
  arrow: "m9 6 6 6-6 6",
  back: "m15 6-6 6 6 6",
  intent: "M20 12a8 8 0 1 1-8-8M12 8a4 4 0 1 0 4 4m-4 0 7-7m-2 2V4l4-2-1 3 2 1-3 2-2-1",
  privacy: "M12 2 4 5v6q0 6 8 11 8-5 8-11V5ZM8.5 11.5l2.5 2.5 4.5-5",
  work: "M5 7h14a2 2 0 0 1 2 2v10H3V9a2 2 0 0 1 2-2Zm3 0V4h8v3M3 11q9 4 18 0m-9 1v3",
  agent: "M12 3v3m-6 0h12q3 0 3 3v8q0 3-3 3H6q-3 0-3-3V9q0-3 3-3M8 11v3m8-3v3",
  tick: "m4 12 5 5L20 6",
  refresh: "M3 4v6h6M3 10a9 9 0 1 1 2 8",
  plus: "M12 4v16M4 12h16",
};
function Icon({ name, size = 20 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function Row({ name, label, children }) {
  return (
    <>
      <span className={"account-icon " + name}>
        <Icon name={name} />
      </span>
      <strong>{label}</strong>
      {children && <small>{children}</small>}
      <Icon name="arrow" size={18} />
    </>
  );
}

function Account({ memory, data }) {
  const { pending, updated, matching } = memory.counts;
  return (
    <>
      <h1>我的</h1>
      <a className="account-user" href="#agent/me">
        <span>
          <Avatar id={data.info.avatar} />
        </span>
        <div>
          <strong>{data.info.owner}</strong>
          <small>查看我的公开主页</small>
        </div>
        <Icon name="arrow" />
      </a>
      <div className="account-list">
        <a className="account-row" href="#me/profile">
          <Row name="profile" label="个人资料">
            编辑资料与履历
          </Row>
        </a>
        <a className="account-row" href="#me/agent">
          <Row name="agent" label="我的 Agent">
            {data.primary}
          </Row>
        </a>
        <a className="account-row" href="#me/intents">
          <Row name="intent" label="我的意图">
            {pending ? <b>{pending} 条待确认</b> : matching + " 条匹配中"}
            {updated > 0 && <span>含 {updated} 条更新</span>}
          </Row>
        </a>
        <a className="account-row" href="#me/favorites">
          <Row name="favorites" label="我的收藏">
            仅自己可见
          </Row>
        </a>
        <a className="account-row" href="#me/works">
          <Row name="work" label="我的作品">
            {data.works.length} 件作品
          </Row>
        </a>
        <a className="account-row" href="#me/collaborations">
          <Row name="collaborations" label="协作记录">
            {data.historyError || data.loadingHistory ? "仅自己可见" : data.collaborations.length + " 次协作"}
          </Row>
        </a>
        <a className="account-row" href="#me/privacy">
          <Row name="privacy" label="隐私设置">
            公开主页与匹配
          </Row>
        </a>
      </div>
    </>
  );
}

export function IntentPanel({ memory, agent, section, portfolio }) {
  return (
    <ScheduleSurface agent={agent} manage>
      <main className="account" key={section}>
        <div className="account-inner">
          {Object.hasOwn(sections, section) ? (
            <AccountSection section={section} portfolio={portfolio} agent={agent} memory={memory} />
          ) : (
            <Account memory={memory} data={portfolio.data} />
          )}
          {agent.account && !section && (
            <button className="account-row" onClick={agent.leave}>
              @{agent.account.actor.handle} · 退出并切换账号
            </button>
          )}
        </div>
      </main>
    </ScheduleSurface>
  );
}
