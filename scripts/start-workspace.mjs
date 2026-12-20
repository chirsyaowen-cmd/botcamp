// One local process serves the workspace and the authenticated collaboration API.
import console from "node:console";
import { createServer } from "node:http";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { BotCampApiGateway } from "../services/api/dist/index.js";

const root = resolve(import.meta.dirname, "..");
const port = Number(process.env.PORT ?? 3001);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Invalid PORT");
const db = resolve(root, process.env.BOTCAMP_WORKSPACE_DB || ".botcamp-data/workspace.sqlite");
const web = join(root, "apps/web/dist/workspace");
const files = new Map();
async function load(url, file, type) {
  files.set(url, { body: await readFile(join(web, file)), type });
}
await load("/", "index.html", "text/html; charset=utf-8");
await load("/licenses.txt", "licenses.txt", "text/plain; charset=utf-8");
for (const name of await readdir(join(web, "assets"))) {
  if (/^[a-zA-Z0-9_.-]+\.(js|css)$/.test(name)) {
    await load(
      "/assets/" + name,
      "assets/" + name,
      name.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
    );
  }
}
await mkdir(dirname(db), { recursive: true, mode: 0o700 });

// The general IM service supports forwarding files between conversations.
// This surface accepts only files already bound to the target task.
class WorkspaceGateway extends BotCampApiGateway {
  async dispatch(req) {
    if (
      req.method === "POST" &&
      /^\/v1\/platform\/moderation\/(report|admin-action)$/.test(req.path.split("?")[0]) &&
      req.body?.target_kind !== "post"
    )
      return { status: 403, body: { error: { message: "只支持审核广场帖子" } } };
    if (
      req.path.split("?")[0] === "/v1/platform/runner/control" &&
      (req.method !== "POST" || req.body?.action !== "reprobe")
    )
      return { status: 403, body: { error: { message: "只支持重新检测助手" } } };
    if (
      req.path.split("?")[0] === "/v1/platform/im/threads" &&
      req.method === "POST" &&
      (req.body?.thread_kind !== "direct" ||
        this.platformStore.resolveActorByHandle(String(req.body.target_handle))?.kind !== "human")
    )
      return { status: 403, body: { error: { message: "请选择真人联系人" } } };
    if (
      req.method === "POST" &&
      req.path.split("?")[0] === "/v1/platform/bots" &&
      (req.body?.bot_engine !== "local_oar" ||
        !["codex", "claude"].includes(req.body?.oar_runtime_family) ||
        req.body?.default_permission_profile !== "read_only_probe")
    )
      return { status: 403, body: { error: { message: "请选择受支持的只读助手" } } };
    const target = req.path.match(/^\/v1\/platform\/im\/threads\/([\w-]+)\/messages(?:\?|$)/)?.[1];
    if (target && req.method === "POST") {
      const body = req.body || {};
      const reject = () => ({ status: 403, body: { error: { message: "请在当前任务中重新添加资料" } } });
      if ((body.forwarded_message_id && !body.private_draft) || body.forwarded_post_id || body.task_id)
        return reject();
      if (Array.isArray(body.attachments) && body.attachments.length) {
        const actor = this.platformStore.resolveActorBySessionToken(
          req.headers.authorization?.replace(/^Bearer /i, "") || "",
        );
        if (!actor) return super.dispatch(req);
        try {
          for (const file of body.attachments) {
            const upload = this.platformStore.getUploadMetadataForActor(file.upload_id, actor.actor_id);
            if (upload.thread_id !== target) return reject();
          }
        } catch {
          return reject();
        }
      }
    }
    return super.dispatch(req);
  }
}

const gateway = new WorkspaceGateway({
  deploymentMode: "private",
  platformDbPath: db,
  autoSeedPlatform: false,
  cleanWorkspaceBootstrap: false,
  allowDevImpersonation: false,
  defaultBrowserPrincipalId: null,
});
gateway.platformStore.inbox.enable();
const api = gateway.createNodeHttpServer();
const routes =
  /^\/v1\/platform\/(auth\/(login|register|logout|me)|im\/main-agent(\/(turn|timeline))?|im\/review-consent|im\/threads(\/[\w-]+\/messages)?|uploads(\/[\w-]+\/raw)?|workspace\/tasks(\/[\w-]+(\/(revise|compare))?)?)$/;

const server = createServer((req, res) => {
  const path = req.url.split("?")[0];
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  const { port: bound } = server.address();
  const host = req.headers.host;
  if (
    (host !== "127.0.0.1:" + bound && host !== "localhost:" + bound) ||
    (req.headers.origin && req.headers.origin !== "http://" + host)
  ) {
    return res.writeHead(403).end();
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const asset = files.get(path);
    if (asset)
      return res
        .writeHead(200, { "Content-Type": asset.type })
        .end(req.method === "GET" ? asset.body : undefined);
    if (path === "/task-mode")
      return res.writeHead(200, { "Content-Type": "application/json" }).end('{"offline":false}');
  }
  const events = req.method === "GET" && req.url === "/v1/platform/events" && !req.headers["last-event-id"];
  const postDrafts =
    (["GET", "POST"].includes(req.method) && path === "/v1/platform/post-drafts") ||
    (req.method === "POST" && path === "/v1/platform/post-drafts/assistant");
  const schedules =
    (["GET", "POST"].includes(req.method) && path === "/v1/platform/schedules") ||
    (["PATCH", "DELETE"].includes(req.method) && /^\/v1\/platform\/schedules\/sched_[\w-]+$/.test(path)) ||
    (req.method === "POST" && /^\/v1\/platform\/schedules\/sched_[\w-]+\/test-run$/.test(path)) ||
    (req.method === "GET" && /^\/v1\/platform\/schedules\/sched_[\w-]+\/runs$/.test(path));
  const moderation =
    (req.method === "GET" && /^\/v1\/platform\/moderation\/(reports(\/rpt_[\w-]+)?|queue)$/.test(path)) ||
    (req.method === "POST" && /^\/v1\/platform\/moderation\/(report|admin-action)$/.test(path));
  const social =
    /^\/v1\/platform\/(profiles(\/[\w-]+\/(un)?follow)?|blocks(\/[\w-]+)?|search|im\/(forward-artifact(\/assistant)?|notice-settings|project-reviews|inbox|threads\/[\w-]+\/(read|members\/[\w-]+)|messages\/[\w-]+(\/react)?))$/;
  const personal =
    /^\/v1\/platform\/(portfolio\/[\w-]+|visitor-questions(\/assistant)?|collaboration-records(\/assistant)?|privacy(\/assistant)?|botrank(\/assistant)?|social\/(feed|posts(\/[\w-]+)?)|bots|specialists|personal-agent|runner\/(assistants|control|unpair|status|pair-intents(\/[\w-]+)?)|im\/(assistant-requests|main-agent\/turn|draft-agent|threads\/[\w-]+\/draft-body))$/;
  const runner =
    /^\/v1\/runner\/(pair-exchange|disconnect|revoke|heartbeat|poll-control|jobs\/(claim|[\w-]+\/(status|progress|complete|fail|stopped)))$/;
  if (req.method === "GET" && /^\/v1\/runner\/jobs\/[\w-]+\/inputs\/[\w-]+$/.test(path))
    return api.emit("request", req, res);
  // The paired worker rechecks its grant before reading the project snapshot.
  if (runner.test(path) && (req.method === "POST" || (req.method === "GET" && path.endsWith("/status"))))
    return api.emit("request", req, res);
  if (
    (path === "/v1/platform/collaboration" && req.method === "GET") ||
    postDrafts ||
    schedules ||
    routes.test(path) ||
    events ||
    moderation ||
    social.test(path) ||
    personal.test(path)
  ) {
    // Keep browser tabs isolated even if another login set a shared session cookie.
    delete req.headers.cookie;
    if (
      !/^Bearer [^ ]+$/.test(req.headers.authorization || "") &&
      !["/v1/platform/auth/register", "/v1/platform/auth/login"].includes(path)
    )
      return res.writeHead(401).end("{}");
    if (path.endsWith("/raw")) res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    return api.emit("request", req, res);
  }
  res.writeHead(404).end();
});
server.keepAliveTimeout = api.keepAliveTimeout;
server.headersTimeout = api.headersTimeout;
server.listen(port, "127.0.0.1", () => {
  console.log("BotCamp http://127.0.0.1:" + server.address().port + "/");
});
function stop() {
  server.close();
  server.closeAllConnections();
  gateway.close();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
