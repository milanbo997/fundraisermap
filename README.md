# FundraiserMap

Windows-App für D2D-Fundraising in Wien: Sie trägt die Adressen, die das Team in der WhatsApp-Gruppe meldet, automatisch auf die Einsatzkarte des Teamleiters ein. Niemand muss mehr Screenshots von Hand bemalen.

## So funktioniert es

1. **Karte einfügen:** Den Google-Maps-Screenshot vom Teamleiter im Tab *Karte* mit `Strg`+`V` einfügen. Die App erkennt automatisch, wo in Wien der Ausschnitt liegt. Dazu vergleicht sie ihn zuerst mit früheren Screenshots (gleicher Google-Stil, klappt auch bei kleinen, von WhatsApp verkleinerten Bildern), dann mit dem offiziellen Luftbild von basemap.at. Klappt das nicht, gibt es *Von Hand …*: 3–4 Kreuzungen links im Screenshot und rechts im Luftbild anklicken.
2. **Nachrichten einlesen:** Im Tab *Nachrichten* die WhatsApp-Screenshots des Tages einfügen (`Win`+`Shift`+`S`, dann `Strg`+`V`). Reihenfolge und Überlappungen sind egal. *Mit Claude auslesen* schickt sie an die Claude-API. Die App erkennt Absender, Uhrzeit und Antworten (Zitate).
3. **Prüfen:** Die App ordnet reine Nummern wie „36“ der richtigen Gasse zu, über das Zitat, die letzte Gasse derselben Person oder die zuletzt im Chat genannte Gasse. Danach schlägt sie jede Adresse im Adressregister der Stadt Wien nach. Tippfehler werden mit den Gassen im Einsatzgebiet abgeglichen und korrigiert („tigerstraße“ → *Tigergasse*, „Hammerlingplatz“ → *Hamerlingplatz*, „Ledergasse“ → *Lederergasse*). Unsichere Fälle sind gelb markiert und lassen sich direkt in der Tabelle ändern. Häuser, die an einem früheren Tag schon besucht wurden, sind als „schon besucht“ gekennzeichnet.
4. **Eintragen und teilen:** *Auf Karte eintragen*, dann *In Zwischenablage* und in WhatsApp mit `Strg`+`V` posten. Unter *Anzeigen → Darstellung* kannst du wählen: **rote Linien entlang der Gasse** (wie der Teamleiter sie zeichnet, Straßenverlauf aus dem Straßengraph Wien) oder **Punkte je Haus**. Ältere Tage erscheinen in helleren Rottönen. Häuser außerhalb des Screenshots werden auf dem Luftbild drumherum gezeigt.

## Installation

Die fertige `FundraiserMap-x.y.z.exe` wird bei jedem Push von GitHub Actions gebaut (*Actions → Windows-Build → Artifacts*). Herunterladen, entpacken, starten. Eine Installation ist nicht nötig. Weil das Programm nicht signiert ist, warnt Windows beim ersten Start: *Weitere Informationen → Trotzdem ausführen*.

Unter *Einstellungen* einmalig den Claude-API-Schlüssel eintragen (console.anthropic.com → API Keys). Er wird mit Windows-Verschlüsselung nur lokal gespeichert.

## Daten und Dienste

| Was | Wohin |
|---|---|
| WhatsApp-Screenshots | Claude-API (Anthropic), nur zum Auslesen |
| Adressen | Adressdienst der Stadt Wien (data.wien.gv.at, Open Government Data) |
| Straßenverläufe | Straßengraph Wien (data.wien.gv.at, OGD), wird lokal zwischengespeichert |
| Luftbild | basemap.at (mapsneu.wien.gv.at), wird lokal zwischengespeichert |
| Alles andere | `%APPDATA%\FundraiserMap` auf dem eigenen PC |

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
