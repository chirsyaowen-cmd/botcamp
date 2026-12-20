export function SymbolIcon({ name, size = 20 }) {
  const paths = {
    back: "M15 5 8 12l7 7",
    right: "m9 6 6 6-6 6",
    search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15.5 15.5l5 5",
    group:
      "M11.8 7.5a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 0 1 7.2 0ZM1.6 20c0-3.5 2.8-5.9 6.6-5.9 2.1 0 3.8.7 5 2M14.3 4.1a3.6 3.6 0 0 1 0 6.8M18.6 13.2v7.6M14.8 17h7.6",
    add: "M5 12h14M12 5v14",
    reset: "M4 4v6h6m-6 0a8.5 8.5 0 1 1 1 7",
    send: "M12 20V4m-7 7 7-7 7 7",
    down: "m6 9 6 6 6-6",
    check: "m4 12 5 5L20 6",
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function Tile({ agent }) {
  return (
    <span className={"tile " + (agent ? "mint" : "")}>
      <svg viewBox="0 0 40 40" width="78%" height="78%" aria-hidden="true">
        {agent ? (
          <>
            <path d="M20 6v6M4 20v6m32-6v6" stroke="white" strokeWidth="3.5" strokeLinecap="round" />
            <circle cx="20" cy="6" r="2.6" fill="white" />
            <rect x="6" y="11" width="28" height="22" rx="9" fill="white" />
            <rect x="10" y="16" width="20" height="12" rx="6" fill="#16af9c" />
            <path d="M16 21v2m8-2v2" stroke="white" strokeWidth="2.8" strokeLinecap="round" />
          </>
        ) : (
          <>
            <path
              d="M17 6Q19 6 20 12Q21 19 29 20Q36 22 29 24Q21 25 20 32Q17 41 15 32Q14 25 7 24Q-1 22 7 20Q14 19 15 12Q16 6 17 6Z"
              fill="white"
            />
            <path d="M30 2Q31 9 37 10Q31 11 30 17Q29 11 23 10Q29 9 30 2" fill="white" />
          </>
        )}
      </svg>
    </span>
  );
}

export function Heading({ back, title, children }) {
  return (
    <div className="inbox-head">
      {back && (
        <a href={back.startsWith("#") ? back : "#messages" + back} aria-label="返回">
          <SymbolIcon name="back" size={23} />
        </a>
      )}
      <h1>{title}</h1>
      {children}
    </div>
  );
}
