import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { stageRuntimeApplication } from "../scripts/stage-desktop-runtime.ts";

const dockerfile = readFileSync("Dockerfile", "utf8");

it("selects the core server by default while preserving the optional full image", () => {
  expect(dockerfile.trimEnd()).toMatch(/FROM core AS runtime$/);
  expect(dockerfile).toContain('stageRuntimeApplication(process.cwd(), "/core", "portable")');
  const core = dockerfile.split("FROM runtime-base AS core")[1] ?? "";
  expect(core).toContain("COPY --from=core-builder /core/ ./");
  expect(core).not.toContain("COPY --from=builder ");
  const full = dockerfile.split("FROM runtime-base AS full")[1]?.split("FROM runtime-base AS core")[0] ?? "";
  expect(full).toContain("node apps/runner/dist/cli.js --help");
  for (const stage of [core, full]) {
    // A private source cache can put 0600 manifests behind the pnpm symlinks.
    expect(stage).toMatch(/^RUN chmod -R a\+rX .*\bnode_modules\b/m);
    expect(stage.match(/^USER .+$/gm)?.at(-1)).toBe("USER node");
  }
  for (const stack of ["private", "saas", "cloud", "region", "postgres"]) {
    const { services } = parse(readFileSync(`deploy/docker-compose.${stack}.yml`, "utf8")) as {
      services: Record<string, { build?: { context: string; dockerfile: string; target?: string } }>;
    };
    for (const name of stack === "postgres" ? ["api"] : ["api", "worker"]) {
      expect(services[name]?.build).toEqual({ context: "..", dockerfile: "Dockerfile" });
    }
  }
});

it("includes every source image COPY input in the regional build archive", () => {
  const archive = readFileSync("deploy/aws/package.sh", "utf8")
    .replace(/\\\n/g, " ").split('git archive "$revision" Dockerfile ')[1]?.split("|")[0]?.trim().split(/\s+/) ?? [];
  const copies = dockerfile.match(/^COPY (?!.*--from=).+$/gm) ?? [];
  expect(copies.length).toBeGreaterThan(0);
  for (const line of copies) {
    for (const source of line.split(/\s+/).slice(1, -1).filter(arg => !arg.startsWith("--"))) {
      expect(existsSync(source), source).toBe(true);
      expect(archive.some(item => source === item || source.startsWith(item + "/")), source).toBe(true);
    }
  }
});

it("starts both production entry points and reopens SQLite without any local execution host", () => {
  const root = mkdtempSync(join(tmpdir(), "BotCamp core 部署 "));
  const app = join(root, "app");
  try {
    mkdirSync(app);
    stageRuntimeApplication(process.cwd(), app, "portable");
    for (const dir of ["apps/runner", "packages/oar-host", "node_modules/@botcamp/oar-host"]) {
      expect(existsSync(join(app, dir)), dir).toBe(false);
    }
    expect(readdirSync(join(app, "node_modules/.pnpm")).some(name =>
      /^(?:@botiverse\+oar|openai|@anthropic-ai\+sdk|@google\+genai)@/.test(name))).toBe(false);
    const options = {
      cwd: app, encoding: "utf8", timeout: 20_000,
      env: { PATH: process.env.PATH, HOME: root, NODE_ENV: "production", BOTCAMP_DISABLE_DEMO_SEED: "true" },
    } as const;
    for (const [command, title] of [["api", "BotCamp API Server"], ["worker", "BotCamp Background Worker CLI"]] as const) {
      const help = execFileSync(process.execPath, [`services/${command}/dist/cli.js`, "--help"], options);
      expect(help).toContain(title);
    }
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { BotCampApiGateway } from "./services/api/dist/index.js";
      const open = () => new BotCampApiGateway({ platformDbPath: process.argv[1], autoSeedPlatform: false });
      const first = open();
      let session;
      try {
        session = first.platformStore.registerHumanAccount({
          handle: "core_operator", display_name: "Core Operator", password: crypto.randomUUID()
        }).session_token;
      } finally { first.close(); }
      const next = open();
      try {
        const health = await next.dispatch({ method: "GET", path: "/healthz" });
        assert.equal(health.body.db_ok, true);
        const home = await next.dispatch({
          method: "GET", path: "/v1/platform/collaboration", headers: { authorization: "Bearer " + session }
        });
        assert.equal(home.status, 200);
      } finally { next.close(); }
    `, join(root, "platform.sqlite")], options);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
