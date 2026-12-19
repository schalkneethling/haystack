import { execFileSync } from "node:child_process";
import { dirname, join, relative } from "node:path";

import { describe, expect, it } from "vite-plus/test";

const root = join(import.meta.dirname, "..");
const tsc = join(root, "node_modules/.bin/tsc");

/** The tsconfig as TypeScript resolves it, with `extends` applied and `include` expanded to `files`. */
const showConfig = (project: string): { files?: string[]; references?: { path: string }[] } =>
  JSON.parse(execFileSync(tsc, ["-p", project, "--showConfig"], { cwd: root, encoding: "utf8" }));

/** A reference names a tsconfig file or a folder that holds a `tsconfig.json`. */
const configPath = (reference: string) =>
  reference.endsWith(".json") ? reference : join(reference, "tsconfig.json");

const trackedTypeScriptFiles = () =>
  execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.mts", "*.cts", "*.tsx"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);

describe("tsconfig coverage", () => {
  // `vp check` type-checks each file in the program of the tsconfig it maps to: the nearest
  // tsconfig.json that includes it, then that config's references, then the same search in each
  // parent folder's tsconfig.json. A file that no program includes is checked in an inferred
  // program with default options instead, without this project's `strict`, `lib` and `types`
  // (#172). Listing every project in the root tsconfig.json's references lets that search reach
  // the program that includes the file, for a single staged file and for the full run alike.
  // It covers TypeScript files only: JavaScript is type-checked only where a project sets
  // `checkJs`, as apps/web does.
  it("includes every TypeScript file in a project that the root tsconfig.json references", () => {
    const references = showConfig("tsconfig.json").references ?? [];
    const covered = new Set(
      references.flatMap(({ path }) => {
        const config = configPath(path);
        return (showConfig(config).files ?? []).map((file) =>
          relative(root, join(root, dirname(config), file)),
        );
      }),
    );

    const uncovered = trackedTypeScriptFiles().filter((file) => !covered.has(file));

    expect(uncovered).toEqual([]);
  }, 60_000);
});
