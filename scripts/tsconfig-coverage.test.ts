import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vite-plus/test";

const root = join(import.meta.dirname, "..");
const tsc = join(root, "node_modules/.bin/tsc");

/**
 * Tracked tsconfig files that are never a program of their own: other configs only `extends`
 * them. Without `include` or `files`, such a config would cover the whole repository.
 */
const extendOnlyConfigs = ["tsconfig.base.json"];

/** The tsconfig as TypeScript resolves it, with `extends` applied and `include` expanded to `files`. */
const showConfig = (project: string): { files?: string[]; references?: { path: string }[] } =>
  JSON.parse(execFileSync(tsc, ["-p", project, "--showConfig"], { cwd: root, encoding: "utf8" }));

/** A reference names a tsconfig file or a folder that holds a `tsconfig.json`. */
const configPath = (reference: string) =>
  reference.endsWith(".json") ? reference : join(reference, "tsconfig.json");

/**
 * Every config reachable from the root tsconfig.json through `references`, followed through
 * nested references too, as paths relative to the repository. The root config is included.
 */
const referencedConfigs = () => {
  const found = new Map<string, ReturnType<typeof showConfig>>();
  const visit = (config: string) => {
    if (found.has(config)) return;
    const resolved = showConfig(config);
    found.set(config, resolved);
    for (const { path } of resolved.references ?? []) {
      visit(relative(root, resolve(root, dirname(config), configPath(path))));
    }
  };
  visit("tsconfig.json");
  return found;
};

const trackedFiles = (...patterns: string[]) =>
  execFileSync("git", ["ls-files", "-z", "--", ...patterns], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);

describe("tsconfig coverage", () => {
  // `vp check` type-checks each file in the program of the tsconfig it maps to: the nearest
  // tsconfig.json that includes it, then that config's references, then the same search in each
  // parent folder's tsconfig.json. A file that no program includes is checked in an inferred
  // program with default options instead, without this project's `strict`, `lib` and `types`
  // (#172). Reaching every project from the root tsconfig.json's references, directly or through
  // a referenced config's own references, lets that search find the program that includes the
  // file, for a single staged file and for the full run alike. `vp check` follows nested
  // references, checked with a three-level chain while reviewing #321.
  let configs: ReturnType<typeof referencedConfigs>;
  beforeAll(() => {
    configs = referencedConfigs();
  }, 60_000);

  // It covers TypeScript files only: JavaScript is type-checked only where a project sets
  // `checkJs`, as apps/web does.
  it("includes every TypeScript file in a project that the root tsconfig.json references", () => {
    // The root config only lists references. If it lost `files: []`, TypeScript's default include
    // would give it every file, and counting those as covered would make this test pass vacuously.
    expect(configs.get("tsconfig.json")?.files ?? []).toEqual([]);

    const covered = new Set(
      [...configs].flatMap(([config, { files = [] }]) =>
        files.map((file) => relative(root, resolve(root, dirname(config), file))),
      ),
    );

    const uncovered = trackedFiles("*.ts", "*.mts", "*.cts", "*.tsx").filter(
      (file) => !covered.has(file),
    );

    expect(uncovered).toEqual([]);
  }, 60_000);

  // A config that the references do not reach is never read by `vp check`, so its options do
  // nothing, even when another project already includes all of its files (#320).
  it("reaches every tsconfig file from the root tsconfig.json's references", () => {
    const unreferenced = trackedFiles("*tsconfig*.json").filter(
      (config) => !configs.has(config) && !extendOnlyConfigs.includes(config),
    );

    expect(unreferenced).toEqual([]);
  }, 60_000);
});
