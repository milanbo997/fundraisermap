# Dorvomap als Web-App

Was sie können soll: [docs/web/SPEC.md](../docs/web/SPEC.md) · Warum sie so gebaut ist:
[docs/web/ENTSCHEIDUNGEN.md](../docs/web/ENTSCHEIDUNGEN.md) · Stand: [docs/web/FORTSCHRITT.md](../docs/web/FORTSCHRITT.md)

## Aufbau
- `server/main.mjs` – Start. `server/app.mjs` – Webseiten und Schnittstelle, alles auf das eigene Team begrenzt.
- `server/runs.mjs` – der Abendlauf als Auftrag auf dem Server (läuft weiter, wenn das Handy die Seite einfriert).
- `server/window.mjs` – das „Fenster": die Oberfläche der Desktop-App (`../src/renderer`) unverändert in einem
  unsichtbaren Browser. Sie passt die Karte ein und zeichnet das Bild – derselbe Code, dieselben Ergebnisse.
- `server/teams.mjs` – Daten je Team (der Speicher der Desktop-App, `../src/main/store.cjs`).
- `server/reader.mjs` – der einzige Zugang zum Sprachmodell. `server/auth.mjs` – Anmeldung mit Code.
- `server/locate.mjs` – Straßennamen auf der Karte lesen (Code der Desktop-App). `server/mail.mjs` – Code per E-Mail.
- `public/` – die Handy-Oberfläche (ohne Bauschritt).
- `betrieb/` – Einrichtung auf einem Server (siehe [docs/web/BETRIEB.md](../docs/web/BETRIEB.md)). `site/` – die Website.

## Am eigenen Rechner ausprobieren
```bash
npm ci                    # im Hauptordner
cd web && npm ci && npx playwright install chromium
mkdir daten && echo '[{"id":"team-wien","name":"Team Wien","emails":["du@example.org"]}]' > daten/teams.json
DORVOMAP_LOCAL=1 ANTHROPIC_API_KEY=… npm start     # dann http://localhost:8080 – der Anmelde-Code steht im Protokoll
```

## Prüfen
```bash
npm test                  # Server ohne Browser und ohne Netz
npm run test:ablauf       # der ganze Abendablauf im Handy-Format (braucht Netz: Adressdienst, basemap.at)
```
