/* Fokussierte lokale Regression fuer die Kino-Erweiterung. Kein Netz, keine
   Anbieter und keine Dateischreibvorgaenge ausser dem temporaeren Bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { rankKinoProgramRecommendations } from "./src/lib/kinoRecommendations.js";
import { baueKinoMatches, planeMustwatchSprung } from "./src/lib/libraryProjection.js";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const nodeModules = process.env.KD_NODE_MODULES_DIR || path.join(rootDir, "node_modules");
const dependencyRequire = createRequire(path.join(nodeModules, "..", "package.json"));
async function loadPackage(name) {
  try { return await import(name); }
  catch { return dependencyRequire(name); }
}
const { JSDOM } = await loadPackage("jsdom");

let checks = 0;
function check(name, test) { test(); checks += 1; console.log(`✓ ${name}`); }

const drama = {
  film_at_id: "800001", t: "Neuer Kinofilm", j: 2026, g: ["Drama"],
  k: ["Filmcasino"], z: ["Freitag, 28.08. 20:15 Filmcasino"],
};
const neutral = {
  film_at_id: "800002", t: "Neutrale Premiere", j: 2026, g: ["Reality"],
  k: ["Votivkino"], z: ["Freitag, 28.08. 21:00 Votivkino"],
};
const profile = {
  signale: [{ art: "genre", wert: "Drama", richtung: "zieht_an", staerke: 4 }],
};

check("Eindeutiger aktueller Kinoeintrag ausserhalb der Mediathek wird persoenlich", () => {
  const result = rankKinoProgramRecommendations({ programEntries: [drama, neutral], profile, master: [] });
  assert.deepEqual(result.map((entry) => entry.filmAtId), ["800001"]);
  assert.match(result[0].reasons[0], /^Profil:/u);
  assert.equal(result[0].program, drama);
});

check("Unpassende Fakten, Mediathek-Treffer und mehrdeutige IDs werden nicht empfohlen", () => {
  assert.deepEqual(rankKinoProgramRecommendations({ programEntries: [neutral], profile, master: [] }), []);
  assert.deepEqual(rankKinoProgramRecommendations({
    programEntries: [drama], profile,
    master: [{ id: 1, titel: drama.t, jahr: drama.j, typ: "film" }],
  }), []);
  assert.deepEqual(rankKinoProgramRecommendations({
    programEntries: [drama, { ...drama, t: "Andere Vorstellung" }], profile, master: [],
  }), []);
  assert.deepEqual(rankKinoProgramRecommendations({
    programEntries: [drama], profile,
    master: [{ id: 2, film_at_id: "999999", titel: drama.t, jahr: drama.j, typ: "film" }],
  }).map((entry) => entry.filmAtId), ["800001"]);
});

check("Kino-Genrebruecke nutzt den persistierten Profilwert", () => {
  const comedy = { ...drama, film_at_id: "800003", t: "Komische Premiere", g: ["Comedy"] };
  const result = rankKinoProgramRecommendations({
    programEntries: [comedy], master: [],
    profile: { signale: [{ art: "genre", wert: "komoedie", richtung: "zieht_an", staerke: 4 }] },
  });
  assert.deepEqual(result.map((entry) => entry.filmAtId), ["800003"]);
});

async function loadEsbuild() {
  try { return await loadPackage("esbuild"); }
  catch { return createRequire(dependencyRequire.resolve("vite"))("esbuild"); }
}

const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "kinodreieck-kino-personal-"));
let dom = null;
try {
  fs.symlinkSync(fs.realpathSync(nodeModules), path.join(outputDir, "node_modules"), "dir");
  const output = path.join(outputDir, "bundle.mjs");
  const esbuild = await loadEsbuild();
  await esbuild.build({
    stdin: { contents: `
      export { KinoTab } from "./src/tabs/KinoTab.jsx";
      export { TeilenBlock } from "./src/components/TeilenBlock.jsx";
    `, loader: "js", resolveDir: rootDir },
    bundle: true, format: "esm", outfile: output, jsx: "automatic", target: "es2022", logLevel: "warning",
    external: ["react", "react-dom", "react/jsx-runtime", "react-dom/client"],
  });
  const { KinoTab, TeilenBlock } = await import(output);
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  for (const name of [
    "window", "document", "navigator", "HTMLElement", "HTMLInputElement", "HTMLSelectElement",
    "Element", "Event", "MouseEvent", "KeyboardEvent", "Node", "NodeList", "getComputedStyle", "localStorage",
  ]) Object.defineProperty(globalThis, name, {
    value: name === "window" ? dom.window : dom.window[name], configurable: true, writable: true,
  });
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error("Netz im Mockpfad verboten"); };
  const React = await loadPackage("react");
  const { act, createElement, useState } = React;
  const { createRoot } = await loadPackage("react-dom/client");

  async function renderWithProfile(value) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(KinoTab, {
        programm: { status: { archiviert: false }, events: [], demnaechst: [] },
        progStand: "2026-08-27T02:00:00.000Z", master: [],
        kinoMatches: { matched: [], rest: [drama, neutral] }, restSichtbar: [drama, neutral],
        zeitgrenze: "14:00", saveZeitgrenze() {}, zeigeAlles: true, setZeigeAlles() {},
        expandedId: null, setExpandedId() {}, updateFilm() {}, addFilm() {}, badgeFuer() {},
        loading: null, kinoPins: [], toggleKinoPin() {}, geschmacksprofil: value,
        programmInfo: { abgelaufen: false },
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return { container, root };
  }

  const before = await renderWithProfile(null);
  const linksBefore = [...before.container.querySelectorAll("a[href]")].map((link) => ({
    text: link.textContent, href: link.href, target: link.target, rel: link.rel,
  }));
  assert.equal(before.container.querySelectorAll('[data-testid="kino-personal-ausserhalb-mediathek"]').length, 0);
  await act(async () => { before.root.unmount(); });
  before.container.remove();

  const after = await renderWithProfile(profile);
  const linksAfter = [...after.container.querySelectorAll("a[href]")].map((link) => ({
    text: link.textContent, href: link.href, target: link.target, rel: link.rel,
  }));
  check("Empfehlung wandert ohne Duplikat in die bestehende Kino-Lane", () => {
    const personal = after.container.querySelectorAll('[data-testid="kino-personal-ausserhalb-mediathek"]');
    assert.equal(personal.length, 1);
    assert.match(personal[0].textContent, /Neuer Kinofilm/u);
    assert.doesNotMatch(personal[0].textContent, /Neutrale Premiere/u);
    assert.equal((after.container.textContent.match(/Neuer Kinofilm/gu) || []).length, 1);
    assert.doesNotMatch(personal[0].textContent, /Profil:/u);
    assert.match(after.container.textContent, /Läuft & passt zu dir \(1\)/u);
    assert.match(after.container.textContent, /Läuft auch, ohne eindeutige Mediathek-Zuordnung \(1\)/u);
  });
  check("Bestehende Kino-Linkziele bleiben beim Verschieben bytegleich", () => {
    // Das Verschieben in die Profil-Lane darf die DOM-Reihenfolge ändern,
    // nicht aber Linkfelder, Anzahl oder Duplikate.
    const linkMultiset = (links) => links.map(({ text, href, target, rel }) => (
      JSON.stringify([text, href, target, rel])
    )).sort();
    assert.deepEqual(linkMultiset(linksAfter), linkMultiset(linksBefore));
    assert.ok(linksAfter.every((link) => link.target === "_blank" && link.rel === "noopener noreferrer"));
    assert.equal(networkCalls, 0);
  });
  await act(async () => { after.root.unmount(); });
  after.container.remove();

  const film = { id: "spiegelfilm", titel: "Spiegelbild", jahr: 2020, typ: "film",
    bewertung: { wie: 3, was: 4, warum: 2 }, kategorie: "immer_gut", begruendung: "Notiz zur Bewertung.",
    genre: [], tags: [], quelle: "bluray" };
  const serie = { ...film, id: "spiegelserie", typ: "serie" };
  const gleichnamig = { ...film, id: "zweiter-film" };
  const remake = { ...film, id: "remake", jahr: 2021 };
  const prog = { ...drama, t: film.titel, j: film.jahr };
  const kinoprogramm = { filme: [prog], events: [], demnaechst: [], status: { archiviert: false } };
  const setText = (input, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const knopf = (el, pattern) => [...el.querySelectorAll("button")].find((b) => pattern.test(b.textContent.trim()));

  check("Kino-Projektion ist bei gleichnamiger Serie und Remake A/B-stabil", () => {
    for (const master of [[serie, film, remake], [remake, film, serie]]) {
      assert.equal(baueKinoMatches(kinoprogramm, master).matched[0].film.id, film.id);
    }
    assert.equal(baueKinoMatches(kinoprogramm, [film, gleichnamig]).rest[0], prog);
    assert.equal(baueKinoMatches(kinoprogramm, [{ ...film, jahr: null }]).rest[0], prog);
    const andererTitel = { ...prog, t: "風の歌 2" };
    assert.equal(baueKinoMatches({ filme: [andererTitel] }, [{ ...film, titel: "映画 2" }]).rest[0], andererTitel);
    const idFilm = { ...film, film_at_id: Number(prog.film_at_id), titel: "Bestätigte Übersetzung" };
    assert.equal(baueKinoMatches(kinoprogramm, [idFilm, gleichnamig]).matched[0].film, idFilm);
    assert.equal(baueKinoMatches(kinoprogramm, [{ ...idFilm, jahr: 2021 }]).rest[0], prog);
    const doppelteKinoId = [{ ...serie, film_at_id: prog.film_at_id }, idFilm];
    assert.equal(baueKinoMatches(kinoprogramm, doppelteKinoId).rest[0], prog);
    assert.equal(planeMustwatchSprung({ ziel: "programm", id: prog.film_at_id }, {}, doppelteKinoId).fokus.art, "programm");
    assert.equal(planeMustwatchSprung({ ziel: "programm", id: prog.film_at_id }, {}, [idFilm]).fokus.ref, film.id);
  });

  async function mountRealKino(master) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const writes = [], pins = [];
    function Fixture() {
      const [expandedId, setExpandedId] = useState(null);
      const kinoMatches = baueKinoMatches(kinoprogramm, master);
      return createElement(KinoTab, {
        angemeldet: true, programm: kinoprogramm, progStand: "2026-08-27T02:00:00.000Z",
        master, kinoMatches, restSichtbar: kinoMatches.rest,
        zeitgrenze: "14:00", saveZeitgrenze() {}, zeigeAlles: true, setZeigeAlles() {},
        expandedId, setExpandedId, updateFilm: async (...args) => { writes.push(args); return true; },
        addFilm: async () => true, kinoPins: [], toggleKinoPin: (...args) => pins.push(args),
      });
    }
    await act(async () => { root.render(createElement(Fixture)); });
    return { container, root, writes, pins };
  }

  const gekoppelt = await mountRealKino([serie, film, remake]);
  const ticket = gekoppelt.container.querySelector('[data-kino-suchtreffer="film:spiegelfilm"]');
  assert.ok(ticket);
  assert.equal(gekoppelt.container.querySelector('[data-kino-suchtreffer="film:spiegelserie"]'), null);
  await act(async () => { ticket.querySelector('[aria-expanded="false"]').click(); });
  await act(async () => { knopf(ticket, /Bewertung bearbeiten/u).click(); });
  assert.ok(ticket.querySelector(".kd-film-editor-shell"));
  await act(async () => { knopf(ticket, /^Speichern$/u).click(); });
  check("Echte Kino-Karte → Bewertung bearbeiten → Speichern schreibt nur die Film-ID", () => {
    assert.equal(gekoppelt.writes.length, 1);
    assert.equal(gekoppelt.writes[0][0], film.id);
    assert.equal(gekoppelt.writes[0][1].bewertung.wie, 3);
  });
  await act(async () => { gekoppelt.root.unmount(); });
  gekoppelt.container.remove();

  const neutralKino = await mountRealKino([serie, film, gleichnamig, remake]);
  const programmKarte = neutralKino.container.querySelector('[data-kino-suchtreffer="programm:800001"]');
  assert.ok(programmKarte);
  await act(async () => { programmKarte.querySelector('[aria-expanded="false"]').click(); });
  await act(async () => { knopf(programmKarte, /^◇/u).click(); });
  const suchfeld = programmKarte.querySelector('input[placeholder^="In deiner Mediathek"]');
  assert.ok(suchfeld);
  await act(async () => { setText(suchfeld, "Spiegelbild"); });
  check("Mehrdeutige Kino-Karte behält Termin-Pin, aber kein automatisches oder indistinguierbares Bearbeitungsziel", () => {
    assert.equal(neutralKino.container.querySelector('[data-kino-suchtreffer^="film:"]'), null);
    assert.equal(knopf(programmKarte, /Bewertung bearbeiten/u), undefined);
    assert.equal(programmKarte.querySelector('button[title^="Verknüpfen"]'), null);
    assert.match(programmKarte.textContent, /Kein Eintrag gefunden/u);
    assert.deepEqual(neutralKino.pins, [[prog.t, prog.j, prog.z[0]]]);
    assert.deepEqual(neutralKino.writes, []);
  });
  await act(async () => { neutralKino.root.unmount(); });
  neutralKino.container.remove();

  const übersetzung = { ...film, id: "originalfilm", titel: "The Mirror Image", originaltitel: "The Mirror Image" };
  const manuell = await mountRealKino([serie, remake, übersetzung]);
  const manuelleKarte = manuell.container.querySelector('[data-kino-suchtreffer="programm:800001"]');
  await act(async () => { manuelleKarte.querySelector('[aria-expanded="false"]').click(); });
  const manuelleSuche = manuelleKarte.querySelector('input[placeholder^="In deiner Mediathek"]');
  await act(async () => { setText(manuelleSuche, "Mirror Image"); });
  await act(async () => { manuelleKarte.querySelector('button[title^="Verknüpfen"]').click(); });
  check("Explizite Kino-Verknüpfung bestätigt weiterhin einen übersetzten Filmtitel", () => {
    assert.deepEqual(manuell.writes, [[übersetzung.id, {
      film_at_id: prog.film_at_id, titel: prog.t, originaltitel: übersetzung.titel,
    }]]);
  });
  await act(async () => { manuell.root.unmount(); });
  manuell.container.remove();

  const paketContainer = document.createElement("div");
  document.body.appendChild(paketContainer);
  const paketRoot = createRoot(paketContainer);
  const uebernahmen = [], fehler = [];
  const paket = {
    format: "kinodreieck-paket", version: 1, autor: "Test", bereiche: {
      filme: [film, { ...film, titel: "Unstrittiger Film" }], serien: [serie],
    },
  };
  await act(async () => { paketRoot.render(createElement(TeilenBlock, {
    master: [film, gleichnamig], artikel: [], autorName: "Max", saveAutorName() {},
    uebernehmePaket: async (value) => { uebernahmen.push(value); return true; }, setErr: (value) => fehler.push(value),
  })); });
  await act(async () => { knopf(paketContainer, /Bestand per KI erfassen/u).click(); });
  await act(async () => { setText(paketContainer.querySelector('textarea[placeholder^="… oder"]'), JSON.stringify(paket)); });
  await act(async () => { knopf(paketContainer, /Eingefügtes importieren/u).click(); });
  assert.match(paketContainer.textContent, /1 unklar \(werden nicht übernommen\)/u);
  assert.match(paketContainer.textContent, /1 neu/u);
  assert.equal(uebernahmen.length, 0);
  await act(async () => { knopf(paketContainer, /Auswahl übernehmen/u).click(); });
  check("Paketvorschau → Übernahme speichert Film und Serie getrennt und weist den Unklarfall aus", () => {
    assert.deepEqual(uebernahmen[0].neueFilme.map((f) => [f.titel, f.typ]),
      [["Unstrittiger Film", "film"], ["Spiegelbild", "serie"]]);
    assert.match(paketContainer.textContent, /Werkzuordnung unklar, nicht übernommen: 1/u);
    assert.equal(uebernahmen.length, 1);
    assert.deepEqual(fehler.filter(Boolean), []);
    assert.equal(networkCalls, 0);
  });
  await act(async () => { paketRoot.unmount(); });
  paketContainer.remove();
} finally {
  dom?.window?.close();
  fs.rmSync(outputDir, { recursive: true, force: true });
}

console.log(`\n${checks}/${checks} Kino-Empfehlungschecks bestanden.`);
