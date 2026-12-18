# Fortschritt der Web-App

Zu Beginn jeder Sitzung lesen, am Ende aktualisieren. Status: ☐ offen · ◐ in Arbeit ·
☑ erfüllt (mit Beleg) · ✗ blockiert (mit Grund).

## Haltepunkte (Freigabe des Eigentümers nötig)
- ☑ **H1** Spezifikation und Entscheidungen freigegeben (17.12.2026; Bezahlversion später geplant)
- ☐ **H2** Erster durchgehender Abendablauf gezeigt und freigegeben
- ☐ **H3** Vor jeder Veröffentlichung

## Phase 0 – verstehen, festhalten, absichern
- ☑ Code und README gelesen
- ☑ Fragen an den Eigentümer gestellt (Budget, Uhrzeit, Löschfrist, KI-Standort)
- ☑ SPEC, ENTSCHEIDUNGEN, QUELLEN, FORTSCHRITT, AGENTS.md geschrieben
- ☑ Sperre beim Commit (`tools/check-commit.cjs`, `.githooks/pre-commit`) mit Tests
- ☑ Automatische Prüfung bei jedem Push (`.github/workflows/web.yml`)
- ☑ H1 erteilt

## Abnahmepunkte
| Punkt | Status | Beleg |
|---|---|---|
| A-01 Bestehende Tests grün | ☑ | 17.12.: `npm test` → 89 Tests, 88 bestanden, 0 Fehler, 1 übersprungen (nach Phase 1 erneut) |
| A-02 Nichts Privates im Repository | ☑ | Sperre mit 4 Tests; drei Probe-Commits abgelehnt |
| A-03 Oberflächentests in allen Größen | ◐ | `abend.mjs`: Pixel 7, iPhone 14, iPad Mini, PC 1280 – kein seitliches Scrollen, Knöpfe ≥ 44 Punkte. Nur Chromium in Gerätegröße; **nicht** in Safari und nicht auf echten Geräten |
| P1-01 Anmeldung, Zugriffsschutz | ◐ | `server.test.mjs`: nur eingeladene Adressen, Code einmalig, 5 Fehlversuche; fremdes Team bekommt 404 auf Lauf, Bild, Liste. **Offen:** Versand des Codes per E-Mail |
| P1-02 Einpassen wie Desktop | ◐ | Karte aus der Sicherung des Eigentümers: 13,6 s, Ecken 1–3 m neben Desktop. Testkarte aus Luftbild: 0,1 m. **Offen:** fester Testsatz des Eigentümers; Lesen der Straßennamen mit echtem Modell (hier durch die Gebietsmitte ersetzt) |
| P1-03 Adressen wie Desktop | ◐ | `abend.mjs` mit `2026-11-19-messages.json`: 41 von 41 erwarteten Häusern eingetragen. **Offen:** die zwei anderen Testdateien; echte Screenshots mit echtem Modell |
| P1-04 Abendablauf läuft durch, Zeit gemessen | ☑ | 1 Karte + 4 Chat-Bilder: 18–20 s inkl. Einpassen, 6 s gespielter Lesezeit und 3 s Pause (Entwicklungsumgebung, 4 Kerne). Mit 5 Bildern und echtem Modell nicht gemessen |
| P1-05 Unterbrechung | ☑ | `abend.mjs`: Seite mitten im Lauf geschlossen, neu geöffnet → Ergebnis; zweiter Start trägt nichts doppelt ein |
| P1-06 Fehler pro Bild | ☑ | `server.test.mjs`: 1 von 3 Bildern unlesbar → 2 Häuser, Bild einzeln gemeldet, zweiter Versuch ergänzt das dritte |
| P1-07 Screenshots gelöscht, keine Namen/Uhrzeiten | ☑ | beide Tests: Ordner des Laufs weg; gespeicherte Felder nur date, label, street, number, lon, lat, status, id; kein Name in Dateien und Protokoll; Aufräumen nach 24 h |
| P1-08 Geteiltes Bild | ◐ | `abend.mjs`: Teilen übergibt genau eine JPEG-Datei ohne Text (1280 × 1792), Speichern als Anhang. Titel, Datum und Quellenzeile zeichnet die Desktop-App ins Bild. **Offen:** echtes Teilen-Menü am Handy (E-01) |
| P1-09 Falsche Dateien abgelehnt | ☑ | beide Tests: PDF mit Bild-Endung → „kein Bild, das die App lesen kann"; über 15 MB → „zu groß" |
| P1-10 Lange Screenshots | ☑ | `abend.mjs`: 400 × 4000 → 7 Stücke in voller Breite, je ≤ 2000 hoch (Regel der Desktop-App). `oversized_image` an der Schnittstelle: **offen**, braucht Zustimmung (Aufruf liegt in `src/main/claude.cjs`) |
| P2-01 Gebietsinfos wie Desktop | ☐ | |
| P2-02 Infokarte | ☐ | |
| P3-01 Karten-Werkzeuge am Touchscreen | ☐ | |
| P3-02 Darstellung | ☐ | |
| P3-03 Von Hand einpassen | ☐ | |
| P4-01 Desktop-Sicherung einlesen | ☐ | |
| P4-02 Löschfrist | ☑ | vorgezogen: `server.test.mjs` – nach 90 Tagen weg sind Besuche, Karten, Tagesbilder; Jüngeres bleibt |
| P4-03 Auskunft und Löschen | ☐ | |
| P4-04 Wiederherstellung geübt | ☐ | |
| E-01 Echte Handys (Eigentümer) | ☐ | |
| E-02 Echte Screenshots (Eigentümer) | ☐ | |

## Was der Eigentümer bereitstellen muss (vor dem Ausprobieren am Handy)
- ☐ Supabase-Konto, Projekt in einer EU-Region
- ☐ Server in der EU (Anbieter laut ENTSCHEIDUNGEN, E-03)
- ☐ Claude-API-Schlüssel (bezahlter Zugang, nicht das Abo)
- ☐ Ordner mit Testkarten und `erwartung.json` für den festen Testsatz (bleibt lokal)

## Notizen je Sitzung
**17.12.2026 – Phase 0.** Wichtigste Erkenntnis aus dem Code: Die Desktop-App zeichnet
ihre Karte selbst (kein Karten-Baukasten) und passt im Browser-Teil ein. Daraus folgt
der Vorschlag E-01/E-02 (wiederverwenden statt neu schreiben) – er weicht vom
ursprünglichen Technik-Vorschlag ab und braucht die Freigabe des Eigentümers.
Noch nicht geprüft: Preise und Bedingungen der Anbieter (Seiten waren in dieser
Sitzung nicht erreichbar), siehe QUELLEN.md.

**17.12.2026 – Phase 1 (erster durchgehender Abendablauf).** Gebaut: `web/server`
(Anmeldung, Lauf als Auftrag, Fenster, Teams), `web/public` (Handy-Oberfläche),
`web/test` (13 Server-Tests, Ablauf-Test mit 14 Prüfungen). Der Abendlauf ruft den
fertigen Abendbericht der Desktop-App im unsichtbaren Browser auf. Im Test gefunden
und behoben: Nach dem Entfernen eines Hauses zeichnete das Fenster mit altem Stand.
Abweichungen vom Plan stehen in ENTSCHEIDUNGEN, Abschnitt „Nach Phase 1" (E-13 bis
E-15). Nicht geprüft: echtes Sprachmodell (kein Schlüssel in der Sitzung), echte
Handys, Safari, Zielserver. Nächster Schritt: H2.

**17.12.2026 – Unabhängiger Prüf-Durchgang zu Phase 1.** Ein zweiter Durchgang (nur
lesend) hat den neuen Code mit der Spezifikation verglichen. Behoben, jeweils mit Test:
ein nach dem Lesen fehlgeschlagener Lauf verlor beim zweiten Versuch die Nachrichten;
eine nicht fertig eingepasste Karte galt beim zweiten Versuch als erledigt; ein
abgestürztes Fenster blieb hängen; Anmelde-Codes ließen sich über viele neue Codes
durchprobieren (jetzt Sperre nach 10 Fehlversuchen je Stunde); Screenshots konnten
länger als 24 h liegen (Aufräumen jetzt beim Start und alle 15 Minuten, gelesene
Bilder sofort nach Abschluss); Fehlertexte im Protokoll (jetzt nur Schritt und Art);
drei Fehler der Handy-Seite (Anmeldung ging beim Wechsel zur Mail-App verloren, späte
Antwort überschrieb die Startseite, Teilen prüfte das Bild nicht). Vier Tests, die
weniger prüften als behauptet, sind verschärft. Stand: 18 Server-Tests, 14 Prüfungen
im Ablauf-Test, alle bestanden.

**17.12.2026 – Vorbereitung für den Server.** Der Eigentümer hat Domain und VPS bestellt
(Freischaltung steht aus). Gebaut und im Behälter getestet: `web/betrieb` (Dockerfile,
Compose, Caddy, Einrichten, Aktualisieren, Website bauen), `web/site` (Website),
E-Mail-Versand der Codes, Lesen der Straßennamen, Löschfrist; Anleitung in
`docs/web/BETRIEB.md`. Stand der Tests: 22 Tests ohne Browser (19 zum Server, 3 zu E-Mail und
Kartenlesen), 14 Prüfungen im Ablauf-Test. Einzelheiten und was nicht geprüft ist:
ENTSCHEIDUNGEN E-16. H2 (Freigabe des Abendablaufs) ist noch offen.

**17.12.2026 – Hauptwebsite neu gebaut** (eigene Sitzung, Freigabe des Eigentümers für Aufbau und Text).
`web/site`: Startseite mit echten App-Ansichten aus den Testdaten, Fragen und Antworten, Fehlerseite,
`robots.txt`, `sitemap.xml`, `llms.txt`, Logo, Vorschaubild. Beleg: gebaut mit `seite-bauen.sh`, im
Browser fotografiert bei 1440, 820, 390 und 320 Punkten Breite, hell und dunkel – kein seitliches
Scrollen, keine Fehler in der Konsole, genau eine Hauptüberschrift je Seite; mit caddy:2 im Behälter:
alle Adressen 200, unbekannte Adresse 404 mit eigener Seite. Einzelheiten und Offenes: ENTSCHEIDUNGEN E-17.
Impressum und Datenschutz bleiben ein Entwurf.

**17.12.2026 – Hauptwebsite Abschnitt für Abschnitt überarbeitet und gemessen.** Einstieg mit Tablet und
Handy, „So wertest du den Tag aus“ mit stehendem Handy, Tageskarte, die sich ausfüllt, Gebietsinfos als
„kommt als Nächstes“, Beispiel im Daten-Abschnitt, aufklappbare Fragen, „Wer steht hinter Dorvomap?“,
stehende Kopfzeile, neue Fußzeile (Einzelheiten: ENTSCHEIDUNGEN E-17 mit Nachträgen). Knopf der App heißt
jetzt „Tag auswerten“. Beleg Ladezeit: Lighthouse 12 gegen caddy:2 im Behälter (`https://localhost`,
gedrosselt wie langsames Mobilnetz): Handy – Leistung 99, Barrierefreiheit 100, Best Practices 100, SEO 100;
erstes Bild 1,2 s, größtes Element 1,8 s, Blockierzeit 0 ms, Verschiebung 0,014, 346 KiB. PC – 100/100/100/100,
größtes Element 0,5 s. **Nicht geprüft:** echter Server und echtes Netz, echte Geräte, Safari, Firefox.

**17.12.2026 – Namen am Gerät überdecken (Versuch, E-18).** Auf Wunsch des Eigentümers
gebaut: `web/public/namen.mjs`, Vorschau im Ablauf, `web/test/e2e/namen.mjs` (9
Prüfungen an nachgebauten Chat-Bildern), eine weitere Prüfung im Ablauf-Test (jetzt
16). Offen: echte Screenshots und die Messung der Lesegenauigkeit mit dem Sprachmodell.
