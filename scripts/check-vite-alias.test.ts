import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vite-plus/test";

import { annotation, evaluateWorkspace, main, run } from "./check-vite-alias.ts";

/** A pnpm-workspace.yaml laid out like the real one, with the catalog entries under test. */
const workspace = (vitePlus?: string, vite?: string) =>
  [
    "packages:",
    "  - apps/*",
    "catalog:",
    '  "@playwright/test": ^1.64.1',
    ...(vite === undefined ? [] : [`  vite: ${vite}`]),
    ...(vitePlus === undefined ? [] : [`  vite-plus: ${vitePlus}`]),
    "overrides:",
    '  vite@*: "catalog:"',
    "",
  ].join("\n");

/** The `package.json` of an installed vite-plus, reduced to the fields the check reads. */
const manifest = (version: string, vite?: string) =>
  JSON.stringify({
    name: "vite-plus",
    version,
    dependencies: { oxlint: "=1.94.0", ...(vite === undefined ? {} : { vite }) },
  });

/** Up to vite-plus 1.6, the core build had the same version number as vite-plus. */
const CORE_1_4 = "npm:@voidzero-dev/vite-plus-core@1.4.0";
/** From vite-plus 1.7.0 on, the two have separate version numbers (1.8.0 declares this). */
const CORE_1_8 = "npm:@voidzero-dev/vite-plus-core@8.3.8001";

describe("evaluateWorkspace", () => {
  it("passes when the alias is the core build that vite-plus declares, with the same version number", () => {
    expect(
      evaluateWorkspace(workspace("1.4.0", CORE_1_4), { version: "1.4.0", vite: CORE_1_4 }),
    ).toEqual({
      ok: true,
      message: `The vite alias matches the core build that vite-plus 1.4.0 depends on (${CORE_1_4}).`,
    });
  });

  it("passes when the alias is the core build that vite-plus declares, with a separate version number", () => {
    expect(
      evaluateWorkspace(workspace("1.8.0", CORE_1_8), { version: "1.8.0", vite: CORE_1_8 }),
    ).toMatchObject({
      ok: true,
    });
  });

  it("fails as on #304, where Dependabot bumped vite-plus to 1.8.0 only, and names the core build to set", () => {
    const outcome = evaluateWorkspace(workspace("1.8.0", CORE_1_4), {
      version: "1.8.0",
      vite: CORE_1_8,
    });
    // Line 5 is the vite entry, the one to change; line 6 is vite-plus.
    expect(outcome).toMatchObject({ ok: false, line: 5 });
    expect(outcome.message).toContain(`vite-plus 1.8.0 depends on "${CORE_1_8}"`);
    expect(outcome.message).toContain(`the vite alias is "${CORE_1_4}"`);
    expect(outcome.message).toContain(`Set \`vite: ${CORE_1_8}\` in the catalog`);
    expect(outcome.message).toContain("run `vp install`");
    // The pre-1.7 rule would have suggested this, which doesn't exist as the build 1.8.0 needs.
    expect(outcome.message).not.toContain("vite-plus-core@1.8.0");
  });

  it("fails when the installed vite-plus is not the catalog's version, instead of trusting its manifest", () => {
    const outcome = evaluateWorkspace(workspace("1.8.0", CORE_1_8), {
      version: "1.4.0",
      vite: CORE_1_4,
    });
    expect(outcome).toMatchObject({ ok: false, line: 6 });
    expect(outcome.message).toBe(
      "pnpm-workspace.yaml pins vite-plus 1.8.0, but the installed vite-plus is 1.4.0. " +
        "Run `vp install`, then run this check again.",
    );
  });

  it("accepts a prerelease version", () => {
    const beta = "npm:@voidzero-dev/vite-plus-core@8.4.0-beta.1";
    expect(
      evaluateWorkspace(workspace("1.9.0-beta.1", beta), { version: "1.9.0-beta.1", vite: beta }),
    ).toMatchObject({
      ok: true,
    });
  });

  it("accepts quoted values", () => {
    expect(
      evaluateWorkspace(workspace('"1.8.0"', `"${CORE_1_8}"`), {
        version: "1.8.0",
        vite: CORE_1_8,
      }),
    ).toMatchObject({ ok: true });
  });

  it("rejects a range in vite-plus, because the installed version can't be compared with it", () => {
    const outcome = evaluateWorkspace(workspace("^1.8.0", CORE_1_8), {
      version: "1.8.0",
      vite: CORE_1_8,
    });
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.message).toContain('"^1.8.0", which is not an exact version');
  });

  it("reports a missing vite alias, and what to set", () => {
    const outcome = evaluateWorkspace(workspace("1.8.0"), { version: "1.8.0", vite: CORE_1_8 });
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.message).toContain("the catalog has no `vite` entry");
    expect(outcome.message).toContain(`vite: ${CORE_1_8}`);
  });

  it("reports a missing vite-plus entry", () => {
    const outcome = evaluateWorkspace(workspace(undefined, CORE_1_8), {
      version: "1.8.0",
      vite: CORE_1_8,
    });
    expect(outcome.message).toBe("pnpm-workspace.yaml has no `vite-plus` entry in its catalog.");
  });

  it("reads a file with Windows line endings", () => {
    const text = workspace("1.8.0", CORE_1_8).replace(/\n/g, "\r\n");
    expect(evaluateWorkspace(text, { version: "1.8.0", vite: CORE_1_8 })).toMatchObject({
      ok: true,
    });
  });

  it("reads a file that starts with a byte order mark", () => {
    const text = `\uFEFFcatalog:\n  vite: ${CORE_1_8}\n  vite-plus: 1.8.0\n`;
    expect(evaluateWorkspace(text, { version: "1.8.0", vite: CORE_1_8 })).toMatchObject({
      ok: true,
    });
  });

  it("ignores a vite key nested under another catalog entry", () => {
    const text = ["catalog:", "  vite-plus: 1.8.0", "  other:", `    vite: ${CORE_1_8}`, ""].join(
      "\n",
    );
    const outcome = evaluateWorkspace(text, { version: "1.8.0", vite: CORE_1_8 });
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome.message).toContain("the catalog has no `vite` entry");
  });

  it("ignores a vite key outside the catalog", () => {
    const text = ["catalog:", "  vite-plus: 1.8.0", "other:", `  vite: ${CORE_1_8}`, ""].join("\n");
    expect(evaluateWorkspace(text, { version: "1.8.0", vite: CORE_1_8 }).message).toContain(
      "the catalog has no `vite` entry",
    );
  });

  it("reports a file with no catalog", () => {
    expect(
      evaluateWorkspace("packages:\n  - apps/*\n", { version: "1.8.0", vite: CORE_1_8 }).message,
    ).toBe("pnpm-workspace.yaml has no `vite-plus` entry in its catalog.");
  });
});

describe("annotation", () => {
  it("points at pnpm-workspace.yaml and the given line", () => {
    expect(annotation("Fix it.", 6)).toBe(
      "::error file=pnpm-workspace.yaml,line=6,title=vite alias out of step::Fix it.",
    );
  });

  it("leaves out the line when there is none", () => {
    expect(annotation("Fix it.")).toBe(
      "::error file=pnpm-workspace.yaml,title=vite alias out of step::Fix it.",
    );
  });

  it("escapes percent signs and line breaks in the message", () => {
    expect(annotation("50%\r\nmore")).toMatch(/::50%25%0D%0Amore$/);
  });
});

describe("main", () => {
  it("returns 0 and prints to stdout when the alias matches", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(main(workspace("1.8.0", CORE_1_8), manifest("1.8.0", CORE_1_8), {})).toBe(0);
    expect(log).toHaveBeenCalledWith(
      `The vite alias matches the core build that vite-plus 1.8.0 depends on (${CORE_1_8}).`,
    );
    log.mockRestore();
  });

  it("returns 1 and prints the plain message outside GitHub Actions", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(workspace("1.8.0", CORE_1_4), manifest("1.8.0", CORE_1_8), {})).toBe(1);
    expect(error.mock.calls[0]?.[0]).toMatch(/^vite-plus 1\.8\.0 depends on /);
    error.mockRestore();
  });

  it("prints an annotation inside GitHub Actions", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      main(workspace("1.8.0", CORE_1_4), manifest("1.8.0", CORE_1_8), { GITHUB_ACTIONS: "true" }),
    ).toBe(1);
    expect(error.mock.calls[0]?.[0]).toMatch(/^::error file=pnpm-workspace\.yaml,line=5,/);
    error.mockRestore();
  });

  it("fails when vite-plus is not installed, and says to install first", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(workspace("1.8.0", CORE_1_8), undefined, {})).toBe(1);
    expect(error.mock.calls[0]?.[0]).toBe(
      "node_modules/vite-plus/package.json was not found. This check reads the vite dependency " +
        "that the installed vite-plus declares, so run `vp install` first.",
    );
    error.mockRestore();
  });

  it("fails when the installed vite-plus declares no vite dependency", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(workspace("1.8.0", CORE_1_8), manifest("1.8.0"), {})).toBe(1);
    expect(error.mock.calls[0]?.[0]).toBe(
      "node_modules/vite-plus/package.json has no `vite` dependency, so the check " +
        "can't tell which vite-plus-core build the alias must name.",
    );
    error.mockRestore();
  });

  it("fails when the installed vite-plus manifest has no version", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const noVersion = JSON.stringify({ name: "vite-plus", dependencies: { vite: CORE_1_8 } });
    expect(main(workspace("1.8.0", CORE_1_8), noVersion, {})).toBe(1);
    expect(error.mock.calls[0]?.[0]).toBe(
      "node_modules/vite-plus/package.json has no version, so the check can't tell " +
        "whether the installed vite-plus is the catalog's.",
    );
    error.mockRestore();
  });

  it("treats JSON that is not an object as a manifest with no version", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(workspace("1.8.0", CORE_1_8), "null", {})).toBe(1);
    expect(main(workspace("1.8.0", CORE_1_8), "[]", {})).toBe(1);
    expect(error.mock.calls.map((call) => call[0])).toEqual([
      expect.stringContaining("has no version"),
      expect.stringContaining("has no version"),
    ]);
    error.mockRestore();
  });

  it("fails when the installed vite-plus manifest is not valid JSON", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(workspace("1.8.0", CORE_1_8), "{ not json", {})).toBe(1);
    expect(error.mock.calls[0]?.[0]).toMatch(
      /^node_modules\/vite-plus\/package\.json is not valid JSON: /,
    );
    error.mockRestore();
  });
});

describe("run", () => {
  /** Marks a path that `withRoot` creates as a folder instead of a file. */
  const FOLDER = Symbol("folder");

  /** A temporary repository root holding the given files, removed after the callback. */
  const withRoot = (
    files: Record<string, string | typeof FOLDER>,
    callback: (root: URL) => void,
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "haystack-vite-alias-"));
    try {
      for (const [path, content] of Object.entries(files)) {
        const full = join(dir, path);
        if (content === FOLDER) {
          mkdirSync(full, { recursive: true });
        } else {
          mkdirSync(join(full, ".."), { recursive: true });
          writeFileSync(full, content);
        }
      }
      callback(pathToFileURL(`${dir}/`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("passes on this repository's own pnpm-workspace.yaml and installed vite-plus", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(run(new URL("../", import.meta.url), {})).toBe(0);
    log.mockRestore();
  });

  it("reads both files from the given root", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    withRoot(
      {
        "pnpm-workspace.yaml": workspace("1.8.0", CORE_1_8),
        "node_modules/vite-plus/package.json": manifest("1.8.0", CORE_1_8),
      },
      (root) => expect(run(root, {})).toBe(0),
    );
    log.mockRestore();
  });

  it("says to install first when node_modules/vite-plus/package.json does not exist", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    withRoot({ "pnpm-workspace.yaml": workspace("1.8.0", CORE_1_8) }, (root) =>
      expect(run(root, {})).toBe(1),
    );
    expect(error.mock.calls[0]?.[0]).toMatch(/was not found\. .*run `vp install` first\.$/);
    error.mockRestore();
  });

  it("fails with a plain message when the manifest path can't be read", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    withRoot(
      {
        "pnpm-workspace.yaml": workspace("1.8.0", CORE_1_8),
        "node_modules/vite-plus/package.json": FOLDER,
      },
      (root) => expect(run(root, {})).toBe(1),
    );
    expect(error.mock.calls[0]?.[0]).toMatch(
      /^node_modules\/vite-plus\/package\.json could not be read: EISDIR/,
    );
    error.mockRestore();
  });
});
