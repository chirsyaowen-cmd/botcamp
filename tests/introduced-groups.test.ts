import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { privacyRequest } from "../services/api/src/privacy.js";

function open(platformDbPath = ":memory:") {
  return new BotCampApiGateway({
    platformDbPath, autoSeedPlatform: false, allowDevImpersonation: false, defaultBrowserPrincipalId: null,
  });
}

function register(api: BotCampApiGateway, handle: string) {
  return api.platformStore.registerHumanAccount({ handle, display_name: handle, password: "Group!Test-34" });
}

it("restores each owner's profile prechat participation only for the linked match", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-intro-profile-"));
  const path = join(dir, "profile.sqlite");
  let api = open(path);
  try {
    api.platformStore.inbox.enable();
    const a = register(api,"profile_first").actor.actor_id;
    const b = register(api,"profile_second").actor.actor_id;
    const c = register(api,"profile_other").actor.actor_id;
    const rank = (owner:string, input:object) => botRankFor(api.platformStore).request(owner,input);
    const inbox = (owner:string) => api.platformStore.inbox.state(owner);
    async function create(topic:string, speaker:string, silent:string) {
      for (const owner of [a,b]) {
        const summary = "Discuss " + topic;
        const {draftId} = await rank(owner,{kind:"preview",text:summary,domain:"custom",role:"buddy"});
        await rank(owner,{kind:"publish",draftId,summary,confirmed:true,disclosed:[],
          privacy:{chat:true,group:false,project:"secret",notes:"private notes",ceiling:"private budget"},
          introduction:{topic,available:true,willing:true,prechat:true,autoGroup:false}});
      }
      const list={kind:"introductions",op:"list"};
      const record=async (owner:string)=>(await rank(owner,list)).introductions?.records.find(r=>r.state==="ask");
      const first=await record(speaker), second=await record(silent);
      if (!first || !second || first.id!==second.id) throw Error("Expected an independent opportunity");
      const {matchId}=first;
      const write=(owner:string,op:string,text="",clientId=op)=>privacyRequest(api.platformStore,owner,
        {op,text,matchId,confirmed:true,clientId:topic+clientId});
      write(silent,"guide","private guidance");
      expect(()=>write(silent,"say"," ")).toThrow();
      for (let trial=0; trial<2; trial++) write(speaker,"say","Can we meet on Saturday?");
      write(speaker,"resume");
      const agree=(owner:string,revision:number)=>rank(owner,
        {...list,op:"decide",id:first.id,revision,choice:"agree",confirmed:true});
      await agree(speaker,first.revision);
      expect((await record(silent))?.state).toBe("ask");
      const joined=await agree(silent,second.revision);
      const room=joined.introductions?.records.find(r=>r.id===first.id)?.room;
      if (!room) throw Error("Expected a room");
      expect((await agree(silent,second.revision)).introductions).toEqual(joined.introductions);
      expect(api.platformStore.listThreadMessages({threadId:room,viewerActorId:silent}).messages)
        .toMatchObject([{message_kind:"system"}]);
      expect(()=>privacyRequest(api.platformStore,c,{op:"view",matchId})).toThrow();
      expect(()=>api.platformStore.getThreadSummaryForActor(room,c)).toThrow();
      return room;
    }
    const first=await create("onboarding",a,b);
    const second=await create("distribution",b,a);
    expect(first).not.toBe(second);
    const verify=()=>{
      for(const [owner,fresh,recent] of [[a,second,first],[b,first,second]] as const) {
        const view=inbox(owner);
        expect(view.settings).toHaveLength(2);
        expect(view.settings.filter(s=>s.new_match).map(s=>s.room)).toEqual([fresh]);
        expect(view.settings.filter(s=>!s.new_match).map(s=>s.room)).toEqual([recent]);
        expect(view.unread_new_matches).toBe(1);
        expect(JSON.stringify(view)).not.toMatch(/private|secret|Saturday/);
      }
      expect(inbox(c)).toMatchObject({settings:[],unread_new_matches:0});
    };
    verify();
    // Simulate upgrading a deployment with the existing room map but no
    // per-owner snapshot. A later compatibility-channel turn must not count.
    const db=api.platformStore.getDatabaseHandle();
    db.exec("DELETE FROM im_introduction_prechat");
    db.prepare(`INSERT INTO prechat_messages(id,match_id,seq,sender,agent,body,created)
      SELECT 'late',pair,100,?,0,'after grouping',? FROM br_group_rooms WHERE room=?`).run(b,Date.now()+60000,first);
    api.close();
    api=open(path);
    verify();
    api.platformStore.markThreadRead({threadId:first,actorId:b});
    expect(inbox(b).unread_new_matches).toBe(0);
    expect(inbox(a).unread_new_matches).toBe(1);
    expect(inbox(b).settings.find(s=>s.room===first)?.new_match).toBe(true);
  } finally {
    api.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it("backfills only existing matched rooms and preserves their messages, membership and read positions", () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-intro-upgrade-"));
  const openStore = () => new PlatformStore({ dbPath: join(dir, "test.sqlite"), autoSeed: false });
  let store = openStore();
  try {
    store.inbox.enable();
    const account = (handle: string) =>
      store.registerHumanAccount({ handle, display_name: handle, password: "Group!Test-34" }).actor.actor_id;
    const a = account("alpha_group"), b = account("bravo_group"), c = account("charlie_group");
    const create = (key: string) => {
      const { room } = store.inboxAction(a, {
        action: "create", members: [b], title: "Same title", client_thread_id: key,
      }) as {room: string};
      store.inboxAction(b, { action: "agree", thread_id: room });
      return room;
    };
    const old = create("old"), active = create("active"), manual = create("manual"), invalid = create("invalid");
    store.inboxAction(a, { action: "invite", members: [c], thread_id: old });
    store.inboxAction(c, { action: "agree", thread_id: old });
    store.sendMessage({ threadId: old, senderActorId: c, body: "later member" });
    store.sendMessage({ threadId: old, senderActorId: "act_bot_doc_writer", body: "helper" });
    store.markThreadRead({ threadId: old, actorId: b });
    const first = store.sendMessage({ threadId: active, senderActorId: b, body: "first" }).message;
    store.retractMessage({ messageId: first.message_id, actorId: b });
    store.sendMessage({ threadId: active, senderActorId: a, body: "second" });
    const db = store.getDatabaseHandle();
    // Only the two historical link tables are needed for this upgrade.
    db.exec(`CREATE TABLE br_group_rooms (pair TEXT PRIMARY KEY, room TEXT NOT NULL UNIQUE);
      CREATE TABLE br_group_choices (pair TEXT NOT NULL, owner TEXT NOT NULL, scope TEXT NOT NULL,
        answer TEXT NOT NULL, nonce TEXT NOT NULL, PRIMARY KEY(pair,owner));`);
    for (const room of [old, active, invalid]) {
      db.prepare("INSERT INTO br_group_rooms VALUES(?,?)").run(room, room);
      db.prepare("INSERT INTO br_group_choices VALUES(?,?,'scope','ready','a')").run(room, a);
      db.prepare("INSERT INTO br_group_choices VALUES(?,?,?,'agree','b')").run(room, b, room === invalid ? "stale" : "scope");
    }
    const snapshot = () => ["im_members", "im_messages", "im_invitations", "im_contacts"].map(table =>
      store.getDatabaseHandle().prepare("SELECT * FROM " + table + " ORDER BY rowid").all());
    const original = snapshot();
    store.close();
    store = openStore();
    store.inbox.enable();
    const source = () => store.getDatabaseHandle().prepare(
      "SELECT room,first_human_message FROM im_introduction_rooms ORDER BY opportunity",
    ).all();
    expect(source()).toHaveLength(2);
    expect(source()).toContainEqual({ room: old, first_human_message: null });
    expect(source()).toContainEqual({ room: active, first_human_message: first.message_id });
    expect(snapshot()).toEqual(original);
    const fresh = (actor: string, room: string) =>
      store.inbox.state(actor).settings.find(s => s.room === room)?.new_match;
    expect(fresh(a, manual)).toBe(false);
    expect(fresh(b, invalid)).toBe(false);
    expect(fresh(a, active)).toBe(false);
    expect(fresh(c, old)).toBe(false);
    expect(fresh(b, old)).toBe(true);
    expect(store.inbox.unreadIntroductions(b)).toBe(0);
    expect(store.inbox.unreadIntroductions(a)).toBe(1);
    store.sendMessage({ threadId: old, senderActorId: a, body: "hello" });
    store.inbox.enable();
    expect(fresh(b, old)).toBe(false);
    expect(source()).toHaveLength(2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps bilateral group creation internal, transactional and separate from manual invitations", () => {
  const api = open();
  try {
    const store = api.platformStore;
    const db = store.getDatabaseHandle();
    const a = register(api, "firstuser").actor.actor_id;
    const b = register(api, "seconduser").actor.actor_id;
    const c = register(api, "thirduser").actor.actor_id;
    const create = (first = a, second = b) =>
      store.runAtomicTransaction(() => store.inbox.createIntroduction("example", first, second));
    expect(create).toThrow();
    store.inbox.enable();
    expect(() => store.inbox.createIntroduction("example", a, b)).toThrow();
    expect(() => store.inboxAction(a, { action: "createIntroduction", actor_id: b })).toThrow();
    expect(() => create(a, a)).toThrow();
    expect(() => create(a, "act_bot_doc_writer")).toThrow();
    for (const block of [{ blocker_actor_id: b, blocked_actor_id: a }, { blocker_actor_id: a, blocked_actor_id: b }]) {
      store.governance.blockActor(block);
      expect(create).toThrow();
      store.governance.unblockActor(block);
    }
    db.exec(`CREATE TRIGGER reject_mapping BEFORE INSERT ON im_introduction_rooms
      BEGIN SELECT RAISE(ABORT, 'mapping failed'); END;`);
    expect(create).toThrow("mapping failed");
    expect(db.prepare("SELECT thread_id FROM im_threads WHERE thread_kind='group'").all()).toEqual([]);
    expect(db.prepare("SELECT room FROM im_room_policy").all()).toEqual([]);
    db.exec("DROP TRIGGER reject_mapping");

    const room = create();
    expect(create(b, a)).toBe(room);
    expect(() => create(a, c)).toThrow();
    expect(store.getThreadSummaryForActor(room, b).members.map(m => m.actor_id).sort())
      .toEqual([a, b, "act_bot_doc_writer"].sort());
    expect(store.inbox.state(b)).toMatchObject({ invites: [], contacts: [], settings: [{ room, new_match: true }] });
    expect(store.inbox.state(c).settings).toEqual([]);
    expect(() => store.addMembersToThread({ actorId: a, threadId: room, handles: ["thirduser"] })).toThrow();
    store.inboxAction(a, { action: "invite", thread_id: room, members: [c] });
    expect(() => store.getThreadSummaryForActor(room, c)).toThrow();
    store.inboxAction(c, { action: "agree", thread_id: room });
    expect(store.inbox.state(c).settings).toMatchObject([{ room, new_match: false }]);
    store.sendMessage({ senderActorId: c, threadId: room, body: "hello" });
    expect(store.inbox.state(a).settings[0]?.new_match).toBe(true);

    const manual = store.inboxAction(a, {
      action: "create", title: "Manual", members: [b], introduction: true, client_thread_id: "example",
    }) as {room: string};
    expect(manual.room).not.toBe(room);
    expect(store.inbox.state(b).invites).toMatchObject([{ room: manual.room }]);
    expect(() => store.getThreadSummaryForActor(manual.room, b)).toThrow();
    store.removeMemberFromThread({ actorId: b, threadId: room, targetHandleOrActorId: b });
    expect(create).toThrow();
    expect(store.inbox.unreadIntroductions(b)).toBe(0);
  } finally {
    api.close();
  }
});

it("persists the first successful human reply and independent read cursors across restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-introductions-"));
  const file = join(dir, "test.sqlite");
  let api = open(file);
  try {
    api.platformStore.inbox.enable();
    const alice = register(api, "firstuser");
    const a = alice.actor.actor_id, b = register(api, "seconduser").actor.actor_id;
    const helper = await api.dispatch({
      method: "POST", path: "/v1/platform/bots", headers: { authorization: "Bearer " + alice.session_token },
      body: { display_name: "Helper", bot_engine: "local_oar", oar_runtime_family: "codex", default_permission_profile: "read_only_probe" },
    });
    const main = (helper.body as { bot: { actor_id: string } }).bot.actor_id;
    api.platformStore.openDraftAgent(a, main);
    const create = (key: string) => api.platformStore.runAtomicTransaction(() =>
      api.platformStore.inbox.createIntroduction(key, a, b));
    const threadId = create("one");
    const summary = (id: string) => api.platformStore.getThreadSummaryForActor(threadId, id);
    const read = (actorId: string) => api.platformStore.markThreadRead({ threadId, actorId });
    const unread = (actor: string) => api.platformStore.inbox.unreadIntroductions(actor);
    const fresh = (actor: string, room = threadId) =>
      api.platformStore.inbox.state(actor).settings.find(s => s.room === room)?.new_match;
    expect(summary(a).members.map(m => m.actor_id).sort()).toEqual([a, b, main, "act_bot_doc_writer"].sort());
    for (const actor of [a, b]) {
      expect(summary(actor).unread_count).toBe(1);
      expect(unread(actor)).toBe(1);
    }
    read(a);
    api.close();
    api = open(file);
    const store = api.platformStore;
    expect(store.inbox.enabled).toBe(true);
    expect(create("one")).toBe(threadId);
    expect(unread(a)).toBe(0);
    expect(unread(b)).toBe(1);
    expect(fresh(a)).toBe(true);
    store.sendMessage({ threadId, senderActorId: a, body: "notice", messageKind: "system" });
    store.sendMessage({ threadId, senderActorId: main, body: "agent message" });
    expect(fresh(b)).toBe(true);
    read(a);
    read(b);
    const reply = () => store.sendMessage({ threadId, senderActorId: b, body: "hello", clientMessageId: "one" });
    expect(() => store.runAtomicTransaction(() => { reply(); throw Error("send failed"); })).toThrow("send failed");
    expect(fresh(a)).toBe(true);
    expect(summary(a).unread_count).toBe(0);
    const first = reply();
    expect(reply().deduplicated).toBe(true);
    expect(fresh(a)).toBe(false);
    expect(fresh(b)).toBe(false);
    expect(summary(a).unread_count).toBe(1);
    expect(summary(b).unread_count).toBe(0);
    store.retractMessage({ actorId: b, messageId: first.message.message_id });
    const other = create("two");
    expect(fresh(b, other)).toBe(true);
    store.sendMessage({ threadId: other, senderActorId: a, body: "welcome" });
    api.close();
    api = open(file);
    expect(fresh(a)).toBe(false);
    expect(fresh(b, other)).toBe(false);
    expect(api.platformStore.getThreadSummaryForActor(other, b).unread_count).toBe(2);
  } finally {
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
