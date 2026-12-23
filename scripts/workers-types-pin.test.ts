import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("@cloudflare/workers-types pin", () => {
  // The test programs alias Workers types from this package (apps/worker/test/workers-globals.d.ts)
  // while the Worker uses worker-configuration.d.ts, which wrangler generates from workerd. Both
  // carry the workerd release date, so matching dates keep the two sets of types the same (#322).
  it("matches the workerd version worker-configuration.d.ts was generated with", () => {
    const workerd = /workerd@\d+\.(\d{8})\./.exec(read("apps/worker/worker-configuration.d.ts"));
    const pin = JSON.parse(read("apps/worker/package.json")).devDependencies[
      "@cloudflare/workers-types"
    ] as string;

    expect(workerd?.[1]).toBeDefined();
    expect(pin).toMatch(new RegExp(`^\\d+\\.${workerd?.[1]}\\.\\d+$`));
  });
});
