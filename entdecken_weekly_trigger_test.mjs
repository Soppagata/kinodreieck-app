/* Providerfreier Tages-Trigger: rein statischer/lokaler Vertragstest.
   Kein Netzwerk, kein GitHub-Lauf, kein Supabase-Write und kein Anbieter. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileEntdeckenAttempt } from "./tools/entdecken-ops-state.mjs";

let checks = 0;
function check(name, test) { test(); checks += 1; console.log(`✓ ${name}`); }

const workflow = readFileSync(".github/workflows/entdecken-six-day.yml", "utf8");
const keepalive = readFileSync(".github/workflows/keepalive.yml", "utf8");
const hostingDoc = readFileSync("docs/ETAPPE_2_HOSTING.md", "utf8");
const migrationReadme = readFileSync("supabase/migrations/LIESMICH.md", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260827140000_entdecken_public_six_day_pool.sql", "utf8",
);
const mixedPoolMigration = readFileSync(
  "supabase/migrations/20260828180000_entdecken_mixed_pool_format_6.sql", "utf8",
);
const viennaDayClaimMigration = readFileSync(
  "supabase/migrations/20260909120000_entdecken_delayed_daily_claim.sql", "utf8",
);
const viennaDayClaimCode = viennaDayClaimMigration.replace(/^--.*$/gmu, "");
const forbiddenDiversePoolMigration =
  "supabase/migrations/20260828233000_entdecken_current_diverse_pool.sql";
const scheduleBlock = workflow.match(/^on:\n([\s\S]*?)^permissions:/m)?.[1] || "";
const cronExpressions = [...scheduleBlock.matchAll(/cron:\s*["']([^"']+)["']/g)].map((match) => match[1]);
const stepStart = workflow.indexOf("      - name: Entdecken taeglich um 02 Uhr UTC");
const triggerStep = stepStart < 0 ? "" : workflow.slice(stepStart);
const triggerShell = (triggerStep.match(/\n        run: \|\n([\s\S]*)$/)?.[1] || "").replace(/^          /gm, "");
const responseParser = triggerShell.match(/node -e '\n([\s\S]*?)\n\s*' "\$response_file"/)?.[1] || "";

function runResponseParser(rawBody) {
  const dir = mkdtempSync(join(tmpdir(), "kd-entdecken-six-day-trigger-"));
  const file = join(dir, "response.json");
  try {
    writeFileSync(file, rawBody, { encoding: "utf8", mode: 0o600 });
    return spawnSync(process.execPath, ["-e", responseParser, file], { encoding: "utf8" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

check("Eigener Trigger laeuft taeglich um 02:00 UTC ohne manuellen Einstieg", () => {
  assert.deepEqual(cronExpressions, ["0 2 * * *"]);
  assert.doesNotMatch(scheduleBlock, /timezone|workflow_dispatch/u);
  assert.doesNotMatch(keepalive, /entdecken|SUPABASE_SERVICE_ROLE_KEY/u);
  assert.match(workflow, /^name: Entdecken – täglicher Quellenabgleich$/m);
  assert.match(workflow, /^jobs:\n  entdecken-six-day-trigger:/m);
  assert.match(workflow, /^    environment: staging$/m);
  assert.doesNotMatch(workflow, /environment:\s*production/u);
  assert.match(workflow, /geschützte production-Environment würde jeden natürlichen Lauf auf Approval stellen/u);
  assert.doesNotMatch(workflow, /radar-six-day-trigger|radar-websearch-task|SUPABASE_RADAR_SCHEDULER/u);
  assert.match(workflow, /^  entdecken-six-day-trigger:/m);
  assert.doesNotMatch(workflow, /needs:\s*(?:\[?radar-six-day-trigger|\[?entdecken-six-day-trigger)/u);
});

check("02:00 UTC entspricht 03:00 CET und 04:00 CEST", () => {
  const viennaHour = (instant) => new Intl.DateTimeFormat("de-AT", {
    timeZone: "Europe/Vienna", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(instant)).find((part) => part.type === "hour")?.value;
  assert.equal(viennaHour("2026-01-15T02:00:00.000Z"), "03");
  assert.equal(viennaHour("2026-07-15T02:00:00.000Z"), "04");
});

check("Step sendet exakt einen retryfreien und nicht umgeleiteten POST", () => {
  assert.ok(triggerStep);
  assert.equal((triggerStep.match(/^\s*curl\b/gm) || []).length, 1);
  assert.match(triggerStep, /--request POST/u);
  assert.match(triggerStep, /x-kd-entdecken-refresh: scheduled-24h-v1/u);
  assert.doesNotMatch(triggerStep, /--retry|--location|\b(for|while|until)\b/u);
  assert.match(triggerStep, /--connect-timeout 10/u);
  assert.match(triggerStep, /--max-time 150/u);
  assert.match(workflow, /timeout-minutes: 3/u);
});

check("Workflow-Shell und eingebetteter Parser sind syntaktisch gueltig", () => {
  assert.ok(triggerShell && responseParser);
  assert.equal(spawnSync("bash", ["-n"], { input: triggerShell }).status, 0);
  assert.equal(spawnSync(process.execPath, ["--check", "-"], { input: responseParser }).status, 0);
});

check("Parser akzeptiert nur providerfreie Refresh-/Haltezustaende", () => {
  const oefiSourceId = "chart:oefi-weekend-at";
  const netflixSourceId = "chart:netflix-weekly-at";
  const sourceIds = [
    oefiSourceId, netflixSourceId, "chart:flixpatrol-prime-at",
    "chart:flixpatrol-disney-at", "chart:flixpatrol-apple-tv-at",
  ];
  const poolItems = [
    ...Array.from({ length: 15 }, (_, id) => ({
      id: `oefi-${id}`, sourceId: oefiSourceId, mediaType: "film",
      availability: { market: "cinema", service: null },
    })),
    ...[
      [netflixSourceId, "Netflix", 10],
      [sourceIds[2], "Prime Video", 10],
      [sourceIds[3], "Disney+", 10],
      [sourceIds[4], "Apple TV", 5],
    ].flatMap(([sourceId, service, count]) => Array.from({ length: count }, (_, id) => ({
      id: `${service}-${id}`, sourceId, mediaType: "film",
      availability: { market: "streaming", service },
    }))),
  ];
  const common = {
    ok: true, status: "fresh", responseMode: "structured",
    providerRequests: 0, searchRequests: 0, sourceRequests: 0,
    publicSourceRequests: 0, flixpatrolRequests: 0, flixpatrolChartRequests: 0, flixpatrolTitleRequests: 0,
    wikidataRequests: 0, writes: 0,
  };
  assert.doesNotMatch(triggerStep, /Joyn|chart:joyn-at/iu);
  const refreshed = runResponseParser(JSON.stringify({
    ...common, sourceRequests: 32, publicSourceRequests: 2, flixpatrolRequests: 30,
    flixpatrolChartRequests: 5, flixpatrolTitleRequests: 25, writes: 1,
    feed: { format: 8, sourceIds, items: poolItems },
    feedReadback: {
      itemCount: 50, sourceCount: 5, sourceIds,
      rightsStatus: "owner_private", providerRequests: 0,
    },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  }));
  const notDue = runResponseParser(JSON.stringify({
    ...common, feed: { format: 8, sourceIds, items: poolItems },
    refresh: { requested: true, mode: "scheduled", status: "not_due", attemptCount: 0, maxAttempts: 1 },
  }));
  const failed = runResponseParser(JSON.stringify({
    ...common, status: "stale", responseMode: "degraded", sourceRequests: 1, publicSourceRequests: 1,
    refresh: { requested: true, mode: "scheduled", status: "failed", attemptCount: 1, maxAttempts: 1 },
  }));
  const format9SourceIds = [oefiSourceId, "chart:flixpatrol-netflix-at", ...sourceIds.slice(2)];
  const format9Items = poolItems.map((item) => ({
    ...item,
    sourceId: item.sourceId === netflixSourceId ? format9SourceIds[1] : item.sourceId,
    availabilityConfirmed: false,
  }));
  const format9Common = {
    ...common,
    flixpatrolGenreRequests: 0,
    flixpatrolKeywordRequests: 0,
  };
  const format9Refreshed = runResponseParser(JSON.stringify({
    ...format9Common,
    sourceRequests: 14,
    publicSourceRequests: 1,
    flixpatrolRequests: 13,
    flixpatrolChartRequests: 7,
    flixpatrolTitleRequests: 4,
    flixpatrolGenreRequests: 1,
    flixpatrolKeywordRequests: 1,
    writes: 1,
    feed: { format: 9, sourceIds: format9SourceIds, items: format9Items },
    feedReadback: {
      itemCount: 50, sourceCount: 5, sourceIds: format9SourceIds,
      rightsStatus: "owner_private", providerRequests: 0,
    },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  }));
  const format9NotDue = runResponseParser(JSON.stringify({
    ...format9Common,
    feed: { format: 9, sourceIds: format9SourceIds, items: format9Items },
    refresh: { requested: true, mode: "scheduled", status: "not_due", attemptCount: 0, maxAttempts: 1 },
  }));
  assert.deepEqual([refreshed.status, refreshed.stdout], [0, "refreshed"]);
  assert.deepEqual([notDue.status, notDue.stdout], [0, "not_due"]);
  assert.deepEqual([format9Refreshed.status, format9Refreshed.stdout], [0, "refreshed"]);
  assert.deepEqual([format9NotDue.status, format9NotDue.stdout], [0, "not_due"]);
  assert.deepEqual([failed.status, failed.stdout], [0, "failed"]);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...common, providerRequests: 1,
    refresh: { requested: true, mode: "scheduled", status: "not_due", attemptCount: 0, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...common, wikidataRequests: 25,
    refresh: { requested: true, mode: "scheduled", status: "not_due", attemptCount: 0, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...format9Common, sourceRequests: 15, publicSourceRequests: 1, flixpatrolRequests: 14,
    flixpatrolChartRequests: 7, flixpatrolTitleRequests: 5,
    flixpatrolGenreRequests: 1, flixpatrolKeywordRequests: 1, writes: 1,
    feed: { format: 9, sourceIds: format9SourceIds, items: format9Items },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...format9Common, sourceRequests: 13, publicSourceRequests: 1, flixpatrolRequests: 12,
    flixpatrolChartRequests: 7, flixpatrolTitleRequests: 4,
    flixpatrolGenreRequests: 1, flixpatrolKeywordRequests: 1, writes: 1,
    feed: { format: 9, sourceIds: format9SourceIds, items: format9Items },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...common, sourceRequests: 33, publicSourceRequests: 2, flixpatrolRequests: 31,
    flixpatrolChartRequests: 6, flixpatrolTitleRequests: 25, writes: 1,
    feed: { format: 8, sourceIds, items: poolItems },
    feedReadback: {
      itemCount: 50, sourceCount: 5, sourceIds,
      rightsStatus: "owner_private", providerRequests: 0,
    },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...common, sourceRequests: 2, publicSourceRequests: 2, writes: 1,
    feed: { format: 8, sourceIds, items: poolItems.slice(0, 49) },
    feedReadback: {
      itemCount: 50, sourceCount: 5, sourceIds,
      rightsStatus: "owner_private", providerRequests: 0,
    },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser(JSON.stringify({
    ...common, sourceRequests: 2, publicSourceRequests: 2, writes: 1,
    feed: {
      format: 8, sourceIds,
      items: poolItems.map((item, index) => (
        index === 15 ? { ...item, availability: { market: "streaming", service: "Prime Video" } } : item
      )),
    },
    feedReadback: {
      itemCount: 50, sourceCount: 5, sourceIds,
      rightsStatus: "owner_private", providerRequests: 0,
    },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  })).status, 0);
  const joynSourceId = "chart:joyn-at";
  assert.notEqual(runResponseParser(JSON.stringify({
    ...common, sourceRequests: 2, publicSourceRequests: 2, writes: 1,
    feed: {
      format: 6, sourceIds: [joynSourceId, oefiSourceId],
      items: poolItems.map((item) => (
        item.sourceId === netflixSourceId ? { ...item, sourceId: joynSourceId } : item
      )),
    },
    feedReadback: {
      itemCount: 25, sourceCount: 2, sourceIds: [joynSourceId, oefiSourceId],
      rightsStatus: "owner_private", providerRequests: 0,
    },
    refresh: { requested: true, mode: "scheduled", status: "refreshed", attemptCount: 1, maxAttempts: 1 },
  })).status, 0);
  assert.notEqual(runResponseParser("<!doctype html><title>Login</title>").status, 0);
});

check("Trigger trennt den gespeicherten Fehler vom unbestätigten Ausgang", () => {
  assert.match(triggerShell, /failed\|readback_pending\) finish_uncertain "\$outcome"/);
  assert.match(triggerShell, /producer_failure\)[\s\S]*?::error::Entdecken[\s\S]*?return 1/);
  assert.match(triggerShell, /monitor_failure\)[\s\S]*?::warning::Entdecken/);
  assert.match(triggerShell, /Ausgang blieb nach zwei reinen Leseprüfungen unbestätigt[\s\S]*?return 1/);
  assert.match(triggerShell, /not_due\) echo "Entdecken: vollstaendiger Fuenf-Bereiche-Stand/u);
  for (const status of ["outside_window", "in_progress", "held"]) {
    const branch = triggerShell.match(new RegExp(`${status}\\)[\\s\\S]*?;;`))?.[0] || "";
    assert.match(branch, /::error::Entdecken/u);
    assert.match(branch, /exit 1/u);
  }
});

// A committed save followed by a lost/readback-timeout response may recover
// only from a new public claim and the same verified persisted generation.
const startedAt = "2026-12-11T02:00:00Z";
const day = "2026-12-11";
const sourceIds = ["oefi", "netflix", "prime", "disney", "apple"];
const readyRow = {
  status: "ready", last_error_code: null, refreshed_on: day, valid_until: day,
  last_attempt_on: day, last_public_attempt_at: "2026-12-11T02:00:09Z",
  last_success_at: "2026-12-11T02:00:40Z", fence_token: 116, ready_fence_token: 116,
};
const verified = {
  ok: true, status: "verified", fenceToken: 116,
  feed: { format: 9, refreshedOn: day, validUntil: day, sourceIds },
  provenance: { itemCount: 50, sourceCount: 5, rightsStatus: "owner_private", sourceIds },
};
async function reconcile(row, options = {}) {
  const paths = [];
  let retries = 0;
  const status = await reconcileEntdeckenAttempt({
    outcome: "response_lost", startedAt, ...options,
    async wait() { retries += 1; },
    async request(path) {
      paths.push(path);
      if (path.includes("/rpc/")) {
        assert.equal(path, "/rest/v1/rpc/kd_entdecken_public_feed_readback?p_fence_token=116");
        if (options.firstReadbackLost && retries === 0) throw new Error("lost readback");
        return { ok: true, data: options.proof ?? verified };
      }
      assert.match(path, /^\/rest\/v1\/kd_entdecken_daily_feed\?/);
      assert.ok(!path.includes("payload"));
      return { ok: true, data: [row] };
    },
  });
  return { status, paths, retries };
}
const recovered = await reconcile(readyRow, { outcome: "failed", failureReason: "storage_error", firstReadbackLost: true });
const uncertain = await reconcile(readyRow, { proof: { ...verified, fenceToken: 117 } });
const previous = await reconcile({ ...readyRow, last_public_attempt_at: "2026-12-11T01:58:00Z" });
const durableError = await reconcile({ ...readyRow, status: "error", last_error_code: "source_error" }, { outcome: "failed" });
const lateError = await reconcile({ ...readyRow, status: "error", last_error_code: "source_error",
  last_failure_at: "2026-12-11T17:22:43Z" }, { outcome: "failed" });
const realSourceError = await reconcile(readyRow, { outcome: "failed", failureReason: "source_error" });
const expectedFeedMismatch = await reconcile(readyRow, { outcome: "readback_pending", expectedFeed: { format: 8 } });
check("Verlorener Readback wiederholt nur die Lesebestätigung und verlangt denselben Fence", () => {
  assert.equal(recovered.status, "confirmed_saved");
  assert.equal(recovered.retries, 1);
  assert.equal(recovered.paths.length, 4);
  assert.equal(uncertain.status, "unverified");
  assert.equal(expectedFeedMismatch.status, "unverified");
  assert.equal(previous.status, "unverified");
  assert.equal(previous.paths.length, 2);
  assert.equal(realSourceError.status, "unverified");
  assert.equal(durableError.status, "monitor_failure");
  assert.equal(durableError.paths.length, 1);
  assert.equal(lateError.status, "producer_failure");
});

check("Ein verlorener HTTP-Response startet keinen zweiten Producer-POST", () => {
  const dir = mkdtempSync(join(tmpdir(), "kd-entdecken-trigger-shell-"));
  const marker = join(dir, "post-count");
  try {
    writeFileSync(join(dir, "curl"), '#!/bin/bash\nprintf "post\\n" >> "$POST_MARKER"\nexit 28\n', { mode: 0o700 });
    writeFileSync(join(dir, "node"), '#!/bin/bash\n[[ "$1" = tools/entdecken-ops-state.mjs && "$2" = response_lost ]] || exit 99\nprintf "%s" "$RECONCILIATION"\n', { mode: 0o700 });
    for (const [result, exitCode] of [["confirmed_saved", 0], ["monitor_failure", 0], ["producer_failure", 1], ["unverified", 1]]) {
      writeFileSync(marker, "");
      const run = spawnSync("bash", ["-s"], {
        input: triggerShell, encoding: "utf8",
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, POST_MARKER: marker,
          GITHUB_STEP_SUMMARY: join(dir, "summary"), RECONCILIATION: result,
          SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "synthetic-key" },
      });
      assert.equal(run.status, exitCode, result);
      assert.equal(readFileSync(marker, "utf8"), "post\n");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

check("Keep-alive nutzt nur den belegten Auth-Health-Vertrag", () => {
  assert.match(keepalive, /\/auth\/v1\/health/u);
  assert.match(keepalive, /keys !== "description,name,version"/u);
  assert.match(keepalive, /http_status" != "200"/u);
  assert.match(keepalive, /content_type" != application\/json/u);
  assert.doesNotMatch(keepalive, /kd_store|kd_catalog|--request\s+(?:POST|PUT|PATCH|DELETE)/u);
  assert.equal((keepalive.match(/\bcurl\b/g) || []).length, 1);
});

check("Additive Claim-Ersetzung nutzt den Wiener Kalendertag und einen Versuch", () => {
  const claim = viennaDayClaimMigration.match(
    /create or replace function public\.kd_entdecken_weekly_refresh_claim[\s\S]*?\n\$\$;/u,
  )?.[0] || "";
  assert.ok(claim);
  assert.match(viennaDayClaimMigration, /^begin;$/mu);
  assert.match(viennaDayClaimMigration, /^commit;$/mu);
  assert.equal((viennaDayClaimCode.match(/create or replace function/gu) || []).length, 1);
  assert.doesNotMatch(viennaDayClaimCode, /create table|alter table|drop table|cron\.|http_post|net\.http/iu);
  assert.match(claim, /for update/iu);
  assert.match(claim, /Europe\/Vienna/u);
  assert.match(claim, /v_last_attempt_day := coalesce\([\s\S]*at time zone 'Europe\/Vienna'/u);
  assert.match(claim, /v_due := v_last_attempt_day is null or v_last_attempt_day < v_today/u);
  assert.match(claim, /::date|date_trunc\('day'/u);
  assert.doesNotMatch(claim, /v_utc|extract\(hour|outside_window/u);
  assert.doesNotMatch(claim, /interval '24 hours'|interval '144 hours'|v_anchor \+/u);
  assert.match(claim, /p_source = 'owner' and not coalesce\(v_owner_override,false\)/u);
  assert.match(claim, /lease_expires_at = v_now \+ interval '180 seconds'/u);
  assert.match(claim, /v_feed\.status = 'ready'[\s\S]*last_success_at[\s\S]*then 'not_due'/u);
  assert.match(claim, /v_feed\.status = 'error' then 'failed'/u);
  assert.match(claim, /'maxAttempts',1/u);
  assert.match(claim, /last_success_at/u);
  assert.match(claim, /last_public_attempt_at/u);
  assert.match(claim, /not provider_enabled and not commercial_enabled/u);
  assert.doesNotMatch(claim, /cooldown|failed_retry|abandoned_retry|attempt_count \+ 1/u);
  assert.match(viennaDayClaimMigration, /revoke all on function[\s\S]*from public, anon, authenticated/u);
  assert.match(viennaDayClaimMigration, /grant execute on function public\.kd_entdecken_weekly_refresh_claim\(text\)[\s\S]*to service_role/u);
  assert.doesNotMatch(viennaDayClaimMigration, /radar_scheduler_interval_hours|kd_radar_|scheduled-144h-v1/u);
  const viennaDayClaimLogLines = migrationReadme.split("\n").filter((line) => (
    line.includes("20260905180000_entdecken_vienna_day_claim.sql")
  ));
  assert.equal(viennaDayClaimLogLines.length, 1);
  const [viennaDayClaimLog] = viennaDayClaimLogLines;
  assert.match(viennaDayClaimLog, /`bscjgwcntapobyxsiyce` \| 2026-09-06 \| Codex über verknüpfte Management-API/u);
  assert.match(viennaDayClaimLog, /erfolgreich exakt einmal atomar angewandt und rückgelesen/u);
  assert.match(viennaDayClaimLog, /Ledgerzeile eindeutig/u);
  assert.match(viennaDayClaimLog, /Wiener Kalendertag ohne rollierende 24h-\/48h-Logik/u);
  assert.match(viennaDayClaimLog, /ausschließlich für `service_role`/u);
  assert.doesNotMatch(viennaDayClaimLog, /Source-only|nicht angewandt|offen/iu);

  const previousRun = new Date("2026-09-04T02:00:10.000Z");
  const nextCron = new Date("2026-09-05T02:00:01.000Z");
  const viennaDay = (instant) => new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vienna", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(instant);
  assert.equal(nextCron >= new Date(previousRun.getTime() + 86_400_000), false);
  assert.notEqual(viennaDay(previousRun), viennaDay(nextCron));
});

check("Format 5, owner_private Quelle und Cache sind DB-seitig fail-closed", () => {
  assert.match(migration, /'chart:joyn-at', 'joyn.at'/u);
  assert.match(migration, /'owner_private'/u);
  assert.match(migration, /provider_enabled = false/u);
  assert.match(migration, /commercial_enabled = false/u);
  assert.match(migration, /jsonb_array_length\(p_payload->'items'\) is distinct from 50/u);
  for (const field of [
    "title", "sourceItemId", "mediaType", "genres", "licenseTypes",
    "sourcePosition", "listDate", "sourceUrl", "fetchedAt",
  ]) assert.match(migration, new RegExp(`'${field}'`));
  assert.match(migration, /create table public\.kd_entdecken_wikidata_cache/u);
  assert.match(migration, /'resolved','not_found','ambiguous_blocked','incomplete_blocked'/u);
  assert.match(migration, /force row level security/u);
  assert.match(migration, /create function public\.kd_entdecken_public_feed_readback/u);
});

check("Historische Format-6-Migration bleibt als additiver 50er-Marktmix belegt", () => {
  assert.match(mixedPoolMigration, /^begin;$/mu);
  assert.match(mixedPoolMigration, /^commit;$/mu);
  assert.match(mixedPoolMigration, /rename to kd_entdecken_public_payload_valid_v5/u);
  assert.match(mixedPoolMigration, /create function public\.kd_entdecken_public_payload_valid_v6/u);
  assert.match(mixedPoolMigration, /when '6' then public\.kd_entdecken_public_payload_valid_v6/u);
  assert.match(mixedPoolMigration, /when '5' then public\.kd_entdecken_public_payload_valid_v5/u);
  assert.match(mixedPoolMigration, /jsonb_array_length\(p_payload->'items'\) is distinct from 50/u);
  assert.match(mixedPoolMigration, /v_cinema is distinct from 15/u);
  assert.match(mixedPoolMigration, /v_streaming_film is distinct from 18/u);
  assert.match(mixedPoolMigration, /v_streaming_series is distinct from 17/u);
  assert.match(mixedPoolMigration, /'chart:joyn-at','chart:oefi-weekend-at'/u);
  assert.match(mixedPoolMigration, /p_source = 'owner' and not coalesce\(v_owner_override,false\)/u);
  assert.match(mixedPoolMigration, /p_source = 'scheduled' and not v_due/u);
  assert.match(mixedPoolMigration, /not provider_enabled and not commercial_enabled/u);
  assert.doesNotMatch(mixedPoolMigration, /cron\.schedule|radar-websearch-task|ANTHROPIC_API_KEY/u);
});

check("Verbotene und nie installierte Forward-Migrationen bleiben aus dem Kandidaten entfernt", () => {
  assert.equal(existsSync(forbiddenDiversePoolMigration), false);
  assert.equal(existsSync("supabase/migrations/20260902130000_private_account_size_report.sql"), false);
  assert.equal(existsSync("supabase/migrations/20260904140000_entdecken_daily_refresh_interval.sql"), false);
  assert.doesNotMatch(migrationReadme, /20260902130000|20260904140000/u);
});

check("Fehlerpfad behaelt Payload und verbrauchten Versuch ohne Retry", () => {
  const failFunction = migration.match(/create or replace function public\.kd_entdecken_daily_fail[\s\S]*?\n\$\$;/u)?.[0] || "";
  assert.match(failFunction, /status = 'error'/u);
  assert.match(failFunction, /last_failure_at = clock_timestamp\(\)/u);
  assert.doesNotMatch(failFunction, /payload\s*=|last_public_attempt_at\s*=\s*null/u);
});

check("Secrets bleiben Headerwerte und Antworten werden nie ausgegeben", () => {
  assert.match(triggerStep, /SUPABASE_URL:\s*\$\{\{ vars\.SUPABASE_URL \}\}/u);
  assert.match(triggerStep, /SUPABASE_SERVICE_ROLE_KEY:\s*\$\{\{ secrets\.SUPABASE_SERVICE_ROLE_KEY \}\}/u);
  assert.match(triggerStep, /Authorization: Bearer \$\{SUPABASE_SERVICE_ROLE_KEY\}/u);
  assert.doesNotMatch(triggerStep, /ANTHROPIC|cat\s+"?\$response_file|console\.log\(body|JSON\.stringify\(body/u);
});

check("Doku trennt lokale Vorbereitung von Default-Branch-Aktivierung", () => {
  assert.match(hostingDoc, /erst nach Aufnahme in den GitHub-Default-Branch/u);
  assert.match(hostingDoc, /Feature-Branch[^.]*keinen Zeitplan automatisch/u);
  assert.match(hostingDoc, /[Pp]roviderfrei/u);
});

console.log(`\n${checks}/${checks} Entdecken-Tages-Triggerchecks bestanden.`);
