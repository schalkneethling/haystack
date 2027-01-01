// Whether enrichment has stopped (#336), for the saved links page's warning. When a service
// rejects Haystack's account, nothing is recorded against a bookmark (EnrichmentAccountError in
// enrich-bookmark.ts), and when the scheduled run doesn't happen, nothing can be. So, like the
// enrichment state (state.ts), this is derived from the rows that are there: a bookmark has been
// due for longer than a few runs, and in that time no bookmark at all was enriched.
//
// Both halves are needed. A sweep run takes a few bookmarks at most, so in a backlog a bookmark
// can be due for days while every run works, and with nothing due, a quiet week enriches nothing.
import { max } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { enrichments } from "../db/schema.ts";
import type { DueInputs } from "./state-inputs.ts";
import { backoffWindowMs, deriveEnrichmentState, type EnrichmentStatePolicy } from "./state.ts";

/**
 * How long a bookmark is due, with nothing enriched, before enrichment counts as stopped: three
 * of the hourly runs (`triggers` in wrangler.jsonc), so that one or two failed runs, which the
 * next run makes up for, don't warn anyone.
 */
export const ENRICHMENT_STOPPED_AFTER_MS = 3 * 60 * 60 * 1000;

/** What the warning says. */
export interface EnrichmentStopped {
  // How many of the user's bookmarks are Pending, including those that aren't overdue yet, because
  // they all wait for the same fix.
  readonly waiting: number;
  // When any user's bookmark was last enriched, or null when none ever was.
  readonly lastEnrichedAt: number | null;
}

/**
 * Since when the sweep could have enriched the bookmark: when it was saved, when it was released
 * if it was Held, or when its last failure's backoff window ended, whichever came last.
 *
 * Some changes make an old bookmark Pending without a row that says when: Retry on /held, which
 * deletes the failure record, and a deploy that changes the schema version, the attempt limit or
 * the warning threshold. The bookmark is then due from when it was saved, so if nothing else was
 * enriched lately, the warning can show until the next run enriches it, normally within the hour.
 * That is why the page says that enrichment "seems to" have stopped.
 */
function dueSince(bookmark: DueInputs): number {
  const { createdAt, sensitivityAcknowledgedAt, consecutiveFailures, lastAttemptAt } = bookmark;
  const backoffEnded =
    lastAttemptAt === null ? 0 : lastAttemptAt + backoffWindowMs(consecutiveFailures ?? 0);
  return Math.max(createdAt, sensitivityAcknowledgedAt ?? 0, backoffEnded);
}

/**
 * Whether enrichment has stopped, from one user's bookmarks, or null when it hasn't. Only Pending
 * bookmarks count. Held and Failed ones wait for the user, on /held, and an Outdated one is still
 * searchable, and becomes due the moment a deploy changes the schema version, which no row
 * records. The last enrichment is any user's, because one sweep serves them all, and it is read
 * only when a bookmark is overdue, so an ordinary page load makes no extra query.
 */
export async function findEnrichmentStopped(
  db: Db,
  inputs: readonly DueInputs[],
  policy: EnrichmentStatePolicy,
  now: number,
): Promise<EnrichmentStopped | null> {
  const limit = now - ENRICHMENT_STOPPED_AFTER_MS;
  const pending = inputs.filter(
    (bookmark) => deriveEnrichmentState(bookmark, policy) === "pending",
  );
  if (!pending.some((bookmark) => dueSince(bookmark) < limit)) {
    return null;
  }
  const last = await db
    .select({ at: max(enrichments.createdAt) })
    .from(enrichments)
    .get();
  const lastEnrichedAt = last?.at ?? null;
  if (lastEnrichedAt !== null && lastEnrichedAt >= limit) {
    return null;
  }
  return { waiting: pending.length, lastEnrichedAt };
}
