# FundraisingKnecht

Windows-App für D2D-Fundraising in Wien: Sie trägt die Adressen, die das Team in der WhatsApp-Gruppe meldet, automatisch auf die Einsatzkarte des Teamleiters ein. Niemand muss mehr Screenshots von Hand bemalen.

## So funktioniert es

1. **Karte einfügen:** Den Google-Maps-Screenshot vom Teamleiter im Tab *Karte* mit `Strg`+`V` einfügen. Die App findet selbst, wo in Wien der Ausschnitt liegt: zuerst durch Vergleich mit früheren Screenshots (gleicher Google-Stil, klappt auch bei kleinen, von WhatsApp verkleinerten Bildern), sonst mit dem offiziellen Luftbild von basemap.at, notfalls mit einer größeren Suche über Wien. Klappt das nicht, gibt es *Von Hand*: 3–4 Kreuzungen links im Screenshot und rechts im Luftbild anklicken.
2. **Nachrichten einlesen:** Im Tab *Nachrichten* die WhatsApp-Screenshots einfügen (`Win`+`Shift`+`S`, dann `Strg`+`V`). Reihenfolge und Überlappungen sind egal. *Mit Claude auslesen* erkennt Absender, Uhrzeit, Antworten (Zitate), Bildunterschriften und die Datumstrenner von WhatsApp („12.11.2026“, „Gestern“, „Montag“). Geteilte Orte (z. B. das Restaurant für die Pause) und Plaudereien werden übersprungen.
3. **Prüfen:** Die App ordnet reine Nummern wie „36“ der richtigen Gasse zu, über das Zitat, die letzte Gasse derselben Person oder die zuletzt im Chat genannte Gasse. „Stiege 2“ / „Porzellangasse stiege 3“ zählt als weitere Stiege im selben Haus, „Canisiusgasse 16 komplett“ als ein Haus. Bereiche wie „26-24“ werden zu „24-26“. Jede Adresse wird im Adressregister der Stadt Wien nachgeschlagen; Tippfehler werden mit den Gassen im Einsatzgebiet abgeglichen („tigerstraße“ → *Tigergasse*, „Hammerlingplatz“ → *Hamerlingplatz*, „Ledergasse“ → *Lederergasse*, „Georg Sigl Gasse“ → *Georg-Sigl-Gasse*). Unsichere Fälle sind gelb markiert und lassen sich in der Tabelle ändern. Häuser früherer Tage sind als „schon besucht“ gekennzeichnet.
4. **Nachträge:** Jede Zeile hat ihr eigenes Datum (aus dem Chat oder der Einsatztag) und kann auf einen anderen Tag gelegt werden – für Adressen, die erst später gemeldet werden.
5. **Fehler korrigieren:** Auf der Karte einen Besuch oder eine Linie anklicken → *Tag ändern* oder *Löschen* (auch `Entf`). Vergessene Gassen mit *Gasse einzeichnen*: Anfang und Ende anklicken, die Linie folgt dem Straßenverlauf.
6. **Teilen:** *Darstellung* Linien (wie der Teamleiter) oder Punkte; *Bild* „Nur Screenshot (wie Faraz)“ oder „Mit Luftbild rundherum“. *Kopieren* und in WhatsApp mit `Strg`+`V` posten. Ältere Tage erscheinen in helleren Rottönen. Liegen Häuser außerhalb des Screenshots, weist die App darauf hin.

## Installation

Die fertige `FundraisingKnecht-x.y.z.exe` wird bei jedem Push von GitHub Actions gebaut (*Actions → Windows-Build → Artifacts*). Herunterladen, entpacken, starten. Eine Installation ist nicht nötig. Weil das Programm nicht signiert ist, warnt Windows beim ersten Start: *Weitere Informationen → Trotzdem ausführen*.

Unter *Einstellungen* einmalig den Claude-API-Schlüssel eintragen (console.anthropic.com → API Keys). Er wird mit Windows-Verschlüsselung nur lokal gespeichert.

## Daten und Dienste

| Was | Wohin |
|---|---|
| WhatsApp-Screenshots | Claude-API (Anthropic), nur zum Auslesen |
| Adressen | Adressdienst der Stadt Wien (data.wien.gv.at, Open Government Data) |
| Straßenverläufe | Straßengraph Wien (data.wien.gv.at, OGD), wird lokal zwischengespeichert |
| Daten-Sicherheit | Ist die Datendatei beschädigt, wird sie als Kopie aufbewahrt statt überschrieben; nur ein App-Fenster gleichzeitig |
| Luftbild | basemap.at (mapsneu.wien.gv.at), wird lokal zwischengespeichert |
| Alles andere | `%APPDATA%\FundraisingKnecht` auf dem eigenen PC (bis Version 0.1 hieß die App „FundraiserMap“; der alte Ordner wird beim ersten Start übernommen) |

Unter *Einstellungen → Sicherung* lassen sich alle Karten und Besuche als Datei speichern und auf einem anderen PC importieren.

## Entwicklung

```bash
npm install
npm test          # Adress-Logik, Geo-Mathematik, Claude-Aufruf (simuliert), Speicher
npm start         # App starten
```

`test/e2e/harness.cjs` testet die Oberfläche in Chromium ohne Electron. Dabei laufen echte Kartenkacheln und eine echte Adress-Suche, die Claude-Antworten kommen aus `test/fixtures/`.

Aufbau:

- `src/core/addresses.mjs`: Nachrichten → Adressen (Zitate, Ketten, Bereiche wie „26-28“)
- `src/core/geo.mjs`: Web-Mercator, Einpassen über Passpunkte
- `src/core/streets.mjs`: besuchte Häuser → rote Straßenabschnitte
- `src/main/`: Electron-Hauptprozess, Claude-API, Adressdienst, lokaler Speicher
- `src/renderer/`: Oberfläche, Kartendarstellung, automatisches Einpassen (OpenCV/ORB im Web-Worker)
