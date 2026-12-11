import { useState, useMemo, useEffect, useRef, useId } from "react";
import { useRemoteStorageValue } from "../controllers/useRemoteStorageValue.js";
import { T, btnStyle, inputStyle } from "../lib/tokens.js";
import { norm } from "../lib/match.js";
import { istImAbo } from "../lib/kinos.js";
import { store, K } from "../services/storage.js";
import { ERROR_CODES } from "../services/errors.js";
import { IconDelete, KinoTicket } from "../components/ui.jsx";
import { FilmCard } from "../components/FilmCard.jsx";
import { KinoLinks } from "../components/KinoLinks.jsx";
import { FilmForm } from "../components/EintragForm.jsx";
import { filmwissenRechercheKennung } from "../lib/filmwissen.js";
import { formatiereTermin } from "../lib/programm.js";
import {
  darfKinoManuellVerknuepfen, filtereAktiveKinoPins, kinoIdFuerNeuenEintrag, ordneKinoprogrammFilmZu,
} from "../lib/libraryProjection.js";
import { rankKinoProgramRecommendations } from "../lib/kinoRecommendations.js";
import { formatPresentationDate } from "../lib/presentationDate.js";
import { KINO_GENRE_FACTS } from "../data/kinoGenreFacts.js";
import {
  createKinoGenreFactsIndex,
  kinoGenreMatches,
  kinoGenreOptions,
  projectKinoGenres,
} from "../lib/kinoGenres.js";
import "../styles/kino-filter.css";

/* ================= KINO (Dashboard) =================
   Programmquellen: public/programm.json (Job) · Nonstop-HTML-Import ·
   Snapshot-Import. Suche + Filter (Kino / Tag / Abo / Fassung) wirken
   auf BEIDE Sektionen — Treffer und "Läuft auch". */

const tagKey = (s) => { const m = /(\d{1,2})\.(\d{1,2})\./.exec(String(s)); return m ? m[1] + "." + m[2] + "." : null; };
const tagLabel = (s, key) => {
  const text = String(s || "").trim();
  const position = text.indexOf(key);
  const wochentag = position > 0 ? text.slice(0, position).replace(/[\s,]+$/, "") : "";
  return wochentag ? `${wochentag}, ${key}` : key;
};

export function KinoTab({
  programm, progStand, master, kinoMatches, restSichtbar,
  zeitgrenze, saveZeitgrenze, zeigeAlles, setZeigeAlles,
  expandedId, setExpandedId, updateFilm, addFilm, badgeFuer, loading,
  addFilmMitPrognose, vorbewertungAktiv = false, prognoseLaufId = null,
  prognoseSperrgrund = null, prognoseFehler = {}, aktuelleProfilVersion = null,
  onPrognoseErstellen, onPrognoseStatus,
  filmwissenAktiv = false, filmwissenRechercheAktiv = false,
  filmwissenProFilm = {}, filmwissenRechercheLaufId = null,
  onFilmwissenLaden, onFilmwissenRecherchieren,
  kinoPins = [], toggleKinoPin, datenGesperrt = false,
  programmInfo = null, angemeldet = false, autorName,
  geschmacksprofil = null,
  kinoGenreFacts = KINO_GENRE_FACTS,
  fokusTreffer = null, onFokusVerbraucht,
}) {
  const bereichRef = useRef(null);
  const filterPanelId = useId();
  const istGepinnt = (t, z) => kinoPins.some((p) => p.t === t && p.z === z);
  /* Pins chronologisch: Monat/Tag/Uhrzeit aus dem Terminstring */
  const pinSort = (p) => {
    const d = /(\d{1,2})\.(\d{1,2})\./.exec(String(p.z));
    const u = /(\d{1,2}):(\d{2})/.exec(String(p.z));
    return (d ? Number(d[2]) * 1000000 + Number(d[1]) * 10000 : 99999999) + (u ? Number(u[1]) * 100 + Number(u[2]) : 0);
  };
  const pinsSortiert = filtereAktiveKinoPins(kinoPins, programm).sort((a, b) => pinSort(a) - pinSort(b));
  const [sucheK, setSucheK] = useState("");
  const [kinoF, setKinoF] = useState("");
  const [tagF, setTagF] = useState(null);
  const [aboFilter, setAboFilter] = useState("alle"); // "alle" | "nonstop" | "kein" (Nonstop-Abo)
  const aboLabel = { alle: "Abo: alle", nonstop: "Nur NonStop", kein: "Kein NonStop" }[aboFilter];
  const aboCycle = () => setAboFilter((v) => (v === "alle" ? "nonstop" : v === "nonstop" ? "kein" : "alle"));
  const [fassungF, setFassungF] = useState(null);
  const [genreF, setGenreF] = useState("");
  const [zeigeMehr, setZeigeMehr] = useState(false);
  /* Filtermenü auf/zu — Default ZUGEKLAPPT. Die Filterzeile bleibt sichtbar.
     Seit Etappe 3 eine dauerhafte Sicht-Präferenz im Datentopf (vorher nur
     sessionStorage): so überlebt sie den App-Neustart und wandert bei
     angemeldetem Konto auf die anderen Geräte mit. */
  const [filterMenueOffen, setFilterMenueOffen] = useState(false);
  const filterMenueOffenRef = useRef(filterMenueOffen);
  filterMenueOffenRef.current = filterMenueOffen;
  useRemoteStorageValue(K.filterKino, (value) => {
    filterMenueOffenRef.current = value === "1";
    setFilterMenueOffen(value === "1");
  });
  useEffect(() => {
    let aktiv = true;
    store.get(K.filterKino).then((r) => {
      if (aktiv && r?.value === "1") {
        filterMenueOffenRef.current = true;
        setFilterMenueOffen(true);
      }
    }).catch(() => {});
    return () => { aktiv = false; };
  }, []);
  const toggleFilterMenue = () => {
    const nv = !filterMenueOffenRef.current;
    filterMenueOffenRef.current = nv;
    setFilterMenueOffen(nv);
    store.set(K.filterKino, nv ? "1" : "0").catch(() => {});
  };
  useEffect(() => {
    if (!fokusTreffer) return undefined;
    setSucheK(fokusTreffer.titel || "");
    setKinoF(""); setTagF(null); setAboFilter("alle"); setFassungF(null); setGenreF("");
    setZeigeMehr(true);
    if (fokusTreffer.art === "film") setExpandedId("k" + fokusTreffer.ref);
  }, [fokusTreffer, setExpandedId]);
  useEffect(() => {
    if (!fokusTreffer) return undefined;
    let zweiterFrame = 0;
    const ersterFrame = requestAnimationFrame(() => {
      zweiterFrame = requestAnimationFrame(() => {
        const schluessel = `${fokusTreffer.art}:${fokusTreffer.ref}`;
        const ziel = [...(bereichRef.current?.querySelectorAll("[data-kino-suchtreffer]") || [])]
          .find((element) => element.dataset.kinoSuchtreffer === schluessel);
        if (!ziel) return;
        ziel.focus({ preventScroll: true });
        ziel.scrollIntoView?.({ behavior: "auto", block: "center" });
        onFokusVerbraucht?.();
      });
    });
    return () => { cancelAnimationFrame(ersterFrame); cancelAnimationFrame(zweiterFrame); };
    // Der Inline-Callback aus App darf den Effekt nicht bei jedem
    // Eltern-Render erneut auslösen.
    // Fehlende Ziele bleiben ausstehend. Neue Daten erlauben einen neuen
    // Zustellversuch; ohne Datenänderung gibt es weder Timer noch RAF-Schleife.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fokusTreffer, kinoMatches, restSichtbar, geschmacksprofil, programm]);

  /* Verfügbare Kinos / Tage / Fassungen aus den Daten ableiten */
  const alleProg = useMemo(() => [...kinoMatches.matched.map((m) => m.prog), ...kinoMatches.rest], [kinoMatches]);
  const genreFactsIndex = useMemo(() => createKinoGenreFactsIndex(kinoGenreFacts), [kinoGenreFacts]);
  const genres = useMemo(() => kinoGenreOptions(alleProg, genreFactsIndex), [alleProg, genreFactsIndex]);
  const genresFuer = (pf) => projectKinoGenres(pf, genreFactsIndex);
  const kinos = useMemo(() => [...new Set(alleProg.flatMap((pf) => pf.k || []))].sort((a, b) => a.localeCompare(b, "de")), [alleProg]);
  const tage = useMemo(() => {
    const gesehen = new Map(); // key -> { sortwert, label }
    for (const pf of alleProg) for (const z of pf.z || []) {
      const k = tagKey(z);
      if (k && !gesehen.has(k)) {
        const [t, m] = k.split(".").map(Number);
        gesehen.set(k, { sortwert: m * 100 + t, label: tagLabel(z, k) });
      }
    }
    return [...gesehen.entries()]
      .sort((a, b) => a[1].sortwert - b[1].sortwert)
      .map(([key, wert]) => ({ key, label: wert.label }));
  }, [alleProg]);
  const fassungenDa = useMemo(() => alleProg.some((pf) => pf.f), [alleProg]);

  /* Alle terminbezogenen Filter schneiden dieselbe Vorstellungsliste. Das
     ✓Abo-Suffix bewahrt beim normalisierten film.at-Format das urspruengliche
     vorstellungsbezogene im_abo; bei Altformaten bleibt der Filmwert der
     sichere Fallback. */
  const zeitenGefiltert = (pf) => {
    let z = pf.z || [];
    if (tagF) z = z.filter((s) => tagKey(s) === tagF);
    if (kinoF) {
      const nurKino = z.filter((s) => s.includes(kinoF));
      const hatExpliziteKinoangabe = z.some((s) => (pf.k || []).some((kino) => s.includes(kino)));
      // Nur echte Zuordnungen akzeptieren. Ausschließlich bei Altformaten ganz
      // ohne Kino im Terminstring bleibt der bisherige sichere Fallback aktiv.
      if (nurKino.length || hatExpliziteKinoangabe) z = nurKino;
    }
    if (fassungF) {
      const hatExpliziteFassungen = (pf.z || []).some((s) => /\((?:OmU|OV|DF)\)/.test(String(s)));
      if (hatExpliziteFassungen) z = z.filter((s) => String(s).includes(`(${fassungF})`));
      else if (!String(pf.f || "").includes(fassungF)) z = [];
    }
    if (aboFilter !== "alle") {
      const hatAboMarker = (pf.z || []).some((s) => String(s).includes("✓Abo"));
      z = z.filter((s) => {
        const imAbo = hatAboMarker ? String(s).includes("✓Abo")
          : typeof pf.im_abo === "boolean" ? pf.im_abo
            : (pf.k || []).filter((kino) => String(s).includes(kino)).some(istImAbo);
        return aboFilter === "nonstop" ? imAbo : !imAbo;
      });
    }
    if (!zeigeAlles) {
      const grenze = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(zeitgrenze || "");
      const grenzMinuten = grenze ? Number(grenze[1]) * 60 + Number(grenze[2]) : 14 * 60;
      z = z.filter((s) => {
        const uhrzeit = /(\d{1,2}):(\d{2})/.exec(String(s));
        return !!uhrzeit && Number(uhrzeit[1]) * 60 + Number(uhrzeit[2]) >= grenzMinuten;
      });
    }
    return z;
  };
  /* Ein Programm-Film gegen alle aktiven Filter (Suche separat pro Sektion).
     Datum + Kino müssen bei explizit zugeordneten Terminen auf DIESELBE
     Vorstellung zeigen; zwei unabhängig passende Metadaten reichen nicht. */
  const passtFilter = (pf) => {
    if (kinoF && !(pf.k || []).includes(kinoF)) return false;
    if ((kinoF || tagF || aboFilter !== "alle" || fassungF || !zeigeAlles) && zeitenGefiltert(pf).length === 0) return false;
    if (!kinoGenreMatches(pf, genreF, genreFactsIndex)) return false;
    return true;
  };
  /* Nächster Termin (früheste noch anstehende Vorstellung) als Sortierwert —
     chronologische Programm-Reihenfolge: nächster oben, weitester unten.
     Jahres-Rollover (Dez->Jan) wird berücksichtigt. */
  const terminWert = (zeiten) => {
    const jetzt = Date.now(); const jahr = new Date().getFullYear();
    let min = Infinity;
    for (const s of zeiten || []) {
      const md = /(\d{1,2})\.(\d{1,2})\./.exec(s); if (!md) continue;
      const hm = /(\d{1,2}):(\d{2})/.exec(s);
      const mk = (y) => new Date(y, Number(md[2]) - 1, Number(md[1]), hm ? Number(hm[1]) : 0, hm ? Number(hm[2]) : 0).getTime();
      let t = mk(jahr); if (t < jetzt - 2 * 86400000) t = mk(jahr + 1);
      if (t < min) min = t;
    }
    return min;
  };
  const nachTermin = (za, zb) => terminWert(za) - terminWert(zb);

  const nq = norm(sucheK);
  // Chronologisch — nächster Termin oben, wie das übrige Programm.
  const matchedGefiltert = useMemo(() =>
    kinoMatches.matched.filter(({ prog, film }) =>
      passtFilter(prog) && (!nq || norm(prog.t).includes(nq) || norm(film.titel).includes(nq) || norm(film.originaltitel || "").includes(nq)))
      .sort((a, b) => nachTermin(zeitenGefiltert(a.prog), zeitenGefiltert(b.prog))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kinoMatches, kinoF, tagF, aboFilter, fassungF, genreF, genreFactsIndex, nq, zeigeAlles, zeitgrenze]);
  const kinoEmpfehlungen = useMemo(() => rankKinoProgramRecommendations({
    programEntries: restSichtbar.map((pf) => ({
      ...pf,
      g: projectKinoGenres(pf, genreFactsIndex).map((genre) => genre.label),
    })),
    programArchived: programm?.status?.archiviert === true,
    programExpired: programmInfo?.abgelaufen === true,
    profile: geschmacksprofil,
    master,
  }), [geschmacksprofil, master, programm?.status?.archiviert, programmInfo?.abgelaufen, restSichtbar, genreFactsIndex]);
  const kinoEmpfehlungsIds = useMemo(
    () => new Set(kinoEmpfehlungen.map((entry) => String(entry.filmAtId))),
    [kinoEmpfehlungen],
  );
  const restNeutralGesamt = useMemo(
    () => kinoMatches.rest.filter((pf) => !kinoEmpfehlungsIds.has(String(pf.film_at_id))).length,
    [kinoMatches.rest, kinoEmpfehlungsIds],
  );
  const empfohleneGefiltert = useMemo(() => kinoEmpfehlungen.filter(({ program: pf }) => (
    passtFilter(pf) && (!nq || norm(pf.t).includes(nq))
  )).sort((a, b) => nachTermin(zeitenGefiltert(a.program), zeitenGefiltert(b.program))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [kinoEmpfehlungen, kinoF, tagF, aboFilter, fassungF, genreF, genreFactsIndex, nq, zeigeAlles, zeitgrenze]);
  const restGefiltert = useMemo(() =>
    restSichtbar.filter((pf) => !kinoEmpfehlungsIds.has(String(pf.film_at_id))
      && passtFilter(pf) && (!nq || norm(pf.t).includes(nq)))
      .sort((a, b) => nachTermin(zeitenGefiltert(a), zeitenGefiltert(b))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [restSichtbar, kinoEmpfehlungsIds, kinoF, tagF, aboFilter, fassungF, genreF, genreFactsIndex, nq, zeigeAlles, zeitgrenze]);

  const programmFilterAktiv = Boolean(kinoF || tagF || aboFilter !== "alle" || fassungF || genreF);
  const filterAktiv = Boolean(sucheK || programmFilterAktiv);
  const tagAuswahl = tage.find((tag) => tag.key === tagF);
  const programmFilterStatus = [
    tagF ? `Datum ${tagAuswahl?.label || tagF}` : "",
    kinoF ? `Kino ${kinoF}` : "",
    aboFilter !== "alle" ? aboLabel : "",
    fassungF ? `Fassung ${fassungF}` : "",
    genreF ? `Genre ${genres.find((genre) => genre.key === genreF)?.label || genreF}` : "",
  ]
    .filter(Boolean).join(" · ");
  const resetProgrammfilter = () => {
    setKinoF(""); setTagF(null); setAboFilter("alle"); setFassungF(null); setGenreF("");
  };
  // Beim Reset bleibt die gespeicherte Uhrzeit erhalten, ihre Einschränkung
  // wird fuer das gesamte Kinoprogramm geloest.
  const aktiveFilterAnzahl = [kinoF, tagF, aboFilter !== "alle", fassungF, genreF, sucheK, !zeigeAlles].filter(Boolean).length;
  const resetAlleFilter = () => {
    resetProgrammfilter();
    setSucheK("");
    setZeigeAlles(true);
  };

  return (
    <section ref={bereichRef} className="kd-kino-tab">
      {programm?.status?.archiviert && (
        <p className="kd-inline-meldung" role="status">
          <strong>Archiviertes Offline-Beispiel.</strong> Die Termine sind synthetisch und zeigen kein aktuelles Kinoprogramm.
        </p>
      )}
      {/* Maschinenlesbarer Diagnoseanker: hält Datenzustands-Regressionen und
          Support-Ausgaben möglich, ohne den technischen Stand als sichtbare
          Release-Funktion in den Kino-Inhalt zu setzen. */}
      <div className="kd-kino-status-anker kd-visually-hidden" aria-hidden="true">
        {progStand ? (
          <span>
            Stand {formatPresentationDate(progStand, { includeTime: true })}
            {programmInfo?.variante === "demo" ? " · Demo-Schnappschuss" : ""}
            {programmInfo?.abgelaufen ? " · abgelaufen" : ""}
            {programmInfo?.ausCache ? " · aus dem Browser-Speicher, nicht neu geladen" : ""}
            {programm?.quelle_hinweis ? " · " + programm.quelle_hinweis : ""}
          </span>
        ) : programm ? <span>Stand unbekannt</span> : null}
      </div>

      {/* ---- Angepinnte Termine (überleben Programm-Refreshs, Boot räumt Vergangenes auf) ---- */}
      {pinsSortiert.length > 0 && (
        <div className="kd-kino-pins">
          <div className="kd-kino-pins-kopf">
            Angepinnt ({pinsSortiert.length})
          </div>
          {pinsSortiert.map((p) => (
            <div key={p.t + "|" + p.z} className="kd-kino-pin">
              <button type="button" className="kd-kino-pin-ziel" onClick={() => setSucheK(p.t)} title="Im Programm zu diesem Film springen">
                <span className="kd-kino-pin-titel">
                  {p.t}
                  {p.j && !String(p.t).includes(String(p.j)) ? <span className="kd-kino-pin-jahr"> ({p.j})</span> : null}
                </span>
                <span className="kd-kino-pin-meta">{formatiereTermin(p.z)}</span>
              </button>
              <button type="button" onClick={() => toggleKinoPin(p.t, p.j, p.z)} title="Pin lösen" aria-label={`Pin für ${p.t} lösen`} className="kd-kino-pin-loeschen kd-del">
                <IconDelete size={15} />
              </button>
            </div>
          ))}
        </div>
      )}

      {!programm && loading !== "programm" && (
        <div style={{ background: T.saalHoch, borderRadius: 6, padding: "16px 18px", fontSize: 14, color: T.rauch, lineHeight: 1.6 }}>
          {datenGesperrt ? (
            <><strong style={{ color: T.wolfram }}>Datenbankzugang nicht eingerichtet.</strong> Melde dich an und öffne Settings → Verbindung wiederherstellen.</>
          ) : programmInfo?.code === ERROR_CODES.NO_DEMO_DATA ? (
            /* Kein Fehler, sondern ein ehrlicher Zwischenstand: die Demo-Zeile
               ist in der Datenbank noch nicht veröffentlicht. */
            <><strong style={{ color: T.wolfram }}>Für den öffentlichen Zugang sind noch keine Beispieldaten veröffentlicht.</strong> Das laufende Kinoprogramm siehst du nach der Anmeldung unter Settings → Konto.</>
          ) : programmInfo?.code === ERROR_CODES.INVALID_KEY ? (
            <><strong style={{ color: T.wolfram }}>Der Datenbankzugang wird nicht akzeptiert.</strong> Öffne Settings → Verbindung wiederherstellen. Eine erneute Anmeldung allein behebt diesen Fehler nicht.</>
          ) : programmInfo?.anmeldungNoetig ? (
            <><strong style={{ color: T.wolfram }}>Für das laufende Kinoprogramm ist eine Anmeldung nötig.</strong> Melde dich unter Settings → Konto an. Ohne Anmeldung zeigt die App den Demo-Schnappschuss — der steht für diesen Zugang gerade nicht bereit.</>
          ) : programmInfo?.fehler ? (
            <>
              <strong style={{ color: T.wolfram }}>Kinoprogramm konnte nicht geladen werden.</strong> {programmInfo.fehler} Unter Settings → Verbindung wiederherstellen kannst du den Datenbankzugang prüfen oder den Katalog neu laden.
              {!angemeldet && " Als Gast siehst du ohnehin nur den Demo-Schnappschuss; angemeldet käme das laufende Programm."}
            </>
          ) : (
            <>Noch kein Kinoprogramm geladen. Öffne Settings → Verbindung wiederherstellen.</>
          )}
        </div>
      )}

      {programm && (
        <>
          {/* Datum und Kino bleiben primär sichtbar; die Textsuche gehört
              der globalen Suche. Ihr Fokusauftrag nutzt weiterhin sucheK. */}
          <div className={`kd-kino-programmfilter${programmFilterAktiv ? " aktiv" : ""}`} role="group" aria-label="Kinoprogramm filtern">
            <label>
              <span>Datum</span>
              <select aria-label="Datum im Kinoprogramm" value={tagF || ""} onChange={(e) => setTagF(e.target.value || null)}>
                <option value="">Datum</option>
                {tage.map((tag) => <option key={tag.key} value={tag.key}>{tag.label}</option>)}
              </select>
            </label>
            <label>
              <span>Kino</span>
              <select aria-label="Kino im Kinoprogramm" value={kinoF} onChange={(e) => setKinoF(e.target.value)}>
                <option value="">Alle Kinos</option>
                {kinos.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </label>
            <span className="kd-kino-programmfilter-status" role="status" aria-live="polite">
              {programmFilterStatus || "Alle Programmtage und Kinos"}
            </span>
          </div>

          <div data-tour="kino-filter" className="kd-kino-zusatzfilter">
            <div className="kd-kino-filterzeile">
              <button type="button" className="kd-kino-filter-toggle" onClick={toggleFilterMenue}
                aria-expanded={filterMenueOffen} aria-controls={filterPanelId}>
                <span aria-hidden="true">{filterMenueOffen ? "▾ " : "▸ "}</span>
                Filter{aktiveFilterAnzahl > 0 ? ` · ${aktiveFilterAnzahl}` : ""}
              </button>
              {aktiveFilterAnzahl > 0 && (
                <button type="button" onClick={resetAlleFilter}>Filter zurücksetzen</button>
              )}
            </div>
            {(sucheK || !zeigeAlles) && (
              <p className="kd-kino-filterhinweis" role="status">
                {[sucheK ? `Suchfokus: ${sucheK}` : "", !zeigeAlles ? `Kinoprogramm: ab ${zeitgrenze}` : ""].filter(Boolean).join(" · ")}
              </p>
            )}
            <div id={filterPanelId} hidden={!filterMenueOffen} className="kd-kino-filterpanel">
              <div className="kd-kino-filteroptionen" role="group" aria-label="Abo und Fassung">
                <button type="button" aria-pressed={aboFilter !== "alle"} onClick={aboCycle}>{aboLabel}</button>
                {fassungenDa && ["OmU", "OV", "DF"].map((fs) => (
                  <button type="button" key={fs} aria-pressed={fassungF === fs}
                    onClick={() => setFassungF(fassungF === fs ? null : fs)}>{fs}</button>
                ))}
              </div>
              <label className="kd-kino-genre">
                <span>Genre</span>
                <select aria-label="Genre im Kinoprogramm" value={genreF} onChange={(event) => setGenreF(event.target.value)}>
                  <option value="">Alle Genres</option>
                  {genres.map((genre) => <option key={genre.key} value={genre.key}>{genre.label}</option>)}
                </select>
              </label>
              <div className="kd-kino-filteroptionen">
                <label className="kd-kino-zeitgrenze"
                  title="Vorstellungen vor dieser Uhrzeit werden im gesamten Kinoprogramm ausgeblendet.">
                  Rest ab
                  <input value={zeitgrenze} onChange={(e) => saveZeitgrenze(e.target.value)} placeholder="14:00" />
                </label>
                <button type="button" onClick={() => setZeigeAlles(!zeigeAlles)}>
                  {zeigeAlles ? "Zeitfilter an" : "Ganzes Tagesprogramm"}
                </button>
              </div>
            </div>
          </div>

          {/* Pin-Hinweis, solange noch nichts gepinnt ist (Entdeckbarkeit) */}
          {pinsSortiert.length === 0 && (
            <div style={{ fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch, marginBottom: 10 }}>
              ◇ vor einem Termin = anpinnen — Gepinntes sammelt sich oben im Tab und übersteht den täglichen Programm-Wechsel.
            </div>
          )}

          {/* ---- Treffer ---- */}
          {master && (
            <>
              <h2 style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 600, fontSize: "calc(15px * var(--kd-schriftfaktor, 1))", lineHeight: 1.4, letterSpacing: 0, textTransform: "none", color: T.wolfram, margin: "10px 0 10px" }}>
                Läuft & passt zu dir ({matchedGefiltert.length + empfohleneGefiltert.length})
              </h2>
              {matchedGefiltert.length === 0 && empfohleneGefiltert.length === 0 && (
                <p style={{ color: T.rauch, fontSize: 14 }}>{filterAktiv ? "Kein Treffer mit diesen Filtern." : "Kein Titel aus deiner Liste im aktuellen Programm."}</p>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {matchedGefiltert.map(({ prog, film }) => {
                  const z = zeitenGefiltert(prog);
                  const streamingBadge = badgeFuer?.(film);
                  return (
                    <div key={film.id} className="kd-suchfokus" tabIndex={-1}
                      data-kino-suchtreffer={`film:${film.id}`}>
                    <KinoTicket titel={film.titel} jahr={film.jahr}
                        kino={(kinoF ? [kinoF] : prog.k || [])[0]} termin={z[0] || null}
                        expanded={expandedId === "k" + film.id}
                        onToggle={() => {
                          const key = "k" + film.id;
                          const oeffnen = expandedId !== key;
                          setExpandedId(oeffnen ? key : null);
                          if (oeffnen) onFilmwissenLaden?.(film);
                        }}>
                      <div className="kd-kino-ticket-kinos"><KinoLinks kinos={kinoF ? [kinoF] : prog.k} /></div>
                      <div className="kd-kino-ticket-termine">
                        {z.map((zi) => (
                          <button key={zi} type="button" data-tour="pin"
                            aria-pressed={istGepinnt(prog.t, zi)}
                            onClick={() => toggleKinoPin?.(prog.t, prog.j ?? film.jahr, zi)}
                            title={istGepinnt(prog.t, zi) ? "Pin lösen" : "Termin anpinnen"}
                            style={{ ...btnStyle(false), padding: "4px 9px", color: istGepinnt(prog.t, zi) ? T.wolfram : T.tinte }}>
                            {istGepinnt(prog.t, zi) ? "◆" : "◇"} {zi}
                          </button>
                        ))}
                      </div>
                      {prog.b && <p className="kd-kino-ticket-beschreibung">{prog.b}</p>}
                      {(prog.f || prog.s || streamingBadge) && (
                        <div className="kd-kino-ticket-meta">
                          {prog.f && <span>{prog.f}</span>}
                          {prog.s && <span style={{ color: T.gefahr }}>{prog.s}</span>}
                          {streamingBadge}
                        </div>
                      )}
                      <details className="kd-kino-mediathekdetails">
                        <summary>Mediathek-Details &amp; KI</summary>
                        <FilmCard film={film} expanded onSave={(changes) => updateFilm(film.id, changes)}
                          vorbewertung={vorbewertungAktiv ? {
                            laeuft: prognoseLaufId === film.id,
                            fehler: prognoseFehler[film.id] || null,
                            sperrgrund: prognoseSperrgrund,
                            aktuelleProfilVersion,
                            onErstellen: () => onPrognoseErstellen?.(film),
                            onAnnehmen: () => onPrognoseStatus?.(film, "angenommen"),
                            onVerwerfen: () => onPrognoseStatus?.(film, "verworfen"),
                          } : null}
                          filmwissen={filmwissenAktiv ? {
                            ...(filmwissenProFilm[film.id] || { phase: "idle", daten: null, fehler: null }),
                            rechercheLaeuft: filmwissenRechercheLaufId === String(film.id),
                            rechercheMoeglich: filmwissenRechercheAktiv && !!filmwissenRechercheKennung(film),
                            onRecherchieren: (optionen) => onFilmwissenRecherchieren?.(film, optionen),
                          } : null} />
                      </details>
                      </KinoTicket>
                    </div>
                  );
                })}
                {empfohleneGefiltert.map((entry) => (
                  <div key={entry.targetId} data-testid="kino-personal-ausserhalb-mediathek"
                    className="kd-suchfokus" tabIndex={-1}
                    data-kino-suchtreffer={`programm:${entry.program.film_at_id || entry.program.t}`}>
                    <KompaktEintrag
                      pf={entry.program} zeiten={zeitenGefiltert(entry.program)} kinos={kinoF ? [kinoF] : entry.program.k}
                      genres={genresFuer(entry.program).map((genre) => genre.label)}
                      addFilm={addFilm} addFilmMitPrognose={addFilmMitPrognose}
                      vorbewertungAktiv={vorbewertungAktiv} prognoseSperrgrund={prognoseSperrgrund}
                      autorName={autorName} istGepinnt={istGepinnt} togglePin={toggleKinoPin}
                      fokusAktiv={fokusTreffer?.art === "programm" && String(fokusTreffer.ref) === String(entry.program.film_at_id || entry.program.t)}
                      master={master} updateFilm={updateFilm} />
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ---- Events / Demnächst (unverändert, nur wenn ungefiltert) ---- */}
          {!filterAktiv && programm.events?.length > 0 && (
            <>
              <h2 style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 600, fontSize: "calc(15px * var(--kd-schriftfaktor, 1))", lineHeight: 1.4, letterSpacing: 0, textTransform: "none", color: T.wolfram, margin: "26px 0 10px" }}>
                Events & Sondervorstellungen
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {programm.events.map((ev, i) => (
                  <div key={i} style={{ background: T.saalHoch, borderRadius: 6, padding: "12px 14px", borderLeft: "3px solid " + T.wolfram }}>
                    <div style={{ fontFamily: "'Barlow Condensed', sans-serif", fontWeight: 600, fontSize: 18, textTransform: "uppercase", letterSpacing: "0.03em" }}>{ev.t}</div>
                    <div style={{ fontFamily: "'Space Mono', monospace", fontSize: 12, color: T.rauch, marginTop: 3 }}>{ev.k} · {formatPresentationDate(ev.d, { fallback: ev.d })}</div>
                    {ev.info && <div style={{ fontSize: 13, marginTop: 5, color: T.leinwandTief }}>{ev.info}</div>}
                  </div>
                ))}
              </div>
            </>
          )}
          {!filterAktiv && programm.demnaechst?.length > 0 && (
            <>
              <h2 style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 600, fontSize: "calc(15px * var(--kd-schriftfaktor, 1))", lineHeight: 1.4, letterSpacing: 0, textTransform: "none", color: T.wolfram, margin: "26px 0 10px" }}>
                Demnächst angekündigt
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {programm.demnaechst.map((n, i) => {
                  const m = ordneKinoprogrammFilmZu(n, master).status === "matched";
                  return (
                    <div key={i} style={{ fontFamily: "'Space Mono', monospace", fontSize: 13, color: T.leinwandTief, padding: "6px 2px", borderBottom: "1px solid " + T.saalHoch, display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <span style={{ color: m ? T.wolfram : T.leinwand, flex: 1, minWidth: 160 }}>
                        {m ? "★ " : ""}{n.t}{n.j ? " (" + n.j + ")" : ""}
                      </span>
                      {n.k && <KinoLinks kinos={[n.k]} />}
                      <span style={{ color: T.rauch }}>{formatPresentationDate(n.d, { fallback: n.d || "" })}</span>
                      {m && <span style={{ color: T.wolfram }}>in deiner Liste</span>}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* ---- Läuft auch: gefilterte Liste statt zugeklapptem Block ---- */}
          {restNeutralGesamt > 0 && (
            <>
              <h2 style={{ fontFamily: "'Space Grotesk', sans-serif", fontWeight: 600, fontSize: "calc(15px * var(--kd-schriftfaktor, 1))", lineHeight: 1.4, letterSpacing: 0, textTransform: "none", color: T.rauch, margin: "26px 0 8px" }}>
                Läuft auch{master ? ", ohne eindeutige Mediathek-Zuordnung" : ""} ({restGefiltert.length}{restGefiltert.length < restNeutralGesamt ? " von " + restNeutralGesamt : ""})
              </h2>
              {restSichtbar.length < kinoMatches.rest.length && !zeigeAlles && (
                <div style={{ marginBottom: 8, fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch }}>
                  Vorstellungen vor {zeitgrenze} sind ausgeblendet — „Ganzes Tagesprogramm" hebt das auf.
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {(zeigeMehr ? restGefiltert : restGefiltert.slice(0, 40)).map((pf) => (
                  <div key={pf.film_at_id || pf.t} className="kd-suchfokus" tabIndex={-1}
                    data-kino-suchtreffer={`programm:${pf.film_at_id || pf.t}`}>
                  <KompaktEintrag
                    pf={pf} zeiten={zeitenGefiltert(pf)} kinos={kinoF ? [kinoF] : pf.k}
                    genres={genresFuer(pf).map((genre) => genre.label)}
                    addFilm={addFilm} addFilmMitPrognose={addFilmMitPrognose}
                    vorbewertungAktiv={vorbewertungAktiv}
                    prognoseSperrgrund={prognoseSperrgrund}
                    autorName={autorName}
                    istGepinnt={istGepinnt} togglePin={toggleKinoPin}
                    fokusAktiv={fokusTreffer?.art === "programm" && String(fokusTreffer.ref) === String(pf.film_at_id || pf.t)}
                    master={master} updateFilm={updateFilm} variante="nebenliste" />
                  </div>
                ))}
              </div>
              {restGefiltert.length > 40 && (
                <button style={{ ...btnStyle(false), padding: "7px 12px", marginTop: 10 }} onClick={() => setZeigeMehr(!zeigeMehr)}>
                  {zeigeMehr ? "Weniger zeigen" : `Alle ${restGefiltert.length} zeigen`}
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

/* ---------- Kompakter Programm-Eintrag (nicht in der Liste) ----------
   Look der bewerteten Karten, nur wesentlich niedriger: helle Titelzeile,
   darunter Jahr, darunter Kino & Termine — ohne Dreieck, ohne Scoring.
   Rechts klappt der Pfeil auf: film.at-Beschreibung (falls der Snapshot eine
   liefert), Genres, pinnbare Termine und "Eintrag erstellen" — die FilmForm
   startet mit Titel/Jahr/Genres/Beschreibung vorbefüllt, damit niemand bei
   null anfängt. Nach dem Anlegen matcht der Film und wandert automatisch
   in "Läuft & passt zu dir". */
function KompaktEintrag({
  pf, zeiten, kinos, addFilm, addFilmMitPrognose, vorbewertungAktiv, prognoseSperrgrund,
  autorName, istGepinnt, togglePin, master, updateFilm, fokusAktiv = false, variante = "standard", genres = pf.g || [],
}) {
  const [offen, setOffen] = useState(false);
  const [formAn, setFormAn] = useState(false);
  const [zeigeAlle, setZeigeAlle] = useState(false);
  useEffect(() => {
    if (fokusAktiv) setOffen(true);
  }, [fokusAktiv]);
  return (
    <div className={`kd-kompakt-eintrag kd-kompakt-eintrag--${variante}`}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}
        onClick={() => { setOffen(!offen); if (offen) setFormAn(false); }}
        title={offen ? "Zuklappen" : "Details & Eintrag erstellen"}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="kd-kompakt-eintrag-titel">
            {pf.t}
            {pf.s ? <span style={{ color: T.wolfram, fontSize: 11, marginLeft: 8, fontFamily: "'Space Mono', monospace" }}>{pf.s}</span> : null}
            {pf.im_abo ? <span style={{ color: T.wolfram, fontSize: 11, marginLeft: 8, fontFamily: "'Space Mono', monospace" }}>✓Abo</span> : null}
          </div>
          <div className="kd-kompakt-eintrag-jahr">{pf.j || "Jahr unbekannt"}{pf.ot && pf.ot !== pf.t ? " · " + pf.ot : ""}</div>
          {/* Collapsed: kompakt in EINER Zeile. Bei vielen Kinos nur die Anzahl (Max 2026-07-19:
              die volle Kinoliste sprengte die Zeile). Kinos + Termine stehen aufgeklappt. */}
          <div className="kd-kompakt-eintrag-meta">
            {kinos.length <= 2
              ? <span onClick={(e) => e.stopPropagation()}><KinoLinks kinos={kinos} /></span>
              : <span style={{ color: T.rauch }}>{kinos.length} Kinos</span>}
            {zeiten.length ? <span style={{ color: T.rauch }}>{" · "}{zeiten.length} Termin{zeiten.length > 1 ? "e" : ""}</span> : null}
          </div>
          {pf.b && (
            // Collapsed dezent (wie gehabt); aufgeklappt heller + abgesetzt, damit die
            // Beschreibung nicht zwischen Kino-Zeile und Terminen untergeht.
            <div style={{ fontSize: 12, lineHeight: 1.45, marginTop: 3, color: offen ? T.leinwandTief : T.rauch,
              ...(offen ? { paddingTop: 6, marginTop: 6, borderTop: "1px dashed " + T.saal } : { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }) }}>{pf.b}</div>
          )}
        </div>
        <button type="button" aria-label={`Details zu ${pf.t}`} aria-expanded={offen}
          onClick={(event) => { event.stopPropagation(); setOffen(!offen); if (offen) setFormAn(false); }}
          style={{ ...btnStyle(false), minWidth: 44, minHeight: 44, flexShrink: 0 }}>
          <span aria-hidden="true">{offen ? "▴" : "▾"}</span>
        </button>
      </div>
      {offen && (
        <div style={{ marginTop: 8, borderTop: "1px solid " + T.saal, paddingTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          {genres.length > 0 ? (
            <div style={{ fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch }}>{genres.join(" · ")}</div>
          ) : <div style={{ fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch }}>Genre nicht verfügbar</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {(zeigeAlle ? zeiten : zeiten.slice(0, 16)).map((z) => (
              <button key={z} onClick={() => togglePin && togglePin(pf.t, pf.j, z)}
                title={istGepinnt(pf.t, z) ? "Pin lösen" : "Termin anpinnen"}
                style={{
                  ...btnStyle(false), padding: "4px 9px", fontFamily: "'Space Mono', monospace", textTransform: "none", letterSpacing: 0,
                  borderColor: istGepinnt(pf.t, z) ? T.wolfram : T.saal, color: istGepinnt(pf.t, z) ? T.wolfram : T.leinwand,
                }}>
                {istGepinnt(pf.t, z) ? "◆" : "◇"} {z}
              </button>
            ))}
          </div>
          {zeiten.length > 16 && (
            <button onClick={() => setZeigeAlle((v) => !v)}
              style={{ ...btnStyle(false), padding: "5px 11px", alignSelf: "flex-start" }}>
              {zeigeAlle ? "Weniger Termine" : `Alle ${zeiten.length} Termine zeigen`}
            </button>
          )}
          {!formAn ? (
            addFilm && (
              <div>
                <button style={{ ...btnStyle(true), padding: "7px 12px" }} onClick={() => setFormAn(true)}>
                  Eintrag erstellen
                </button>
              </div>
            )
          ) : (
            <FilmForm startOffen typOptionen={["film"]}
              initial={{
                titel: pf.t, jahr: pf.j, quelle: "must_watch",
                genre: genres.join(", "), begruendung: pf.b || "",
                film_at_id: kinoIdFuerNeuenEintrag(pf, master),
              }}
              onAdd={(f) => addFilm(f)}
              onAddMitPrognose={addFilmMitPrognose}
              prognoseAktiv={vorbewertungAktiv}
              prognoseSperrgrund={prognoseSperrgrund}
              autorName={autorName}
              onDone={() => setFormAn(false)} />
          )}
          {/* Übersetzungsfälle ("Das siebente Siegel" vs. "The Seventh Seal")
             erkennt keine Heuristik — hier von Hand verknüpfen: setzt die
             film_at_id in deinen Eintrag (exaktes Matching für immer) und
             übernimmt optional den deutschen Verleihtitel. */}
          {master && updateFilm && !formAn && (
            <details>
              <summary style={{ cursor: "pointer", fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch }}>
                Schon in deiner Liste? Eintrag verknüpfen …
              </summary>
              <VerknuepfenSuche pf={pf} master={master} updateFilm={updateFilm} />
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- Programm-Film mit vorhandenem Mediathek-Eintrag verknüpfen ---------- */
function VerknuepfenSuche({ pf, master, updateFilm }) {
  const [q, setQ] = useState("");
  const [titelUebernehmen, setTitelUebernehmen] = useState(true);
  const [speichert, setSpeichert] = useState(false);
  const speichertRef = useRef(false);
  const nq = norm(q);
  const kandidaten = nq.length >= 2
    ? master.filter((f) => darfKinoManuellVerknuepfen(pf, f, master)
        && (norm(f.titel).includes(nq) || norm(f.originaltitel || "").includes(nq))).slice(0, 6)
    : [];
  const verknuepfe = async (f) => {
    if (speichertRef.current || !darfKinoManuellVerknuepfen(pf, f, master)) return;
    const changes = {};
    changes.film_at_id = typeof pf.film_at_id === "string" ? pf.film_at_id.trim() : pf.film_at_id;
    if (titelUebernehmen && norm(pf.t) !== norm(f.titel)) {
      changes.titel = pf.t; // deutscher Verleihtitel wird Anzeige-Titel
      // Der bisherige Titel bleibt als Originaltitel erhalten — außer dort
      // steht schon ein echter Originaltitel (z.B. der schwedische).
      if (!f.originaltitel || norm(f.originaltitel) === norm(f.titel)) changes.originaltitel = f.titel;
    }
    if (!Object.keys(changes).length) return;
    speichertRef.current = true; setSpeichert(true);
    try { await updateFilm(f.id, changes); }
    finally { speichertRef.current = false; setSpeichert(false); }
  };
  return (
    <div style={{ padding: "8px 0 2px", display: "flex", flexDirection: "column", gap: 6 }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="In deiner Mediathek suchen (auch Originaltitel) …"
        style={{ ...inputStyle, maxWidth: 340 }} />
      {norm(pf.t) && (
        <label className="kd-touch-checkbox" style={{ display: "inline-flex", gap: 6, alignItems: "center", fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch, cursor: "pointer" }}>
          <input type="checkbox" checked={titelUebernehmen} onChange={() => setTitelUebernehmen(!titelUebernehmen)} />
          Programm-Titel „{pf.t}" als Anzeige-Titel übernehmen (bisheriger wandert in die Metadaten)
        </label>
      )}
      {kandidaten.map((f) => (
        <button key={f.id} disabled={speichert} onClick={() => void verknuepfe(f)}
          title="Verknüpfen — setzt die film.at-ID in diesen Eintrag"
          style={{ ...btnStyle(false), textAlign: "left", textTransform: "none", letterSpacing: 0, padding: "6px 10px" }}>
          {f.titel}{f.jahr ? " (" + f.jahr + ")" : ""}
          {f.originaltitel && norm(f.originaltitel) !== norm(f.titel) ? <span style={{ color: T.rauch }}> · {f.originaltitel}</span> : null}
          {f.bewertet_von === "max" ? <span style={{ color: T.wolfram }}> · ✓ bewertet</span> : null}
        </button>
      ))}
      {nq.length >= 2 && !kandidaten.length && (
        <span style={{ fontFamily: "'Space Mono', monospace", fontSize: 11, color: T.rauch }}>Kein Eintrag gefunden.</span>
      )}
    </div>
  );
}
