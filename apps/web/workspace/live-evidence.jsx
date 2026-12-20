import { useEffect, useRef, useState } from "react";
import { request } from "./live-api.js";
import { Evidence, SourceSheet } from "./evidence.jsx";
import { PublicDetails } from "./live-profile.jsx";

// The card and the open sheet share a single, freshly authorized projection.
// Keep only an opaque selection while switching views. Never cache excerpts.
export function LiveRecommendation({ card, tick, reload, children }) {
  const { matchId, recommendationId } = card;
  const [data, set] = useState();
  const [sourceId, select] = useState();
  const [revision, refresh] = useState(0);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [notice, notify] = useState("");
  const serial = useRef(0);
  const latest = useRef(reload);
  latest.current = reload;
  const retry = () => refresh((n) => n + 1);
  useEffect(() => {
    let timer;
    async function read() {
      clearTimeout(timer);
      const id = ++serial.current;
      if (document.hidden || !navigator.onLine) {
        set(null);
        return;
      }
      try {
        const { evidence } = await request("botrank", {
          kind: "evidence",
          matchId,
          recommendationId,
          sourceId,
        });
        if (id !== serial.current) return;
        if (evidence.status === "unavailable") {
          set(null);
          select(undefined);
          notify("原始出处已不可用。");
          retry();
        } else {
          set(evidence);
          warn("");
        }
      } catch (e) {
        if (id !== serial.current) return;
        set(null);
        select(undefined);
        if (e.status === 403 || e.status === 404) {
          warn("这条推荐已不可用。");
          latest.current();
          return;
        }
        warn("读取失败，请重试。");
      }
      if (id === serial.current) timer = setTimeout(read, 3000);
    }
    function hide() {
      serial.current++;
      clearTimeout(timer);
      set(null);
      select(undefined);
    }
    const events = {
      pagehide: hide,
      offline: hide,
      pageshow: read,
      online: read,
      focus: read,
      visibilitychange: read,
    };
    for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn);
    read();
    return () => {
      serial.current++;
      clearTimeout(timer);
      for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn);
    };
  }, [matchId, recommendationId, tick, sourceId, revision]);
  async function act(body) {
    if (busy) return;
    wait(true);
    notify("");
    const id = ++serial.current;
    try {
      const r = await request("botrank", body.kind === "watchPrechat" ? body : { ...body, recommendationId });
      if (id === serial.current) {
        if (r.evidence) set(r.evidence);
        if (r.notice) notify(r.notice);
      }
    } catch (e) {
      if (id === serial.current) {
        set(null);
        notify(e.message);
      }
    } finally {
      wait(false);
      retry();
    }
  }
  if (!data)
    return (
      <div className="pv-actions" role="status">
        {error || (!navigator.onLine ? "网络已断开" : "正在核对推荐依据…")}
        {error && <button onClick={retry}>重试</button>}
      </div>
    );
  const source = sourceId && data.source?.sourceId === sourceId ? data.source : null;
  const open = (id) => {
    notify("");
    select(id);
  };
  const panel = (
    <>
      <Evidence
        card={card}
        data={data}
        open={open}
        busy={busy}
        save={(enabled) => act({ kind: "favorite", matchId, enabled, confirmed: true })}
      />
      {card.prechatId === matchId && !data.sources.some((s) => s.condition === "discovery") && (
        <div className="pv-actions">
          {data.delegated ? (
            <small>已委托主 Agent 深入沟通</small>
          ) : (
            <button disabled={busy} onClick={() => act({ kind: "watchPrechat", matchId, confirmed: true })}>
              委托主 Agent 深入沟通
            </button>
          )}
          <small>只按现有预聊授权跟进这次机会，条件变化会私下提醒你。</small>
        </div>
      )}
      {notice && <small role="status">{notice}</small>}
      {source && (
        <SourceSheet
          source={source}
          close={() => select(undefined)}
          profile={
            source.profile && (
              <>
                <PublicDetails own profile={source.profile} evidence />
                <div className="ev-row">
                  <small>公开作品</small>
                  <div>
                    {data.sources
                      .filter((s) => s.condition === "portfolio")
                      .map((s) => (
                        <button className="id-entry" key={s.sourceId} onClick={() => open(s.sourceId)}>
                          {s.label} ›
                        </button>
                      ))}
                  </div>
                </div>
              </>
            )
          }
        />
      )}
    </>
  );
  return children(panel, data);
}
