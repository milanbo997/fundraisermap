# Dorvomap – Hinweise für Programmier-Werkzeuge

Zwei Apps in einem Repository: die Desktop-App (Electron, `src/`, im täglichen
Einsatz) und die Web-App (`web/`, im Aufbau). Der Eigentümer programmiert nicht; er
beurteilt Bildschirmfotos, Messwerte und kurze Berichte in einfachem Deutsch.

## Zuerst lesen
- Desktop-App: `README.md` (beschreibt jede Funktion).
- Web-App: `docs/web/SPEC.md` (was), `docs/web/ENTSCHEIDUNGEN.md` (wie und warum),
  `docs/web/FORTSCHRITT.md` (Stand, Abnahmepunkte), `docs/web/QUELLEN.md` (Daten).

## Zu Beginn jeder Sitzung
```bash
git config core.hooksPath .githooks   # Sperre beim Commit einschalten (einmal pro Klon)
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts   # ohne Electron-Programm; für Tests genügt das
npm test                              # bestehende Tests = Maßstab; müssen grün sein
node --test web/test/*.test.mjs       # Tests der Web-App
                                      # (der Test zum E-Mail-Versand braucht das Paket nodemailer aus web/package.json; ohne es wird er
                                      #  übersprungen und läuft in der automatischen Prüfung. In Cloud-Sitzungen `npm ci --prefix web` nicht
                                      #  ausführen: Es brächte ein Playwright mit, das nicht zum vorinstallierten Browser passt.)
git log --oneline -10                 # was zuletzt geschah
```

## Weitere Befehle
```bash
node tools/check-commit.cjs                      # prüft die vorgemerkten Änderungen
node web/test/e2e/namen.mjs [ordner]                        # Namen auf nachgebauten Chat-Bildern überdecken (ohne Netz)
NODE_USE_ENV_PROXY=1 node web/test/e2e/abend.mjs [ordner]   # ganzer Abendablauf im Handy-Format (braucht Netz, ~1,5 min); Bilder in den Ordner
NODE_USE_ENV_PROXY=1 node test/e2e/harness.cjs <karte> <ausgabeordner> [chat-screenshots…]   # Oberfläche der Desktop-App im Browser
NODE_USE_ENV_PROXY=1 node test/golden/run.cjs <ordner>   # fester Testsatz fürs Einpassen (Ordner liegt nur beim Eigentümer)
npx electron . --smoke-test                      # Selbsttest der Desktop-App (braucht npm ci mit Electron)
```

## Grenzen
Das Repository ist **öffentlich**. Deshalb kommen nicht hinein: Screenshots,
Sicherungsdateien, `erwartung.json`, Schlüssel, echte Namen oder Telefonnummern –
auch nicht in Tests, Beispielen oder Commit-Nachrichten. Platzhalter: „Team Wien",
„Teamleiter", „Person A". `tools/check-commit.cjs` verweigert das Offensichtliche;
für Namen in normalem Text bist du selbst verantwortlich.

Wem was gehört:
- `web/` und `docs/web/` gehören der Web-Arbeit. Dort bist du Eigentümer und
  langfristiger Betreuer: aufgeräumt halten, nichts doppelt bauen.
- `src/`, `test/`, `tools/build-*.cjs`, `build/`, `package.json`, `.github/workflows/build.yml`
  gehören zur Desktop-App. Bei Web-Arbeit: Änderung vorschlagen und auf Zustimmung
  warten. Ein bestehender Test, der nicht besteht, zeigt einen Fehler im neuen Code,
  nicht im Test. Web-Änderungen und bestehende Tests/Testdaten nie im selben Commit.
- Gemeinsame Logik (`src/core`, `src/renderer/render.mjs`, `src/renderer/georef*`)
  wird von beiden Apps genutzt und nicht kopiert.

Ohne Rückfrage: lesen, in `web/` und `docs/web/` arbeiten, Tests und lokale Programme
ausführen, auf dem Arbeits-Branch committen.
Vorher fragen, mit genauer Angabe der Handlung: Änderungen außerhalb von `web/` und
`docs/web/`, neue kostenpflichtige Dienste, Veröffentlichen, Pull Requests, Löschen
von Daten, Umschreiben der Git-Vorgeschichte, Erhöhen der Versionsnummer in
`package.json` (das löst eine Veröffentlichung der Desktop-App aus).

## Arbeitsweise
- Commit-Nachrichten auf Deutsch, ohne Hinweis im Text, welches KI-Modell beteiligt war.
- „Fertig" heißt: Abnahmepunkt in `docs/web/FORTSCHRITT.md` mit Beleg (Befehl und
  Ausgabe, Bildschirmfoto). Was nicht geprüft werden konnte, steht ausdrücklich dabei
  (z.B. „nicht auf einem echten Handy").
- Bildschirmfotos als Beleg gehen an den Eigentümer, nicht ins Repository.
- Haltepunkte mit Freigabe: nach der Spezifikation, nach dem ersten durchgehenden
  Abendablauf, vor jeder Veröffentlichung. Dazwischen selbstständig weiterarbeiten.
- Berichte: Ergebnis zuerst, dann Belege, dann Offenes. Einfache Wörter.

## Datenschutz in einem Satz
Die App zeigt, welche Häuser besucht wurden – nicht, wer wann wo war. Daraus folgen
alle Regeln in `docs/web/SPEC.md`, Abschnitt 6.
