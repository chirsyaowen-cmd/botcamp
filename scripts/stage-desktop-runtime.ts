import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Walk only production edges from the selected entry points.
// Vite supplies the self-contained browser build separately.
type RuntimeVariant = "desktop" | "portable" | "full" | "runner";

function runtimeOwners(repo: string, roots: string[]) {
  const owners = new Set(roots);
  for (const owner of owners) {
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, owner, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (!spec.startsWith("workspace:")) continue;
      if (!/^@botcamp\/[a-z0-9-]+$/.test(name)) {
        throw new Error("Unknown workspace dependency: " + name);
      }
      owners.add("packages/" + name.slice("@botcamp/".length));
    }
  }
  return owners;
}

function assertMacOsSelfContainedNodeBinary(nodeBinaryPath: string): void {
  if (process.platform !== "darwin") {
    return;
  }
  const output = execFileSync("otool", ["-L", nodeBinaryPath], {
    encoding: "utf8",
  });
  const lines = output.split(/\r?\n/).slice(1);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const libPath = trimmed.split(" (")[0]?.trim() ?? "";
    if (
      libPath &&
      !libPath.startsWith("/System/Library/") &&
      !libPath.startsWith("/usr/lib/")
    ) {
      throw new Error(
        `Refusing to bundle non-standalone Node binary (${nodeBinaryPath}): links external dylib "${libPath}". Use an official standalone Node 24 binary.`,
      );
    }
  }
}

function pruneNonTargetPlatformFiles(rootDir: string): void {
  const hostArch = process.arch; // e.g. "arm64" or "x64"
  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          /^(linux|win32|android|freebsd)-(arm64|x64|ia32|arm)/.test(
            entry.name,
          ) ||
          (entry.name === "darwin-x64" && hostArch === "arm64") ||
          (entry.name === "darwin-arm64" && hostArch === "x64")
        ) {
          fs.rmSync(full, { recursive: true, force: true });
          continue;
        }
        walk(full);
      } else if (entry.isFile() && entry.name === "doom.wasm") {
        fs.rmSync(full, { force: true });
      }
    }
  }
  walk(rootDir);
}
function copySanitizedPackageJson(srcPkgPath: string, destPkgPath: string): void {
  const raw = JSON.parse(fs.readFileSync(srcPkgPath, "utf8")) as Record<
    string,
    unknown
  >;
  // Strip `@botcamp/source` custom dev condition so standalone Node uses compiled `./dist/index.js`
  const exportsField = raw["exports"];
  if (exportsField && typeof exportsField === "object") {
    const dotExport = (exportsField as Record<string, unknown>)["."];
    if (dotExport && typeof dotExport === "object") {
      delete (dotExport as Record<string, unknown>)["@botcamp/source"];
    }
  }
  fs.mkdirSync(path.dirname(destPkgPath), { recursive: true });
  fs.writeFileSync(destPkgPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
}

function copyDirectoryRequired(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required build output directory: ${srcDir}`);
  }
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(srcDir, destDir, { recursive: true, verbatimSymlinks: true });
}

function collectReachablePnpmVirtualDirs(
  pnpmRoot: string,
  entrySymlinkPath: string,
): ReadonlySet<string> {
  const visited = new Set<string>();

  function visitRealDir(realPkgDir: string): void {
    const rel = path.relative(pnpmRoot, realPkgDir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return;
    }
    const virtualDir = rel.split(path.sep)[0];
    if (!virtualDir || visited.has(virtualDir)) {
      return;
    }
    visited.add(virtualDir);

    const nmDir = path.join(pnpmRoot, virtualDir, "node_modules");
    if (!fs.existsSync(nmDir)) {
      return;
    }
    for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
      const full = path.join(nmDir, entry.name);
      if (entry.name.startsWith("@") && entry.isDirectory()) {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          const subFull = path.join(full, sub.name);
          if (sub.isSymbolicLink()) {
            visitRealDir(fs.realpathSync(subFull));
          }
        }
      } else if (entry.isSymbolicLink()) {
        visitRealDir(fs.realpathSync(full));
      }
    }
  }

  if (fs.existsSync(entrySymlinkPath)) {
    visitRealDir(fs.realpathSync(entrySymlinkPath));
  }
  return visited;
}

function main(): void {
  const targetResourcesDir = process.argv[2];
  const nodeBinaryPath = process.argv[3] ?? process.execPath;

  if (!targetResourcesDir) {
    console.error(
      "Usage: node scripts/stage-desktop-runtime.ts <Contents/Resources> [nodeBinaryPath]",
    );
    process.exit(1);
  }

  const repoRoot = process.cwd();
  const resourcesRoot = path.resolve(targetResourcesDir);
  const appOut = path.join(resourcesRoot, "app");
  const runtimeBinOut = path.join(resourcesRoot, "runtime", "bin");

  fs.rmSync(appOut, { recursive: true, force: true });
  fs.rmSync(path.join(resourcesRoot, "runtime"), {
    recursive: true,
    force: true,
  });
  fs.mkdirSync(appOut, { recursive: true });
  fs.mkdirSync(runtimeBinOut, { recursive: true });

  // Validate & copy standalone Node 24 runtime binary
  assertMacOsSelfContainedNodeBinary(nodeBinaryPath);
  const destNode = path.join(runtimeBinOut, "node");
  if (process.platform === "darwin") {
    execFileSync("/bin/cp", ["-c", nodeBinaryPath, destNode]);
  } else {
    fs.copyFileSync(nodeBinaryPath, destNode);
  }
  fs.chmodSync(destNode, 0o755);

  const production = stageRuntimeApplication(repoRoot, appOut, "desktop");
  console.log(JSON.stringify({
    event: "desktop_runtime_staged",
    resources_dir: resourcesRoot,
    ...production,
  }));
}

// Keep this file standalone so all profiles can be staged offline.
export function stageRuntimeApplication(repoRoot: string, appOut: string, variant: RuntimeVariant) {
  const server = variant !== "runner";
  const runner = variant !== "portable";
  const owners = runtimeOwners(repoRoot, [
    ...(server ? ["services/api", "services/worker"] : []),
    ...(runner ? ["apps/runner"] : []),
  ]);
  if (!runner && owners.has("packages/oar-host")) {
    throw new Error("The core server must not depend on the local execution host");
  }
  for (const rootFile of ["LICENSE", "NOTICE", "package.json"]) {
    fs.copyFileSync(path.join(repoRoot, rootFile), path.join(appOut, rootFile));
  }
  const scope = path.join(appOut, "node_modules", "@botcamp");
  fs.mkdirSync(scope, { recursive: true });
  let workspacePackages = 0;
  for (const owner of owners) {
    const dest = path.join(appOut, owner);
    copySanitizedPackageJson(path.join(repoRoot, owner, "package.json"), path.join(dest, "package.json"));
    copyDirectoryRequired(path.join(repoRoot, owner, "dist"), path.join(dest, "dist"));
    if (owner.startsWith("packages/")) {
      fs.symlinkSync(path.relative(scope, dest), path.join(scope, path.basename(owner)), "dir");
      workspacePackages++;
    }
  }
  if (server) {
    const migrationsDir = path.join(repoRoot, "services", "api", "migrations");
    if (fs.existsSync(migrationsDir)) {
      copyDirectoryRequired(
        migrationsDir,
        path.join(appOut, "services", "api", "migrations"),
      );
    }

    copySanitizedPackageJson(
      path.join(repoRoot, "apps", "web", "package.json"),
      path.join(appOut, "apps", "web", "package.json"),
    );
    copyDirectoryRequired(
      path.join(repoRoot, "apps", "web", "dist", "client"),
      path.join(appOut, "apps", "web", "dist", "client"),
    );
    const webPublic = path.join(repoRoot, "apps", "web", "public");
    if (fs.existsSync(webPublic)) {
      copyDirectoryRequired(
        webPublic,
        path.join(appOut, "apps", "web", "public"),
      );
    }
  }

  // Resolve runtime dependencies from each owner, preserving pnpm peer variants.
  const pnpmSrcRoot = fs.realpathSync(path.join(repoRoot, "node_modules", ".pnpm"));
  const virtualDirs = new Set<string>();
  const links: Array<{ owner: string; name: string; target: string }> = [];
  for (const owner of owners) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, owner, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (spec.startsWith("workspace:")) continue;
      const entry = path.join(repoRoot, owner, "node_modules", name);
      const target = path.relative(pnpmSrcRoot, fs.realpathSync(entry));
      if (!target || target.startsWith("..") || path.isAbsolute(target)) {
        throw new Error(`Production dependency ${owner} → ${name} is outside the pnpm store`);
      }
      for (const dir of collectReachablePnpmVirtualDirs(pnpmSrcRoot, entry)) {
        virtualDirs.add(dir);
      }
      links.push({ owner, name, target });
    }
  }
  const pnpmDestRoot = path.join(appOut, "node_modules", ".pnpm");
  fs.mkdirSync(pnpmDestRoot, { recursive: true });

  // Use APFS clones for the entire dependency tree. The staging copy is pruned
  // and signed independently of the workspace, including its native modules.
  if (variant === "desktop" && process.platform === "darwin" && virtualDirs.size > 0) {
    const sources = Array.from(virtualDirs, (dir) => path.join(pnpmSrcRoot, dir));
    execFileSync("/bin/cp", ["-cR", ...sources, pnpmDestRoot]);
  } else {
    for (const virtualDir of virtualDirs) {
      copyDirectoryRequired(path.join(pnpmSrcRoot, virtualDir), path.join(pnpmDestRoot, virtualDir));
    }
  }
  if (variant === "desktop") pruneNonTargetPlatformFiles(pnpmDestRoot);

  for (const { owner, name, target } of links) {
    const link = path.join(appOut, owner, "node_modules", name);
    const dest = path.join(pnpmDestRoot, target);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(link), dest), link, "dir");
  }

  checkLinks(fs.realpathSync(appOut));
  if (server) verifyStorage(appOut, pnpmDestRoot);
  return { workspace_packages: workspacePackages, pnpm_prod_virtual_dirs: virtualDirs.size };
}

function verifyStorage(appOut: string, pnpmDestRoot: string) {
  // A development checkout above the staging dir must not mask missing modules.
  const apiRequire = createRequire(path.join(appOut, "services/api/package.json"));
  const bundledStore = fs.realpathSync(pnpmDestRoot) + path.sep;
  for (const [name, symbol] of [["pg", "Pool"], ["@redis/client", "createClient"]] as const) {
    if (!fs.realpathSync(apiRequire.resolve(name)).startsWith(bundledStore) ||
        typeof apiRequire(name)[symbol] !== "function") {
      throw new Error(`Expected the bundled ${name} runtime`);
    }
  }

  for (const module of ["pg-worker", "pg-vector", "redis-bus", "object-admin"]) {
    if (!fs.statSync(path.join(appOut, "services", "api", "dist", "storage", module + ".js")).size) {
      throw new Error(`Missing bundled storage module ${module}`);
    }
  }
}

function checkLinks(root: string, dir = root): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      // realpath also rejects broken links before we sign or archive the tree.
      if (path.isAbsolute(fs.readlinkSync(full)) || !fs.realpathSync(full).startsWith(root + path.sep)) {
        throw new Error(`Non-portable runtime link: ${path.relative(root, full)}`);
      }
    } else if (entry.isDirectory()) {
      checkLinks(root, full);
    }
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  main();
}
