import { streamingTitelKennung, streamingStatus } from "./streamingProjection.js";
import { createPersonRadarTargetId } from "./personRadarCatalog.js";
/* Reine UI-Projektionen für Entdecken (Phase 3).
   ---------------------------------------------------------------
   - Suchaktionen bleiben typisiert und benutzen getrennte Verträge
   - Empfehlungen lesen Profil/Mediathek nur und schreiben nie zurück
   - der lokale Ereignisbeleg entsteht ausschließlich aus Fixtures
   - kein Netzwerk, kein Provider, keine KI und keine Routine */

import {
  createSearchActionDraft,
  isStableContractId,
} from "./radarContracts.js";
import {
  applyLocalEvidenceDecision,
  createEmptyLocalEventLedger,
  stageLocalEventCandidate,
} from "./localEventRadar.js";
import { rankRecommendations } from "./recommendationRanking.js";
import { profileCompatibleGenres } from "./profileGenreVocabulary.js";
import {
  externeTitelKennungen,
  externesReferenzjahr,
  normalisiereExterneWerkart,
  normalisiereExternenTitel,
} from "./externalTitleIdentity.js";
import {
  currentCinemaDiscoveryCandidates,
  fillPopularWithCinema,
  projectTransientDescriptions,
  reconcileCinemaDiscoveryCandidates,
  serviceAllowedDiscoveryEntry,
} from "./entdeckenProjection.js";
import entdeckenFactsSnapshot from "../data/entdeckenFactsSnapshot.json" with { type: "json" };
import {
  projectEntdeckenFacts,
  validateEntdeckenFactsSnapshot,
} from "./entdeckenFacts.js";
import {
  discoveryExternalIdsFromCatalog,
  FLIXPATROL_DISCOVERY_FEED_FORMAT,
  FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT,
  matchWebDiscoveryFeed,
  MIXED_DISCOVERY_FEED_FORMAT,
  normalizeDiscoveryExternalIds,
  normalizeDiscoveryMediaType,
  normalizeDiscoveryTitle,
  PUBLIC_DISCOVERY_FEED_FORMAT,
  VERSIONED_DISCOVERY_FEED_FORMAT,
  validateWebDiscoveryFeed,
} from "./webDiscoveryFeed.js";

const SERIEN_TYPEN = new Set(["serie", "series", "tv", "tv_series"]);
const PROFIL_ATTRIBUT_ARTEN = new Set([
  "genre", "tag", "thema", "erzaehlweise", "inszenierung", "tempo", "ton",
  "haltung", "regie", "epoche", "land", "kritikpunkt", "achse", "name", "person", "franchise",
]);
export const ENTDECKEN_PERSONAL_LIMIT = 6;
export const ENTDECKEN_TOP_POOL = 20;
export const ENTDECKEN_VISIBLE_LIMIT = 7;
export const ENTDECKEN_POPULAR_LIMIT = 6;

const EMPTY_CATALOG_SNAPSHOT = Object.freeze({ titel: Object.freeze([]) });
const preparedCatalogSnapshots = new WeakMap();

function text(value) { return String(value == null ? "" : value).trim(); }
function normalized(value) { return text(value).toLocaleLowerCase("de-AT"); }
function list(value) { return Array.isArray(value) ? value : []; }
function uniqueText(values) {
  const found = new Map();
  for (const value of values) {
    if (typeof value !== "string" && typeof value !== "number") continue;
    const clean = text(value);
    if (clean.length > 80) continue;
    const key = normalized(clean);
    if (clean && !found.has(key)) found.set(key, clean);
  }
  return [...found.values()];
}
function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}
function stablePrefixedId(prefix, value) {
  const suffix = text(value);
  if (!suffix) return null;
  const id = `${prefix}:${suffix}`;
  return isStableContractId(id) ? id : null;
}

function selectedServiceSet(selectedServices) {
  return new Set(list(selectedServices).map(normalized).filter(Boolean));
}
function matchingServices(candidate, services) {
  return list(candidate?.services).filter((service) => services.has(normalized(service)));
}
function statusIsSeen(value) {
  if (typeof value === "string") return value === "gesehen";
  return !!value && typeof value === "object" && value.status === "gesehen";
}
function hasCompleteRating(item) {
  const axes = item?.bewertung ?? item?.axes;
  if (!axes || typeof axes !== "object") return false;
  return [axes.wie, axes.was, axes.warum]
    .every((value) => Number.isInteger(value) && value >= 0 && value <= 5);
}
function seenTargetIds(master, entdeckenStatus) {
  const ids = [];
  for (const item of list(master)) {
    const watchmodeId = positiveInteger(item?.watchmode_id);
    if (watchmodeId != null && (hasCompleteRating(item) || item?.gesehen === true || item?.status === "gesehen")) {
      ids.push(`watchmode:${watchmodeId}`);
    }
  }
  for (const [watchmodeId, status] of Object.entries(entdeckenStatus || {})) {
    const parsed = positiveInteger(watchmodeId);
    if (parsed != null && statusIsSeen(status)) ids.push(`watchmode:${parsed}`);
  }
  return uniqueText(ids);
}

function discoveryRecordIdsWithExcludedStrongId(webDiscoveryFeed, excludedTargetIds) {
  const checked = validateWebDiscoveryFeed(webDiscoveryFeed);
  if (!checked.ok) return new Set();
  const watchmodeIds = new Set([...excludedTargetIds]
    .filter((targetId) => targetId.startsWith("watchmode:"))
    .map((targetId) => targetId.slice("watchmode:".length)));
  if ([PUBLIC_DISCOVERY_FEED_FORMAT, MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
    .includes(checked.value.format)) return new Set();
  return new Set(checked.value.items
    .filter((record) => watchmodeIds.has(record.externalIds?.watchmode))
    .map((record) => record.recordId));
}

function structuredCatalogAttributes(entry) {
  const genres = [...list(entry?.genres), ...list(entry?.genre)];
  const tags = [...list(entry?.tags)];
  let franchiseId = text(entry?.franchise_id || entry?.franchiseId) || null;
  for (const raw of list(entry?.relevanz_signale)) {
    const core = text(raw).replace(/\([^)]*\)\s*$/, "");
    const splitAt = core.indexOf(":");
    if (splitAt < 1) continue;
    const kind = normalized(core.slice(0, splitAt));
    const value = text(core.slice(splitAt + 1));
    if (!value || !PROFIL_ATTRIBUT_ARTEN.has(kind)) continue;
    if (kind === "genre") genres.push(value);
    else if (kind === "franchise") franchiseId = value;
    else tags.push(value);
  }
  return { genres: uniqueText(genres), tags: uniqueText(tags), franchiseId };
}

export function radarTargetTypeForCatalogType(value) {
  return SERIEN_TYPEN.has(text(value).toLocaleLowerCase("de-AT")) ? "series" : "work";
}

/* Eine starke Watchmode-ID gewinnt. Ein bereits stabiler interner Katalogschlüssel
   ist der lokale Fallback; aus Titel/Jahr wird bewusst keine Identität geraten. */
export function createCatalogRadarTarget({
  watchmodeId = null, catalogId = null, catalogPrefix = "catalog", title, type,
} = {}) {
  const targetId = positiveInteger(watchmodeId) != null
    ? stablePrefixedId("watchmode", positiveInteger(watchmodeId))
    : stablePrefixedId(catalogPrefix, catalogId);
  const normalizedTitle = text(title);
  if (!targetId || !normalizedTitle) return null;
  return Object.freeze({
    targetId,
    targetType: radarTargetTypeForCatalogType(type),
    targetStatus: "active",
    title: normalizedTitle,
    canonical: true,
  });
}

export function createCatalogSearchActions(input = {}) {
  const target = createCatalogRadarTarget(input);
  if (!target) return Object.freeze({ target: null, radar: null });
  const radarDraft = createSearchActionDraft({ intent: "radar", target });
  return Object.freeze({
    target,
    radar: radarDraft.ok ? Object.freeze({ ...radarDraft.action, target }) : null,
  });
}

export function localRecommendationCandidates(streamingEntdecken, {
  streamingKnown = null, selectedServices = [], entdeckenStatus = {},
  includeSeenForMatching = false,
} = {}) {
  const region = streamingEntdecken?.region || streamingKnown?.region;
  if (region !== "AT") return Object.freeze([]);
  const sourceId = "local:streaming-catalog-at";
  const services = selectedServiceSet(selectedServices);
  const rows = new Map();
  for (const entry of [...list(streamingEntdecken?.titel), ...list(streamingKnown?.titel)]) {
    const id = streamingTitelKennung(entry);
    if (id == null || (positiveInteger(entry?.watchmode_id) === null && !/^motn:[1-9][0-9]*$/.test(id))) continue;
    rows.set(id, { ...(rows.get(id) || {}), ...entry });
  }
  return Object.freeze([...rows.values()]
    .map((entry) => {
      const watchmodeId = positiveInteger(entry?.watchmode_id);
      const id = streamingTitelKennung(entry);
      if (id == null || !text(entry?.titel)) return null;
      if (!includeSeenForMatching && statusIsSeen(streamingStatus(entdeckenStatus,entry))) return null;
      const availableServices = list(entry.dienste);
      if (!availableServices.length) return null;
      if (services.size && !matchingServices({ services: availableServices }, services).length) return null;
      const attributes = structuredCatalogAttributes(entry);
      return Object.freeze({
        targetId: watchmodeId == null ? id : `watchmode:${watchmodeId}`,
        watchmodeId,
        title: text(entry.titel),
        matchStatus: "matched",
        region: "AT",
        availabilityConfirmed: true,
        eligible: true,
        genres: Object.freeze(attributes.genres),
        tags: Object.freeze(attributes.tags),
        franchiseId: attributes.franchiseId,
        freshnessAt: entry.available_from || streamingEntdecken?.stand || streamingKnown?.stand || null,
        sourceId,
        sourceRank: Number.isInteger(entry.rang) ? entry.rang : null,
        services: Object.freeze([...availableServices]),
        year: Number.isInteger(entry.jahr) ? entry.jahr : null,
        type: entry.typ || null,
        originalTitle: text(entry.originaltitel || entry.original_title) || null,
        description: text(entry.beschreibung ?? entry.description) || null,
        title_facts: entry.title_facts ?? null,
        titleFacts: entry.titleFacts ?? null,
        descriptionEvidence: entry.descriptionEvidence ?? null,
        chartEvidence: Object.freeze([...list(entry.chartEvidence)]),
        keywords: Object.freeze([...list(entry.keywords)]),
        externalIds: discoveryExternalIdsFromCatalog(entry),
        seenStatus: streamingStatus(entdeckenStatus,entry) ?? null,
      });
    })
    .filter(Boolean));
}

function addIndexValue(index, key, value) {
  if (!key) return;
  const current = index.get(key);
  if (current) current.push(value);
  else index.set(key, [value]);
}

function webIdentityKeys(candidate) {
  const mediaType = normalizeDiscoveryMediaType(candidate?.type);
  const releaseYear = Number(candidate?.year);
  const titles = [candidate?.title, candidate?.originalTitle]
    .map(normalizeDiscoveryTitle).filter(Boolean);
  return mediaType && Number.isInteger(releaseYear)
    ? [...new Set(titles)].map((title) => `${title}|${releaseYear}|${mediaType}`)
    : [];
}

function webMatcherCandidateEligible(candidate) {
  const releaseYear = candidate?.year;
  return !!text(candidate?.targetId) && !!normalizeDiscoveryMediaType(candidate?.type)
    && Number.isInteger(releaseYear) && releaseYear >= 1888
    && releaseYear <= new Date().getUTCFullYear() + 10;
}

function descriptionComparableIdentity(entry) {
  const external = entry?.externalIds || {};
  const projected = {
    ...entry,
    watchmode_id: entry?.watchmode_id ?? entry?.watchmodeId ?? external.watchmode,
    imdb_id: entry?.imdb_id ?? entry?.imdbId ?? external.imdb,
    tmdb_id: entry?.tmdb_id ?? entry?.tmdbId ?? external.tmdb,
    flixpatrol_id: entry?.flixpatrol_id ?? entry?.flixpatrolId ?? external.flixpatrol,
  };
  const target = text(entry?.targetId).match(/^(watchmode|imdb|tmdb|flixpatrol):(.+)$/u);
  if (target && projected[`${target[1]}_id`] == null) projected[`${target[1]}_id`] = target[2];
  return projected;
}

function descriptionIdentityKeys(entry) {
  const comparable = descriptionComparableIdentity(entry);
  const mediaType = normalisiereExterneWerkart(comparable);
  const releaseYear = externesReferenzjahr(comparable);
  const titles = [comparable?.titel, comparable?.title, comparable?.originaltitel, comparable?.originalTitle]
    .map(normalisiereExternenTitel).filter(Boolean);
  return mediaType && releaseYear != null
    ? [...new Set(titles)].map((title) => `${title}|${releaseYear}|${mediaType}`)
    : [];
}

function projectPreparedCandidate(entry, region, sourceId, fallbackFreshness) {
  const watchmodeId = positiveInteger(entry?.watchmode_id);
  const id = streamingTitelKennung(entry);
  if (id == null || !text(entry?.titel)) return null;
  const availableServices = list(entry.dienste);
  if (!availableServices.length) return null;
  const attributes = structuredCatalogAttributes(entry);
  return Object.freeze({
    targetId: watchmodeId == null ? id : `watchmode:${watchmodeId}`,
    watchmodeId,
    title: text(entry.titel),
    matchStatus: "matched",
    region,
    availabilityConfirmed: true,
    eligible: true,
    genres: Object.freeze(attributes.genres),
    tags: Object.freeze(attributes.tags),
    franchiseId: attributes.franchiseId,
    freshnessAt: entry.available_from || fallbackFreshness || null,
    sourceId,
    sourceRank: Number.isInteger(entry.rang) ? entry.rang : null,
    services: Object.freeze([...availableServices]),
    year: Number.isInteger(entry.jahr) ? entry.jahr : null,
    type: entry.typ || null,
    originalTitle: text(entry.originaltitel || entry.original_title) || null,
    description: text(entry.beschreibung ?? entry.description) || null,
    title_facts: entry.title_facts ?? null,
    titleFacts: entry.titleFacts ?? null,
    descriptionEvidence: entry.descriptionEvidence ?? null,
    chartEvidence: Object.freeze([...list(entry.chartEvidence)]),
    keywords: Object.freeze([...list(entry.keywords)]),
    externalIds: discoveryExternalIdsFromCatalog(entry),
    statusKeys: Object.freeze(uniqueText([id, ...list(entry.streaming_aliases)])),
  });
}

function buildPreparedCatalog(streamingEntdecken, streamingKnown) {
  const region = streamingEntdecken?.region || streamingKnown?.region;
  const rows = new Map();
  for (const entry of [...list(streamingEntdecken?.titel), ...list(streamingKnown?.titel)]) {
    const id = streamingTitelKennung(entry);
    if (id == null || (positiveInteger(entry?.watchmode_id) === null && !/^motn:[1-9][0-9]*$/.test(id))) continue;
    rows.set(id, { ...(rows.get(id) || {}), ...entry });
  }
  const candidates = region === "AT"
    ? [...rows.values()].map((entry) => projectPreparedCandidate(
      entry, region, "local:streaming-catalog-at", streamingEntdecken?.stand || streamingKnown?.stand,
    )).filter(Boolean)
    : [];
  const webIds = new Map();
  const webTitles = new Map();
  const namespaceCandidates = new Map();
  for (const candidate of candidates) {
    const ids = normalizeDiscoveryExternalIds(candidate.externalIds || {}) || {};
    for (const [namespace, id] of Object.entries(ids)) {
      addIndexValue(webIds, `${namespace}:${id}`, candidate);
      addIndexValue(namespaceCandidates, namespace, candidate);
    }
    for (const key of webIdentityKeys(candidate)) addIndexValue(webTitles, key, candidate);
  }
  const descriptionIds = new Map();
  const descriptionTitles = new Map();
  const descriptionSources = list(streamingKnown?.titel).filter((entry) => text(entry?.beschreibung ?? entry?.description));
  for (const entry of descriptionSources) {
    for (const [namespace, id] of Object.entries(externeTitelKennungen(descriptionComparableIdentity(entry)))) {
      addIndexValue(descriptionIds, `${namespace}:${id}`, entry);
    }
    for (const key of descriptionIdentityKeys(entry)) addIndexValue(descriptionTitles, key, entry);
  }
  return Object.freeze({
    candidates: Object.freeze(candidates), webIds, webTitles, namespaceCandidates,
    descriptionIds, descriptionTitles,
  });
}

function preparedCatalog(streamingEntdecken, streamingKnown) {
  const discoverKey = streamingEntdecken && typeof streamingEntdecken === "object"
    ? streamingEntdecken : EMPTY_CATALOG_SNAPSHOT;
  const knownKey = streamingKnown && typeof streamingKnown === "object"
    ? streamingKnown : EMPTY_CATALOG_SNAPSHOT;
  let byKnown = preparedCatalogSnapshots.get(discoverKey);
  if (!byKnown) {
    byKnown = new WeakMap();
    preparedCatalogSnapshots.set(discoverKey, byKnown);
  }
  let prepared = byKnown.get(knownKey);
  if (!prepared) {
    prepared = buildPreparedCatalog(streamingEntdecken, streamingKnown);
    byKnown.set(knownKey, prepared);
  }
  return prepared;
}

function statusForPreparedCandidate(statusMap, candidate) {
  for (const key of candidate.statusKeys || []) {
    if (Object.hasOwn(statusMap || {}, key)) return statusMap[key];
  }
  return undefined;
}

function withCurrentSeenStatus(candidate, statusMap) {
  return Object.freeze({ ...candidate, seenStatus: statusForPreparedCandidate(statusMap, candidate) ?? null });
}

function narrowedCatalogForFeed(checkedFeed, prepared, statusMap) {
  const records = matchWebDiscoveryFeed(checkedFeed, []).map((decision) => decision.record);
  const selected = new Set();
  for (const record of records) {
    const ids = normalizeDiscoveryExternalIds(record.externalIds || {}) || {};
    for (const [namespace, id] of Object.entries(ids)) {
      for (const candidate of prepared.webIds.get(`${namespace}:${id}`) || []) {
        if (webMatcherCandidateEligible(candidate)) selected.add(candidate);
      }
      const representative = (prepared.namespaceCandidates.get(namespace) || [])
        .find(webMatcherCandidateEligible);
      if (representative) selected.add(representative);
    }
    const mediaType = normalizeDiscoveryMediaType(record.mediaType);
    const releaseYear = Number(record.releaseYear);
    const title = normalizeDiscoveryTitle(record.title);
    if (title && mediaType && Number.isInteger(releaseYear)) {
      for (const candidate of prepared.webTitles.get(`${title}|${releaseYear}|${mediaType}`) || []) {
        if (webMatcherCandidateEligible(candidate)) selected.add(candidate);
      }
    }
  }
  return Object.freeze([...selected].map((candidate) => withCurrentSeenStatus(candidate, statusMap)));
}

function narrowedDescriptionSources(entries, prepared) {
  const selected = new Set();
  for (const entry of list(entries)) {
    for (const [namespace, id] of Object.entries(externeTitelKennungen(descriptionComparableIdentity(entry)))) {
      for (const candidate of prepared.descriptionIds.get(`${namespace}:${id}`) || []) selected.add(candidate);
    }
    for (const key of descriptionIdentityKeys(entry)) {
      for (const candidate of prepared.descriptionTitles.get(key) || []) selected.add(candidate);
    }
  }
  return Object.freeze([...selected]);
}

function preparedSeenCandidates(prepared, statusMap, selectedServices = null) {
  const services = selectedServices === null ? null : selectedServiceSet(selectedServices);
  return Object.freeze(prepared.candidates
    .filter((candidate) => statusIsSeen(statusForPreparedCandidate(statusMap, candidate)))
    .filter((candidate) => services === null || !services.size || matchingServices(candidate, services).length > 0)
    .map((candidate) => withCurrentSeenStatus(candidate, statusMap)));
}

export function localLibraryProjection(master) {
  return Object.freeze((Array.isArray(master) ? master : []).map((entry) => Object.freeze({
    ...entry,
    targetId: positiveInteger(entry?.watchmode_id) != null
      ? `watchmode:${positiveInteger(entry.watchmode_id)}`
      : stablePrefixedId("catalog", entry?.id),
    genres: Array.isArray(entry?.genre) ? entry.genre : Array.isArray(entry?.genres) ? entry.genres : [],
    franchiseId: text((entry?.franchise || [])[0] || entry?.franchiseId) || null,
  })));
}

/* Ein Radarereignis beschreibt den gefundenen Titel. Das sichtbare Suchziel
   bleibt dagegen die aktive Subscription. Starke IDs gewinnen; bei einer
   Titelgruppe darf nur eine exakt enthaltene Werk-ID den Fund zurück auf das
   Gruppenziel abbilden. Ohne eindeutige Bindung wird nichts geraten. */
export function radarSubscriptionForEvent(event, subscriptions = []) {
  const rows = list(subscriptions).filter((entry) => entry?.status === "active");
  const directSource = text(event?.sourceTargetKey);
  const sourceTarget = directSource.match(/^(work|franchise|text):(.+)$/);
  const sourceTargetKind = sourceTarget?.[1] || null;
  const sourceTargetId = sourceTarget?.[2] || null;
  const unique = (matches) => matches.length === 1 ? matches[0] : null;
  /* sourceTargetKey bezeichnet das Ziel, dessen Suche den Fund erzeugt hat.
     Diese Herkunft muss vor der Identität des gefundenen Werks gewinnen:
     dasselbe Werk kann zusätzlich ein eigenes Ziel und Mitglied einer Reihe
     sein, ohne die belegte Suchherkunft dadurch mehrdeutig zu machen. */
  if (sourceTargetId) {
    const source = unique(rows.filter((entry) => entry.targetId === sourceTargetId
      && (sourceTargetKind !== "text" || entry.targetType === "text")));
    if (source) return source;
  }
  const direct = unique(rows.filter((entry) => entry.targetId === event?.targetId));
  if (direct) return direct;
  return unique(rows.filter((entry) => entry.targetType === "franchise" && list(entry.titleGroup?.members)
    .some((member) => member?.targetId === event?.targetId)));
}

/* Eine normale, kurzlebige Outbox ist kein Nutzerfehler und braucht keinen
   Bestätigungsbanner. Sichtbar wird sie nur zusammen mit einem belegten
   Sync-Fehler; dann kann der vorhandene Syncpfad gezielt erneut angestoßen
   werden. Fachlich abgelehnte Operationen bleiben davon getrennt sichtbar. */
export function radarSyncProblem(outbox = [], syncStatus = "idle") {
  const rows = list(outbox);
  const pending = rows.filter((entry) => entry?.status === "pending").length;
  if (pending > 0 && syncStatus === "forbidden") {
    return Object.freeze({ kind: "permission", count: pending, retryable: false });
  }
  if (pending > 0 && syncStatus === "session-unavailable") {
    return Object.freeze({ kind: "session", count: pending, retryable: false });
  }
  if (pending > 0 && ["pending", "pilot-unavailable"].includes(syncStatus)) {
    return Object.freeze({
      kind: syncStatus === "pilot-unavailable" ? "server" : "connection",
      count: pending,
      retryable: true,
    });
  }
  return null;
}

export function rankLocalEntdeckenRecommendations({
  streamingEntdecken, streamingKnown = null, profile, master, useLibrary = true,
  selectedServices = [], entdeckenStatus = {},
} = {}) {
  return rankRecommendations(localRecommendationCandidates(streamingEntdecken, {
    streamingKnown, selectedServices, entdeckenStatus,
  }), {
    profile: profile && profile.beschaedigt !== true ? profile : {},
    library: localLibraryProjection(master),
    useLibrary,
    excludedTargetIds: seenTargetIds(master, entdeckenStatus),
  });
}


/* Sichtbare Mengenwahrheit des bereits lokal projizierten Katalogstands.
   `rohkatalog` kommt vor dem Mediathekabzug aus lib/katalog.js; die aktuelle
   Treffermenge entsteht dagegen aus der Entdecken-Liste und der Dienstewahl. */
export function createEntdeckenCatalogSummary({
  streamingEntdecken, selectedServices = [],
} = {}) {
  const rows = Array.isArray(streamingEntdecken?.titel) ? streamingEntdecken.titel : [];
  const services = selectedServiceSet(selectedServices);
  const currentCount = services.size
    ? rows.filter((entry) => matchingServices({ services: entry?.dienste || [] }, services).length > 0).length
    : rows.length;
  const reportedTotal = Number(streamingEntdecken?.katalogMengen?.rohkatalog);
  const catalogSize = Number.isInteger(reportedTotal) && reportedTotal >= rows.length
    ? reportedTotal : rows.length;
  return Object.freeze({
    catalogSize,
    currentCount,
    afterLibraryCount: rows.length,
    selectedServiceCount: services.size,
    coverage: streamingEntdecken?.katalogMengen?.umfang === "voll" ? "full" : "limited",
  });
}

function calendarDay(value) {
  const normalizedDay = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedDay)) return null;
  const parsed = Date.parse(`${normalizedDay}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === normalizedDay
    ? normalizedDay : null;
}
function isoWeekForCalendarDay(value) {
  const day = calendarDay(value);
  if (!day) return null;
  const date = new Date(`${day}T00:00:00.000Z`);
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const isoYear = date.getUTCFullYear();
  const start = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil((((date - start) / 86_400_000) + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

export function localCalendarDay(now = new Date()) {
  const value = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(value.getTime())) return null;
  const pad = (number) => String(number).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/* Der spätere Adapter darf einmal je ISO-Kalenderwoche entscheiden, ob er
   einen neuen Feed benötigt. Diese reine Funktion startet selbst weder Netz
   noch Timer und macht damit aus einem Reload keinen Hintergrund-Loop. */
export function shouldRefreshWebDiscovery(lastRefreshDay, today) {
  const current = isoWeekForCalendarDay(today);
  return !!current && isoWeekForCalendarDay(lastRefreshDay) !== current;
}

/* Der globale Feed kennt keine lokale Katalogliste. Das Matching geschieht
   deshalb erst hier: gemeinsame starke ID, sonst exakt Titel + Jahr + Typ.
   Mehrdeutige und fehlende Treffer bleiben leer. Ein Webfund darf Merkmale,
   aber niemals einen persoenlichen Score oder ein Nutzerurteil liefern. */
export function webDiscoveryCandidates({
  webDiscoveryFeed, catalogCandidates = [],
} = {}) {
  const unique = new Map();
  for (const decision of matchWebDiscoveryFeed(webDiscoveryFeed, catalogCandidates)) {
    if (decision.status !== "matched") continue;
    const { record, candidate: base } = decision;
    const existing = unique.get(base.targetId);
    if (existing && existing.sourceRank <= record.rank) continue;
    const evidence = record.evidence.map((entry) => Object.freeze({
      domain: entry.domain,
      url: entry.url,
      publishedOn: entry.publishedOn,
      retrievedOn: entry.retrievedOn,
      positiveRecommendation: entry.positiveRecommendation,
    }));
    unique.set(base.targetId, Object.freeze({
      ...base,
      genres: Object.freeze(uniqueText([...list(base.genres), ...list(record.attributes.genres)])),
      tags: Object.freeze(uniqueText([
        ...list(base.tags),
        ...list(record.attributes.tags),
        ...list(record.attributes.tones),
        ...list(record.attributes.themes),
      ])),
      sourceId: webDiscoveryFeed.sourceId,
      sourceRank: record.rank,
      externalDiscovery: true,
      externalEvidence: Object.freeze(evidence),
      discoveryRecordId: record.recordId,
    }));
  }
  return Object.freeze([...unique.values()].sort((left, right) => (
    left.sourceRank - right.sourceRank
    || left.targetId.localeCompare(right.targetId, "de-AT")
  )));
}

function sourceEvidence(item) {
  let domain = "";
  try { domain = new URL(item.sourceUrl).hostname.replace(/^www\./, ""); } catch { /* validierter Feed */ }
  return Object.freeze({
    sourceId: item.sourceId || "chart:joyn-at",
    sourceLabel: item.sourceLabel || "Joyn Österreich",
    domain: domain || "joyn.at",
    url: item.sourceUrl,
    retrievedOn: item.popularity?.measuredOn || item.listDate,
    market: item.availability?.market || "streaming",
    service: item.availability?.service ?? "Joyn",
  });
}
function strongIds(entry) {
  const external = entry?.externalIds || {};
  return Object.freeze({
    joyn: text(entry?.sourceItemId ?? entry?.joyn_id ?? entry?.joynId) || null,
    qid: text(entry?.qid ?? entry?.wikidata?.qid ?? external.qid) || null,
    imdb: text(external.imdb ?? entry?.imdb_id ?? entry?.imdbId).toLowerCase() || null,
    tmdb: text(external.tmdb ?? entry?.tmdb_id ?? entry?.tmdbId) || null,
    flixpatrol: text(external.flixpatrol ?? entry?.flixpatrol_id ?? entry?.flixpatrolId) || null,
    filmAt: text(entry?.film_at_id ?? entry?.filmAtId ?? external.film_at) || null,
  });
}
function prepareSeenEntries(master, catalogCandidates) {
  return Object.freeze([
    ...list(master).filter((entry) => (
      hasCompleteRating(entry) || entry?.gesehen === true || entry?.status === "gesehen"
    )),
    ...list(catalogCandidates).filter((entry) => statusIsSeen(entry?.seenStatus)),
  ]);
}

function sourceItemSeen(item, master, catalogCandidates, annotation = item?.wikidata, preparedSeen = null) {
  const itemIds = strongIds({ ...item, externalIds: annotation?.externalIds || {} });
  const itemType = radarTargetTypeForCatalogType(item?.mediaType ?? item?.type) === "series" ? "series" : "film";
  const itemTitle = normalizeDiscoveryTitle(item?.title);
  const seenEntries = preparedSeen || prepareSeenEntries(master, catalogCandidates);
  return seenEntries.some((entry) => {
    const entryIds = strongIds(entry);
    const comparable = ["joyn", "qid", "imdb", "tmdb", "flixpatrol", "filmAt"].filter((namespace) => (
      itemIds[namespace] && entryIds[namespace]
    ));
    if (comparable.length) {
      // TMDB vergibt Film- und Seriennummern in getrennten Namensraeumen.
      const sourceType = normalizeDiscoveryMediaType(item?.mediaType ?? item?.type);
      const seenType = normalizeDiscoveryMediaType(entry?.typ ?? entry?.type);
      if (comparable.includes("tmdb") && sourceType && seenType && sourceType !== seenType) return false;
      return comparable.every((namespace) => itemIds[namespace] === entryIds[namespace]);
    }
    const entryType = radarTargetTypeForCatalogType(entry?.typ ?? entry?.type) === "series" ? "series" : "film";
    const itemYear = Number(annotation?.releaseYear ?? item?.year);
    const entryYear = Number(entry?.jahr ?? entry?.year);
    if (entryType !== itemType || !itemTitle || !Number.isInteger(itemYear)
        || !Number.isInteger(entryYear) || itemYear !== entryYear) return false;
    return [entry?.titel, entry?.title, entry?.originaltitel, entry?.originalTitle]
      .map(normalizeDiscoveryTitle).filter(Boolean).includes(itemTitle);
  });
}

// A chart observation and a catalog offer can refer to different services for the same work.
function dailyStreamingProjection(item, local, selectedServices) {
  const allows = service => selectedServices == null
    || serviceAllowedDiscoveryEntry({ services: [service] }, selectedServices);
  const chartService = item.availability.service;
  const chartServices = Object.freeze(allows(chartService) ? [chartService] : []);
  const offers = Object.freeze(local?.availabilityConfirmed === true
    ? uniqueText(list(local.services).filter(allows)) : []);
  return {
    chartServices, offerServices: offers,
    availabilityConfirmed: offers.length > 0,
    availability: Object.freeze({ region: "AT", market: "streaming",
      service: offers[0] || chartServices[0] || null, licenseTypes: Object.freeze([]) }),
    services: Object.freeze(uniqueText([...offers, ...chartServices])),
  };
}

/* Der Quellenpool belegt Quellenschluessel, Typ, Popularitaet und Marktstatus.
   Wikidata beziehungsweise ein eindeutiger lokaler ID-/Titel-Jahr-Typ-Match
   duerfen Metadaten ergaenzen. Quellenrang bleibt niemals Passungsgrund. */
export function publicDiscoveryCandidates({
  webDiscoveryFeed, master = [], catalogCandidates = [], selectedServices = [],
  includeSeen = false, requireMetadata = true, factsSnapshot = entdeckenFactsSnapshot,
  flixpatrolFacts = [], preparedSeenEntries = null,
} = {}) {
  const checked = validateWebDiscoveryFeed(webDiscoveryFeed);
  if (!checked.ok || ![
    PUBLIC_DISCOVERY_FEED_FORMAT, MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT,
    FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT,
  ]
    .includes(checked.value.format)) return Object.freeze([]);
  const mixed = [MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
    .includes(checked.value.format);
  const services = selectedServiceSet(selectedServices);
  if (!mixed && services.size && !services.has("joyn")) return Object.freeze([]);
  const annotations = new Map((checked.value.annotations || []).map((entry) => [entry.sourceItemId, entry]));
  const checkedFactsSnapshot = checked.value.format === VERSIONED_DISCOVERY_FEED_FORMAT
    ? validateEntdeckenFactsSnapshot(factsSnapshot, {
      poolId: checked.value.feedId,
      poolVersion: checked.value.poolVersion,
    }) : null;
  const decisions = new Map(matchWebDiscoveryFeed(checked.value, catalogCandidates)
    .map((decision) => [decision.record.sourceItemId, decision]));
  const seenEntries = preparedSeenEntries || prepareSeenEntries(master, catalogCandidates);
  const projected = checked.value.items.map((item) => {
    const enriched = checkedFactsSnapshot ? projectEntdeckenFacts(checkedFactsSnapshot, item) : null;
    const facts = annotations.get(item.sourceItemId) || ([VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
      .includes(checked.value.format) ? Object.freeze({
      qid: enriched?.strongId?.startsWith("wikidata:")
        ? enriched.strongId.slice("wikidata:".length) : null,
      releaseYear: item.releaseYear,
      externalIds: Object.freeze({ ...item.externalIds, ...(enriched?.externalIds || {}) }),
    }) : null);
    const local = decisions.get(item.sourceItemId)?.status === "matched"
      ? decisions.get(item.sourceItemId).candidate : null;
    const genres = profileCompatibleGenres(uniqueText([
      ...list(local?.genres), ...item.genres, ...list(enriched?.genres),
    ]));
    const tags = uniqueText([...list(enriched?.tags), ...list(local?.tags)]);
    const franchiseId = enriched?.franchiseId || local?.franchiseId || null;
    const seen = sourceItemSeen(item, master, catalogCandidates, facts, seenEntries);
    const availability = mixed ? item.availability : Object.freeze({
      region: "AT", market: "streaming", service: "Joyn", licenseTypes: [...item.licenseTypes],
    });
    return Object.freeze({
      targetId: local?.targetId || enriched?.strongId || `${mixed ? "market" : "joyn"}:${item.sourceItemId}`,
      watchmodeId: local?.watchmodeId ?? null,
      sourceItemId: item.sourceItemId,
      title: text(local?.title ?? local?.titel) || item.title,
      matchStatus: "matched",
      region: "AT",
      availabilityConfirmed: local?.availabilityConfirmed === true
        && matchingServices(local, services).length > 0,
      eligible: true,
      genres: Object.freeze(genres),
      tags: Object.freeze(tags),
      franchiseId,
      freshnessAt: item.fetchedAt,
      sourceId: item.sourceId || webDiscoveryFeed.sourceId,
      sourceLabel: item.sourceLabel || "Joyn Österreich",
      sourceRank: null,
      sourcePosition: item.popularity?.rank ?? item.sourcePosition,
      services: Object.freeze(availability.service ? [availability.service] : []),
      availability: Object.freeze({ ...availability, licenseTypes: Object.freeze([...availability.licenseTypes]) }),
      popularity: Object.freeze({ ...(item.popularity || {
        metric: "source-chart-rank", rank: item.sourcePosition, measuredOn: item.listDate, value: null,
      }) }),
      ...(checked.value.format === 9 && availability.market === "streaming"
        ? dailyStreamingProjection(item, local, selectedServices) : {}),
      year: facts?.releaseYear ?? local?.year ?? null,
      type: item.mediaType,
      description: text(local?.description ?? local?.beschreibung) || null,
      title_facts: local?.title_facts ?? null,
      titleFacts: local?.titleFacts ?? null,
      descriptionEvidence: local?.descriptionEvidence ?? null,
      chartEvidence: Object.freeze([...list(local?.chartEvidence)]),
      externalIds: Object.freeze({ ...(facts?.externalIds || {}) }),
      externalDiscovery: true,
      externalEvidence: Object.freeze([
        sourceEvidence(item),
        ...list(enriched?.evidenceUrls).map((url) => Object.freeze({
          domain: new URL(url).hostname,
          url,
          publishedOn: null,
          retrievedOn: enriched.checkedAt,
          positiveRecommendation: false,
        })),
      ]),
      discoveryRecordId: `${mixed ? "market" : "joyn"}:${item.sourceItemId}`,
      wikidata: facts || null,
      metadataReady: genres.length > 0 || tags.length > 0 || !!franchiseId,
      seen,
    });
  });
  const withDescriptions = projectTransientDescriptions(projected, {
    facts: flixpatrolFacts,
  });
  return Object.freeze([...new Map(withDescriptions
    .filter((candidate) => serviceAllowedDiscoveryEntry(candidate, selectedServices))
    .filter((candidate) => (includeSeen || !candidate.seen)
      && (!requireMetadata || candidate.metadataReady))
    .map((candidate) => [candidate.targetId, candidate])).values()]);
}

function discoveryEvidence(record) {
  return Object.freeze(record.evidence.map((entry) => Object.freeze({
    domain: entry.domain,
    url: entry.url,
    publishedOn: entry.publishedOn,
    retrievedOn: entry.retrievedOn,
    positiveRecommendation: entry.positiveRecommendation,
  })));
}

/* Alle weiteren Karten bleiben eine direkte Projektion des validierten
   Wochenfeeds. Ein sicherer lokaler Match reichert die Karte mit
   Verfuegbarkeit und bestehenden Aktionen an; unklare Matches bleiben reine
   Webtipps und loesen keinerlei Pin-/Persistenzaktion aus. */
export function webDiscoveryFeedCards({
  webDiscoveryFeed, catalogCandidates = [], factsSnapshot = entdeckenFactsSnapshot,
  program = null, programInfo = null, now = new Date(),
} = {}) {
  const checked = validateWebDiscoveryFeed(webDiscoveryFeed);
  if (!checked.ok) return Object.freeze([]);
  if ([PUBLIC_DISCOVERY_FEED_FORMAT, MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
    .includes(checked.value.format)) {
    const mixed = [MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
      .includes(checked.value.format);
    const annotations = new Map((checked.value.annotations || []).map((entry) => [entry.sourceItemId, entry]));
    const checkedFactsSnapshot = checked.value.format === VERSIONED_DISCOVERY_FEED_FORMAT
      ? validateEntdeckenFactsSnapshot(factsSnapshot, {
        poolId: checked.value.feedId,
        poolVersion: checked.value.poolVersion,
      }) : null;
    const decisions = new Map(matchWebDiscoveryFeed(checked.value, catalogCandidates)
      .map((decision) => [decision.record.sourceItemId, decision]));
    const projected = checked.value.items.map((item) => {
      const enriched = checkedFactsSnapshot ? projectEntdeckenFacts(checkedFactsSnapshot, item) : null;
      const facts = annotations.get(item.sourceItemId) || ([VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
        .includes(checked.value.format) ? Object.freeze({
        qid: enriched?.strongId?.startsWith("wikidata:")
          ? enriched.strongId.slice("wikidata:".length) : null,
        releaseYear: item.releaseYear,
        externalIds: Object.freeze({ ...item.externalIds, ...(enriched?.externalIds || {}) }),
      }) : null);
      const local = decisions.get(item.sourceItemId)?.status === "matched"
        ? decisions.get(item.sourceItemId).candidate : null;
      const availability = mixed ? item.availability : Object.freeze({
        region: "AT", market: "streaming", service: "Joyn", licenseTypes: [...item.licenseTypes],
      });
      return Object.freeze({
        targetId: local?.targetId || enriched?.strongId || `${mixed ? "market" : "joyn"}:${item.sourceItemId}`,
        watchmodeId: local?.watchmodeId ?? null,
        sourceItemId: item.sourceItemId,
        discoveryRecordId: `${mixed ? "market" : "joyn"}:${item.sourceItemId}`,
        title: item.title,
        year: facts?.releaseYear ?? local?.year ?? null,
        type: item.mediaType,
        description: text(local?.description ?? local?.beschreibung) || null,
        services: Object.freeze(availability.service ? [availability.service] : []),
        sourceId: item.sourceId || checked.value.sourceId,
        sourceLabel: item.sourceLabel || "Joyn Österreich",
        sourceRank: null,
        sourcePosition: item.popularity?.rank ?? item.sourcePosition,
        availability: Object.freeze({ ...availability, licenseTypes: Object.freeze([...availability.licenseTypes]) }),
        popularity: Object.freeze({ ...(item.popularity || {
          metric: "source-chart-rank", rank: item.sourcePosition, measuredOn: item.listDate, value: null,
        }) }),
        ...(checked.value.format === 9 && availability.market === "streaming"
          ? dailyStreamingProjection(item, local, null) : {}),
        externalEvidence: Object.freeze([
          sourceEvidence(item),
          ...list(enriched?.evidenceUrls).map((url) => Object.freeze({
            domain: new URL(url).hostname,
            url,
            publishedOn: null,
            retrievedOn: enriched.checkedAt,
            positiveRecommendation: false,
          })),
        ]),
        matchStatus: "source-confirmed",
        genres: Object.freeze(uniqueText([
          ...item.genres, ...list(enriched?.genres), ...list(local?.genres),
        ])),
        tags: Object.freeze(uniqueText([...list(enriched?.tags), ...list(local?.tags)])),
        licenseTypes: Object.freeze([...availability.licenseTypes]),
        externalIds: Object.freeze({ ...(facts?.externalIds || {}) }),
        wikidata: facts || null,
      });
    });
    const available = reconcileCinemaDiscoveryCandidates(projected,
      currentCinemaDiscoveryCandidates({ program, programInfo, now }));
    return Object.freeze([...new Map(available.map((candidate) => [candidate.targetId, candidate])).values()]);
  }
  return Object.freeze(matchWebDiscoveryFeed(checked.value, catalogCandidates).map((decision) => {
    const { record } = decision;
    const evidence = discoveryEvidence(record);
    if (decision.status !== "matched") {
      return Object.freeze({
        targetId: record.recordId,
        discoveryRecordId: record.recordId,
        title: record.title,
        year: record.releaseYear,
        type: record.mediaType,
        services: Object.freeze([]),
        sourceRank: record.rank,
        externalEvidence: evidence,
        matchStatus: decision.status,
      });
    }
    const candidate = decision.candidate;
    return Object.freeze({
      targetId: candidate.targetId,
      discoveryRecordId: record.recordId,
      watchmodeId: candidate.watchmodeId,
      title: candidate.title,
      year: candidate.year,
      type: candidate.type,
      services: candidate.services,
      sourceRank: record.rank,
      externalEvidence: evidence,
      matchStatus: "matched",
    });
  }));
}

function stableHash(value) {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function popularityGroup(entry) {
  if (entry?.availability?.market === "cinema") return "cinema";
  return radarTargetTypeForCatalogType(entry?.type) === "series"
    ? "streaming-series" : "streaming-film";
}

/* Die sichtbare Popularitaetslane mischt die drei belegten Teilmaerkte
   deterministisch. Derselbe Pool am selben Kalendertag bleibt identisch;
   ein neuer Tag darf die Auswahl aendern, ohne Quellenrang in persoenliche
   Passung umzudeuten. */
export function selectStablePopularCards(rows, {
  webDiscoveryFeed = null, selectionDay = null, limit = ENTDECKEN_POPULAR_LIMIT,
} = {}) {
  const safeLimit = Math.max(0, Math.min(list(rows).length, Number(limit) || 0));
  const day = calendarDay(selectionDay) || calendarDay(webDiscoveryFeed?.refreshedOn);
  const poolIdentity = list(webDiscoveryFeed?.items).map((item) => item?.sourceItemId).filter(Boolean).join("|");
  const seed = `${webDiscoveryFeed?.feedId || "feed"}|${webDiscoveryFeed?.refreshedOn || "day"}|${day || "stable"}|${poolIdentity}`;
  const groups = new Map();
  for (const row of list(rows)) {
    const key = popularityGroup(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const preferred = ["cinema", "streaming-film", "streaming-series"].filter((key) => groups.has(key));
  for (const key of preferred) {
    groups.get(key).sort((left, right) => (
      stableHash(`${seed}|${key}|${left.targetId}`) - stableHash(`${seed}|${key}|${right.targetId}`)
      || left.targetId.localeCompare(right.targetId, "de-AT")
    ));
  }
  if (!preferred.length) return Object.freeze([]);
  const start = stableHash(`${seed}|group-start`) % preferred.length;
  const order = [...preferred.slice(start), ...preferred.slice(0, start)];
  const selected = [];
  for (let index = 0; selected.length < safeLimit; index += 1) {
    let added = false;
    for (const key of order) {
      const row = groups.get(key)?.[index];
      if (!row) continue;
      selected.push(Object.freeze({ ...row }));
      added = true;
      if (selected.length === safeLimit) break;
    }
    if (!added) break;
  }
  return Object.freeze(selected);
}

/* Die tägliche Abwechslung wählt stabil aus höchstens zwanzig bereits
   gerankten Treffern. Nach der Auswahl wird wieder nach Passungsrang sortiert:
   Zufall entscheidet nur, welche Titel heute vorkommen, nie über ihre Aussage. */
export function selectDailyRecommendations(rows, {
  dailyVariety = false, selectionDay = null,
  limit = ENTDECKEN_PERSONAL_LIMIT, poolLimit = ENTDECKEN_TOP_POOL,
} = {}) {
  const safeLimit = Math.max(0, Math.min(ENTDECKEN_PERSONAL_LIMIT, Number(limit) || 0));
  const ranked = list(rows).slice(0, Math.max(safeLimit, Math.min(ENTDECKEN_TOP_POOL, Number(poolLimit) || 0)));
  if (!dailyVariety || !calendarDay(selectionDay) || ranked.length <= safeLimit) {
    return Object.freeze(ranked.slice(0, safeLimit));
  }
  const rankById = new Map(ranked.map((entry, index) => [entry.targetId, index]));
  const selected = [...ranked]
    .sort((left, right) => (
      stableHash(`${selectionDay}|${left.targetId}`) - stableHash(`${selectionDay}|${right.targetId}`)
      || left.targetId.localeCompare(right.targetId, "de-AT")
    ))
    .slice(0, safeLimit)
    .sort((left, right) => rankById.get(left.targetId) - rankById.get(right.targetId));
  return Object.freeze(selected);
}

export function createEntdeckenRecommendations({
  streamingEntdecken, streamingKnown = null, profile, master, useLibrary = true,
  selectedServices = [], entdeckenStatus = {}, webDiscoveryFeed = null,
  dailyVariety = false, selectionDay = null, factsSnapshot = entdeckenFactsSnapshot,
  flixpatrolFacts = [], program = null, programInfo = null, now = new Date(),
} = {}) {
  const excludedTargetIds = seenTargetIds(master, entdeckenStatus);
  const excluded = new Set(excludedTargetIds);
  const excludedDiscoveryRecordIds = discoveryRecordIdsWithExcludedStrongId(
    webDiscoveryFeed,
    excludedTargetIds,
  );
  const checkedFeed = validateWebDiscoveryFeed(webDiscoveryFeed);
  const publicFeed = checkedFeed.ok && [
    PUBLIC_DISCOVERY_FEED_FORMAT, MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT,
    FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT,
  ].includes(checkedFeed.value.format);
  const mixed = publicFeed && [
    MIXED_DISCOVERY_FEED_FORMAT, VERSIONED_DISCOVERY_FEED_FORMAT,
    FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT,
  ].includes(checkedFeed.value.format);
  const prepared = mixed ? preparedCatalog(streamingEntdecken, streamingKnown) : null;
  const catalogCandidates = mixed ? null : localRecommendationCandidates(streamingEntdecken, {
    streamingKnown, selectedServices, entdeckenStatus, includeSeenForMatching: true,
  });
  if (publicFeed) {
    /* Das Matching darf den breiten lokalen Katalog als reine Identitaetshilfe
       sehen. Erst die explizite Entdecken-Projektion filtert den sichtbaren
       Feed auf Kino plus die ausgewaehlten Streamingdienste. */
    const broadCatalog = mixed
      ? narrowedCatalogForFeed(checkedFeed.value, prepared, entdeckenStatus)
      : catalogCandidates;
    const publicSeenEntries = mixed
      ? prepareSeenEntries(master, preparedSeenCandidates(prepared, entdeckenStatus))
      : prepareSeenEntries(master, broadCatalog);
    const allDirect = publicDiscoveryCandidates({
      webDiscoveryFeed: checkedFeed.value, master, catalogCandidates: broadCatalog, selectedServices,
      includeSeen: true, requireMetadata: false, factsSnapshot, flixpatrolFacts,
      preparedSeenEntries: publicSeenEntries,
    });
    const currentCinema = currentCinemaDiscoveryCandidates({ program, programInfo, now });
    const direct = reconcileCinemaDiscoveryCandidates(allDirect, currentCinema)
      .filter((candidate) => !candidate.seen && (candidate.availability?.market !== "cinema"
        || !sourceItemSeen(candidate, master, broadCatalog, candidate?.wikidata, publicSeenEntries)));
    const rankingMaster = projectTransientDescriptions(master, {
      catalogEntries: mixed
        ? narrowedDescriptionSources(master, prepared)
        : streamingKnown?.titel || [],
      facts: flixpatrolFacts,
    });
    const rankingLibrary = localLibraryProjection(rankingMaster);
    /* Kinokarten brauchen auch in der Quellenliste einen aktuellen Termin.
       Streaming behält seinen bestehenden Dienst-/Verfügbarkeitsvertrag. */
    const feedPopular = direct;
    const cinemaSeenEntries = mixed
      ? prepareSeenEntries(master, preparedSeenCandidates(prepared, entdeckenStatus, selectedServices))
      : prepareSeenEntries(master, catalogCandidates);
    const cinemaCandidates = currentCinema
      .filter((candidate) => !sourceItemSeen(
        candidate, master, catalogCandidates || [], candidate?.wikidata, cinemaSeenEntries,
      ));
    const cinemaAllowedIds = profile?.beschaedigt === true
      ? new Set(cinemaCandidates.map((candidate) => candidate.targetId))
      : new Set(rankRecommendations(cinemaCandidates, {
        profile: profile || {}, library: rankingLibrary, useLibrary,
        excludedTargetIds: [], includeNeutral: true,
      }).map((candidate) => candidate.targetId));
    const cinemaBackfill = cinemaCandidates.filter((candidate) => cinemaAllowedIds.has(candidate.targetId));
    /* Ranking und Popularitaetslane teilen exakt denselben finalen, deduplizierten
       Dienst-/Kinopool. So koennen reale Programmfueller persoenlich passen,
       ohne ausserhalb der sichtbaren 50 Kandidaten einzuschleichen. */
    const popularPool = mixed ? fillPopularWithCinema(feedPopular, cinemaBackfill, 50) : feedPopular;
    const rankedRaw = profile?.beschaedigt === true ? [] : rankRecommendations(popularPool, {
      profile: profile && profile.beschaedigt !== true ? profile : {},
      library: rankingLibrary, useLibrary, excludedTargetIds: [], includeNeutral: mixed,
    });
    const poolById = new Map(popularPool.map((candidate) => [candidate.targetId, candidate]));
    /* Neutrale Kandidaten bleiben im Quellenpool. "Für mich" benötigt einen
       konkreten Profil-/Bewertungsgrund, auch wenn weniger als sechs passen.
       Der Inhaltsabgleich des gemischten Rankings bleibt dabei erhalten. */
    const ranked = Object.freeze(rankedRaw.filter((entry) => entry.reasons.length > 0).map((entry) => Object.freeze({
      ...entry,
      offerServices: poolById.get(entry.targetId)?.offerServices,
      chartServices: poolById.get(entry.targetId)?.chartServices,
      description: poolById.get(entry.targetId)?.description || null,
      descriptionEvidence: poolById.get(entry.targetId)?.descriptionEvidence || null,
      titleFacts: poolById.get(entry.targetId)?.titleFacts || null,
      chartEvidence: poolById.get(entry.targetId)?.chartEvidence || Object.freeze([]),
      program: poolById.get(entry.targetId)?.program,
      filmAtId: poolById.get(entry.targetId)?.filmAtId,
    })));
    const personal = selectDailyRecommendations(ranked, {
      /* Persoenliche Auswahl bleibt im neuen Pfad immer bestes, stabiles
         Profilranking. Tagesmischung gehoert allein zur Popularitaetslane. */
      dailyVariety: mixed ? false : dailyVariety,
      selectionDay,
    });
    const orderedPopularPool = mixed
      ? selectStablePopularCards(popularPool, {
        webDiscoveryFeed: checkedFeed.value, selectionDay, limit: popularPool.length,
      }) : null;
    const popular = mixed
      ? Object.freeze(orderedPopularPool.slice(0, ENTDECKEN_POPULAR_LIMIT))
      /* Format 5 bleibt fuer die unveraenderte persoenliche Matchingstrecke
         lesbar, ist nach E4 aber keine sichtbare Popularitaetsquelle mehr. */
      : Object.freeze([]);
    const diagnostics = Object.freeze({
      candidates: allDirect.length,
      metadata: allDirect.filter((candidate) => candidate.metadataReady).length,
      afterExclusions: direct.length,
      profileMatches: ranked.filter((candidate) => candidate.reasons.length > 0).length,
      visible: personal.length,
      duplicatesRemoved: 0,
    });
    return Object.freeze({
      personal,
      popular,
      ...(mixed ? { popularPool: orderedPopularPool } : {}),
      diagnostics,
      /* Uebergangskompatibilitaet fuer alte lokale Aufrufer; die UI verwendet
         nur noch den fachlich benannten separaten Popularitaetspfad. */
      further: popular,
    });
  }
  const external = webDiscoveryCandidates({ webDiscoveryFeed, catalogCandidates });
  /* Beide sichtbaren Listen stammen aus genau demselben belegten Webfeed.
     Der lokale Katalog bestaetigt nur Identitaet und AT-Verfuegbarkeit; er
     darf keine zusaetzlichen Titel in "Fuer mich" einschleusen. */
  const ranked = profile?.beschaedigt === true ? [] : rankRecommendations(external, {
    profile: profile && profile.beschaedigt !== true ? profile : {},
    library: localLibraryProjection(master),
    useLibrary,
    excludedTargetIds,
  });
  const personal = selectDailyRecommendations(ranked, { dailyVariety, selectionDay });
  const personalIds = new Set(personal.map((entry) => entry.targetId));
  const seenFurther = new Set();
  const remaining = webDiscoveryFeedCards({ webDiscoveryFeed, catalogCandidates }).filter((candidate) => {
    if (excludedDiscoveryRecordIds.has(candidate.discoveryRecordId)) return false;
    if (candidate.matchStatus === "matched" && excluded.has(candidate.targetId)) return false;
    if (candidate.matchStatus === "matched" && personalIds.has(candidate.targetId)) return false;
    const identity = candidate.matchStatus === "matched" ? candidate.targetId
      : `${normalized(candidate.title)}|${candidate.year}|${normalized(candidate.type)}`;
    if (seenFurther.has(identity)) return false;
    seenFurther.add(identity);
    return true;
  });
  /* Insgesamt bleiben hoechstens sieben eindeutige Webtreffer sichtbar.
     Fuer mich bekommt nur lokal begruendete Passungen; alle uebrigen Plaetze
     folgen ohne erfundene Fueller der Quellenreihenfolge. */
  const further = remaining
    .slice(0, Math.max(0, ENTDECKEN_VISIBLE_LIMIT - personal.length))
    .map((candidate) => Object.freeze({
      targetId: candidate.targetId,
      watchmodeId: candidate.watchmodeId,
      title: candidate.title,
      year: candidate.year,
      type: candidate.type,
      services: candidate.services,
      sourceRank: candidate.sourceRank,
      sourcePosition: candidate.sourcePosition,
      externalEvidence: candidate.externalEvidence,
      matchStatus: candidate.matchStatus,
      discoveryRecordId: candidate.discoveryRecordId,
    }));
  return Object.freeze({
    personal,
    popular: Object.freeze(further),
    further: Object.freeze(further),
  });
}

export function createFixtureRadarLedger(fixtures) {
  const proposal = fixtures?.radarProposal;
  const item = proposal?.items?.[0];
  const target = fixtures?.catalog?.find((entry) => entry.targetId === item?.targetId);
  if (!item || !target) return createEmptyLocalEventLedger();
  const staged = stageLocalEventCandidate(createEmptyLocalEventLedger(), {
    target,
    eventType: item.eventType,
    date: item.eventDate,
    region: item.region,
    platform: item.platform,
    versionId: item.eventVersionId,
    lifecycleStatus: item.lifecycleStatus,
  });
  if (!staged.ok) return createEmptyLocalEventLedger();
  const registry = new Map((fixtures.sourceRegistry || []).map((source) => [source.sourceId, source]));
  const evidenceIds = (item.evidence || []).map((entry) => entry.evidenceId);
  const families = [...new Set((item.evidence || [])
    .map((entry) => registry.get(entry.sourceId)?.publisherFamily)
    .filter(Boolean))];
  const confirmed = applyLocalEvidenceDecision(staged.ledger, {
    eventId: staged.eventId,
    versionId: staged.versionId,
    verificationStatus: "confirmed",
    evidenceIds,
    independentSourceFamilies: families,
  });
  return confirmed.ok ? confirmed.ledger : staged.ledger;
}

export function localRadarTargetLabel(targetOrId, {
  master = [], streamingKnown = null, streamingDiscover = null, fixtures = null, title = null,
} = {}) {
  if (typeof targetOrId === "object" && targetOrId?.targetType === "text"
      && typeof targetOrId.targetText === "string" && targetOrId.targetText.trim()) {
    return targetOrId.targetText;
  }
  const entryTitle = text(typeof targetOrId === "object" ? targetOrId?.title : title);
  if (entryTitle && !/^(?:work|watchmode|fixture|catalog|tmdb|imdb|wikidata):/i.test(entryTitle)) return entryTitle;
  const normalized = text(typeof targetOrId === "object" ? targetOrId?.targetId : targetOrId);
  const fixture = fixtures?.catalog?.find((entry) => entry.targetId === normalized);
  if (fixture?.title) return fixture.title;
  if (normalized.startsWith("watchmode:") || normalized.startsWith("motn:")) {
    const watchmodeId = normalized.startsWith("motn:") ? normalized : normalized.slice("watchmode:".length);
    const catalogs = [
      ...(streamingKnown?.titel || []),
      ...(streamingDiscover?.titel || []),
    ];
    const found = catalogs.find((entry) => streamingTitelKennung(entry) === watchmodeId);
    if (found?.titel) return found.titel;
  }
  if (normalized.startsWith("catalog:")) {
    const id = normalized.slice("catalog:".length);
    const found = (master || []).find((entry) => String(entry.id) === id);
    if (found?.titel) return found.titel;
  }
  return "Radarziel";
}

/* Ein noch nicht bestaetigtes Upsert ist bereits ein gespeichertes Nutzerziel.
   Der Serverfeed darf es erst nach seinem Ack zur Subscription machen; die UI
   zeigt es bis dahin direkt aus der dauerhaften Outbox und verliert weder Text
   noch Operation-ID aus dem Blick. */
export function projectVisibleRadarGoals(radarState) {
  const subscriptions = Array.isArray(radarState?.subscriptions) ? [...radarState.subscriptions] : [];
  const people = Array.isArray(radarState?.personSubscriptions) ? [...radarState.personSubscriptions] : [];
  const targetIds = new Set(subscriptions.map((entry) => entry.targetId));
  const personIds = new Set(people.map((entry) => createPersonRadarTargetId(entry.personExternalId, entry.role)));
  for (const entry of Array.isArray(radarState?.outbox) ? radarState.outbox : []) {
    if (entry?.action !== "upsert" || !entry.targetId) continue;
    if (entry.targetType === "person") {
      if (personIds.has(entry.targetId)) continue;
      people.push(Object.freeze({
        personExternalId: entry.personExternalId,
        role: entry.personRole,
        name: entry.title,
        status: "pending",
        authority: "local",
        operationId: entry.operationId,
        syncPending: true,
      }));
      personIds.add(entry.targetId);
      continue;
    }
    if (targetIds.has(entry.targetId)) continue;
    subscriptions.push(Object.freeze({
      targetId: entry.targetId,
      targetType: entry.targetType,
      title: entry.title,
      ...(entry.targetType === "text" ? { targetText: entry.title } : {}),
      region: entry.region,
      scope: entry.scope,
      status: "pending",
      authority: "local",
      operationId: entry.operationId,
      syncPending: true,
    }));
    targetIds.add(entry.targetId);
  }
  return Object.freeze({
    subscriptions: Object.freeze(subscriptions),
    people: Object.freeze(people),
  });
}
