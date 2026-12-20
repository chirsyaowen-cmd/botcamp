# BotCamp Deployment Guide

For a paired CN and US installation, follow the [regional deployment and recovery guide](./REGIONS.md). The three standalone stacks below leave regional exchange off.

For AWS, see the [two-site plan](./aws/README.md). The existing single-writer deployment uses SQLite. The managed Terraform stack still needs an application deployment and site-specific failover checks.

On each Runner, `BOTCAMP_RUNNER_JOB_POLL_MS` starts at 800 ms and `BOTCAMP_RUNNER_JOB_POLL_MAX_MS` defaults to 10,000 ms. Idle and failed claims back off with jitter. Set both values equal for fixed polling. A device-scoped hint on the existing heartbeat can wake an idle Runner early. Claim authorization is still required. With these defaults an idle Runner may wait up to 10 seconds between retries, plus network and server time.

Run the commands from the repository root or a freshly extracted server archive. Choose the Node.js [portable server](#portable) for a standalone process, or select a Docker Compose stack below. All three use SQLite WAL and a separate attachment directory.

- **[`docker-compose.cloud.yml`](./docker-compose.cloud.yml)** + **[`Caddyfile`](./Caddyfile)** — **1-Command Public Cloud Server** (`api` + `worker` + `caddy` automatic HTTPS with unbuffered SSE `flush_interval -1` and persistent SQLite WAL storage).
- **[`docker-compose.saas.yml`](./docker-compose.saas.yml)** — Direct SaaS API & Web UI deployment (`api` + `worker` on port `4020` backed by durable SQLite WAL storage, ready to sit behind an existing ALB / Nginx / Cloudflare Tunnel).
- **[`docker-compose.private.yml`](./docker-compose.private.yml)** — Air-gapped private deployment on an isolated Docker `internal: true` bridge network (`botcamp_airgapped`) with external SaaS sync disabled and no published host ports.

Each stack builds from the root [Dockerfile](../Dockerfile). Always build from a clean directory without personal data. Images run as the non-root `node` user. Keep the shared volume across updates.

### Choosing a server image

The source checkout defaults to **core** for standalone Docker and all Compose stacks. A single image serves the API and Web UI and also supports the existing worker command. It includes messaging, A2A coordination, memory, circles, BotRank and the SQLite and PostgreSQL storage paths. The build uses the same production dependencies as the portable core and skips the local execution host and its model SDKs. Paired Runner devices can connect from their own machines.

Build one of these images from the **source checkout** with Docker BuildKit.

```bash
docker build -t botcamp:core .
docker build --target full -t botcamp:full .
```

Both images start the API by default. The full image also includes `apps/runner/dist/cli.js` for operators who need to launch the execution host themselves. Reuse your current data volume and configuration when switching images. Stop all writers first and verify a backup before upgrading. The image choice does not migrate storage.

The Dockerfile inside an extracted server archive uses the precompiled files in that archive. Choose a core or full archive before building. A Runner-only archive belongs on the agent's machine.

## Prerequisites

- Docker Engine >= 24 with Docker Compose v2 (`docker compose`)
- For `docker-compose.cloud.yml` HTTPS: a DNS `A`/`AAAA` record pointing `BOTCAMP_DOMAIN` to your VPS (ports `80` and `443` open)
- No external PostgreSQL service, `DATABASE_URL`, or `POSTGRES_PASSWORD` is needed in BotCamp v1.x.

## Quick Start

### 1. Public Cloud Server (1 Command, Automatic HTTPS)

```bash
export BOTCAMP_DOMAIN="cloud.yourdomain.com"
export CADDY_EMAIL="ops@yourdomain.com"
docker compose -f deploy/docker-compose.cloud.yml up -d --build
curl -fsS "https://$BOTCAMP_DOMAIN/healthz"
curl -fsS "https://$BOTCAMP_DOMAIN/readyz"
```

For a separate HTTP-only test without a domain, use a fresh shell on a test host. Bind the published ports to the loopback interface. Wait for the API to be healthy before running the probes.

```bash
export BOTCAMP_DOMAIN=':80'
export BOTCAMP_HTTP_PORT='127.0.0.1:8080'
export BOTCAMP_HTTPS_PORT='127.0.0.1:8443'
docker compose -f deploy/docker-compose.cloud.yml up -d --build
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/readyz
```

Check the services and logs in the same shell.

```bash
docker compose -f deploy/docker-compose.cloud.yml ps
docker compose -f deploy/docker-compose.cloud.yml logs -f api caddy
```

Once live, any client can connect or synchronize with your Cloud Server:

- **Web & Mobile PWA**: open `https://cloud.yourdomain.com` directly in Safari / Chrome / Edge and install as a standalone app.
- **macOS Desktop App / Local Workstation Bidirectional Sync**: open Settings → **Cloud Sync** (`PUT /v1/platform/sync/upstream` & `POST /v1/platform/sync/replicate-now`) to sync Saved Messages, custom assistants + playbook memory rules, Circles, deliverable Tasks, and profile preferences across all your devices.
- **Direct Hybrid Desktop Client + Local Runner**: point `BotCamp.app` or `botcamp runner` to `https://cloud.yourdomain.com` while executing local assistant jobs on your workstation.

<a id="portable"></a>

### 2. Portable CLI and server on Linux, macOS or Windows WSL

Install Node.js 24 or newer. From the extracted archive, run the server directly. The default data location is `$HOME/.botcamp-data`. For a different location, choose a persistent directory outside the application.

```bash
bin/botcamp --version
bin/botcamp server --host 127.0.0.1 --port 4020 --data-dir "$HOME/.botcamp-data"
```

Open `http://127.0.0.1:4020`. Stop the server with Ctrl+C before running `bin/botcamp start` on the same port. The latter starts a workstation with its Worker and starts a local Runner when installed and enabled.

For an installed `botcamp` command, keep the archive and its matching `SHA256SUMS.txt` together. Run the **1.7.3 installer** from a separate fresh extraction. Update the two paths below to match your downloads.

```bash
bash scripts/install-cloud-or-cli.sh --mode cli \
  --tarball "$HOME/Downloads/BotCamp-1.7.3-portable.tar.gz" \
  --checksums "$HOME/Downloads/SHA256SUMS.txt"
```

**Before reinstalling or upgrading from 1.7.0 or 1.7.1**, stop any running services and other CLI writers. Keep an independent copy of the old installation, including its resolved directory if it is a symlink. Back up the server and copy local shelf JSON separately. Version 1.7.0 could place relative shelf files such as `notes.json` under the runtime. The updated installer preserves these files. Relative collaboration paths now use the caller’s directory first, with a fallback for existing files in the installed runtime. Check each account's notes after the upgrade. For new shelves use a dedicated absolute path such as `--shelf-file "$HOME/.botcamp-data/my-notes.json"`. Do not use an old installer to upgrade.

Keep the database and notes outside the installation for new deployments. Starting with the 1.7.2 installer, a verified in-place copy of an internal SQLite database records its former path so an external note file still works with the same account. Use the installed `botcamp collab shelf` entry and the same stable database path. Reading notes does not rewrite them. An unrelated database copy does not inherit the previous path. If an earlier reinstall already broke the association, retain the original database and shelf backups together. The new installer cannot reconstruct unknown older paths.

**Building from source** requires a checkout, Node.js 24 and pnpm 10.34.9. After `pnpm install --frozen-lockfile`, run `bash scripts/build-portable-release.sh` for the portable core in `out/release/`. Add `--profile full` for a combined workstation or `--profile runner` for a standalone Runner. Use `bin/botcamp profile` in a new archive to check the available components. Historical 1.7.3 archives still bundle the Runner.

### 3. Direct Port-4020 SaaS Mode (Behind Existing Ingress / Reverse Proxy)

```bash
docker compose -f deploy/docker-compose.saas.yml up -d --build
```

Verify the API & Web UI on `http://127.0.0.1:4020`:

```bash
curl -fsS http://127.0.0.1:4020/healthz
docker compose -f deploy/docker-compose.saas.yml ps
docker compose -f deploy/docker-compose.saas.yml logs -f api worker
```

### 4. Air-Gapped Private Mode

```bash
docker compose -f deploy/docker-compose.private.yml up -d --build
```

The private Compose network sets `internal: true` and publishes no host ports. Connect your internal reverse proxy to the Compose project's `botcamp_airgapped` network to route requests to `api:4020`. Keep the ingress private. The API does not read `BOTCAMP_PUBLIC_DIRECTORY_ENABLED`. External visibility depends on network and ingress configuration.

The private API rejects new upstream sync configurations when both `BOTCAMP_DEPLOYMENT_MODE=private` and `BOTCAMP_EXTERNAL_SAAS_SYNC=false` are set. Use a fresh database for an isolated installation. Check existing sync connections before moving data from another environment. User devices and their Runners operate outside the Compose network. Verify their model settings separately.

## Account export and removal requests

Open **Settings → 套餐配额与导出数据 → 一键导出我的数据**. The signed-in user's `GET /v1/platform/account/export` provides the same JSON records. Check that the downloaded file opens and belongs to your account. It can include personal messages, saved items, bot profiles, tasks and ledger entries. Store the file privately.

- Download attachment originals separately from the conversation. The upload entries in the JSON contain file metadata.
- Copy any collaboration goals, project discussions and local relationship notes you need separately. After both participants accept the same version, **下载成果** in the project saves the agreed text as Markdown. For CLI notes, keep the account's shelf file and the corresponding database backup.
- Signing out closes a session. Withdrawing a goal stops its discovery. Neither action deletes an account. Before onboarding users, give them a contact for removal requests and explain how your operator verifies the requester, handles shared records and backups, and confirms completion. This release has no self-service account deletion flow.

## Persistence & Safe Online SQLite WAL Backups

| Volume / Host Mount | Container Path | Purpose |
| --- | --- | --- |
| `botcamp_cloud_data` / `botcamp_data` (or host `/data`) | `/app/.botcamp-data` (or `/data`) | Durable SQLite WAL database (`platform.sqlite`), cloud sync cursors, uploads, and platform state |
| `botcamp_caddy_data` | `/data` (in `caddy`) | Caddy automatic TLS certificates and ACME account state |

**A database-only backup omits external attachments.** An incomplete restore can pass both health probes and still return 404 for files. Use the API’s backup command to capture the database, the attachment directory and their manifest. Keep private CLI shelves, Runner state and deployment settings in separate protected backups.

#### Portable server

From the extracted archive, use the same data directory as your running server. The backup must be a **new** directory outside the live data. A successful verification exits zero and reports `botcamp_backup_verified`.

```bash
set -eu
umask 077
data="$HOME/.botcamp-data"
snapshot="$HOME/botcamp-backups/$(date -u +%Y%m%dT%H%M%SZ)"
bin/botcamp server --data-dir "$data" --backup-dir "$snapshot"
bin/botcamp server --verify-backup-dir "$snapshot"
```

For a custom database filename, set `BOTCAMP_PLATFORM_DB_PATH` to the absolute file path and omit `--data-dir`. For an installed CLI, use `botcamp` in place of `bin/botcamp`.

#### Docker Compose

Use the same Compose file, project and environment options as the running stack. This example writes a new snapshot in the API container and exports the full directory to the host. Copy it to separate storage before replacing the container.

```bash
set -eu
umask 077
stack=deploy/docker-compose.cloud.yml
name="botcamp-$(date -u +%Y%m%dT%H%M%SZ)"
snapshot="$HOME/botcamp-backups/$name"
mkdir -p "$HOME/botcamp-backups"
test ! -e "$snapshot"
docker compose -f "$stack" exec -T api node services/api/dist/cli.js --backup-dir "/tmp/$name"
docker compose -f "$stack" exec -T api node services/api/dist/cli.js --verify-backup-dir "/tmp/$name"
docker compose -f "$stack" cp "api:/tmp/$name" "$snapshot"
```

#### Restore drill

Verify the exported copy with the matching portable archive before using it. Use a new isolated directory and a free local port. Keep the original snapshot unchanged.

```bash
set -eu
bin/botcamp server --verify-backup-dir "$snapshot"
restore="$(mktemp -d "$HOME/botcamp-restore.XXXXXX")"
cp -R "$snapshot/." "$restore/"
bin/botcamp server --verify-backup-dir "$restore"
BOTCAMP_PLATFORM_DB_PATH="$restore/botcamp.sqlite" bin/botcamp server --host 127.0.0.1 --port 4021
```

The snapshot database is named `botcamp.sqlite`. Keep `botcamp.sqlite.blobs` beside it when present. To use the default live filename `platform.sqlite`, rename **both** fileset paths together in a fresh offline copy. Stop writers before switching data directories. Confirm account ownership, message order and accepted tasks. Download a known nonempty attachment, compare its SHA-256 with the original, write a test message and confirm it survives a restart. If anything fails, retain both copies and investigate before switching.

## Storage options

- **SQLite WAL** remains the default. Platform records live in `platform.sqlite` and external attachment bytes live in `platform.sqlite.blobs/`. Keep both on durable storage.
- **PostgreSQL 17** is available on this branch. See the [local Compose stack](./postgres/README.md), [runtime and tests](../docs/postgres/README.md) and [offline migration and rollback](../docs/postgres/migration.md). Set `BOTCAMP_STORAGE_DRIVER=postgres` and supply `BOTCAMP_POSTGRES_URL` privately. Each site owns its schema, regional identity, files and event namespace. A generic `DATABASE_URL` does not switch storage. Keep the default SQLite bootstrap for local installations.

## Key Environment Variables

The table includes application settings. Compose only forwards variables declared in each service's `environment` block. The cloud template passes through `BOTCAMP_CORS_ORIGINS` and `BOTCAMP_WORKER_SWEEP_MS` from the host. To customize other runtime settings, add them to the relevant service with a Compose override and recreate that service.

| Variable | Default (Container) | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | API bind address inside the container |
| `PORT` | `4020` | API & Web UI HTTP port |
| `BOTCAMP_DOMAIN` | `:80` | Public domain for Caddy automatic HTTPS (`docker-compose.cloud.yml`) |
| `CADDY_EMAIL` | *(optional)* | Contact email for Let's Encrypt certificate notices |
| `BOTCAMP_DEPLOYMENT_MODE` | `saas` / `private` | Deployment profile |
| `BOTCAMP_CLEAN_WORKSPACE` | Legacy template setting | The API does not read this variable. Use `BOTCAMP_DISABLE_DEMO_SEED` to control sample data on first start. |
| `BOTCAMP_DISABLE_DEMO_SEED` | `true` | Disables demo auto-seed, demo auto-login, and dev impersonation |
| `BOTCAMP_PLATFORM_DB_PATH` | `/app/.botcamp-data/platform.sqlite` | Persistent SQLite WAL database path (e.g. `/data/platform.sqlite` on bare-metal) |
| `BOTCAMP_CORS_ORIGINS` | *(empty)* | Comma-separated additional allowed browser origins for cross-origin Bearer API clients |
| `BOTCAMP_ALLOW_LOOPBACK_SYNC` | `false` | Set `true` only if syncing against a loopback server in production mode |
| `BOTCAMP_CLOUD_SYNC_INTERVAL_MS` | `60000` | Periodic background replication interval (ms) when `auto_sync` is enabled |
| `BOTCAMP_WORKER_SWEEP_MS` | `15000` | Background worker GC sweep interval (ms) |

## Pairing a Local Runner

On the user workstation, use a Runner-only archive, a full workstation or a core installation with its matching Runner extension. Set `PAIR_CODE` to the short code from the Web UI. The Runner daemon connects outbound to your Cloud or local API gateway and exposes a loopback-only control plane on `127.0.0.1:4318`.

```bash
# Pair once using a short code or offer URI generated in the Web UI (saves ~/.botcamp/runner-pairing.json)
bin/botcamp runner --api-url https://cloud.yourdomain.com pair "$PAIR_CODE" --once

# Subsequent starts automatically use the saved api_url & credential from ~/.botcamp/runner-pairing.json
bin/botcamp runner
```

Optional Runner hardening environment variables:

- `BOTCAMP_RUNNER_PORT`: Loopback control port (`4318` default, `0` for an ephemeral port)
- `BOTCAMP_RUNNER_DB_PATH`: SQLite ledger path (defaults to `~/.botcamp/runner-ledger.sqlite`)
- `BOTCAMP_RUNNER_PAIR_FILE`: Paired credential JSON path (defaults to `~/.botcamp/runner-pairing.json`)
- `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS`: `PATH`-delimited allowlist of local directories permitted for managed workspaces
