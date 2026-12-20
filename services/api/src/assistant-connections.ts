import { randomUUID } from "node:crypto";
import type { ConnectionInspection } from "@botcamp/agent-adapter";
import { API_ERROR_CODES, BotCampApiError, connectorIdForOarFamily } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";

type Family = "codex" | "claude";
type State = "available" | "offline" | "paused" | "needs_login" | "missing" | "checking" | "unavailable";
interface Selection {
  connection_id: string;
  family: Family;
  device_id: string;
  bot_id: string;
}
interface Snapshot {
  online: boolean;
  paused: boolean;
  inspections: readonly ConnectionInspection[];
}
interface Device {
  device_id: string;
  device_label: string;
  online: boolean;
  paused: boolean;
  checking: boolean;
  states: Record<Family, State>;
}
export interface AssistantConnectionView {
  assistant_devices: Device[];
  connections: (Selection & {state: State})[];
}

function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请核对本人的电脑和助手。");
}
function conflict(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, message);
}

function inspectionState(snapshot: Snapshot, family: Family, probe?: State): State {
  if (!snapshot.online) return "offline";
  if (snapshot.paused) return "paused";
  if (probe) return probe;
  const matches = snapshot.inspections.filter(i => i.connector_id === connectorIdForOarFamily(family));
  const item = matches[0];
  if (!item) return "missing";
  if (matches.length !== 1) return "unavailable";
  if (!item.device_online || item.state === "device_offline") return "offline";
  if (item.state === "paused_locally") return "paused";
  if (item.state === "checking") return "checking";
  if (!item.runtime_installed) return "missing";
  if (item.state === "needs_login" || item.state === "reauth_required") return "needs_login";
  if (item.state !== "available" || !item.model_ready || !item.authenticated) return "unavailable";
  return "available";
}

// A pairing establishes device ownership. Only the owner's explicit selection
// establishes a connection. Neither of these grants access to a project.
export class AssistantConnections {
  private readonly store: PlatformStore;
  private readonly probes = new Map<string, {id: string; expires: number; retryAt: number}>();
  inspect: (owner: string, device: string) => Snapshot = () => ({online: false, paused: false, inspections: []});

  constructor(store: PlatformStore) {
    this.store = store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_assistant_connections (
        owner_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        family TEXT NOT NULL CHECK(family IN ('codex','claude')),
        connection_id TEXT NOT NULL UNIQUE,
        device_id TEXT NOT NULL REFERENCES platform_paired_device_credentials(device_id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        PRIMARY KEY(owner_id,family)
      )
    `);
  }
  private get db() { return this.store.getDatabaseHandle(); }

  view(owner: string): AssistantConnectionView {
    const {devices, bots} = this.store.v55Execution.listTargets(owner);
    const assistant_devices = devices.map(({device_id, device_label}) => {
      const snapshot = this.inspect(owner, device_id);
      const request = this.probes.get(device_id);
      const probe = request && (Date.now() < request.expires ? "checking" : "unavailable");
      return {device_id, device_label, online: snapshot.online, paused: snapshot.paused, checking: probe === "checking",
        states: {codex: inspectionState(snapshot, "codex", probe), claude: inspectionState(snapshot, "claude", probe)}};
    });
    const rows = this.db.prepare(`SELECT connection_id, family, device_id, bot_id
      FROM im_assistant_connections WHERE owner_id=? ORDER BY family`).all(owner) as unknown as Selection[];
    const connections = rows.flatMap(row => {
      const device = assistant_devices.find(d => d.device_id === row.device_id);
      if (!device) return [];
      const owned = bots.some(b => b.actor_id === row.bot_id && b.oar_runtime_family === row.family);
      const state: State = owned && !this.store.isBlockedEitherDirection(owner, row.bot_id)
        ? device.states[row.family] : "unavailable";
      return [{...row, state}];
    });
    return {assistant_devices, connections};
  }

  ready(owner: string, family: string) {
    return this.view(owner).connections.find(c => c.family === family && c.state === "available") ?? null;
  }

  change(owner: string, input: Record<string, unknown>) {
    const {action, family, device_id: device, connection_id: id} = input;
    if (this.store.getActorById(owner)?.kind !== "human" ||
        (family !== "codex" && family !== "claude") || typeof device !== "string" || !device ||
        (action !== "connect" && action !== "disconnect") ||
        Object.keys(input).some(k => !["action","device_id","family","connection_id"].includes(k))) denied();
    return this.store.runAtomicTransaction(() => {
      const before = this.view(owner);
      const target = before.assistant_devices.find(d => d.device_id === device);
      if (!target) denied();
      const current = before.connections.find(c => c.family === family);
      if (action === "disconnect") {
        if (!current || current.connection_id !== id || current.device_id !== device) denied();
        if (!this.db.prepare("DELETE FROM im_assistant_connections WHERE owner_id=? AND connection_id=?")
          .run(owner, id).changes) denied();
        // Existing project reviews predate connection IDs. Reconnecting the
        // same bot on the same device must not reactivate their old grants.
        this.db.prepare("DELETE FROM im_review_scopes WHERE owner_id=? AND device_id=? AND bot_id=?")
          .run(owner, device, current.bot_id);
      } else {
        if (id !== undefined && id !== current?.connection_id) denied();
        if (current) {
          if (current.device_id !== device) conflict("请先断开原电脑上的这位助手，再连接另一台电脑。");
          return before;
        }
        if (target.states[family] !== "available") conflict("这台电脑上的助手尚未就绪，请检查登录状态并重新检测。");
        const previous = this.store.v55Execution.listBots(owner).filter(b => b.oar_runtime_family === family);
        const existing = previous.find(b => !this.store.isBlockedEitherDirection(owner, b.actor_id));
        if (!existing && previous.length) denied();
        const bot = existing ?? this.store.createBotActor({
          ownerActorId: owner, displayName: family === "codex" ? "Codex" : "Claude Code",
          botEngine: "local_oar", oarRuntimeFamily: family, defaultPermissionProfile: "read_only_probe",
          a2aCardVisibility: "private", skipOnboardingAdvance: true,
        });
        this.store.v55Execution.assertTarget({ownerActorId: owner, botActorId: bot.actor_id, deviceId: device});
        // A revoked pairing may still have a row after an out-of-band revocation.
        this.db.prepare(`DELETE FROM im_assistant_connections WHERE owner_id=? AND family=?
          AND device_id IN (SELECT device_id FROM platform_paired_device_credentials WHERE revoked_at IS NOT NULL)`)
          .run(owner, family);
        this.db.prepare(`INSERT INTO im_assistant_connections(owner_id,family,connection_id,device_id,bot_id)
          VALUES (?,?,?,?,?)`).run(owner, family, randomUUID(), device, bot.actor_id);
      }
      return this.view(owner);
    });
  }

  reprobe(owner: string, device: string) {
    const target = this.view(owner).assistant_devices.find(d => d.device_id === device);
    if (!target) denied();
    if (!target.online) return false;
    if (!target.checking) this.probes.set(device, {id: randomUUID(), expires: Date.now() + 45_000, retryAt: 0});
    return true;
  }

  // Polling and unrelated heartbeats can contain a cached inspection. Only an
  // acknowledgement of this device's deep probe can make that result usable.
  heartbeat(device: string, receipt: unknown, succeeded: boolean) {
    const pending = this.probes.get(device);
    const now = Date.now();
    if (!pending || pending.expires <= now) return;
    if (pending.retryAt && receipt === pending.id) {
      if (succeeded) this.probes.delete(device);
      else pending.expires = 0;
      return;
    }
    // A restart or a dropped heartbeat response can lose the directive.
    // Reuse its device-scoped ID and original expiry. Never resubmit a task.
    if (now >= pending.retryAt) {
      pending.retryAt = now + 5_000;
      return pending.id;
    }
  }

  unpaired(device: string) {
    this.probes.delete(device);
    this.db.prepare("DELETE FROM im_assistant_connections WHERE device_id=?").run(device);
    this.db.prepare("DELETE FROM im_review_scopes WHERE device_id=?").run(device);
  }
}
