import { useId } from "react";

function Film({ paint }) {
  return (
    <g transform="rotate(-8 72 46)">
      <rect x="38" y="39" width="74" height="44" rx="7" fill="#c85429" opacity=".38" />
      <rect x="35" y="35" width="74" height="44" rx="7" fill="#31203f" />
      <rect x="35" y="32" width="74" height="44" rx="7" fill={paint} />
      {[false, true].map((open) => (
        <g key={String(open)} transform={open ? "rotate(-11 36 34) translate(0 -11)" : ""}>
          <rect x="35" y="31" width="74" height="11" rx="2.5" fill="#302640" />
          {[42, 61, 80, 99].map((x) => (
            <path
              key={x}
              d={open ? "M" + x + " 31h9l-8 11h-9z" : "M" + (x - 6) + " 31h9l8 11h-9z"}
              fill="#fff5df"
            />
          ))}
        </g>
      ))}
      <circle cx="40" cy="32" r="4" fill="#c26b4c" />
      <circle cx="40" cy="32" r="2" fill="#fff" />
      <circle cx="72" cy="59" r="13" fill="#ff6841" />
      <path d="M69 52L80 59 69 66Z" fill="white" stroke="white" strokeWidth="1.6" strokeLinejoin="round" />
    </g>
  );
}

function Cards({ paint }) {
  return (
    <g>
      <g transform="rotate(12 78 42)">
        <rect x="40" y="15" width="76" height="52" rx="8" fill="#6650b6" />
        <rect x="40" y="12" width="76" height="52" rx="8" fill={paint} />
        <path d="M49 19h39" stroke="#cabaff" strokeWidth="3" strokeLinecap="round" />
      </g>
      <g transform="rotate(-10 66 51)">
        <rect x="27" y="30" width="80" height="51" rx="9" fill="#6346ae" opacity=".3" />
        <rect x="26" y="26" width="80" height="51" rx="9" fill="#9983fa" />
        <rect x="26" y="23" width="80" height="51" rx="9" fill="#fffcff" />
        <circle cx="48" cy="49" r="16" fill="#e6dcff" />
        <circle cx="48" cy="45" r="6.7" fill={paint} />
        <path d="M36 59Q48 44 60 59Q48 71 36 59Z" fill={paint} />
        <path d="M71 41h23" stroke="#5540bc" strokeWidth="5" strokeLinecap="round" />
        <path d="M71 51h19m-19 7h13" stroke="#baa8fa" strokeWidth="3.8" strokeLinecap="round" />
      </g>
    </g>
  );
}

function Mic({ paint }) {
  return (
    <>
      {[7, 16, 28, 10, 21, 6, 9, 21, 8, 33, 16, 8].map((h, i) => (
        <rect
          key={i}
          x={i * 7 + 9 + (i > 5 ? 45 : 0)}
          y={46 - h / 2}
          width="4"
          height={h}
          rx="2"
          fill="#16ad96"
          opacity=".66"
        />
      ))}
      <g transform="rotate(10 72 46)" strokeLinecap="round">
        <path d="M72 62v13m-14 1h28M51 40v3a21 21 0 0042 0v-3" fill="none" stroke="#125568" strokeWidth="5" />
        <rect x="57" y="12" width="30" height="44" rx="15" fill="#106578" />
        <rect x="57" y="10" width="30" height="43" rx="15" fill={paint} />
        <path d="M59 24h7m-7 7h8m-8 7h7m19-14h-7m7 7h-8m8 7h-7" stroke="#168e8b" strokeWidth="3" />
        <circle cx="72" cy="45" r="3.4" fill="#ff7c51" />
      </g>
    </>
  );
}

function Window({ paint }) {
  return (
    <g transform="rotate(-5 72 46)">
      <rect x="28" y="20" width="94" height="64" rx="8" fill="#4986c3" opacity=".36" />
      <rect x="25" y="15" width="94" height="64" rx="8" fill="#317ac6" />
      <rect x="25" y="12" width="94" height="64" rx="8" fill="white" />
      {["#ff7e64", "#ffcc5d", "#65c8ac"].map((c, i) => (
        <circle key={c} cx={34 + i * 7} cy="19" r="2.4" fill={c} />
      ))}
      <rect x="29" y="26" width="86" height="46" rx="4" fill={paint} />
      <circle cx="86" cy="45" r="12.5" fill="#ffb458" />
      <path d="M29 49l15-9 6 4 13-10 26 20H29Z" fill="#609db2" />
      <path d="M29 51l13-3 12 4 16-6 14 8 19-12 12 3v10H29Z" fill="#179791" />
      <path d="M29 54h86v14q0 4-4 4H33q-4 0-4-4Z" fill="#45b7dd" />
      <path d="M29 46l24 10 10 2-34 5Zm86 5-21 8 21 4Z" fill="#105c77" />
      <path d="M78 56h16m-20 4h14m-7 4h12m-14 4h6" stroke="#fff1bc" strokeWidth="1.9" strokeLinecap="round" />
    </g>
  );
}

const art = {
  growth: [Film, "#ffe5a1", "#ff8a4c", "#84639e", "#322649"],
  an: [Cards, "#f2eaff", "#b7a1ff", "#b49aff", "#5132d6"],
  yu: [Mic, "#d7fff0", "#72dece", "#ffffff", "#7df5dc"],
  qiao: [Window, "#dbf4ff", "#72beff", "#66c1fc", "#ffe7a7"],
};
export function ContactArt({ id }) {
  const uid = useId();
  const [Figure, a, b, c, d] = art[id];
  return (
    <svg
      viewBox="0 0 144 92"
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        {[
          [a, b],
          [c, d],
        ].map(([start, end], i) => (
          <linearGradient key={i} id={uid + i} x2={i ? "15%" : "90%"} y2="100%">
            <stop stopColor={start} />
            <stop offset="1" stopColor={end} />
          </linearGradient>
        ))}
      </defs>
      <rect width="144" height="92" fill={"url(#" + uid + "0)"} />
      <circle cx="8" cy="5" r="44" fill="#fff" opacity=".17" />
      <circle cx="139" cy="100" r="39" fill="#fff" opacity=".16" />
      <path
        d="M19 13q1 7 8 8-7 1-8 8-1-7-8-8 7-1 8-8M124 57q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9"
        fill="#fff"
        opacity=".95"
      />
      <circle cx="125" cy="17" r="2.5" fill="white" />
      <Figure paint={"url(#" + uid + "1)"} />
    </svg>
  );
}
