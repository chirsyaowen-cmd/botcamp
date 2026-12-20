import { useState } from "react";
import {
  localClock,
  hhmm,
  timingInstant,
  parseClockMinute,
} from "../../../packages/contracts/src/agent-timing.ts";

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const day = 86400000;
function stamp(ms, zone) {
  if (!Number.isFinite(ms)) return "";
  const { day, minute } = localClock(ms, zone);
  return day + "T" + hhmm(minute);
}

export function suggestTime(text = "", zone = localZone) {
  if (/长期|持续寻找|不限期/.test(text)) return { long_term: true };
  const now = Date.now();
  const today = Date.parse(localClock(now, zone).day);
  const relative = /今天|明天|后天/.exec(text);
  const when = /(下)?(?:周|星期)([日一二三四五六天])/.exec(text);
  const date = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  let deadline;
  if (when || date || relative) {
    const weekday = new Date(today).getUTCDay();
    const target = when && "日一二三四五六天".indexOf(when[2]) % 7;
    const distance = when?.[1] ? 7 + (target || 7) - (weekday || 7) : (target - weekday + 7) % 7;
    const event = date
      ? Date.parse(date[0])
      : today + (relative ? ["今天", "明天", "后天"].indexOf(relative[0]) : distance) * day;
    // Reserve the previous evening for preparation when possible.
    if (Number.isFinite(event))
      deadline = timingInstant(new Date(event - day).toISOString().slice(0, 10), 1200, zone);
    if (!Number.isFinite(deadline)) return { long_term: false };
    if (deadline <= now) {
      const minute = parseClockMinute(text.replace(/\s+/g, ""));
      const starts = timingInstant(new Date(event).toISOString().slice(0, 10), minute ?? 0, zone);
      if (!(starts > now)) return { long_term: false };
      deadline = now + (starts - now) / 2;
    }
  }
  return { long_term: false, expires_at: Math.floor((deadline || now + 30 * day) / 60000) * 60000 };
}
export function timeLabel(item, zone = localZone) {
  if (item.long_term || item.longTerm) return "长期寻找";
  const s = stamp(item.expires_at ?? item.expiresAt, zone);
  return s ? "寻找截止 · " + s.replace("T", " ") + " (" + zone + ")" : "";
}
export function timeError(value) {
  return !value.long_term && !(value.expires_at > Date.now()) ? "请选一个有效的未来时间。" : "";
}
export function SearchTime({ value, onChange, disabled, zone = localZone, extend = false }) {
  const [last, save] = useState(value.expires_at);
  const update = (raw) => {
    const [date, t] = raw.split("T");
    const ms = t ? timingInstant(date, Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)), zone) : undefined;
    save(ms);
    onChange({ long_term: false, expires_at: ms });
  };
  return (
    <fieldset className="search-time" disabled={disabled}>
      <legend>寻找期限</legend>
      {!extend && (
        <label>
          <input
            type="checkbox"
            checked={!!value.long_term}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? { long_term: true }
                  : { long_term: false, expires_at: last || suggestTime("", zone).expires_at },
              )
            }
          />
          长期寻找
        </label>
      )}
      {value.long_term ? (
        <small>没回复时继续留意。预聊、建群和资料授权各自到期。</small>
      ) : (
        <label>
          寻找截止 · {zone}
          <input
            type="datetime-local"
            aria-label="寻找截止"
            required
            value={stamp(value.expires_at, zone)}
            onChange={(e) => update(e.target.value)}
          />
        </label>
      )}
      {timeError(value) && <small role="alert">{timeError(value)}</small>}
    </fieldset>
  );
}

export function SearchPrompt({ link, act, zone = localZone }) {
  const [edit, setEdit] = useState(false);
  const [value, change] = useState({ expires_at: link.expires_at });
  const [busy, wait] = useState(false);
  const [done, finish] = useState("");
  const [error, warn] = useState("");
  async function run(op) {
    if (busy) return;
    wait(true);
    try {
      const result = await act(link, op, value);
      finish(
        result?.notice ||
          {
            keep: "会按原定时间停止。",
            continue: "继续按原计划寻找。",
            time: "已延长寻找时间。",
            stop: "已停止寻找。",
            found: "已确认找到。",
          }[op],
      );
    } catch (e) {
      warn(e.message);
    } finally {
      wait(false);
    }
  }
  if (done) return <p role="status">{done}</p>;
  const deadline = link.search === "deadline";
  const settled = link.search === "settled";
  return (
    <section className="match-suggestion intent-form" aria-label="寻找提醒">
      <strong>{link.label}</strong>
      {link.expires_at && <small>{timeLabel(link, zone)}</small>}
      {settled && <p>确认选择{link.alias}后，主 Agent 会向其他仍获授权的预聊对象各发一次结束消息。</p>}
      {edit && <SearchTime extend zone={zone} value={value} onChange={change} disabled={busy} />}
      {error && <p role="alert">{error}</p>}
      <div>
        {edit ? (
          <>
            <button disabled={busy} onClick={() => setEdit(false)}>
              取消
            </button>
            <button
              className="intent-save"
              disabled={busy || !(value.expires_at > Math.max(Date.now(), link.expires_at))}
              onClick={() => run("time")}
            >
              确认延期
            </button>
          </>
        ) : (
          <>
            {deadline ? (
              <button className="intent-save" disabled={busy} onClick={() => setEdit(true)}>
                延长时间
              </button>
            ) : (
              <button className="intent-save" disabled={busy} onClick={() => run("continue")}>
                继续寻找
              </button>
            )}
            {!settled && <a href={"#me/intents?id=" + encodeURIComponent(link.intent_id)}>调整需求</a>}
            {settled ? (
              <button disabled={busy || !link.match_id} onClick={() => run("found")}>
                已经找到了
              </button>
            ) : (
              <button disabled={busy} onClick={() => run(deadline ? "keep" : "stop")}>
                {deadline ? "按时停止" : "停止寻找"}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function restartRequest(text) {
  return /上次.*再.*(?:找|寻)|再.*(?:找|寻).*上次/.test(text) && !/[?？“”「」]|不要|不想|如果/.test(text);
}
export function previousSearch(text, rows) {
  const keys = text.match(/[\u4e00-\u9fff]{2,}|[a-z0-9]+/gi) || [];
  const terms = keys.flatMap((key) => Array.from({ length: key.length - 1 }, (_, i) => key.slice(i, i + 2)));
  const scored = rows.map((row) => ({
    row,
    score: terms.filter((t) => (row.summary || row.text).includes(t)).length,
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.score && scored[0].score !== scored[1]?.score ? scored[0].row : null;
}
