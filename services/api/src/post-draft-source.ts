import { createHash } from "node:crypto";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import { resolveOarRuntimeCatalogEntry } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";

export interface PostDraftSource {
  readonly key: string;
  readonly intentId: string;
  readonly jobId: string;
  readonly deviceId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly kind: "progress" | "recruit";
  readonly body: string;
}

type Binding = Pick<PostDraftSource, "key" | "jobId" | "deviceId" | "agentId" | "intentId">;
type Intent = {
  intent_id: string; kind: string; status: string; entry_tier: string | null;
  title: string; summary: string; updated_at: string;
};

// The device, actor, runtime and times come from the job, never the submitted
// notebook. An offline device remains paired. An unpaired one loses access.
const binding = `
  FROM runner_bot_jobs j
  JOIN platform_cli_memory_state s ON s.owner_actor_id=j.owner_actor_id AND s.memory_thread_id=j.thread_id
  JOIN platform_actors a ON a.actor_id=j.bot_actor_id AND a.owner_actor_id=j.owner_actor_id
    AND a.kind='bot' AND a.bot_engine='local_oar' AND a.oar_runtime_family=j.oar_runtime_family
  JOIN im_members m ON m.thread_id=j.thread_id AND m.actor_id=j.owner_actor_id
  JOIN im_members b ON b.thread_id=j.thread_id AND b.actor_id=j.bot_actor_id
  JOIN platform_paired_device_credentials d ON d.device_id=j.claimed_by_device_id
    AND d.owner_actor_id=j.owner_actor_id AND d.revoked_at IS NULL
  WHERE j.owner_actor_id=? AND j.job_kind='memory_pulse' AND j.status='completed'
    AND j.terminal_action='complete' AND j.terminal_receipt_sha256 IS NOT NULL`;
const notes = `SELECT intent_id,kind,status,entry_tier,title,summary,updated_at
  FROM platform_cli_memory_intents WHERE owner_actor_id=?`;

function fingerprint(text: string) {
  const key = text.normalize("NFKC").replace(/[\p{P}\s]+/gu, "").toLowerCase();
  return createHash("sha256").update(key).digest("hex");
}

// Select a self-contained, factual clause. Never copy prompts, evidence, paths,
// notes about other people or a whole notebook into a draft.
const identifier = /[\r\n<>@/\\=`[\]{}]|\d{7}|[a-z0-9_-]{20}|私钥|密码|口令|密钥|凭证|脱敏|secret|token|password|cookie|bearer|credential|redact/iu;
const confidential = /私聊|会话|原文|报价|预算|合同|电话|住址|邮箱|隐私|机密|保密|内部|禁止|仅本人|朋友说|他说|她说|private|confidential|do not share/iu;
const withheld = /(?:不|未|勿|别|仅限|拒绝|避免|停止|撤回).{0,5}(?:公开|分享|发帖|发布|外传|外发|对外)|别发|勿发|不要发/u;
const uncertain = /[?？]|取消|暂停|停止|不再|不想|不招|不需要|无需|不打算|请勿|别招|如果|假如|建议|考虑|可能|或许|预计|计划|准备|假设|待定|能否|是否|争取|即将|将要|还要|似乎|\b(?:not|might|could|should|planning|will|would)\b/iu;
const pending = /(?:尚未|没有|并未|还没|未|没|想要|需要|明天|希望|快要|即将|无法|尚待|还需|预计|将于|尚需).{0,10}(?:完成|实现|上线|发布|交付|开源|做好|定稿|拍完|剪完|招募|征集|找|邀请)/u;
const progress = /(?:已经?|刚刚?|顺利|成功)(?:完成|实现|上线|发布|交付|做完|做好|拍完|拍好|剪完|定稿|推出|通过|开源)|(?:完成|实现|上线|发布|交付|做完|做好|拍完|拍好|剪完|定稿|推出|开源)了|\b(?:shipped|launched|released|completed|published)\b/iu;
const recruiting = /(?:招募|征集|招[几一两三四五六七八九十\d]|寻求|寻找|想找|希望找|想请|邀请).{0,20}(?:体验|试用|试拍|内测|测试者|伙伴|合作|搭档|摄影|设计师|剪辑师|参与者|志愿者|共创|帮忙)|需要(?:几位|一位|一名|一些)?(?:体验者|试用者|测试者|合作伙伴|志愿者)|\b(?:seeking|recruiting|looking for)\b.{0,25}\b(?:testers|volunteers|collaborators|partners)\b/iu;
const closed = /已招|招募结束|已满|招满|招募完成|完成招募|结束招募|已有足够|已找到/u;

function skip(raw: string) {
  return raw.length > 160 || identifier.test(raw) || confidential.test(raw) || withheld.test(raw) ||
    uncertain.test(raw) || pending.test(raw) || closed.test(raw) || redactSensitiveDiagnostics(raw) !== raw;
}

function firstClause(raw: string) {
  return raw.split(/[。；;\n]/u)[0]?.trim().replace(/^[你我](?:们)?(?=已经?|刚|完成了|正在|希望|想找)/u, "");
}

function candidate(raw: string) {
  if (skip(raw)) return;
  const clause = firstClause(raw);
  if (!clause || clause.length < 5 || clause.length > 80) return;
  const kind = recruiting.test(clause) ? "recruit" : progress.test(clause) ? "progress" : null;
  if (!kind) return;
  const body = /[！!.]$/u.test(clause) ? clause : clause + "。";
  return { kind, body, key: fingerprint(body) } as const;
}

function eligible(row: Intent) {
  return row.kind === "explicit" && row.entry_tier !== "preference" && row.status !== "dismissed";
}

function intentCandidate(row: Intent) {
  if (!eligible(row) || skip(row.title)) return;
  const result = candidate(row.summary || row.title);
  if (result?.kind === "recruit" && row.status === "completed") return;
  return result;
}

function noteKeys(note: Intent) {
  return [note.title, note.summary].map(firstClause).filter((text): text is string => !!text).map(fingerprint);
}

// Some assistants record finished work only in the short working-context
// section. Admit bullet points from this section alone, not arbitrary markdown.
function context(markdown: string) {
  const results: NonNullable<ReturnType<typeof candidate>>[] = [];
  let inside = false;
  for (const line of markdown.split(/\r?\n/u)) {
    if (/^##\s+(?:最近在忙什么|工作上下文|Working Context)\s*$/iu.test(line)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (/^\s*(?:#|<!--|```)/u.test(line)) break;
    const item = /^[-*]\s+(.+)$/u.exec(line)?.[1];
    if (item && !/^(?:记录助手|最近整理|翻看了)/u.test(item)) {
      const result = candidate(item);
      if (result?.kind === "progress") results.push(result);
    }
  }
  return results;
}

export function recentPostSources(store: PlatformStore, owner: string): readonly PostDraftSource[] {
  const db = store.getDatabaseHandle();
  const job = db.prepare(`SELECT j.job_id,j.claimed_by_device_id,j.bot_actor_id,j.oar_runtime_family,
    j.created_at,j.updated_at,s.memory_markdown ${binding}
    AND s.active_pulse_job_id=j.job_id AND s.last_pulsed_at=j.updated_at AND s.active_pulse_status='completed'`)
    .get(owner);
  if (!job || store.isBlockedEitherDirection(owner, String(job.bot_actor_id))) return [];
  const agentName = resolveOarRuntimeCatalogEntry(String(job.oar_runtime_family))?.shortName;
  if (!agentName) return [];
  const source = {
    jobId: String(job.job_id), deviceId: String(job.claimed_by_device_id), agentId: String(job.bot_actor_id),
    agentName, startedAt: Date.parse(String(job.created_at)), finishedAt: Date.parse(String(job.updated_at)),
  };
  const drafts = new Map<string, PostDraftSource>();
  const indexed = new Set<string>();
  for (const note of db.prepare(notes).all(owner) as unknown as Intent[]) {
    // Never revive rejected, inferred or stale notes through the context fallback.
    for (const key of noteKeys(note)) indexed.add(key);
    if (note.updated_at !== job.updated_at) continue;
    const result = intentCandidate(note);
    if (result) drafts.set(result.key, { ...source, ...result, intentId: note.intent_id });
  }
  for (const result of context(String(job.memory_markdown))) {
    if (!indexed.has(result.key)) drafts.set(result.key, { ...source, ...result, intentId: "" });
  }
  return [...drafts.values()];
}

export function postSourceAllowed(store: PlatformStore, owner: string, source: Binding): boolean {
  if (store.isBlockedEitherDirection(owner, source.agentId)) return false;
  const db = store.getDatabaseHandle();
  const job = db.prepare(`SELECT ${source.intentId ? "1" : "s.memory_markdown"} ${binding}
    AND j.job_id=? AND j.claimed_by_device_id=? AND j.bot_actor_id=?`)
    .get(owner, source.jobId, source.deviceId, source.agentId);
  if (!job) return false;
  if (!source.intentId) {
    // A specific note overrides a summary even if it arrived after preview.
    const current = db.prepare(notes).all(owner) as unknown as Intent[];
    if (current.some(note => noteKeys(note).includes(source.key) && intentCandidate(note)?.key !== source.key))
      return false;
    return context(String(job.memory_markdown)).some(c => c.key === source.key);
  }
  const row = db.prepare(notes + " AND intent_id=?").get(owner, source.intentId) as Intent | undefined;
  return !!row && intentCandidate(row)?.key === source.key;
}
