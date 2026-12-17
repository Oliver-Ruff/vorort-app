/* app.js – Oberfläche der Vor-Ort-App. Keine Fremdserver, kein Rahmenwerk. Logik steht in kern.js.
 * Speicher: IndexedDB im Browser des Handys. Nichts geht an einen Server; Senden läuft über das Teilen-Menü. */
(function () {
  "use strict";

  const Kern = window.VorOrtKern;
  const { K, FEST } = Kern;
  const wurzel = document.getElementById("inhalt");
  const kopfEl = document.getElementById("kopf");
  const leisteEl = document.getElementById("leiste");
  const hinweisEl = document.getElementById("hinweis");

  const zustand = {
    kunden: [],
    aktuell: null,          // Kennung des gewählten Kunden
    ansicht: "liste",       // liste | kunde | wuensche | preis | termin | senden | einstellungen
    zurueckAnsicht: "liste",
    kundenansicht: true,    // startet immer in der Kundenansicht
    inhalt: { wuensche: [], felder: [], stufenAnzahl: 0, feldUmsetzung: "", feldFlaeche: "", feldNotizen: "", fassung: "" },
    stufen: [],
    plz: null,
    offeneKategorien: new Set(),
    kalender: null,         // { jahr, monat }
    speicherOk: true,
    dauerhaft: null,
    ergebnis: null,         // Ergebnis des letzten Sendens (Ersatzweg)
  };

  // ---------- kleine Helfer ----------

  const EIGENSCHAFTEN = new Set(["value", "checked", "disabled", "hidden", "open", "readOnly"]);
  function el(tag, attr, ...kinder) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (EIGENSCHAFTEN.has(k)) e[k] = v;
      else e.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kind of kinder.flat()) {
      if (kind == null || kind === false) continue;
      e.append(kind.nodeType ? kind : document.createTextNode(String(kind)));
    }
    return e;
  }

  let hinweisTimer = null;
  function meldung(text, ms) {
    hinweisEl.textContent = text;
    hinweisEl.classList.add("sichtbar");
    clearTimeout(hinweisTimer);
    hinweisTimer = setTimeout(() => hinweisEl.classList.remove("sichtbar"), ms || 4000);
  }

  // Zwei Tipper: erster Tipp fragt zurück, zweiter führt aus (fällt nach 5 s zurück)
  function zweiTipper(knopf, beschriftung, rueckfrage, aktion) {
    let bereit = false;
    let timer = null;
    const zurueck = () => { bereit = false; knopf.textContent = beschriftung; knopf.classList.remove("gefahr"); };
    knopf.textContent = beschriftung;
    knopf.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!bereit) {
        bereit = true;
        knopf.textContent = typeof rueckfrage === "function" ? rueckfrage() : rueckfrage;
        knopf.classList.add("gefahr");
        timer = setTimeout(zurueck, 5 * 1000);
        return;
      }
      clearTimeout(timer);
      zurueck();
      aktion();
    });
  }

  function aktuellerKunde() { return zustand.kunden.find((k) => k.kennung === zustand.aktuell) || null; }

  // ---------- Speicher (IndexedDB) ----------

  const DB = (function () {
    let db = null;
    const speicher = { kunden: new Map(), einstellungen: new Map() };
    function oeffnen() {
      return new Promise((resolve) => {
        try {
          if (!window.indexedDB) return resolve(null);
          const anfrage = indexedDB.open("vorort-app", 1);
          anfrage.onupgradeneeded = () => {
            anfrage.result.createObjectStore("kunden", { keyPath: "kennung" });
            anfrage.result.createObjectStore("einstellungen", { keyPath: "schluessel" });
          };
          anfrage.onsuccess = () => resolve(anfrage.result);
          anfrage.onerror = () => resolve(null);
          anfrage.onblocked = () => resolve(null);
        } catch (e) { resolve(null); }
      });
    }
    function anfrage(store, modus, aktion) {
      return new Promise((resolve, reject) => {
        const t = db.transaction(store, modus);
        const r = aktion(t.objectStore(store));
        t.oncomplete = () => resolve(r && r.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    }
    return {
      async start() { db = await oeffnen(); return !!db; },
      async alle(store) {
        if (!db) return [...speicher[store].values()];
        return anfrage(store, "readonly", (s) => s.getAll());
      },
      async schreibe(store, objekt) {
        const schluessel = objekt.kennung || objekt.schluessel;
        if (!db) { speicher[store].set(schluessel, objekt); return; }
        await anfrage(store, "readwrite", (s) => s.put(objekt));
      },
      async loesche(store, schluessel) {
        if (!db) { speicher[store].delete(schluessel); return; }
        await anfrage(store, "readwrite", (s) => s.delete(schluessel));
      },
    };
  })();

  const offen = new Set();
  let speicherTimer = null;
  let speicherLauf = Promise.resolve();
  function ausstehendesSpeichern() {
    clearTimeout(speicherTimer);
    speicherTimer = null;
    const liste = [...offen];
    offen.clear();
    if (!liste.length) return speicherLauf;
    speicherLauf = speicherLauf.then(async () => {
      for (const k of liste) {
        if (!zustand.kunden.includes(k)) continue;
        try { await DB.schreibe("kunden", k); } catch (e) { meldung("Speichern hat nicht geklappt – bitte gleich senden oder sichern.", 8000); }
      }
    });
    return speicherLauf;
  }
  function merke(kunde) {
    kunde.geaendert = Kern.jetztText();
    kunde.geaendertMs = Date.now();
    offen.add(kunde);
    clearTimeout(speicherTimer);
    speicherTimer = setTimeout(ausstehendesSpeichern, 400);
    const titel = document.getElementById("kopf-name");
    if (titel && zustand.ansicht !== "liste" && zustand.ansicht !== "einstellungen") titel.textContent = Kern.anzeigeName(kunde);
  }

  // ---------- Postleitzahlen ----------

  let plzVersprechen = null;
  function ladePlz() {
    if (!plzVersprechen) {
      plzVersprechen = fetch("plz_orte.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    }
    return plzVersprechen;
  }

  // ---------- Eingabefelder ----------

  function textFeld(kunde, schluessel, beschriftung, opt) {
    opt = opt || {};
    const lang = !!opt.lang;
    const eingabe = el(lang ? "textarea" : "input", Object.assign(
      lang ? { rows: opt.zeilen || 3 } : { type: opt.type || "text" },
      opt.attribute || {}));
    const wert = kunde.werte[schluessel];
    eingabe.value = typeof wert === "string" ? wert : "";
    const hoehe = () => { if (lang) { eingabe.style.height = "auto"; eingabe.style.height = Math.min(eingabe.scrollHeight + 2, 400) + "px"; } };
    eingabe.addEventListener("input", () => {
      Kern.setzeWert(kunde.werte, schluessel, eingabe.value);
      merke(kunde);
      hoehe();
      if (opt.beiAenderung) opt.beiAenderung(eingabe.value, eingabe);
    });
    if (lang) setTimeout(hoehe, 0);
    const feld = el("label", { class: "feld" + (opt.klasse ? " " + opt.klasse : "") }, el("span", { class: "feldname", text: beschriftung }), eingabe);
    feld.eingabe = eingabe;
    return feld;
  }

  function haken(kunde, schluessel, beschriftung, beiAenderung, klasse) {
    const kasten = el("input", { type: "checkbox", checked: kunde.werte[schluessel] === true });
    kasten.addEventListener("change", () => {
      Kern.setzeWert(kunde.werte, schluessel, kasten.checked);
      merke(kunde);
      if (beiAenderung) beiAenderung(kasten.checked, kasten);
    });
    return el("label", { class: klasse || "haken" }, kasten, el("span", { text: beschriftung }));
  }

  function auswahlGruppe(kunde, feld) {
    const gruppe = el("fieldset", { class: "feld auswahl" }, el("legend", { class: "feldname", text: feld.name }));
    const zeile = el("div", { class: "chips" });
    for (const option of feld.optionen) zeile.append(haken(kunde, K.form(feld.name, option), Kern.optionAnzeige(option), null, "chip"));
    gruppe.append(zeile);
    return gruppe;
  }

  function anredeGruppe(kunde) {
    const gruppe = el("fieldset", { class: "feld auswahl" }, el("legend", { class: "feldname", text: "Anrede" }));
    const zeile = el("div", { class: "chips" });
    const kaesten = {};
    for (const a of ["Herr", "Frau"]) {
      const schluessel = K.form(FEST.anrede, a);
      const kasten = el("input", { type: "checkbox", checked: kunde.werte[schluessel] === true });
      kaesten[a] = kasten;
      kasten.addEventListener("change", () => {
        for (const b of ["Herr", "Frau"]) {
          if (b !== a && kasten.checked) { kaesten[b].checked = false; Kern.setzeWert(kunde.werte, K.form(FEST.anrede, b), false); }
        }
        Kern.setzeWert(kunde.werte, schluessel, kasten.checked);
        merke(kunde);
      });
      zeile.append(el("label", { class: "chip" }, kasten, el("span", { text: a })));
    }
    gruppe.append(zeile);
    return gruppe;
  }

  // Straße, Postleitzahl, Ort (Ort füllt sich aus der Postleitzahl, wie im Plugin)
  function adressFelder(kunde, namen, autoEigenschaft) {
    const ortSchluessel = K.form(namen.ort);
    const plzSchluessel = K.form(namen.plz);
    const strasse = textFeld(kunde, K.form(namen.strasse), "Straße und Hausnummer", { attribute: { autocomplete: "street-address" } });
    const plz = textFeld(kunde, plzSchluessel, "Postleitzahl", {
      klasse: "kurz", attribute: { inputmode: "numeric", maxlength: "5", autocomplete: "postal-code" },
      beiAenderung: () => aktualisiere(false),
    });
    const ort = textFeld(kunde, ortSchluessel, "Ort", {
      klasse: "breit", attribute: { autocomplete: "address-level2" },
      beiAenderung: () => { kunde[autoEigenschaft] = ""; },
    });
    const vorschlaege = el("div", { class: "vorschlaege" });

    const setzeOrt = (wert, automatisch) => {
      Kern.setzeWert(kunde.werte, ortSchluessel, wert);
      kunde[autoEigenschaft] = automatisch ? wert : "";
      ort.eingabe.value = wert;
      merke(kunde);
    };
    async function aktualisiere(bewahren) {
      const eingabe = plz.eingabe.value.trim();
      let orte = [];
      if (/^\d{5}$/.test(eingabe)) {
        const daten = await ladePlz();
        if (plz.eingabe.value.trim() !== eingabe) return; // inzwischen weitergetippt
        orte = daten && Array.isArray(daten[eingabe]) ? daten[eingabe].filter((x) => typeof x === "string" && x.trim()) : [];
      }
      const aktuell = String(kunde.werte[ortSchluessel] || "");
      const auto = String(kunde[autoEigenschaft] || "");
      if (orte.length) {
        if (!aktuell) setzeOrt(orte[0], true);
        else if (!bewahren && auto && aktuell === auto && aktuell !== orte[0]) setzeOrt(orte[0], true);
      } else if (!bewahren && auto && aktuell === auto) {
        setzeOrt("", false);
      }
      vorschlaege.replaceChildren(...orte.slice(1, 9).map((o) => el("button", { type: "button", class: "vorschlag", text: o, onclick: () => setzeOrt(o, true) })));
    }
    aktualisiere(true);
    return el("div", { class: "adresse" }, strasse, el("div", { class: "zeile" }, plz, ort), vorschlaege);
  }

  // ---------- Kopf und Leiste ----------

  function zeichneKopf() {
    const k = aktuellerKunde();
    const inListe = zustand.ansicht === "liste";
    const inEinstellungen = zustand.ansicht === "einstellungen";
    const titel = inListe ? "Vor-Ort" : inEinstellungen ? "Einstellungen" : (k ? Kern.anzeigeName(k) : "Vor-Ort");
    const zurueck = inListe ? null : el("button", {
      type: "button", class: "kopf-knopf", "aria-label": inEinstellungen ? "Zurück" : "Zur Kundenliste",
      onclick: () => (inEinstellungen ? zeige(zustand.zurueckAnsicht) : zeige("liste")),
    }, inEinstellungen ? "‹ Zurück" : "‹ Kunden");
    const zahnrad = inEinstellungen ? null : el("button", {
      type: "button", class: "kopf-knopf", "aria-label": "Einstellungen", onclick: () => { zustand.zurueckAnsicht = zustand.ansicht; zeige("einstellungen"); },
    }, "⚙ Einstellungen");
    const schalter = el("button", {
      type: "button", class: "schalter" + (zustand.kundenansicht ? " an" : ""), role: "switch",
      "aria-checked": zustand.kundenansicht ? "true" : "false", id: "kundenansicht",
      onclick: () => { zustand.kundenansicht = !zustand.kundenansicht; zeichne(); },
    }, el("span", { class: "schalter-punkt", "aria-hidden": "true" }), el("span", { text: "Kundenansicht" }));
    kopfEl.replaceChildren(
      el("div", { class: "kopf-zeile" }, zurueck || el("span", { class: "kopf-platz" }),
        el("h1", { id: "kopf-name", text: titel }), zahnrad || el("span", { class: "kopf-platz" })),
      el("div", { class: "kopf-zeile unten" }, schalter,
        el("span", { class: "schalter-hinweis", text: zustand.kundenansicht ? "Preise pro m² ausgeblendet" : "Preise pro m² sichtbar" })),
    );
  }

  const LEISTE = [["kunde", "Kunde", "👤"], ["wuensche", "Wünsche", "☑️"], ["preis", "Preis", "💶"], ["termin", "Termin", "📅"], ["senden", "Senden", "📤"]];
  function zeichneLeiste() {
    const zeigen = !["liste", "einstellungen"].includes(zustand.ansicht);
    leisteEl.hidden = !zeigen;
    document.body.classList.toggle("mit-leiste", zeigen);
    if (!zeigen) { leisteEl.replaceChildren(); return; }
    leisteEl.replaceChildren(...LEISTE.map(([id, text, symbol]) => el("button", {
      type: "button", class: "leiste-knopf" + (zustand.ansicht === id ? " aktiv" : ""), "aria-current": zustand.ansicht === id ? "page" : null,
      onclick: () => zeige(id),
    }, el("span", { class: "leiste-symbol", "aria-hidden": "true", text: symbol }), el("span", { text }))));
  }

  // ---------- Navigation ----------

  function istLeer(k) {
    return !Object.keys(k.werte).some((s) => k.werte[s] === true || (typeof k.werte[s] === "string" && k.werte[s] !== "")) && !(k.anhaenge || []).length;
  }
  function verlasseKunde() {
    const k = aktuellerKunde();
    if (k && istLeer(k)) { // nie beschriebene Kunden nicht mitschleppen
      zustand.kunden = zustand.kunden.filter((x) => x !== k);
      offen.delete(k);
      DB.loesche("kunden", k.kennung).catch(() => {});
    }
  }
  const REITER = ["kunde", "wuensche", "preis", "termin", "senden"];
  function zeige(ansicht, ausVerlauf) {
    ausstehendesSpeichern();
    if (ansicht === "liste") {
      verlasseKunde();
      zustand.aktuell = null;
      zustand.kalender = null;
    }
    const wechselImKunden = REITER.includes(ansicht) && REITER.includes(zustand.ansicht);
    zustand.ansicht = ansicht;
    zustand.ergebnis = ansicht === "senden" ? zustand.ergebnis : null;
    if (!ausVerlauf) {
      // Zwischen den Reitern eines Kunden wird der Verlauf nur ersetzt, damit „Zurück“ zur Kundenliste führt
      try {
        const stand = { ansicht, kennung: zustand.aktuell };
        if (wechselImKunden) history.replaceState(stand, ""); else history.pushState(stand, "");
      } catch (e) { /* Verlauf nicht verfügbar */ }
    }
    zeichne();
    window.scrollTo(0, 0);
  }
  window.addEventListener("popstate", (ev) => {
    const s = ev.state;
    if (s && s.ansicht) { zustand.aktuell = s.kennung || null; zeige(zustand.aktuell || s.ansicht === "einstellungen" ? s.ansicht : "liste", true); }
    else zeige("liste", true);
  });

  function zeichne() {
    zeichneKopf();
    wurzel.replaceChildren();
    const k = aktuellerKunde();
    if (!["liste", "einstellungen"].includes(zustand.ansicht) && !k) zustand.ansicht = "liste";
    const bauer = { liste: ansichtListe, einstellungen: ansichtEinstellungen, kunde: ansichtKunde, wuensche: ansichtWuensche, preis: ansichtPreis, termin: ansichtTermin, senden: ansichtSenden }[zustand.ansicht];
    wurzel.append(bauer(k));
    zeichneLeiste();
    document.body.dataset.ansicht = zustand.ansicht;
  }

  // ---------- Ansicht: Kundenliste ----------

  function statusZeile(k) {
    const gesendet = k.gesendet && (k.gesendetMs || 0) >= (k.geaendertMs || 0);
    if (!k.gesendet) return el("span", { class: "merker nein", text: "noch nicht gesendet" });
    if (!gesendet) return el("span", { class: "merker nein", text: "geändert seit dem Senden (gesendet am " + k.gesendet + ")" });
    return el("span", { class: "merker ja", text: "gesendet am " + k.gesendet });
  }

  function ansichtListe() {
    const box = el("div", { class: "seite" });
    box.append(el("button", { type: "button", class: "knopf gross", id: "neuer-kunde", onclick: neuerKunde, text: "+ Neuer Kunde" }));
    const offene = zustand.kunden.filter((k) => !k.gesendet || (k.gesendetMs || 0) < (k.geaendertMs || 0)).length;
    if (offene) box.append(el("p", { class: "warnzeile", text: offene === 1 ? "1 Kunde noch nicht gesendet" : offene + " Kunden noch nicht gesendet" }));
    if (!zustand.kunden.length) box.append(el("p", { class: "leer", text: "Noch keine Kunden. Tippe auf „Neuer Kunde“, um den Vor-Ort-Termin aufzunehmen." }));
    const sortiert = [...zustand.kunden].sort((a, b) => (b.geaendertMs || 0) - (a.geaendertMs || 0));
    const liste = el("ul", { class: "kundenliste" });
    for (const k of sortiert) {
      const ort = Kern.baustellenText(k.werte);
      const loeschen = el("button", { type: "button", class: "knopf klein loeschen" });
      zweiTipper(loeschen, "Löschen", () => "„" + Kern.anzeigeName(k) + "“ wirklich löschen? Nochmal tippen", () => loescheKunde(k));
      liste.append(el("li", { class: "kunde" },
        el("button", { type: "button", class: "kunde-auswahl", onclick: () => { zustand.aktuell = k.kennung; zeige("kunde"); } },
          el("strong", { text: Kern.anzeigeName(k) }),
          ort ? el("span", { class: "unterzeile", text: ort }) : null,
          statusZeile(k)),
        loeschen));
    }
    box.append(liste);
    return box;
  }

  function neuerKunde() {
    const k = Kern.neuerKunde();
    k.geaendertMs = Date.now();
    zustand.kunden.push(k);
    DB.schreibe("kunden", k).catch(() => {});
    zustand.aktuell = k.kennung;
    zeige("kunde");
  }
  async function loescheKunde(k) {
    zustand.kunden = zustand.kunden.filter((x) => x !== k);
    offen.delete(k);
    if (zustand.aktuell === k.kennung) zustand.aktuell = null;
    speicherLauf = speicherLauf.then(() => DB.loesche("kunden", k.kennung)).catch(() => meldung("Löschen hat nicht geklappt."));
    await speicherLauf;
    zeichne();
  }

  // ---------- Ansicht: Kunde ----------

  function karte(titel, ...inhalt) {
    return el("section", { class: "karte" }, titel ? el("h2", { text: titel }) : null, ...inhalt);
  }

  function notizBlock(kunde) {
    const name = Kern.feldName(zustand.inhalt, "feldNotizen");
    const box = karte("Notizen");
    const liste = el("div", { class: "notizen" });
    const zeichneNotizen = () => {
      liste.replaceChildren();
      const anzahl = Kern.notizAnzahl(kunde.werte, name);
      for (let i = 1; i <= anzahl; i++) {
        const schluessel = K.notizText(name, i);
        const hatText = () => String(kunde.werte[schluessel] || "").trim() !== "";
        const entfernen = el("button", { type: "button", class: "knopf klein", text: "Entfernen" });
        const zeigeEntfernen = () => { entfernen.hidden = !(anzahl > 1 || hatText()); };
        const feld = textFeld(kunde, schluessel, "Notiz " + i, { lang: true, zeilen: 3, beiAenderung: zeigeEntfernen });
        const aktion = () => { Kern.entferneNotiz(kunde.werte, name, i); merke(kunde); zeichneNotizen(); };
        let bereit = false;
        let timer = null;
        entfernen.addEventListener("click", () => {
          if (hatText() && !bereit) {
            bereit = true; entfernen.textContent = "Wirklich entfernen? Nochmal tippen"; entfernen.classList.add("gefahr");
            timer = setTimeout(() => { bereit = false; entfernen.textContent = "Entfernen"; entfernen.classList.remove("gefahr"); }, 5 * 1000);
            return;
          }
          clearTimeout(timer);
          aktion();
        });
        zeigeEntfernen();
        liste.append(el("div", { class: "notiz" }, feld, entfernen));
      }
      weiter.disabled = anzahl >= Kern.NOTIZ_MAX;
    };
    const weiter = el("button", { type: "button", class: "knopf", text: "+ Weitere Notiz", onclick: () => { if (Kern.weitereNotiz(kunde.werte, name)) { merke(kunde); zeichneNotizen(); } } });
    zeichneNotizen();
    box.append(liste, weiter);
    return box;
  }

  function ansichtKunde(kunde) {
    const box = el("div", { class: "seite" });
    box.append(karte("Kontakt",
      anredeGruppe(kunde),
      textFeld(kunde, K.form(FEST.vorname), "Vorname", { attribute: { autocomplete: "given-name" }, beiAenderung: () => {} }),
      textFeld(kunde, K.form(FEST.nachname), "Nachname", { attribute: { autocomplete: "family-name" } }),
      textFeld(kunde, K.form(FEST.telefon), "Telefon", { type: "tel", attribute: { autocomplete: "tel" } }),
      textFeld(kunde, K.form(FEST.email), "E-Mail-Adresse", { type: "email", attribute: { autocomplete: "email", autocapitalize: "none", spellcheck: "false" } })));

    box.append(karte("Baustellenadresse",
      adressFelder(kunde, { strasse: FEST.strasse, plz: FEST.plz, ort: FEST.ort }, "ortAuto")));

    const rechnung = el("div", { class: "rechnung" });
    const zeichneRechnung = () => {
      rechnung.replaceChildren();
      if (kunde.rechnungGleich === false) {
        rechnung.append(
          textFeld(kunde, K.form(FEST.rName), "Name / Firma"),
          adressFelder(kunde, { strasse: FEST.rStrasse, plz: FEST.rPlz, ort: FEST.rOrt }, "rechnungOrtAuto"));
      }
    };
    const gleich = el("input", { type: "checkbox", checked: kunde.rechnungGleich !== false });
    gleich.addEventListener("change", () => { kunde.rechnungGleich = gleich.checked; merke(kunde); zeichneRechnung(); });
    zeichneRechnung();
    box.append(karte("Rechnungsadresse", el("label", { class: "haken" }, gleich, el("span", { text: "wie Baustellenadresse" })), rechnung));

    box.append(notizBlock(kunde));

    const felder = (zustand.inhalt.felder || []);
    if (felder.length) {
      const weitere = karte("Weitere Angaben");
      for (const f of felder) {
        if (f.art === "auswahl") weitere.append(auswahlGruppe(kunde, f));
        else weitere.append(textFeld(kunde, K.form(f.name), f.name, { lang: f.art === "lang", zeilen: 3 }));
      }
      box.append(weitere);
    }
    return box;
  }

  // ---------- Ansicht: Wünsche ----------

  function ansichtWuensche(kunde) {
    const box = el("div", { class: "seite" });
    const gruppen = Kern.gruppiereWuensche(zustand.inhalt.wuensche);
    if (!gruppen.length) return el("p", { class: "leer", text: "Keine Wunschliste in den Inhalten gefunden." });
    gruppen.forEach((g, index) => {
      const zaehler = el("span", { class: "zaehler" });
      const aktualisiere = () => {
        const n = g.wuensche.filter((w) => kunde.werte[K.notiz(w.text)] === true).length;
        zaehler.textContent = n ? n + " gewählt" : "";
        zaehler.classList.toggle("leer", !n);
      };
      const name = g.name || "Weitere Wünsche";
      const details = el("details", { class: "kategorie", open: zustand.offeneKategorien.has(name) || (index === 0 && !zustand.offeneKategorien.size) });
      details.addEventListener("toggle", () => { if (details.open) zustand.offeneKategorien.add(name); else zustand.offeneKategorien.delete(name); });
      details.append(el("summary", {}, el("span", { class: "kategorie-name", text: name }), zaehler));
      for (const w of g.wuensche) details.append(haken(kunde, K.notiz(w.text), w.text, aktualisiere, "haken wunsch"));
      aktualisiere();
      box.append(details);
    });
    return box;
  }

  // ---------- Ansicht: Preis ----------

  function ansichtPreis(kunde) {
    const box = el("div", { class: "seite" });
    const flaecheKarte = karte(null);
    const ergebnis = el("div", { class: "ergebnis" });

    const zeichneErgebnis = () => {
      ergebnis.replaceChildren();
      const u = Kern.ueberschlag(zustand.inhalt, kunde.werte, zustand.stufen);
      if (u.stufenFehlen) {
        ergebnis.append(el("div", { class: "karte hinweis" },
          el("p", { text: "Preise sind auf diesem Handy noch nicht eingerichtet. Öffne den Einrichtungs-Link oder trage die Stufen in den Einstellungen ein." }),
          el("button", { type: "button", class: "knopf", text: "Zu den Einstellungen", onclick: () => { zustand.zurueckAnsicht = "preis"; zeige("einstellungen"); } })));
        return;
      }
      if (!u.gewaehlt.length) ergebnis.append(el("p", { class: "leer", text: "Noch keine Wünsche angehakt." }));
      for (const k of u.karten) {
        const wuenscheListe = el("div", { class: "wunsch-detail" });
        if (u.gewaehlt.length) {
          wuenscheListe.append(el("ul", {}, ...k.abgedeckt.map((w) => el("li", { text: w.text }))));
          if (k.nichtEnthalten.length) {
            wuenscheListe.append(el("div", { class: "nicht-enthalten-titel", text: "Nicht enthalten:" }),
              el("ul", { class: "nicht-enthalten" }, ...k.nichtEnthalten.map((w) => el("li", { text: w.text + " (ab " + (zustand.stufen[w.stufe - 1] ? zustand.stufen[w.stufe - 1].name : "Stufe " + w.stufe) + ")" }))));
          }
        }
        ergebnis.append(el("section", { class: "stufe" + (k.vorn ? " vorn" : ""), "data-stufe": k.nummer },
          el("div", { class: "stufe-kopf" },
            el("h3", { text: k.name }),
            zustand.kundenansicht ? null : el("span", { class: "satz", text: Kern.formatiereEuro(k.preis) + "/m²" })),
          k.vorn ? el("div", { class: "vorn-hinweis", text: "Höchste von den Wünschen benötigte Stufe" }) : null,
          el("div", { class: "betrag", text: k.betrag == null ? "–" : Kern.formatiereEuro(k.betrag) }),
          u.gewaehlt.length ? el("div", { class: "abdeckung", text: k.abgedeckt.length + " von " + u.gewaehlt.length + " Wünschen abgedeckt" }) : null,
          u.gewaehlt.length ? el("details", { class: "stufe-details", open: k.vorn }, el("summary", { text: "Wünsche anzeigen" }), wuenscheListe) : null));
      }
      if (u.qm == null) ergebnis.prepend(el("p", { class: "leer", text: "Gib die Fläche ein, dann erscheinen die Endbeträge." }));
    };

    const zeichneFlaeche = () => {
      flaecheKarte.replaceChildren();
      const flaechenName = Kern.feldName(zustand.inhalt, "feldFlaeche");
      const anzahl = Kern.badAnzahl(kunde.werte);
      flaecheKarte.append(el("h2", { text: "Fläche" }));
      if (anzahl <= 1) {
        flaecheKarte.append(textFeld(kunde, K.qm, flaechenName, {
          attribute: { inputmode: "decimal", placeholder: "z. B. 6,5" }, beiAenderung: zeichneErgebnis,
        }));
      } else {
        const summe = el("div", { class: "bad-summe" });
        const summeNeu = () => { summe.textContent = anzahl + " Bäder · gesamt " + (kunde.werte[K.qm] ? kunde.werte[K.qm] + " m²" : "–"); };
        for (let i = 1; i <= anzahl; i++) {
          flaecheKarte.append(el("div", { class: "bad-zeile" },
            textFeld(kunde, K.badName(i), "Bad " + i + " – Bezeichnung", { klasse: "breit", attribute: { placeholder: "z. B. Hauptbad" }, beiAenderung: (w) => { Kern.setzeBadName(kunde.werte, i, w); } }),
            textFeld(kunde, K.badQm(i), "Bad " + i + " – m²", {
              klasse: "kurz", attribute: { inputmode: "decimal", placeholder: "6,5" },
              beiAenderung: (w) => { Kern.setzeBadQm(kunde.werte, i, w); summeNeu(); zeichneErgebnis(); },
            })));
        }
        summeNeu();
        flaecheKarte.append(summe);
      }
      const aktionen = el("div", { class: "knopfzeile" },
        el("button", { type: "button", class: "knopf", disabled: anzahl >= Kern.BAD_MAX, text: "+ Weiteres Bad", onclick: () => { if (Kern.weiteresBad(kunde.werte)) { merke(kunde); zeichneFlaeche(); zeichneErgebnis(); } } }),
        anzahl > 1 ? el("button", { type: "button", class: "knopf", text: "Letztes Bad entfernen", onclick: () => { Kern.letztesBadEntfernen(kunde.werte); merke(kunde); zeichneFlaeche(); zeichneErgebnis(); } }) : null);
      flaecheKarte.append(aktionen);
    };

    zeichneFlaeche();
    zeichneErgebnis();
    box.append(flaecheKarte, ergebnis);
    return box;
  }

  // ---------- Ansicht: Termin ----------

  function ansichtTermin(kunde) {
    const name = Kern.feldName(zustand.inhalt, "feldUmsetzung");
    const schluessel = K.form(name);
    const box = el("div", { class: "seite" });
    const kalenderBox = karte(name);
    const info = el("div", { class: "kal-info", "aria-live": "polite" });
    const gitter = el("div", { class: "kal-gitter" });
    const monatName = el("span", { class: "kal-monat" });
    const eintragen = el("a", { class: "knopf gross", id: "kalender-eintrag", target: "_blank", rel: "noopener noreferrer", text: "In Google Kalender eintragen" });

    if (!zustand.kalender) {
      const t = Kern.zeitraumTeile(kunde.werte[schluessel]);
      const d = Kern.ausIso(t.von) || new Date();
      zustand.kalender = { jahr: d.getFullYear(), monat: d.getMonth() };
    }

    const zeichneKalender = () => {
      const { jahr, monat } = zustand.kalender;
      const raster = Kern.monatsRaster(jahr, monat);
      monatName.textContent = raster.name;
      const wert = kunde.werte[schluessel] || "";
      const t = Kern.zeitraumTeile(wert);
      const heute = Kern.isoTag(new Date());
      gitter.replaceChildren(...["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((w) => el("div", { class: "kal-wt", text: w })));
      for (let i = 0; i < raster.versatz; i++) gitter.append(el("div", { class: "kal-leer" }));
      for (let tag = 1; tag <= raster.tage; tag++) {
        const iso = Kern.isoTag(new Date(jahr, monat, tag));
        const rand = iso === t.von || iso === t.bis;
        const drin = t.von && t.bis && iso > t.von && iso < t.bis;
        gitter.append(el("button", {
          type: "button", class: "kal-tag" + (iso === heute ? " heute" : "") + (rand ? " rand" : "") + (drin ? " drin" : ""),
          "aria-label": Kern.deTag(iso), "aria-pressed": rand || drin ? "true" : "false", "data-tag": iso, text: String(tag),
          onclick: () => {
            Kern.setzeWert(kunde.werte, schluessel, Kern.spanneNachKlick(kunde.werte[schluessel], iso));
            merke(kunde);
            zeichneKalender();
          },
        }));
      }
      info.textContent = Kern.zeitraumText(wert) || "Ersten und letzten Tag anklicken (ein einzelner Tag gilt als frühester Beginn)";
      const link = Kern.kalenderLink(kunde.werte, zustand.inhalt, Kern.zusammenfassung(kunde, zustand.inhalt, zustand.stufen));
      if (link) { eintragen.setAttribute("href", link); eintragen.classList.remove("inaktiv"); eintragen.removeAttribute("aria-disabled"); }
      else { eintragen.removeAttribute("href"); eintragen.classList.add("inaktiv"); eintragen.setAttribute("aria-disabled", "true"); }
    };
    const blaettern = (n) => {
      const d = new Date(zustand.kalender.jahr, zustand.kalender.monat + n, 1);
      zustand.kalender = { jahr: d.getFullYear(), monat: d.getMonth() };
      zeichneKalender();
    };
    eintragen.addEventListener("click", (ev) => { if (!eintragen.getAttribute("href")) { ev.preventDefault(); meldung("Bitte zuerst einen Tag im Kalender wählen."); } });

    kalenderBox.append(
      el("div", { class: "kal-kopf" },
        el("button", { type: "button", class: "knopf klein", "aria-label": "Vorheriger Monat", text: "‹", onclick: () => blaettern(-1) }),
        monatName,
        el("button", { type: "button", class: "knopf klein", "aria-label": "Nächster Monat", text: "›", onclick: () => blaettern(1) })),
      gitter, info,
      el("div", { class: "knopfzeile" },
        el("button", { type: "button", class: "knopf", text: "Auswahl löschen", onclick: () => { Kern.setzeWert(kunde.werte, schluessel, ""); merke(kunde); zeichneKalender(); } })));
    zeichneKalender();
    box.append(kalenderBox, eintragen);
    return box;
  }

  // ---------- Anhänge (Fotos, Pläne) ----------

  function lesBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }
  async function bildVerkleinern(datei) {
    const bild = await createImageBitmap(datei, { imageOrientation: "from-image" });
    const g = Kern.skaliere(bild.width, bild.height, Kern.BILD_KANTE);
    const leinwand = document.createElement("canvas");
    leinwand.width = g.breite;
    leinwand.height = g.hoehe;
    const z = leinwand.getContext("2d");
    z.fillStyle = "#ffffff"; // durchsichtige PNG nicht schwarz werden lassen
    z.fillRect(0, 0, g.breite, g.hoehe);
    z.drawImage(bild, 0, 0, g.breite, g.hoehe);
    if (bild.close) bild.close();
    const blob = await new Promise((resolve) => leinwand.toBlob(resolve, "image/jpeg", Kern.BILD_QUALITAET));
    if (!blob) throw new Error("Bild konnte nicht umgewandelt werden.");
    return lesBase64(blob);
  }
  async function haengeAn(kunde, datei) {
    const typ = datei.type || (/\.pdf$/i.test(datei.name) ? "application/pdf" : "");
    const pruefung = Kern.anhangPruefen(kunde, typ, datei.size);
    if (!pruefung.ok) { meldung(pruefung.grund, 5 * 1000); return false; }
    const nummer = Kern.naechsteAnhangNummer(kunde);
    try {
      if (typ === "application/pdf") {
        kunde.anhaenge.push({ name: Kern.anhangName(typ, nummer), typ, daten: await lesBase64(datei) });
      } else {
        kunde.anhaenge.push({ name: Kern.anhangName("image/jpeg", nummer), typ: "image/jpeg", daten: await bildVerkleinern(datei) });
      }
    } catch (e) {
      meldung("Dieses Bild kann das Handy nicht lesen. Bitte als JPEG aufnehmen.", 6000);
      return false;
    }
    merke(kunde);
    return true;
  }

  // ---------- Ansicht: Senden ----------

  function herunterladen(name, inhaltText) {
    const blob = new Blob([inhaltText], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function markiereGesendet(kunde) {
    kunde.gesendet = Kern.jetztText();
    kunde.gesendetMs = Date.now();
    offen.add(kunde);
    ausstehendesSpeichern();
  }

  async function sende(kunde) {
    await ausstehendesSpeichern();
    const jetzt = Kern.jetztText();
    const lesbar = Kern.zusammenfassung(kunde, zustand.inhalt, zustand.stufen);
    const datei = Kern.baueDatendatei(kunde, zustand.inhalt, zustand.stufen, jetzt);
    const name = Kern.dateiname(kunde, jetzt.slice(0, 10));
    const env = {
      neueDatei: (bytes, n, typ) => new File([bytes], n, { type: typ }),
      kannTeilen: typeof navigator.canShare === "function" ? (d) => navigator.canShare(d) : null,
      teilen: typeof navigator.share === "function" ? (d) => navigator.share(d) : null,
      herunterladen,
      kopieren: navigator.clipboard && navigator.clipboard.writeText ? (t) => navigator.clipboard.writeText(t) : null,
    };
    const r = await Kern.senden(kunde, lesbar, datei, name, env);
    if (r.weg === "alles" || r.weg === "nurDaten") {
      markiereGesendet(kunde);
      zustand.ergebnis = { art: "geteilt", text: r.weg === "alles" ? "Über das Teilen-Menü gesendet (Text, Datendatei und Anhänge)." : "Über das Teilen-Menü gesendet (Text und Datendatei; die Anhänge stecken in der Datendatei)." };
    } else if (r.weg === "abbruch") {
      zustand.ergebnis = { art: "abbruch", text: "Senden abgebrochen. Nichts wurde als gesendet markiert." };
    } else {
      zustand.ergebnis = { art: "download", name, kopiert: r.kopiert };
    }
    zeichne();
  }

  function ansichtSenden(kunde) {
    const box = el("div", { class: "seite" });
    const status = el("div", { class: "sende-status" }, statusZeile(kunde));
    box.append(karte("Zusammenfassung", el("pre", { class: "zusammenfassung", id: "zusammenfassung", text: Kern.zusammenfassung(kunde, zustand.inhalt, zustand.stufen) })));

    // Anhänge
    const kacheln = el("div", { class: "kacheln" });
    const eingabe = el("input", { type: "file", accept: "image/*,application/pdf", multiple: true, class: "versteckt", id: "anhang-eingabe", "aria-label": "Foto oder Plan wählen" });
    const zeichneKacheln = () => {
      kacheln.replaceChildren(...kunde.anhaenge.map((a, i) => {
        const vorschau = a.typ === "application/pdf"
          ? el("div", { class: "pdf-kachel", text: "PDF" })
          : el("img", { src: "data:" + a.typ + ";base64," + a.daten, alt: a.name });
        const weg = el("button", { type: "button", class: "knopf klein", text: "Entfernen", "aria-label": a.name + " entfernen", onclick: () => { kunde.anhaenge.splice(i, 1); merke(kunde); zeichneKacheln(); zeichneZusammenfassung(); } });
        return el("div", { class: "kachel" }, vorschau, el("span", { class: "kachel-name", text: a.name }), weg);
      }));
      knopfAnhang.disabled = kunde.anhaenge.length >= Kern.ANHANG_MAX;
      zaehlerAnhang.textContent = kunde.anhaenge.length + " von " + Kern.ANHANG_MAX;
    };
    const knopfAnhang = el("button", { type: "button", class: "knopf", id: "anhang-knopf", text: "Foto oder Plan anhängen", onclick: () => eingabe.click() });
    const zaehlerAnhang = el("span", { class: "zaehler" });
    eingabe.addEventListener("change", async () => {
      const dateien = [...eingabe.files];
      eingabe.value = "";
      for (const d of dateien) await haengeAn(kunde, d);
      zeichneKacheln();
      zeichneZusammenfassung();
    });
    const zeichneZusammenfassung = () => { const p = document.getElementById("zusammenfassung"); if (p) p.textContent = Kern.zusammenfassung(kunde, zustand.inhalt, zustand.stufen); };
    box.append(karte("Fotos und Pläne", el("div", { class: "knopfzeile" }, knopfAnhang, zaehlerAnhang), eingabe, kacheln));
    zeichneKacheln();

    // Senden
    const sendeKarte = karte("Senden", status);
    sendeKarte.append(el("button", { type: "button", class: "knopf gross primaer", id: "senden-knopf", text: "Senden", onclick: () => sende(kunde) }),
      el("p", { class: "klein-text", text: "Öffnet das Teilen-Menü (E-Mail oder WhatsApp an dich selbst). Der Text steht lesbar in der Datendatei." }));
    const e = zustand.ergebnis;
    if (e) {
      const ergebnisBox = el("div", { class: "ergebnis-box " + e.art, id: "sende-ergebnis", role: "status" });
      if (e.art === "download") {
        ergebnisBox.append(
          el("p", { text: "Das Teilen-Menü ist hier nicht verfügbar. Die Datei „" + e.name + "“ wurde heruntergeladen" + (e.kopiert ? " und der Text in die Zwischenablage kopiert." : ".") }),
          el("p", { text: "Schicke sie jetzt selbst per E-Mail oder WhatsApp an dich." }),
          el("button", { type: "button", class: "knopf", id: "als-gesendet", text: "Als gesendet markieren", onclick: () => { markiereGesendet(kunde); zustand.ergebnis = null; zeichne(); } }));
      } else {
        ergebnisBox.append(el("p", { text: e.text }));
      }
      sendeKarte.append(ergebnisBox);
    }
    box.append(sendeKarte);
    return box;
  }

  // ---------- Ansicht: Einstellungen ----------

  function stufenEditor() {
    let zeilen = zustand.stufen.length ? zustand.stufen.map((s) => ({ name: s.name, preis: String(s.preis).replace(".", ",") })) : [];
    const box = karte("Stufen und Preise");
    const liste = el("div", { class: "stufen-liste" });
    const meldungEl = el("p", { class: "klein-text", role: "status" });
    const erwartet = zustand.inhalt.stufenAnzahl;
    const zeichneZeilen = () => {
      liste.replaceChildren(...zeilen.map((z, i) => el("div", { class: "stufen-zeile" },
        el("label", { class: "feld breit" }, el("span", { class: "feldname", text: "Stufe " + (i + 1) + " – Name" }),
          el("input", { type: "text", value: z.name, oninput: (ev) => { z.name = ev.target.value; } })),
        el("label", { class: "feld kurz" }, el("span", { class: "feldname", text: "Stufe " + (i + 1) + " – € pro m²" }),
          el("input", { type: "text", inputmode: "decimal", value: z.preis, oninput: (ev) => { z.preis = ev.target.value; } })),
        el("button", { type: "button", class: "knopf klein", "aria-label": "Stufe " + (i + 1) + " entfernen", text: "✕", onclick: () => { zeilen.splice(i, 1); zeichneZeilen(); } }))));
    };
    zeichneZeilen();
    const speichern = async () => {
      const stufen = zeilen.map((z) => ({ name: z.name.trim(), preis: Kern.zahl(z.preis) }));
      if (stufen.length && !Kern.stufenGueltig(stufen)) { meldungEl.textContent = "Jede Stufe braucht einen Namen und einen Preis größer als 0."; return; }
      zustand.stufen = stufen;
      await DB.schreibe("einstellungen", { schluessel: "stufen", wert: stufen });
      meldungEl.textContent = stufen.length ? stufen.length + " Stufen gespeichert." : "Stufen gelöscht.";
      if (erwartet && stufen.length && stufen.length !== erwartet) meldungEl.textContent += " Achtung: Die Wunschliste rechnet mit " + erwartet + " Stufen.";
    };
    box.append(
      el("p", { class: "klein-text", text: erwartet ? "Die Wunschliste rechnet mit " + erwartet + " Stufen (aufsteigend: die erste ist die günstigste)." : "Stufen aufsteigend eintragen." }),
      liste,
      el("div", { class: "knopfzeile" },
        el("button", { type: "button", class: "knopf", text: "+ Stufe", onclick: () => { zeilen.push({ name: "", preis: "" }); zeichneZeilen(); } }),
        el("button", { type: "button", class: "knopf primaer", id: "stufen-speichern", text: "Speichern", onclick: speichern })),
      meldungEl);

    const linkFeld = el("textarea", { rows: 2, id: "einrichtungs-link", "aria-label": "Einrichtungs-Link einfügen", placeholder: "Einrichtungs-Link hier einfügen" });
    box.append(el("h3", { text: "Einrichtungs-Link" }), linkFeld,
      el("button", { type: "button", class: "knopf", id: "link-uebernehmen", text: "Übernehmen", onclick: async () => {
        const r = Kern.leseEinrichtung(linkFeld.value);
        if (!r) { meldungEl.textContent = "Der Link enthält keine gültigen Stufen."; return; }
        zustand.stufen = r.stufen;
        await DB.schreibe("einstellungen", { schluessel: "stufen", wert: r.stufen });
        zeilen = r.stufen.map((s) => ({ name: s.name, preis: String(s.preis).replace(".", ",") }));
        zeichneZeilen();
        linkFeld.value = "";
        meldungEl.textContent = r.stufen.length + " Stufen übernommen.";
      } }));
    return box;
  }

  function sicherungKarte() {
    const info = el("p", { class: "klein-text", role: "status" });
    const datei = el("input", { type: "file", accept: ".json,application/json", class: "versteckt", id: "sicherung-eingabe", "aria-label": "Sicherung einlesen" });
    datei.addEventListener("change", async () => {
      const f = datei.files[0];
      datei.value = "";
      if (!f) return;
      try {
        const kunden = Kern.liesSicherung(await f.text());
        for (const k of kunden) {
          const alt = zustand.kunden.findIndex((x) => x.kennung === k.kennung);
          if (alt >= 0) zustand.kunden[alt] = k; else zustand.kunden.push(k);
          await DB.schreibe("kunden", k);
        }
        info.textContent = kunden.length + " Kunden aus der Sicherung übernommen.";
      } catch (e) { info.textContent = "Diese Datei ist keine Vor-Ort-Sicherung."; }
    });
    return karte("Sicherung",
      el("p", { class: "klein-text", text: "Die Daten liegen nur auf diesem Handy. Nach jedem Termin senden – und ab und zu alles als Datei sichern." }),
      el("button", { type: "button", class: "knopf", id: "alle-sichern", text: "Alle Kunden als Datei sichern", onclick: async () => {
        await ausstehendesSpeichern();
        herunterladen("Vor-Ort Sicherung " + Kern.isoTag(new Date()) + ".vorort-sicherung.json", Kern.baueSicherung(zustand.kunden, Kern.jetztText()));
        info.textContent = zustand.kunden.length + " Kunden gesichert (Datei im Download-Ordner).";
      } }),
      el("button", { type: "button", class: "knopf", text: "Sicherung einlesen", onclick: () => datei.click() }), datei, info);
  }

  function ansichtEinstellungen() {
    const box = el("div", { class: "seite" });
    box.append(stufenEditor(), sicherungKarte());
    const v = window.VorOrtBau || window.VORORT_BAU || {};
    box.append(karte("Fassung",
      el("dl", { class: "fassung" },
        el("dt", { text: "App" }), el("dd", { id: "fassung-app", text: Kern.APP_FASSUNG }),
        el("dt", { text: "Inhalt" }), el("dd", { id: "fassung-inhalt", text: zustand.inhalt.fassung || "–" }),
        el("dt", { text: "Stand" }), el("dd", { text: v.stempel || "–" }),
        el("dt", { text: "Dauerhafter Speicher" }), el("dd", { text: zustand.dauerhaft == null ? "unbekannt" : zustand.dauerhaft ? "ja" : "nicht zugesagt – bitte regelmäßig senden" }),
        el("dt", { text: "Offline" }), el("dd", { id: "offline-status", text: "serviceWorker" in navigator && navigator.serviceWorker.controller ? "bereit" : "wird vorbereitet" }))));
    return box;
  }

  // ---------- Start ----------

  async function ladeInhalt() {
    try {
      const r = await fetch("inhalt.json");
      if (r.ok) zustand.inhalt = Object.assign(zustand.inhalt, await r.json());
    } catch (e) { meldung("Inhalt konnte nicht geladen werden.", 8000); }
  }

  function einrichtungAusAdresse() {
    if (!/#einrichtung=/.test(location.hash)) return null;
    const r = Kern.leseEinrichtung(location.hash);
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* ignorieren */ }
    return r;
  }

  async function start() {
    zustand.speicherOk = await DB.start();
    await ladeInhalt();
    const kunden = await DB.alle("kunden").catch(() => []);
    zustand.kunden = (kunden || []).map((k) => Object.assign({ werte: {}, anhaenge: [], rechnungGleich: true, ortAuto: "", rechnungOrtAuto: "", gesendet: null }, k));
    const einst = await DB.alle("einstellungen").catch(() => []);
    const gespeichert = (einst || []).find((e) => e.schluessel === "stufen");
    if (gespeichert && Kern.stufenGueltig(gespeichert.wert)) zustand.stufen = gespeichert.wert;

    const hatteLink = /#einrichtung=/.test(location.hash);
    const link = einrichtungAusAdresse();
    if (link) {
      zustand.stufen = link.stufen;
      await DB.schreibe("einstellungen", { schluessel: "stufen", wert: link.stufen });
      meldung("Eingerichtet: " + link.stufen.length + " Stufen übernommen.", 6000);
    } else if (hatteLink) {
      meldung("Der Einrichtungs-Link ist unvollständig. Bitte noch einmal öffnen.", 8000);
    }
    if (!zustand.speicherOk) meldung("Achtung: Dieser Browser speichert nichts. Bitte jeden Kunden gleich senden.", 10000);
    try {
      if (navigator.storage && navigator.storage.persist) zustand.dauerhaft = await navigator.storage.persist();
    } catch (e) { zustand.dauerhaft = null; }

    try { history.replaceState({ ansicht: "liste", kennung: null }, ""); } catch (e) { /* ignorieren */ }
    zeichne();
    document.body.classList.add("bereit");
  }

  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") ausstehendesSpeichern(); });
  window.addEventListener("pagehide", () => { ausstehendesSpeichern(); });
  window.addEventListener("hashchange", () => {
    const hatteLink = /#einrichtung=/.test(location.hash);
    const r = einrichtungAusAdresse();
    if (r) { zustand.stufen = r.stufen; DB.schreibe("einstellungen", { schluessel: "stufen", wert: r.stufen }); meldung("Eingerichtet: " + r.stufen.length + " Stufen übernommen.", 6000); zeichne(); }
    else if (hatteLink) { meldung("Der Einrichtungs-Link ist unvollständig. Bitte noch einmal öffnen.", 8000); }
  });

  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    const hatteSteuerung = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hatteSteuerung) meldung("Neue Fassung geladen – sie ist beim nächsten Start aktiv.", 6000);
      const s = document.getElementById("offline-status");
      if (s) s.textContent = "bereit";
    });
  }

  start();
})();
