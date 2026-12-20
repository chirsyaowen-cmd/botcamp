import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { BotCampApiGateway, type ProfileListItemView } from "../services/api/src/index.js";

it("pages the signed-in actor's follows and keeps relationship events private across reconnects", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", deploymentMode: "private", allowDevImpersonation: false,
    autoSeedPlatform: false, cleanWorkspaceBootstrap: false, defaultBrowserPrincipalId: null,
  });
  onTestFinished(() => gateway.close());
  const { platformStore: store, platformEvents: hub } = gateway;
  function register(handle: string) {
    const { actor, session_token } = store.registerHumanAccount({
      handle, display_name: handle, password: randomUUID() + "A!",
    });
    const headers = { authorization: "Bearer " + session_token };
    const page = async (query = "") => {
      const response = await gateway.dispatch({
        method: "GET", path: "/v1/platform/profiles?kind=human&following=1" + query, headers,
      });
      expect(response.status).toBe(200);
      const { items } = response.body as { items: ProfileListItemView[] };
      for (const item of items) expect(item.is_following).toBe(true);
      return items.map(item => item.actor.actor_id);
    };
    const post = async (path: string, body: object = {}, expected = 200) => {
      const response = await gateway.dispatch({ method: "POST", path: "/v1/platform/" + path, headers, body });
      expect(response.status).toBe(expected);
    };
    return { id: actor.actor_id, handle, page, post, headers, session_token };
  }

  const viewer = register("viewer");
  const left = register("north");
  const right = register("south");
  const [first, second] = left.id < right.id ? [left, right] : [right, left];
  const since = hub.getLatestSeq();
  const live: string[] = [];
  for (const { id } of [viewer, first, second]) {
    const unsubscribe = hub.subscribe(id, event => {
      if (event.type === "profile.updated") live.push(id);
    });
    onTestFinished(unsubscribe);
  }
  const follow = (handle: string) => viewer.post("profiles/" + handle + "/follow");
  await follow(second.handle);
  await follow(first.handle);
  expect(store.listFollowingActorIds(viewer.id).sort()).toEqual([first.id, second.id]);
  expect(await viewer.page("&limit=1")).toEqual([first.id]);
  const next = "&limit=1&after=" + encodeURIComponent(first.id);
  expect(await viewer.page(next)).toEqual([second.id]);
  expect(await viewer.page("&after=" + encodeURIComponent(second.id))).toEqual([]);
  expect(await viewer.page("&q=" + first.handle)).toEqual([first.id]);
  expect(await second.page("&handle=viewer")).toEqual([]);

  // A removed cursor must still locate the next visible actor.
  await viewer.post("profiles/" + first.handle + "/unfollow");
  expect(await viewer.page(next)).toEqual([second.id]);
  expect(live).toEqual([viewer.id, viewer.id, viewer.id]);
  const events = (id: string) => hub.getEventsSince(since, id).filter(event => event.type === "profile.updated");
  expect(events(viewer.id)).toHaveLength(3);
  expect(events(first.id)).toEqual([]);
  expect(events(second.id)).toEqual([]);

  await follow(first.handle);
  await second.post("blocks", { blocked_actor_id: viewer.id }, 201);
  expect(await viewer.page(next)).toEqual([]);
  expect(await viewer.page()).toEqual([first.id]);
  await viewer.post("blocks", { blocked_actor_id: first.id }, 201);
  expect(await viewer.page()).toEqual([]);
  store.revokeSessionToken(viewer.session_token);
  const revoked = await gateway.dispatch({
    method: "GET", path: "/v1/platform/profiles?following=1", headers: viewer.headers,
  });
  expect(revoked.status).toBe(401);
});
