// Markers identify a preview only. The serving account is checked again on preview and add.
export function SpecialistEntry({ id, close }) {
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  return (
    <button
      type="button"
      className="sp-share-open"
      onClick={() => {
        close?.();
        window.dispatchEvent(new CustomEvent("specialist-preview", { detail: id }));
      }}
    >
      预览专属助手 ›
    </button>
  );
}

export function SpecialistText({ text }) {
  const marker = typeof text === "string" && /(?:^|\s)#specialist\/([a-f0-9]{32})$/.exec(text);
  return marker ? (
    <>
      {text.slice(0, marker.index)}
      <SpecialistEntry id={marker[1]} />
    </>
  ) : (
    text
  );
}
