import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { RunnerBotJobView } from "../platform-store.js";
import { pgNative } from "./postgres.js";

export interface TurnRequest {
  jobId: string;
  deviceId: string;
  owner: string;
  action: "claim" | "status" | "progress" | "complete" | "stopped" | "fail";
  epoch: number;
  text?: string;
}

export interface TurnReply {
  job?: RunnerBotJobView | null;
  job_id?: string;
  status?: string;
  lease_epoch?: number;
  stop_requested?: boolean;
  ok?: boolean;
  accepted?: boolean;
  replayed?: boolean;
}

type Response = { result: TurnReply } | { error: number };
type Handler = (request: TurnRequest) => TurnReply;

function keys() {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  return pair;
}

// Neither a prompt nor a task grant may be written to the relay in clear.
// The destination key lives only for this gateway. Each request has its own
// ephemeral key, and separate keys bind both directions to this one row.
function channel(pair: ReturnType<typeof keys>, peer: string, id: string) {
  const secret = pair.computeSecret(Buffer.from(peer, "hex"));
  const key = (direction: string) => hkdfSync("sha256", secret, id, "botcamp:turn:" + direction, 32);
  return {
    seal(direction: string, data: unknown) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(key(direction)), iv);
      const bytes = cipher.update(JSON.stringify(data));
      return Buffer.concat([iv, bytes, cipher.final(), cipher.getAuthTag()]).toString("base64");
    },
    open(direction: string, packet: string): unknown {
      const bytes = Buffer.from(packet, "base64");
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key(direction)), bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString());
    },
  };
}

function unavailable() {
  return new BotCampApiError(API_ERROR_CODES.RUNNER_OFFLINE, 503, "原授权实例暂时不可用，请重试。", true);
}

/** PostgreSQL-only, backend-only rendezvous. No HTTP listener or stored authorization. */
export class PrivateTurnRelay {
  readonly #pair = keys();
  readonly address = this.#pair.getPublicKey("hex", "compressed");
  readonly #db: DatabaseSync;
  readonly #handle: Handler;
  readonly #transaction: (work: () => void) => void;
  #timer: NodeJS.Timeout | undefined;
  #pending = 0;
  #closed = false;

  constructor(db: DatabaseSync, transaction: (work: () => void) => void, handle: Handler) {
    this.#db = db;
    this.#transaction = transaction;
    this.#handle = handle;
  }

  listen(active: boolean) {
    if (!active) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    } else if (!this.#timer && !this.#closed) {
      this.#timer = setInterval(() => this.#poll(), 80).unref();
    }
  }

  close() {
    this.#closed = true;
    this.listen(false);
  }

  #poll() {
    try {
      const rows = pgNative(this.#db, `SELECT id, caller, request FROM __bc_private_turn
        WHERE destination=$1 AND request IS NOT NULL AND expires>clock_timestamp()
        ORDER BY expires LIMIT 8`, [this.address], {reusePlan:true}).rows;
      for (const row of rows) {
        const id = String(row.id);
        const link = channel(this.#pair, String(row.caller), id);
        const request = link.open("request", String(row.request)) as TurnRequest;
        const respond = (data: Response) => pgNative(this.#db, `UPDATE __bc_private_turn
          SET request=NULL, reply=$1 WHERE id=$2 AND request IS NOT NULL AND expires>clock_timestamp()`,
          [link.seal("reply", data), id]).changes;
        try {
          // Commit the mutation and the reply together. A timed out or withdrawn
          // request must never claim a job after the Runner has given up.
          this.#transaction(() => {
            if (!respond({result:this.#handle(request)})) throw unavailable();
          });
        } catch (error) {
          const status = error instanceof BotCampApiError ? error.httpStatus : 409;
          respond({error:status});
        }
      }
    } catch { /* An interrupted store must not crash the API or release work. */ }
  }

  async invoke(destination: string, request: TurnRequest): Promise<TurnReply> {
    if (this.#pending >= 64 || this.#closed) throw unavailable();
    const pair = keys();
    const id = randomUUID();
    const link = channel(pair, destination, id);
    const deadline = performance.now() + 1500;
    pgNative(this.#db, `INSERT INTO __bc_private_turn (id,destination,caller,request,expires)
      VALUES ($1,$2,$3,$4,clock_timestamp()+interval '1500 milliseconds')`,
      [id,destination,pair.getPublicKey("hex","compressed"),link.seal("request",request)]);
    this.#pending++;
    let received = false;
    try {
      for (let delay = 24; performance.now() < deadline && !this.#closed; delay = Math.min(120, delay * 2)) {
        await wait(delay);
        if (this.#closed) break;
        const row = pgNative(this.#db, `DELETE FROM __bc_private_turn
          WHERE id=$1 AND reply IS NOT NULL AND expires>clock_timestamp() RETURNING reply`, [id], {reusePlan:true}).rows[0];
        if (!row) continue;
        received = true;
        const response = link.open("reply", String(row.reply)) as Response;
        if ("error" in response) throw new BotCampApiError(
          response.error === 403 ? API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN : API_ERROR_CODES.INVALID_STATE_TRANSITION,
          response.error, "私有任务授权已失效或执行状态已变化。");
        return response.result;
      }
      throw unavailable();
    } finally {
      this.#pending--;
      if (!received && !this.#closed) pgNative(this.#db,"DELETE FROM __bc_private_turn WHERE id=$1",[id]);
    }
  }
}
