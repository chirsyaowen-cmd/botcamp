#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="$(node scripts/release-policy.ts build-version)"
export BOTCAMP_RELEASE_VERSION="$VERSION"

OUT_DIR="${BOTCAMP_PORTABLE_OUT_DIR:-$REPO_ROOT/out/release}"
if [[ "$OUT_DIR" != /* || "$OUT_DIR" == "/" ]]; then
  echo "BOTCAMP_PORTABLE_OUT_DIR must be an absolute build directory." >&2
  exit 1
fi
PROFILE=core
if [[ "$#" == 2 && "$1" == "--profile" ]]; then
  PROFILE="$2"
elif [[ "$#" != 0 ]]; then
  echo "Usage: $0 [--profile core|runner|full]" >&2
  exit 2
fi
case "$PROFILE" in
  core) suffix=portable ;;
  runner|full) suffix="$PROFILE" ;;
  *) echo "Unknown runtime profile: $PROFILE" >&2; exit 2 ;;
esac
BUNDLE_BASENAME="BotCamp-${VERSION}-$suffix"
mkdir -p "$OUT_DIR"
STAGE_ROOT="$(mktemp -d "$OUT_DIR/.stage-$PROFILE.XXXXXXXX")"
BUNDLE_DIR="$STAGE_ROOT/$BUNDLE_BASENAME"
TARBALL_FILENAME="${BUNDLE_BASENAME}.tar.gz"
TARBALL_PATH="$OUT_DIR/$TARBALL_FILENAME"

cleanup_portable_staging() {
  if [[ -n "${STAGE_ROOT:-}" && -d "${STAGE_ROOT:-}" ]]; then
    rm -rf "$STAGE_ROOT"
  fi
}
trap cleanup_portable_staging EXIT

if [[ "${BOTCAMP_SKIP_BUILD:-0}" != "1" ]]; then
  echo "==> [1/4] Building BotCamp ($PROFILE)..."
  case "$PROFILE" in
    core) pnpm --filter @botcamp/api... --filter @botcamp/worker... --filter @botcamp/web... build ;;
    runner) pnpm --filter @botcamp/runner... build ;;
    full) pnpm build ;;
  esac
else
  echo "==> [1/4] Reusing existing workspace build outputs..."
fi

if [[ "$PROFILE" != runner ]] && ! grep -Fq "\"botcamp-app-shell-v$VERSION\"" apps/web/dist/client/sw.js; then
  echo "Rebuild the web client with BOTCAMP_RELEASE_VERSION=$VERSION before packaging." >&2
  exit 1
fi

echo "==> [2/4] Staging cross-platform portable bundle ($BUNDLE_BASENAME)..."
mkdir -p "$BUNDLE_DIR/bin" "$OUT_DIR"

export BOTCAMP_SOURCE_COMMIT="${BOTCAMP_SOURCE_COMMIT:-$(git rev-parse HEAD)}"
PROFILE_ENV="$PROFILE" REPO_ROOT_ENV="$REPO_ROOT" BUNDLE_DIR_ENV="$BUNDLE_DIR" VERSION_ENV="$VERSION" node --input-type=module - <<'NODE_STAGE'
import fs from "node:fs";
import { stageRuntimeApplication } from "./scripts/stage-desktop-runtime.ts";
import { portableDocumentation } from "./scripts/release-policy.ts";
import path from "node:path";

const repoRoot = fs.realpathSync(path.resolve(process.env.REPO_ROOT_ENV));
const bundleDir = fs.realpathSync(path.resolve(process.env.BUNDLE_DIR_ENV));
const version = process.env.VERSION_ENV;

const profile = process.env.PROFILE_ENV;
const production = stageRuntimeApplication(repoRoot, bundleDir, profile === "core" ? "portable" : profile);
const revision = process.env.BOTCAMP_SOURCE_COMMIT;
if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Missing source revision");
for (const [file, value] of Object.entries({ VERSION: version, RUNTIME_PROFILE: profile, SOURCE_COMMIT: revision })) {
  fs.writeFileSync(path.join(bundleDir, file), value + "\n");
}
if (profile === "runner") {
  console.log(JSON.stringify({event: "runner_staged", version, ...production}));
  process.exit(0);
}

// Reference documentation and deployment files.
const metadata = [
  "README.md",
  "README.zh-CN.md",
  path.join("scripts", "install-cloud-or-cli.sh"),
  path.join("scripts", "botrank-snapshot.mjs"),
  path.join("scripts", "postgres-migrate.mjs"),
  path.join("scripts", "postgres-migrate-core.mjs"),
  path.join("deploy", "docker-compose.postgres.yml"),
  path.join("deploy", "postgres", "init-app.sh"),
  path.join("deploy", "postgres", "README.md"),
  path.join("docs", "botrank", "migration.md"),
  ...["README", "acceptance", "region-load", "migration", "objects", "query", "redis", "schema", "vector"].map(name => path.join("docs", "postgres", name + ".md")),
  path.join("deploy", "docker-compose.cloud.yml"),
  path.join("deploy", "docker-compose.saas.yml"),
  path.join("deploy", "docker-compose.private.yml"),
  path.join("deploy", "Caddyfile"),
  path.join("deploy", "README.md"),
  path.join("deploy", "docker-compose.region.yml"),
  path.join("deploy", "REGIONS.md"),
  path.join("deploy", "backup-region.sh"),
];
for (const relFile of metadata) {
  const dest = path.join(bundleDir, relFile);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, relFile), dest);
}
fs.chmodSync(path.join(bundleDir, "deploy", "postgres", "init-app.sh"), 0o755);
// The source Dockerfile requires the entire workspace. Portable images use
// the same compiled packages and dependency closure as bin/botcamp.
fs.copyFileSync(path.join(repoRoot, "deploy", "Dockerfile.portable"), path.join(bundleDir, "Dockerfile"));
fs.writeFileSync(path.join(bundleDir, ".dockerignore"),
  "*\n!package.json\n!apps/\n!services/\n!packages/\n!node_modules/\n");

// Internal builds need immutable documentation URLs even before any tag exists.
for (const file of metadata.filter(name => name.endsWith(".md"))) {
  const doc = path.join(bundleDir, file);
  fs.writeFileSync(doc, portableDocumentation(fs.readFileSync(doc, "utf8"), process.env.BOTCAMP_SOURCE_COMMIT, {
    file: file.split(path.sep).join("/"),
    bundled: name => fs.existsSync(path.join(bundleDir, name)),
    inSource: name => fs.existsSync(path.join(repoRoot, name)),
  }));
}

for (const requiredPwaFile of ["index.html", "sw.js", "manifest.webmanifest"]) {
  const stagedPwaPath = path.join(bundleDir, "apps", "web", "dist", "client", requiredPwaFile);
  if (!fs.existsSync(stagedPwaPath) || !fs.statSync(stagedPwaPath).isFile() || fs.statSync(stagedPwaPath).size === 0) {
    throw new Error(`Missing required built PWA asset in staged bundle: apps/web/dist/client/${requiredPwaFile}`);
  }
}
console.log(
  JSON.stringify({
    event: "portable_bundle_staged",
    version,
    bundle_dir: bundleDir,
    ...production,
  }),
);
NODE_STAGE

cat > "$BUNDLE_DIR/bin/botcamp" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail

resolve_script_dir() {
  local source="${BASH_SOURCE[0]}"
  while [[ -L "$source" ]]; do
    local dir
    dir="$(cd -P "$(dirname "$source")" && pwd)"
    source="$(readlink "$source")"
    [[ "$source" != /* ]] && source="$dir/$source"
  done
  cd -P "$(dirname "$source")/.." && pwd
}

BOTCAMP_HOME="$(resolve_script_dir)"
VERSION="1.0.0"
if [[ -f "$BOTCAMP_HOME/VERSION" ]]; then
  VERSION="$(tr -d '[:space:]' < "$BOTCAMP_HOME/VERSION")"
fi

RUNNER_HOME=""
if [[ -f "$BOTCAMP_HOME/apps/runner/dist/cli.js" ]]; then
  RUNNER_HOME="$BOTCAMP_HOME"
elif [[ -f "$BOTCAMP_HOME/extensions/runner/apps/runner/dist/cli.js" ]]; then
  RUNNER_HOME="$BOTCAMP_HOME/extensions/runner"
fi
HAS_CORE=false
HAS_RUNNER=false
if [[ -f "$BOTCAMP_HOME/services/api/dist/cli.js" ]]; then HAS_CORE=true; fi
if [[ -n "$RUNNER_HOME" ]]; then HAS_RUNNER=true; fi

require_node24() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js >= 24 is required to run BotCamp portable CLI." >&2
    exit 1
  fi
  local major
  major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  if [[ "$major" -lt 24 ]]; then
    echo "Error: BotCamp requires Node.js >= 24 (detected: $(node -v))." >&2
    exit 1
  fi
}

# Older launchers created relative databases under the bundle even if the
# caller's directory existed. Do not strand a populated database on upgrade.
prefer_existing_database() {
  local file="${BOTCAMP_PLATFORM_DB_PATH:-}"
  if [[ -n "$file" && "$file" != /* && ! -e "$file" && -f "$BOTCAMP_HOME/$file" ]]; then
    export BOTCAMP_PLATFORM_DB_PATH="$BOTCAMP_HOME/$file"
    echo "Using the existing database in the installation. Back it up before moving to an external data directory." >&2
  fi
}

print_usage() {
  # A standalone launcher also provides help before its application is installed.
  if [[ "$HAS_CORE" == false && "$HAS_RUNNER" == true ]]; then
    echo "Usage: botcamp runner [pair <code|uri> [--once]] | profile | version"
    return
  fi
  cat <<EOF
BotCamp Portable CLI v${VERSION} (Linux / macOS / Windows WSL)

Usage:
  botcamp start  [--host 127.0.0.1] [--port 4020] [--data-dir ~/.botcamp-data]
                 Start API, Web UI, Worker and the optional local Runner
  botcamp server [--host 0.0.0.0] [--port 4020] [--data-dir ~/.botcamp-data]
                 Start BotCamp Cloud / API Server (headless server mode)
  botcamp collab <action> [--api-url URL | --db-path FILE] [--json JSON]
                 Run collaboration commands (see botcamp collab --help)
  botcamp runner [pair <code|uri> [--once]]
                 Start local Runner daemon or pair against a remote Cloud Server
  botcamp worker [--help]
                 Start background lifecycle GC worker
  botcamp profile
                 Show installed components (JSON)
  botcamp version
                 Show BotCamp version
  botcamp help
                 Show this help message

Key Environment Variables:
  HOST, PORT, BOTCAMP_PLATFORM_DB_PATH, BOTCAMP_DEPLOYMENT_MODE,
  BOTCAMP_CLEAN_WORKSPACE, BOTCAMP_DISABLE_DEMO_SEED,
  BOTCAMP_CORS_ORIGINS, BOTCAMP_API_URL
EOF
}

CMD="${1:-help}"
if [[ $# -gt 0 ]]; then
  shift
fi

case "$CMD" in
  profile)
    printf '{"core":%s,"runner":%s}\n' "$HAS_CORE" "$HAS_RUNNER"
    exit 0 ;;
  start|server|collab|worker)
    if [[ "$HAS_CORE" != true ]]; then
      echo "This package only runs botcamp runner. Install the core portable package for server commands." >&2
      exit 2
    fi ;;
esac

case "$CMD" in
  -h|--help|help)
    print_usage
    exit 0
    ;;
  -v|--version|version)
    echo "BotCamp ${VERSION} portable"
    exit 0
    ;;
  server)
    require_node24
    HOST_VAL="${HOST:-0.0.0.0}"
    PORT_VAL="${PORT:-4020}"
    DATA_DIR=""
    PASS_ARGS=()
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --host) HOST_VAL="${2:?--host requires a value}"; shift 2 ;;
        --port) PORT_VAL="${2:?--port requires a value}"; shift 2 ;;
        --data-dir) DATA_DIR="${2:?--data-dir requires a value}"; shift 2 ;;
        *) PASS_ARGS+=("$1"); shift ;;
      esac
    done
    export HOST="$HOST_VAL"
    export PORT="$PORT_VAL"
    export BOTCAMP_CLEAN_WORKSPACE="${BOTCAMP_CLEAN_WORKSPACE:-true}"
    export BOTCAMP_DISABLE_DEMO_SEED="${BOTCAMP_DISABLE_DEMO_SEED:-true}"
    if [[ -n "$DATA_DIR" ]]; then
      mkdir -p "$DATA_DIR"
      export BOTCAMP_PLATFORM_DB_PATH="$DATA_DIR/platform.sqlite"
    elif [[ -z "${BOTCAMP_PLATFORM_DB_PATH:-}" ]]; then
      mkdir -p "$HOME/.botcamp-data"
      export BOTCAMP_PLATFORM_DB_PATH="$HOME/.botcamp-data/platform.sqlite"
    fi
    prefer_existing_database
    # Keep user-provided data and backup paths relative to the caller.
    # Bash 3.2 treats an empty array as unset under nounset.
    exec node "$BOTCAMP_HOME/services/api/dist/cli.js" ${PASS_ARGS[@]+"${PASS_ARGS[@]}"}
    ;;
  collab)
    require_node24
    # v1.7.0 used this directory as cwd. Let the CLI find existing shelves
    # there without creating new user data under a replaceable release.
    export BOTCAMP_PORTABLE_HOME="$BOTCAMP_HOME"
    exec node "$BOTCAMP_HOME/services/api/dist/cli.js" collab ${@+"$@"}
    ;;
  worker)
    require_node24
    cd "$BOTCAMP_HOME"
    exec node "$BOTCAMP_HOME/services/worker/dist/cli.js" "$@"
    ;;
  runner)
    require_node24
    if [[ -z "$RUNNER_HOME" ]]; then
      echo "Local Runner is optional. Use install-cloud-or-cli.sh --runner-tarball with the matching core archive and --checksums, or use the full package." >&2
      exit 2
    fi
    cd "$RUNNER_HOME"
    exec node "$RUNNER_HOME/apps/runner/dist/cli.js" "$@"
    ;;
  start)
    require_node24
    HOST_VAL="${HOST:-127.0.0.1}"
    PORT_VAL="${PORT:-4020}"
    DATA_DIR="${BOTCAMP_DATA_DIR:-$HOME/.botcamp-data}"
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --host) HOST_VAL="${2:?--host requires a value}"; shift 2 ;;
        --port) PORT_VAL="${2:?--port requires a value}"; shift 2 ;;
        --data-dir) DATA_DIR="${2:?--data-dir requires a value}"; shift 2 ;;
        -h|--help) print_usage; exit 0 ;;
        *) echo "Unknown option for 'botcamp start': $1" >&2; exit 1 ;;
      esac
    done
    mkdir -p "$DATA_DIR"
    export HOST="$HOST_VAL"
    export PORT="$PORT_VAL"
    export BOTCAMP_PLATFORM_DB_PATH="${BOTCAMP_PLATFORM_DB_PATH:-$DATA_DIR/platform.sqlite}"
    prefer_existing_database
    export BOTCAMP_API_URL="${BOTCAMP_API_URL:-http://${HOST_VAL}:${PORT_VAL}}"
    export BOTCAMP_RUNNER_STATE_DIR="${BOTCAMP_RUNNER_STATE_DIR:-$DATA_DIR}"
    export BOTCAMP_LOCAL_WORKSTATION="${BOTCAMP_LOCAL_WORKSTATION:-1}"
    if [[ -n "$RUNNER_HOME" && "${BOTCAMP_DISABLE_RUNNER:-0}" != 1 ]]; then
      if [[ -z "${BOTCAMP_DEVICE_CREDENTIAL:-}" ]]; then
        WS_SECRET_FILE="$DATA_DIR/workstation-runner.secret"
        if [[ -f "$WS_SECRET_FILE" ]]; then
          BOTCAMP_DEVICE_CREDENTIAL="$(tr -d '[:space:]' < "$WS_SECRET_FILE")"
        fi
        if [[ -z "${BOTCAMP_DEVICE_CREDENTIAL:-}" || "${#BOTCAMP_DEVICE_CREDENTIAL}" -lt 24 ]]; then
          BOTCAMP_DEVICE_CREDENTIAL="bcc_ws_$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
          umask 077
          printf '%s\n' "$BOTCAMP_DEVICE_CREDENTIAL" > "$WS_SECRET_FILE"
        fi
        export BOTCAMP_DEVICE_CREDENTIAL
      fi
      export BOTCAMP_DEVICE_ID="${BOTCAMP_DEVICE_ID:-portable_workstation_runner}"
    else
      export BOTCAMP_DISABLE_RUNNER=1
    fi

    PIDS=()
    cleanup_stack() {
      for pid in ${PIDS[@]+"${PIDS[@]}"}; do
        if kill -0 "$pid" 2>/dev/null; then
          kill "$pid" 2>/dev/null || true
        fi
      done
      wait 2>/dev/null || true
    }
    trap cleanup_stack INT TERM EXIT

    echo "==> Starting BotCamp local stack on http://${HOST_VAL}:${PORT_VAL} (data: ${DATA_DIR})"
    node "$BOTCAMP_HOME/services/api/dist/cli.js" &
    PIDS+=($!)
    node "$BOTCAMP_HOME/services/worker/dist/cli.js" &
    PIDS+=($!)
    if [[ "${BOTCAMP_DISABLE_RUNNER:-0}" != "1" ]]; then
      node "$RUNNER_HOME/apps/runner/dist/cli.js" &
      PIDS+=($!)
    fi

    wait "${PIDS[0]}"
    ;;
  *)
    echo "Unknown command: '$CMD'" >&2
    echo "" >&2
    print_usage >&2
    exit 1
    ;;
esac
LAUNCHER

chmod 755 "$BUNDLE_DIR/bin/botcamp"

echo "==> [3/4] Running standalone portable bundle smoke test..."
"$BUNDLE_DIR/bin/botcamp" version
"$BUNDLE_DIR/bin/botcamp" --help >/dev/null
if [[ "$PROFILE" != core ]]; then
  "$BUNDLE_DIR/bin/botcamp" runner --help >/dev/null
fi
if [[ "$PROFILE" != runner ]]; then
node --input-type=module - "$BUNDLE_DIR/bin/botcamp" <<'NODE_SERVER_SMOKE'
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

// Let the OS allocate the port at bind time. All options are consumed by the
// launcher, exercising the empty argument list on macOS's native Bash.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "BotCamp server smoke "));
const server = spawn("/bin/bash", [
  process.argv[2], "server", "--host", "127.0.0.1", "--port", "0", "--data-dir", dataDir,
], {
  env: { PATH: process.env.PATH, HOME: dataDir, TMPDIR: dataDir },
  stdio: ["ignore", "pipe", "inherit"],
  timeout: 30_000, killSignal: "SIGKILL",
});
const closed = once(server, "close");
try {
  let base;
  for await (const line of createInterface({ input: server.stdout })) {
    if (!line.includes("botcamp_api_started")) continue;
    const started = JSON.parse(line);
    if (started.event === "botcamp_api_started") {
      base = started.url;
      break;
    }
  }
  assert.match(base ?? "", /^http:\/\/127\.0\.0\.1:[1-9]\d*$/, "Portable server failed to start");
  assert.ok(fs.statSync(path.join(dataDir, "platform.sqlite")).isFile());
  async function request(route, status, init = {}) {
    const res = await fetch(base + route, { ...init, signal: AbortSignal.timeout(5_000) });
    assert.equal(res.status, status, route + " returned HTTP " + res.status);
    return res.json();
  }
  const ready = await request("/readyz", 200);
  assert.ok(ready.ready && ready.db_ok);
  const collaboration = "/v1/platform/collaboration";
  await request(collaboration, 401);
  const account = await request("/v1/platform/auth/register", 201, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle: "smoke_user", display_name: "Smoke User", password: "smoke-password-123" }),
  });
  const headers = { authorization: "Bearer " + account.session_token };
  const home = await request(collaboration, 200, { headers });
  assert.ok(home.discovery && Array.isArray(home.projects));
  const collab = (...args) => spawnSync("/bin/bash", [process.argv[2], "collab", ...args], {
    env: { PATH: process.env.PATH, HOME: dataDir, TMPDIR: dataDir, BOTCAMP_SESSION_TOKEN: account.session_token },
    encoding: "utf8", timeout: 5_000,
  });
  const missing = collab();
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).ok, false);
  const cli = collab("home", "--api-url", base);
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), { ok: true, data: home });
  const logout = await request("/v1/platform/auth/logout", 200, { method: "POST", headers });
  assert.equal(logout.revoked, true);
  await request(collaboration, 401, { headers });
} finally {
  server.kill("SIGTERM");
  try {
    assert.deepEqual(await closed, [0, null], "Portable server did not shut down cleanly");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
console.log("Native /bin/bash server smoke test OK: /readyz, collaboration auth and SIGTERM");
NODE_SERVER_SMOKE

BUNDLE_DIR_ENV="$BUNDLE_DIR" node --input-type=module - <<'NODE_SMOKE'
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const bundleDir = process.env.BUNDLE_DIR_ENV;
if (!bundleDir) {
  throw new Error("Missing BUNDLE_DIR_ENV for portable bundle smoke test");
}
const apiEntryUrl = pathToFileURL(
  path.join(bundleDir, "services", "api", "dist", "index.js"),
).href;
const mod = await import(apiEntryUrl);
if (typeof mod.BotCampApiGateway !== "function" || typeof mod.CloudSyncService !== "function") {
  throw new Error("Portable bundle missing BotCampApiGateway or CloudSyncService export");
}
const smokeTmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-portable-smoke-"));
const dbPath = path.join(smokeTmp, "platform.sqlite");
const backupRoot = path.join(smokeTmp, "backups");
const prevBackupDir = process.env.BOTCAMP_BACKUP_DIR;
const prevAdminHandles = process.env.BOTCAMP_ADMIN_HANDLES;
process.env.BOTCAMP_BACKUP_DIR = backupRoot;
process.env.BOTCAMP_ADMIN_HANDLES = "smoke_admin";
const gw = new mod.BotCampApiGateway({
  autoSeedPlatform: false,
  platformDbPath: dbPath,
});
try {
  const health = await gw.dispatch({ method: "GET", path: "/healthz" });
  if (health.status !== 200 || !health.body.db_ok) {
    throw new Error("Portable bundle /healthz check failed");
  }
  const sw = await gw.dispatch({ method: "GET", path: "/sw.js" });
  if (sw.status !== 200 || typeof sw.body !== "string" || sw.body.trim().length === 0) {
    throw new Error(`Portable bundle /sw.js check failed (status=${String(sw.status)})`);
  }
  const manifest = await gw.dispatch({ method: "GET", path: "/manifest.webmanifest" });
  if (manifest.status !== 200 || typeof manifest.body !== "string" || manifest.body.trim().length === 0) {
    throw new Error(`Portable bundle /manifest.webmanifest check failed (status=${String(manifest.status)})`);
  }
  if (typeof gw.platformStore.backupBundleToDirAsync !== "function") {
    throw new Error("Portable bundle missing async backupBundleToDirAsync Worker method");
  }
  const reg = await gw.dispatch({
    method: "POST",
    path: "/v1/platform/auth/register",
    headers: { "content-type": "application/json" },
    body: {
      handle: "smoke_admin",
      display_name: "Smoke Admin",
      password: "smoke-password-123",
    },
  });
  if (reg.status !== 200 && reg.status !== 201) {
    throw new Error(`Portable bundle register failed (status=${String(reg.status)})`);
  }
  let asyncCalls = 0;
  let syncCalls = 0;
  const origAsync = gw.platformStore.backupBundleToDirAsync.bind(gw.platformStore);
  const origSync = gw.platformStore.backupBundleToDir.bind(gw.platformStore);
  gw.platformStore.backupBundleToDirAsync = async (dir) => {
    asyncCalls += 1;
    return origAsync(dir);
  };
  gw.platformStore.backupBundleToDir = (dir) => {
    syncCalls += 1;
    return origSync(dir);
  };
  const backupRes = await gw.dispatch({
    method: "POST",
    path: "/v1/platform/admin/backup",
    headers: {
      authorization: `Bearer ${reg.body.session_token}`,
      "content-type": "application/json",
    },
    isLoopbackRequest: true,
    body: {},
  });
  if (backupRes.status !== 201 || asyncCalls !== 1 || syncCalls !== 0) {
    throw new Error(
      `Portable bundle /v1/platform/admin/backup failed (status=${String(backupRes.status)}, asyncCalls=${String(asyncCalls)}, syncCalls=${String(syncCalls)})`,
    );
  }
  const verified = mod.PlatformStore.verifyBackupBundleDir(backupRes.body.backup_dir);
  if (!verified.ok) {
    throw new Error("Portable bundle backup verification failed");
  }
  console.log(
    "Portable bundle smoke test OK:",
    JSON.stringify({
      status: health.status,
      db_ok: health.body.db_ok,
      sw_status: sw.status,
      manifest_status: manifest.status,
      backup_status: backupRes.status,
      backup_worker_calls: asyncCalls,
    }),
  );
} finally {
  gw.close();
  if (prevBackupDir === undefined) {
    delete process.env.BOTCAMP_BACKUP_DIR;
  } else {
    process.env.BOTCAMP_BACKUP_DIR = prevBackupDir;
  }
  if (prevAdminHandles === undefined) {
    delete process.env.BOTCAMP_ADMIN_HANDLES;
  } else {
    process.env.BOTCAMP_ADMIN_HANDLES = prevAdminHandles;
  }
  fs.rmSync(smokeTmp, { recursive: true, force: true });
}
NODE_SMOKE
BUNDLE_DIR_ENV="$BUNDLE_DIR" node --input-type=commonjs -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
(async () => {
  const apiEntryUrl = pathToFileURL(
    path.join(process.env.BUNDLE_DIR_ENV, "services", "api", "dist", "index.js"),
  ).href;
  const mod = await import(apiEntryUrl);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-portable-cjs-smoke-"));
  const gw = new mod.BotCampApiGateway({
    autoSeedPlatform: false,
    platformDbPath: path.join(tmp, "platform.sqlite"),
  });
  try {
    const outDir = path.join(tmp, "backup-cjs");
    const manifest = await gw.platformStore.backupBundleToDirAsync(outDir);
    if (!manifest || !manifest.complete) {
      throw new Error("CJS-host backup Worker returned incomplete manifest");
    }
    const verified = mod.PlatformStore.verifyBackupBundleDir(outDir);
    if (!verified.ok) {
      throw new Error("CJS-host backup bundle verification failed");
    }
  } finally {
    gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
'

fi

echo "==> [4/4] Archiving $TARBALL_FILENAME and updating SHA256SUMS.txt..."
TAR_METADATA_ARGS=()
TAR_LIST_ARGS=()
if tar --no-mac-metadata -cf /dev/null -T /dev/null 2>/dev/null; then
  TAR_METADATA_ARGS+=(--no-mac-metadata)
  # macOS bsdtar silently folds AppleDouble records into their siblings even
  # in list mode. Disable that reader feature to count the raw entries.
  TAR_LIST_ARGS+=('--options=tar:!mac-ext')
fi
candidate="$STAGE_ROOT/$TARBALL_FILENAME"
COPYFILE_DISABLE=1 tar ${TAR_METADATA_ARGS[@]+"${TAR_METADATA_ARGS[@]}"} --exclude='._*' \
  -czf "$candidate" -C "$STAGE_ROOT" "$BUNDLE_BASENAME"
# Consume the whole listing so pipefail also catches a corrupt archive.
appledouble_count="$(tar ${TAR_LIST_ARGS[@]+"${TAR_LIST_ARGS[@]}"} -tzf "$candidate" |
  LC_ALL=C awk '/(^|\/)\._/ { n++ } END { print n+0 }')"
if [[ "$appledouble_count" != 0 ]]; then
  echo "Portable archive contains $appledouble_count AppleDouble entries" >&2
  exit 1
fi
mv -f "$candidate" "$TARBALL_PATH"
rm -rf "$STAGE_ROOT"

compute_sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1"
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    node -e "
      const crypto = require('node:crypto');
      const fs = require('node:fs');
      const h = crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex');
      console.log(h + '  ' + process.argv[1]);
    " "$1"
  fi
}

(
  cd "$OUT_DIR"
  NEW_LINE="$(compute_sha256 "$TARBALL_FILENAME")"
  if [[ -f "SHA256SUMS.txt" ]]; then
    grep -v "  ${TARBALL_FILENAME}\$" "SHA256SUMS.txt" > "SHA256SUMS.txt.tmp" || true
    mv "SHA256SUMS.txt.tmp" "SHA256SUMS.txt"
  fi
  echo "$NEW_LINE" >> "SHA256SUMS.txt"
)

echo "==> Done!"
ls -lh "$TARBALL_PATH" "$OUT_DIR/SHA256SUMS.txt"
grep "$TARBALL_FILENAME" "$OUT_DIR/SHA256SUMS.txt"
