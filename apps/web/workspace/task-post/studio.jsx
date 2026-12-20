export function FilmBoard() {
  const ink = "#27231f",
    paper = "#fff3d1",
    yellow = "#ffd448";
  return (
    <svg
      viewBox="0 0 720 240"
      width="100%"
      style={{ display: "block" }}
      role="img"
      aria-label="三镜头分镜稿，从想到主意、输入手机到做出网页原型"
    >
      <defs>
        <pattern id="bc-film-holes" width="30" height="16" patternUnits="userSpaceOnUse">
          <rect x="7" y="2" width="16" height="12" fill={yellow} rx="2" />
        </pattern>
        <pattern
          id="bc-film-lines"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(33)"
        >
          <path stroke={ink} strokeWidth="2" d="M1 0V6" />
        </pattern>
      </defs>
      <rect width="720" height="240" fill={ink} />
      {[8, 216].map((y) => (
        <rect key={y} y={y} width="720" height="16" fill="url(#bc-film-holes)" />
      ))}
      {[0, 1, 2].map((i) => (
        <g key={i} transform={"translate(" + (10 + i * 236) + " 31)"}>
          <rect width="228" height="178" rx="5" fill={i === 1 ? yellow : paper} />
          <path d="M0 0H44L38 30H0Z" fill={ink} />
          <text x="5" y="22" fontFamily="monospace" fontSize="21" fontWeight="bold" fill={yellow}>
            0{i + 1}
          </text>
        </g>
      ))}
      <g stroke={ink} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill={paper}>
        <path d="M33 207Q37 175 69 171L83 154L112 155L114 171Q140 177 148 207" fill={yellow} />
        <path d="M76 166Q96 189 116 167L110 143H84Z" />
        <path d="M67 123Q48 85 94 77Q130 75 129 115L137 125L128 129Q126 167 97 161Q71 157 67 123Z" />
        <path
          d="M70 144Q49 143 52 118Q33 96 62 92Q51 66 79 75Q83 50 104 72Q134 57 139 78Q142 103 92 99L83 121L78 140Z"
          fill={ink}
        />
        <path
          d="M84 125Q72 112 67 123Q64 137 82 140M100 115l2 7m16-10 2 7m-8 21q7 1 9-5M94 108l7-4M116 103l7 1M58 192l5 15"
          fill="none"
        />
        <path d="M137 207Q139 181 148 165L144 145Q147 139 152 144L161 157L171 140Q178 136 177 145L171 160Q185 157 180 174L166 191L165 207Z" />
        <g transform="translate(182 89) rotate(15)">
          <path d="M-11 24C-10 11-28 11-24-10C-17-41 23-33 24-7Q25 5 12 16L10 24Z" fill={yellow} />
          <path
            d="M-9 30H8M-5 36H4M0 23V7L-7-1M0 7L6-2M-38-6H-32M-30-32L-25-26M0-43V-37M33-31L27-25M33-3H40"
            fill="none"
          />
        </g>
        <path d="M260 99l24 10m-22 4 20 4m-12 44 31-10m106-78 31-15m-26 25 29-8" fill="none" />
        <g transform="translate(347 119) rotate(-12)">
          <rect x="-48" y="-75" width="96" height="153" rx="15" fill={ink} />
          <rect x="-43" y="-71" width="86" height="141" rx="12" />
          <path d="M-12-64H12M-15 63H15" />
          <rect x="-35" y="-47" width="69" height="45" rx="7" fill={yellow} />
          <path d="M-25-32H23M-25-21H4M13-25v9" />
          {[12, 27, 42].map((y) => (
            <path key={y} d={"M-30 " + y + "h60"} strokeWidth="7" strokeDasharray="4 10" />
          ))}
        </g>
        <path d="M451 210L439 166Q434 154 415 151L378 126Q368 123 369 133L391 156L363 159Q358 162 362 170L358 180L374 198L405 210Z" />
        <path d="M362 170l21 1m-24 10 20 2m-8 11 11-1" fill="none" />
        <path d="M404 207L447 188L462 207" fill="url(#bc-film-lines)" />
        <g transform="translate(512 72) rotate(-3)">
          <rect x="6" y="7" width="166" height="111" rx="6" fill={ink} />
          <rect width="166" height="111" rx="6" />
          <path d="M0 19H166M10 10H35" strokeDasharray="1 0" />
          <path d="M8 10h26" stroke={paper} strokeWidth="6" />
          <path d="M10 10h25" strokeWidth="5" strokeDasharray="1 9" />
          <path d="M17 42H75M17 52H64" strokeWidth="5" />
          <path d="M17 66H69M17 73H57" strokeWidth="2" />
          <rect x="17" y="84" width="41" height="12" rx="6" fill={yellow} />
          <rect x="91" y="33" width="61" height="62" rx="4" fill={yellow} />
          <circle cx="133" cy="49" r="7" />
          <path d="M92 78l18-25 17 24 11-10 14 17v11H92Z" fill="url(#bc-film-lines)" />
          <path d="M121 78l6 43 10-12 12 16 9-7-13-16 17-4Z" />
        </g>
        <path d="M685 51l9-12m-4 22 13-6M500 159l-7 3m10 7-5 7M589 51l6-14" fill="none" />
      </g>
    </svg>
  );
}

export function WaveCover() {
  return (
    <svg
      viewBox="0 0 720 240"
      width="100%"
      style={{ display: "block" }}
      role="img"
      aria-label="深夜开发室，独立开发者对谈的播客封面"
    >
      <defs>
        <linearGradient id="bc-wave-sky" x2="1" y2=".5">
          <stop stopColor="#111933" />
          <stop offset="1" stopColor="#23205e" />
        </linearGradient>
        <linearGradient id="bc-wave-mic" x2=".9" y2=".3">
          <stop stopColor="#fff9e9" />
          <stop offset=".6" stopColor="#ffc882" />
          <stop offset="1" stopColor="#ff855d" />
        </linearGradient>
      </defs>
      <rect width="720" height="240" fill="url(#bc-wave-sky)" />
      <g stroke="#7772eb" fill="none" opacity=".4">
        {[75, 98, 121, 144, 167].map((r) => (
          <circle key={r} cx="555" cy="119" r={r} />
        ))}
      </g>
      <circle cx="555" cy="119" r="93" fill="#5756ed" />
      <g fontFamily="Arial, PingFang SC, sans-serif" fontWeight="800">
        <text x="39" y="60" fill="#77eadc" fontSize="18" letterSpacing="3">
          AFTER HOURS / EP. 07
        </text>
        <text x="34" y="144" fontSize="69" letterSpacing="1" fill="#fff8e8">
          深夜开发室
        </text>
        <text x="38" y="195" fontSize="24" letterSpacing="4" fill="#dedbff">
          独立开发者对谈
        </text>
      </g>
      <g strokeLinecap="round">
        {Array.from({ length: 44 }, (_, i) => {
          const h = 3 + Math.abs(Math.sin(i * 1.6) * Math.cos(i * 0.35)) * 32;
          return (
            <path
              key={i}
              d={"M" + (399 + i * 7.6) + " " + (122 - h) + "v" + 2 * h}
              stroke={i < 19 ? "#72fbe0" : "#ff955c"}
              strokeWidth="4.2"
            />
          );
        })}
      </g>
      <g transform="translate(553 110) rotate(17)" fill="none" strokeLinecap="round">
        <path d="M-48 0V9A48 48 0 0 0 48 9V0M0 57V81M-25 82H25" stroke="#131833" strokeWidth="17" />
        <path d="M-48 0V9A48 48 0 0 0 48 9V0M0 57V81M-25 82H25" stroke="#fff7e1" strokeWidth="9" />
        <rect
          x="-34"
          y="-65"
          width="68"
          height="108"
          rx="34"
          fill="url(#bc-wave-mic)"
          stroke="#131833"
          strokeWidth="5"
        />
        <path
          d="M-27-33h20m-20 11h20M-27-11h20m-20 11h20M27-33H8m19 11H8m19 11H8M27 0H8"
          stroke="#24203c"
          strokeWidth="5"
        />
        <circle cy="23" r="5" fill="#ff6447" stroke="#24203c" strokeWidth="3" />
      </g>
      <path d="M664 24q-10 31 21 35a22 22 0 1 1-21-35" fill="#ffe69b" />
      <path
        d="M449 33q0 16 16 16-16 0-16 16 0-16-16-16 16 0 16-16M645 169q0 18 18 18-18 0-18 18 0-18-18-18 18 0 18-18"
        fill="#80f8d9"
      />
    </svg>
  );
}
