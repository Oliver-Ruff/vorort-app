/* kern.js - Logik der Vor-Ort-App (ohne Oberfläche, ohne Browser-Zugriffe außer über übergebene Hilfen).
 *
 * Läuft im Browser (global VorOrtKern) und in Node (require) – so lässt sich alles ohne Browser testen.
 * Rechenweg, Speicherschlüssel und Kalender-Verknüpfung sind eine Kopie der Logik im Plugin qm-rechner
 * (.obsidian/plugins/qm-rechner/main.js: zahl, baederSumme, formatiereQm, notizTextSchluessel, zeitraumText,
 * oeffneKalenderEintrag, stufenlogik in aktualisieren). Ändert sich dort etwas, hier nachziehen.
 * Datenvertrag: Projektnotiz „Vor-Ort-App Ruff Badkonzepte“, Abschnitt „Datenvertrag vorort-1“.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VorOrtKern = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const APP_FASSUNG = "1.0.0";
  const FORMAT = "vorort-1";
  const MARKE = "=====VORORT-DATEN=====";
  const NOTIZ_MAX = 20;
  const BAD_MAX = 8;
  const ANHANG_MAX = 6;
  const BILD_KANTE = 1600;
  const BILD_QUALITAET = 0.8;
  const PDF_MAX_BYTES = 5 * 1024 * 1024;
  const KALENDER_TITEL = "Badsanierung";

  const FEST = {
    anrede: "Anrede", vorname: "Vorname", nachname: "Nachname", telefon: "Telefon", email: "E-Mail-Adresse",
    strasse: "Straße und Hausnummer", plz: "Postleitzahl", ort: "Ort",
    rStrasse: "Rechnung Straße und Hausnummer", rPlz: "Rechnung Postleitzahl", rOrt: "Rechnung Ort",
    rName: "Rechnung Name",
  };
  const RECHNUNG_FELDER = [FEST.rName, FEST.rStrasse, FEST.rPlz, FEST.rOrt];

  const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const NUR_BEGINN = " (Zeitspanne noch offen)";

  const euroFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
  const qmFormat = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 0, maximumFractionDigits: 2, useGrouping: false });

  // ---------- Zahlen ----------

  // Wie zahl() im Plugin: "6,5" -> 6.5, "1.234,5" -> 1234.5, ohne Ziffer NaN
  function zahl(text) {
    const t = String(text == null ? "" : text).replace(/[^\d.,]/g, "");
    if (!t) return NaN;
    return parseFloat(t.replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  }
  function formatiereQm(wert) { return qmFormat.format(Math.round(wert * 100) / 100); }
  function formatiereEuro(betrag) { return euroFormat.format(betrag) + " €"; }

  // ---------- Speicherschlüssel (identisch mit dem Plugin, ohne den Notizpfad davor) ----------

  const K = {
    qm: "#qm",
    badAnzahl: "#bad\n#anzahl",
    badName: (i) => "#bad\n" + i + "\nname",
    badQm: (i) => "#bad\n" + i + "\nqm",
    notiz: (text) => "#notiz\n" + text,
    form: (name, option) => "#form\n" + name + (option ? "\n" + option : ""),
    notizAnzahl: (name) => "#form\n" + name + "\n#anzahl",
    notizText: (name, nummer) => "#form\n" + name + "\n#n\n" + nummer,
  };

  // Leere Werte werden nicht gespeichert (nur true oder nicht leerer Text)
  function setzeWert(werte, schluessel, wert) {
    if (wert === true || (typeof wert === "string" && wert !== "")) werte[schluessel] = wert;
    else delete werte[schluessel];
  }
  function text(werte, schluessel) {
    const w = werte && werte[schluessel];
    return typeof w === "string" ? w : "";
  }
  function einzeilig(w) { return String(w || "").trim().replace(/\s*\n\s*/g, " "); }

  function feldName(inhalt, schluessel) {
    const standard = { feldUmsetzung: "Gewünschte Umsetzung", feldFlaeche: "Badgröße in m²", feldNotizen: "Notizen" };
    return (inhalt && inhalt[schluessel]) || standard[schluessel];
  }
  // Anzeige einer Auswahl-Option ohne eckige Platzhalter ("auf Empfehlung von [EMPFEHLER]" -> "auf Empfehlung von")
  function optionAnzeige(option) { return String(option).replace(/\s*\[[^\[\]]*\]/g, "").trim() || String(option); }

  // ---------- Bäder und Fläche ----------

  function badAnzahl(werte) {
    const n = parseInt(werte && werte[K.badAnzahl], 10);
    return isFinite(n) && n > 1 ? Math.min(BAD_MAX, n) : 1;
  }
  function baederSumme(werte) {
    const anzahl = badAnzahl(werte);
    if (anzahl <= 1) return "";
    let summe = 0;
    let hatZahl = false;
    for (let i = 1; i <= anzahl; i++) {
      const w = zahl(werte[K.badQm(i)]);
      if (!isFinite(w)) continue;
      summe += w;
      hatZahl = true;
    }
    return hatZahl ? formatiereQm(summe) : "";
  }
  function aktualisiereBadSumme(werte) {
    if (badAnzahl(werte) > 1) setzeWert(werte, K.qm, baederSumme(werte));
  }
  // Gesamtfläche als Zahl (NaN, wenn nichts eingetragen)
  function flaeche(werte) {
    if (badAnzahl(werte) > 1) {
      let summe = 0;
      let hat = false;
      for (let i = 1; i <= badAnzahl(werte); i++) {
        const w = zahl(werte[K.badQm(i)]);
        if (isFinite(w)) { summe += w; hat = true; }
      }
      return hat ? summe : NaN;
    }
    return zahl(werte[K.qm]);
  }
  function setzeFlaeche(werte, eingabe) { setzeWert(werte, K.qm, eingabe); }
  function setzeBadQm(werte, nummer, eingabe) {
    setzeWert(werte, K.badQm(nummer), eingabe);
    aktualisiereBadSumme(werte);
  }
  function setzeBadName(werte, nummer, eingabe) { setzeWert(werte, K.badName(nummer), eingabe); }
  function weiteresBad(werte) {
    const anzahl = badAnzahl(werte);
    if (anzahl >= BAD_MAX) return false;
    if (anzahl === 1) {
      const bisher = text(werte, K.qm);
      if (bisher) werte[K.badQm(1)] = bisher;
    }
    werte[K.badAnzahl] = String(anzahl + 1);
    aktualisiereBadSumme(werte);
    return true;
  }
  function letztesBadEntfernen(werte) {
    const anzahl = badAnzahl(werte);
    if (anzahl <= 1) return false;
    delete werte[K.badName(anzahl)];
    delete werte[K.badQm(anzahl)];
    if (anzahl === 2) {
      const erstes = text(werte, K.badQm(1));
      for (const k of Object.keys(werte)) if (k.startsWith("#bad\n")) delete werte[k];
      setzeWert(werte, K.qm, erstes);
    } else {
      werte[K.badAnzahl] = String(anzahl - 1);
      aktualisiereBadSumme(werte);
    }
    return true;
  }
  function baederText(werte) {
    const anzahl = badAnzahl(werte);
    if (anzahl <= 1) return "";
    const teile = [];
    for (let i = 1; i <= anzahl; i++) {
      const name = einzeilig(werte[K.badName(i)]) || "Bad " + i;
      const groesse = zahl(werte[K.badQm(i)]);
      teile.push(name + (isFinite(groesse) ? " " + formatiereQm(groesse) + " m²" : ""));
    }
    return anzahl + " Bäder: " + teile.join(", ");
  }

  // ---------- Notizen (mehrere freie Notizen je Kunde) ----------

  function notizAnzahl(werte, name) {
    const gespeichert = parseInt(werte[K.notizAnzahl(name)], 10);
    let anzahl = isFinite(gespeichert) && gespeichert > 1 ? Math.min(NOTIZ_MAX, gespeichert) : 1;
    for (let i = NOTIZ_MAX; i > anzahl; i--) if (String(werte[K.notizText(name, i)] || "").trim()) { anzahl = i; break; }
    return anzahl;
  }
  function notizTexte(werte, name) {
    const liste = [];
    for (let i = 1; i <= NOTIZ_MAX; i++) {
      const t = einzeilig(werte[K.notizText(name, i)]);
      if (t) liste.push({ nummer: i, text: t });
    }
    return liste;
  }
  function setzeNotiz(werte, name, nummer, eingabe) { setzeWert(werte, K.notizText(name, nummer), eingabe); }
  function weitereNotiz(werte, name) {
    const anzahl = notizAnzahl(werte, name);
    if (anzahl >= NOTIZ_MAX) return false;
    werte[K.notizAnzahl(name)] = String(anzahl + 1);
    return true;
  }
  function entferneNotiz(werte, name, nummer) {
    const anzahl = notizAnzahl(werte, name);
    if (anzahl <= 1) { delete werte[K.notizText(name, 1)]; return; }
    for (let i = nummer; i < anzahl; i++) setzeWert(werte, K.notizText(name, i), text(werte, K.notizText(name, i + 1)));
    delete werte[K.notizText(name, anzahl)];
    if (anzahl - 1 > 1) werte[K.notizAnzahl(name)] = String(anzahl - 1);
    else delete werte[K.notizAnzahl(name)];
  }

  // ---------- Wünsche, Stufen, Preisüberschlag ----------

  function gruppiereWuensche(liste) {
    const gruppen = [];
    const nachName = new Map();
    for (const w of liste || []) {
      const name = w.kategorie || "";
      if (!nachName.has(name)) { const g = { name, wuensche: [] }; nachName.set(name, g); gruppen.push(g); }
      nachName.get(name).wuensche.push(w);
    }
    return gruppen;
  }
  function angehakteWuensche(inhalt, werte) {
    return ((inhalt && inhalt.wuensche) || []).filter((w) => werte[K.notiz(w.text)] === true);
  }
  function stufenGueltig(stufen) {
    return Array.isArray(stufen) && stufen.length > 0
      && stufen.every((s) => s && typeof s.name === "string" && s.name.trim() && typeof s.preis === "number" && isFinite(s.preis) && s.preis > 0);
  }
  // Je Stufe der Endbetrag; höchste von den Wünschen benötigte Stufe; abgedeckte und nicht enthaltene Wünsche.
  // stufe eines Wunsches: 1, 2, 3 … (0 = ohne Stufe). Eine Karte deckt Wünsche mit stufe <= Kartennummer ab.
  function ueberschlag(inhalt, werte, stufen) {
    const gewaehlt = angehakteWuensche(inhalt, werte);
    const hoechste = gewaehlt.reduce((m, w) => Math.max(m, w.stufe || 0), 0);
    const f = flaeche(werte);
    const qm = isFinite(f) && f > 0 ? f : null;
    const liste = stufenGueltig(stufen) ? stufen : [];
    const karten = liste.map((s, i) => {
      const nummer = i + 1;
      return {
        nummer, name: s.name, preis: s.preis,
        betrag: qm == null ? null : Math.round(qm * s.preis),
        abgedeckt: gewaehlt.filter((w) => !w.stufe || w.stufe <= nummer),
        nichtEnthalten: gewaehlt.filter((w) => w.stufe > nummer),
        vorn: hoechste > 0 && nummer === hoechste,
      };
    });
    return { qm, gewaehlt, hoechste, karten, stufenFehlen: !liste.length };
  }

  // ---------- Kalender ----------

  const zwei = (n) => String(n).padStart(2, "0");
  function isoTag(d) { return d.getFullYear() + "-" + zwei(d.getMonth() + 1) + "-" + zwei(d.getDate()); }
  function ausIso(s) {
    const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    return t ? new Date(+t[1], +t[2] - 1, +t[3]) : null;
  }
  function deTag(s) {
    const d = ausIso(s);
    return d ? zwei(d.getDate()) + "." + zwei(d.getMonth() + 1) + "." + d.getFullYear() : "";
  }
  // Gespeichert: "JJJJ-MM-TT" (ein Tag = frühester Beginn) oder "JJJJ-MM-TT|JJJJ-MM-TT"
  function zeitraumTeile(wert) {
    const [von, bis] = String(wert || "").split("|");
    if (!ausIso(von)) return { von: "", bis: "", einzel: false };
    const hatBis = !!ausIso(bis) && bis !== von;
    return { von, bis: hatBis ? bis : "", einzel: !hatBis };
  }
  function zeitraumText(wert) {
    const t = zeitraumTeile(wert);
    if (!t.von) return "";
    if (t.einzel) return "ab " + deTag(t.von) + NUR_BEGINN;
    const tage = Math.round((ausIso(t.bis) - ausIso(t.von)) / 86400000) + 1;
    return deTag(t.von) + " bis " + deTag(t.bis) + " (" + tage + " Tage)";
  }
  // Auswahl nach Klick auf einen Tag (gleiche Regeln wie im Plugin)
  function spanneNachKlick(wert, iso) {
    const [von, bis] = String(wert || "").split("|");
    if (iso === von && !bis) return "";
    if (bis && iso === von) return bis;
    if (bis && iso === bis) return von;
    if (!von || bis) return iso;
    return iso < von ? iso + "|" + von : von + "|" + iso;
  }
  function monatsRaster(jahr, monat) {
    const erster = new Date(jahr, monat, 1);
    return { versatz: (erster.getDay() + 6) % 7, tage: new Date(jahr, monat + 1, 0).getDate(), name: MONATE[erster.getMonth()] + " " + erster.getFullYear() };
  }
  function kalenderDatum(iso) { return iso.replace(/-/g, ""); }
  // Ganztägiger Google-Kalender-Eintrag (Ende exklusiv). Gibt null zurück, wenn kein Tag gewählt ist.
  function kalenderLink(werte, inhalt, beschreibung) {
    const t = zeitraumTeile(text(werte, K.form(feldName(inhalt, "feldUmsetzung"))));
    if (!t.von) return null;
    const letzter = t.bis || t.von;
    const ende = ausIso(letzter);
    ende.setDate(ende.getDate() + 1);
    const name = kundenName(werte);
    const ort = baustellenText(werte);
    let details = beschreibung || "";
    if (details.length > 1800) details = details.slice(0, 1800) + "…";
    const teile = [
      "action=TEMPLATE",
      "text=" + encodeURIComponent(KALENDER_TITEL + (name ? " – " + name : "")),
      "dates=" + kalenderDatum(t.von) + "/" + kalenderDatum(isoTag(ende)),
      "ctz=" + encodeURIComponent("Europe/Berlin"),
      "details=" + encodeURIComponent(details),
    ];
    if (ort) teile.push("location=" + encodeURIComponent(ort));
    return "https://calendar.google.com/calendar/render?" + teile.join("&");
  }

  // ---------- Kunde ----------

  function jetztText(d) {
    d = d || new Date();
    return isoTag(d) + " " + zwei(d.getHours()) + ":" + zwei(d.getMinutes());
  }
  function zufall(laenge) {
    const zeichen = "0123456789abcdefghijklmnopqrstuvwxyz";
    let s = "";
    const c = typeof crypto !== "undefined" && crypto.getRandomValues ? crypto : null;
    const zufallsBytes = c ? c.getRandomValues(new Uint8Array(laenge)) : null;
    for (let i = 0; i < laenge; i++) s += zeichen[(zufallsBytes ? zufallsBytes[i] : Math.floor(Math.random() * 256)) % zeichen.length];
    return s;
  }
  function neuerKunde(jetzt) {
    const t = jetzt || jetztText();
    return { kennung: "vorort-" + zufall(12), angelegt: t, geaendert: t, werte: {}, anhaenge: [], rechnungGleich: true, ortAuto: "", rechnungOrtAuto: "", gesendet: null };
  }
  function kundenName(werte) {
    return [text(werte, K.form(FEST.vorname)), text(werte, K.form(FEST.nachname))].map((x) => x.trim()).filter(Boolean).join(" ");
  }
  function anzeigeName(kunde) { return kundenName(kunde.werte) || "Neuer Kunde"; }
  function anrede(werte) {
    return ["Herr", "Frau"].find((a) => werte[K.form(FEST.anrede, a)] === true) || "";
  }
  function adresszeile(strasse, plz, ort) {
    const hinten = [plz, ort].map((x) => einzeilig(x)).filter(Boolean).join(" ");
    return [einzeilig(strasse), hinten].filter(Boolean).join(", ");
  }
  function baustellenText(werte) {
    return adresszeile(text(werte, K.form(FEST.strasse)), text(werte, K.form(FEST.plz)), text(werte, K.form(FEST.ort)));
  }
  function rechnungsText(werte) {
    const adr = adresszeile(text(werte, K.form(FEST.rStrasse)), text(werte, K.form(FEST.rPlz)), text(werte, K.form(FEST.rOrt)));
    return [einzeilig(text(werte, K.form(FEST.rName))), adr].filter(Boolean).join(", ");
  }
  // Werte so, wie sie in der Datendatei stehen: ohne leere Werte, Rechnungsadresse nur bei Abweichung
  function sauberWerte(kunde) {
    const w = {};
    for (const k of Object.keys(kunde.werte || {})) {
      const v = kunde.werte[k];
      if (!(v === true || (typeof v === "string" && v.trim() !== ""))) continue;
      if (kunde.rechnungGleich !== false && RECHNUNG_FELDER.some((f) => k === K.form(f))) continue;
      w[k] = v;
    }
    return w;
  }

  // ---------- Zusammenfassung (lesbarer Text) ----------

  function gewaehlteOptionen(werte, feld) {
    return (feld.optionen || []).filter((o) => werte[K.form(feld.name, o)] === true).map(optionAnzeige);
  }
  function wunschZeilen(inhalt, werte) {
    const gewaehlt = angehakteWuensche(inhalt, werte);
    const hatKategorien = ((inhalt && inhalt.wuensche) || []).some((w) => !!w.kategorie);
    if (!hatKategorien) return gewaehlt.map((w) => "- " + w.text);
    const zeilen = [];
    for (const g of gruppiereWuensche(gewaehlt)) {
      if (!g.name) for (const w of g.wuensche) zeilen.push("- " + w.text);
      else zeilen.push("- " + g.name + ": " + g.wuensche.map((w) => w.text).join(", "));
    }
    return zeilen;
  }

  function zusammenfassung(kunde, inhalt, stufen) {
    const w = kunde.werte;
    const z = [];
    const name = kundenName(w);
    const a = anrede(w);
    z.push("Vor-Ort-Termin: " + ([a, name].filter(Boolean).join(" ") || "Neuer Kunde"));
    z.push("Aufgenommen: " + kunde.angelegt);

    const kontakt = [];
    if (text(w, K.form(FEST.telefon)).trim()) kontakt.push("- Telefon: " + einzeilig(text(w, K.form(FEST.telefon))));
    if (text(w, K.form(FEST.email)).trim()) kontakt.push("- E-Mail-Adresse: " + einzeilig(text(w, K.form(FEST.email))));
    const baustelle = baustellenText(w);
    if (baustelle) kontakt.push("- Baustelle: " + baustelle);
    if (kunde.rechnungGleich === false) {
      const r = rechnungsText(w);
      if (r) kontakt.push("- Rechnungsadresse: " + r);
    }
    if (kontakt.length) z.push("", "Kontakt:", ...kontakt);

    const wuensche = wunschZeilen(inhalt, w);
    if (wuensche.length) z.push("", "Wünsche:", ...wuensche);

    const weitere = [];
    for (const f of (inhalt && inhalt.felder) || []) {
      if (f.art === "auswahl") {
        const g = gewaehlteOptionen(w, f);
        if (g.length) weitere.push("- " + f.name + ": " + g.join(", "));
      } else {
        const v = einzeilig(text(w, K.form(f.name)));
        if (v) weitere.push("- " + f.name + ": " + v);
      }
    }
    if (weitere.length) z.push("", "Weitere Angaben:", ...weitere);

    const bad = [];
    const qm = einzeilig(text(w, K.qm));
    if (qm) bad.push("- " + feldName(inhalt, "feldFlaeche") + ": " + qm);
    const baeder = baederText(w);
    if (baeder) bad.push("- Bäder: " + baeder);
    const u = ueberschlag(inhalt, w, stufen);
    if (u.qm != null && u.karten.length) {
      bad.push("- Preisüberschlag: " + u.karten.map((k) => k.name + " " + formatiereEuro(k.betrag)).join(" · "));
      if (u.hoechste > 0 && u.karten[u.hoechste - 1]) bad.push("- Höchste von den Wünschen benötigte Stufe: " + u.karten[u.hoechste - 1].name);
    }
    const umsetzung = zeitraumText(text(w, K.form(feldName(inhalt, "feldUmsetzung")))).replace(/\s*\(\d+ Tage\)$/, "");
    if (umsetzung) bad.push("- " + feldName(inhalt, "feldUmsetzung") + ": " + umsetzung);
    if (bad.length) z.push("", "Bad und Termin:", ...bad);

    const notizen = notizTexte(w, feldName(inhalt, "feldNotizen")).map((n) => "- Notiz " + n.nummer + ": " + n.text);
    if (notizen.length) z.push("", "Notizen:", ...notizen);

    if (kunde.anhaenge && kunde.anhaenge.length) z.push("", "Anhänge: " + kunde.anhaenge.map((x) => x.name).join(", "));
    return z.join("\n");
  }

  // ---------- Datendatei (Datenvertrag vorort-1) ----------

  function dateiBereinigen(s) {
    return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
  }
  function dateiname(kunde, datumIso) {
    const nach = dateiBereinigen(text(kunde.werte, K.form(FEST.nachname))) || "Kunde";
    return "Vor-Ort " + nach + " " + (datumIso || isoTag(new Date())) + ".vorort.txt";
  }
  function anhangName(typ, nummer) {
    if (typ === "application/pdf") return "plan-" + nummer + ".pdf";
    if (typ === "image/png") return "foto-" + nummer + ".png";
    return "foto-" + nummer + ".jpg";
  }
  function baueNutzlast(kunde, gesendet) {
    return {
      format: FORMAT, app: APP_FASSUNG, gesendet,
      kunde: {
        kennung: kunde.kennung, angelegt: kunde.angelegt, werte: sauberWerte(kunde),
        anhaenge: (kunde.anhaenge || []).map((x) => ({ name: x.name, typ: x.typ, daten: x.daten })),
      },
    };
  }
  function baueDatendatei(kunde, inhalt, stufen, gesendet) {
    const lesbar = zusammenfassung(kunde, inhalt, stufen);
    return lesbar + "\n\n" + MARKE + "\n" + JSON.stringify(baueNutzlast(kunde, gesendet));
  }
  function liesDatendatei(inhaltText) {
    const t = String(inhaltText).replace(/\r\n/g, "\n");
    const pos = t.indexOf("\n" + MARKE + "\n");
    if (pos < 0) throw new Error("Keine Vor-Ort-Daten in der Datei.");
    const zeile = t.slice(pos + MARKE.length + 2).split("\n")[0];
    const daten = JSON.parse(zeile);
    if (!daten || daten.format !== FORMAT) throw new Error("Unbekanntes Format: " + (daten && daten.format));
    return daten;
  }

  // Alle Kunden als eine Sicherungsdatei (JSON) – inklusive Anhängen
  function baueSicherung(kunden, jetzt) {
    return JSON.stringify({ format: "vorort-sicherung-1", app: APP_FASSUNG, erstellt: jetzt, kunden });
  }
  function liesSicherung(inhaltText) {
    const daten = JSON.parse(inhaltText);
    if (!daten || daten.format !== "vorort-sicherung-1" || !Array.isArray(daten.kunden)) throw new Error("Keine Vor-Ort-Sicherung.");
    return daten.kunden.filter((k) => k && typeof k.kennung === "string" && k.werte && typeof k.werte === "object");
  }

  // ---------- Einrichtungs-Link (#einrichtung=<base64url-JSON>) ----------

  function bytesZuBase64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function base64ZuBytes(b64) {
    const s = atob(b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes;
  }
  function utf8Bytes(s) { return new TextEncoder().encode(s); }
  function einrichtungsHash(stufen) {
    const b64 = bytesZuBase64(utf8Bytes(JSON.stringify({ v: 1, stufen }))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return "#einrichtung=" + b64;
  }
  // Nimmt eine ganze Adresse, den Teil ab "#" oder nur den Kode; gibt Stufen zurück oder null
  function leseEinrichtung(eingabe) {
    try {
      let s = String(eingabe || "").trim();
      const p = s.indexOf("einrichtung=");
      if (p >= 0) s = s.slice(p + "einrichtung=".length);
      else s = s.replace(/^.*#/, "");
      s = s.replace(/[^A-Za-z0-9_\-+/=]/g, "");
      if (!s) return null;
      s = s.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
      while (s.length % 4) s += "=";
      const daten = JSON.parse(new TextDecoder().decode(base64ZuBytes(s)));
      const stufen = (Array.isArray(daten) ? daten : daten && daten.stufen || []).map((x) => ({ name: String(x.name || "").trim(), preis: Number(x.preis) }));
      return stufenGueltig(stufen) ? { stufen } : null;
    } catch (e) {
      return null;
    }
  }

  // ---------- Anhänge ----------

  function skaliere(breite, hoehe, maxKante) {
    const groesste = Math.max(breite, hoehe);
    if (groesste <= maxKante) return { breite, hoehe };
    const f = maxKante / groesste;
    return { breite: Math.max(1, Math.round(breite * f)), hoehe: Math.max(1, Math.round(hoehe * f)) };
  }
  function anhangPruefen(kunde, typ, bytes) {
    if ((kunde.anhaenge || []).length >= ANHANG_MAX) return { ok: false, grund: "Höchstens " + ANHANG_MAX + " Anhänge je Kunde." };
    if (typ === "application/pdf") {
      if (bytes > PDF_MAX_BYTES) return { ok: false, grund: "Die PDF ist größer als 5 MB." };
      return { ok: true };
    }
    if (/^image\//.test(typ)) return { ok: true };
    return { ok: false, grund: "Nur Bilder und PDF-Dateien." };
  }
  function naechsteAnhangNummer(kunde) {
    let n = 0;
    for (const a of kunde.anhaenge || []) { const m = /-(\d+)\./.exec(a.name); if (m) n = Math.max(n, +m[1]); }
    return n + 1;
  }

  // ---------- Senden mit Ersatzwegen ----------
  // env: { neueDatei(bytes, name, typ), kannTeilen(daten) (optional), teilen(daten), herunterladen(name, text), kopieren(text) }
  // Reihenfolge: alles teilen -> nur Datendatei teilen -> Datei herunterladen + Text kopieren.
  // Bricht der Benutzer das Teilen ab (AbortError), wird nicht weiter versucht.
  async function senden(kunde, lesbarerText, datendateiText, name, env) {
    const datei = env.neueDatei(utf8Bytes(datendateiText), name, "text/plain");
    const stufen = [];
    if ((kunde.anhaenge || []).length) {
      const anhang = kunde.anhaenge.map((a) => env.neueDatei(base64ZuBytes(a.daten), a.name, a.typ));
      stufen.push({ weg: "alles", dateien: [datei, ...anhang] });
    }
    stufen.push({ weg: "nurDaten", dateien: [datei] });
    for (const s of stufen) {
      const daten = { title: "Vor-Ort-Termin " + anzeigeName(kunde), text: lesbarerText, files: s.dateien };
      try {
        if (env.kannTeilen && !env.kannTeilen(daten)) continue;
        if (!env.teilen) continue;
        await env.teilen(daten);
        return { weg: s.weg };
      } catch (e) {
        if (e && e.name === "AbortError") return { weg: "abbruch" };
      }
    }
    env.herunterladen(name, datendateiText);
    let kopiert = false;
    try { if (env.kopieren) { await env.kopieren(lesbarerText); kopiert = true; } } catch (e) { kopiert = false; }
    return { weg: "download", kopiert };
  }

  return {
    APP_FASSUNG, FORMAT, MARKE, NOTIZ_MAX, BAD_MAX, ANHANG_MAX, BILD_KANTE, BILD_QUALITAET, PDF_MAX_BYTES, FEST, RECHNUNG_FELDER, K,
    zahl, formatiereQm, formatiereEuro, setzeWert, feldName, optionAnzeige,
    badAnzahl, baederSumme, aktualisiereBadSumme, flaeche, setzeFlaeche, setzeBadQm, setzeBadName, weiteresBad, letztesBadEntfernen, baederText,
    notizAnzahl, notizTexte, setzeNotiz, weitereNotiz, entferneNotiz,
    gruppiereWuensche, angehakteWuensche, stufenGueltig, ueberschlag,
    isoTag, ausIso, deTag, zeitraumTeile, zeitraumText, spanneNachKlick, monatsRaster, kalenderLink, MONATE,
    jetztText, neuerKunde, kundenName, anzeigeName, anrede, baustellenText, rechnungsText, sauberWerte,
    zusammenfassung, dateiname, anhangName, baueNutzlast, baueDatendatei, liesDatendatei, baueSicherung, liesSicherung,
    bytesZuBase64, base64ZuBytes, utf8Bytes, einrichtungsHash, leseEinrichtung,
    skaliere, anhangPruefen, naechsteAnhangNummer, senden,
  };
});
