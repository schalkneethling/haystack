// The saved links page's warning that enrichment has stopped (#336). The Worker's clock is the
// real one, so each time is seeded relative to now, well clear of the 3-hour limit.
import { normalizeUrl } from "@haystack/schemas";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { ENRICHMENT_SCHEMA_VERSION } from "../src/enrichment/enrichment-schema.ts";
import { mainContent } from "./main-content.ts";
import {
  seedBookmark,
  type SeededBookmarkFields,
  seedEnrichment,
  seedEnrichmentFailure,
  seedSignedInUser,
  type SeededUser,
} from "./seed.ts";
import { createTestWorker } from "./test-worker.ts";
import { expectValidHtml } from "./validate-html.ts";

const HOUR_MS = 60 * 60 * 1000;
const WARNING = "Haystack seems to have stopped describing new links.";

const server = createTestWorker({
  vars: { ALLOWED_EMAILS: "owner@example.com, second@example.com", SWEEP_ATTEMPT_LIMIT: "3" },
});

beforeAll(async () => {
  await server.listen();
  await server.getWorker().applyD1Migrations("DB");
});

afterAll(async () => {
  await server.close();
});

async function db() {
  return (await server.getWorker().getEnv()).DB;
}

let owner: SeededUser;

beforeEach(async () => {
  const DB = await db();
  await DB.batch([
    DB.prepare("DELETE FROM bookmarks"),
    DB.prepare("DELETE FROM sessions"),
    DB.prepare("DELETE FROM users"),
  ]);
  owner = await seedSignedInUser(DB, "owner@example.com");
});

function hoursAgo(hours: number): number {
  return Date.now() - hours * HOUR_MS;
}

let saved = 0;

async function save(fields: SeededBookmarkFields = {}, user = owner): Promise<string> {
  saved += 1;
  const url = `https://example.com/${saved}`;
  return seedBookmark(await db(), user.userId, url, normalizeUrl(url), fields);
}

// A bookmark that was enriched, so the page can tell when enrichment last worked.
async function saveEnriched(createdAt: number, user = owner): Promise<void> {
  const id = await save({ createdAt }, user);
  await seedEnrichment(await db(), id, ENRICHMENT_SCHEMA_VERSION, { createdAt });
}

async function savedLinks(): Promise<string> {
  const response = await server.fetch("/saved-links", {
    headers: { accept: "text/html", cookie: owner.cookie },
  });
  expect(response.status).toBe(200);
  return response.text();
}

describe("the warning that enrichment has stopped", () => {
  it("says how many links wait, and when a link was last described", async () => {
    const lastEnriched = hoursAgo(240);
    await saveEnriched(lastEnriched);
    await save({ createdAt: hoursAgo(200) });
    await save({ createdAt: hoursAgo(5) });
    // Not overdue itself, but it waits for the same fix.
    await save({ createdAt: hoursAgo(1) });
    const markup = await savedLinks();
    const main = mainContent(markup);
    expect(main).toContain(WARNING);
    expect(main).toContain("3 links are waiting");
    // The cause can be a sweep that never ran, which logs nothing, so the text names both.
    expect(main).toContain("Check the Worker's log and its hourly runs.");
    expect(main).toContain(`<time datetime="${new Date(lastEnriched).toISOString()}">`);
    // Under the list's heading, before the list.
    expect(main.indexOf('id="saved-list-heading"')).toBeLessThan(main.indexOf(WARNING));
    expect(main.indexOf(WARNING)).toBeLessThan(main.indexOf("<ol"));
    await expectValidHtml(markup);
  });

  it("counts one link in the singular, and leaves out the date when none was ever described", async () => {
    await save({ createdAt: hoursAgo(5) });
    const markup = await savedLinks();
    expect(markup).toContain(WARNING);
    expect(markup).toContain("1 link is waiting");
    expect(markup).not.toContain("last described");
    await expectValidHtml(markup);
  });

  it("is absent while a backlog drains, however old its links are", async () => {
    await saveEnriched(hoursAgo(1));
    await save({ createdAt: hoursAgo(200) });
    expect(await savedLinks()).not.toContain(WARNING);
  });

  it("is absent while the sweep works through another user's links", async () => {
    const second = await seedSignedInUser(await db(), "second@example.com");
    await saveEnriched(hoursAgo(1), second);
    await save({ createdAt: hoursAgo(5) });
    expect(await savedLinks()).not.toContain(WARNING);
  });

  it("is absent for a link that was only just saved", async () => {
    await saveEnriched(hoursAgo(240));
    await save({ createdAt: hoursAgo(2) });
    expect(await savedLinks()).not.toContain(WARNING);
  });

  it("is absent when every link is described", async () => {
    await saveEnriched(hoursAgo(240));
    expect(await savedLinks()).not.toContain(WARNING);
  });

  it("doesn't count another user's links", async () => {
    const second = await seedSignedInUser(await db(), "second@example.com");
    await save({ createdAt: hoursAgo(5) }, second);
    expect(await savedLinks()).not.toContain(WARNING);
  });

  it("is absent for Held and Failed links, which /held shows", async () => {
    await save({ createdAt: hoursAgo(200), sensitivityNoul: 1 });
    const failed = await save({ createdAt: hoursAgo(200) });
    await seedEnrichmentFailure(await db(), failed, ENRICHMENT_SCHEMA_VERSION, 3, 3, hoursAgo(100));
    const markup = await savedLinks();
    expect(markup).toContain("Review 2 links");
    expect(markup).not.toContain(WARNING);
  });

  it("counts a released link from its release", async () => {
    const released = { createdAt: hoursAgo(200), sensitivityNoul: 1 };
    await save({ ...released, sensitivityAcknowledgedAt: hoursAgo(1) });
    expect(await savedLinks()).not.toContain(WARNING);
    await save({ ...released, sensitivityAcknowledgedAt: hoursAgo(5) });
    expect(await savedLinks()).toContain(WARNING);
  });

  // 6 failures in a row wait out a window of 6 hours (backoffWindowMs), so a link that failed
  // 8 hours ago has been due for 2 hours, and one that failed 10 hours ago for 4.
  it("counts a link that failed from the end of its backoff window", async () => {
    const DB = await db();
    const recent = await save({ createdAt: hoursAgo(200) });
    await seedEnrichmentFailure(DB, recent, ENRICHMENT_SCHEMA_VERSION, 0, 6, hoursAgo(8));
    expect(await savedLinks()).not.toContain(WARNING);
    const overdue = await save({ createdAt: hoursAgo(200) });
    await seedEnrichmentFailure(DB, overdue, ENRICHMENT_SCHEMA_VERSION, 0, 6, hoursAgo(10));
    expect(await savedLinks()).toContain(WARNING);
  });

  it("goes away once a link is described, while others still wait", async () => {
    const first = await save({ createdAt: hoursAgo(200) });
    await save({ createdAt: hoursAgo(100) });
    expect(await savedLinks()).toContain(WARNING);
    await seedEnrichment(await db(), first, ENRICHMENT_SCHEMA_VERSION);
    expect(await savedLinks()).not.toContain(WARNING);
  });

  // Search still finds it, and a deploy that changes the version makes every link Outdated at once.
  it("is absent for a link described at an older schema version", async () => {
    const outdated = await save({ createdAt: hoursAgo(200) });
    await seedEnrichment(await db(), outdated, ENRICHMENT_SCHEMA_VERSION - 1, {
      createdAt: hoursAgo(200),
    });
    expect(await savedLinks()).not.toContain(WARNING);
  });
});
