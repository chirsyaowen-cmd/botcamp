import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { timelineRequest } from "../services/api/src/agent-routing.js";

it("skips repeated SQLite hydration but invalidates on local changes, rollback and a different writer", () => {
  const root = mkdtempSync(join(tmpdir(), "bc-checkpoint-"));
  const dbPath = join(root,"test.sqlite");
  const store = new PlatformStore({dbPath,autoSeed:false});
  const peer = new DatabaseSync(dbPath);
  try {
    const owner = store.registerHumanAccount({handle:"author", display_name:"Author", password:randomUUID()}).actor.actor_id;
    const id = store.createOrGetDirectThread(owner,"doc_helper",{title:"资料",clientThreadId:"one"}).thread.thread_id;
    const send = (body:string) => store.sendMessage({threadId:id,senderActorId:owner,body});
    send("初稿");
    const read = (if_version = "") => timelineRequest(store,owner,{
      action:"read", main_id:"act_bot_doc_writer", limit:8, compact:true, if_version,
    }) as {version:string; rooms?:unknown[]};
    const load = vi.spyOn(store,"listAgentRoomMessages");
    const first = read();
    expect(read(first.version)).toEqual({unchanged:true, version:first.version});
    expect(load).toHaveBeenCalledTimes(1);
    expect(() => store.runAtomicTransaction(() => {
      send("已回滚");
      expect(JSON.stringify(read(first.version))).toContain("已回滚");
      throw Error("abort");
    })).toThrow("abort");
    expect(read(first.version)).toEqual({unchanged:true, version:first.version});
    expect(load).toHaveBeenCalledTimes(3);
    send("补充材料");
    const second = read(first.version);
    expect(JSON.stringify(second)).toContain("补充材料");
    expect(second.version).not.toBe(first.version);
    peer.prepare("DELETE FROM im_members WHERE thread_id=? AND actor_id=?").run(id,owner);
    const revoked = read(second.version);
    expect(revoked.rooms).toEqual([]);
    expect(JSON.stringify(revoked)).not.toContain("补充材料");
    expect(read(revoked.version)).toEqual({unchanged:true, version:revoked.version});
  } finally {
    vi.restoreAllMocks();
    peer.close();
    store.close();
    rmSync(root,{recursive:true,force:true});
  }
});
