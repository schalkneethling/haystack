/**
 * The repository's tsconfig projects as TypeScript resolves them, shared by the tsconfig
 * coverage test and the whole-program type check (#320, #322).
 */
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";

export const root = join(import.meta.dirname, "..");
export const tsc = join(root, "node_modules/.bin/tsc");

export type ResolvedConfig = {
  compilerOptions?: { declarationDir?: string };
  files?: string[];
  references?: { path: string }[];
};

/** The tsconfig as TypeScript resolves it, with `extends` applied and `include` expanded to `files`. */
export const showConfig = (project: string): ResolvedConfig =>
  JSON.parse(execFileSync(tsc, ["-p", project, "--showConfig"], { cwd: root, encoding: "utf8" }));

/** A reference names a tsconfig file or a folder that holds a `tsconfig.json`. */
const configPath = (reference: string) =>
  reference.endsWith(".json") ? reference : join(reference, "tsconfig.json");

/** A path in `config`, as a path relative to the repository. */
export const fromConfig = (config: string, path: string) =>
  relative(root, resolve(root, dirname(config), path));

/** The configs that `config` references, as paths relative to the repository. */
export const referencesOf = (config: string, resolved: ResolvedConfig) =>
  (resolved.references ?? []).map(({ path }) => fromConfig(config, configPath(path)));

/**
 * Every config reachable from the root tsconfig.json through `references`, followed through
 * nested references too, as paths relative to the repository. The root config is included.
 */
export const referencedConfigs = () => {
  const found = new Map<string, ResolvedConfig>();
  const visit = (config: string) => {
    if (found.has(config)) return;
    const resolved = showConfig(config);
    found.set(config, resolved);
    for (const reference of referencesOf(config, resolved)) visit(reference);
  };
  visit("tsconfig.json");
  return found;
};
