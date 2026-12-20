export function Excerpt({ value, keyword }) {
  const i = value.toLowerCase().indexOf(keyword);
  if (i < 0) return value;
  const start = i > 26 ? i - 12 : 0;
  const end = i + keyword.length;
  return (
    <>
      {start > 0 ? "…" : ""}
      {value.slice(start, i)}
      <mark>{value.slice(i, end)}</mark>
      {value.slice(end)}
    </>
  );
}
