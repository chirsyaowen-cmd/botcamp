import { useId } from "react";

export const faceNames = ["小机器人", "橘猫", "小芽", "星球"];
const palettes = [
  ["#e0f6ff", "#76adff", "#ffffff", "#f3faff", "#95b9fa"],
  ["#ffedbb", "#ffbc86", "#ffc451", "#ff9d33", "#dc5820"],
  ["#fffcca", "#99e6af", "#ddffad", "#91e261", "#36aa70"],
  ["#5346a4", "#211c58", "#ffd3fa", "#ba84ef", "#7248da"],
];

export function AgentFace({ index = 0 }) {
  const key = useId().replace(/:/g, "");
  const paint = (id) => "url(#" + key + id + ")";
  const [sky, base, high, mid, low] = palettes[index] || palettes[0];
  return (
    <svg
      viewBox="0 0 64 64"
      width="100%"
      height="100%"
      aria-hidden="true"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <linearGradient id={key + "bg"} x2=".6" y2="1">
          <stop stopColor={sky} />
          <stop offset="1" stopColor={base} />
        </linearGradient>
        <radialGradient id={key + "head"} cx=".37" cy=".21" r=".84">
          <stop stopColor={high} />
          <stop offset=".6" stopColor={mid} />
          <stop offset="1" stopColor={low} />
        </radialGradient>
        <linearGradient id={key + "visor"} x2=".3" y2="1">
          <stop stopColor="#214188" />
          <stop offset=".55" stopColor="#0f1f50" />
          <stop offset="1" stopColor="#173378" />
        </linearGradient>
        <linearGradient id={key + "ear"} x2=".5" y2="1">
          <stop stopColor="#5dccff" />
          <stop offset=".6" stopColor="#2273ff" />
          <stop offset="1" stopColor="#263ace" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" fill={paint("bg")} />
      {index === 0 ? (
        <g transform="rotate(-7 32 34)">
          <path d="M18 66Q18 49 32 49T46 66" fill={paint("head")} />
          <path d="M9 34C6 0 58 0 55 34" stroke="#294cbb" strokeWidth="5" fill="none" />
          <path d="M10 31C9 1 55 1 54 31" stroke="#548fff" strokeWidth="3" fill="none" />
          <rect x="9" y="13" width="46" height="42" rx="19" fill={paint("head")} />
          {[3, 50].map((x) => (
            <g key={x}>
              <rect x={x} y="27" width="11" height="20" rx="5.5" fill={paint("ear")} />
              <path d={"M" + (x + 3) + " 33v6"} stroke="#aae6ff" strokeWidth="2" />
            </g>
          ))}
          <rect
            x="13"
            y="23"
            width="38"
            height="25"
            rx="12"
            fill={paint("visor")}
            stroke="#c8deff"
            strokeWidth="1.6"
          />
          <path d="M18 32Q19 24 39 26Q31 27 18 32" fill="#7cbdff" opacity=".44" />
          {[24.5, 39.5].map((x) => (
            <g key={x}>
              <rect x={x - 4} y="29" width="8" height="13" rx="4" fill="#18e8ff" opacity=".15" />
              <rect x={x - 2.4} y="30.4" width="4.8" height="10.2" rx="2.4" fill="#52fff0" />
              <circle cx={x} cy="33" r="1.6" fill="#cbffff" />
            </g>
          ))}
          <path d="M29 41q3 3.4 6 0" stroke="#acfaff" strokeWidth="1.8" fill="none" />
          <path d="M54 44q0 9-10 9" stroke="#264dbd" strokeWidth="2.4" fill="none" />
          <rect x="38" y="50" width="9" height="5" rx="2.5" fill="#233e98" />
        </g>
      ) : index === 1 ? (
        <g>
          <path
            d="M10 32 9 12Q9 6 15 10L26 18H38L50 10Q55 7 55 13L54 32C68 68-4 68 10 32"
            fill={paint("head")}
          />
          <path d="M14 27 13 15 22 21M50 27 51 15 42 21" fill="#ffcdad" />
          <path d="m25 18 2 7 2-7m1 0 2 11 2-11m1 0 2 7 2-7" fill="#d85c26" />
          <ellipse cx="32" cy="46" rx="20" ry="11" fill="#fff6d9" />
          <path
            d="M19 36q3-6 6 0m14 0q3-6 6 0M32 43q-3 6-7 2m7-2q3 6 7 2"
            fill="none"
            stroke="#532832"
            strokeWidth="2.7"
          />
          <path d="M29 41h6l-3 3Z" stroke="#9b4538" fill="#9b4538" />
          <path d="m4 39 10 2M5 47l10-2m45-6-10 2m9 6-10-2" stroke="#854925" strokeWidth="1.7" />
        </g>
      ) : index === 2 ? (
        <g>
          <path d="M32 26Q28 4 53 5Q53 23 32 19Q10 21 12 8Q30 6 32 19" fill="#24a666" />
          <path d="M32 24Q32 15 45 10" stroke="#157b55" strokeWidth="2.5" fill="none" />
          <path d="M9 43Q10 22 32 21Q54 22 55 43C55 66 9 66 9 43" fill={paint("head")} />
          <path d="M16 34q3-6 12-7" stroke="#edffbd" strokeWidth="3" fill="none" />
          <path d="M23 38v5m18-5v5m-12 2q3 4 6 0" stroke="#164c45" strokeWidth="3" fill="none" />
          <path d="M16 45h3m26 0h3" stroke="#ff9578" strokeWidth="4" />
        </g>
      ) : (
        <g transform="rotate(-17 32 32)">
          <circle cx="32" cy="32" r="20" fill={paint("head")} />
          <path d="M13 29C-10 29 1 43 32 43S74 29 51 29" stroke="#ffd0a8" strokeWidth="4" fill="none" />
          <path d="M24 26v5m16-5v5m-11 2q3 4 6 0" stroke="#362061" strokeWidth="3.4" fill="none" />
          <path d="m49 9 2-6 2 6 5 2-5 2-2 6-2-6-5-2Zm-39 33 1 4 4 1-4 1-1 4-1-4-4-1 4-1Z" fill="#fff2ab" />
        </g>
      )}
    </svg>
  );
}
