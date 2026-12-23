/**
 * The whole-program type check (#322): runs `tsc --build` over every project the root
 * tsconfig.json references, so every file in a program is checked, not only the files that
 * `vp check` lints. `vp check` type-checks through tsrs, a port of the TypeScript checker, and
 * only the files Oxlint lints, so a file added to `lint.ignorePatterns` would leave its type
 * check too, and an error the port misses would pass. This uses TypeScript's own `tsc`.
 *
 * The test programs reference the Worker program and read its modules as declarations, which
 * `tsc --build` writes. With `skipLibCheck`, a Workers global that those declarations name but
 * the program does not declare would silently become `any`. So each program with references is
 * checked a second time without `skipLibCheck`, and fails on errors in a referenced project's
 * declarations. Errors in installed packages' declarations are ignored, as `skipLibCheck` does.
 *
 * It uses `tsc --build` rather than `tsc -p` per project, because those test programs need the
 * Worker's declarations built first, and `--build` builds them in reference order. `tsc -p` on a
 * test program fails with TS6305 until they exist, and uses them as they are if they are stale,
 * so run this script, or `tsc --build`, before checking one program on its own.
 *
 * Locally: `node scripts/check-types.ts`.
 */
import { spawnSync } from "node:child_process";

import { fromConfig, referencedConfigs, referencesOf, root, tsc } from "./tsconfig-projects.ts";

/** The error lines in `output` that are in one of `declarationDirs`. */
export const declarationErrors = (output: string, declarationDirs: string[]) =>
  output
    .split("\n")
    .filter((line) => / error TS\d+:/.test(line))
    .filter((line) => declarationDirs.some((dir) => line.startsWith(`${dir}/`)));

const run = (args: string[]) => spawnSync(tsc, args, { cwd: root, encoding: "utf8" });

const main = () => {
  const build = spawnSync(tsc, ["--build"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) return 1;

  const configs = referencedConfigs();
  let failed = false;
  for (const [config, resolved] of configs) {
    if (config === "tsconfig.json") continue;
    const declarationDirs = referencesOf(config, resolved).flatMap((reference) => {
      const dir = configs.get(reference)?.compilerOptions?.declarationDir;
      return dir ? [fromConfig(reference, dir)] : [];
    });
    if (declarationDirs.length === 0) continue;

    const check = run(["-p", config, "--noEmit", "--skipLibCheck", "false"]);
    const errors = declarationErrors(check.stdout, declarationDirs);
    if (errors.length > 0) {
      failed = true;
      console.error(`${config}: a referenced project's declarations name an unknown type:`);
      for (const error of errors) console.error(`  ${error}`);
    }
  }
  return failed ? 1 : 0;
};

if (import.meta.main) process.exitCode = main();
