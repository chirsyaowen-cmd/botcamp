import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runCollabCli } from "../services/api/src/cli.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

const installer = path.resolve("scripts/install-cloud-or-cli.sh");
const scratch: string[] = [];

function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "BotCamp CLI 安装 ")));
  scratch.push(dir);
  const app = path.join(dir, "runtime");
  const bin = path.join(dir, "bin");
  const caller = path.join(dir, "my project");
  fs.mkdirSync(caller);
  const pkg = path.join(dir, "fixture");
  const launcher = fs.readFileSync("scripts/build-portable-release.sh", "utf8").split("<<'LAUNCHER'\n")[1]?.split("\nLAUNCHER\n")[0];
  if (!launcher) throw new Error("Missing portable launcher");
  fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "bin/botcamp"), launcher, { mode: 0o755 });
  fs.mkdirSync(path.join(pkg, "services/api/dist"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "services/api/dist/cli.js"),
    "console.log(process.env.PRINT_DB ? process.env.BOTCAMP_PLATFORM_DB_PATH : process.cwd())");
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, COPYFILE_DISABLE: "1" };
  const archive = path.join(dir, "fixture.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", dir, "fixture"], { env });
  const install = () => execFileSync("/bin/bash",
    [installer, "--tarball", archive, "--install-dir", app, "--bin-dir", bin],
    { cwd: caller, env, encoding: "utf8", stdio: "pipe" });
  return { app, dir, caller, bin, env, install };
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("keeps relative collaboration and backup paths anchored at the invoking directory", () => {
  const { app, bin, caller, env, install } = fixture();
  install();
  for (const args of [
    ["collab", "shelf", "--shelf-file", "notes.json"],
    ["server", "--data-dir", "data", "--backup-dir", "copy"],
  ]) {
    expect(execFileSync(path.join(bin, "botcamp"), args, { cwd: caller, env, encoding: "utf8" }).trim()).toBe(caller);
  }
  const db = () => execFileSync(path.join(bin, "botcamp"), ["server", "--data-dir", "data"],
    { cwd: caller, env: { ...env, PRINT_DB: "1" }, stdio: "pipe", encoding: "utf8" }).trim();
  fs.mkdirSync(path.join(app, "data"));
  fs.writeFileSync(path.join(app, "data/platform.sqlite"), "legacy");
  expect(db()).toBe(path.join(fs.realpathSync(app), "data/platform.sqlite"));
  fs.writeFileSync(path.join(caller, "data/platform.sqlite"), "new");
  expect(db()).toBe("data/platform.sqlite");
});

it("preserves legacy shelves across two release swaps without crossing identities", async () => {
  const { dir, app, install } = fixture();
  install();
  const db = path.join(dir, "db.sqlite");
  const store = new PlatformStore({ dbPath: db, autoSeed: false });
  const create = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "local-qa-only-2026",
  }).session_token;
  const token = create("shelf_owner");
  const other = create("shelf_guest");
  store.close();
  const shelf = (file: string, actor = token, change?: object) =>
    runCollabCli(["shelf", "--db-path", db, "--token", actor, "--shelf-file", file,
      ...(change ? ["--json", JSON.stringify(change)] : [])]);
  const relative = path.basename(dir);
  fs.mkdirSync(path.join(app, relative));
  const files = [relative + ".json", path.join(relative, "my notes.local")];
  for (const name of files) {
    const file = path.join(app, name);
    await shelf(file, token, { kind: "enable", value: true });
    expect(await shelf(file, token, { kind: "note", peerKey: "peer", alias: "访客", reason: "复测" })).toMatchObject({ ok: true });
  }
  const before = files.map(name => fs.readFileSync(path.join(app, name), "utf8"));
  for (let i = 0; i < 2; i++) {
    const prior = fs.realpathSync(app);
    install();
    const runtime = fs.realpathSync(app);
    expect(runtime).not.toBe(prior);
    vi.stubEnv("BOTCAMP_PORTABLE_HOME", runtime);
    for (const [index, file] of files.entries()) {
      expect(fs.readFileSync(path.join(app, file), "utf8")).toBe(before[index]);
      expect(fs.statSync(path.join(app, file)).mode & 0o777).toBe(0o600);
      expect(await shelf(file)).toMatchObject({ ok: true, data: { notes: [{ reason: "复测" }] } });
      expect(await shelf(file, other)).toMatchObject({ ok: false, error: { http_status: 403 } });
    }
  }
}, 20_000);

it("keeps the scope of a shelf when its own database moves with the installation", async () => {
  const { app, install } = fixture();
  install();
  const db = path.join(app, ".botcamp-data/platform.sqlite");
  const store = new PlatformStore({ dbPath: db, autoSeed: false });
  const { session_token: token } = store.registerHumanAccount({
    handle: "inside", display_name: "Owner", password: "local-qa-only-2026",
  });
  store.close();
  const file = path.join(app, "notes.json");
  const args = ["shelf", "--db-path", db, "--token", token, "--shelf-file", file];
  expect(await runCollabCli([...args, "--json", '{"kind":"enable","value":true}'])).toMatchObject({ ok: true });
  const prior = fs.realpathSync(db);
  install();
  expect(fs.realpathSync(db)).not.toBe(prior);
  expect(await runCollabCli(args)).toMatchObject({ ok: true, data: { enabled: true } });
}, 15_000);

it("keeps external notes bound to a verified database across multiple swaps, never to its copies", async () => {
  const { app, caller, install } = fixture();
  install();
  const db = path.join(app, ".botcamp-data/platform.sqlite");
  const store = new PlatformStore({ dbPath: db, autoSeed: false });
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "local-qa-only-2026",
  }).session_token;
  const token = register("owner"), guest = register("guest");
  store.close();
  const file = path.join(caller, "my notes.json");
  const read = (database = db, actor = token, change?: object) => runCollabCli([
    "shelf", "--db-path", database, "--token", actor, "--shelf-file", file,
    ...(change ? ["--json", JSON.stringify(change)] : []),
  ]);
  expect(await read(db, token, {kind: "enable", value: true})).toMatchObject({ok: true});
  const before = fs.readFileSync(file, "utf8");
  for (let i = 0; i < 2; i++) install();
  vi.stubEnv("BOTCAMP_PORTABLE_HOME", fs.realpathSync(app));
  const parallel = path.join(app, ".botcamp-data/parallel.sqlite");
  fs.copyFileSync(db, parallel);
  expect(await read(parallel)).toMatchObject({ok: false, error: {http_status: 403}});
  expect(await read(db, guest)).toMatchObject({ok: false, error: {http_status: 403}});
  expect(await read()).toMatchObject({ok: true, data: {enabled: true}});
  expect(fs.readFileSync(file, "utf8")).toBe(before);
  expect(await read(db, token, {kind: "note", peerKey: "person", alias: "合作方", reason: "测试"}))
    .toMatchObject({ok: true, data: {notes: [{reason: "测试"}]}});
  install();
  vi.stubEnv("BOTCAMP_PORTABLE_HOME", fs.realpathSync(app));
  expect(await read()).toMatchObject({ok: true, data: {notes: [{reason: "测试"}]}});
  fs.renameSync(db, db + ".old");
  fs.copyFileSync(parallel, db);
  expect(await read()).toMatchObject({ok: false, error: {http_status: 403}});
}, 30_000);

it("retains the active runtime and the original note on conflicts during migration", () => {
  const { app, bin, install } = fixture();
  install();
  const prior = fs.realpathSync(app);
  const file = path.join(app, "services/api/dist/cli.js");
  const legacy = JSON.stringify({ scope: '["https://fixture.invalid","owner"]', notes: [] });
  fs.writeFileSync(file, legacy);
  expect(install).toThrow(/Conflicting shelf/);
  expect(fs.realpathSync(app)).toBe(prior);
  expect(fs.realpathSync(path.join(bin, "botcamp"))).toBe(path.join(prior, "bin/botcamp"));
  expect(fs.readFileSync(file, "utf8")).toBe(legacy);
}, 15_000);

it("keeps help available during installation and advertises only installed components", () => {
  const { dir, env } = fixture();
  const root = path.join(dir, "fixture");
  const launcher = path.join(root, "bin/botcamp");
  const run = (command: string) => execFileSync("/bin/bash", [launcher, command], {
    cwd: dir, env, encoding: "utf8", stdio: "pipe",
  });
  const api = path.join(root, "services/api/dist/cli.js");
  const runner = path.join(root, "apps/runner/dist/cli.js");
  fs.unlinkSync(api);
  expect(run("help")).toContain("botcamp collab");
  expect(JSON.parse(run("profile"))).toEqual({ core: false, runner: false });
  fs.mkdirSync(path.dirname(runner), { recursive: true });
  fs.writeFileSync(runner, "console.log('runner')");
  expect(run("help")).toContain("botcamp runner");
  expect(run("help")).not.toContain("botcamp collab");
  expect(JSON.parse(run("profile"))).toEqual({ core: false, runner: true });
  fs.writeFileSync(api, "console.log('api')");
  expect(JSON.parse(run("profile"))).toEqual({ core: true, runner: true });
  expect(run("collab").trim()).toBe("api");
  fs.unlinkSync(runner);
  expect(JSON.parse(run("profile"))).toEqual({ core: true, runner: false });
  expect(() => run("runner")).toThrow(/--runner-tarball/);
});

it.each(["default", "legacy", "custom"])("keeps a paired %s Runner on upgrade unless core-only is explicit", source => {
  const { dir, env, app, bin, caller, install } = fixture();
  install();
  const previous = fs.realpathSync(app);
  const runner = path.join(previous, "apps/runner/dist/cli.js");
  fs.mkdirSync(path.dirname(runner), { recursive: true });
  fs.writeFileSync(runner, "console.log('runner')");
  const pairing = source === "default" ? path.join(dir, ".botcamp/runner-pairing.json")
    : source === "legacy" ? path.join(dir, ".botcamp-runner-device.json") : path.join(dir, "custom pairing.json");
  fs.mkdirSync(path.dirname(pairing), { recursive: true });
  fs.writeFileSync(pairing, "paired");
  fs.writeFileSync(path.join(dir, "fixture/RUNTIME_PROFILE"), "core\n");
  const archive = path.join(dir, "core.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", dir, "fixture"], { env });
  const upgrade = (...args: string[]) => execFileSync("/bin/bash",
    [installer, "--tarball", archive, "--install-dir", app, "--bin-dir", bin, ...args], {
      cwd: caller, stdio: "pipe", env: { ...env, ...(source === "custom" ? { BOTCAMP_RUNNER_PAIR_FILE: pairing } : {}) },
    });
  expect(() => upgrade()).toThrow(/Runner already configured/u);
  expect(fs.realpathSync(app)).toBe(previous);
  upgrade("--core-only");
  expect(fs.existsSync(path.join(app, "apps/runner/dist/cli.js"))).toBe(false);
  expect(fs.existsSync(runner)).toBe(true);
  expect(fs.readFileSync(pairing, "utf8")).toBe("paired");
}, 15_000);
