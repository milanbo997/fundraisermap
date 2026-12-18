# Dorvomap Web-App – Spezifikation

Stand: 17.12.2026 · Status: **freigegeben am 17.12.2026 (H1)**; eine Bezahlversion ist später geplant

Diese Datei beschreibt, *was* die Web-App können soll und woran man erkennt, dass es
funktioniert. *Wie* sie gebaut wird, steht in [ENTSCHEIDUNGEN.md](ENTSCHEIDUNGEN.md),
der Arbeitsstand in [FORTSCHRITT.md](FORTSCHRITT.md), die Datenquellen in
[QUELLEN.md](QUELLEN.md).

## 1. Worum es geht

Dorvomap gibt es als Desktop-App (siehe [README](../../README.md)). Die Web-App macht
dasselbe im Browser, vor allem am Handy.

- **Wer sie benutzt:** nur der Teamleiter eines Door-to-Door-Fundraising-Teams in Wien
  (ein Team, ein bis drei Personen mit Zugang). Oft hat er nur ein Handy oder Tablet.
- **Was sich für das Team ändert:** nichts. Es meldet weiter in seiner WhatsApp-Gruppe,
  welche Häuser es betritt. Der Teamleiter postet dort morgens einen
  Google-Maps-Screenshot mit dem eingezeichneten Gebiet.
- **Maßstab:** Die Desktop-App ist seit einem Monat im täglichen Einsatz, ihre
  Ergebnisse gelten als richtig. Die Web-App darf bei keinem Testfall schlechter sein.

## 2. Der Abendablauf (das Herz der App)

Abends, in höchstens 2 Minuten, am Handy. Höchstens drei Bedienschritte, weil der
Ablauf täglich wiederholt wird und jeder zusätzliche Tipp jeden Tag kostet.

| Schritt | Was der Teamleiter tut | Was die App tut |
|---|---|---|
| Start | Öffnet die Seite. Sieht „Heute: <Gebiet>" und einen großen Knopf **Tag auswerten**. | Zeigt das letzte Gebiet und den letzten Lauf. |
| 1. Wählen | Tippt den Knopf, wählt in der Galerie die Screenshots der WhatsApp-Gruppe (und den Gebiets-Screenshot, falls er neu ist). | Lädt die Bilder hoch und startet einen Lauf auf dem Server. Zeigt einen Balken: „3 von 5 Bildern gelesen, noch etwa 20 Sekunden". |
| 2. Prüfen | Sieht nur die unsicheren Adressen (gelb). Tippt eine an, sieht den Ausschnitt des Screenshots dazu, ändert sie mit Vorschlägen aus dem Wiener Adressregister oder hakt sie ab. | Gibt es nichts Unsicheres, entfällt dieser Schritt ganz. „34 Adressen eingetragen" steht eingeklappt darunter. |
| 3. Teilen | Sieht die Tageskarte, tippt **In WhatsApp teilen**, wählt die Gruppe. | Übergibt nur die Bilddatei ans Teilen-Menü (Datum und Titel stehen im Bild). Daneben immer **Bild speichern**. |

Wird die Seite unterbrochen (Anruf, Wechsel zu WhatsApp, Handy gesperrt), läuft der
Lauf auf dem Server weiter. Beim Zurückkommen zeigt die Seite den aktuellen Stand.
Jeder Lauf hat eine eigene Web-Adresse; Neuladen oder der Wechsel aufs Tablet landet
im richtigen Schritt.

**Morgens (freiwillig):** Gebiets-Screenshot hochladen → die App passt ihn ein und
zeigt Gebietsinfos (Neubauten, Gemeindebauten mit Lift, Studentenheime) → Infokarte
als Bild teilen, Text kopieren.

## 3. Bildschirme

- **Handy (zuerst):** ein Bildschirm pro Schritt, Hauptknopf unten in Daumennähe,
  wichtige Knöpfe mindestens 44 × 44 Punkte. Kein seitliches Scrollen.
  Einstellungen der Darstellung liegen in einem Menü, nicht im Ablauf.
- **Tablet:** derselbe Ablauf; Liste und Karte stehen nebeneinander.
- **PC:** wie Tablet; zusätzlich Einfügen mit Strg+V und Ziehen von Dateien.
- Jeder Zustand ist gestaltet: leer (noch kein Gebiet), lädt, Fehler, unterbrochen
  und fortgesetzt.
- Aussehen wie die Desktop-App (Farben, Schriften), hell und dunkel, Sprache
  Deutsch in einfachen Wörtern.

## 4. Funktionen

**Phase 1 – der durchgehende Abendablauf**
- Anmeldung per Link oder Code an die E-Mail-Adresse; nur eingeladene Adressen.
- Gebiets-Screenshot hochladen und auf dem Server einpassen (alle Stufen der
  Desktop-App); „bitte kurz prüfen", wenn die App nicht sicher ist.
- WhatsApp-Screenshots auslesen (lange Screenshots werden zerlegt), Adressen
  zuordnen und im Adressregister nachschlagen.
- Prüfliste nur mit Unsicherem; ein falsches Haus lässt sich entfernen. (Adresse oder
  Tag ändern und nicht zugeordnete Meldungen ansehen: Phase 3, siehe ENTSCHEIDUNGEN E-14.)
- Tageskarte anzeigen, teilen, speichern.

**Phase 2 – Gebietsinfos**
- Neubauten seit 2011, Gemeindebauten mit Lift-Schätzung, Studentenheime innerhalb
  der eingezeichneten Grenze; Infokarte mit Bild und Text.

**Phase 3 – Karte und Korrekturen**
- Mehrere Einsatzkarten (Gebiete) mit Liste; „Nur dieses Gebiet"; Tage auswählen.
- Besuch antippen (Tag ändern, löschen); Gasse einzeichnen (Anfang und Ende antippen).
- Satellit oder Stadtplan, Grau, Zeichenstil, Bezirksgrenzen, Hausnummern beschriften.
- Von Hand einpassen: am Touchscreen den Screenshot halbdurchsichtig über die Karte
  legen und mit zwei Fingern schieben, drehen, zoomen; am PC Passpunkte wie bisher.

**Phase 4 – Daten und Betrieb**
- Sicherung der Desktop-App einlesen; eigene Sicherung speichern.
- Löschfrist, Auskunft und Löschen; Betriebshandbuch; Veröffentlichung.

## 5. Was die App nicht tut

WhatsApp-Automatik, eigener Team-Chat, Zugänge für Teammitglieder, Bezahlung, mehrere
Firmen, Gebiete außerhalb Wiens, Gebäudeumrisse statt Straßenlinien, Schätzung von
Haushalten. Dafür wird auch nichts „auf Vorrat" gebaut.

## 6. Datenschutz

**Der Grund hinter allen Regeln:** Auf den Screenshots stehen Namen und Nachrichten
von Kolleginnen und Kollegen, die die App nicht selbst benutzen. Die App soll zeigen,
*welche Häuser* besucht wurden – nicht, *wer wann wo* war.

| Regel | Warum |
|---|---|
| Gespeichert wird pro Besuch: Adresse, Lage und **Tag**. Keine Uhrzeit, kein Name, kein Kürzel. | Entscheidung des Eigentümers: Die Karte braucht keine Uhrzeit; ohne sie taugt die App nicht zur Kontrolle einzelner Personen. |
| Keine Ansicht, Zählung oder Rangliste pro Person. | Gleicher Grund; hält auch das arbeitsrechtliche Risiko klein. |
| **Versuch (E-18):** Namen, Telefonnummern neben Namen, Profilbilder und die Kopfzeile werden schon am Gerät überdeckt, bevor ein Chat-Screenshot hochgeladen wird. Statt des Namens steht ein Ersatzname („Person A“) in der Farbe des Namens. Die Teamleitung sieht die überdeckten Bilder vor dem Senden. | Wunsch des Eigentümers: Namen von Kolleginnen und Kollegen sollen auf keinem Screenshot sichtbar sein – auch nicht für den Server und das Sprachmodell. Der Ersatzname erhält, wer dieselbe Person ist; das braucht die Zuordnung von Antworten. |
| Namen, Telefonnummern und Nachrichtentexte werden nur während des Laufs im Arbeitsspeicher verwendet und nicht gespeichert. | Namen und Uhrzeiten werden gebraucht, um Antworten („17 auch") der richtigen Gasse zuzuordnen – danach nicht mehr. |
| WhatsApp-Screenshots liegen nur im privaten Speicher, solange der Lauf sie braucht; sie werden beim Abschluss gelöscht, spätestens nach 24 Stunden. | Ein Lauf, der nach einer Unterbrechung weitergeht, braucht die Bilder kurz. Länger gibt es keinen Grund. |
| Screenshots und ihr Inhalt erscheinen nie in Protokollen, Fehlermeldungen oder Sicherungen. | Diese Orte werden leicht vergessen und weitergegeben. |
| Besuche werden nach **90 Tagen** von selbst gelöscht (einstellbar). | Entscheidung des Eigentümers. |
| Auskunft (alles zu einem Zeitraum als Datei) und Löschen auf Knopfdruck. | Rechte der Betroffenen müssen praktisch erfüllbar sein. |
| Die geteilte Tageskarte zeigt basemap.at, nicht den Google-Screenshot; Quellenhinweise stehen im Bild. | Das Bild verlässt die App Richtung WhatsApp; es soll nur frei nutzbare Kartendaten enthalten. In der App ist der Screenshot auf Wunsch als Überlagerung sichtbar. |
| Zum Auslesen gehen die Screenshots an die Claude-Schnittstelle (Verarbeitung auch in den USA, EU-Vertragsklauseln, kein Training). Gebaut wird so, dass ein Wechsel auf einen EU-Weg ohne Umbau geht. | Entscheidung des Eigentümers: „Erst direkt, später EU". |
| Beim Einlesen einer Desktop-Sicherung werden Name, Uhrzeit und Nachrichtentext jedes Besuchs verworfen. | Sonst kämen die Daten durch die Hintertür herein. |

[OFFEN] Rechtliche Punkte, die kein Code löst (Verantwortlicher, Zustimmung des Teams
nach Arbeitsrecht, Information des Teams): siehe Recherche-Bericht des Eigentümers.

## 7. Abnahmepunkte

Jeder Punkt ist prüfbar; der Status steht in [FORTSCHRITT.md](FORTSCHRITT.md).

**Immer**
- **A-01** Die bestehenden Tests (`npm test`) laufen unverändert grün.
- **A-02** Im Repository liegen keine Screenshots, Sicherungen, Schlüssel oder echten
  Namen (Sperre beim Commit und in der automatischen Prüfung).
- **A-03** Oberflächentests laufen in Handygröße (iPhone und Android), Tablet- und
  PC-Größe ohne seitliches Scrollen.

**Phase 1**
- **P1-01** Nur eingeladene E-Mail-Adressen können sich anmelden; ein fremdes Konto
  sieht keine Daten des Teams (Test an der Schnittstelle des Servers).
- **P1-02** Einpassen: Der feste Testsatz (`test/golden`) besteht mit der Web-App wie
  mit der Desktop-App – höchstens 40 m daneben, höchstens 90 s pro Karte, bei keiner
  Karte schlechter. Ergebnisse stehen nebeneinander.
- **P1-03** Adressen: Aus `test/fixtures/*.json` entstehen dieselben Adressen wie in
  der Desktop-App.
- **P1-04** Der Abendablauf mit 1 Gebietskarte und 5 Chat-Screenshots (KI-Antworten
  aus den Testdaten) läuft in allen Größen durch; die Zeit ohne KI-Wartezeit ist
  gemessen und berichtet.
- **P1-05** Unterbrechung: Wird die Seite während des Laufs geschlossen und neu
  geöffnet, zeigt sie den aktuellen Stand; nichts wird doppelt eingetragen.
- **P1-06** Ein unlesbares oder falsches Bild lässt den Lauf nicht scheitern; es wird
  einzeln gemeldet und kann wiederholt werden.
- **P1-07** Nach Abschluss des Laufs sind die WhatsApp-Screenshots aus dem Speicher
  gelöscht; in der Datenbank stehen weder Namen noch Uhrzeiten noch Nachrichtentexte.
- **P1-08** Die geteilte Datei ist ein Bild mit Datum, Titel und Quellenhinweisen;
  „Bild speichern" funktioniert ohne Teilen-Menü.
- **P1-09** Hochgeladene Dateien, die keine Bilder oder zu groß sind, werden mit einer
  verständlichen Meldung abgelehnt.
- **P1-10** Lange (gescrollte) Screenshots werden zerlegt gelesen; ein zu großes Bild
  wird nie still verkleinert an die KI geschickt.

**Phase 2**
- **P2-01** Gebietsinfos stimmen für ein Testgebiet mit der Desktop-App überein.
- **P2-02** Infokarte: Bild teilen und Text kopieren funktionieren.

**Phase 3**
- **P3-01** Tage auswählen, „Nur dieses Gebiet", Besuch ändern und löschen, Gasse
  einzeichnen funktionieren am Touchscreen.
- **P3-02** Darstellung (Satellit/Karte, Grau, Zeichenstil, Bezirksgrenzen,
  Hausnummern) wirkt auf Karte und geteiltes Bild gleich.
- **P3-03** Von Hand einpassen funktioniert mit zwei Fingern und am PC mit Passpunkten.

**Phase 4**
- **P4-01** Eine Desktop-Sicherung wird eingelesen; Namen, Uhrzeiten und Texte sind
  danach nicht in der Datenbank.
- **P4-02** Besuche älter als die Löschfrist verschwinden von selbst (Test mit
  verstellter Uhr).
- **P4-03** Auskunft und Löschen liefern bzw. entfernen alles zu einem Zeitraum.
- **P4-04** Wiederherstellung aus der eigenen Datensicherung ist einmal geübt und im
  Betriebshandbuch beschrieben.

**Nur der Eigentümer kann prüfen**
- **E-01** Bildauswahl und „In WhatsApp teilen" auf einem echten iPhone und einem
  echten Android-Handy.
- **E-02** Vergleich mit echten Screenshots (Testsatz und Adress-Vergleich lokal).
