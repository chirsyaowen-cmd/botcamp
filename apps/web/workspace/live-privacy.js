import { useEffect, useState } from "react";
import { request } from "./live-api.js";

export function usePrivacy(actor, portfolio, route) {
  const [tick, bump] = useState(0);
  const [state, set] = useState({});
  const reload = () => bump((n) => n + 1);
  useEffect(() => {
    let alive = true,
      timer;
    async function load() {
      try {
        const result = await request("privacy", { op: "state" });
        if (alive) set(result);
      } catch (e) {
        if (alive) set({ error: e.message });
      } finally {
        if (alive) timer = setTimeout(load, 3000);
      }
    }
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [actor.actor_id, tick, route]);
  async function run(body) {
    const result = await request("privacy", body);
    if (!["view", "access", "download"].includes(body.op)) reload();
    return result;
  }
  return { ...state, actor, portfolio, run, reload, tick };
}
