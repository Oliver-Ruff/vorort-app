/* Service Worker der Vor-Ort-App: legt alle App-Dateien beim Installieren in den Speicher (Offline-Betrieb).
 * Fassung und Dateiliste kommen aus fassung.js (von bauen.py erzeugt). Ändert sich eine Datei, ändert sich der Stempel,
 * der Browser installiert den neuen Service Worker und räumt den alten Speicher ab – Aktualisierungen kommen von selbst
 * (sichtbar beim nächsten Start). Nur eigene Adresse, keine Fremdserver. Alle Pfade relativ. */
importScripts("fassung.js");

const SPEICHER = "vorort-" + self.VORORT_BAU.stempel;

self.addEventListener("install", (ereignis) => {
  ereignis.waitUntil(
    caches.open(SPEICHER)
      .then((speicher) => speicher.addAll(self.VORORT_BAU.dateien.map((d) => new Request(d, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (ereignis) => {
  ereignis.waitUntil(
    caches.keys()
      .then((namen) => Promise.all(namen.filter((n) => n.startsWith("vorort-") && n !== SPEICHER).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ereignis) => {
  const anfrage = ereignis.request;
  if (anfrage.method !== "GET") return;
  if (new URL(anfrage.url).origin !== self.location.origin) return;
  ereignis.respondWith(
    caches.match(anfrage, { ignoreSearch: true }).then((treffer) => {
      if (treffer) return treffer;
      return fetch(anfrage).catch(() => (anfrage.mode === "navigate" ? caches.match("./") : Response.error()));
    })
  );
});
