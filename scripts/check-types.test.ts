import { describe, expect, it } from "vite-plus/test";

import { declarationErrors } from "./check-types.ts";

describe("declarationErrors", () => {
  const output = [
    "node_modules/.cache/tsbuild/worker/src/db/client.d.ts(6,30): error TS2304: Cannot find name 'D1Database'.",
    "node_modules/.pnpm/drizzle-orm@0.45.4/node_modules/drizzle-orm/gel-core/roles.d.ts(3,1): error TS2559: Type 'GelRole' has no properties.",
    "  Type 'string' is not assignable to type 'number'.",
    "apps/worker/test/seed.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
  ].join("\n");

  it("keeps the errors in a referenced project's declarations", () => {
    expect(declarationErrors(output, ["node_modules/.cache/tsbuild/worker"])).toEqual([
      "node_modules/.cache/tsbuild/worker/src/db/client.d.ts(6,30): error TS2304: Cannot find name 'D1Database'.",
    ]);
  });

  it("ignores installed packages' declarations and the program's own files", () => {
    expect(declarationErrors(output, ["node_modules/.cache/tsbuild/extension"])).toEqual([]);
  });

  it("matches a declaration folder only as a whole path segment", () => {
    expect(declarationErrors(output, ["node_modules/.cache/tsbuild/work"])).toEqual([]);
  });
});
