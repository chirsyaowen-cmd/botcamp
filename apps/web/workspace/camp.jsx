function Pine({ x, y, scale = 1 }) {
  return (
    <path
      transform={"translate(" + x + " " + y + ") scale(" + scale + ")"}
      d="M-1 0v-7h-10l7-12h-5l6-11h-4l7-14 7 14h-4l6 11H4l7 12H1v7Z"
    />
  );
}

export function Camp() {
  return (
    <svg className="camp" viewBox="0 0 248 206" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="mist" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#ecf5ff" />
          <stop offset="1" stopColor="#d0e3ff" />
        </linearGradient>
        <linearGradient id="snow" x1="0" y1="0" x2="1" y2=".3">
          <stop stopColor="#d5e5ff" />
          <stop offset="1" stopColor="#b8d2ff" />
        </linearGradient>
      </defs>
      <circle cx="180" cy="54" r="19" fill="#ffe8b8" />
      <path fill="url(#mist)" d="M0 84 44 56 88 103 148 58 175 82 218 43 248 70V206H0Z" />
      <path fill="#fafdff" d="m196 63 22-20 19 17-16-6-5 8-4-6Z" />
      <path fill="#e0edff" d="m0 73 34 20 54-53 68 75 52-41 40 23v109H0Z" />
      <path fill="#f7fbff" d="m61 67 27-27 35 39-22-14-6 7-11-15-6 10-3-4Z" />
      <path fill="url(#snow)" d="M0 82q54 0 103 35 75 14 145-23v112H0Z" />
      <g fill="#bcd6ff">
        <Pine x={234} y={119} scale={1.45} />
        <Pine x={218} y={121} scale={0.88} />
        <Pine x={116} y={129} scale={0.65} />
      </g>
      <path fill="#a9c7fc" d="M0 161Q142 95 248 113v93H0Z" />
      <path fill="#93b6f5" d="M0 106Q88 113 248 192v14H0Z" />
      <g fill="#83aaf0">
        <Pine x={10} y={136} scale={1.3} />
        <Pine x={37} y={135} scale={1.88} />
        <Pine x={58} y={134} scale={1.15} />
      </g>
      <path fill="#d9e9ff" d="M0 146Q141 108 248 158V206H0Z" />
      <path fill="#abcaff" d="M74 161q33-12 120-7l22 9q-44-6-121 4Z" />
      <path fill="#345fc2" d="m79 160 32-52 36 52Z" />
      <path fill="#6695f7" d="m111 108 49 5 32 43-45 4Z" />
      <path fill="#427af3" d="m111 108 34 42q27 5 47 6l-45 4Z" />
      <path fill="#ffcf7e" d="m91 160 21-37 21 37Z" />
      <path fill="#ffd994" d="m91 160 21-37 4 37Z" />
      <path
        d="m110 104 37 56m-33-56-36 56m87-46 36 46m-43-50 36 49"
        stroke="#396ed8"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path d="M54 206q57-24 54-46h10q7 27 74 46" fill="#f6faff" />
      <g fill="#6896e8">
        <Pine x={224} y={181} scale={1.65} />
        <Pine x={202} y={185} scale={1.08} />
      </g>
      <path d="M0 164q50 12 111 42H0Zm248-11-80 53h80Z" fill="#8bb5f6" />
      <path d="M0 188q70-7 138 18H0Zm248-12q-61 4-112 30h112Z" fill="#729ee9" />
      <path
        d="M108 26q5-2 8 2 2-5 8-5m5 14q3-2 6 1 2-4 6-4"
        stroke="#98b9ef"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
