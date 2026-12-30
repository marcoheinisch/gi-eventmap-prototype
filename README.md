# Widget-Prototyp: GI-Veranstaltungskarte

Ein inofficieller Prototyp, der kommende Veranstaltungen der Gesellschaft für Informatik e.V. (GI) auf einer Deutschlandkarte zeigt. 

Live: https://marcoheinisch.github.io/gi-eventmap-prototype/

## Wie es funktioniert

- `index.html` (Markup und Karte als Inline-SVG), `widget.css` und `widget.js` bilden das Widget. Kein
  JavaScript von Dritten. Es lädt `events.json`.
- `explorer.html`, `explorer.css` und `explorer.js` bilden den GI Explorer: die Struktur der GI
  (Fachbereiche, Fachgruppen, Arbeitskreise, Fachausschüsse, Regionalgruppen, weitere Gremien wie Beiräte
  und Junge GI) durchsuchbar, mit den
  kommenden Veranstaltungen der jeweiligen Gruppe. Er lädt `network.json` und `events.json`.
- `shared.css` und `shared.js` enthalten, was beide Seiten nutzen: Farben, Schrift, Datumsformat und
  den Listeneintrag einer Veranstaltung.
- `llms.txt` beschreibt Agenten und Crawlern die beiden JSON-Dateien; `robots.txt` und `sitemap.xml`
  nennen die beiden Seiten. Beide HTML-Seiten verweisen per `<link rel="alternate">` auf die Daten.
- `network.json` erzeugt `scripts/build-network.js` aus den gi.de-Daten in `material/` (Stand September
  2026). Eigene Inhalte kommen nicht hinzu. Veranstaltungen werden einer Gruppe zugeordnet, wenn ihre
  Adresse mit der Website der Gruppe beginnt.
- `update-events.js` liest die öffentliche Veranstaltungsliste (Zeitraum: nächste sechs Monate) und
  schreibt `events.json`. Übernommen werden nur Titel, Link, Datum, Kategorie-Tags und Ort.
  Keine Beschreibungen, keine Bilder.
- Orte werden einmalig über Nominatim (OpenStreetMap) in Koordinaten übersetzt und in
  `.geocode-cache.json` gespeichert. Diese Datei enthält nur Stadtnamen und Koordinaten.
- Ein GitHub-Actions-Workflow läuft zweimal pro Woche (Mo und Do), erzeugt `events.json` neu und veröffentlicht
  beide Seiten samt `network.json` und `events.json` über GitHub Pages. `events.json` wird nicht ins Repository
  committet; es existiert nur auf der veröffentlichten Seite.

## Datenquelle und Zugriff

- Veranstaltungsdaten stammen von [gi.de/aktuelles/veranstaltungen](https://gi.de/aktuelles/veranstaltungen) und verlinken dorthin.
- Rund 15 HTTP-Anfragen pro Lauf, zwei Läufe pro Woche (etwa 8-9 im Monat), 500 ms Pause zwischen
  Anfragen. Bei 5xx höchstens zwei Wiederholungen (nach 10 s und 30 s), danach bricht der Lauf ab.
- Der Client identifiziert sich mit einem User-Agent, der auf dieses Repository verweist.
- `robots.txt` von gi.de erlaubt den Zugriff auf die Veranstaltungsseiten.
- Die Veranstaltungsdaten gehören der GI. Sie werden hier nur für diesen Prototyp aufbereitet;


## Lokal ausführen

```bash
cp events.json.example events.json   # oder: npm run update (holt echte Daten)
python3 -m http.server 8080
```

Dann `http://localhost:8080/index.html` (Veranstaltungskarte) oder `http://localhost:8080/explorer.html`
(GI Explorer) öffnen. `network.json` neu erzeugen: `node scripts/build-network.js`.
