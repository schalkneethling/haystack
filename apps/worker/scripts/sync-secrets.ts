// Copies the Worker's secrets from 1Password to Cloudflare. Run it after changing a secret in
// 1Password, for every secret in wrangler.jsonc's `secrets.required`, or only for the ones named:
//
//   vp -C apps/worker run secrets:sync
//   vp -C apps/worker run secrets:sync ANTHROPIC_API_KEY
//
// varlock resolves the values from .env.schema through its 1Password plugin, and
// `wrangler secret bulk` uploads them in one request, which is only sent when every value resolved.
// They pass between the three processes through pipes only: never on disk, in arguments, in an
// environment or in the output. Cloudflare applies them to the live Worker, without a deploy.
//
// It doesn't use varlock's own Wrangler command. `varlock-wrangler` uploads secrets only as part
// of a deploy, together with every other item in the schema. See "Deploys" in
// plans/haystack-v1-implementation-plan.md.
import { spawnSync } from "node:child_process";
import { basename } from "node:path";

import * as v from "valibot";
import { unstable_readConfig } from "wrangler";

const SCHEMA_FILE = ".env.schema";

/** The parts this needs of `varlock load --format json-full`. */
const VarlockOutput = v.object({
  sources: v.array(v.object({ enabled: v.boolean(), path: v.optional(v.string()) })),
  config: v.record(v.string(), v.object({ value: v.unknown() })),
});

/** Trimmed, because a newline copied into 1Password with a key would make the key invalid. */
const SecretValue = v.pipe(v.string(), v.trim(), v.nonEmpty());

/** A problem to report by its message alone. The message never holds a value. */
class SyncError extends Error {}

function requiredSecrets(): readonly string[] {
  const { secrets } = unstable_readConfig({ config: "wrangler.jsonc" }, { hideWarnings: true });
  const names = secrets?.required ?? [];
  if (names.length === 0) throw new SyncError("wrangler.jsonc lists no names in secrets.required.");
  return names;
}

function secretsToSync(requested: readonly string[], required: readonly string[]) {
  const unknown = requested.filter((name) => !required.includes(name));
  if (unknown.length > 0) {
    throw new SyncError(
      `Not in secrets.required in wrangler.jsonc: ${unknown.join(", ")}. Choose from: ${required.join(", ")}.`,
    );
  }
  return requested.length > 0 ? requested : required;
}

/**
 * This process's environment without the secrets. varlock lets a variable in the environment win
 * over the schema, so a GITHUB_TOKEN exported for another tool would reach production instead of
 * the one in 1Password.
 */
function environmentWithout(names: readonly string[]): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !names.includes(name)));
}

/** Reports neither parser's own error, because both can quote the text, which holds the values. */
function parseVarlockOutput(text: string): v.InferOutput<typeof VarlockOutput> {
  const result = v.safeParse(v.pipe(v.string(), v.parseJson(), VarlockOutput), text);
  if (!result.success) throw new SyncError("varlock's output isn't in the expected format.");
  return result.output;
}

function resolveSecrets(names: readonly string[], env: NodeJS.ProcessEnv): Record<string, string> {
  const varlock = spawnSync(
    "varlock",
    ["load", "--format", "json-full", "--skip-cache", "--filter", names.join(",")],
    { env, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] },
  );
  if (varlock.error) throw new SyncError(`varlock didn't start: ${varlock.error.message}`);
  if (varlock.status !== 0) {
    throw new SyncError(`varlock couldn't resolve ${names.join(", ")}.`);
  }
  const { sources, config } = parseVarlockOutput(varlock.stdout);

  // A value in .env or .env.local wins over the schema's 1Password reference too.
  const otherFiles = sources
    .filter(({ enabled }) => enabled)
    .flatMap(({ path }) => (path === undefined || basename(path) === SCHEMA_FILE ? [] : [path]));
  if (otherFiles.length > 0) {
    throw new SyncError(
      `Remove ${otherFiles.join(", ")} first: its values would replace the ones in 1Password.`,
    );
  }

  const values = names.map(
    (name) => [name, v.safeParse(SecretValue, config[name]?.value)] as const,
  );
  const missing = values.filter(([, value]) => !value.success).map(([name]) => name);
  if (missing.length > 0) {
    throw new SyncError(`Empty, or missing from ${SCHEMA_FILE}: ${missing.join(", ")}.`);
  }
  return Object.fromEntries(
    values.flatMap(([name, value]) => (value.success ? [[name, value.output]] : [])),
  );
}

function uploadSecrets(secrets: Record<string, string>, env: NodeJS.ProcessEnv): void {
  const wrangler = spawnSync("wrangler", ["secret", "bulk"], {
    env,
    input: JSON.stringify(secrets),
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (wrangler.error) throw new SyncError(`Wrangler didn't start: ${wrangler.error.message}`);
  if (wrangler.status !== 0) throw new SyncError("Wrangler failed, as reported above.");
}

// Settings from the shell that would change where Wrangler sends the secrets, or have it write them
// to its log file. The first would add a suffix to the Worker's name.
delete process.env.CLOUDFLARE_ENV;
process.env.WRANGLER_LOG_SANITIZE = "true";

try {
  if (process.env.__VARLOCK_RUN || process.env.__VARLOCK_ENV) {
    throw new SyncError(
      "Run secrets:sync outside `varlock run`, which puts the values in the environment.",
    );
  }
  const required = requiredSecrets();
  const names = secretsToSync(process.argv.slice(2), required);
  const env = environmentWithout(required);
  uploadSecrets(resolveSecrets(names, env), env);
} catch (error) {
  if (!(error instanceof SyncError)) throw error;
  console.error(`Secrets not synced. ${error.message}`);
  process.exitCode = 1;
}
