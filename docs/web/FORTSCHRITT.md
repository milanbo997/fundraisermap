# Fortschritt der Web-App

Zu Beginn jeder Sitzung lesen, am Ende aktualisieren. Status: ☐ offen · ◐ in Arbeit ·
☑ erfüllt (mit Beleg) · ✗ blockiert (mit Grund).

## Haltepunkte (Freigabe des Eigentümers nötig)
- ☐ **H1** Spezifikation und Entscheidungen freigegeben
- ☐ **H2** Erster durchgehender Abendablauf gezeigt und freigegeben
- ☐ **H3** Vor jeder Veröffentlichung

## Phase 0 – verstehen, festhalten, absichern
- ☑ Code und README gelesen
- ☑ Fragen an den Eigentümer gestellt (Budget, Uhrzeit, Löschfrist, KI-Standort)
- ☑ SPEC, ENTSCHEIDUNGEN, QUELLEN, FORTSCHRITT, AGENTS.md geschrieben
- ☑ Sperre beim Commit (`tools/check-commit.cjs`, `.githooks/pre-commit`) mit Tests
- ☑ Automatische Prüfung bei jedem Push (`.github/workflows/web.yml`)
- ☐ H1 abwarten

## Abnahmepunkte
| Punkt | Status | Beleg |
|---|---|---|
| A-01 Bestehende Tests grün | ☑ | 17.12.: `npm test` → 89 Tests, 88 bestanden, 0 Fehler, 1 übersprungen |
| A-02 Nichts Privates im Repository | ☑ | `node --test web/test/*.test.mjs` → 4 von 4 |
| A-03 Oberflächentests in allen Größen | ☐ | |
| P1-01 Anmeldung, Zugriffsschutz | ☐ | |
| P1-02 Einpassen wie Desktop | ☐ | |
| P1-03 Adressen wie Desktop | ☐ | |
| P1-04 Abendablauf läuft durch, Zeit gemessen | ☐ | |
| P1-05 Unterbrechung | ☐ | |
| P1-06 Fehler pro Bild | ☐ | |
| P1-07 Screenshots gelöscht, keine Namen/Uhrzeiten | ☐ | |
| P1-08 Geteiltes Bild | ☐ | |
| P1-09 Falsche Dateien abgelehnt | ☐ | |
| P1-10 Lange Screenshots | ☐ | |
| P2-01 Gebietsinfos wie Desktop | ☐ | |
| P2-02 Infokarte | ☐ | |
| P3-01 Karten-Werkzeuge am Touchscreen | ☐ | |
| P3-02 Darstellung | ☐ | |
| P3-03 Von Hand einpassen | ☐ | |
| P4-01 Desktop-Sicherung einlesen | ☐ | |
| P4-02 Löschfrist | ☐ | |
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
