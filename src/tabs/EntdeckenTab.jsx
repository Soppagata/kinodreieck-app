import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BlogTab } from "./BlogTab.jsx";
import { RadarStableStarts } from "../components/RadarStableStarts.jsx";
import { IconChevronDown } from "../components/ui.jsx";
import { StreamingPageWindow, STREAMING_PAGE_PORTION } from "../components/StreamingPageWindow.jsx";
import { ladeProfil } from "../lib/profil.js";
import {
  createEntdeckenRecommendations,
  localCalendarDay,
  localRadarTargetLabel,
  projectVisibleRadarGoals,
  radarSubscriptionForEvent,
  radarSyncProblem,
} from "../lib/entdeckenUi.js";
import { isEntdeckenPinned } from "../lib/entdeckenPins.js";
import {
  FLIXPATROL_DISCOVERY_FEED_FORMAT,
  FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT,
  VERSIONED_DISCOVERY_FEED_FORMAT,
} from "../lib/webDiscoveryFeed.js";
import { sperreDokumentScroll } from "../lib/documentScrollLock.js";
import {
  projectRadarNews,
  radarEpisodeIdentity,
  radarOperationalStatusVisible,
  radarSearchStatusLabel,
  radarViennaDay,
} from "../lib/radarNews.js";
import { createPersonRadarTargetId } from "../lib/personRadarCatalog.js";
import { formatPresentationDate } from "../lib/presentationDate.js";
import { formatTitleFactsDate } from "../lib/titleFacts.js";
import { entdeckenDailyFeedNotice } from "../services/entdeckenDailyFeed.js";
import { runtimeConfig } from "../config/runtime.js";
import "../styles/ui-copy-disclosures.css";
import "../styles/streaming-progressive.css";

const ANSICHTEN = Object.freeze([
  ["empfehlungen", "Empfehlungen"],
  ["radar", "Radar"],
  ["meinungen", "Blog"],
]);

const ROLLEN_LABEL = Object.freeze({ actor: "Schauspiel", director: "Regie" });
const RADAR_TEXT_FINDING_ID = /^release:v[12]:[a-f0-9]{16}$/;
function descriptionEvidenceLabel(entry) {
  if (runtimeConfig.appEnvironment === "production") return null;
  const evidence = entry?.descriptionEvidence;
  const source = evidence?.source === "watchmode" ? "Watchmode"
    : evidence?.source === "flixpatrol" ? "FlixPatrol" : null;
  if (!source) return null;
  const checked = formatTitleFactsDate(evidence.checkedAt ?? evidence.fetchedAt);
  return `Beschreibung: ${source}${checked ? ` · geprüft ${checked}` : ""}`;
}
function ereignisLabel(entry) {
  if (radarEpisodeIdentity(entry)?.episodeNumber) return "Staffel · Folge";
  if (RADAR_TEXT_FINDING_ID.test(entry?.targetId || "")) {
    const category = { film: "Film", series: "Serie", season: "Staffel", special: "Special" }[entry.category] || "Film/Serie";
    return `${category} · Start${entry.region === "AT" ? " Österreich" : entry.region === "global" ? " weltweit" : ""}`;
  }
  if (entry?.eventType === "kinostart_at") return "Film · Kinostart Österreich";
  if (entry?.eventType === "serienstart") return "Serie · Start Österreich";
  if (entry?.eventType === "staffelstart") return "Staffel · Start Österreich";
  if (entry?.eventType === "streamingstart_at") {
    const art = entry?.targetType === "series" ? "Serie"
      : entry?.targetType === "work" ? "Film" : "Film/Serie";
    return `${art} · Streamingstart Österreich`;
  }
  return "Film/Serie · Start Österreich";
}
function sichtbarePlattform(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized && !/^(?:-|unknown|unbekannt|n\/a)$/iu.test(normalized) ? normalized : null;
}
function istKontogebundenerTextfund(entry) {
  if (RADAR_TEXT_FINDING_ID.test(entry?.targetId || "")) return true;
  return entry?.kind === "season" && Array.isArray(entry.episodes) && entry.episodes.length > 0
    && entry.episodes.every((episode) => RADAR_TEXT_FINDING_ID.test(episode?.targetId || ""));
}

function focusableElements(root) {
  return [...(root?.querySelectorAll(
    'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])',
  ) || [])].filter((element) => !element.hidden && element.getAttribute("aria-hidden") !== "true");
}

function ManageDialog({
  radarState, master, useLibrary, accountMode,
  radarAvailable,
  onUseLibrary, onRadarChange, onPersonRadarChange,
  syncStatus, onRadarPilotSync, onBlog, onClose, returnFocusRef,
}) {
  const dialogRef = useRef(null);
  const [personError, setPersonError] = useState("");
  const [personBusy, setPersonBusy] = useState(false);
  const changePerson = async (entry, action) => {
    if (personBusy) return;
    setPersonBusy(true); setPersonError("");
    try {
      const result = await onPersonRadarChange?.(entry, action);
      if (result?.status !== (action === "remove" ? "removed" : action === "pause" ? "paused" : "active")) {
        setPersonError(result?.status === "pending"
          ? "Die Entfernung ist noch nicht im Konto bestätigt. Bitte erneut synchronisieren."
          : "Die Personenänderung wurde nicht bestätigt. Das Abo bleibt erhalten; bitte erneut synchronisieren.");
      }
    } catch {
      setPersonError("Die Personenänderung konnte nicht gespeichert werden. Bitte erneut versuchen.");
    } finally { setPersonBusy(false); }
  };
  const { subscriptions, people } = projectVisibleRadarGoals(radarState);
  const pending = radarState?.outbox || [];
  const syncProblem = radarSyncProblem(pending, syncStatus);

  useEffect(() => {
    const vorher = returnFocusRef?.current || document.activeElement;
    const entsperren = sperreDokumentScroll();
    const frame = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      dialog.scrollTop = 0;
      dialog.querySelector("button")?.focus({ preventScroll: true });
      dialog.scrollTop = 0;
    });
    const taste = (event) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
      if (event.key !== "Tab") return;
      const ziele = focusableElements(dialogRef.current);
      if (!ziele.length) { event.preventDefault(); dialogRef.current?.focus?.(); return; }
      const erstes = ziele[0];
      const letztes = ziele[ziele.length - 1];
      if (event.shiftKey && (document.activeElement === erstes || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault(); letztes.focus();
      } else if (!event.shiftKey && document.activeElement === letztes) {
        event.preventDefault(); erstes.focus();
      }
    };
    document.addEventListener("keydown", taste);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", taste);
      entsperren();
      requestAnimationFrame(() => { if (vorher?.isConnected) vorher.focus?.({ preventScroll: true }); });
    };
  }, [onClose, returnFocusRef]);

  return createPortal(
    <div className="kd-entdecken-layer kd-entdecken-manage-layer" data-testid="entdecken-manage-layer">
      <button type="button" className="kd-sheet-scrim" aria-label="Entdecken verwalten schließen" onClick={onClose} />
      <section ref={dialogRef} className="kd-entdecken-dialog kd-entdecken-manage" role="dialog" aria-modal="true" aria-labelledby="kd-entdecken-manage-title" tabIndex={-1}>
        <header className="kd-entdecken-dialog-kopf">
          <div><span>Persönliche Auswahl</span><h2 id="kd-entdecken-manage-title">Entdecken verwalten</h2></div>
          <button type="button" className="kd-entdecken-schliessen" aria-label="Entdecken verwalten schließen und zurück" onClick={onClose}>×</button>
        </header>
        <div className="kd-entdecken-manage-grid">
          {radarAvailable ? <section>
            <h3>Mein Radar</h3>
            <p>{accountMode ? "Bestätigte Ziele aus deinem Konto." : "Diese Ziele bleiben auf diesem Gerät."}</p>
            {subscriptions.length ? <ul className="kd-entdecken-verwalten-liste">{subscriptions.map((entry) => <li key={entry.targetId}>
                <span><strong>{localRadarTargetLabel(entry, { master })}</strong><small>{entry.syncPending ? "Bestätigung offen" : entry.status === "active" ? "Im Radar" : "Pausiert"} · Österreich</small></span>
                <div>
                  {!entry.syncPending ? <button type="button" onClick={() => onRadarChange?.(entry, entry.status === "active" ? "pause" : "upsert")}>{entry.status === "active" ? "Pausieren" : "Fortsetzen"}</button> : null}
                  {!entry.syncPending ? <button type="button" onClick={() => onRadarChange?.(entry, "remove")}>Aus dem Radar entfernen</button> : null}
                </div>
              </li>)}</ul> : <p className="kd-entdecken-leer">Noch kein Ziel im Radar.</p>}
            {people.length ? <ul className="kd-entdecken-verwalten-liste">{people.map((entry) => <li key={`${entry.personExternalId}|${entry.role}`}>
              <span><strong>{entry.name}</strong><small>{ROLLEN_LABEL[entry.role]} · {entry.syncPending ? "Bestätigung offen" : entry.status === "active" ? "Im Radar" : "Pausiert"}</small></span>
              {onPersonRadarChange && !entry.syncPending ? <div>
                {entry.authority === "local" ? <button type="button" disabled={personBusy} onClick={() => void changePerson(entry, entry.status === "active" ? "pause" : "upsert")}>{entry.status === "active" ? "Pausieren" : "Fortsetzen"}</button> : null}
                <button type="button" disabled={personBusy} onClick={() => void changePerson(entry, "remove")}>Aus dem Radar entfernen</button>
              </div> : <small>Änderung derzeit nicht verfügbar.</small>}
            </li>)}</ul> : null}
            {personError ? <p className="kd-entdecken-fehler" role="alert">{personError}</p> : null}
            {syncProblem ? <RadarSyncProblem problem={syncProblem} onRetry={onRadarPilotSync} /> : null}
          </section> : null}
          <section>
            <h3>Empfehlungen</h3>
            <label className="kd-entdecken-check kd-touch-checkbox"><input type="checkbox" checked={useLibrary} onChange={(event) => onUseLibrary(event.target.checked)} />
              <span><strong>Explizit bewertete Mediathek einbeziehen</strong><small>Nur lesend; ohne neue Profilsignale.</small></span></label>
          </section>
          <section>
            <h3>Blog</h3>
            <p>Deine bestehenden Artikel und Deep-Links bleiben unverändert.</p>
            <button type="button" className="kd-entdecken-primaer" onClick={onBlog}>Blog öffnen</button>
          </section>
        </div>
      </section>
    </div>,
    document.body,
  );
}

function RadarSyncProblem({ problem, onRetry }) {
  if (!problem) return null;
  const copy = ({
    permission: {
      title: "Radar ist für dieses Konto noch nicht freigegeben.",
      detail: "Das offene Ziel bleibt gespeichert und wird nach einer Freigabe automatisch synchronisiert.",
    },
    session: {
      title: "Die Radar-Anmeldung ist nicht mehr gültig.",
      detail: "Das offene Ziel bleibt gespeichert. Melde dich erneut an, damit es synchronisiert werden kann.",
    },
    server: {
      title: "Radar ist auf dem Server derzeit nicht verfügbar.",
      detail: "Das offene Ziel bleibt gespeichert. Du kannst die Synchronisierung später erneut anstoßen.",
    },
    connection: {
      title: "Radar konnte die Verbindung nicht herstellen.",
      detail: "Das offene Ziel bleibt gespeichert. Prüfe die Verbindung und versuche es erneut.",
    },
  })[problem.kind] || {
    title: "Radar konnte die Änderung nicht synchronisieren.",
    detail: "Das offene Ziel bleibt gespeichert.",
  };
  return <div className="kd-entdecken-fehler" role="alert">
    <strong>{copy.title}</strong>
    <span>{copy.detail}</span>
    {problem.retryable && typeof onRetry === "function"
      ? <button type="button" className="kd-entdecken-sekundaer" onClick={() => onRetry()}>Erneut synchronisieren</button>
      : null}
  </div>;
}

function rejectedActionLabel(action) {
  return ({ upsert: "Ins Radar aufnehmen", pause: "Pausieren", remove: "Aus dem Radar entfernen" })[action]
    || "Radarziel ändern";
}

function rejectedReasonText(reason) {
  const value = String(reason || "").toLowerCase();
  if (/target_unavailable|target-unavailable/.test(value)) {
    return "Das Ziel ist auf dem Server nicht mehr in der erwarteten Form verfügbar.";
  }
  if (/quota|limit|too_many|too-many/.test(value)) {
    return "Für dieses Konto ist derzeit kein weiteres aktives Radarziel möglich.";
  }
  if (/forbidden|permission|berechtigung|access/.test(value)) {
    return "Das Konto ist für diese Änderung derzeit nicht berechtigt.";
  }
  if (/invalid|contract|mismatch|drift/.test(value)) {
    return "Die gespeicherten Zieldaten passen nicht mehr zum aktuellen Serververtrag.";
  }
  return "Der Server hat genau diese Änderung abgelehnt; andere Radarziele sind davon nicht automatisch betroffen.";
}

function RadarRejectedChanges({ radarState, onDismiss }) {
  const [busyId, setBusyId] = useState(null);
  const rejected = (radarState?.outbox || []).filter((entry) => entry.status === "rejected");
  if (!rejected.length) return null;
  const dismiss = async (operationId) => {
    if (busyId) return;
    setBusyId(operationId);
    try { await onDismiss?.(operationId); } finally { setBusyId(null); }
  };
  return <section className="kd-radar-ablehnungen" aria-label="Abgelehnte Radaränderungen">
    <h4>Abgelehnte Änderungen</h4>
    <ul>{rejected.map((entry) => <li key={entry.operationId} className="kd-entdecken-fehler">
      <strong>{entry.title || "Unbenanntes Radarziel"}</strong>
      <span>Vorgang: {rejectedActionLabel(entry.action)}</span>
      <span>{rejectedReasonText(entry.reason)}</span>
      {typeof onDismiss === "function" ? <button type="button" className="kd-entdecken-sekundaer"
        disabled={busyId === entry.operationId} onClick={() => void dismiss(entry.operationId)}>
        {busyId === entry.operationId ? "Wird verworfen…" : "Abgelehnte Änderung verwerfen"}
      </button> : null}
    </li>)}</ul>
  </section>;
}

function RecommendationsView({
  streamingEntdecken, streamingKnown, master, profile, useLibrary, selectedServices,
  entdeckenStatus, webDiscoveryFeed, webDiscoveryStatus, dailyVariety, selectionDay,
  recommendationPins, onRecommendationPinToggle, programm, programmInfo, flixpatrolFacts,
}) {
  const [visiblePopularCount, setVisiblePopularCount] = useState(STREAMING_PAGE_PORTION);
  const [availabilityTime, setAvailabilityTime] = useState(() => new Date());
  useEffect(() => {
    const refreshTime = () => {
      if (document.visibilityState !== "hidden") setAvailabilityTime(new Date());
    };
    window.addEventListener("focus", refreshTime);
    document.addEventListener("visibilitychange", refreshTime);
    return () => {
      window.removeEventListener("focus", refreshTime);
      document.removeEventListener("visibilitychange", refreshTime);
    };
  }, []);
  const [offeneEmpfehlungBeschreibung, setOffeneEmpfehlungBeschreibung] = useState(null);
  const [offeneBeliebtBeschreibung, setOffeneBeliebtBeschreibung] = useState(null);
  const selection = useMemo(() => createEntdeckenRecommendations({
    streamingEntdecken, streamingKnown, master, profile, useLibrary, selectedServices,
    entdeckenStatus, webDiscoveryFeed, dailyVariety, selectionDay,
    program: programm, programInfo: programmInfo, flixpatrolFacts,
  }), [dailyVariety, entdeckenStatus, master, profile, selectedServices, selectionDay,
    streamingEntdecken, streamingKnown, useLibrary, webDiscoveryFeed, programm, programmInfo, flixpatrolFacts, availabilityTime]);
  const { personal, popular } = selection;
  const popularPool = selection.popularPool || popular;
  const visiblePopular = popularPool.slice(0, visiblePopularCount);
  const source = (entry) => entry.externalEvidence?.[0] || null;
  const mediaLabel = (entry) => ["series", "serie", "tv_series"].includes(String(entry.type || "").toLowerCase())
    ? "Serie" : "Film";
  const availabilityLabel = (entry) => entry.availability?.market === "cinema"
    ? "Kino Österreich"
    : entry.offerServices?.length ? `Im Angebot bei ${entry.offerServices.join(", ")}`
      : entry.chartServices?.length ? `In den Charts bei ${entry.chartServices.join(", ")}`
      : entry.availability?.service ? `${entry.availability.service} · Streaming`
      : "Streaming Österreich";
  const meta = (entry) => [
    availabilityLabel(entry),
    entry.offerServices?.length && entry.chartServices?.some(service => !entry.offerServices.includes(service))
      ? `Charts: ${entry.chartServices.join(", ")}` : null,
    entry.year, mediaLabel(entry),
  ].filter(Boolean).join(" · ");
  const produktiv = runtimeConfig.appEnvironment === "production";
  const sourceLabel = (entry) => entry.sourceLabel || source(entry)?.sourceLabel || source(entry)?.domain || "Aktuelle Liste";
  const sourceStand = (entry) => {
    const day = entry.popularity?.measuredOn || source(entry)?.retrievedOn;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ""))) return null;
    return formatPresentationDate(day);
  };
  const titleHeading = (entry) => <h3>{source(entry) ? <a className="kd-entdecken-titellink"
    href={source(entry).url} rel="noopener noreferrer" target="_blank"
    aria-label={produktiv ? `${entry.title}: Hintergrund öffnen` : `${entry.title}: Referenz bei ${sourceLabel(entry)} öffnen`}>{entry.title}</a> : entry.title}</h3>;
  const publicPool = [5, 6, VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
    .includes(webDiscoveryFeed?.format);
  /* Abrufstatus und Quellenstand werden getrennt knapp benannt. */
  const feedNotice = entdeckenDailyFeedNotice({ ...webDiscoveryStatus, feed: webDiscoveryFeed });
  const weekMatch = String(webDiscoveryFeed?.isoWeek || "").match(/^(\d{4})-W(\d{2})$/);
  const weekLabel = !produktiv && [5, 6, VERSIONED_DISCOVERY_FEED_FORMAT, FLIXPATROL_DISCOVERY_FEED_FORMAT, FLIXPATROL_DAILY_DISCOVERY_FEED_FORMAT]
    .includes(webDiscoveryFeed?.format)
    && webDiscoveryFeed?.refreshedOn
    ? `Stand: ${formatPresentationDate(webDiscoveryFeed.refreshedOn)}`
    : !produktiv && weekMatch ? `KW ${Number(weekMatch[2])}/${weekMatch[1]}` : null;
  const pinButton = (entry) => {
    const pinned = isEntdeckenPinned(recommendationPins, entry);
    return <button type="button" className={`kd-entdecken-pin${pinned ? " aktiv" : ""}`}
      aria-label={pinned ? `${entry.title} vom Pinboard lösen` : `${entry.title} am Pinboard anpinnen`}
      aria-pressed={pinned} title={pinned ? "Vom Pinboard lösen" : "Am Pinboard anpinnen"}
      onClick={() => onRecommendationPinToggle?.(entry)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill={pinned ? "currentColor" : "none"}
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 4h8l-1 6 3 3v1H6v-1l3-3-1-6Z" /><path d="M12 14v6" />
      </svg>
    </button>;
  };
  return <section className="kd-entdecken-ansicht" aria-labelledby="kd-entdecken-empfehlungen">
    {feedNotice ? <p className="kd-entdecken-pending" role="status">{feedNotice}</p> : null}
    <div className="kd-entdecken-sektionskopf">
      <div><span>Dein Geschmack</span><h2 id="kd-entdecken-empfehlungen">Für mich</h2></div>
      <p>{useLibrary ? "Aus deinem Geschmacksprofil und deinen positiven Bewertungen." : "Aus deinem Geschmacksprofil."} Verfügbar und noch nicht gesehen.</p>
    </div>
    {profile?.beschaedigt ? <p className="kd-entdecken-warnung" role="status">Das Geschmacksprofil ist nicht lesbar. Empfehlungen bleiben vorsichtshalber leer.</p> : null}
    {personal.length ? <div className="kd-entdecken-karten kd-entdecken-auswahlkarten">{personal.map((entry, index) => {
      const hatBeschreibung = Boolean(entry.description);
      const istBeschreibungOffen = hatBeschreibung && offeneEmpfehlungBeschreibung === entry.targetId;
      const beschreibungId = `kd-entdecken-empfehlung-beschreibung-${index}`;
      return <article key={entry.targetId} className="kd-entdecken-hub-karte kd-entdecken-auswahlkarte">
        {pinButton(entry)}
        <span className="kd-entdecken-kicker">Persönliche Passung</span>
        {hatBeschreibung ? <h3><button type="button" className="kd-entdecken-beschreibung-toggle"
          aria-expanded={istBeschreibungOffen} aria-controls={beschreibungId}
          onClick={() => setOffeneEmpfehlungBeschreibung(istBeschreibungOffen ? null : entry.targetId)}>
          <span>{entry.title}</span><span className="kd-entdecken-aufklappzeichen" aria-hidden="true"><IconChevronDown /></span>
        </button></h3> : titleHeading(entry)}
        <p className="kd-entdecken-grund">{entry.reasons[0]}</p>
        {istBeschreibungOffen ? <div id={beschreibungId} className="kd-entdecken-beschreibung">
          <p>{entry.description}</p>
          {descriptionEvidenceLabel(entry) ? <small>{descriptionEvidenceLabel(entry)}</small> : null}
          {source(entry) && publicPool ? <a className="kd-entdecken-quellenlink" href={source(entry).url}
            rel="noopener noreferrer" target="_blank">Quelle ansehen</a> : null}
        </div> : null}
        <small>{meta(entry)}{!produktiv ? ` · Quelle: ${sourceLabel(entry)}${sourceStand(entry) ? ` · Stand ${sourceStand(entry)}` : ""}` : ""}</small>
        {source(entry) && !publicPool ? <a className="kd-entdecken-quellenlink" href={source(entry).url}
          rel="noopener noreferrer" target="_blank">Quelle ansehen</a> : null}
      </article>;
    })}</div> : <p className="kd-entdecken-leer gross">Noch keine persönliche Passung im aktuellen Angebot. Dein Geschmacksprofil und positive Bewertungen helfen bei der Auswahl. Beliebte Titel findest du darunter.</p>}
    <section className="kd-entdecken-weitere" aria-labelledby="kd-entdecken-weitere">
      <div className="kd-entdecken-sektionskopf">
        <div><span>{produktiv ? "In Österreich beliebt" : "Österreichische Quellenliste"}</span><h2 id="kd-entdecken-weitere">Beliebte Titel</h2></div>
        {weekLabel ? <p>{weekLabel}</p> : null}
      </div>
      {visiblePopular.length ? <div id="kd-entdecken-beliebt-karten" className="kd-entdecken-beliebtliste">{visiblePopular.map((entry, index) => {
        const hatBeschreibung = Boolean(entry.description);
        const istBeschreibungOffen = hatBeschreibung && offeneBeliebtBeschreibung === entry.targetId;
        const beschreibungId = `kd-entdecken-beliebt-beschreibung-${index}`;
        return <article key={entry.targetId} className="kd-entdecken-hub-karte kd-entdecken-neutral">
          <div className="kd-entdecken-listeninhalt">
            <span className="kd-entdecken-kicker">{entry.availability?.market === "cinema"
              ? entry.popularity ? "Im Kino beliebt" : "Jetzt im Kino"
              : mediaLabel(entry) === "Serie" ? "Beliebte Serie" : "Beliebter Streamingfilm"}</span>
            {hatBeschreibung ? <h3><button type="button" className="kd-entdecken-beschreibung-toggle"
              aria-expanded={istBeschreibungOffen} aria-controls={beschreibungId}
              onClick={() => setOffeneBeliebtBeschreibung(istBeschreibungOffen ? null : entry.targetId)}>
              <span>{entry.title}</span><span className="kd-entdecken-aufklappzeichen" aria-hidden="true"><IconChevronDown /></span>
            </button></h3> : titleHeading(entry)}
            {istBeschreibungOffen ? <div id={beschreibungId} className="kd-entdecken-beschreibung">
              <p>{entry.description}</p>
              {descriptionEvidenceLabel(entry) ? <small>{descriptionEvidenceLabel(entry)}</small> : null}
              {source(entry) ? <a className="kd-entdecken-quellenlink" href={source(entry).url}
                rel="noopener noreferrer" target="_blank">Quelle ansehen</a> : null}
              {entry.descriptionEvidence?.sourceUrl ? <a className="kd-entdecken-quellenlink" href={entry.descriptionEvidence.sourceUrl}
                rel="noopener noreferrer" target="_blank">Beschreibungsquelle ansehen</a> : null}
            </div> : null}
            <p>{meta(entry)}</p>
            {!produktiv ? <small>Quelle: {sourceLabel(entry)}{sourceStand(entry) ? ` · Stand ${sourceStand(entry)}` : ""}</small> : null}
            {!hatBeschreibung && source(entry) && !publicPool ? <a className="kd-entdecken-quellenlink" href={source(entry).url}
              rel="noopener noreferrer" target="_blank">Quelle ansehen</a> : null}
          </div>
          <div className="kd-entdecken-listenaktionen">
            {pinButton(entry)}
          </div>
        </article>;
      })}</div> : <p className="kd-entdecken-leer gross">Noch keine aktuelle beliebte Liste geladen.</p>}
      <StreamingPageWindow items={popularPool} visible={visiblePopularCount}
        onVisibleChange={setVisiblePopularCount} total={popularPool.length}>
        {() => null}
      </StreamingPageWindow>
    </section>
  </section>;
}

function statusText(status, kind = "work") {
  const person = kind === "person";
  const franchise = kind === "franchise";
  const freeText = kind === "text";
  return ({
    active: freeText ? "Ziel gespeichert." : person ? "Person ist jetzt im Radar." : franchise ? "Reihe ist jetzt im Radar." : "Ziel ist jetzt im Radar.",
    pending: "Ziel lokal gespeichert. Die Bestätigung im Konto steht noch aus; die Suche wurde noch nicht gestartet.",
    confirmed: person ? "Bestätigte Filme oder Serien wurden gespeichert." : "Ein bestätigter Treffer wurde gespeichert.",
    no_change: "Keine neue bestätigte Änderung gefunden.",
    insufficient_evidence: freeText ? "Noch keinen passenden Starttermin gefunden." : person ? "Noch keine ausreichend belegten Filme oder Serien gefunden." : "Noch keine ausreichend belegte Änderung gefunden.",
    busy: "Dieses Ziel wird bereits geprüft.",
    forbidden: "Dieses Ziel kann gerade nicht geprüft werden.",
    unresolved: franchise ? "Die Reihe konnte nicht eindeutig bestätigt werden." : "Die Person konnte nicht eindeutig bestätigt werden.",
    unavailable: "Die Suche ist derzeit nicht verfügbar.",
    provider_error: "Die Suche ist derzeit nicht erreichbar.",
    timeout: "Die Suche hat ihre Zeitgrenze erreicht und wurde nicht wiederholt.",
    invalid_response: "Die Suche lieferte kein verlässliches Ergebnis.",
    storage_error: "Das Ergebnis konnte nicht sicher gespeichert werden.",
  })[status] || "Das Ziel konnte nicht geprüft werden.";
}

function isErrorStatus(status) {
  return ["forbidden", "unresolved", "unavailable", "provider_error", "timeout", "invalid_response", "storage_error"].includes(status);
}

function RadarView({
  radarState, master, streamingKnown, streamingDiscover, accountMode,
  radarPilotEvents = [], radarIdentityProjection = null, syncStatus, radarAutomaticAvailable = false,
  onRadarPilotSync, onRadarPilotReceipt, onRadarTextAdd,
  onRadarRejectedDismiss,
}) {
  const [targetQuery, setTargetQuery] = useState("");
  const [targetAddBusy, setTargetAddBusy] = useState(false);
  const targetAddLockRef = useRef(false);
  const activeRef = useRef(true);
  useEffect(() => { activeRef.current = true; return () => { activeRef.current = false; }; }, []);
  const [message, setMessage] = useState(null);
  const { subscriptions, people } = projectVisibleRadarGoals(radarState);
  const syncProblem = radarSyncProblem(radarState?.outbox, syncStatus);
  const radarDay = radarViennaDay();
  const events = useMemo(() => projectRadarNews(radarPilotEvents, radarDay, radarIdentityProjection), [radarPilotEvents, radarDay, radarIdentityProjection]);
  // Der kontogebundene Feed ist bereits auf aktive eigene Textziele begrenzt,
  // enthält für Altfunde aber bewusst keine erratene Query-Zuordnung.
  const news = useMemo(() => events.map((entry) => Object.freeze({
    entry,
    target: radarSubscriptionForEvent(entry, subscriptions),
    targets: (entry.sourceTargetKeys || []).map(key => radarSubscriptionForEvent({...entry,sourceTargetKey:key},subscriptions)).filter(Boolean),
  })).filter(({ entry, target, targets }) => (entry.kind === "work" && targets.length > 0) || target !== null || (
    accountMode
      && istKontogebundenerTextfund(entry)
      && subscriptions.some((subscription) => (
        subscription.targetType === "text" && subscription.status === "active"
      ))
  )), [accountMode, events, subscriptions]);
  const showSearchStatuses = accountMode
    && radarOperationalStatusVisible(runtimeConfig.appEnvironment);
  const searchStatuses = radarState?.pilot?.searchStatuses;
  const wartetAufErsteSuche = (targetId) => !showSearchStatuses && radarAutomaticAvailable
    && searchStatuses?.some((entry) => entry.targetId === targetId && entry.status === "never");

  const addTarget = async (event) => {
    event.preventDefault();
    if (!targetQuery.trim() || targetQuery.length > 160 || targetAddLockRef.current) return;
    targetAddLockRef.current = true;
    setTargetAddBusy(true);
    setMessage({ status: "saving", text: "Ziel wird gespeichert…" });
    try {
      const result = await onRadarTextAdd?.(targetQuery, { onProgress: (status) => {
        if (activeRef.current && status === "searching") setMessage({ status, text: "Ziel gespeichert. Suche nach passenden Starts…" });
      } });
      if (!activeRef.current) return;
      const prefix = result?.saved && !["active", "pending"].includes(result.status) ? "Ziel bleibt gespeichert. " : "";
      setMessage({ status: result?.status, text: prefix + statusText(result?.status, "text") });
      if (result?.saved || ["active", "pending"].includes(result?.status)) setTargetQuery("");
    } catch {
      if (activeRef.current) setMessage({ status: "storage_error", text: statusText("storage_error") });
    } finally { targetAddLockRef.current = false; if (activeRef.current) setTargetAddBusy(false); }
  };
  return <section className="kd-entdecken-ansicht" aria-labelledby="kd-entdecken-radar">
    <div className="kd-entdecken-einleitung">
      <div><span>Deine Starttermine</span><h2 id="kd-entdecken-radar">Mein Radar</h2></div>
      <p>{radarAutomaticAvailable
        ? "Dein Radar sucht nach dem Speichern und hält aktive Ziele automatisch auf dem Laufenden."
        : accountMode
          ? "Deine Ziele bleiben gespeichert; die automatische Prüfung ist für dieses Konto derzeit nicht verfügbar."
          : "Deine Ziele bleiben auf diesem Gerät; eine automatische Prüfung ist im Gastmodus nicht verfügbar."} Neuigkeiten zeigen passende Werke mit Titel, Startdatum und Kategorie. Eine erkannte Plattform steht dabei.</p>
    </div>
    <article className="kd-entdecken-panel kd-radar-zielsuche">
      <h3>Ins Radar aufnehmen</h3>
      <form className="kd-entdecken-formzeile" onSubmit={addTarget}>
        <label htmlFor="kd-radar-target-search">Wonach soll dein Radar suchen?</label>
        <input id="kd-radar-target-search" type="search" value={targetQuery} maxLength={160} disabled={targetAddBusy}
          autoComplete="off" spellCheck={false} placeholder="Person, Reihe, Titel oder Thema"
          onChange={(event) => { setTargetQuery(event.target.value); setMessage(null); }} />
        <small>Dein Suchtext bleibt unter „Meine Ziele“. Gefundene Werke erscheinen unter „Neuigkeiten“.</small>
        <button type="submit" className="kd-entdecken-primaer"
          disabled={targetAddBusy || !targetQuery.trim()}>{targetAddBusy ? message?.status === "searching" ? "Suche läuft…" : "Wird gespeichert…" : "Ins Radar aufnehmen"}</button>
      </form>
    </article>
    {message ? <p className={isErrorStatus(message.status) ? "kd-entdecken-fehler" : "kd-entdecken-pending"}
      role={isErrorStatus(message.status) ? "alert" : "status"}>{message.text}</p> : null}
    <div className="kd-entdecken-radar-grid">
      <article className="kd-entdecken-panel">
        <h3>Meine Ziele</h3>
        {!subscriptions.length && !people.length ? <p className="kd-entdecken-leer">Noch kein Ziel im Radar.</p> : null}
        {subscriptions.length ? <ul>{subscriptions.map((entry) => <li key={entry.targetId}>
          <strong>{localRadarTargetLabel(entry, { master, streamingKnown, streamingDiscover })}</strong>
          <span>{entry.syncPending ? "Bestätigung offen" : entry.status === "active" ? "Im Radar" : "Pausiert"}{entry.targetType === "text" ? " · Freitext" : ` · ${entry.targetType === "franchise" ? "Reihe" : entry.targetType === "series" ? "Serie" : "Film"}`}</span>
          {wartetAufErsteSuche(entry.targetId) ? <span className="kd-radar-suchstatus">Wird bei einem nächsten Radar-Lauf geprüft.</span> : null}
          {showSearchStatuses ? <span className="kd-radar-suchstatus">{radarSearchStatusLabel(searchStatuses, entry.targetId)}</span> : null}
        </li>)}</ul> : null}
        {people.length ? <ul>{people.map((entry) => <li key={`${entry.personExternalId}|${entry.role}`}>
          <strong>{entry.name}</strong><span>{ROLLEN_LABEL[entry.role]} · {entry.syncPending ? "Bestätigung offen" : entry.status === "active" ? "Im Radar" : "Pausiert"}</span>
          {wartetAufErsteSuche(createPersonRadarTargetId(entry.personExternalId, entry.role)) ? <span className="kd-radar-suchstatus">Wird bei einem nächsten Radar-Lauf geprüft.</span> : null}
          {showSearchStatuses ? <span className="kd-radar-suchstatus">{radarSearchStatusLabel(searchStatuses, createPersonRadarTargetId(entry.personExternalId, entry.role))}</span> : null}
        </li>)}</ul> : null}
        <RadarRejectedChanges radarState={radarState} onDismiss={onRadarRejectedDismiss} />
        {syncProblem ? <RadarSyncProblem problem={syncProblem} onRetry={onRadarPilotSync} /> : null}
      </article>
      <article className="kd-entdecken-panel">
        <h3>Neuigkeiten</h3>
        {news.length ? <ul className="kd-radar-neuigkeiten">{news.map(({ entry, target, targets }) => <li key={entry.eventVersionId} className="kd-radar-neuigkeit">
          <h4 className="kd-radar-neuigkeit-titel">{entry.title}</h4>
          {entry.kind === "work" ? <span className="kd-radar-neuigkeit-meta">{entry.starts.length} {entry.starts.length === 1 ? "Starttermin" : "getrennte Starts"}</span> : <span className="kd-radar-neuigkeit-meta">{entry.date
            ? formatPresentationDate(entry.date, { fallback: entry.date })
            : "Datum nicht verfügbar"}{entry.identityUnresolved ? " · Zuordnung offen" : ""} · {entry.kind === "season" ? `Staffel · ${entry.dateLabel || "Starttermin"}` : ereignisLabel(entry)}{sichtbarePlattform(entry.platform) ? ` · ${sichtbarePlattform(entry.platform)}` : ""}</span>}
          <span className="kd-radar-neuigkeit-herkunft">Gefunden für: {entry.kind === "work" && targets.length ? targets.map(t => localRadarTargetLabel(t, { master, streamingKnown, streamingDiscover })).join(", ") : target
            ? localRadarTargetLabel(target, { master, streamingKnown, streamingDiscover })
            : "Zuordnung nicht verfügbar"}</span>
          {entry.kind === "work" ? <RadarStableStarts starts={entry.starts} /> : null}
          {entry.kind === "season" ? <details className="kd-radar-folgen">
            <summary>{entry.episodes.length} {entry.episodes.length === 1 ? "Folge" : "Folgen"} anzeigen</summary>
            <ol>{entry.episodes.map((episode) => <li key={episode.eventVersionId}>
              <strong>Folge {episode.episodeNumber}{episode.episodeTitle ? ` · ${episode.episodeTitle}` : ""}</strong>
              <span>{formatPresentationDate(episode.date, { fallback: episode.date })}{episode.region === "AT" ? " · Österreich" : episode.region === "global" ? " · weltweit" : ""}{sichtbarePlattform(episode.platform) ? ` · ${sichtbarePlattform(episode.platform)}` : ""}</span>
            </li>)}</ol>
          </details> : null}
        </li>)}</ul> : <p className="kd-entdecken-leer">Noch keine belegte Neuigkeit. Dein Radar zeigt hier gefundene Starttermine.</p>}
      </article>
    </div>
  </section>;
}

export function EntdeckenTab({
  blogProps, fokusId, radarState, datenKontextKey = "local", entdeckenStatus = {}, master = [],
  streamingKnown = null, streamingDiscover = null, selectedServices = [], accountMode = false,
  webDiscoveryFeed = null, webDiscoveryStatus = null, dailyVariety = false, calendarDay = null,
  radarAvailable = false,
  radarPilotEvents = [], radarIdentityProjection = null, syncStatus = "idle", radarAutomaticAvailable = false,
  onRadarPilotSync, onRadarPilotReceipt, onRadarTextAdd,
  onRadarRejectedDismiss,
  personRadarAvailable = false, onPersonRadarAdd, onPersonRadarChange,
  onRadarChange, onRadarPreview,
  recommendationPins = [], onRecommendationPinToggle,
  programm = null, programmInfo = null, flixpatrolFacts = [],
}) {
  const [ansicht, setAnsicht] = useState(fokusId ? "meinungen" : "empfehlungen");
  const [manageOffen, setManageOffen] = useState(false);
  const [useLibrary, setUseLibrary] = useState(true);
  const [profileState, setProfileState] = useState(() => ({ key: null, value: null }));
  const profile = profileState.key === datenKontextKey ? profileState.value : null;
  const [selectionDay] = useState(() => calendarDay || localCalendarDay());
  const manageButtonRef = useRef(null);
  useEffect(() => {
    let aktiv = true;
    setProfileState({ key: datenKontextKey, value: null });
    ladeProfil().then((value) => {
      if (aktiv) setProfileState({ key: datenKontextKey, value });
    });
    return () => { aktiv = false; };
  }, [datenKontextKey]);
  useEffect(() => { if (fokusId) setAnsicht("meinungen"); }, [fokusId]);
  useEffect(() => {
    if (!radarAvailable && ansicht === "radar") setAnsicht("empfehlungen");
  }, [ansicht, radarAvailable]);
  const closeManage = useCallback(() => setManageOffen(false), []);
  const openBlog = useCallback(() => { setManageOffen(false); setAnsicht("meinungen"); }, []);
  const sichtbareAnsichten = radarAvailable
    ? ANSICHTEN : ANSICHTEN.filter(([id]) => id !== "radar");

  return <section className="kd-entdecken" data-testid="entdecken-tab">
    <div className="kd-entdecken-toolbar">
      <nav className="kd-entdecken-tabs" aria-label="Entdecken-Ansichten">
        {sichtbareAnsichten.map(([id, label]) => <button key={id} type="button" aria-current={ansicht === id ? "page" : undefined}
          className={ansicht === id ? "aktiv" : ""} onClick={() => setAnsicht(id)}>{label}</button>)}
        <button ref={manageButtonRef} type="button" className="kd-entdecken-verwalten" aria-label="Entdecken verwalten"
          title="Entdecken verwalten" onClick={() => setManageOffen(true)}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6" />
          </svg>
        </button>
      </nav>
    </div>
    {ansicht === "empfehlungen" ? <RecommendationsView streamingEntdecken={streamingDiscover} streamingKnown={streamingKnown}
      master={master} profile={profile} useLibrary={useLibrary} selectedServices={selectedServices}
      entdeckenStatus={entdeckenStatus} webDiscoveryFeed={webDiscoveryFeed} webDiscoveryStatus={webDiscoveryStatus}
      dailyVariety={dailyVariety} selectionDay={selectionDay} recommendationPins={recommendationPins}
      onRecommendationPinToggle={onRecommendationPinToggle} programm={programm} programmInfo={programmInfo}
      flixpatrolFacts={flixpatrolFacts} /> : null}
    {radarAvailable && ansicht === "radar" ? <RadarView key={datenKontextKey} radarState={radarState} master={master} streamingKnown={streamingKnown}
      streamingDiscover={streamingDiscover} accountMode={accountMode} onRadarPreview={onRadarPreview}
      radarPilotEvents={radarPilotEvents} radarIdentityProjection={radarIdentityProjection} syncStatus={syncStatus} onRadarPilotSync={onRadarPilotSync}
      radarAutomaticAvailable={radarAutomaticAvailable} onRadarPilotReceipt={onRadarPilotReceipt}
      onRadarTextAdd={onRadarTextAdd}
      onRadarRejectedDismiss={onRadarRejectedDismiss}
      personRadarAvailable={personRadarAvailable} onPersonRadarAdd={onPersonRadarAdd} /> : null}
    {ansicht === "meinungen" ? <div data-entdecken-ansicht="blog"><BlogTab key={datenKontextKey} {...blogProps} fokusId={fokusId} /></div> : null}
    {manageOffen ? <ManageDialog radarState={radarState}
      master={master} useLibrary={useLibrary} accountMode={accountMode} radarAvailable={radarAvailable} onUseLibrary={setUseLibrary}
      onRadarChange={onRadarChange} onPersonRadarChange={onPersonRadarChange}
      syncStatus={syncStatus} onRadarPilotSync={onRadarPilotSync}
      onBlog={openBlog} onClose={closeManage} returnFocusRef={manageButtonRef} /> : null}
  </section>;
}
