export function Sketch() {
  return (
    <figure className="sketch">
      <figcaption>
        产品草图 <span>·</span> 第一次打招呼
      </figcaption>
      <div className="sketch-scene" aria-label="从发现同好到开始聊项目的对话示意">
        <div className="sketch-line">
          <i aria-hidden="true">🌼</i>
          <span>你也在做社交产品？</span>
          <svg viewBox="0 0 44 48" className="rays" aria-hidden="true">
            <path d="M6 23Q9 13 7 6M16 28l14-16M22 38l15-4" />
          </svg>
        </div>
        <div className="sketch-line reply">
          <svg viewBox="0 0 72 50" className="swoop" aria-hidden="true">
            <path d="M4 4C9 29 34 39 44 25S20 17 25 34Q29 45 65 37L55 32M65 37l-8 9" />
          </svg>
          <span>对，一起聊聊？</span>
          <i aria-hidden="true">🧑‍🎨</i>
        </div>
      </div>
    </figure>
  );
}

export function Notes() {
  const cards = [
    [35, 39, -6, "#ffef9a", "“ 我会先看他", "做过什么。”"],
    [255, 23, 4, "#ffd5de", "“ 聊什么？", "得有个由头。”"],
    [477, 44, -3, "#ccedff", "“ 我得知道", "谁能看到。”"],
  ];
  return (
    <svg viewBox="0 0 720 216" role="img" aria-label="访谈笔记，作品、破冰和隐私">
      <rect width="720" height="216" fill="#e3dfed" />
      {cards.map(([x, y, a, color, first, second]) => (
        <g key={first} transform={`translate(${x} ${y}) rotate(${a} 100 70)`}>
          <rect x="3" y="6" width="205" height="140" fill="#45345a" opacity=".1" />
          <rect width="205" height="140" fill={color} />
          <rect x="66" y="-10" width="74" height="23" fill="#fff" opacity=".65" transform="rotate(-4,103,4)" />
          <g fill="#362f49" fontWeight="600" fontSize="23">
            <text x="17" y="58">
              {first}
            </text>
            <text x="25" y="96">
              {second}
            </text>
          </g>
          <path d="M33 110q55 -6 119 -2" stroke="#41394b" strokeWidth="2" opacity=".48" fill="none" />
        </g>
      ))}
    </svg>
  );
}

export function Funnel() {
  return (
    <svg
      viewBox="0 0 720 210"
      role="img"
      aria-label="两版注册页各投放给 100 人，原版完成 38 人，简化版完成 61 人"
    >
      <rect width="720" height="210" fill="#e2f5ef" />
      <path d="M0 168Q151 91 285 167T720 125V210H0" fill="#d5efe7" />
      <g fill="#195c54">
        <text x="38" y="48" fontSize="22" fontWeight="600">
          完成注册的人数
        </text>
        <text x="680" y="48" fontSize="19" textAnchor="end">
          每组 100 人
        </text>
        {[
          [94, "原版", 38, "#72b6ae"],
          [151, "简化版", 61, "#128977"],
        ].map(([y, label, n, color]) => (
          <g key={label} transform={"translate(40 " + y + ")"}>
            <text y="8" fontSize="22">
              {label}
            </text>
            <rect x="104" y="-15" width="453" height="30" rx="8" fill="white" opacity=".86" />
            <rect x="104" y="-15" width={n * 4.53} height="30" rx="8" fill={color} />
            <text x="640" y="9" fontSize="27" textAnchor="end" fontWeight="700">
              {n} 人
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}

export function NameCards() {
  return (
    <svg viewBox="0 0 720 252" role="img" aria-label="两张名片草稿，一张写职业身份，一张写正在做的事情">
      <rect width="720" height="252" fill="#cedeff" />
      {["#eff5ff", "#fff"].map((fill, i) => (
        <g
          key={fill}
          transform={i ? "translate(357 35) rotate(5 155 90)" : "translate(61 39) rotate(-7 155 90)"}
        >
          <rect x="0" y="7" width="305" height="176" rx="18" fill="#3450b4" opacity=".14" />
          <rect width="305" height="176" rx="18" fill={i ? "#344aca" : fill} />
          <g fill={i ? "#fff" : "#28409e"}>
            <text x="23" y="39" fontSize="18" fontWeight="700">
              {i ? "B   /   我在做什么" : "A   /   我是谁"}
            </text>
            <text x="21" y="99" fontSize="28" fontWeight="700">
              {i ? "在做一本城市指南" : "独立设计师"}
            </text>
            <text x="23" y="139" fontSize="20">
              {i ? "想认识在地摄影师" : "视觉设计 · 独立出版"}
            </text>
            <path d="m258 20 4 14 13 5-13 4-4 14-5-14-13-4 13-5Z" fill={i ? "#dbfa82" : "#a7c2ff"} />
          </g>
        </g>
      ))}
    </svg>
  );
}

export function Coffee() {
  return (
    <svg viewBox="0 0 720 235" role="img" aria-label="咖啡包装稿，橙色日晒和蓝色水洗两版">
      <rect width="720" height="235" fill="#ede1c9" />
      <path d="M0 185H720V235H0Z" fill="#cfb998" />
      <path d="M0 0H213L105 235H0ZM305 0H365L257 235H197Z" fill="#fffbec" opacity=".6" />
      {["#f46934", "#3155aa"].map((c, i) => (
        <g key={c} transform={"translate(" + (190 + i * 190) + " 19)"}>
          <path d="M4 195l85 15 133-10-64-14Z" fill="#5f453b" opacity=".2" />
          <path d="M0 0h143v25l11 167H-8L0 25Z" fill={c} />
          <path d="M143 25l19 20 9 139-17 8Z" fill="#60493b" />
          <path d="M143 25l19 20 9 139-17 8Z" fill={c} opacity=".65" />
          <path d="M2 12h138M0 26h142" stroke="#452b26" opacity=".4" strokeWidth="3" />
          <g fill="#fff7dd">
            <text x="72" y="61" textAnchor="middle" fontWeight="800" fontFamily="Georgia" fontSize="28">
              MORNI
            </text>
            <circle cx="72" cy="104" r="28" />
            <path d="M45 108q14-18 27 0t27 0v27H45Z" fill={c} />
            <text x="72" y="158" textAnchor="middle" fontSize="21" fontWeight="650">
              {i ? "水 洗" : "日 晒"}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
}
