import { createRoot } from "react-dom/client";
import { Live } from "./live.jsx";
import { Camp } from "./camp.jsx";
import { AgentEntry } from "./agent.jsx";

const pages = [
  { id: "discover", name: "发现" },
  { id: "messages", name: "消息" },
  { id: "contacts", name: "联系人" },
  { id: "me", name: "我的" },
];

function Mark() {
  return (
    <div className="brand">
      <svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">
        <path d="M20 5v8" stroke="#265fea" strokeWidth="3.3" />
        <circle cx="20" cy="5" r="3.5" fill="#265fea" />
        <rect x="1" y="18" width="38" height="10" rx="4" fill="#265fea" />
        <rect x="4.6" y="10" width="30.8" height="25.6" rx="10" fill="#265fea" />
        <rect x="9" y="15.8" width="22" height="13.8" rx="6.9" fill="#fff" />
        <path d="M15 21v3.5m10-3.5v3.5" stroke="#265fea" strokeLinecap="round" strokeWidth="3.4" />
      </svg>
      <span>BotCamp</span>
    </div>
  );
}

function Icon({ id, active }) {
  const fill = active ? "currentColor" : "none";
  return (
    <svg
      viewBox="0 0 28 28"
      width="27"
      height="27"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.95"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {id === "discover" && (
        <>
          <circle cx="14" cy="14" r="11.1" fill={fill} />
          <path
            d="M19.9 8.1 16.4 16.4 8.1 19.9 11.6 11.6Z"
            strokeWidth="1.25"
            fill={active ? "white" : "currentColor"}
            stroke={active ? "white" : "currentColor"}
          />
          <circle cx="14" cy="14" r="1.65" stroke="none" fill={active ? "currentColor" : "white"} />
        </>
      )}
      {id === "messages" && (
        <>
          <path
            d="M5 20c-1.46-1.73-2.3-3.88-2.3-6.28C2.7 7.77 7.78 3.2 14 3.2s11.3 4.57 11.3 10.52-5 10.4-11.3 10.4c-1.59 0-3.14-.26-4.51-.79l-5.67 1.89Z"
            fill={fill}
          />
          {[9, 14, 19].map((x) => (
            <circle key={x} cx={x} cy="14" r="1.36" fill={active ? "white" : "currentColor"} stroke="none" />
          ))}
        </>
      )}
      {id === "contacts" && (
        <>
          <path d="M18.2 4.95a4.25 4.25 0 0 1 0 8.31M19.6 17a6.73 6.73 0 0 1 5.82 6.69" />
          <circle cx="10.96" cy="8.9" r="4.58" fill={fill} />
          <path d="M2.6 23.68c0-4.13 3.75-7.01 8.36-7.01s8.37 2.88 8.37 7.01" fill={fill} />
        </>
      )}
      {id === "me" && (
        <>
          <circle cx="14" cy="8.49" r="5.03" fill={fill} />
          <path d="M4.55 24.07c0-4.3 4.23-7.32 9.45-7.32s9.45 3.02 9.45 7.32" fill={fill} />
        </>
      )}
    </svg>
  );
}

function Sidebar({ active, unread, agent, onClose }) {
  return (
    <aside className="sidebar">
      <Mark />
      <AgentEntry agent={agent} open={active === "agent"} onClose={onClose} />
      <nav aria-label="一级导航">
        {pages.map(({ id, name }) => {
          const count = id === "messages" ? unread : 0;
          return (
            <a
              key={id}
              href={"#" + id}
              aria-current={id === active ? "page" : undefined}
              aria-label={count ? name + "，" + count + " 条未读" : name}
            >
              <span className="icon">
                <Icon id={id} active={id === active} />
              </span>
              {name}
              {count > 0 && (
                <span className="badge" aria-hidden="true">
                  {count}
                </span>
              )}
            </a>
          );
        })}
      </nav>
      <Camp />
    </aside>
  );
}

createRoot(document.getElementById("root")).render(<Live Sidebar={Sidebar} />);
