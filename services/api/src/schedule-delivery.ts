import { createHash } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { silenceGroupDelivery } from "./group-interactions.js";
import type { PlatformStore } from "./platform-store.js";

function denied(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, message);
}

function mainAgent(store: PlatformStore, owner: string) {
  if (store.getActorById(owner)?.kind !== "human") denied("需要本人授权。");
  const agent = store.projectReviews.main(owner);
  if (!agent) denied("主 Agent 不可用，请检查授权。");
  return agent;
}

export function deliveryScope(store: PlatformStore, owner: string, target: string, mainId: string): string {
  if (mainAgent(store, owner).actor_id !== mainId) denied("主 Agent 已变更，请重新授权。");
  const group = store.getThreadSummaryForActor(target, owner);
  const multi = group.members.filter(m=>m.kind==="human").length >= 3;
  if (group.thread_kind !== "group" || group.is_public || group.is_read_only ||
      (store.inbox.enabled && !store.inbox.managed(target)) ||
      !group.members.some(m => m.actor_id === mainId) ||
      group.members.some(m => ((!multi || m.kind!=="human") && store.isBlockedEitherDirection(owner, m.actor_id)) ||
        store.isBlockedEitherDirection(mainId, m.actor_id))) {
    denied("接收群或群成员权限已变更，请重新确认。");
  }
  // Bind consent to the actual audience, independent of the display name and
  // order in the member list. Do not store other members' identities in a plan.
  const ids = group.members.map(m => [m.actor_id, m.joined_at] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash("sha256").update(JSON.stringify([owner, mainId, target, ids])).digest("hex");
}

export function checkDelivery(store: PlatformStore, owner: string, target: string, mainId: string): void {
  deliveryScope(store, owner, target, mainId);
}

// A scheduled report is plain text, never a request to another bot. Use the
// same mention and slash-command escaping as an owner-reviewed private draft.
function plainText(text: string) {
  return text.replace(/(^|[^\w@])@(?=[a-zA-Z0-9_]{2})/gu, "$1＠")
    .replace(/(^|\s)\/(?=[a-zA-Z0-9_\u4e00-\u9fff-])/gu, "$1／");
}

function send(store: PlatformStore, threadId: string, senderActorId: string, body: string, key: string) {
  try {
    // IM stores the intent fingerprint and message ID together. A retry of
    // this delivery reads the original receipt and never allocates a new seq.
    return store.sendMessage({
      threadId, senderActorId, body: plainText(body), clientMessageId: key, excerptReceipt: true,
    }).message.message_id;
  } catch (error) {
    if (error instanceof BotCampApiError) throw error;
    if (error instanceof Error && "errcode" in error && (error.errcode === 5 || error.errcode === 6)) {
      throw Object.assign(new Error("消息服务忙，稍后重试。"), { retryable: true });
    }
    throw Object.assign(new Error("无法确认投递结果，请先核对消息。"), { uncertain: true });
  }
}

export function notifySchedule(
  store: PlatformStore, owner: string, scheduleId: string, runId: string, summary: string, key: string,
): string {
  return store.runAtomicTransaction(() => {
    const agent = mainAgent(store, owner);
    const { thread, memberActorIds } = store.createOrGetDirectThread(owner, agent.handle);
    if (thread.thread_kind !== "direct" || thread.is_agent_task || memberActorIds.length !== 2 ||
        !memberActorIds.includes(owner) || !memberActorIds.includes(agent.actor_id)) {
      denied("需要本人和主 Agent 的私聊。");
    }
    const brief = Array.from(summary.trim()).slice(0, 180).join("");
    const body = brief + "\n[定时任务:" + scheduleId + ":" + runId + "]";
    return send(store, thread.thread_id, agent.actor_id, body, "schedule:private:" + key);
  });
}

export function deliverSchedule(
  store: PlatformStore, owner: string, target: string, mainId: string, body: string, key: string,
): string {
  return store.runAtomicTransaction(() => {
    checkDelivery(store, owner, target, mainId);
    if (/\[定时任务:|#agent(?:\/|\b)|\/v1\/platform\/(?:workspace|schedules|uploads|im)\//iu.test(body)) {
      denied("正文含有私人链接，已停止自动发送。");
    }
    const id = send(store, target, mainId, body, "schedule:group:" + owner + ":" + key);
    // Some main Agents are shared. Attribute notification eligibility to
    // the principal who authorized the schedule, even for a shared Agent.
    silenceGroupDelivery(store.getDatabaseHandle(), id, target, owner);
    return id;
  });
}
