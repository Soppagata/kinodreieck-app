import {
  parsePaket, analysierePaket, bauePaketUebernahme, ingestionPrompt,
} from "./src/lib/paket.js";
import { BEWERTUNGSKATEGORIE_IDS } from "./src/lib/kategorien.js";
import { ALLE_TYPEN, normalisiereTyp } from "./src/lib/typen.js";

let gesamt = 0;
let gruen = 0;
const check = (name, ok) => {
  gesamt++;
  if (ok) { gruen++; console.log("✓ " + name); }
  else { console.error("✗ " + name); process.exitCode = 1; }
};

const paket = parsePaket(JSON.stringify({
  format: "kinodreieck-paket",
  version: 1,
  autor: "Alt-KI",
  quelle: "ki-ingestion",
  bereiche: {
    serien: [{
      titel: "Prime Altserie",
      jahr: 2020,
      typ: "serie",
      quelle: "prime",
      kategorie: "kult",
      bewertung: { wie: 4, was: 3, warum: 99 },
      begruendung: "Automatisch geschätzter Text.",
      geschaetzt: true,
    }, {
      titel: "Selbst bewertete Serie",
      jahr: 2021,
      typ: "serie",
      quelle: "prime",
      kategorie: "immer_gut",
      bewertung: { wie: 5, was: 4, warum: 3 },
      begruendung: "Von mir bewertet.",
      geschaetzt: false,
    }],
  },
}));

const fenced = parsePaket("Hier ist die Datei:\n```json\n" + JSON.stringify({
  format: "kinodreieck-paket", version: 1, autor: "Max", bereiche: { filme: [] },
}) + "\n```");
check("KI-Antwort mit JSON-Codeblock wird tolerant gelesen", fenced.format === "kinodreieck-paket");

const legacyPaket = parsePaket(JSON.stringify({
  format: "kinodreieck-paket", version: 1, autor: "Alte App", bereiche: {
    filme: [{ titel: "Alte Reihe", jahr: 1984, typ: "filmreihe" }],
    artikel: [{ titel: "Alter Artikel", liste: [{ eingabe: "Alte Reihe", jahr: 1984, typ: "filmreihe" }] }],
  },
}));
const legacyAnalyse = analysierePaket(legacyPaket, [], []);
const legacyUebernahme = bauePaketUebernahme(legacyAnalyse, ["filme", "artikel"], [], []);
check("Filmreihe wird nicht mehr als neuer Typ angeboten",
  !ALLE_TYPEN.includes("filmreihe") && normalisiereTyp("filmreihe") === "film");
check("altes Filmreihe-Paket bleibt importierbar und wird zu Film normalisiert",
  legacyUebernahme.neueFilme[0]?.typ === "film");
check("alte Filmreihe-Blogreferenz wird normalisiert und neu verknüpft",
  legacyUebernahme.neueArtikel[0]?.liste[0]?.typ === "film"
  && legacyUebernahme.neueArtikel[0]?.liste[0]?.ref === legacyUebernahme.neueFilme[0]?.id);

const analyse = analysierePaket(paket, [], []);
const { neueFilme, report } = bauePaketUebernahme(analyse, ["serien"], [], []);
const alt = neueFilme.find((f) => f.titel === "Prime Altserie");
const echt = neueFilme.find((f) => f.titel === "Selbst bewertete Serie");

check("KI-Ingestion-Schätzung wird als unbewertet importiert",
  alt?.bewertung === null && alt?.kategorie === null && alt?.bewertet_von === null);
check("geschätzte Begründung gelangt nicht in die echte Filmbegründung",
  alt?.begruendung === "");
check("Schätzung bleibt getrennt und streng bereinigt in der Quarantäne erhalten",
  alt?.import_schaetzung?.format === "ki-ingestion-schaetzung-v1"
  && alt.import_schaetzung.bewertung.wie === 4
  && alt.import_schaetzung.bewertung.warum === null
  && alt.import_schaetzung.kategorie === "kult"
  && alt.import_schaetzung.begruendung === "Automatisch geschätzter Text.");
check("Importbericht zählt quarantänisierte Schätzungen",
  report.schaetzungenQuarantiniert === 1);
check("ausdrücklich selbst bewerteter KI-Ingestion-Eintrag bleibt echte Bewertung",
  echt?.bewertung?.wie === 5 && echt?.kategorie === "immer_gut"
  && echt?.bewertet_von === "Alt-KI" && !echt?.import_schaetzung);

const prompt = ingestionPrompt("Max");
check("Ingestion-Prompt verbietet automatische Bewertungen",
  prompt.includes("KEINE automatische oder geschätzte Bewertung")
  && !prompt.includes('"geschaetzt":true'));
check("Ingestion-Prompt führt genau das kanonische Kategorienvokabular",
  BEWERTUNGSKATEGORIE_IDS.every((id) => prompt.includes(id)));

const ausPaket = (bereich, ...filme) => parsePaket(JSON.stringify({
  format: "kinodreieck-paket", version: 1, autor: "Test", bereiche: { [bereich]: filme },
}));
const film = { id: "spiegelbild", titel: "Spiegelbild", jahr: 2020, typ: "film" };
const serie = { id: "spiegelbild_serie", titel: film.titel, jahr: film.jahr, typ: "serie" };
const serienPaket = ausPaket("serien", serie);
const nurFilm = analysierePaket(serienPaket, [film], []);
check("Ein gleichnamiger Film mit gleichem Jahr blockiert keinen Serienimport",
  nurFilm.bereiche[0].eintraege[0].status === "neu"
  && bauePaketUebernahme(nurFilm, ["serien"], [film], []).neueFilme[0]?.typ === "serie");
check("Die Paketvorschau bindet die Serie in beiden A/B-Reihenfolgen eindeutig",
  [[film, serie], [serie, film]].every((master) =>
    analysierePaket(serienPaket, master, []).bereiche[0].eintraege[0].trefferId === serie.id));

const remake = { ...film, id: "spiegelbild_remake", jahr: 2021 };
const remakePaket = ausPaket("filme", remake);
const remakeVorschau = analysierePaket(remakePaket, [film], []);
check("Remake im Folgejahr wird separat statt als vorhandenes Werk importiert",
  remakeVorschau.bereiche[0].eintraege[0].status === "neu"
  && bauePaketUebernahme(remakeVorschau, ["filme"], [film], []).neueFilme[0]?.jahr === 2021);

const zweiterFilm = { ...film, id: "anderes_werk" };
const filmPaket = ausPaket("filme", film);
const zweierMaster = [film, zweiterFilm];
const unklar = analysierePaket(filmPaket, zweierMaster, []);
const unklareUebernahme = bauePaketUebernahme(unklar, ["filme"], zweierMaster, []);
check("Mehrdeutige Titel werden weder als vorhandene ID markiert noch neu gespeichert",
  unklar.bereiche[0].eintraege[0].status === "unklar"
  && unklar.bereiche[0].eintraege[0].trefferId === null
  && unklareUebernahme.neueFilme.length === 0 && unklareUebernahme.report.unklar.filme === 1);
const neuOhneMaster = analysierePaket(filmPaket, [], []);
check("Neue Mehrdeutigkeit zwischen Vorschau und Bestätigung verhindert den Write",
  bauePaketUebernahme(neuOhneMaster, ["filme"], zweierMaster, []).neueFilme.length === 0);

const mitImdb = { ...film, imdb_id: "tt0000123" };
const idPaket = ausPaket("filme", { ...mitImdb, titel: "Übertragener Alternativtitel" });
check("Starke externe ID erkennt bestätigten Eintrag mit abweichendem Titel",
  analysierePaket(idPaket, [mitImdb], []).bereiche[0].eintraege[0].trefferId === film.id);
check("Starke externe ID darf bekannten Werktyp oder Jahr nicht überstimmen",
  [
    { ...mitImdb, typ: "serie" },
    { ...mitImdb, jahr: 2021 },
    { ...mitImdb, tmdb_id: 12 },
  ].every((masterEintrag, i) => {
    const p = i < 2 ? idPaket : ausPaket("filme", { ...mitImdb, tmdb_id: 13 });
    return analysierePaket(p, [masterEintrag], []).bereiche[0].eintraege[0].status === "unklar";
  }));

const filmAt = { ...film, film_at_id: 159028 };
const filmAtPaket = ausPaket("filme", { ...filmAt, titel: "Nachweislich verknüpft" });
check("Eindeutige film.at-ID übersteht abweichenden Titel und Zahlen-/Stringwechsel",
  analysierePaket(filmAtPaket, [{ ...filmAt, film_at_id: "159028" }], []).bereiche[0].eintraege[0].trefferId === film.id);
check("Paketimport bewahrt gute film.at-IDs für Filme, nicht für Serien",
  bauePaketUebernahme(analysierePaket(filmAtPaket, [], []), ["filme"], [], []).neueFilme[0]?.film_at_id === filmAt.film_at_id
  && bauePaketUebernahme(analysierePaket(ausPaket("serien", { ...serie, film_at_id: 159028 }), [], []), ["serien"], [], [])
    .neueFilme[0]?.film_at_id === null);

console.log(`\n${gruen}/${gesamt} Paket-Checks bestanden.`);
if (gruen !== gesamt) process.exitCode = 1;
