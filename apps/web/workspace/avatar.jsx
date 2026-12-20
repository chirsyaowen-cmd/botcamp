const people = [
  null,
  { sky: "#ffcbb5", shirt: "#ff664c", hair: "#422838", style: "bob", accessory: "pin", tilt: 6 },
  { sky: "#bcdffe", shirt: "#3b66cd", hair: "#182846", style: "wave", accessory: "glasses", tilt: -5 },
  {
    sky: "#c9efe0",
    shirt: "#138a72",
    hair: "#2e2435",
    style: "bun",
    accessory: "hoops",
    tilt: -8,
    smile: true,
  },
  { sky: "#ffe08d", shirt: "#f67732", hair: "#36283b", style: "crop", accessory: "cap", tilt: 3 },
  {
    sky: "#ded2ff",
    shirt: "#7650bf",
    hair: "#302240",
    style: "long",
    accessory: "glasses",
    tilt: 6,
    smile: true,
  },
  { sky: "#93e1e8", shirt: "#155770", hair: "#192545", style: "curly", accessory: "phones", tilt: -4 },
  { sky: "#ffd4e5", shirt: "#d24774", hair: "#672b30", style: "long", accessory: "pin", tilt: -6 },
  {
    sky: "#ffd5a7",
    shirt: "#903a39",
    hair: "#372335",
    style: "crop",
    accessory: "glasses",
    tilt: 7,
    smile: true,
  },
  {
    sky: "#a8d8f8",
    shirt: "#f3fbff",
    hair: "#1e2751",
    style: "bob",
    accessory: "hoops",
    tilt: -5,
    smile: true,
  },
  { sky: "#a1e9d1", shirt: "#136272", hair: "#1a3746", style: "crop", accessory: "cap", tilt: -6, smile: true },
  {
    sky: "#d5b5ff",
    shirt: "#3a385c",
    hair: "#332449",
    style: "curly",
    accessory: "phones",
    tilt: 6,
    smile: true,
  },
  { sky: "#fce3a8", shirt: "#638759", hair: "#603f25", style: "bun", accessory: "pin", tilt: 6 },
  {
    sky: "#ffe6a2",
    shirt: "#222b49",
    hair: "#222132",
    style: "wave",
    accessory: "glasses",
    tilt: 7,
    smile: true,
  },
  { sky: "#c4e3ff", shirt: "#6474d6", hair: "#4d3026", style: "long", accessory: "hoops", tilt: -7 },
  {
    sky: "#d7ecc3",
    shirt: "#f98c50",
    hair: "#5d3a2d",
    style: "bob",
    accessory: "glasses",
    tilt: 6,
    smile: true,
  },
  { sky: "#f8bdb1", shirt: "#3964ce", hair: "#2e3149", style: "bun", accessory: "pin", tilt: -5, smile: true },
  { sky: "#ffb3cc", shirt: "#645aec", hair: "#262357", style: "curly", accessory: "glasses", tilt: -4 },
  {
    sky: "#eacbff",
    shirt: "#b64975",
    hair: "#522c40",
    style: "long",
    accessory: "phones",
    tilt: 7,
    smile: true,
  },
  { sky: "#c2e9d8", shirt: "#548e37", hair: "#472d40", style: "wave", accessory: "pin", tilt: 1 },
  { sky: "#b1ceff", shirt: "#385b7a", hair: "#2c354a", style: "crop", accessory: "glasses", tilt: -4 },
  { sky: "#ffd591", shirt: "#ff6354", hair: "#312538", style: "bob", accessory: "phones", tilt: -4 },
  {
    sky: "#b2d8ff",
    shirt: "#255cea",
    hair: "#222b44",
    style: "wave",
    accessory: "glasses",
    tilt: 4,
    smile: true,
  },
];

const fringe = {
  bob: "M13 32C9 21 17 8 32 8S54 20 51 33L46 39L44 24H34L31 17L30 24L19 25L17 39Z",
  wave: "M14 31Q7 20 16 14L13 10Q20 13 28 8Q40 3 46 14Q56 15 50 31L46 34L43 21Q36 26 25 23L30 19Q24 23 19 22L17 34Z",
  bun: "M15 33Q4 12 29 11Q55 8 49 32L46 35L44 25Q36 24 29 17Q26 23 19 24L17 34Z",
  crop: "M14 31Q9 11 31 10Q54 10 50 32L46 33L44 23L38 22L35 19L34 22L19 23L17 33Z",
  long: "M12 30Q9 9 31 8Q53 5 52 33L47 40L44 28Q35 25 32 16Q29 24 19 28L17 39Z",
  curly:
    "M14 33Q6 29 11 22Q7 14 17 13Q17 5 26 8Q32 1 38 8Q48 5 48 15Q57 16 52 24Q55 31 48 33L45 24Q40 27 36 21Q29 27 25 21Q21 25 18 25L16 34Z",
};

export function Avatar({ id }) {
  const person = people[id];
  const props = { width: "100%", height: "100%", viewBox: "0 0 64 64", "aria-hidden": true };
  if (!person)
    return (
      <svg {...props}>
        <path fill="#8acfff" d="M0 0H64V64H0Z" />
        <circle cx="42" cy="22" r="11" fill="#fff2b8" />
        <path fill="#fff" d="M5 18Q6 14 10 14Q15 6 20 14Q24 14 26 18Z" />
        <path fill="#5591f9" d="M0 43L23 18L40 37L53 25L64 36V64H0Z" />
        <path fill="#f0faff" d="M12 30L23 18L34 30L26 27L24 30L21 26Z" />
        <path fill="#205ee1" d="M0 35L23 46L44 36L64 43V64H0Z" />
        <path fill="#113eaa" d="M0 43L33 54L64 40V64H0Z" />
        <path fill="#8adfff" d="M31 46Q48 48 30 56Q25 60 44 64H18Q14 58 26 54Q45 48 31 46" />
      </svg>
    );

  const { sky, shirt, hair, style, accessory, tilt, smile } = person;
  const skin = ["crop", "bun", "curly"].includes(style) ? "#f5b389" : "#ffd0aa";
  return (
    <svg {...props} strokeLinecap="round" strokeLinejoin="round">
      <path fill={sky} d="M0 0H64V64H0Z" />
      <g fill={hair}>
        {style === "long" && <path d="M10 58Q5 54 10 36Q8 10 30 9Q55 5 54 34Q54 47 59 52Q50 63 10 58" />}
        {style === "bob" && <path d="M8 44Q12 36 12 24Q17 8 33 9Q54 11 52 30L56 44Q38 52 8 44" />}
        {style === "bun" && <circle cx="27" cy="10" r="9" />}
      </g>
      <path fill={shirt} d="M5 65Q8 48 32 48Q56 48 59 65Z" />
      <path fill={skin} d="M26 39H38L39 49Q32 60 25 49Z" />
      <path fill="#ce6a5d" opacity=".44" d="M26 43H38V48Q33 51 26 50Z" />
      <path d="M23 49Q32 63 41 49" stroke="white" strokeWidth="2" fill="none" />
      <g transform={"rotate(" + tilt + " 32 30)"}>
        <g fill={skin}>
          <circle cx="16" cy="34" r="4.4" />
          <circle cx="48" cy="34" r="4.4" />
          <path d="M16 28Q16 12 32 12T48 28L47 36C46 50 18 51 17 36Z" />
        </g>
        <path fill={hair} d={fringe[style]} />
        <g fill="#f78a7e" opacity=".72">
          <ellipse cx="22" cy="36" rx="3.3" ry="1.8" />
          <ellipse cx="42" cy="36" rx="3.3" ry="1.8" />
        </g>
        {smile ? (
          <path stroke={hair} strokeWidth="2" fill="none" d="M23 32Q25 28 27 32M37 32Q39 28 41 32" />
        ) : (
          <g fill={hair}>
            <ellipse cx="25" cy="31.5" rx="1.6" ry="2.4" />
            <ellipse cx="39" cy="31.5" rx="1.6" ry="2.4" />
          </g>
        )}
        <path d="M32 33L31 35H33" stroke="#d18465" strokeWidth="1.3" fill="none" />
        <path d="M28 38Q32 42 36 38" stroke="#762e39" fill={smile ? "#fff" : "none"} strokeWidth="1.6" />
        {accessory === "glasses" && (
          <g stroke={hair} strokeWidth="1.6" fill="none">
            <circle cx="24.5" cy="31" r="6" />
            <circle cx="39.5" cy="31" r="6" />
            <path d="M30.5 31H33.5M18 30L15 29M46 30L49 29" />
          </g>
        )}
        {accessory === "cap" && (
          <>
            <path fill="#ee5827" d="M13 22Q12 5 30 5Q48 3 51 22Z" />
            <path fill="#ac3824" d="M12 20Q34 16 51 21L56 23Q55 26 32 23L13 24Z" />
            <path stroke="white" strokeWidth="2.5" fill="none" d="M29 15L32 10L35 15" />
          </>
        )}
        {accessory === "pin" && <path stroke="#ffe17a" strokeWidth="3" d="M44 16L49 22" />}
        {accessory === "hoops" && (
          <g fill="none" stroke="#ffdb62" strokeWidth="2.4">
            <ellipse cx="15" cy="41" rx="2.5" ry="4" />
            <ellipse cx="49" cy="41" rx="2.5" ry="4" />
          </g>
        )}
        {accessory === "phones" && (
          <g fill="#f8faff">
            <path d="M11 32C6 1 58 1 53 32" fill="none" stroke="#f8faff" strokeWidth="3" />
            <rect x="8" y="27" width="9" height="15" rx="4" />
            <rect x="47" y="27" width="9" height="15" rx="4" />
          </g>
        )}
      </g>
    </svg>
  );
}
