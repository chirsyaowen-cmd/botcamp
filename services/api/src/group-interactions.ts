import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";

// Membership is checked separately by the caller. A group history grant
// never doubles as a grant to download a file, forward it or use it in AI.
export function visibleSender(row: "m" | "msg" | "im_messages") {
  return `NOT EXISTS (
    SELECT 1 FROM bc_actor_blocks blk
    WHERE ((blk.blocker_actor_id=? AND blk.blocked_actor_id=${row}.sender_actor_id)
       OR (blk.blocker_actor_id=${row}.sender_actor_id AND blk.blocked_actor_id=?))
      AND NOT EXISTS (
        SELECT 1 FROM im_threads visible_group JOIN platform_actors author ON author.actor_id=${row}.sender_actor_id
        WHERE visible_group.thread_id=${row}.thread_id AND visible_group.thread_kind='group'
          AND visible_group.is_screening_thread=0 AND author.kind='human'
      )
  )`;
}

// Use the same predicate when projecting a page of rooms and at the point
// of a write. An invitation and an Agent are both absent from this count.
export function readOnlyGroups(db: DatabaseSync, rooms: readonly string[]) {
  if (!rooms.length) return [];
  const rows = db.prepare(`SELECT pair.thread_id FROM (
    SELECT m.thread_id, MIN(m.actor_id) AS first_id, MAX(m.actor_id) AS second_id
    FROM im_members m JOIN platform_actors a ON a.actor_id=m.actor_id
    JOIN im_threads t ON t.thread_id=m.thread_id
    WHERE m.thread_id IN (${rooms.map(()=>"?").join(",")}) AND a.kind='human'
      AND t.thread_kind='group' AND t.is_screening_thread=0
    GROUP BY m.thread_id HAVING COUNT(*)=2
  ) pair WHERE EXISTS (SELECT 1 FROM bc_actor_blocks b
    WHERE (b.blocker_actor_id=pair.first_id AND b.blocked_actor_id=pair.second_id)
       OR (b.blocker_actor_id=pair.second_id AND b.blocked_actor_id=pair.first_id))`).all(...rooms);
  return rows.map(row=>String(row.thread_id));
}

export function assertGroupWritable(db: DatabaseSync, room: string) {
  if (readOnlyGroups(db,[room]).length) {
    throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"群聊已暂停互动，仍可查看历史消息。");
  }
}

// Record quiet deliveries without copying the text or advancing the reader's
// cursor. Unblocking must not ring for a backlog of old mentions.
export function silenceGroupDelivery(db: DatabaseSync, message: string, room: string, sender: string) {
  db.prepare(`INSERT INTO im_group_quiet(message,viewer)
    SELECT ?,m.actor_id FROM im_members m JOIN platform_actors a ON a.actor_id=?
    WHERE m.thread_id=? AND EXISTS (SELECT 1 FROM bc_actor_blocks b
      WHERE (b.blocker_actor_id=m.actor_id AND b.blocked_actor_id IN (a.actor_id,a.owner_actor_id))
         OR (b.blocked_actor_id=m.actor_id AND b.blocker_actor_id IN (a.actor_id,a.owner_actor_id)))
    ON CONFLICT DO NOTHING`).run(message,sender,room);
}

export function freezeGroup(store: PlatformStore, room: string) {
  const db=store.getDatabaseHandle();
  store.managedSchedules.revokeGroupTarget(room);
  if (store.inbox.managed(room)) {
    db.prepare("DELETE FROM im_invitations WHERE room=?").run(room);
    db.prepare("UPDATE im_room_policy SET token=NULL,issuer=NULL WHERE room=?").run(room);
  }
  // The placeholder may also belong to a cloud request that has no Runner
  // job. Seal it before stopping the job so neither stop nor late completion
  // can edit a message in this room, even after it becomes writable again.
  db.prepare("UPDATE im_messages SET streaming_state='error' WHERE thread_id=? AND streaming_state='streaming'").run(room);
  const jobs=db.prepare(`SELECT job_id FROM runner_bot_jobs
    WHERE thread_id=? AND status IN ('queued','claimed','running')`).all(room);
  for (const job of jobs) store.requestStopRunnerJob({jobId:String(job.job_id),runnerOnline:false});
  const tasks=db.prepare(`SELECT task_id FROM workspace_tasks t
    WHERE thread_id=? AND status IN ('queued','running')
      AND NOT EXISTS (SELECT 1 FROM runner_bot_jobs j WHERE j.task_id=t.task_id AND j.status='stop_requested')`).all(room);
  for (const task of tasks) store.stopWorkspaceTaskDirectly({taskId:String(task.task_id),summary:"群聊权限已变更。"});
}

export function blockSharedGroups(store: PlatformStore, owner: string, peer: string) {
  const db=store.getDatabaseHandle();
  const rooms=db.prepare(`SELECT a.thread_id FROM im_members a JOIN im_members b ON a.thread_id=b.thread_id
    JOIN im_threads t ON t.thread_id=a.thread_id WHERE t.thread_kind='group' AND t.is_screening_thread=0
      AND a.actor_id=? AND b.actor_id=?`).all(owner,peer).map(row=>String(row.thread_id));
  if (!rooms.length) return;
  for (let offset=0;offset<rooms.length;offset+=400) {
    for (const room of readOnlyGroups(db,rooms.slice(offset,offset+400))) freezeGroup(store,room);
  }
}

// Upgrade in the same transaction as the marker. Older versions hid blocked
// messages and retained scheduled grants. Unblocking before the next timer
// or SSE replay must not wake those deliveries.
export function migrateBlockedGroups(store: PlatformStore) {
  const db = store.getDatabaseHandle();
  store.runAtomicTransaction(() => {
    const marker = db.prepare(`INSERT INTO platform_meta (meta_key,meta_value,updated_at)
      VALUES ('im_group_quiet_v1','1',?) ON CONFLICT DO NOTHING`).run(new Date().toISOString());
    if (!Number(marker.changes)) return;
    const quiet = db.prepare(`INSERT INTO im_group_quiet(message, viewer)
      SELECT msg.message_id, reader.actor_id FROM im_members reader
      JOIN im_members peer ON peer.thread_id=reader.thread_id
      JOIN im_threads t ON t.thread_id=reader.thread_id
      JOIN im_messages msg ON msg.thread_id=t.thread_id
      JOIN platform_actors author ON author.actor_id=msg.sender_actor_id
      WHERE reader.actor_id=? AND peer.actor_id=? AND msg.created_at>=?
        AND t.thread_kind='group' AND t.is_screening_thread=0
        AND (author.actor_id=peer.actor_id OR author.owner_actor_id=peer.actor_id
          OR (author.kind='bot' AND INSTR(msg.client_message_id,'schedule:group:'||peer.actor_id||':')=1))
      ON CONFLICT DO NOTHING`);
    for (const row of db.prepare("SELECT blocker_actor_id,blocked_actor_id,created_at FROM bc_actor_blocks").all()) {
      const a = String(row.blocker_actor_id), b = String(row.blocked_actor_id);
      quiet.run(a, b, String(row.created_at));
      quiet.run(b, a, String(row.created_at));
      blockSharedGroups(store, a, b);
    }
  });
}
