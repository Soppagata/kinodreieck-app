import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const viennaDate = (now) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Vienna", year: "numeric", month: "2-digit", day: "2-digit",
}).format(now);

// The daily monitor's existing slot is the end of the producer grace period.
export const afterProducerGrace = (now) => now.getUTCHours() * 60 + now.getUTCMinutes() >= 5 * 60 + 23;

export const ENTDECKEN_STATE_PATH = "/rest/v1/kd_entdecken_daily_feed?select="
  + "status,refreshed_on,valid_until,last_attempt_on,last_error_code,last_public_attempt_at,"
  + "last_success_at,last_failure_at,lease_expires_at,fence_token,ready_fence_token&singleton=eq.true&limit=1";

export async function readEntdeckenState(request, path = ENTDECKEN_STATE_PATH) {
  const { ok, data } = await request(path);
  return ok && Array.isArray(data) && data.length === 1 ? data[0] : null;
}

const positiveFence = (value) => Number.isSafeInteger(value) && value > 0;
const PERSISTED_ERRORS = new Set(["source_error", "invalid_response", "storage_error", "source_registry_unavailable"]);

export async function reconcileEntdeckenAttempt({ request, outcome, failureReason, startedAt, expectedFeed, wait = delay }) {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "unverified";
  const day = viennaDate(new Date(start));
  const canVerifyCommit = ["response_lost", "readback_pending"].includes(outcome)
    || (outcome === "failed" && failureReason === "storage_error");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt === 1) await wait(1_000);
    try {
      const row = await readEntdeckenState(request);
      const claimedAt = Date.parse(row?.last_public_attempt_at);
      if (row?.last_attempt_on !== day || !(claimedAt >= start) || !positiveFence(row.fence_token)) continue;
      if (row.status === "error" && PERSISTED_ERRORS.has(row.last_error_code)
          && ["failed", "response_lost"].includes(outcome)) {
        return afterProducerGrace(new Date(row.last_failure_at ?? startedAt)) ? "producer_failure" : "monitor_failure";
      }
      if (!canVerifyCommit || row.status !== "ready" || row.last_error_code !== null
          || row.fence_token !== row.ready_fence_token || row.refreshed_on !== day || row.valid_until !== day
          || !(Date.parse(row.last_success_at) >= claimedAt)) continue;
      const { ok, data } = await request(`/rest/v1/rpc/kd_entdecken_public_feed_readback?p_fence_token=${row.fence_token}`);
      const proof = data?.provenance;
      if (ok && data?.ok === true && data.status === "verified" && data.fenceToken === row.fence_token
          && (outcome !== "readback_pending" || isDeepStrictEqual(data.feed, expectedFeed))
          && [8, 9].includes(data.feed?.format) && data.feed.validUntil === day && data.feed.refreshedOn === day
          && proof?.itemCount === 50 && proof.sourceCount === 5 && proof.rightsStatus === "owner_private"
          && Array.isArray(proof.sourceIds) && proof.sourceIds.length === 5
          && Array.isArray(data.feed.sourceIds) && data.feed.sourceIds.length === 5
          && new Set(proof.sourceIds).size === 5 && proof.sourceIds.every((id) => data.feed.sourceIds.includes(id))) {
        return "confirmed_saved";
      }
    } catch { /* Up to two read-only observations, then preserve the unresolved error. */ }
  }
  return "unverified";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [outcome, startedAt, responseFile] = process.argv.slice(2);
  let body;
  try { body = JSON.parse(readFileSync(responseFile, "utf8")); }
  catch { /* A missing response has no reported cause. */ }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const base = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  if (!base || !key) process.stdout.write("unverified");
  else process.stdout.write(await reconcileEntdeckenAttempt({
    outcome, startedAt, failureReason: body?.failureReason, expectedFeed: body?.feed,
    async request(path) {
      const response = await fetch(`${base}${path}`, {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(4_000),
        headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
      });
      return { ok: response.ok, data: await response.json() };
    },
  }));
}
