import type { IncomingMessage, ServerResponse } from "node:http";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";

export interface HttpCapacity {
  readonly maxRequests?: number;
  readonly maxBodyBytes?: number;
}

function limit(value: number | string | undefined, fallback: number, name: string) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > Number.MAX_SAFE_INTEGER - 4) {
    throw new RangeError(name + " must be a positive safe integer");
  }
  return parsed;
}

/** Per-gateway budget for non-streaming HTTP. Count work through response flush,
 * including requests whose socket closes while the transaction is still running.
 * No waiting room of parsed payloads. SSE has its own subscriber budget. */
export class HttpAdmission {
  private readonly maxRequests: number;
  private readonly maxBodyBytes: number;
  private active = 0;
  private bytes = 0;
  private refused = 0;

  constructor(options: HttpCapacity = {}) {
    const requests = "BOTCAMP_HTTP_MAX_REQUESTS", bytes = "BOTCAMP_HTTP_MAX_BODY_BYTES";
    this.maxRequests = limit(options.maxRequests ?? process.env[requests], 512, requests);
    this.maxBodyBytes = limit(options.maxBodyBytes ?? process.env[bytes], 64 * 1024 * 1024, bytes);
  }

  metrics(): string[] {
    return [
      "# TYPE botcamp_http_inflight gauge", "botcamp_http_inflight " + this.active,
      "# TYPE botcamp_http_body_bytes gauge", "botcamp_http_body_bytes " + this.bytes,
      "# TYPE botcamp_http_overload_total counter", "botcamp_http_overload_total " + this.refused,
    ];
  }

  consume(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    dispatch: (body: string) => Promise<void>,
    reject: (error: BotCampApiError) => void,
  ): void {
    const overload = () => {
      this.refused++;
      reject(new BotCampApiError(API_ERROR_CODES.RATE_LIMITED, 503, "Gateway at capacity. Retry later.", true));
    };
    const probe = (req.method === "GET" || req.method === "HEAD") &&
      (path === "/readyz" || path === "/healthz" || path === "/metrics") &&
      !req.headers["transfer-encoding"] && !Number(req.headers["content-length"] ?? 0);
    if (this.active >= this.maxRequests + (probe ? 4 : 0)) return overload();
    const sync = path === "/v1/memory-sync/inbox" || path === "/v1/platform/memory-sync";
    const bodyLimit = sync ? 128 * 1024 : 6 * 1024 * 1024;
    const tooLarge = () => reject(new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED, 413,
      sync ? "同步摘要超过 128 KiB。" : "Request payload exceeds the 6 MiB HTTP limit.",
    ));
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > bodyLimit) return tooLarge();
    if (declared > this.maxBodyBytes - this.bytes) return overload();

    this.active++;
    let held = 0;
    let processing = false;
    let released = false;
    const chunks: Buffer[] = [];
    const release = () => {
      if (released || processing) return;
      released = true;
      chunks.length = 0;
      this.bytes -= held;
      this.active--;
    };
    // Embedded transports may finish synchronously without stream notifications.
    const streaming = typeof res.once === "function";
    if (streaming) {
      res.once("close", release);
      res.once("finish", release);
    }
    req.once("aborted", release);
    req.once("error", release);
    req.on("data", (chunk: Buffer) => {
      if (released) return;
      if (held + chunk.byteLength > bodyLimit || chunk.byteLength > this.maxBodyBytes - this.bytes) {
        release();
        if (held + chunk.byteLength > bodyLimit) tooLarge();
        else overload();
        return;
      }
      this.bytes += chunk.byteLength;
      held += chunk.byteLength;
      chunks.push(chunk);
    });
    req.once("end", () => {
      if (released || res.writableEnded || res.destroyed) return release();
      const text = Buffer.concat(chunks, held).toString("utf8");
      chunks.length = 0;
      processing = true;
      void dispatch(text).catch(() => {
        if (!res.headersSent && !res.destroyed) {
          reject(new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 500, "Internal server error."));
        } else res.destroy();
      }).finally(() => {
        processing = false;
        if (!streaming || res.writableFinished || res.destroyed) release();
      });
    });
  }
}
