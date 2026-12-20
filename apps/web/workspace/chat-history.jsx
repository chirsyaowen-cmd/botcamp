import { useLayoutEffect, useRef, useState } from "react";
export function useMessageFocus(target, length) {
  const [focus, setFocus] = useState(target === "latest" ? null : target);
  const ref = useRef(null);
  const end = useRef(null);
  useLayoutEffect(() => {
    if (focus != null && ref.current) ref.current.scrollIntoView({ block: "center" });
    else if (length) end.current?.scrollIntoView({ block: "nearest" });
  }, [focus, length]);
  return {
    at: (index) => (focus === String(index) ? { ref, "data-found": true } : {}),
    transcript: focus === "question" || focus === "answer",
    end,
    latest: () => setFocus(null),
    locate: (index) => {
      if (focus === String(index)) ref.current?.scrollIntoView({ block: "center" });
      else setFocus(String(index));
    },
    button: focus != null && (
      <button type="button" className="latest-message" onClick={() => setFocus(null)}>
        回到最新 ↓
      </button>
    ),
  };
}
