#!/usr/bin/env bash
set -euo pipefail

# A build environment must never change the public download channel.
# Install a candidate explicitly with --version, --tarball and --checksums.
VERSION="1.7.3"
MODE="cli"
TARBALL_PATH=""
RUNNER_ARCHIVE=""
CORE_ONLY=0
CHECKSUM_FILE=""
INSTALL_DIR="${BOTCAMP_INSTALL_DIR:-$HOME/.local/share/botcamp}"
BIN_DIR="${BOTCAMP_BIN_DIR:-$HOME/.local/bin}"
CLOUD_DIR="${BOTCAMP_CLOUD_DIR:-$HOME/botcamp-cloud}"
CLOUD_DOMAIN="${BOTCAMP_DOMAIN:-:80}"
CADDY_EMAIL_VAL="${CADDY_EMAIL:-}"
CLOUD_DOMAIN_EXPLICIT="0"
CADDY_EMAIL_EXPLICIT="0"
HTTP_PORT_EXPLICIT="0"
HTTPS_PORT_EXPLICIT="0"
CORS_ORIGINS_EXPLICIT="0"
if [[ "${BOTCAMP_DOMAIN+x}" == "x" ]]; then CLOUD_DOMAIN_EXPLICIT="1"; fi
if [[ "${CADDY_EMAIL+x}" == "x" ]]; then CADDY_EMAIL_EXPLICIT="1"; fi
if [[ "${BOTCAMP_HTTP_PORT+x}" == "x" ]]; then HTTP_PORT_EXPLICIT="1"; fi
if [[ "${BOTCAMP_HTTPS_PORT+x}" == "x" ]]; then HTTPS_PORT_EXPLICIT="1"; fi
if [[ "${BOTCAMP_CORS_ORIGINS+x}" == "x" ]]; then CORS_ORIGINS_EXPLICIT="1"; fi
RELEASE_REPO="${BOTCAMP_RELEASE_REPO:-LookJohnny/botcamp}"
TARBALL_URL="${BOTCAMP_TARBALL_URL:-}"
DRY_RUN="0"

print_usage() {
  cat <<EOF
BotCamp Universal Installer (Linux / macOS / Windows WSL)

Usage:
  install-cloud-or-cli.sh [--mode cli|cloud] [options]

Modes:
  --mode cli      Install portable BotCamp CLI & local workstation runtime (default)
  --mode cloud    Configure 1-command Docker Compose Public Cloud Server (Caddy HTTPS + SQLite WAL)

CLI Mode Options:
  --version <ver>       Release version (public default: ${VERSION})
  --tarball <path>      Install from a local BotCamp-<ver>-portable.tar.gz archive
  --runner-tarball <path>   Add the matching, checksum-verified Runner to the core archive
  --core-only           Explicitly switch a configured workstation to the core runtime
  --checksums <path>    Trusted SHA256SUMS.txt (required for preview/rc builds)
  --install-dir <dir>   Target runtime directory (default: ${INSTALL_DIR})
  --bin-dir <dir>       Target bin symlink directory (default: ${BIN_DIR})

Cloud Mode Options:
  --domain <host>       Public domain for Caddy automatic HTTPS (default: :80)
  --email <email>       Optional ACME email for Let's Encrypt
  --dir <dir>           Cloud deployment directory (default: ${CLOUD_DIR})
  --dry-run             Stage files without invoking docker compose up

General Options:
  -h, --help            Show this help message

Examples:
  # Install portable CLI from local build output
  bash scripts/install-cloud-or-cli.sh --mode cli --tarball out/release/BotCamp-1.7.3-portable.tar.gz

  # Deploy 1-command public Cloud Server on a VPS
  bash scripts/install-cloud-or-cli.sh --mode cloud --domain cloud.yourdomain.com --email ops@yourdomain.com
EOF
}

require_opt_value() {
  local flag="$1"
  local val="${2-}"
  if [[ -z "$val" || "$val" == --* ]]; then
    echo "Error: Option '${flag}' requires a non-empty value (got '${val:-<missing>}')." >&2
    print_usage >&2
    exit 1
  fi
}

assert_no_crlf() {
  local name="$1"
  local val="$2"
  if [[ "$val" == *$'\n'* || "$val" == *$'\r'* ]]; then
    echo "Error: Value for '${name}' must not contain CR or LF characters." >&2
    exit 1
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) require_opt_value "$1" "${2-}"; MODE="$2"; shift 2 ;;
    --version) require_opt_value "$1" "${2-}"; VERSION="$2"; shift 2 ;;
    --tarball) require_opt_value "$1" "${2-}"; TARBALL_PATH="$2"; shift 2 ;;
    --runner-tarball) require_opt_value "$1" "${2-}"; RUNNER_ARCHIVE="$2"; shift 2 ;;
    --core-only) CORE_ONLY=1; shift ;;
    --checksums) require_opt_value "$1" "${2-}"; CHECKSUM_FILE="$2"; shift 2 ;;
    --install-dir) require_opt_value "$1" "${2-}"; INSTALL_DIR="$2"; shift 2 ;;
    --bin-dir) require_opt_value "$1" "${2-}"; BIN_DIR="$2"; shift 2 ;;
    --domain) require_opt_value "$1" "${2-}"; CLOUD_DOMAIN="$2"; CLOUD_DOMAIN_EXPLICIT="1"; shift 2 ;;
    --email) require_opt_value "$1" "${2-}"; CADDY_EMAIL_VAL="$2"; CADDY_EMAIL_EXPLICIT="1"; shift 2 ;;
    --dir) require_opt_value "$1" "${2-}"; CLOUD_DIR="$2"; shift 2 ;;
    --dry-run) DRY_RUN="1"; shift ;;
    -h|--help) print_usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; print_usage >&2; exit 1 ;;
  esac
done

compute_sha256_hex() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    node -e "
      const crypto = require('node:crypto');
      const fs = require('node:fs');
      console.log(crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'));
    " "$1"
  fi
}

TMP_DOWNLOAD_DIR=""
TMP_STAGING_DIR=""
TMP_ENV_FILE=""
cleanup_tmp() {
  if [[ -n "${TMP_DOWNLOAD_DIR:-}" && -d "${TMP_DOWNLOAD_DIR:-}" ]]; then
    rm -rf "$TMP_DOWNLOAD_DIR"
  fi
  if [[ -n "${TMP_STAGING_DIR:-}" && -d "${TMP_STAGING_DIR:-}" ]]; then
    rm -rf "$TMP_STAGING_DIR"
  fi
  if [[ -n "${TMP_ENV_FILE:-}" && -f "${TMP_ENV_FILE:-}" ]]; then
    rm -f "$TMP_ENV_FILE"
  fi
}
trap cleanup_tmp EXIT

atomic_symlink() {
  local target="$1"
  local dest="$2"
  local dest_dir dest_base tmp_link
  dest_dir="$(dirname "$dest")"
  dest_base="$(basename "$dest")"
  tmp_link="${dest_dir}/.${dest_base}.tmp.$$.${RANDOM}"
  rm -f "$tmp_link"
  if command -v node >/dev/null 2>&1; then
    if node -e '
      const fs = require("node:fs");
      const [target, tmpLink, dest] = process.argv.slice(1);
      fs.symlinkSync(target, tmpLink);
      fs.renameSync(tmpLink, dest);
    ' "$target" "$tmp_link" "$dest"; then
      return 0
    fi
    rm -f "$tmp_link"
    return 1
  elif command -v python3 >/dev/null 2>&1; then
    if python3 -c '
import os, sys
target, tmp_link, dest = sys.argv[1], sys.argv[2], sys.argv[3]
os.symlink(target, tmp_link)
os.rename(tmp_link, dest)
' "$target" "$tmp_link" "$dest"; then
      return 0
    fi
    rm -f "$tmp_link"
    return 1
  else
    ln -s "$target" "$tmp_link"
    if mv -Tf "$tmp_link" "$dest" 2>/dev/null || mv -f "$tmp_link" "$dest"; then
      return 0
    fi
    rm -f "$tmp_link"
    return 1
  fi
}

entry_is_protected_user_data() {
  local entry_path="$1"
  local name
  name="$(basename "$entry_path")"
  if [[ "$name" == ".botcamp-data" ]]; then
    return 0
  fi
  case "$name" in
    *.sqlite|*.sqlite-wal|*.sqlite-shm|*.sqlite.blobs|*.sqlite3|*.db)
      return 0
      ;;
  esac
  if [[ -d "$entry_path" && ! -L "$entry_path" ]]; then
    case "$name" in
      apps|bin|deploy|node_modules|packages|scripts|services)
        return 1
        ;;
    esac
    if find "$entry_path" -maxdepth 4 \( -name '*.sqlite' -o -name '*.sqlite-wal' -o -name '*.sqlite-shm' -o -name '*.sqlite3' -o -name '*.db' -o -name 'backup-manifest.json' \) -print -quit 2>/dev/null | grep -q .; then
      return 0
    fi
  fi
  return 1
}

verify_preserved_entry() {
  local src_path="$1"
  local dst_path="$2"
  if [[ ! -e "$dst_path" && ! -L "$dst_path" ]]; then
    return 1
  fi
  if [[ -f "$src_path" && ! -L "$src_path" ]]; then
    cmp -s "$src_path" "$dst_path"
    return $?
  fi
  if [[ -d "$src_path" && ! -L "$src_path" ]]; then
    local rel_file
    while IFS= read -r -d '' rel_file; do
      local src_f="${src_path}/${rel_file#./}"
      local dst_f="${dst_path}/${rel_file#./}"
      if [[ ! -f "$dst_f" ]]; then
        return 1
      fi
      cmp -s "$src_f" "$dst_f" || return 1
    done < <(cd "$src_path" && find . -type f -print0)
  fi
  return 0
}

# collab --shelf-file accepts arbitrary filenames. Preserve its private
# files even in custom subdirectories, without copying old executable code
# or following links outside the release. Fail before switching on any error.
preserve_portable_shelves() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js 24+ is required to migrate local notes. Existing installation unchanged." >&2
    exit 1
  fi
  node - "$1" "$2" <<'NODE_SHELVES'
const fs = require("node:fs");
const path = require("node:path");
const [previous, staged] = process.argv.slice(2).map(p => fs.realpathSync(p));
// An absolute shelf can live anywhere. Never scan for or rewrite it. Keep
// verified predecessor paths for each copied database in the new runtime.
const manifestName = ".botcamp-db-moves";
const oldManifest = path.join(previous, manifestName);
const old = fs.lstatSync(oldManifest, {throwIfNoEntry: false});
const moves = old?.isFile() ? JSON.parse(fs.readFileSync(oldManifest, "utf8")) : [];
if (!Array.isArray(moves)) throw new Error("Invalid portable database history.");
const relocated = [];
function identity(file) {
  const stat = fs.statSync(file, {bigint: true});
  return String(stat.dev) + ":" + String(stat.ino) + ":" + String(stat.birthtimeNs);
}
function recordCopy(src, dest) {
  if (fs.realpathSync(src) !== src || fs.realpathSync(dest) !== dest) throw new Error("Invalid database copy.");
  require("node:child_process").execFileSync("cmp", ["-s", src, dest]);
  const match = moves.find(m => m?.file === src && m.id === identity(src));
  const aliases = match ? match.aliases : [];
  if (!Array.isArray(aliases) || !aliases.every(a => typeof a === "string" && path.isAbsolute(a))) {
    throw new Error("Invalid database path history.");
  }
  relocated.push({file: dest, id: identity(dest), aliases: [...new Set([...aliases, src])]});
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const src = path.join(dir, entry.name);
    const dest = path.join(staged, path.relative(previous, src));
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.endsWith(".sqlite.blobs") &&
          !fs.existsSync(path.join(src, "backup-manifest.json"))) walk(src);
      continue;
    }
    if (!entry.isFile()) continue;
    // Match actual SQLite files and the localShelf prefix regardless of extension.
    const fd = fs.openSync(src, "r");
    const prefix = Buffer.alloc(16);
    try { fs.readSync(fd, prefix); } finally { fs.closeSync(fd); }
    if (prefix.toString() === "SQLite format 3\0" && fs.lstatSync(dest, {throwIfNoEntry: false})?.isFile()) {
      recordCopy(src, dest);
      continue;
    }
    const marker = prefix.subarray(0, 9).toString() === '{"scope":';
    if (!marker && !(dir === previous && entry.name.endsWith(".json"))) continue;
    const alreadyCopied = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (alreadyCopied && !marker) continue;
    if (alreadyCopied && !alreadyCopied.isFile()) throw new Error("Shelf path conflicts with the new release.");
    const raw = fs.readFileSync(src);
    if (alreadyCopied && !raw.equals(fs.readFileSync(dest))) throw new Error("Conflicting shelf in new release.");
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    if (!fs.realpathSync(path.dirname(dest)).startsWith(staged + path.sep) && path.dirname(dest) !== staged) {
      throw new Error("Unexpected shelf destination outside staged release.");
    }
    let output = raw;
    if (marker) {
      const shelf = JSON.parse(raw);
      // A direct SQLite scope contains the physical path of the previous
      // release. Rebind only when this same database was copied and verified.
      if (Array.isArray(shelf.notes) && typeof shelf.scope === "string") {
        const [db, actor] = JSON.parse(shelf.scope);
        if (typeof db === "string" && db.startsWith(previous + path.sep) && fs.existsSync(db)) {
          const copy = path.join(staged, path.relative(previous, db));
          if (fs.realpathSync(db) !== db || fs.realpathSync(copy) !== copy) throw new Error("Invalid relocated database.");
          require("node:child_process").execFileSync("cmp", ["-s", db, copy]);
          shelf.scope = JSON.stringify([copy, actor]);
          output = Buffer.from(JSON.stringify(shelf) + "\n");
        }
      }
    }
    if (!alreadyCopied || output !== raw) fs.writeFileSync(dest, output, { mode: 0o600 });
    if (!fs.readFileSync(dest).equals(output)) throw new Error("Shelf verification failed.");
    if (marker) console.log("==> Preserved a private shelf. Use --shelf-file with a permanent absolute path for new notes.");
  }
}
walk(previous);
if (relocated.length) {
  fs.writeFileSync(path.join(staged, manifestName), JSON.stringify(relocated) + "\n", {flag: "wx", mode: 0o600});
}
NODE_SHELVES
}

verify_archive() {
    local archive_file="$1"
    if [[ ! -f "$CHECKSUM_FILE" ]]; then
      echo "Error: Checksum file not found at '$CHECKSUM_FILE'." >&2
      exit 1
    fi
    local basename_file expected actual
    basename_file="$(basename "$archive_file")"
    expected="$(awk -v f="$basename_file" '$2 == f {n++; if (NF==2) hash=$1} END {if (n==1) print hash}' "$CHECKSUM_FILE")"
    if [[ ! "$expected" =~ ^[a-f0-9]{64}$ ]]; then
      echo "Error: Expected one SHA-256 entry for '$basename_file' in '$CHECKSUM_FILE'." >&2
      exit 1
    fi
    actual="$(compute_sha256_hex "$archive_file")"
    if [[ "$actual" != "$expected" ]]; then
      echo "Error: SHA-256 mismatch for '$basename_file' (expected $expected, got $actual)." >&2
      exit 1
    fi
    echo "==> Verified SHA-256 checksum ($actual)"
}

install_cli() {
  assert_no_crlf "VERSION" "$VERSION"
  if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(preview|rc)\.[1-9][0-9]*)?$ ]]; then
    echo "Error: Invalid release version." >&2
    exit 1
  fi
  if [[ "$VERSION" == *-* && ( -z "$TARBALL_PATH" || -z "$CHECKSUM_FILE" ) ]]; then
    echo "Error: An internal candidate needs --tarball and --checksums from the approved build." >&2
    exit 1
  fi
  assert_no_crlf "INSTALL_DIR" "$INSTALL_DIR"
  assert_no_crlf "BIN_DIR" "$BIN_DIR"

  # Normalize trailing slash and refuse destructive root paths
  INSTALL_DIR="${INSTALL_DIR%/}"
  if [[ -z "$INSTALL_DIR" || "$INSTALL_DIR" == "/" ]]; then
    echo "Error: Refusing invalid --install-dir '${INSTALL_DIR:-/}'." >&2
    exit 1
  fi

  if ! command -v node >/dev/null 2>&1; then
    echo "Warning: Node.js >= 24 is not currently on PATH. Install Node.js 24+ before running 'botcamp'." >&2
  else
    local major
    major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
    if [[ "$major" -lt 24 ]]; then
      echo "Warning: Detected Node $(node -v); BotCamp requires Node.js >= 24." >&2
    fi
  fi

  local archive_file="$TARBALL_PATH"
  if [[ -z "$archive_file" ]]; then
    local url="${TARBALL_URL:-https://github.com/${RELEASE_REPO}/releases/download/v${VERSION}/BotCamp-${VERSION}-portable.tar.gz}"
    TMP_DOWNLOAD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/botcamp-install.XXXXXX")"
    archive_file="$TMP_DOWNLOAD_DIR/BotCamp-${VERSION}-portable.tar.gz"
    echo "==> Downloading BotCamp ${VERSION} portable bundle from ${url}..."
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL "$url" -o "$archive_file"
    elif command -v wget >/dev/null 2>&1; then
      wget -qO "$archive_file" "$url"
    else
      echo "Error: Neither curl nor wget is available to download ${url}." >&2
      exit 1
    fi
  fi

  if [[ ! -f "$archive_file" ]]; then
    echo "Error: Tarball not found at '$archive_file'." >&2
    exit 1
  fi

  if [[ -n "$CHECKSUM_FILE" ]]; then
    verify_archive "$archive_file"
  fi
  if [[ -n "$RUNNER_ARCHIVE" ]]; then
    if [[ -z "$CHECKSUM_FILE" || ! -f "$RUNNER_ARCHIVE" || "$CORE_ONLY" == 1 ]]; then
      echo "Error: --runner-tarball needs an archive and --checksums, without --core-only." >&2
      exit 1
    fi
    verify_archive "$RUNNER_ARCHIVE"
  fi

  local install_parent install_base
  install_base="$(basename "$INSTALL_DIR")"
  if [[ "$install_base" == "." || "$install_base" == ".." ]]; then
    mkdir -p "$INSTALL_DIR"
    INSTALL_DIR="$(cd "$INSTALL_DIR" && pwd)"
    if [[ "$INSTALL_DIR" == "/" ]]; then
      echo "Error: Refusing invalid --install-dir '/'." >&2
      exit 1
    fi
    install_parent="$(dirname "$INSTALL_DIR")"
    install_base="$(basename "$INSTALL_DIR")"
  else
    install_parent="$(dirname "$INSTALL_DIR")"
    mkdir -p "$install_parent"
    install_parent="$(cd "$install_parent" && pwd)"
    INSTALL_DIR="${install_parent}/${install_base}"
  fi
  mkdir -p "$BIN_DIR"
  BIN_DIR="$(cd "$BIN_DIR" && pwd)"

  # Stage into an isolated versioned release directory on the same filesystem so we NEVER
  # wipe an existing installation before verifying the archive & binary, and entrypoints
  # switch via a single atomic POSIX rename(2) with zero ENOENT window.
  local releases_dir="${install_parent}/.${install_base}.releases"
  mkdir -p "$releases_dir"
  TMP_STAGING_DIR="$(mktemp -d "${releases_dir}/rel-${VERSION}.XXXXXX")"
  echo "==> Extracting and verifying BotCamp portable runtime..."
  tar -xzf "$archive_file" --strip-components=1 -C "$TMP_STAGING_DIR"

  if [[ ! -f "$TMP_STAGING_DIR/bin/botcamp" ]]; then
    echo "Error: Archive does not contain required executable 'bin/botcamp'." >&2
    exit 1
  fi
  if [[ "$VERSION" == *-* || -e "$TMP_STAGING_DIR/VERSION" ]]; then
    if [[ ! -f "$TMP_STAGING_DIR/VERSION" || "$(cat "$TMP_STAGING_DIR/VERSION")" != "$VERSION" ]]; then
      echo "Error: Archive VERSION does not match --version. Existing installation unchanged." >&2
      exit 1
    fi
  fi
  local profile="legacy" keep_runner=0
  if [[ -f "$TMP_STAGING_DIR/RUNTIME_PROFILE" ]]; then
    profile="$(cat "$TMP_STAGING_DIR/RUNTIME_PROFILE")"
    if [[ "$profile" != core && "$profile" != full ]]; then
      echo "Error: --tarball needs a core or full package. Use --runner-tarball for the Runner." >&2
      exit 1
    fi
  fi
  if [[ "$CORE_ONLY" == 1 && "$profile" != core ]]; then
    echo "Error: --core-only requires a core portable archive." >&2
    exit 1
  fi
  if [[ -n "$RUNNER_ARCHIVE" ]]; then
    if [[ "$profile" != core ]]; then
      echo "Error: --runner-tarball requires the core package." >&2
      exit 1
    fi
    local addon="$TMP_STAGING_DIR/extensions/runner"
    mkdir -p "$addon"
    tar -xzf "$RUNNER_ARCHIVE" --strip-components=1 -C "$addon"
    if [[ "$(cat "$addon/RUNTIME_PROFILE")" != runner || ! -f "$addon/apps/runner/dist/cli.js" ||
          ! -s "$addon/SOURCE_COMMIT" ]] ||
       ! cmp -s "$addon/VERSION" "$TMP_STAGING_DIR/VERSION" ||
       ! cmp -s "$addon/SOURCE_COMMIT" "$TMP_STAGING_DIR/SOURCE_COMMIT"; then
      echo "Error: Runner and core must have the same version and source commit." >&2
      exit 1
    fi
    # The complete release (core + extension) switches in a single rename.
    node "$addon/apps/runner/dist/cli.js" --help >/dev/null
  elif [[ "$profile" == core && ( -f "$INSTALL_DIR/apps/runner/dist/cli.js" ||
          -f "$INSTALL_DIR/extensions/runner/apps/runner/dist/cli.js" ) ]]; then
    # A cloud-paired Runner need not have started a local workstation.
    # Check the same pairing locations as resolveRunnerStartupConfig.
    local pair_file="${BOTCAMP_RUNNER_PAIR_FILE:-}"
    if [[ "$CORE_ONLY" != 1 && ( -f "$HOME/.botcamp-data/workstation-runner.secret" ||
          -f "$HOME/.botcamp/runner-pairing.json" || -f "$HOME/.botcamp-runner-device.json" ||
          -f "$pair_file" || ( "$pair_file" != /* && -f "$INSTALL_DIR/$pair_file" ) ||
          -f "$INSTALL_DIR/extensions/runner/apps/runner/dist/cli.js" ||
          -f "${BOTCAMP_DATA_DIR:-$HOME/.botcamp-data}/workstation-runner.secret" ) ]]; then
      echo "Error: Runner already configured. Include the matching --runner-tarball or explicitly choose --core-only. Existing installation unchanged." >&2
      exit 1
    fi
    keep_runner=1
    echo "Core omits the local Runner. Previous installation will be retained for rollback." >&2
  fi
  chmod 755 "$TMP_STAGING_DIR/bin/botcamp"
  if ! "$TMP_STAGING_DIR/bin/botcamp" --version >/dev/null 2>&1; then
    echo "Error: Staged binary '$TMP_STAGING_DIR/bin/botcamp --version' failed verification." >&2
    exit 1
  fi

  # Detect and preserve any user data (e.g., .botcamp-data or *.sqlite*) inside existing $INSTALL_DIR
  local prev_install_real=""
  local -a preserved_entries=()
  if [[ -d "$INSTALL_DIR" ]]; then
    prev_install_real="$(cd -P "$INSTALL_DIR" && pwd)"
    local child name
    while IFS= read -r -d '' child; do
      name="$(basename "$child")"
      if entry_is_protected_user_data "$child"; then
        if [[ -e "$TMP_STAGING_DIR/$name" || -L "$TMP_STAGING_DIR/$name" ]]; then
          rm -rf "$TMP_STAGING_DIR/$name"
        fi
        cp -Rp "$child" "$TMP_STAGING_DIR/$name"
        if ! verify_preserved_entry "$child" "$TMP_STAGING_DIR/$name"; then
          echo "Error: Failed to verify preserved user data '$name' before upgrade; keeping existing installation untouched." >&2
          exit 1
        fi
        preserved_entries+=("$name")
      fi
    done < <(find "$prev_install_real" -mindepth 1 -maxdepth 1 -print0)
    preserve_portable_shelves "$prev_install_real" "$TMP_STAGING_DIR"
    if [[ ${#preserved_entries[@]} -gt 0 ]]; then
      echo "==> Preserved user data inside ${INSTALL_DIR}: ${preserved_entries[*]}"
    fi
  fi

  echo "==> Installing verified BotCamp portable runtime into ${INSTALL_DIR}..."
  local new_release_dir="$TMP_STAGING_DIR"
  local stable_bin_target="${INSTALL_DIR}/bin/botcamp"
  local prev_bin_state="none"
  local prev_bin_target=""
  local prev_bin_backup=""
  local bin_updated="0"

  if [[ -L "$BIN_DIR/botcamp" ]]; then
    prev_bin_target="$(readlink "$BIN_DIR/botcamp" || true)"
    if [[ "$prev_bin_target" != "$stable_bin_target" ]]; then
      prev_bin_state="symlink"
    fi
  elif [[ -e "$BIN_DIR/botcamp" ]]; then
    prev_bin_state="file"
    prev_bin_backup="${BIN_DIR}/.botcamp.backup.$$"
    rm -rf "$prev_bin_backup"
    cp -Rp "$BIN_DIR/botcamp" "$prev_bin_backup"
  fi

  restore_bin_entrypoint() {
    if [[ "$bin_updated" != "1" ]]; then
      if [[ -n "$prev_bin_backup" && ( -e "$prev_bin_backup" || -L "$prev_bin_backup" ) ]]; then
        rm -rf "$prev_bin_backup" || true
      fi
      return 0
    fi
    if [[ "$prev_bin_state" == "symlink" && -n "$prev_bin_target" ]]; then
      atomic_symlink "$prev_bin_target" "$BIN_DIR/botcamp" || true
    elif [[ "$prev_bin_state" == "file" && -n "$prev_bin_backup" && ( -e "$prev_bin_backup" || -L "$prev_bin_backup" ) ]]; then
      mv -f "$prev_bin_backup" "$BIN_DIR/botcamp" || true
    else
      rm -f "$BIN_DIR/botcamp" || true
    fi
  }

  # Keep $BIN_DIR/botcamp stably pointed at $INSTALL_DIR/bin/botcamp so $INSTALL_DIR
  # is the single atomic switch point and rollback never leaves a dangling CLI symlink.
  if [[ "$prev_bin_target" != "$stable_bin_target" ]]; then
    if ! atomic_symlink "$stable_bin_target" "$BIN_DIR/botcamp"; then
      restore_bin_entrypoint
      echo "Error: Failed to atomically update CLI entrypoint '${BIN_DIR}/botcamp'." >&2
      exit 1
    fi
    bin_updated="1"
  fi

  local backup_dir=""
  if [[ -L "$INSTALL_DIR" || ! -e "$INSTALL_DIR" ]]; then
    if ! atomic_symlink "$new_release_dir" "$INSTALL_DIR"; then
      restore_bin_entrypoint
      echo "Error: Failed to atomically switch '${INSTALL_DIR}' symlink." >&2
      exit 1
    fi
  else
    # Migrating from a legacy regular directory to a versioned release symlink
    backup_dir="${install_parent}/.${install_base}.backup.$$"
    rm -rf "$backup_dir"
    if ! mv "$INSTALL_DIR" "$backup_dir"; then
      restore_bin_entrypoint
      echo "Error: Failed to stage existing runtime directory '${INSTALL_DIR}' for migration." >&2
      exit 1
    fi
    if ! atomic_symlink "$new_release_dir" "$INSTALL_DIR"; then
      mv "$backup_dir" "$INSTALL_DIR" || true
      restore_bin_entrypoint
      echo "Error: Failed to atomically link verified runtime at '${INSTALL_DIR}'." >&2
      exit 1
    fi
  fi
  TMP_STAGING_DIR=""
  if [[ -n "$prev_bin_backup" && ( -e "$prev_bin_backup" || -L "$prev_bin_backup" ) ]]; then
    rm -rf "$prev_bin_backup" || true
  fi

  # Re-verify preserved user data through the active $INSTALL_DIR before reclaiming any old version
  local preserved_ok="1"
  local pname
  for pname in "${preserved_entries[@]+"${preserved_entries[@]}"}"; do
    if [[ ! -e "$INSTALL_DIR/$pname" && ! -L "$INSTALL_DIR/$pname" ]]; then
      preserved_ok="0"
      echo "Warning: Preserved user data '$pname' not found via '$INSTALL_DIR/$pname'; retaining previous backup directory." >&2
    fi
  done

  if [[ "$preserved_ok" == "1" && "$keep_runner" == 0 ]]; then
    if [[ -n "$backup_dir" && ( -e "$backup_dir" || -L "$backup_dir" ) ]]; then
      rm -rf "$backup_dir"
    fi
    # Only retire the version whose data we verified. Unrelated releases
    # may be incomplete installs or the last copy of an earlier backup.
    if [[ "$prev_install_real" == "$releases_dir"/rel-* && "$prev_install_real" != "$new_release_dir" ]]; then
      rm -rf "$prev_install_real"
    fi
  fi

  echo "==> BotCamp CLI installed successfully!"
  echo "    Binary : $BIN_DIR/botcamp"
  echo "    Runtime: $INSTALL_DIR"
  if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
    echo ""
    echo "Add '${BIN_DIR}' to your PATH:"
    echo "    export PATH=\"${BIN_DIR}:\$PATH\""
  fi
  echo ""
  echo "Next steps:"
  echo "    botcamp start          # Launch local BotCamp workstation + Web UI on :4020"
  echo "    botcamp server         # Launch headless Cloud / API server"
  if [[ "$profile" == core && -z "$RUNNER_ARCHIVE" ]]; then
    echo "    botcamp profile        # Core installed. Local execution requires the optional Runner."
  else
    echo "    botcamp runner pair    # Pair local assistant runner with a Cloud Server"
  fi
}

install_cloud() {
  local script_dir repo_root
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  repo_root="$(cd "$script_dir/.." && pwd)"

  local http_port="${BOTCAMP_HTTP_PORT:-80}"
  local https_port="${BOTCAMP_HTTPS_PORT:-443}"
  local cors_origins="${BOTCAMP_CORS_ORIGINS:-}"

  assert_no_crlf "CLOUD_DIR" "$CLOUD_DIR"
  assert_no_crlf "BOTCAMP_DOMAIN" "$CLOUD_DOMAIN"
  assert_no_crlf "CADDY_EMAIL" "$CADDY_EMAIL_VAL"
  assert_no_crlf "BOTCAMP_HTTP_PORT" "$http_port"
  assert_no_crlf "BOTCAMP_HTTPS_PORT" "$https_port"
  assert_no_crlf "BOTCAMP_CORS_ORIGINS" "$cors_origins"

  if [[ "$DRY_RUN" != "1" ]]; then
    if ! command -v docker >/dev/null 2>&1; then
      echo "Error: Docker is required for --mode cloud. Install Docker Engine + Compose v2 first." >&2
      exit 1
    fi
    if ! docker compose version >/dev/null 2>&1; then
      echo "Error: Docker Compose v2 ('docker compose') is required." >&2
      exit 1
    fi
  fi

  if [[ ! -f "$repo_root/deploy/docker-compose.cloud.yml" || ! -f "$repo_root/deploy/Caddyfile" ]]; then
    echo "Error: Could not find deploy/docker-compose.cloud.yml relative to this installer." >&2
    echo "Clone the BotCamp repository first, then run:" >&2
    echo "  BOTCAMP_DOMAIN=${CLOUD_DOMAIN} docker compose -f deploy/docker-compose.cloud.yml up -d --build" >&2
    exit 1
  fi

  mkdir -p "$CLOUD_DIR"
  local resolved_cloud_dir
  resolved_cloud_dir="$(cd "$CLOUD_DIR" && pwd)"

  local env_file="$resolved_cloud_dir/.env"
  TMP_ENV_FILE="$(mktemp "${resolved_cloud_dir}/.env.tmp.XXXXXX")"
  if [[ -f "$env_file" ]]; then
    # Preserve existing custom keys and un-overridden settings; only replace keys explicitly passed via CLI/env
    V_DOMAIN="$CLOUD_DOMAIN" E_DOMAIN="$CLOUD_DOMAIN_EXPLICIT" \
    V_EMAIL="$CADDY_EMAIL_VAL" E_EMAIL="$CADDY_EMAIL_EXPLICIT" \
    V_HTTP="$http_port" E_HTTP="$HTTP_PORT_EXPLICIT" \
    V_HTTPS="$https_port" E_HTTPS="$HTTPS_PORT_EXPLICIT" \
    V_CORS="$cors_origins" E_CORS="$CORS_ORIGINS_EXPLICIT" \
    awk '
      BEGIN {
        vals["BOTCAMP_DOMAIN"] = ENVIRON["V_DOMAIN"]; expl["BOTCAMP_DOMAIN"] = ENVIRON["E_DOMAIN"];
        vals["CADDY_EMAIL"] = ENVIRON["V_EMAIL"]; expl["CADDY_EMAIL"] = ENVIRON["E_EMAIL"];
        vals["BOTCAMP_HTTP_PORT"] = ENVIRON["V_HTTP"]; expl["BOTCAMP_HTTP_PORT"] = ENVIRON["E_HTTP"];
        vals["BOTCAMP_HTTPS_PORT"] = ENVIRON["V_HTTPS"]; expl["BOTCAMP_HTTPS_PORT"] = ENVIRON["E_HTTPS"];
        vals["BOTCAMP_CORS_ORIGINS"] = ENVIRON["V_CORS"]; expl["BOTCAMP_CORS_ORIGINS"] = ENVIRON["E_CORS"];
        order[1] = "BOTCAMP_DOMAIN";
        order[2] = "CADDY_EMAIL";
        order[3] = "BOTCAMP_HTTP_PORT";
        order[4] = "BOTCAMP_HTTPS_PORT";
        order[5] = "BOTCAMP_CORS_ORIGINS";
      }
      {
        eq = index($0, "=");
        if (eq > 1 && substr($0, 1, 1) != "#") {
          key = substr($0, 1, eq - 1);
          if (key in vals) {
            seen[key] = 1;
            if (expl[key] == "1") {
              print key "=" vals[key];
            } else {
              print $0;
            }
            next;
          }
        }
        print $0;
      }
      END {
        for (i = 1; i <= 5; i++) {
          k = order[i];
          if (!(k in seen)) {
            print k "=" vals[k];
          }
        }
      }
    ' "$env_file" > "$TMP_ENV_FILE"
  else
    cat > "$TMP_ENV_FILE" <<EOF
BOTCAMP_DOMAIN=${CLOUD_DOMAIN}
CADDY_EMAIL=${CADDY_EMAIL_VAL}
BOTCAMP_HTTP_PORT=${http_port}
BOTCAMP_HTTPS_PORT=${https_port}
BOTCAMP_CORS_ORIGINS=${cors_origins}
EOF
  fi
  mv -f "$TMP_ENV_FILE" "$env_file"
  TMP_ENV_FILE=""

  echo "==> Staging Cloud Server configuration in ${resolved_cloud_dir}..."
  if [[ "$resolved_cloud_dir" != "$repo_root/deploy" ]]; then
    cp "$repo_root/deploy/Caddyfile" "$resolved_cloud_dir/Caddyfile"
    local yaml_repo_root="'${repo_root//\'/\'\'}'"
    awk -v root="$yaml_repo_root" '{
      if ($0 == "      context: ..") {
        print "      context: " root
      } else {
        print $0
      }
    }' "$repo_root/deploy/docker-compose.cloud.yml" > "$resolved_cloud_dir/docker-compose.cloud.yml"
  fi

  local compose_file="$resolved_cloud_dir/docker-compose.cloud.yml"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "==> Dry run complete. To launch from ${resolved_cloud_dir}:"
    echo "    docker compose --env-file \"$resolved_cloud_dir/.env\" -f \"$compose_file\" up -d --build"
    return 0
  fi
  echo "==> Launching BotCamp Cloud Server (api + worker + caddy)..."
  docker compose --env-file "$resolved_cloud_dir/.env" -f "$compose_file" up -d --build
  echo "==> BotCamp Cloud Server is starting! Check health:"
  echo "    docker compose --env-file \"$resolved_cloud_dir/.env\" -f \"$compose_file\" ps"
}

case "$MODE" in
  cli)
    install_cli
    ;;
  cloud)
    install_cloud
    ;;
  *)
    echo "Error: Invalid --mode '$MODE'. Expected 'cli' or 'cloud'." >&2
    exit 1
    ;;
esac
