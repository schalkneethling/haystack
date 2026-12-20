// The Workers types that the Worker's declarations name, for the Node programs that import Worker
// source: the tests here, the browser tests and evals/. Those programs reference the Worker
// program, so they read its modules as declarations (`tsc --build` writes them) and never
// compile Worker code. The declarations still name Workers globals such as `D1Database`, which
// only worker-configuration.d.ts declares, and these programs cannot include that file, because
// its Request, Response and fetch clash with Node's. These aliases come from the module form of
// the same types instead, so they add names without replacing Node's globals.
//
// `@cloudflare/workers-types` is pinned to the workerd version that worker-configuration.d.ts
// was generated with (scripts/workers-types-pin.test.ts), and its default entry is used, not
// `experimental`, to match the Worker's compatibility date rather than every experimental flag.
//
// Limit: a name that both runtimes declare, such as Request, Response or URL, resolves to Node's
// shape here. Only Workers-only names need an alias, and `pnpm types:programs` names any that is
// missing.
import type * as Workers from "@cloudflare/workers-types/index.ts";

declare global {
  type D1Database = Workers.D1Database;
  type D1Response = Workers.D1Response;
  type ExecutionContext = Workers.ExecutionContext;
  type ScheduledController = Workers.ScheduledController;
}
