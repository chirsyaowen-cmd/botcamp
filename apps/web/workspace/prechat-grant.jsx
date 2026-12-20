const topics = [
  ["schedule", "档期与交期", "例如，周六需要初稿"],
  ["budget", "预算与报价", "例如，预算 2000 元"],
  ["scope", "工作范围", "例如，剪一条短片，含字幕"],
];

export function initialGrant(item = {}) {
  const grant = item.prechat;
  return {
    autonomy: grant ? item.autonomy : "none",
    topics: grant?.topics || [],
    facts: grant?.facts || {},
    alternatives: grant?.alternatives?.join("\n") || "",
  };
}

// Never include values from a topic the owner deselected, even if the draft is still open.
export function grantPayload({ autonomy, topics, facts, alternatives }) {
  if (autonomy === "none") return { autonomy };
  const prechat = { topics, facts: {} };
  for (const key of topics) {
    const value = facts[key]?.trim();
    if (value) prechat.facts[key] = value;
  }
  if (autonomy === "propose" && topics.includes("scope") && alternatives.trim())
    prechat.alternatives = alternatives
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  return { autonomy, prechat };
}

export function grantError(draft, summary) {
  const { prechat } = grantPayload(draft);
  if (!prechat) return "";
  if (!prechat.topics.length) return "请选择至少一个允许 Agent 询问的话题。";
  const alternatives = prechat.alternatives || [];
  if (alternatives.length > 3 || alternatives.some((s) => s.length > 100))
    return "最多填写 3 条备选，每条不超过 100 字。";
  const money =
    /[¥￥$€£]\s*\d|\d[\d,.]*\s*(?:元|块|万|千|人民币|美元)|(?:预算|报价|费用|价格|价钱|酬劳|成本)\D{0,5}\d/;
  if (
    !prechat.topics.includes("budget") &&
    [summary, ...Object.values(prechat.facts), ...alternatives].some((s) => money.test(s.normalize("NFKC")))
  )
    return "未授权谈预算。请从匹配信息和对外内容中移除金额。";
  return "";
}

export function GrantFields({ draft, onChange, disabled, error, introducing = false }) {
  const { autonomy, topics: allowed, facts, alternatives } = draft;
  return (
    <fieldset className="prechat-grant" disabled={disabled}>
      <label>
        本条意图的 Agent 权限
        <select
          name="autonomy"
          value={autonomy}
          onChange={(e) => onChange({ ...draft, autonomy: e.target.value })}
        >
          <option value="none">
            {introducing ? "介绍时交换公开摘要，之后仅回复提问" : "仅回复对方提问，不主动联系"}
          </option>
          <option value="clarify">主动预聊，只核实条件</option>
          <option value="propose">主动预聊并拟定方案</option>
        </select>
      </label>
      {autonomy !== "none" && (
        <>
          <p>双方都授权后，主 Agent 才会主动预聊。勾选可问的话题，只填写允许对方看到的内容，留空只问不说。</p>
          {topics.map(([key, name, example]) => (
            <div key={key}>
              <label>
                <input
                  type="checkbox"
                  name={"topic-" + key}
                  checked={allowed.includes(key)}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      topics: e.target.checked ? [...allowed, key] : allowed.filter((t) => t !== key),
                    })
                  }
                />
                {name}
              </label>
              {allowed.includes(key) && (
                <input
                  name={"fact-" + key}
                  aria-label={"可披露的" + name}
                  value={facts[key] || ""}
                  maxLength={100}
                  placeholder={example}
                  onChange={(e) => onChange({ ...draft, facts: { ...facts, [key]: e.target.value } })}
                />
              )}
            </div>
          ))}
          {autonomy === "propose" && allowed.includes("scope") && (
            <label>
              允许提出的备选范围（可选）
              <textarea
                name="alternatives"
                value={alternatives}
                rows={2}
                placeholder="每行一条，最多 3 条。例如，字幕另谈"
                onChange={(e) => onChange({ ...draft, alternatives: e.target.value })}
              />
            </label>
          )}
          <p>最终由双方本人决定。不会代你承诺、付款或发帖。建群需单独同意，可随时在「我的意图」撤销授权。</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
