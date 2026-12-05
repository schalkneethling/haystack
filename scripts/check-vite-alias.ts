/**
 * The vite alias check: fails when the `vite` alias in pnpm-workspace.yaml's catalog
 * names a different build than the `vite` dependency that the installed `vite-plus`
 * declares, and says what to change.
 *
 * Vite+ needs `vite` to resolve to the `@voidzero-dev/vite-plus-core` build it depends on,
 * so the catalog pins `vite: npm:@voidzero-dev/vite-plus-core@<version>` next to
 * `vite-plus: <version>`. Up to vite-plus 1.6 the two had the same version number; from
 * 1.7.0 on they don't (vite-plus 1.8.0 depends on vite-plus-core 8.3.8001), so the check
 * reads the build from vite-plus's own package.json instead of deriving it. Dependabot
 * bumps only `vite-plus` and leaves the alias behind (commit eaa3bad, 1.1.0 to 1.4.0; #304,
 * 1.4.0 to 1.8.0), which installs two copies of Vite and fails the type check of
 * apps/worker/vite.config.ts. CI runs this check straight after installing, before
 * anything slower, so such a pull request fails early with the fix in the message
 * (#267, #309). Locally, after `vp install`: `node scripts/check-vite-alias.ts`.
 *
 * The decision logic is a pure function of the two files' text, tested without touching
 * the real files. Only `run` reads them, from the repository root it is given. pnpm-workspace.yaml is
 * read line by line instead of with a YAML parser, so the check needs nothing but Node.js.
 */

import { readFileSync } from "node:fs";

/** Where the installed vite-plus's manifest is, relative to the repository root. */
const MANIFEST_PATH = "node_modules/vite-plus/package.json";

/**
 * An exact version, such as `1.8.0` or `1.9.0-beta.1`. The installed vite-plus has one
 * version, so a range in the catalog cannot be compared with it.
 */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** What the check decided. `line` is the catalog line to change, when found. */
export type CheckOutcome =
  | { ok: true; message: string }
  | { ok: false; message: string; line?: number };

/** A catalog entry's value and its 1-based line in the file. */
type Entry = { value: string; line: number };

/** What the installed vite-plus declares: its version and its `vite` dependency. */
export type InstalledVitePlus = { version: string; vite: string };

/** Removes a trailing comment and the quotes around a YAML scalar. */
function scalar(raw: string): string {
  const withoutComment = raw.replace(/\s+#.*$/, "").trim();
  return withoutComment.replace(/^(["'])(.*)\1$/, "$2");
}

/**
 * Reads the entries of the top-level `catalog:` mapping, keyed by package name. Only
 * lines indented under `catalog:` count, so `overrides:` entries such as `vite@*` are
 * never mistaken for catalog entries.
 */
function readCatalog(text: string): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  let inCatalog = false;
  // The indentation of the first entry. Deeper lines belong to a nested mapping, not the catalog.
  let entryIndent: number | undefined;
  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((rawLine, index) => {
      if (/^catalog:\s*(?:#.*)?$/.test(rawLine)) {
        inCatalog = true;
        return;
      }
      if (!inCatalog || rawLine.trim() === "" || /^\s*#/.test(rawLine)) return;
      if (!/^\s/.test(rawLine)) {
        inCatalog = false;
        return;
      }
      const match = /^(\s+)("[^"]+"|'[^']+'|[^\s:]+)\s*:\s*(.*)$/.exec(rawLine);
      if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return;
      entryIndent ??= match[1].length;
      if (match[1].length !== entryIndent) return;
      entries.set(scalar(match[2]), { value: scalar(match[3]), line: index + 1 });
    });
  return entries;
}

/**
 * Decides from pnpm-workspace.yaml's text whether the catalog's `vite` alias is the build
 * that the installed vite-plus depends on.
 */
export function evaluateWorkspace(text: string, installed: InstalledVitePlus): CheckOutcome {
  const catalog = readCatalog(text);
  const vitePlus = catalog.get("vite-plus");
  if (vitePlus === undefined) {
    return { ok: false, message: "pnpm-workspace.yaml has no `vite-plus` entry in its catalog." };
  }
  const version = vitePlus.value;
  if (!EXACT_VERSION.test(version)) {
    return {
      ok: false,
      line: vitePlus.line,
      message:
        `pnpm-workspace.yaml gives vite-plus as "${version}", which is not an exact version. ` +
        "Pin vite-plus to one version, such as 1.8.0, so the check can compare it with the installed one.",
    };
  }
  // The manifest describes whatever is installed, which is the catalog's version only after
  // an install. Comparing against another version's manifest would name the wrong build.
  if (installed.version !== version) {
    return {
      ok: false,
      line: vitePlus.line,
      message:
        `pnpm-workspace.yaml pins vite-plus ${version}, but the installed vite-plus is ${installed.version}. ` +
        "Run `vp install`, then run this check again.",
    };
  }

  const expected = installed.vite;
  const actual = catalog.get("vite")?.value;
  if (actual === expected) {
    return {
      ok: true,
      message: `The vite alias matches the core build that vite-plus ${version} depends on (${expected}).`,
    };
  }
  return {
    ok: false,
    // The line to change: the alias when it exists, otherwise vite-plus, next to where it goes.
    line: (catalog.get("vite") ?? vitePlus).line,
    message:
      `vite-plus ${version} depends on "${expected}", but ` +
      `${actual === undefined ? "the catalog has no `vite` entry" : `the vite alias is "${actual}"`}. ` +
      "The alias must name the same build, or the install has two copies of Vite. " +
      `Set \`vite: ${expected}\` in the catalog, run \`vp install\`, ` +
      "and commit pnpm-workspace.yaml and pnpm-lock.yaml.",
  };
}

/** Reads the version and the `vite` dependency from the installed vite-plus's package.json. */
function readInstalled(
  manifestText: string | undefined,
): { ok: true; installed: InstalledVitePlus } | { ok: false; message: string } {
  if (manifestText === undefined) {
    return {
      ok: false,
      message:
        `${MANIFEST_PATH} was not found. This check reads the vite dependency ` +
        "that the installed vite-plus declares, so run `vp install` first.",
    };
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestText);
  } catch (error) {
    return {
      ok: false,
      message: `${MANIFEST_PATH} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const { version, dependencies } = (manifest ?? {}) as {
    version?: unknown;
    dependencies?: { vite?: unknown };
  };
  if (typeof version !== "string") {
    return {
      ok: false,
      message:
        `${MANIFEST_PATH} has no version, so the check can't tell ` +
        "whether the installed vite-plus is the catalog's.",
    };
  }
  if (typeof dependencies?.vite !== "string") {
    return {
      ok: false,
      message:
        `${MANIFEST_PATH} has no \`vite\` dependency, so the check ` +
        "can't tell which vite-plus-core build the alias must name.",
    };
  }
  return { ok: true, installed: { version, vite: dependencies.vite } };
}

/**
 * Formats a failure as a GitHub Actions error annotation, escaped the way
 * `@actions/core` escapes command data and properties (packages/core/src/command.ts
 * in actions/toolkit).
 */
export function annotation(message: string, line?: number): string {
  const data = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const properties = ["file=pnpm-workspace.yaml", ...(line === undefined ? [] : [`line=${line}`])];
  return `::error ${properties.join(",")},title=vite alias out of step::${data}`;
}

/**
 * Runs the check on the given pnpm-workspace.yaml text and installed vite-plus manifest
 * text (`undefined` when the file is missing), prints the outcome, and returns the
 * process exit code. Inside GitHub Actions a failure is also printed as an annotation,
 * so it shows on the pull request.
 */
export function main(
  workspaceText: string,
  manifestText: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const read = readInstalled(manifestText);
  const outcome: CheckOutcome = read.ok
    ? evaluateWorkspace(workspaceText, read.installed)
    : { ok: false, message: read.message };
  if (outcome.ok) {
    console.log(outcome.message);
    return 0;
  }
  console.error(
    env["GITHUB_ACTIONS"] === "true" ? annotation(outcome.message, outcome.line) : outcome.message,
  );
  return 1;
}

/**
 * Reads pnpm-workspace.yaml and the installed vite-plus's manifest from the repository
 * root, then runs the check. A missing manifest gets the "run `vp install` first" message;
 * a manifest that exists but can't be read fails with the reason.
 */
export function run(
  root: URL,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  let manifestText: string | undefined;
  try {
    manifestText = readFileSync(new URL(MANIFEST_PATH, root), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(
        `${MANIFEST_PATH} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
  }
  return main(readFileSync(new URL("pnpm-workspace.yaml", root), "utf8"), manifestText, env);
}

if (import.meta.main) {
  process.exitCode = run(new URL("../", import.meta.url));
}
