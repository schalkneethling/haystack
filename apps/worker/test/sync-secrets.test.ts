// `vp -C apps/worker run secrets:sync`, run as a process in a folder of its own, which holds a
// Wrangler config and a varlock schema. varlock is the real one, reading that schema, so these
// tests hold what the command depends on it for. Wrangler is a stand-in that records what it was
// given, so nothing here reaches Cloudflare or 1Password.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const SCRIPT = fileURLToPath(new URL("../scripts/sync-secrets.ts", import.meta.url));
const INSTALLED_COMMANDS = fileURLToPath(new URL("../node_modules/.bin", import.meta.url));

// Not real secrets: strings that appear nowhere else, so finding one in the output is a leak.
const GITHUB_TOKEN = "github-from-schema-9a0b4c";
const ANTHROPIC_API_KEY = "anthropic-from-schema-8c4f2a";

const WRANGLER_STAND_IN = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
writeFileSync("wrangler-call.json", JSON.stringify({
  args: process.argv.slice(2),
  input: readFileSync(0, "utf8"),
  env: process.env,
}));
process.exitCode = Number(process.env.WRANGLER_STAND_IN_EXIT ?? 0);
`;

const WranglerCall = v.object({
  args: v.array(v.string()),
  input: v.string(),
  env: v.record(v.string(), v.string()),
});

let directory: string;

function writeSchema(items: Record<string, string>): void {
  const lines = Object.entries(items).flatMap(([name, value]) => [
    "# @sensitive @required",
    `${name}=${value}`,
  ]);
  writeFileSync(
    join(directory, ".env.schema"),
    ["# @defaultSensitive=true", "# ---", "", ...lines, "# @public", "APP_ENV=test", ""].join("\n"),
  );
}

function syncSecrets(names: readonly string[] = [], env: Readonly<Record<string, string>> = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, ...names], {
    cwd: directory,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: [directory, INSTALLED_COMMANDS, process.env.PATH].join(delimiter),
      ...env,
    },
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

/** What the stand-in was given, or undefined when Wrangler was never started. */
function wranglerCall() {
  const file = join(directory, "wrangler-call.json");
  if (!existsSync(file)) return undefined;
  const { input, ...call } = v.parse(WranglerCall, JSON.parse(readFileSync(file, "utf8")));
  return { ...call, secrets: JSON.parse(input) as unknown };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "haystack-sync-secrets-"));
  writeFileSync(
    join(directory, "wrangler.jsonc"),
    `{
      // Comments are allowed here, as in the real file.
      "name": "sync-secrets-test",
      "secrets": { "required": ["GITHUB_TOKEN", "ANTHROPIC_API_KEY"] },
    }`,
  );
  writeSchema({ GITHUB_TOKEN, ANTHROPIC_API_KEY });
  writeFileSync(join(directory, "wrangler"), WRANGLER_STAND_IN);
  chmodSync(join(directory, "wrangler"), 0o755);
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("secrets:sync", { timeout: 30_000 }, () => {
  it("sends every secret in secrets.required, and nothing else, in one upload", () => {
    const { status } = syncSecrets();

    expect(wranglerCall()).toMatchObject({
      args: ["secret", "bulk"],
      secrets: { GITHUB_TOKEN, ANTHROPIC_API_KEY },
    });
    expect(Object.keys(wranglerCall()?.secrets ?? {})).toHaveLength(2);
    expect(status).toBe(0);
  });

  it("sends only the secrets it is given the names of", () => {
    const { status } = syncSecrets(["ANTHROPIC_API_KEY"]);

    expect(wranglerCall()?.secrets).toEqual({ ANTHROPIC_API_KEY });
    expect(status).toBe(0);
  });

  it("refuses a name that is not in secrets.required", () => {
    const { status, output } = syncSecrets(["ANTHROPIC_API_KEY", "APP_ENV"]);

    expect(output).toContain("APP_ENV");
    expect(status).toBe(1);
    expect(wranglerCall()).toBeUndefined();
  });

  // varlock lets the environment win over the schema, and GITHUB_TOKEN is a name that people
  // export for other tools.
  it("sends the schema's value when the shell has a variable of the same name", () => {
    syncSecrets([], { GITHUB_TOKEN: "github-from-shell-1f2e3d" });

    expect(wranglerCall()?.secrets).toEqual({ GITHUB_TOKEN, ANTHROPIC_API_KEY });
  });

  it.each([".env", ".env.local"])("refuses to run when a %s file could set the values", (file) => {
    writeFileSync(join(directory, file), "GITHUB_TOKEN=github-from-file-7b6a5c\n");

    const { status, output } = syncSecrets();

    expect(output).toContain(`Remove ${file} first`);
    expect(status).toBe(1);
    expect(wranglerCall()).toBeUndefined();
  });

  // The real schema imports the one at the repository root, so varlock reads that folder too.
  it("refuses to run when a .env file is beside an imported schema", () => {
    const imported = join(directory, "imported");
    mkdirSync(imported);
    writeFileSync(join(imported, ".env.schema"), "# ---\nSHARED=shared\n");
    writeFileSync(join(imported, ".env"), "SHARED=other\n");
    const schema = join(directory, ".env.schema");
    writeFileSync(schema, `# @import(./imported/)\n${readFileSync(schema, "utf8")}`);

    const { status, output } = syncSecrets();

    expect(output).toMatch(/Remove \S*imported\/\.env first/);
    expect(status).toBe(1);
    expect(wranglerCall()).toBeUndefined();
  });

  // Wrangler adds CLOUDFLARE_ENV to the Worker's name, and creates a Worker that doesn't exist.
  it("ignores a CLOUDFLARE_ENV that would send the secrets to another Worker", () => {
    const { status } = syncSecrets([], { CLOUDFLARE_ENV: "staging" });

    expect(wranglerCall()?.secrets).toEqual({ GITHUB_TOKEN, ANTHROPIC_API_KEY });
    expect(wranglerCall()?.env).not.toHaveProperty("CLOUDFLARE_ENV");
    expect(status).toBe(0);
  });

  // `varlock run` sets both, and __VARLOCK_ENV holds every resolved value as plain JSON.
  it.each(["__VARLOCK_RUN", "__VARLOCK_ENV"])("refuses to run when varlock set %s", (name) => {
    const { status, output } = syncSecrets([], { [name]: JSON.stringify({ GITHUB_TOKEN }) });

    expect(output).toContain("outside `varlock run`");
    expect(output).not.toContain(GITHUB_TOKEN);
    expect(status).toBe(1);
    expect(wranglerCall()).toBeUndefined();
  });

  // With it off, Wrangler writes each request's body to its log file.
  it("keeps Wrangler's log sanitizing on", () => {
    syncSecrets([], { WRANGLER_LOG_SANITIZE: "false" });

    expect(wranglerCall()?.env).toHaveProperty("WRANGLER_LOG_SANITIZE", "true");
  });

  it.each([
    ["missing from the schema", { ANTHROPIC_API_KEY }],
    ["empty", { ANTHROPIC_API_KEY, GITHUB_TOKEN: '""' }],
    ["only whitespace", { ANTHROPIC_API_KEY, GITHUB_TOKEN: '"            "' }],
    ["unresolvable", { ANTHROPIC_API_KEY, GITHUB_TOKEN: 'exec("exit 3")' }],
  ])("sends nothing at all when one secret is %s", (_case, items) => {
    writeSchema(items);

    const { status, output } = syncSecrets();

    expect(output).toContain("GITHUB_TOKEN");
    expect(status).toBe(1);
    expect(wranglerCall()).toBeUndefined();
  });

  it("removes whitespace around a value, as wrangler secret put does", () => {
    writeSchema({ GITHUB_TOKEN: `"${GITHUB_TOKEN}\\n"`, ANTHROPIC_API_KEY });

    syncSecrets();

    expect(wranglerCall()?.secrets).toEqual({ GITHUB_TOKEN, ANTHROPIC_API_KEY });
  });

  it("keeps the values out of its output, and out of Wrangler's arguments and environment", () => {
    const { output } = syncSecrets([], { GITHUB_TOKEN: "github-from-shell-1f2e3d" });
    const call = wranglerCall();

    expect(call).toBeDefined();
    const visible = output + JSON.stringify([call?.args, call?.env]);
    expect(visible).not.toContain(GITHUB_TOKEN);
    expect(visible).not.toContain(ANTHROPIC_API_KEY);
    expect(call?.env).not.toHaveProperty("GITHUB_TOKEN");
  });

  it("doesn't quote varlock's output when it can't read it", () => {
    const varlock = join(directory, "varlock");
    writeFileSync(varlock, `#!/bin/sh\necho '${GITHUB_TOKEN}'\n`);
    chmodSync(varlock, 0o755);

    const { status, output } = syncSecrets();

    expect(output).toContain("varlock's output isn't in the expected format");
    expect(output).not.toContain(GITHUB_TOKEN);
    expect(status).toBe(1);
    expect(wranglerCall()).toBeUndefined();
  });

  it("fails when Wrangler fails", () => {
    const { status } = syncSecrets([], { WRANGLER_STAND_IN_EXIT: "1" });

    expect(wranglerCall()).toBeDefined();
    expect(status).toBe(1);
  });
});
