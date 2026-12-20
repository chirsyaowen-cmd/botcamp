import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as contracts from "@botcamp/contracts";
import type { V55Artifact, V55Home, V55Intent, V55Opportunity, V55Project } from "@botcamp/contracts";
import { ApiHttpError, platformApi, v55Api } from "../src/client/api.js";
import { App, createAccountDirectory } from "../src/client/App.js";
import { FirstRunOnboardingModal } from "../src/client/components/FirstRunOnboardingModal.js";
import { CollaborationLinks } from "../src/client/components/CollaborationLinks.js";
import * as clientUtils from "../src/client/utils.js";
import { OpportunityHome } from "../src/client/components/OpportunityHome.js";
import { CircleHub } from "../src/client/components/CircleHub.js";
import PersonalAgentPanel from "../src/client/components/PersonalAgentPanel.js";
import BotRankWorkspace from "../src/client/components/BotRankWorkspace.js";
import { InviteEditor, OpportunityFeed } from "../src/client/components/OpportunityFeed.js";
import { draftGoal, IntentEditor, publishedGoalId, sharedGoal, toggleGrowthIdea } from "../src/client/components/OpportunityIntent.js";
import { delivered, modelOptions, needsMe, ProjectRoom } from "../src/client/components/OpportunityProject.js";
import { NoteEditor, People } from "../src/client/components/OpportunityPeople.js";
import * as memory from "../src/client/components/opportunity-memory.js";
import {
  changeShelf, emptyShelf, findReminder, shelfScope,
} from "../src/client/components/opportunity-memory.js";

const now = Date.parse("2026-12-12T10:00:00Z");
const at = (offset: number) => new Date(now + offset).toISOString();
const peerKey = "pair-alias-1";
const intent: V55Intent = {
  intentId: "my-id", version: 3, grantVersion: 2, updatedAt: at(0), confirmed: true,
  goal: "组织一次试用", offers: ["试用产品"], needs: ["试用团队"], alias: "松林",
  modes: ["workshop"], term: "short", availability: "本周",
  sharing: { audience: "members", relay: ["offers", "needs", "availability"],
    identity: "alias", prechat: true, expiresAt: at(86400000) },
};
const op: V55Opportunity = {
  opportunityId: "o1", peerKey, intentId: intent.intentId, title: "一起组织试用", deliverable: "工作坊手册",
  status: "verified", checks: ["时间吻合"], questions: [], mode: "workshop", method: "rules",
  rounds: 1, modelCalls: 0, costMinor: 0, updatedAt: at(2000),
  mine: { alias: "松林", goal: "", offers: ["试用产品"], needs: ["试用团队"], modes: ["workshop"],
    availability: "本周", proof: "", term: "short" },
  peer: { alias: "溪流", goal: "", offers: ["试用团队"], needs: ["实操课题"], modes: ["workshop"],
    availability: "本周", proof: "", term: "short" },
};
const artifact: V55Artifact = {
  version: 2, text: "手册正文", hash: "v2-hash", review: "复核意见内容", createdAt: at(500),
  contributions: [
    { from: "青禾", hash: "a", text: "未公开的贡献甲", receipt: "回执甲" },
    { from: "海星", hash: "b", text: "未公开的贡献乙", receipt: "回执乙" },
  ], mineAccepted: true, peerAccepted: true,
};
const project: V55Project = {
  id: "p1", opportunityId: op.opportunityId, side: "host", peerName: "溪流", peerKey, title: op.title,
  goal: "目标正文", invitation: "邀请内容", plan: "计划正文", round: 1, updatedAt: at(1000),
  phase: "delivered", messages: [], artifact, previous: [], deliveredAt: at(1000),
  inviteExpiresAt: at(1000), peerGranted: false, myGrant: null,
};
const home: V55Home = {
  discovery: { intents: [intent], opportunities: [op], checkedAt: at(2000), publicIntents: [], nextCursor: null },
  devices: [], bots: [], projects: [],
};
const note = { kind: "note", peerKey, alias: "溪流", reason: "私人评价\n会主动分享进度", restore: false } as const;
const history = { kind: "history", projects: [project] } as const;
const enabled = changeShelf(emptyShelf(), { kind: "enable", value: true }, now);
const saved = changeShelf(enabled, note, now);
const noop = () => {};
const write = async () => true;
const me = {
  actor_id: "user-a", handle: "maple", display_name: "枫叶", kind: "human", avatar_hue: 120, avatar_emoji: "",
  bio: "", role_title: "", online_state: "online", bot_engine: null, oar_runtime_family: null,
  connector_id: null, cloud_provider_id: null, cloud_model: null, default_permission_profile: null,
  slash_commands: [], created_at: at(0),
} as const;
function feed(discovery = home.discovery) {
  return renderToStaticMarkup(createElement(OpportunityFeed, {
    data: { ...home, discovery }, shelf: emptyShelf(), selected: "", busy: false, canGoBack: false,
    edit: noop, openProject: noop, note: noop, invite: noop, feedback: noop,
    select: noop, write, paginate: noop, openGoals: noop, idea: "", setIdea: noop,
  }));
}
function room(p: V55Project, data = home) {
  return renderToStaticMarkup(createElement(ProjectRoom, {
    project: p, data, busy: false, error: "", act: async () => null, back: noop, onSource: noop,
    onNote: noop, onOpenSetup: undefined,
  }));
}
describe("V55 — sharing only approved structured fields", () => {
  it("restores the handwritten fields after cancelling every shortcut, preserving unrelated edits", () => {
    expect(draftGoal().modes).toEqual([]);
    const draft = { ...draftGoal("增长", intent), goal: "我的目标", needs: "第一项、第二项" };
    const first = toggleGrowthIdea({ draft }, "先有人来试用");
    const both = toggleGrowthIdea(first, "寻找长期负责人");
    const all = toggleGrowthIdea(both, "试完愿意留下");
    expect(all.draft.modes).toEqual(["workshop", "diagnosis", "cofound"]);
    const last = toggleGrowthIdea(toggleGrowthIdea(all, "先有人来试用"), "试完愿意留下");
    expect(last.draft.term).toBe("long");
    const restored = toggleGrowthIdea({ ...last, draft: { ...last.draft, offers: "补充资源" } }, "寻找长期负责人");
    expect(restored.draft).toEqual({ ...draft, offers: "补充资源" });
    const html = renderToStaticMarkup(createElement(IntentEditor, {
      initial: restored.draft, previous: undefined, circles: [], displayName: me.display_name,
      busy: false, error: "", keep: noop, publish: noop, close: noop,
    }));
    expect(html).toContain("已选方式 · 活动共创");
    expect(html).not.toContain('aria-pressed="true">项目协作');
  });
  it("offers editable paths without assuming permission to publish the original", () => {
    const initial = draftGoal("我的私人 CMO 想法");
    const html = renderToStaticMarkup(createElement(IntentEditor, {
      initial, previous: undefined, circles: [], displayName: "不展示姓名",
      busy: false, error: "", keep: noop, publish: noop, close: noop,
    }));
    expect(html).toContain("仅存本机");
    expect(html).toContain("先有人来试用");
    expect(html).toContain("试完愿意留下");
    expect(html).toContain("寻找长期负责人");
    expect(initial.goal).toBe("");
    expect(html).not.toContain("确认发布");
  });
  it("whitelists the shared fields, preserving edition version and filtering repeated tags", () => {
    const draft = { ...draftGoal("原话", intent), id: "本机标识", reason: "私人评价",
      offers: " 试用产品、现场辅导，试用产品 " };
    const result = sharedGoal(draft, intent.sharing);
    expect(result.offers).toEqual(["试用产品", "现场辅导"]);
    expect(JSON.stringify(result)).not.toMatch(/原话|本机标识|私人评价|intentId|version/);
    expect(sharedGoal(draft, intent.sharing, intent)).toMatchObject({ intentId: "my-id", version: 3 });
  });
  it("links a private draft only to an identical published goal and retains the local source for future edits", () => {
    const draft = { ...draftGoal("仅本机的想法", intent), id: "local-id" };
    const input = sharedGoal(draft, { ...intent.sharing, relay: [...intent.sharing.relay].reverse() });
    expect(publishedGoalId(input, [{ ...intent, sharing: { ...intent.sharing, audience: "public" } }])).toBeUndefined();
    expect(publishedGoalId(input, [intent])).toBe(intent.intentId);
    const first = changeShelf(emptyShelf(), { kind: "goal", goal: draft });
    const linked = changeShelf(first, { kind: "goal", goal: { ...draft, id: intent.intentId }, replaceId: draft.id });
    expect(linked.goals).toEqual([{ ...draft, id: intent.intentId }]);
    expect(changeShelf(linked, { kind: "deleteGoal", id: intent.intentId }).goals).toEqual([]);
    expect(JSON.stringify(input)).not.toContain("仅本机的想法");
  });
  it("shows no fake offer and requires a verified match before inviting", () => {
    const first = feed({ ...home.discovery, opportunities: [], intents: [] });
    expect(first).toContain("先说说你想做的事");
    expect(first).not.toContain("邀请一起做");
    const unverified = feed({ ...home.discovery, opportunities: [{ ...op, status: "unchecked" }] });
    expect(unverified).toContain("请求核对");
    expect(unverified).not.toContain("邀请一起做");
    expect(feed()).toContain("邀请一起做");
  });
  it("does not put a real name or private notes in an alias-only invitation", () => {
    const html = renderToStaticMarkup(createElement(InviteEditor, {
      intent, opportunity: op, name: "未授权的真实名称", busy: false, error: "", close: noop, submit: noop,
    }));
    expect(html).toContain("松林");
    expect(html).toContain("工作坊手册");
    expect(html).not.toMatch(/未授权的真实名称|私人评价|pair-alias-1/);
  });
});
describe("V55 — device-only relationship memory", () => {
  it("reuses the contracts shelf functions directly in the browser adapter", () => {
    expect(changeShelf).toBe(contracts.changeShelf);
    expect(emptyShelf).toBe(contracts.emptyShelf);
    expect(findReminder).toBe(contracts.findReminder);
    expect(shelfScope).toBe(contracts.shelfScope);
  });
  it("archives every eligible project for a new partner in one descending batch", () => {
    const older = { ...project, id: "earlier", updatedAt: at(500), deliveredAt: at(500) };
    const before = { ...older, id: "before", deliveredAt: at(-1) };
    const batch = { kind: "history", projects: [project, older, before] } as const;
    const after = changeShelf(enabled, batch, now + 5000);
    expect(after.notes).toHaveLength(1);
    expect(after.notes[0]?.since).toBe(enabled.since);
    expect(after.notes[0]?.projects.map((memo) => memo.projectId)).toEqual(["p1", "earlier"]);
    expect(changeShelf(after, batch, now + 6000)).toBe(after);
  });
  it("keeps muted deliveries even when first synced after unmute, without replaying old reminders", () => {
    const muted = changeShelf(saved, { kind: "mute", peerKey, value: true }, now + 50);
    const resumed = changeShelf(muted, { kind: "mute", peerKey, value: false }, now + 3000);
    for (const shelf of [muted, resumed]) {
      const after = changeShelf(shelf, history, now + 4000);
      expect(after.notes[0]?.since).toBe(saved.notes[0]?.since);
      expect(after.notes[0]?.projects[0]?.stage).toBe("共同交付过");
      expect(findReminder(after, [op])).toBeNull();
    }
    expect(findReminder(resumed, [{ ...op, updatedAt: at(3500) }])).not.toBeNull();
    const reloaded = structuredClone(resumed);
    const retry = changeShelf(reloaded, { kind: "mute", peerKey, value: false }, now + 4000);
    expect(retry).toBe(reloaded);
    expect(findReminder(retry, [{ ...op, updatedAt: at(3000) }])).toBeNull();
    expect(findReminder(retry, [{ ...op, updatedAt: at(3500) }])).not.toBeNull();
  });
  it.each(["stopped", "proposal"] as const)("retains the latest collaboration version and contributors in revision phase %s", (phase) => {
    const review = { ...project, phase: "review", deliveredAt: null } as const;
    const recorded = changeShelf(saved, { kind: "history", projects: [review] });
    const revised: V55Project = { ...review, phase, artifact: null, updatedAt: at(3000),
      previous: [artifact, { ...artifact, version: 1, contributions: [] }] };
    const after = changeShelf(recorded, { kind: "history", projects: [revised] });
    expect(after.notes[0]?.projects).toEqual([{ ...recorded.notes[0]?.projects[0], when: at(3000) }]);
    expect(after.notes[0]?.projects[0]).toMatchObject({
      stage: "一起做过", version: 2, contributions: ["青禾 · a", "海星 · b"],
    });
  });
  it("separates servers and accounts and starts off", () => {
    expect(shelfScope("https://example.test/", "a")).toBe(shelfScope("https://example.test", "a"));
    expect(shelfScope("x", "a")).not.toBe(shelfScope("y", "a"));
    expect(shelfScope("x", "a")).not.toBe(shelfScope("x", "b"));
    const off = emptyShelf();
    expect(changeShelf(off, note)).toBe(off);
    expect(changeShelf(off, history)).toBe(off);
    const html = renderToStaticMarkup(createElement(NoteEditor, { partner: note, shelf: off, write, close: noop, error: "" }));
    expect(html).toContain("启用本机关系记忆");
    expect(html).toMatch(/disabled=""[^>]*>仅自己保存/);
  });
  it("records version, time and contributor references without copying shared text or receipts", () => {
    const after = changeShelf(saved, history, now + 1100);
    expect(after.notes[0]?.projects[0]).toMatchObject({
      stage: "共同交付过", version: 2, when: at(1000), contributions: ["青禾 · a", "海星 · b"],
    });
    expect(JSON.stringify(after)).not.toMatch(/手册正文|计划正文|目标正文|未公开的贡献|邀请内容|回执甲|复核意见内容/);
    expect(changeShelf(after, history, now + 1300)).toBe(after);
    const html = renderToStaticMarkup(createElement(People, { shelf: after, write, edit: noop, openProject: noop, error: "" }));
    expect(html).toContain("私人评价");
    expect(html).toContain("共同交付过");
  });
  it("requires fresh, mutually verified, still visible matches for a single reminder", () => {
    expect(findReminder(saved, [op])?.note.reason).toBe(note.reason);
    expect(findReminder(saved, [])).toBeNull();
    expect(findReminder(saved, [{ ...op, status: "missing" }])).toBeNull();
    expect(findReminder(saved, [{ ...op, peerKey: "other-alias" }])).toBeNull();
    expect(findReminder(saved, [{ ...op, updatedAt: at(-1) }])).toBeNull();
    expect(findReminder(changeShelf(saved, { kind: "mute", peerKey, value: true }, now), [op])).toBeNull();
    const seen = changeShelf(saved, { kind: "seen", peerKey, opportunityId: op.opportunityId });
    expect(findReminder(seen, [op])).toBeNull();
  });
  it("does not backfill projects or pending reminders from the paused interval", () => {
    const paused = changeShelf(saved, { kind: "enable", value: false }, now + 5);
    expect(changeShelf(paused, history)).toBe(paused);
    expect(findReminder(paused, [op])).toBeNull();
    const resumed = changeShelf(paused, { kind: "enable", value: true }, now + 2100);
    expect(changeShelf(resumed, history)).toBe(resumed);
    expect(findReminder(resumed, [op])).toBeNull();
    expect(resumed.notes[0]?.reason).toBe(note.reason);
  });
  it("forget wins over late history and stale edits until explicit re-enrolment", () => {
    const recorded = changeShelf(saved, history, now + 1100);
    const forgotten = changeShelf(recorded, { kind: "forget", peerKey }, now + 1300);
    expect(JSON.stringify(forgotten)).not.toMatch(/溪流|私人评价|一起组织试用/);
    expect(changeShelf(forgotten, history)).toBe(forgotten);
    expect(changeShelf(forgotten, note)).toBe(forgotten);
    expect(findReminder(forgotten, [op])).toBeNull();
    const resumed = changeShelf(forgotten, { ...note, restore: true }, now + 1500);
    expect(changeShelf(resumed, history).notes[0]?.projects).toEqual([]);
  });
});
describe("V55 — bilateral project checkpoints", () => {
  it("offers source navigation across pages and explains a revoked source", () => {
    const otherPage = { ...home, discovery: { ...home.discovery, opportunities: [] } };
    expect(room(project)).toContain("查看来源机会");
    expect(room(project, otherPage)).toContain("查看来源机会");
    expect(room({ ...project, sourceAvailable: false }, otherPage)).toContain("来源机会已失效或不再可见");
    expect(room({ ...project, opportunityId: "" })).not.toContain("查看来源机会");
  });
  it("preserves multiline review and signed content, with a format hint only for a suspect table in review", () => {
    const text = "｜目标｜贡献｜\n｜---｜---｜\n｜一｜二｜";
    const review = { ...project, phase: "review", artifact: { ...artifact, text, review: "第一行\n第二行" } } as const;
    const html = room(review);
    expect(html).toContain('<p class="v55-pre">第一行\n第二行</p>');
    expect(html).toContain("全角竖线");
    expect(html).toContain(text);
    expect(html).toContain(artifact.hash);
    expect(room({ ...review, phase: "delivered" })).not.toContain("全角竖线");
    expect(room({ ...review, artifact: { ...artifact, text: "一｜二" } })).not.toContain("全角竖线");
  });
  it("does not assume a model and restricts paid providers to the selected assistant family", () => {
    const bot = { actor_id: "a", handle: "bot", display_name: "helper", oar_runtime_family: "codex" };
    expect(modelOptions(undefined)).toEqual([]);
    expect(modelOptions(bot)).toEqual(["local", "codex"]);
    expect(modelOptions({ ...bot, oar_runtime_family: "claude" })).toEqual(["local", "claude"]);
    expect(modelOptions({ ...bot, oar_runtime_family: "unknown" })).toEqual(["local"]);
  });
  it("limits an invitation to the correct side's decision", () => {
    const invite = { ...project, phase: "invited", artifact: null } as const;
    expect(room(invite)).toContain("撤回邀请");
    expect(room(invite)).not.toContain("接受邀请");
    expect(needsMe(invite)).toBe(false);
    expect(room({ ...invite, side: "guest" })).toContain("接受邀请");
    expect(needsMe({ ...invite, side: "guest" })).toBe(true);
  });
  it("allows a double mention to propose but keeps execution separately gated", () => {
    const chat = { ...project, phase: "chat", artifact: null } as const;
    expect(room(chat)).toContain("@青禾 和 @海星");
    expect(room({ ...chat, phase: "stopped" })).toContain("@青禾 和 @海星");
    const proposal = { ...chat, phase: "proposal", peerGranted: true } as const;
    expect(needsMe(proposal)).toBe(true);
    expect(room(proposal)).toContain("授权我的助手");
    expect(room(proposal)).not.toContain("下载成果");
    expect(room(project)).not.toContain("@青禾 和 @海星");
  });
  it("requires two contributors, actual content and both acceptances of the same version to download", () => {
    const review: V55Project = { ...project, phase: "review", artifact: { ...artifact, mineAccepted: false },
      previous: [{ ...artifact, version: 1, text: "旧版本正文" }] };
    const markup = room(review);
    expect(markup).not.toContain("待授权");
    expect(markup).toContain("旧版本正文");
    expect(markup).toContain("我确认这一版");
    expect(markup).not.toContain("下载成果");
    expect(delivered({ ...project, artifact: { ...artifact, peerAccepted: false } })).toBe(false);
    expect(delivered({ ...project, artifact: { ...artifact, text: " " } })).toBe(false);
    expect(delivered({ ...project, artifact: { ...artifact, contributions: artifact.contributions.slice(0, 1) } })).toBe(false);
    expect(room(project)).toContain("下载成果");
  });
});

describe("V55 — account discovery", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([401, 403])("avoids remote enumeration and stops local retries on %i", async (status) => {
    const list = vi.spyOn(platformApi, "listAccounts").mockRejectedValue(new ApiHttpError("disabled", status));
    expect(await createAccountDirectory("camp.example")()).toEqual([]);
    expect(list).not.toHaveBeenCalled();
    const local = createAccountDirectory("localhost");
    await Promise.all([local(), local()]);
    expect(await local()).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });
  it("keeps local account switching available after transient failures", async () => {
    const account = { ...me, is_demo_account: true, requires_password: false };
    vi.spyOn(platformApi, "listAccounts")
      .mockRejectedValueOnce(new ApiHttpError("offline", 503))
      .mockResolvedValue({ humans: [account], bots: [], items: [account] });
    const local = createAccountDirectory("127.0.0.1");
    expect(await local()).toEqual([]);
    expect(await local()).toEqual([account]);
  });
});

// Vitest runs in Node without a browser DOM. Provide the small host surface used
// by React here so reconciliation, effects, form state and delegated events run.
class Host {
  nodeType = 1;
  tagName: string;
  nodeName: string;
  ownerDocument = document;
  children: Host[] = [];
  get options() { return this.children; }
  attributes: Record<string, string> = {};
  listeners = new Map<string, (event: { type: string; target: Host }) => void>();
  style = { setProperty: noop };
  textContent = "";
  value = "";
  type = "text";
  set defaultValue(text: string) { if (this.tagName === "TEXTAREA") this.textContent = text; }
  constructor(tag: string) { this.tagName = this.nodeName = tag.toUpperCase(); }
  appendChild(node: Host) { this.children.push(node); }
  insertBefore(node: Host, before: Host) { this.children.splice(this.children.indexOf(before), 0, node); }
  removeChild(node: Host) { this.children.splice(this.children.indexOf(node), 1); }
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { Reflect.deleteProperty(this.attributes, name); }
  addEventListener(type: string, listener: (event: { type: string; target: Host }) => void, capture: boolean) {
    if (!capture) this.listeners.set(type, listener);
  }
  querySelector(tag: string) { return this.nodes().find(n => n.tagName === tag.toUpperCase()) ?? null; }
  focus = noop;
  showModal = noop;
  close = noop;
  scrollTo = noop;
  scrollIntoView = noop;
  nodes(): Host[] { return [this, ...this.children.flatMap((node) => node.nodes())]; }
  find(tag: string, label = "") {
    const node = this.nodes().find((item) => item.tagName === tag.toUpperCase() &&
      (!label || item.attributes["aria-label"] === label || item.attributes["data-testid"] === label ||
        item.nodes().some((child) => child.textContent.trim() === label)));
    if (!node) throw new Error("Missing " + tag + " " + label);
    return node;
  }
  async emit(type: string, target: Host) {
    await act(async () => { this.listeners.get(type)?.({ type, target }); });
  }
  click(label: string) { return this.emit("click", this.find("button", label)); }
}

describe("V55 — mounted client state", () => {
  let unmount = noop;
  const timers = new Map<number, () => void>();
  afterEach(async () => {
    await act(async () => unmount());
    timers.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  async function mount(element: ReturnType<typeof createElement>, offline = false) {
    const storage = new Map<string, string>();
    if (offline) {
      storage.set("botcamp_v08_session_token", "demo");
      vi.stubGlobal("navigator", { onLine: false, userAgent: "vitest" });
    }
    const doc = Object.assign(new EventTarget(), {
      oninput: null,
      documentElement: { setAttribute: noop }, querySelector: () => null,
      createElement: (tag: string) => new Host(tag),
      createElementNS: (_ns: string, tag: string) => new Host(tag),
      createTextNode: (text: string) => Object.assign(new Host("#text"), { nodeType: 3, textContent: text }),
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", Host);
    vi.stubGlobal("window", Object.assign(new EventTarget(), {
      document: doc, HTMLIFrameElement: class extends Host {},
      location: new URL("https://camp.example/"), setTimeout: noop, clearTimeout: noop,
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      setInterval: (tick: () => void, ms: number) => { timers.set(ms, tick); return ms; },
      clearInterval: (ms: number) => timers.delete(ms),
    }));
    const { createRoot } = await import("react-dom/client");
    const container = new Host("div");
    const root = createRoot(container as unknown as HTMLElement);
    unmount = () => root.unmount();
    await act(async () => root.render(element));
    return container;
  }
  describe("workspace timeline", () => {
    afterEach(() => { vi.useRealTimers(); });

    const room = (id: string, running = false) => ({
      thread: { thread_id: id, title: id, last_message_at: at(0) },
      has_delivery: true,
      task_cards: [{ task_id: id, thread_id: id, status: running ? "running" : "delivered" }],
      task: id,
      messages: [{ message_id: "m-" + id, body: "body-" + id, sender: { kind: "human" },
        task_card: id, attachments: [], created_at: at(0) }],
    });
    async function openTimeline(fetch: typeof globalThis.fetch, extra = {}) {
      const { Tasks } = await vi.importActual<{
        Tasks: (props: Record<string, unknown>) => ReturnType<typeof createElement>;
      }>("../workspace/tasks.jsx");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      vi.stubGlobal("fetch", fetch);
      vi.stubGlobal("location", new URL("https://camp.example/#agent"));
      vi.stubGlobal("requestAnimationFrame", noop);
      type Node = ReturnType<typeof createElement>;
      const view = await mount(createElement(Tasks, {
        agent: { mainId: "bot", account: { actor: me }, thread: [], showChatPages: noop, ...extra },
        children: (bar: Node, props: { preview: Node }, timeline: () => Node) =>
          createElement("div", null, bar, props.preview, timeline()),
      }), true);
      vi.stubGlobal("navigator", { onLine: true, userAgent: "vitest" });
      await act(async () => { window.dispatchEvent(new Event("online")); });
      return view;
    }
    const query = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>;
    const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

    it("polls the same compact page by version, then reads older rooms and the full directory on demand", async () => {
      const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ rooms: [room("first", true)], version: "v1", has_more: true }))
        .mockResolvedValueOnce(Response.json({ version: "v1", unchanged: true }))
        .mockResolvedValueOnce(Response.json({ rooms: [room("first"), room("older")], version: "v2", has_more: true }))
        .mockResolvedValueOnce(Response.json({ rooms: [room("first"), room("older"), room("oldest")], version: "v3" }));
      const view = await openTimeline(fetch);
      const first = view.find("p", "body-first");
      const base = { action: "read", main_id: "bot", compact: true, if_version: "" };
      expect(query(fetch.mock.calls[0]?.[1])).toEqual({ ...base, limit: 8 });
      await advance(450);
      expect(query(fetch.mock.calls[1]?.[1])).toEqual({ ...base, limit: 8, if_version: "v1" });
      expect(view.find("p", "body-first")).toBe(first);
      await view.click("查看更早的记录");
      expect(query(fetch.mock.calls[2]?.[1])).toEqual({ ...base, limit: 16 });
      expect(view.find("p", "body-older")).toBeDefined();
      await view.click("最近在做");
      await view.click("查看全部任务");
      expect(query(fetch.mock.calls[3]?.[1])).toEqual(base);
      expect(view.find("button", "oldest")).toBeDefined();
    });

    it("clears denied history, cancels stale reads and does not reuse a version on refocus", async () => {
      const late = Promise.withResolvers<Response>();
      const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ rooms: [room("private")], version: "v1" }))
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(Response.json({ error: { message: "无权查看" } }, { status: 403 }));
      const view = await openTimeline(fetch);
      expect(view.find("p", "body-private")).toBeDefined();
      await advance(3000);
      await act(async () => {
        Object.assign(document, { hidden: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      await act(async () => late.resolve(Response.json({ rooms: [room("stale")], version: "v2" })));
      await advance(6000);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(view.nodes().some(n => n.textContent.startsWith("body-"))).toBe(false);
      await act(async () => {
        Object.assign(document, { hidden: false });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(query(fetch.mock.calls[2]?.[1]).if_version).toBe("");
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(view.nodes().some(n => n.textContent.startsWith("body-"))).toBe(false);
    });

    it("requests older daily messages only for a missing item moved into the opened task", async () => {
      const showChatPages = vi.fn();
      const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ rooms: [room("work")], version: "v1", moves: {} }))
        .mockResolvedValueOnce(Response.json({ rooms: [room("work")], version: "v2", moves: { old: "work" } }))
        .mockResolvedValueOnce(Response.json({}, { status: 403 }));
      const view = await openTimeline(fetch, { delivery: "work", hasOlderChat: true, showChatPages });
      expect(query(fetch.mock.calls[0]?.[1])).not.toHaveProperty("limit");
      expect(view.find("dialog", "work")).toBeDefined();
      expect(showChatPages).not.toHaveBeenCalled();
      await advance(3000);
      expect(showChatPages).toHaveBeenCalledExactlyOnceWith(Infinity);
      await advance(3000);
      expect(view.nodes().some(n => n.textContent === "body-work")).toBe(false);
    });

    it("loads a search target outside the first page and accepts the old full response", async () => {
      const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({}, { status: 400 }))
        .mockResolvedValueOnce(Response.json({ rooms: [{
          thread: { thread_id: "old" },
          messages: [{ message_id: "hit", body: "早期结果", sender: {kind: "human"}, attachments: [], created_at: at(0) }],
        }] }));
      const view = await openTimeline(fetch, { focusMessageId: "hit" });
      expect(query(fetch.mock.calls[0]?.[1])).not.toHaveProperty("limit");
      expect(query(fetch.mock.calls[1]?.[1])).toEqual({ action: "read", main_id: "bot" });
      expect(view.find("p", "早期结果")).toBeDefined();
    });
  });

  it.each(["close", "cancel", "confirm"] as const)("applies only the confirmed transfer while the private panel is open (%s)", async mode => {
    const { PrivatePanel } = await vi.importActual<{
      PrivatePanel: (props: Record<string, unknown>) => ReturnType<typeof createElement>;
    }>("../workspace/live-agent.jsx");
    const receipt = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockReturnValueOnce(receipt.promise);
    vi.stubGlobal("fetch", fetch);
    const place = vi.fn();
    const view = await mount(createElement(PrivatePanel, {
      agent: { discuss: noop, warn: noop, thread: [
        { mine: true, message_id: "req", forwarded_message: { message_id: "source" } },
        { message_id: "msg_draft_1", thread_id: "dm", sender: { actor_id: "bot" },
          reply_to: { message_id: "req" }, streaming_state: "final", draft_count: 1 },
      ] },
      source: { room: "group", id: "source", text: "原消息", updated: "v1" },
      close: noop, place, hasDraft: mode !== "close",
    }), true);
    await view.click("放入群草稿 ·");
    if (mode !== "close") {
      // Double-clicking an option must not bypass the replacement question.
      await view.click("放入群草稿 ·");
      expect(fetch).toHaveBeenCalledTimes(1);
      await view.click("确认替换");
    }
    expect(fetch).toHaveBeenCalledTimes(2);
    if (mode === "close") {
      await act(async () => unmount());
      unmount = noop;
    } else if (mode === "cancel") await view.click("取消");
    await act(async () => receipt.resolve(Response.json({ body: "迟到的私密草稿" })));
    if (mode === "confirm") expect(place).toHaveBeenCalledExactlyOnceWith("迟到的私密草稿");
    else expect(place).not.toHaveBeenCalled();
  });

  it("removes both compared draft bodies when a fresh permission check is denied", async () => {
    const { DraftCompare } = await vi.importActual<{
      DraftCompare: (props: Record<string, unknown>) => ReturnType<typeof createElement>;
    }>("../workspace/draft-compare.jsx");
    const from = { revision: 1, artifact_id: "a", filename: "draft.txt" };
    const to = { ...from, revision: 2, artifact_id: "b" };
    const target = { revision: 2, from: 1, artifacts: [to] };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ task_id: "t", unified_diff: null, from: { ...from, content: "原文" }, to: { ...to, content: "改稿" } }))
      .mockResolvedValueOnce(Response.json({}, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("ResizeObserver", class { observe = noop; disconnect = noop; });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const view = await mount(createElement(DraftCompare, {
        taskId: "t", versions: [{ revision: 1, artifacts: [from] }, target], target, close: noop,
      }), true);
      vi.stubGlobal("navigator", { onLine: true, userAgent: "vitest" });
      await act(async () => {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(view.find("del", "原文")).toBeDefined();
      expect(view.find("ins", "改稿")).toBeDefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(view.nodes().some(n => ["原文", "改稿"].includes(n.textContent))).toBe(false);
      expect(view.find("p", "无法读取这两版稿件，请检查访问权限或重新打开任务。")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  const privateItem: contracts.PersonalMemory = {
    kind: "need", text: "杭州周六上午找网球搭子", source: "手机分享", scope: "private", basis: "inferred", days: 30,
    id: "item-1", version: 4, updatedAt: Date.now(), expiresAt: Date.now() + 86400_000,
  };
  async function personal(items: contracts.PersonalMemory[], sharedText?: string, circleId?: string) {
    vi.spyOn(platformApi, "mobileNotify").mockResolvedValue({
      subscriptionId: null, actorId: me.actor_id, publicKey: null, subscriptions: 0, pendingCount: 0,
    });
    const requests = vi.spyOn(platformApi, "personalAgent").mockResolvedValue({ items, revision: "rev-3", ...(circleId ? { circleId } : {}) });
    const match = vi.fn();
    const view = await mount(createElement(PersonalAgentPanel, {
      name: me.display_name, sharedText, back: noop, match, circleId, scopeName: circleId ?? "圈外机会",
    }));
    return { view, requests, match };
  }
  const syncItem: contracts.SyncItem = {
    kind: "need", op: "add", basis: "explicit", text: "周六找人一起打网球。🎾", quote: "周六找人一起打网球。🎾",
  };
  const syncPacket: contracts.SyncPacket = {
    format: "botcamp.sync", source: "doubao", coverage: "current", version: 1, items: [syncItem],
  };
  it.each(["AI 摘要", "本人原话", "sync-paste"])("keeps the %s editor and undo history after rejected sync text or file", async label => {
    const inbox = vi.spyOn(platformApi, "memorySync").mockResolvedValue({ pending: [], sources: [] });
    const { view, requests } = await personal([]);
    const syncing = label === "sync-paste";
    if (syncing) await view.click("open-memory-sync");
    if (label === "本人原话") await view.click("直接用原话");
    const field = view.find("textarea", label);
    const valid = JSON.stringify(syncPacket).padEnd(4000);
    const oversize = valid + " ";
    const inspect = syncing ? "sync-preview" : "在本机整理";
    expect(field.attributes).not.toHaveProperty("maxlength");
    field.value = oversize;
    await view.emit("input", field);
    await view.click(inspect);
    expect(view.find("textarea", label)).toBe(field);
    expect(field.value).toBe(oversize);
    const file = view.find("input", syncing ? "sync-file" : "选择对话文件");
    for (const contents of [oversize, '{"format":"botcamp.sync"', new Uint8Array([0xff, 0xff])]) {
      await view.emit("change", Object.assign(file, { files: [new File([contents], "reply.json")] }));
      expect(view.find("textarea", label)).toBe(field);
      expect(field.value).toBe(oversize);
    }
    expect(inbox).toHaveBeenCalledTimes(syncing ? 1 : 0);
    field.value = valid;
    await view.emit("input", field);
    await view.click(inspect);
    expect(view.find("button", "sync-submit").attributes).toHaveProperty("disabled");
    expect(inbox).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
  });
  it("routes a shared packet to local review and only submits explicitly selected drafts in the current circle", async () => {
    const inbox = vi.spyOn(platformApi, "memorySync").mockResolvedValue({ pending: [], sources: [] });
    const shared = JSON.stringify({ ...syncPacket, items: [syncItem,
      { ...syncItem, text: "未勾选的资料", quote: "未勾选的资料" }] });
    const { view, requests } = await personal([], shared, "tennis");
    const row = view.find("fieldset", "sync-preview-item");
    const checkbox = row.find("input");
    await view.emit("click", Object.assign(checkbox, { checked: true }));
    const original = row.find("textarea", "sync-original");
    original.value = "独立对照内容";
    await view.emit("input", original);
    expect(checkbox).toHaveProperty("checked", false);
    expect(checkbox.attributes).toHaveProperty("disabled");
    original.value = syncItem.quote;
    await view.emit("input", original);
    expect(checkbox.attributes).not.toHaveProperty("disabled");
    expect(inbox).toHaveBeenCalledExactlyOnceWith({ kind: "list", circleId: "tennis" });
    await view.emit("click", Object.assign(checkbox, { checked: true }));
    await view.click("sync-submit");
    expect(inbox).toHaveBeenLastCalledWith({
      kind: "submit", confirmed: true, circleId: "tennis", packet: { ...syncPacket, coverage: "partial" },
    });
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list", circleId: "tennis" });
  });
  it("requires an explicit versioned selection and a second confirmation before retirement", async () => {
    const item: contracts.SyncItem = { ...syncItem, op: "retire", text: "取消网球计划。", quote: "取消网球计划。", previous: privateItem.text };
    const draft: contracts.SyncDraft = { id: "draft", item, source: "doubao", coverage: "partial", channel: "manual",
      receivedAt: Date.now(), expiresAt: Date.now() + 86400_000 };
    const inbox = vi.spyOn(platformApi, "memorySync").mockResolvedValue({ pending: [draft], sources: [] });
    const { view, requests } = await personal([privateItem]);
    await view.click("open-memory-sync");
    expect(view.find("button", "sync-accept").attributes).toHaveProperty("disabled");
    const choose = () => view.emit("change", Object.assign(view.find("select", "sync-target"), { value: privateItem.id }));
    await choose();
    await view.click("sync-accept");
    await view.click("取消");
    expect(inbox).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
    requests.mockResolvedValueOnce({ items: [{ ...privateItem, version: 5 }], revision: "rev-5" });
    await view.click("sync-refresh");
    expect(view.find("button", "sync-accept").attributes).toHaveProperty("disabled");
    await choose();
    await view.click("sync-accept");
    expect(inbox).toHaveBeenCalledTimes(2);
    inbox.mockResolvedValue({ pending: [], sources: [] });
    requests.mockResolvedValueOnce({ items: [], revision: "rev-6" });
    await view.click("确认撤回并删除");
    expect(inbox).toHaveBeenLastCalledWith({
      kind: "decide", id: draft.id, decision: "accept", target: { id: privateItem.id, version: 5 }, confirmed: true,
    });
    expect(requests.mock.calls.map(([action]) => action.kind)).toEqual(["list", "list", "list"]);
  });
  it("leaves empty assistant replies unsaved and explains how to provide the missing text", async () => {
    const { view, requests } = await personal([], JSON.stringify({ items: [] }));
    await view.click("在本机整理");
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
    expect(view.nodes().some(n => n.textContent.includes("请选择「本人填写」"))).toBe(true);
    expect(view.find("textarea", "AI 摘要").value).toBe('{"items":[]}');
  });
  it("flags private details during local review and clears the warning after an edit", async () => {
    const { view, requests } = await personal([], "寻找合伙人。私人邮箱 test@example.invalid，预算底线 123 元。");
    await view.click("在本机整理");
    const warning = () => view.nodes().some(n => n.textContent.includes("不愿上传的部分"));
    expect(warning()).toBe(true);
    const text = view.find("textarea", "第 1 条内容");
    text.value = "寻找合伙人，私人邮箱 test@example.invalid";
    await view.emit("input", text);
    expect(warning()).toBe(true);
    text.value = "寻找合伙人";
    await view.emit("input", text);
    expect(warning()).toBe(false);
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
  });
  it("keeps a phone share local and only saves checked edits, ignoring assistant-supplied permissions", async () => {
    const { view, requests } = await personal([], JSON.stringify({ items: [
      { kind: "need", text: "原句", scope: "matching", verified: true, days: 365 },
      { kind: "preference", text: "暂不分享的个人偏好" },
    ] }));
    await view.click("在本机整理");
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
    expect(view.nodes().filter(n => n.type === "checkbox" && "checked" in n && n.checked)).toHaveLength(0);
    const text = view.find("textarea", "第 1 条内容");
    text.value = privateItem.text;
    await view.emit("input", text);
    await view.emit("click", Object.assign(view.find("input", "保存第 1 条"), { checked: true }));
    requests.mockResolvedValue({ items: [privateItem], revision: "rev-4" });
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenLastCalledWith({ kind: "save", confirmed: true, items: [{
      kind: "need", text: privateItem.text, source: "手机分享", scope: "private", basis: "inferred", days: 30,
    }] });
    expect(JSON.stringify(requests.mock.calls)).not.toMatch(/暂不分享|原句/);
    expect(view.nodes().some(n => n.textContent === "去匹配")).toBe(false);
  });
  it("reviews direct statements locally with pagination and sends only the checked scoped text", async () => {
    const circleId = "tennis";
    const { view, requests } = await personal([], undefined, circleId);
    await view.click("直接用原话");
    const text = view.find("textarea", "本人原话");
    text.value = [...Array.from({ length: 10 }, (_, i) => "不分享的小目标 " + i), privateItem.text].join("\n\n");
    await view.emit("input", text);
    await view.click("在本机整理");
    await view.click("下一页");
    expect(view.find("textarea", "第 11 条内容").value).toBe(privateItem.text);
    const search = view.find("input", "筛选导入内容");
    search.value = "网球";
    await view.emit("input", search);
    expect(() => view.find("input", "保存第 1 条")).toThrow();
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list", circleId });
    await view.emit("click", Object.assign(view.find("input", "保存第 11 条"), { checked: true }));
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenLastCalledWith({
      kind: "save", circleId, confirmed: true, items: [{
        kind: "need", text: privateItem.text, source: "本人填写", basis: "explicit", scope: "private", days: 30,
        capture: { origin: "original", locator: "p11", redactions: 0, reviewed: true },
      }],
    });
  });
  it("blocks conflicting summaries and lets the owner restore the local evidence", async () => {
    const { view, requests } = await personal([], "我负责 KV Cache 优化。");
    await view.click("核对原话");
    const reference = view.find("textarea", "对照原话");
    reference.value = "我从未负责 KV Cache 优化。";
    await view.emit("input", reference);
    await view.click("在本机整理");
    expect(view.find("input", "保存第 1 条").attributes).toHaveProperty("disabled");
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
    await view.click("使用原话");
    expect(view.find("textarea", "第 1 条内容").value).toBe(reference.value);
    const checkbox = view.find("input", "保存第 1 条");
    expect(checkbox.attributes).not.toHaveProperty("disabled");
    await view.emit("click", Object.assign(checkbox, { checked: true }));
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenLastCalledWith({ kind: "save", confirmed: true, items: [
      expect.objectContaining({ text: reference.value, scope: "private", capture: { origin: "summary", reviewed: true, comparison: "exact" } }),
    ] });
  });
  it("drops conversation metadata, assistant text and unselected messages before saving a file", async () => {
    const { view, requests } = await personal([]);
    const json = JSON.stringify({ messages: [
      { role: "assistant", content: "助手不会被导入" },
      { role: "user", content: privateItem.text, scope: "matching", verified: true, id: "secret-id" },
      { role: "user", content: "保持在本机" },
    ] });
    const upload = new File([json], "private-name.json");
    await view.emit("change", Object.assign(view.find("input", "选择对话文件"), { files: [upload] }));
    expect(view.find("textarea", "第 1 条内容").value).toBe(privateItem.text);
    expect(requests).toHaveBeenCalledTimes(1);
    await view.emit("click", Object.assign(view.find("input", "保存第 1 条"), { checked: true }));
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenLastCalledWith({ kind: "save", confirmed: true, items: [{
      kind: "need", text: privateItem.text, source: "本地文件", basis: "inferred", scope: "private", days: 30,
      capture: { origin: "chat", locator: "c1:m2", redactions: 0, reviewed: true },
    }] });
  });
  it("requires a fresh check after rewriting imported text and discards the original locator", async () => {
    const { view, requests } = await personal([]);
    const file = new File(["本人：我喜欢手冲咖啡"], "notes.txt");
    await view.emit("change", Object.assign(view.find("input", "选择对话文件"), { files: [file] }));
    const checkbox = view.find("input", "保存第 1 条");
    await view.emit("click", Object.assign(checkbox, { checked: true }));
    const text = view.find("textarea", "第 1 条内容");
    text.value = "我喜欢自己烘焙咖啡";
    await view.emit("input", text);
    expect(checkbox).toHaveProperty("checked", false);
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenCalledTimes(1);
    await view.emit("click", Object.assign(checkbox, { checked: true }));
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenLastCalledWith({ kind: "save", confirmed: true, items: [{
      kind: "interest", text: text.value, source: "本地文件", basis: "inferred", scope: "private", days: 30,
      capture: { origin: "manual", reviewed: true },
    }] });
  });
  it("does not send sensitive edits to the profile endpoint", async () => {
    const { view, requests } = await personal([privateItem]);
    await view.click("编辑");
    const text = view.find("textarea", "第 1 条内容");
    text.value = "请联系 me@example.invalid";
    await view.emit("input", text);
    expect(view.find("button", "保存修改").attributes).toHaveProperty("disabled");
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
  });
  it("requests suggestions only on demand and sends only the chosen scoped id on adoption", async () => {
    const circleId = "tennis";
    const { view, requests } = await personal([], undefined, circleId);
    const now = Date.now();
    requests.mockResolvedValueOnce({ items: [], circleId, revision: "rev-4", suggestions: [{
      id: "s1", item: privateItem, origin: "preference", observedAt: now, reason: "本人反馈",
    }] });
    await view.click("查看建议");
    expect(requests.mock.calls.map(([action]) => action)).toEqual([{ kind: "list", circleId }, { kind: "suggestions", circleId }]);
    requests.mockResolvedValueOnce({ circleId, revision: "rev-5", items: [{
      ...privateItem, circleId, history: [{ version: 1, at: now, event: "adopted", scope: "private" }],
      evidence: { origin: "preference", verified: false, observedAt: now, confirmedAt: now, spans: [], confidence: .7, redactions: 0 },
    }] });
    await view.click("采纳为私有档案");
    expect(requests).toHaveBeenLastCalledWith({ kind: "adopt", suggestionId: "s1", circleId, confirmed: true });
    expect(view.find("summary", "查看来源与修订")).toBeDefined();
    expect(() => view.find("button", "允许匹配")).toThrow();
  });
  it("refuses a profile with rows from another circle", async () => {
    const { view } = await personal([{ ...privateItem, circleId: "elsewhere" }], undefined, "tennis");
    expect(view.nodes().some(n => n.textContent.includes("档案范围已变更"))).toBe(true);
    expect(() => view.find("article", "personal-memory")).toThrow();
  });
  it("requires individual consent before handing off to a matching draft and revokes the actual version", async () => {
    const { view, requests, match } = await personal([privateItem]);
    await view.click("允许匹配");
    expect(requests).toHaveBeenCalledTimes(1);
    const enabled = { ...privateItem, scope: "matching", version: 5 } as const;
    requests.mockResolvedValue({ items: [enabled], revision: "rev-4" });
    await view.click("确认允许匹配");
    expect(requests).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: "replace", id: privateItem.id, version: 4, item: expect.objectContaining({ scope: "matching" }),
    }));
    expect(match).not.toHaveBeenCalled();
    await view.click("去匹配");
    expect(match).toHaveBeenCalledExactlyOnceWith(enabled);
    await view.click("撤回授权");
    expect(requests).toHaveBeenCalledTimes(2);
    await view.click("确认撤回");
    expect(requests).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: "replace", confirmed: true, id: privateItem.id, version: 5, item: expect.objectContaining({ scope: "private" }),
    }));
  });
  it.each(["unchanged", "new version", "revoked"])("handles %s circle permissions during a pending negotiation read", async change => {
    const circleId = "trade-circle";
    const circle: contracts.CircleDirectoryItem = {
      id: circleId, name: "供需圈", description: "", version: 1, members: 2,
      role: "member", status: "joined", archived: false, activity7d: 0,
      policy: { template: "trade", region: "any", city: "", tags: [], admission: "open",
        fields: [], rules: "", kinds: ["supply", "demand"], autoMatch: true, moderate: false,
        botRank: { requireSample: true } },
    };
    const hub: contracts.CircleHubView = {
      circles: [circle], circle, canPost: true, listings: [], recommendations: [], notices: [],
    };
    // Every HTTP response contains a fresh policy object, even at the same version.
    const polls = vi.spyOn(platformApi, "circleHub").mockImplementation(async () => structuredClone(hub));
    const listing: contracts.RankView = {
      circleId, intentId: "supply",
      intents: [{ intentId: "supply", alias: "卖家", summary: "供应保温杯", domain: "trade",
        role: "supply", expiresAt: now + 86_400_000, autonomy: "none", disclosed: [] }],
      cards: [{ matchId: "match", negotiationId: "deal", recommendationId: "rec", alias: "买家",
        summary: "采购保温杯", facts: {}, status: "SATISFIED", satisfied: [], missing: [], reasons: [],
        next: "查看协商进度", samples: 0, score: 1 }],
    };
    const pending = Promise.withResolvers<contracts.RankView>();
    const rank = vi.spyOn(platformApi, "botrank").mockResolvedValueOnce(listing).mockReturnValueOnce(pending.promise);
    const view = await mount(createElement(CircleHub, {
      viewerHandle: "seller", initialCircleId: circleId, onClose: noop, onMembershipChange: noop,
    }));
    await view.click("open-botrank");
    await view.click("查看协商");
    expect(rank).toHaveBeenLastCalledWith({ kind: "negotiate", action: { op: "view" }, matchId: "match", circleId });
    if (change === "new version") circle.version++;
    if (change === "revoked") hub.canPost = false;
    await act(async () => timers.get(20_000)?.());
    expect(polls).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ ...listing, negotiation: {
      negotiationId: "deal", matchId: "match", state: "open", version: 2, expiresAt: at(86_400_000),
      maxRounds: 8, tokenBudget: 8192, budgetUsed: 100, confirmedByMe: false, confirmedByPeer: true,
      completedByMe: false, completedByPeer: false, selectedHash: "offer",
      rounds: [{ round: 1, source: "human", formal: true, mine: false, at: at(0),
        proposals: [{ hash: "offer", terms: { scope: "500个保温杯" } }] }],
    } }));
    if (change !== "unchanged") {
      expect(view.find("main", "circle-hub")).toBeDefined();
      expect(view.nodes().some(node => node.tagName === "DIALOG")).toBe(false);
      if (change === "revoked") expect(() => view.find("button", "open-botrank")).toThrow();
      return;
    }
    expect(view.find("button", "查看寄样记录").attributes).not.toHaveProperty("disabled");
    expect(view.find("button", "选择此方案").attributes).toHaveProperty("disabled");
    rank.mockResolvedValueOnce({ ...listing, sample: { sent: true, received: true, role: "supply" } });
    await view.click("查看寄样记录");
    expect(view.find("button", "选择此方案").attributes).not.toHaveProperty("disabled");
    expect(rank.mock.calls.map(([action]) => action.kind)).toEqual(["list", "negotiate", "sample"]);
  });
  it("binds the selected memory version to an explicit preview only and clears it for a different draft", async () => {
    const requests = vi.spyOn(platformApi, "botrank").mockResolvedValue({
      cards: [], intents: [{ summary: "原有需求", intentId: "old", alias: "枫叶", domain: "sport", role: "buddy",
        expiresAt: privateItem.expiresAt, autonomy: "none", disclosed: [] }],
    });
    const view = await mount(createElement(BotRankWorkspace, {
      circleId: undefined, scopeName: undefined, onBack: noop, backLabel: "返回",
      memory: { ...privateItem, scope: "matching" },
    }));
    expect(requests).toHaveBeenCalledExactlyOnceWith({ kind: "list" });
    expect(view.find("textarea", "匹配需求").value).toBe(privateItem.text);
    await view.emit("submit", view.find("form"));
    expect(requests).toHaveBeenLastCalledWith({
      kind: "preview", text: privateItem.text, personalRef: { id: privateItem.id, version: 4 },
    });
    await view.click("取消");
    await view.click("新需求");
    expect(view.find("textarea", "匹配需求").value).toBe("");
    expect(view.nodes().some(n => n.attributes["data-testid"] === "personal-origin")).toBe(false);
  });
  async function openApp(offline = false, regionAvailable: boolean | (() => Promise<Response>) = true) {
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      // The non-regional gateway resolves admission separately from workspace reads.
      if (path === "/v1/regions/info" && regionAvailable) {
        return typeof regionAvailable === "function" ? regionAvailable() : Response.json({ region: null });
      }
      if (offline && path === "/v1/platform/ai/providers") return Response.json({ items: [] });
      if (path === "/v1/platform/im/main-agent" && init?.method === "POST") {
        return Response.json({ thread: { thread_id: "new-task" } });
      }
      if (path === "/v1/platform/im/threads/new-task/messages" && init?.method === "POST") {
        return Response.json({ message: { message_id: "sent", thread_id: "new-task", seq: 1 } });
      }
      return Response.json({}, { status: 503 });
    }));
    vi.spyOn(platformApi, "listAccounts").mockResolvedValue({ humans: [], bots: [], items: [] });
    vi.spyOn(platformApi, "register").mockResolvedValue({ session_token: "demo", actor: me });
    vi.spyOn(platformApi, "login").mockResolvedValue({ session_token: "demo", actor: me });
    vi.spyOn(platformApi, "getMe").mockResolvedValue({ actor: me });
    vi.spyOn(v55Api, "home").mockResolvedValue(home);
    vi.spyOn(v55Api, "links").mockResolvedValue([]);
    vi.spyOn(memory, "accessShelf").mockResolvedValue({ shelf: emptyShelf(), notesChanged: false });
    if (offline) {
      vi.mocked(platformApi.getMe).mockRejectedValueOnce(new Error("Failed to fetch"));
      vi.spyOn(platformApi, "listThreads").mockResolvedValue({ items: [] });
      vi.spyOn(platformApi, "listProfiles").mockResolvedValue({ items: [] });
      vi.spyOn(platformApi, "getSocialFeed").mockResolvedValue({
        items: [], available_tags: [], tag: null, tab: "for_you",
      });
      vi.spyOn(platformApi, "listWorkspaceTasks").mockResolvedValue({ items: [], pending_decision_count: 0 });
    }
    return mount(createElement(App), offline);
  }
  async function authenticate(view: Host, mode: "login" | "register", handle: string = me.handle) {
    const fill = async (field: string, value: string) => {
      const input = view.find("input", mode + "-" + field + "-input");
      input.value = value;
      await view.emit("input", input);
    };
    if (mode === "register") {
      await view.click("注册新账号");
      await fill("name", me.display_name);
    }
    await fill("handle", handle);
    await fill("password", "test-pass");
    await view.click(mode + "-submit-btn");
  }
  it("waits for admission during refresh and discards a late reply after reconnect", async () => {
    const late = Promise.withResolvers<Response>();
    let loads = 0;
    const view = await openApp(false, async () => {
      if (++loads === 2) return late.promise;
      return Response.json({ region: "cn", admission: loads === 1 ? "open" : "closed" });
    });
    await authenticate(view, "register");
    expect(view.find("button", "register-submit-btn").attributes).toHaveProperty("disabled");
    expect(platformApi.register).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(view.find("button", "刷新注册状态")).toBeDefined();
    await act(async () => late.resolve(Response.json({region: "cn", admission: "open"})));
    expect(view.find("button", "register-submit-btn").attributes).toHaveProperty("disabled");
    expect(view.find("button", "刷新注册状态")).toBeDefined();
  });
  it.each([{}, {region: "cn"}, {region: "us", admission: "unknown"}, {region:"other", admission:"open"}])(
    "blocks incomplete site information and permits an explicit retry for %j", async payload => {
      let info: object = payload;
      const view = await openApp(false, async () => Response.json(info));
      await authenticate(view, "register");
      expect(platformApi.register).not.toHaveBeenCalled();
      expect(view.find("button", "register-submit-btn").attributes).toHaveProperty("disabled");
      info = {region: "cn", admission: "invite"};
      await view.click("重新核对");
      expect(view.find("input", "register-invite-input")).toBeDefined();
      expect(view.find("button", "register-submit-btn").attributes).toHaveProperty("disabled");
      info = {region: "cn", admission: "open"};
      await view.click("注册新账号");
      expect(view.find("button", "register-submit-btn").attributes).not.toHaveProperty("disabled");
    },
  );
  it.each(["login","register"] as const)("clears unfinished %s fields when the active actor changes", async draft => {
    const view = await openApp();
    await authenticate(view, "login");
    await view.click("登录其他账号");
    await view.click(draft === "login" ? "已有账号登录" : "注册新账号");
    const fields = draft === "register" ? ["handle","name","password"] : ["handle","password"];
    for (const field of fields) {
      const input = view.find("input", draft + "-" + field + "-input");
      input.value = "previous-draft";
      await view.emit("input", input);
    }
    const actor = { ...me, actor_id: "user-b", handle: "other_user" };
    const next = draft === "login" ? "register" : "login";
    vi.mocked(platformApi[next]).mockResolvedValue({ session_token: "other", actor });
    vi.mocked(platformApi.getMe).mockResolvedValue({ actor });
    if (next === "login") await view.click("已有账号登录");
    await authenticate(view, next, actor.handle);
    expect(platformApi[next]).toHaveBeenCalledWith(expect.objectContaining({handle: actor.handle}));
    await view.click("登录其他账号");
    await view.click(draft === "login" ? "已有账号登录" : "注册新账号");
    for (const field of fields) {
      expect(view.find("input", draft + "-" + field + "-input").value).toBe("");
    }
  });
  it("blocks registration on a failed region lookup but still allows existing users to sign in", async () => {
    const view = await openApp(false, false);
    await authenticate(view, "register");
    expect(view.find("button", "register-submit-btn").attributes).toHaveProperty("disabled");
    expect(platformApi.register).not.toHaveBeenCalled();
    expect(view.find("button", "已有账号登录")).toBeDefined();
    await view.click("已有账号登录");
    await authenticate(view, "login");
    expect(platformApi.getMe).toHaveBeenCalled();
    expect(view.find("main", "opportunity-home")).toBeDefined();
  });
  it.each(["login", "register"] as const)("closes the original %s dialog after verification even if workspace loading fails", async (mode) => {
    const view = await openApp();
    await authenticate(view, mode);
    expect(platformApi.getMe).toHaveBeenCalled();
    expect(view.find("main", "opportunity-home")).toBeDefined();
    expect(view.nodes().some((node) => node.attributes["data-testid"] === "register-modal")).toBe(false);
    expect(platformApi.listAccounts).not.toHaveBeenCalled();
    await view.click("登录其他账号");
    expect(view.find("button", "已有账号登录")).toBeDefined();
  });
  it("keeps project access in settings and revokes only the displayed grant", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    await view.click("rail-im");
    const main = {...me, kind: "bot" as const, actor_id: "writer"};
    vi.spyOn(platformApi, "draftAgents").mockResolvedValue({agents: [main], selected: main.actor_id});
    const data = {main, bots: [{actor_id: "codex", display_name: "Codex", oar_runtime_family: "codex"}],
      devices: [{device_id:"pc", device_label:"电脑",online:true}], scopes: []};
    const settings = vi.spyOn(platformApi, "projectReviews").mockResolvedValueOnce({...data, scopes: [
      {grant_id:"g1", task_id:null, bot_id:"codex", device_id:"pc", directory:"/work/product", expires_at:at(0)},
    ]}).mockResolvedValue(data);
    expect(view.find("div", "home-composer-card").nodes().some(n => n.tagName === "SELECT")).toBe(false);
    await view.click("主 Agent 设置");
    expect(view.find("div", "/work/product")).toBeDefined();
    await view.click("撤销授权");
    expect(settings).toHaveBeenLastCalledWith({action:"revoke", grant_id:"g1"});
    expect(view.nodes().some(n => n.textContent === "/work/product")).toBe(false);
  });

  it("clears the submitted draft on acknowledgement even if subsequent reads fail", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    await view.click("rail-im");
    const text = view.find("textarea", "home-composer-input");
    expect(view.nodes().some(n => n.attributes["data-testid"]?.startsWith("home-collab-mode"))).toBe(false);
    text.value = "已发出的任务";
    await view.emit("input", text);
    await view.click("home-composer-send-btn");
    expect(fetch).toHaveBeenCalledWith("/v1/platform/im/threads/new-task/messages",
      expect.objectContaining({ body: expect.not.stringContaining("collab_execution_mode") }));
    await view.click("sidebar-new-task-home-btn");
    expect(view.find("textarea", "home-composer-input").value).toBe("");
  });
  it("drops the previous actor's project route, body and pending file on account switch", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    vi.mocked(v55Api.links).mockResolvedValue([{ ...project, needsAction: false }]);
    vi.mocked(v55Api.home).mockResolvedValue({ ...home, projects: [project] });
    await view.click("rail-im");
    const text = view.find("textarea", "home-composer-input");
    text.value = "上个账号的草稿";
    await view.emit("input", text);
    const file = new File(["private"], "私人文件.txt");
    await view.emit("change", Object.assign(view.find("div", "home-composer-card").find("input"), { files: [file] }));
    const reading = Promise.withResolvers<string>();
    const read = vi.spyOn(clientUtils, "readFileAsBase64").mockReturnValue(reading.promise);
    const upload = vi.spyOn(platformApi, "uploadFile");
    await view.click("home-composer-send-btn");
    expect(read).toHaveBeenCalledWith(file);
    await view.click(project.title);
    expect(view.find("h1", project.title)).toBeDefined();
    await view.click("登录其他账号");
    await view.click("已有账号登录");
    const actor = { ...me, actor_id: "user-b", handle: "willow" };
    vi.mocked(platformApi.login).mockResolvedValue({ session_token: "other", actor });
    vi.mocked(platformApi.getMe).mockResolvedValue({ actor });
    vi.mocked(v55Api.links).mockResolvedValue([]);
    vi.mocked(v55Api.home).mockResolvedValue(home);
    await authenticate(view, "login", actor.handle);
    await act(async () => reading.resolve("cHJpdmF0ZQ=="));
    expect(upload).not.toHaveBeenCalled();
    expect(view.find("h1", "今天可以一起做什么？")).toBeDefined();
    await view.click("rail-im");
    expect(view.find("textarea", "home-composer-input").value).toBe("");
    expect(view.nodes().some((node) => node.textContent === file.name)).toBe(false);
  });
  let receiveChange: () => void;
  const broadcast = vi.fn();
  async function opportunities(result: V55Home | Error, initialProjectId = "") {
    broadcast.mockClear();
    vi.stubGlobal("BroadcastChannel", class {
      postMessage = broadcast;
      set onmessage(listener: () => void) { receiveChange = listener; }
      close = noop;
    });
    let shelf = saved;
    vi.spyOn(memory, "accessShelf").mockImplementation(async (_scope, change) => {
      const before = shelf.notes;
      if (change) shelf = changeShelf(shelf, change);
      return { shelf, notesChanged: before !== shelf.notes };
    });
    const query = vi.spyOn(v55Api, "home");
    if (result instanceof Error) query.mockRejectedValue(result);
    else query.mockResolvedValue(result);
    return mount(createElement(OpportunityHome, { me, apiBaseUrl: "", initialProjectId, onOpenPlaza: noop }));
  }

  it("isolates drafts and rejects a late page when switching between circles", async () => {
    const view = await openApp();
    const joined = ["杭州", "上海"].map((city) => ({
      circle_id: city, slug: city, title: city + "网球", geo_city: city, monogram: "", mineral_tone: "slate" as const,
      creator_handle: me.handle, creator_display_name: me.display_name, manifesto: "", domain_tags: ["网球"],
      steward_bot_handle: null, steward_bot_display_name: "", steward_rules_zh: "", member_count: 2,
      post_count: 0, essence_count: 0, viewer_pairing_count: 0, active_pairing_count: 0,
      steward_intercepted_7d: 0, steward_paired_7d: 0, steward_whisper_zh: "", joined_by_me: true,
      managed: true, my_role: "member" as const, my_reputation_score: null, created_at: at(0), updated_at: at(0),
    }));
    vi.spyOn(platformApi, "listCircles").mockResolvedValue({ joined, discover: [], total: 2 });
    const goals = joined.map(c => ({ ...draftGoal(c.title + "草稿"), id: "same-local-id", circleId: c.circle_id }));
    vi.mocked(memory.accessShelf).mockResolvedValue({ shelf: { ...emptyShelf(), goals }, notesChanged: false });
    const late = Promise.withResolvers<V55Home>();
    const page = (circleId: string): V55Home => ({
      ...home, discovery: { ...home.discovery, circleId, opportunities: [], intents: [],
        nextCursor: circleId === "杭州" ? "hz-next" : null },
    });
    let legacyServer = false;
    const requests = vi.mocked(v55Api.home).mockImplementation(async (cursor, circleId) => {
      if (legacyServer || !circleId) return home;
      return cursor ? late.promise : page(circleId);
    });
    await authenticate(view, "login");
    const choose = async (id: string) => {
      const picker = view.find("select", "切换机会圈子");
      picker.value = id;
      await view.emit("change", picker);
    };
    await choose("杭州");
    expect(view.find("strong", "杭州网球草稿")).toBeDefined();
    await view.click("更多可能");
    expect(v55Api.home).toHaveBeenLastCalledWith("hz-next", "杭州");
    await choose("上海");
    expect(v55Api.home).toHaveBeenLastCalledWith(undefined, "上海");
    await act(async () => late.resolve(page("杭州")));
    expect(view.find("strong", "上海网球草稿")).toBeDefined();
    expect(view.nodes().some(n => n.textContent === "杭州网球草稿")).toBe(false);
    expect(view.nodes().filter(n => n.attributes["aria-label"] === "刷新合作机会").length).toBe(1);
    legacyServer = true;
    requests.mockClear();
    const expectBlocked = () => {
      expect(view.find("p", "服务端未确认当前圈子，已停止显示和发布。请刷新后再试。")).toBeDefined();
      expect(view.nodes().some(n => n.textContent === op.title)).toBe(false);
      expect(view.nodes().some(n => n.attributes["data-testid"] === "opportunity-card")).toBe(false);
    };
    await view.click("刷新合作机会");
    expect(requests.mock.calls).toEqual([[undefined, "上海"]]);
    expectBlocked();
    await act(async () => timers.get(15000)?.());
    expect(requests.mock.calls).toEqual([[undefined, "上海"], [undefined, "上海"]]);
    expectBlocked();
    const hub = vi.spyOn(platformApi, "circleHub").mockResolvedValue({
      circles: [], listings: [], recommendations: [], notices: [],
    });
    const legacy = vi.spyOn(platformApi, "getCircleDetail");
    await view.click("广场动态");
    expect(view.find("select", "plaza-circle-select").options.map(o => o.attributes.value)).toEqual([""]);
    await view.click("sidebar-circle-上海");
    expect(view.find("main", "circle-hub")).toBeDefined();
    expect(hub).toHaveBeenCalledWith({ kind: "view", circleId: "上海" });
    expect(legacy).not.toHaveBeenCalled();
  });

  it("sends scoped goals to the circle endpoint and only associates same-circle acknowledgements", async () => {
    const goal = { ...draftGoal("私人草稿", intent), circleId: "hz" };
    const shared = sharedGoal(goal, { ...intent.sharing, audience: "circle", target: "hz" });
    const other = { ...intent, ...shared, circleId: "sh" };
    expect(publishedGoalId(shared, [other])).toBeUndefined();
    const mine = { ...intent, ...shared, intentId: "mine-hz" };
    expect(publishedGoalId(shared, [other, mine])).toBe(mine.intentId);
    const request = vi.fn(async () => Response.json({ ...home, discovery: {
      ...home.discovery, circleId: "hz", intents: [mine], opportunities: [],
    } }));
    vi.stubGlobal("fetch", request);
    await v55Api.act({ kind: "save", intent: shared });
    expect(request).toHaveBeenCalledWith("/v1/platform/collaboration/circle?circleId=hz", expect.objectContaining({
      method: "POST", body: JSON.stringify({ kind: "save", intent: shared }),
    }));
    expect(JSON.stringify(request.mock.calls)).not.toContain("私人草稿");
  });

  it("keeps a long chat draft and open authorization sheet through polling and manual failures", async () => {
    const view = await opportunities({ ...home, projects: [{ ...project, phase: "proposal", artifact: null }] }, project.id);
    const chat = view.find("textarea");
    const body = "草稿\n".repeat(500);
    chat.value = body;
    await view.emit("input", chat);
    await view.click("授权我的助手");
    const sheet = view.find("dialog");
    vi.mocked(v55Api.home).mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("503"));
    await act(async () => timers.get(3500)?.());
    expect(view.find("p", "offline")).toBeDefined();
    await view.click("刷新合作机会");
    expect(view.find("p", "503")).toBeDefined();
    expect(view.find("textarea")).toBe(chat);
    expect(chat.value).toBe(body);
    expect(view.find("dialog")).toBe(sheet);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(view.nodes().some((node) => node.attributes.role === "alert")).toBe(false);
    expect(view.find("textarea").value).toBe(body);
    expect(view.find("dialog")).toBe(sheet);
  });

  it("retains the original idea from an offline start through recovery, new matches and another outage", async () => {
    const view = await opportunities(new Error("offline"));
    const input = view.find("input", "我的目标原话");
    const idea = "想一起做一场活动";
    input.value = idea;
    await view.emit("input", input);
    vi.mocked(v55Api.home).mockResolvedValueOnce({ ...home, discovery: { ...home.discovery, opportunities: [] } });
    await view.click("刷新合作机会");
    const online = view.find("input", "我的目标原话");
    expect(online.value).toBe(idea);
    await act(async () => timers.get(15000)?.());
    expect(view.find("p", "offline")).toBeDefined();
    expect(view.find("input", "我的目标原话")).toBe(online);
    vi.mocked(v55Api.home).mockResolvedValueOnce(home);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(view.find("input", "我的目标原话").value).toBe(idea);
    expect(view.find("h2", op.title)).toBeDefined();
  });

  it("marks a reminder seen only after an invitation succeeds, never on preview, cancel or failure", async () => {
    const view = await opportunities(home);
    const post = vi.spyOn(v55Api, "act").mockRejectedValueOnce(new Error("拒绝"))
      .mockResolvedValueOnce({ ...home, projects: [{ ...project, phase: "invited", artifact: null }] });
    const seen = () => vi.mocked(memory.accessShelf).mock.calls.filter(([, change]) => change?.kind === "seen");
    expect(view.find("p", note.reason).attributes.class).toBe("v55-pre");
    await view.click("预览重联邀请");
    await view.click("关闭");
    await view.click("预览重联邀请");
    expect(post).not.toHaveBeenCalled();
    expect(seen()).toHaveLength(0);
    await view.click("发出邀请");
    expect(view.find("p", "拒绝")).toBeDefined();
    expect(seen()).toHaveLength(0);
    await view.click("发出邀请");
    expect(seen()).toEqual([[shelfScope("", me.actor_id), { kind: "seen", opportunityId: op.opportunityId, peerKey }]]);
  });

  it("dismisses only this reminder on explicit skip", async () => {
    const view = await opportunities(home);
    await view.click("这次略过");
    expect(memory.accessShelf).toHaveBeenCalledWith(shelfScope("", me.actor_id),
      { kind: "seen", peerKey, opportunityId: op.opportunityId });
    expect(view.nodes().some((node) => node.textContent === "预览重联邀请")).toBe(false);
  });

  it.each(["预览重联邀请", "记下欣赏理由"])("closes an open %s after another tab forgets the peer", async (button) => {
    const view = await opportunities(home);
    await view.click(button);
    const editor = view.find("textarea");
    editor.value = "未保存的内容";
    await view.emit("input", editor);
    const shelf = changeShelf(saved, { kind: "forget", peerKey });
    vi.mocked(memory.accessShelf).mockResolvedValue({ shelf, notesChanged: false });
    await act(async () => receiveChange());
    expect(view.nodes().some((node) => node.tagName === "DIALOG")).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();
    await view.click("记下欣赏理由");
    expect(view.find("textarea").value).toBe("");
    expect(view.find("label", "我曾忘记这位伙伴，愿意从现在重新记录。")).toBeDefined();
  });

  it("broadcasts actual archive changes once and never echoes reads or unchanged polls", async () => {
    const view = await opportunities({ ...home, projects: [project] });
    expect(broadcast).toHaveBeenCalledExactlyOnceWith("changed");
    await view.click("刷新合作机会");
    await act(async () => receiveChange());
    expect(broadcast).toHaveBeenCalledTimes(1);
    vi.mocked(v55Api.home).mockResolvedValue({ ...home, projects: [project, { ...project, id: "new" }] });
    await view.click("刷新合作机会");
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it("resets pagination to find a linked opportunity and selects it ahead of unrelated cards", async () => {
    const other = { ...op, opportunityId: "other", title: "另一条机会" };
    const first = { ...home, projects: [project], discovery: {
      ...home.discovery, opportunities: [other, op], nextCursor: "second",
    } };
    const view = await opportunities(first);
    vi.mocked(v55Api.home).mockImplementation(async (cursor) => cursor
      ? { ...first, discovery: { ...home.discovery, opportunities: [other] } } : first);
    await view.click("更多可能");
    await view.click("邀请与项目");
    await view.click(project.title);
    expect(v55Api.home).toHaveBeenLastCalledWith("second");
    await view.click("查看来源机会");
    expect(v55Api.home).toHaveBeenLastCalledWith(undefined);
    expect(view.find("h2").textContent).toBe(op.title);
  });

  it.each([false, true])("expands the sixth link and counts filtered results (results = %s)", async (results) => {
    const onOpen = vi.fn();
    const rooms = Array.from({ length: 6 }, (_, index) => ({
      ...project, id: String(index), title: "项目" + String(index), needsAction: false,
      phase: index === 0 ? "chat" as const : project.phase,
    }));
    vi.spyOn(v55Api, "links").mockResolvedValue(rooms);
    const view = await mount(createElement(CollaborationLinks, { onOpen, results }));
    const hasExpand = () => view.nodes().some((node) => node.attributes["aria-expanded"] === "false");
    expect(hasExpand()).toBe(!results);
    if (!results) {
      expect(view.nodes().some((node) => node.textContent === "项目5")).toBe(false);
      await view.click("查看全部（共 6 项）");
    }
    await view.click("项目5");
    expect(onOpen).toHaveBeenCalledWith("5");
    if (!results) {
      await view.click("收起");
      expect(hasExpand()).toBe(true);
    }
  });

  it("keeps text, mode and the actual pending File across modules and a failed upload", async () => {
    const file = new File(["hello"], "合作方案.txt");
    const read = vi.spyOn(clientUtils, "readFileAsBase64").mockResolvedValue("aGVsbG8=");
    const view = await openApp();
    await authenticate(view, "login");
    await view.click("rail-im");
    const text = view.find("textarea", "home-composer-input");
    text.value = "第一行\n第二行";
    await view.emit("input", text);
    const picker = Object.assign(view.find("div", "home-composer-card").find("input"), { files: [file] });
    await view.emit("change", picker);
    await view.click("rail-plaza");
    await view.click("rail-workspace");
    await view.click("rail-im");
    expect(view.children[0]?.attributes["data-mobile-im-view"]).toBe("chat");
    expect(view.find("textarea", "home-composer-input").value).toBe("第一行\n第二行");
    await view.click("home-composer-send-btn");
    expect(read.mock.calls[0]?.[0]).toBe(file);
    expect(view.find("span", file.name)).toBeDefined();
    await view.click("清空草稿");
    expect(view.find("textarea", "home-composer-input").value).toBe("");
    expect(view.nodes().some((node) => node.textContent === file.name)).toBe(false);
  });

  it("uses the primary theme for setup and derives edited task titles from the actual prompt", async () => {
    const submit = vi.fn(async () => {});
    const view = await mount(createElement(FirstRunOnboardingModal, {
      open: true, initialStep: 2, runnerOnline: false, localRuntimes: [],
      onSkip: noop, onOpenSetupWizard: noop, onViewShowcase: noop, onSubmitTask: submit, onOpenIntakeSetup: noop,
    }));
    expect(view.find("button", "first-run-open-intake-setup-btn").attributes.class).toMatch(/\bprimary\b/);
    const prompt = view.find("textarea", "first-run-task-input");
    prompt.value = "整理会议纪要";
    await view.emit("input", prompt);
    await view.click("first-run-submit-task-btn");
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ title: prompt.value }));
  });

  it("keeps a private plaza post and its screening settings across tab switches", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    const openFeed = async () => {
      await view.click("rail-plaza");
      if (view.nodes().some((node) => node.attributes["data-testid"] === "opportunity-home")) {
        await view.click("广场动态");
      }
    };
    await openFeed();
    const body = view.find("textarea", "plaza-body-input");
    body.value = "未发布的合作草稿";
    await view.emit("input", body);
    await view.click("plaza-screening-toggle");
    const rules = view.find("input", "plaza-screening-reject-input");
    rules.value = "不接急单";
    await view.emit("input", rules);
    await view.click("rail-workspace");
    await openFeed();
    expect(view.find("textarea", "plaza-body-input").value).toBe(body.value);
    expect(view.find("input", "plaza-screening-reject-input").value).toBe(rules.value);
    await view.click("plaza-publish-btn"); // the fixture returns HTTP 503
    expect(view.find("textarea", "plaza-body-input").value).toBe(body.value);
    await view.click("rail-im");
    await view.click("rail-plaza");
    await view.click("登录其他账号");
    await view.click("已有账号登录");
    const actor = { ...me, actor_id: "user-b", handle: "willow" };
    vi.mocked(platformApi.login).mockResolvedValue({ session_token: "other", actor });
    vi.mocked(platformApi.getMe).mockResolvedValue({ actor });
    await authenticate(view, "login", actor.handle);
    await openFeed();
    expect(view.find("textarea", "plaza-body-input").value).toBe("");
    expect(view.find("button", "plaza-screening-toggle").attributes["aria-pressed"]).toBe("false");
  });

  const upload = {
    upload_id: "upload-id", filename: "明细.txt", byte_length: 3, mime_type: "text/plain", sha256: "hash",
    is_image: false, url: "/attachment", thread_id: null, created_at: at(0),
  } as const;
  it("stages the complete upload before opening the main DM, then reuses it on a send retry", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    const create = vi.spyOn(platformApi, "openMainAgent").mockRejectedValueOnce(new Error("私聊回包丢失"));
    const send = vi.spyOn(platformApi, "sendMessage").mockRejectedValueOnce(new Error("中断"));
    const read = vi.spyOn(clientUtils, "readFileAsBase64").mockResolvedValue("YWJj");
    const put = vi.spyOn(platformApi, "uploadFile")
      .mockRejectedValueOnce(new Error("上传失败")).mockResolvedValue({ upload });
    await view.click("rail-im");
    const select = (files: File[]) => view.emit("change",
      Object.assign(view.find("div", "home-composer-card").find("input"), { files }));
    await select([new File([new Uint8Array(2 * 1024 * 1024 + 1)], "太大.txt")]);
    await view.click("home-composer-send-btn");
    expect(read).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    await view.click("清空草稿");
    await select([new File(["abc"], upload.filename)]);
    await view.click("home-composer-send-btn");
    expect(create).not.toHaveBeenCalled();
    expect(put.mock.calls[0]?.[0].thread_id).toBeFalsy();
    await view.click("home-composer-send-btn");
    await view.click("home-composer-send-btn");
    await view.click("home-composer-send-btn");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
    expect(put).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it.each(["Failed to fetch", "Load failed"])("keeps a new task and explains how to retry after %s", async (failure) => {
    const view = await openApp();
    await authenticate(view, "login");
    await view.click("rail-im");
    const text = view.find("textarea", "home-composer-input");
    text.value = "汇总本周销量";
    await view.emit("input", text);
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError(failure));
    await view.click("home-composer-send-btn");
    expect(view.find("textarea", "home-composer-input").value).toBe("汇总本周销量");
    expect(view.nodes().some((node) => node.textContent.includes("草稿已保留") && node.textContent.includes("网络恢复后重试"))).toBe(true);
    expect(view.nodes().some((node) => node.textContent.includes(failure))).toBe(false);
    await view.click("home-composer-send-btn");
    expect(fetch).toHaveBeenCalledWith("/v1/platform/im/threads/new-task/messages",
      expect.objectContaining({ body: expect.stringContaining("汇总本周销量") }));
  });

  it("distinguishes a transport failure from a server rejection or cancellation", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ error: { message: "需要本人确认" } }, { status: 403 }))
      .mockRejectedValueOnce(new DOMException("用户取消", "AbortError")));
    await expect(v55Api.home()).rejects.toThrow(/网络/);
    await expect(v55Api.home()).rejects.toMatchObject({ status: 403, message: "需要本人确认" });
    await expect(v55Api.home()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reports each omitted file when the six-file limit is reached in multiple selections", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    await view.click("rail-im");
    const pick = (files: File[]) => view.emit("change",
      Object.assign(view.find("div", "home-composer-card").find("input"), { files }));
    await pick(Array.from({ length: 5 }, (_, i) => new File(["abc"], "文件" + i)));
    await pick([new File(["x"], "第六份"), new File(["y"], "第七份")]);
    expect(view.find("span", "第六份")).toBeDefined();
    expect(view.nodes().some((node) => node.textContent.includes("未加入") && node.textContent.includes("第七份"))).toBe(true);
  });

  it("keeps pending uploads in Saved Messages across tabs and discards them on account switch", async () => {
    const view = await openApp();
    vi.spyOn(platformApi, "listThreads").mockResolvedValue({ items: [{
      thread_id: "saved", thread_kind: "direct", handle: null, title: "我的收藏", subtitle: "", description: "",
      avatar_hue: 240, avatar_emoji: "", workspace_label: null, source_project_dir: null, is_public: false,
      is_saved_messages: true, bot_mode: "smart", collab_mode: "off", reviewer_bot_handle: null,
      peer_actor: null, member_count: 1, members: [], unread_count: 0, unread_mention_count: 0, pinned: false,
      muted: false, pending_decision_count: 0, last_message: null, last_message_at: at(0), created_at: at(0),
    }] });
    await authenticate(view, "login");
    vi.spyOn(clientUtils, "readFileAsBase64").mockResolvedValue("YWJj");
    const deferred = Promise.withResolvers<{upload: typeof upload}>();
    vi.spyOn(platformApi, "uploadFile").mockReturnValue(deferred.promise);
    const openSaved = async () => { await view.click("rail-im"); await view.click("sidebar-saved-shortcut-btn"); };
    await openSaved();
    await view.emit("change", Object.assign(view.find("input", "file-upload-input"), {
      files: [new File(["abc"], upload.filename)],
    }));
    await view.click("rail-plaza");
    await act(async () => deferred.resolve({ upload }));
    await openSaved();
    expect(view.find("span", upload.filename)).toBeDefined();
    await view.click("rail-plaza");
    await view.click("登录其他账号");
    await view.click("已有账号登录");
    const actor = { ...me, actor_id: "user-b", handle: "willow" };
    vi.mocked(platformApi.login).mockResolvedValue({ session_token: "other", actor });
    vi.mocked(platformApi.getMe).mockResolvedValue({ actor });
    await authenticate(view, "login", actor.handle);
    await openSaved();
    expect(view.nodes().some((node) => node.textContent === upload.filename)).toBe(false);
  });

  it("renders a failed offline boot with stable hooks and retries on reconnect", async () => {
    const view = await openApp(true);
    expect(view.find("button", "重试连接")).toBeDefined();
    expect(platformApi.getMe).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(platformApi.getMe).toHaveBeenCalledTimes(2);
    expect(view.find("main", "opportunity-home")).toBeDefined();
  });

  it("keeps the offline status above the same workspace across network changes", async () => {
    const view = await openApp();
    await authenticate(view, "login");
    const home = view.find("main", "opportunity-home");
    const shell = view.children[0];
    if (!shell) throw new Error("Missing workspace before disconnect");
    expect(shell.attributes.class).toContain("bc-shell");
    await act(async () => { window.dispatchEvent(new Event("offline")); });
    const badge = view.find("div", "offline-status-badge");
    expect(badge.attributes.role).toBe("status");
    expect(badge.attributes["aria-live"]).toBe("polite");
    expect(badge.textContent).toContain("网络恢复后自动重连");
    expect(view.children.indexOf(badge)).toBe(0);
    expect(view.children.indexOf(shell)).toBe(1);
    expect(view.find("main", "opportunity-home")).toBe(home);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(view.nodes().some(node => node.attributes["data-testid"] === "offline-status-badge")).toBe(false);
    expect(view.children.indexOf(shell)).toBe(0);
    expect(view.find("main", "opportunity-home")).toBe(home);
  });
});
