#!/usr/bin/env bash
# Offline acceptance against three real archives in an isolated user directory.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
version="${BOTCAMP_RELEASE_VERSION:-$(cd "$root" && node scripts/release-policy.ts build-version)}"
dir="$(cd "${1:?directory containing core, runner and full archives}" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/BotCamp profiles.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
export HOME="$work/home"
mkdir "$HOME"
cd "$work"
unset NODE_PATH BOTCAMP_DEVICE_CREDENTIAL BOTCAMP_DEV_DEVICE_CREDENTIAL BOTCAMP_DISABLE_RUNNER BOTCAMP_DATA_DIR BOTCAMP_PLATFORM_DB_PATH
archive="$dir/BotCamp-$version-portable.tar.gz"
runner="$dir/BotCamp-$version-runner.tar.gz"
full="$dir/BotCamp-$version-full.tar.gz"
sums="$dir/SHA256SUMS.txt"
app="$work/runtime"
cli="$work/bin/botcamp"
install_cli() {
  bash "$root/scripts/install-cloud-or-cli.sh" --mode cli --version "$version" \
    --bin-dir "$work/bin" --install-dir "$app" --checksums "$sums" --tarball "$@" > "$work/install.log"
}
core='{"core":true,"runner":false}'
complete='{"core":true,"runner":true}'
install_cli "$archive"
test "$("$cli" profile)" = "$core"
test ! -e "$app/packages/oar-host"
test ! -e "$app/apps/runner"
[[ -z "$(find "$app/node_modules" -name '@botiverse' -o -name openai)" ]]
if "$cli" runner --help >report 2>&1; then exit 1; fi
grep -q -- '--runner-tarball' report
# Test the workstation launch, in addition to the headless server.
node --input-type=module - "$cli" <<'NODE'
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
const child = spawn(process.argv[2], ["start", "--port", "0", "--data-dir", "local"], {
  stdio: ["ignore","pipe","inherit"], timeout: 30000
});
const close = once(child,"close");
try {
  let boot;
  for await (const line of createInterface({input:child.stdout})) {
    if (!line.includes("botcamp_api_started")) continue;
    boot=JSON.parse(line);
    break;
  }
  assert.equal(boot?.dev_runner_pairing_enabled,false);
  const ready=await fetch(boot.url+"/readyz",{signal:AbortSignal.timeout(5000)});
  assert.equal((await ready.json()).db_ok,true);
} finally {
  child.kill("SIGTERM");
  await close;
}
NODE
test ! -e local/workstation-runner.secret
echo 'Core started without a local Runner or device pairing'
cp local/platform.sqlite "$app/notes.sqlite"
previous="$(readlink "$app")"
if install_cli "$archive" --runner-tarball "$full" 2>report; then exit 1; fi
grep -q 'same version and source commit' report
test "$(readlink "$app")" = "$previous"
install_cli "$archive" --runner-tarball "$runner"
test "$("$cli" profile)" = "$complete"
"$cli" runner --help > /dev/null
previous="$(readlink "$app")"
if install_cli "$archive" 2>report; then exit 1; fi
grep -q -- '--core-only' report
test "$(readlink "$app")" = "$previous"
install_cli "$archive" --core-only
test "$("$cli" profile)" = "$core"
cmp "$app/notes.sqlite" local/platform.sqlite
test -d "$previous"
install_cli "$full"
test "$("$cli" profile)" = "$complete"
"$cli" runner --help > /dev/null
cmp "$app/notes.sqlite" local/platform.sqlite
echo 'Core, Runner attachment, wrong component rejection, explicit removal, full and data preservation passed'
