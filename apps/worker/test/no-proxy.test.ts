// The tests' outside services are mocked in the test's own process, and Wrangler, which
// test-worker.ts imports, would otherwise send that process's requests to the proxy that the
// shell names (no-proxy.ts). Each case runs a process of its own, because Wrangler reads the
// variables once, as it loads.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";

// Nothing listens on port 1, so a request sent to this proxy fails at once.
const PROXY = "http://127.0.0.1:1";

// Asks for a page the fixture serves, and for one that no test planned for.
const REQUESTS = `
  await import("./test/test-worker.ts");
  const { startPageFixture } = await import("./test/page-fixture.ts");
  const fixture = startPageFixture();
  fixture.page("https://pages.test/page", "served");
  const ask = (url) => fetch(url, { signal: AbortSignal.timeout(3000) }).then((r) => r.text(), () => "failed");
  const answer = await ask("https://pages.test/page");
  await ask("https://unplanned.example/");
  process.stdout.write("RESULT" + JSON.stringify({ answer, unplanned: fixture.unplanned }), () => process.exit(0));
`;

describe("a test's process, in a shell that uses a proxy", () => {
  it.each(["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"])(
    "answers from the fixtures, and records what no test planned for, with %s set",
    (name) => {
      const { PATH } = process.env;
      const { stdout } = spawnSync(process.execPath, ["--input-type=module", "-e", REQUESTS], {
        cwd: new URL("..", import.meta.url),
        encoding: "utf8",
        env: { PATH, [name]: PROXY },
      });
      expect(stdout.split("RESULT")[1]).toBe(
        JSON.stringify({ answer: "served", unplanned: ["https://unplanned.example/"] }),
      );
    },
  );
});
