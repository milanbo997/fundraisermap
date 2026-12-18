# Technische Entscheidungen der Web-App

Stand: 17.12.2026. Jede Entscheidung mit Grund, Alternative und Prüfstand.
„[ungeprüft]" heißt: Die Originalseite war in der Sitzung nicht erreichbar; vor dem
Festlegen nachlesen. Status: E-01 bis E-12 **freigegeben am 17.12.2026 (H1)**. Der Abschnitt „Nach Phase 1" am Ende hält fest, was sich beim Bauen geändert hat; er braucht die Freigabe bei H2.

## E-01 Wiederverwenden statt neu schreiben (weicht vom ersten Vorschlag ab)
**Entscheidung:** Die Web-App nutzt den vorhandenen Code der Desktop-App weiter:
`src/core` (Logik), `src/renderer/render.mjs` (zeichnet Karte und Bild),
`src/renderer/georef*.js` (Einpassen), `src/main/{claude,geocode,streets,layers,map-locate}.cjs`
(Dienste). Neu geschrieben werden nur die Handy-Oberfläche und ein kleiner Server.
Kein Next.js, kein MapLibre, kein TypeScript-Umbau.

**Grund:** Beim Lesen des Codes zeigte sich: Die Desktop-App zeichnet ihre Karte
selbst auf eine Zeichenfläche und passt im Browser-Teil ein – sie benutzt keinen
Karten-Baukasten. Dieser Teil läuft schon heute ohne Electron in einem normalen
Browser (so arbeitet `test/e2e/harness.cjs`). Ein Umbau auf Next.js und MapLibre
hieße, Zeichnen, Bild-Export und Einpassen neu zu schreiben – genau die Teile, deren
Ergebnisse als richtig gelten. Wiederverwenden hält das Versprechen „bei keinem
Testfall schlechter" am sichersten und ist deutlich weniger Code zum Warten.

**Alternative:** Next.js 16 + MapLibre 6 + TypeScript (erster Vorschlag). Vorteil:
verbreiteter Baukasten. Nachteil: Neuschreiben der geprüften Teile, Bauschritt,
zweite Zeichen-Logik neben der Desktop-App.

**Folge:** `src/renderer/*.mjs` wird von beiden Apps genutzt. Änderungen dort gehören
zum Desktop-Code und brauchen die Zustimmung des Eigentümers (siehe AGENTS.md).

## E-02 Einpassen auf dem Server im unsichtbaren Browser
**Entscheidung:** Der Rechen-Worker startet auf dem Server einen Browser ohne Fenster
(Chromium über Playwright) und lässt darin dieselben Einpass-Module laufen wie die
Desktop-App. Das Handy lädt nur das Bild hoch.

**Grund:** Der Einpass-Code braucht Browser-Funktionen (Zeichenfläche, Bild-Dekoder,
mehrere Hintergrund-Rechner). Im unsichtbaren Browser läuft er unverändert – so macht
es der feste Testsatz schon heute. Ergebnis: gleicher Code, gleiche Ergebnisse, ein
Weg für alle Geräte.

**Zu prüfen in Phase 1:** Arbeitsspeicher und Zeit auf der gewählten Servergröße
(Ziel: 90 s pro Karte). **Alternative**, falls zu schwer: Portierung nach Node.js mit
einer Zeichenflächen-Bibliothek – mehr Aufwand, Risiko abweichender Ergebnisse.

## E-03 Betrieb: ein Server in der EU plus Supabase
**Entscheidung:** Ein Mietserver in der EU mit zwei Prozessen (Webseite und
Rechen-Worker). Supabase in einer EU-Region für Anmeldung, Datenbank und privaten
Dateispeicher. Budget laut Eigentümer: bis etwa 30 € im Monat.

**Grund:** Lange Rechnungen (bis 90 s, mehrere Kerne, Browser im Hintergrund) passen
nicht in kurzlebige Cloud-Funktionen; ein kleiner Server ist dafür die einfachste
Form. Supabase nimmt Anmeldung, E-Mail-Versand und Zugriffsschutz ab.

**Offen [ungeprüft]:**
- Servergröße und Anbieter. Richtwert: 4 Kerne, 8 GB. Preise laut Suchausschnitten
  im Bereich 6–15 €/Monat; Hetzner hatte 2026 Preiserhöhungen. Heute neu prüfen.
- Supabase „Free" oder „Pro" (laut Drittquellen etwa 25 US-$/Monat). Free: Projekt
  kann nach 7 ruhigen Tagen pausieren, keine herunterladbaren Sicherungen (aus der
  Supabase-Dokumentation gelesen). Mit Pro plus Server wird das Budget knapp.
  **Vorschlag:** mit Free starten und die Datenbank täglich selbst auf den Server
  sichern (Phase 4); auf Pro wechseln, wenn die App fest im Einsatz ist.

## E-04 Daten ohne PostGIS
**Entscheidung:** Lage als Länge/Breite in normalen Spalten, Geometrie (Linien,
Einpassung) als JSON – wie in der Desktop-App. Kein PostGIS in Phase 1.

**Grund:** Die Datenmenge ist winzig (ein Team), alle Geo-Rechnungen stecken bereits
geprüft in `src/core`. PostGIS brächte eine zweite Rechen-Logik. Nachrüsten ist
möglich, falls später Abfragen über viele Teams nötig werden.

## E-05 Anmeldung
**Entscheidung:** Einmal-Code oder Link per E-Mail (Supabase Auth), nur für vorab
eingetragene Adressen (keine Selbst-Registrierung). Sitzung bleibt lange gültig.

**Grund:** Keine Passwörter zu verwalten; ein bis drei Personen. Ein Code zum
Eintippen ist robuster als ein Link, weil E-Mail-Programme Links manchmal vorab
öffnen und verbrauchen (aus der Supabase-Dokumentation gelesen).

## E-06 Der Lauf als Auftrag auf dem Server
**Entscheidung:** Tabelle `runs` (ein Abendlauf) und `run_items` (ein Bild) mit
Status und Fortschritt. Der Worker holt sich offene Aufträge, schreibt Fortschritt
in die Zeile; die Seite fragt den Stand alle paar Sekunden ab. Adresse `/lauf/<id>`.
Jeder Schritt ist wiederholbar, ohne etwas doppelt einzutragen.

**Grund:** Handys frieren Seiten im Hintergrund ein. Abfragen statt Dauerverbindung
ist am robustesten und am einfachsten zu testen.

## E-07 Auslesen mit KI
- Direkte Claude-Schnittstelle, nur vom Server, mit festem Antwortformat; der
  Abbruchgrund jeder Antwort wird geprüft. Bilder direkt in der Anfrage.
- Ein schmaler Zugang (`readChat`, `readMap`) kapselt den Anbieter, damit der spätere
  Wechsel auf einen EU-Weg (Entscheidung des Eigentümers: „erst direkt, später EU")
  nur diese Stelle betrifft.
- Modellkennung an einer Stelle der Konfiguration, mit jedem Ergebnis gespeichert.
  Kandidaten: die drei Modelle, die die Desktop-App anbietet. Gewählt wird nach
  einem Lauf über Testdaten und echte Screenshots (E-02 der Abnahme). Kein Modell,
  bei dem der Anbieter Eingaben 30 Tage aufbewahrt (laut Anbieter-Dokumentation die
  Fable-Reihe).
- Lange Screenshots zerlegen wie die Desktop-App; `oversized_image: "error"`, damit
  nichts still verkleinert wird. Keine Verkleinerung vor dem Hochladen, solange die
  Grenzen eingehalten sind.
- „Unsicher" entscheiden feste Regeln aus `src/core/addresses.mjs` und dem
  Adressregister, keine Prozentangabe des Modells.

## E-08 Was gespeichert wird
Pro Besuch: Adresse, Länge/Breite, Tag, Kürzel, Status, Gebiet. Keine Uhrzeit, kein
Name, kein Nachrichtentext (Entscheidungen des Eigentümers). Löschfrist 90 Tage,
einstellbar. WhatsApp-Screenshots: privater Speicher, Löschung beim Abschluss des
Laufs, spätestens nach 24 Stunden durch einen Aufräum-Auftrag.

## E-09 Versionen
- Node.js 22 (wie die Desktop-App und ihre automatische Prüfung). In dieser Sitzung
  installiert: v22.23.5. Ein Wechsel auf 24 erfolgt für beide Apps gemeinsam.
- Aktuelle Paketstände laut npm-Verzeichnis am 17.12.2026 (selbst abgefragt):
  playwright 1.66.0, @supabase/supabase-js 2.120.1, hono 5.0.3. (Zum Vergleich, nicht
  verwendet: next 16.5.3, maplibre-gl 6.22.0.)
- Versionen werden fest eingetragen (Sperrdatei); Updates als wöchentlicher Vorschlag.

## E-10 Server-Baukasten
**Vorschlag:** Hono (klein, wenige Abhängigkeiten) auf Node.js; statische Dateien für
die Oberfläche ohne Bauschritt (ES-Module wie in der Desktop-App). Wird in Phase 1
bestätigt oder durch `node:http` ersetzt, falls das genügt.

## E-11 Sicherheit
- Zugriffsschutz pro Zeile auf jeder Tabelle; Test mit zwei Konten (P1-01).
- Hochgeladene Bilder: Name vom Server, Größenlimit, Typ-Prüfung am Inhalt,
  Neu-Kodierung vor der Weiterverarbeitung.
- Zwischenspeicher für Karten und Daten ruft nur fest eingetragene Adressen ab.
- Geheimnisse nur in der Umgebung des Servers, nie im Repository.
- Automatische Prüfung hat nur Leserechte. [OFFEN] Fremdbausteine der Prüfung auf
  feste Stände fixieren – betrifft auch `build.yml` der Desktop-App.

## E-12 Technische Sperren (klein gehalten)
1. `tools/check-commit.cjs` – verweigert private Dateien, Schlüssel-ähnlichen Text
   und Web-Änderungen, die bestehende Tests/Testdaten im selben Schritt anfassen.
   Läuft beim Commit (`.githooks/pre-commit`) und bei jedem Push (`web.yml`).
2. Bestehende Tests laufen bei jedem Push.

**Grenze, ehrlich benannt:** Die Sperre erkennt keine echten Namen in normalem Text,
und sie kann einen Schritt, der *nur* Tests ändert, nicht von Arbeit an der
Desktop-App unterscheiden. Dafür gibt es die Prüfung durch einen zweiten Durchgang
vor jeder Freigabe und die Regel in AGENTS.md.

---

# Nach Phase 1 (Stand 17.12.2026, wartet auf Freigabe H2)

## Zu E-02: bestätigt
Das Einpassen im unsichtbaren Browser funktioniert unverändert mit dem Code der
Desktop-App. Gemessen in der Entwicklungsumgebung (4 Kerne): die Karte aus der
Sicherung des Eigentümers in 13,6 s, Ecken 1–3 m neben dem Ergebnis der Desktop-App.
**Noch nicht gemessen:** der Zielserver und der feste Testsatz des Eigentümers.

## E-13 Speicher in Phase 1: Dateien auf dem Server statt Supabase (ändert E-03/E-04)
**Stand:** Jedes Team hat einen Ordner auf dem Server; darin arbeitet der Speicher
der Desktop-App (`src/main/store.cjs`: Schreiben in einem Zug, tägliche Kopien,
Versionsleiter, Einlesen von Sicherungen). Läufe und Sitzungen sind kleine Dateien.
Supabase wird bisher nicht benutzt.

**Grund:** Das Handy spricht nie direkt mit den Daten, sondern nur mit dem Server;
der begrenzt alles auf das eigene Team (geprüft: `web/test/server.test.mjs`). Damit
entfällt der Hauptnutzen einer Datenbank mit Zeilenschutz, und der erprobte Speicher
samt Sicherungs-Import kommt ohne neue Logik mit. Betrieb: ein Dienst weniger,
Sicherung = Ordner kopieren.

**Dagegen spricht:** Für die geplante Bezahlversion mit vielen Teams ist eine
Datenbank die üblichere Grundlage; Dateien auf einer Server-Platte brauchen eine
eigene, geübte Sicherung nach außen (Phase 4).

**Vorschlag:** für das eine Team so bleiben; die Entscheidung für eine Datenbank
fällt, wenn die Bezahlversion konkret wird. Die Stelle ist schmal (`server/teams.mjs`).

## Zu E-05: Anmeldung
Gebaut: 6-stelliger Code, 10 Minuten gültig, höchstens 5 Versuche, einmal verwendbar,
nur für eingetragene Adressen (`daten/teams.json`); danach ein Sitzungs-Cookie
(60 Tage, nur für den Server lesbar). **Offen:** der Versand des Codes per E-Mail.
Bis ein Versanddienst eingerichtet ist, startet der Server nur im lokalen Modus
(Code steht im Protokoll). Kandidaten: Supabase Auth nur als Code-Versender oder ein
E-Mail-Dienst mit EU-Standort – Entscheidung mit dem Server-Betrieb.

## Zu E-08: kein Kürzel
Gespeichert werden Adresse, Lage, Tag und Status – auch kein Kürzel für die Person.
Grund: Es gibt keine Ansicht pro Person; ein Kürzel hätte keinen Zweck, wäre aber
ein Personenbezug. (Strenger als ursprünglich geplant.)

## Zu E-10: kein Server-Baukasten
`node:http` genügt (eine Datei, `server/app.mjs`). Einzige zusätzliche Abhängigkeit
der Web-App: Playwright für das Fenster (`web/package.json`).

## Zu E-06/E-11: Hochladen
Bilder gehen direkt an den eigenen Server (kein Umweg über signierte Adressen nötig,
weil es keine Größengrenze eines Baukastens gibt): Typ-Prüfung am Dateiinhalt,
höchstens 15 MB und 30 Bilder, Dateiname vom Server. Geöffnet werden die Bilder nur
im abgeschotteten Browser-Fenster.

## E-14 Prüfschritt in einfachster Form
Der Abendlauf benutzt den fertigen „Abendbericht" der Desktop-App (trägt alles ein,
was gefunden wurde und im oder nahe am Gebiet liegt). Die Handy-Seite zeigt danach
die als unsicher markierten Häuser; ein falsches lässt sich entfernen, das Bild wird
neu gezeichnet. **Nicht möglich ohne Änderung an der Desktop-App:** die Meldungen
anzeigen, die keiner Adresse zugeordnet wurden, und eine Adresse vor dem Eintragen
ändern – der Abendbericht gibt nur Zahlen zurück, keine Zeilen. **Vorschlag für
Phase 3** (braucht Zustimmung, betrifft `src/renderer/app.mjs`): der Abendbericht
liefert zusätzlich die Zeilen der Prüfliste.

## E-15 Gebiet und Chat getrennt wählen
Zwei Knöpfe statt einer gemischten Auswahl: „Neues Gebiet hinzufügen" (selten, alle
paar Tage) und „Tag auswerten" (täglich; bis 17.12.2026 „Abend auswerten"). Grund: sicher statt raten, welches Bild
die Karte ist; der tägliche Weg bleibt bei einem Tipp.

## Doppelter Code, bewusst
`server/window.mjs` enthält die Zerlege-Regel für lange Screenshots noch einmal
(Original: `partsForApi` in `src/renderer/app.mjs`, dort nicht von außen erreichbar).
Vorschlag an die Desktop-Seite: in ein gemeinsames Modul verschieben.

## E-16 Betrieb auf dem Server (17.12.2026)
- **Ein VPS, zwei Behälter (Docker Compose):** die App (Grundbild von Playwright mit
  passendem Chromium) und davor Caddy für https und die Website. Einrichten und
  Aktualisieren je ein Skript (`web/betrieb`), Anleitung in `docs/web/BETRIEB.md`.
- **Geprüft in der Entwicklungsumgebung:** Bild gebaut; App startet und meldet sich
  gesund; im Behälter passt das Fenster die Karte des Eigentümers in 10,4 s ein (Ecken
  1–3 m neben Desktop), über die Schnittstelle ohne Sprachmodell in 60 s (0–2 m); App und
  Caddy zusammen mit `localhost`: alle Adressen antworten richtig, http wird auf https
  umgeleitet, www auf die Hauptadresse. **Nicht geprüft:** der echte Server, echte
  Zertifikate, die Installations-Schritte des Skripts (Pakete, Firewall).
- **Anmelde-Codes per SMTP** über das Postfach der Domain (`server/mail.mjs`, Paket
  nodemailer) – kein weiterer Dienst. Geprüft gegen einen Test-Mailserver.
- **Straßennamen auf der Karte lesen:** `server/locate.mjs` ruft den unveränderten Code
  der Desktop-App auf; Electron wird durch ein kleines Ersatzobjekt vertreten, das Bild
  bereitet das Fenster vor. Geprüft ist das Laden und der Ersatz – **nicht** der Aufruf
  des Sprachmodells (kein Schlüssel in der Sitzung).
- **Löschfrist** (90 Tage, einstellbar) läuft bei jedem Start und täglich
  (`teams.prune`), mit Test. Damit ist P4-02 vorgezogen.
- **Website** (`web/site`): Startseite, Impressum, Datenschutz als fertige Dateien ohne
  Cookies und fremde Inhalte. Name und Anschrift stehen nur auf dem Server und werden
  beim Bauen eingesetzt. Die Rechtstexte sind ein Entwurf.
- **Kein Zugriffsprotokoll** im Webserver (keine IP-Adressen auf der Platte).
- **Offen:** Browser-Abschottung im Behälter (läuft als Benutzer ohne Rechte, aber ohne
  Chromium-Sandbox); SSH nur mit Schlüssel; Überwachung von außen; geübte
  Wiederherstellung.

## E-17 Hauptwebsite (17.12.2026)
- **Eine Hauptseite** plus Impressum, Datenschutz und Fehlerseite (`web/site`). Weitere Seiten erst,
  wenn es echten Inhalt dafür gibt. Weiterhin fertige Dateien ohne Bauschritt, ohne Skript, ohne Cookies.
- **Aussehen wie die App** (Farben, Instrument Serif, Inter Tight, Logo), hell und dunkel. Abweichung:
  keine kleine Zeile in Großbuchstaben über Überschriften. Bilder der App stammen aus dem Ablauf-Test
  (`web/test/e2e/abend.mjs`, Testdaten) und liegen in `web/site/bilder`; die Commit-Sperre erlaubt
  diesen Ordner (Zustimmung des Eigentümers).
- **Nur Wahres:** keine Preise, Kundenstimmen oder Zahlen; die Desktop-App wird nicht beworben
  (Entscheidung des Eigentümers); Gebietsinfos stehen als „in Arbeit" da; keine Zeitangabe für den Abend,
  solange sie nicht auf einem echten Handy gemessen ist.
- **Auffindbarkeit:** Titel, Beschreibung, feste Adresse, Vorschaubild, `robots.txt`, `sitemap.xml`,
  `llms.txt`, strukturierte Angaben (WebSite, WebPage, SoftwareApplication, FAQPage – jede Frage steht
  wortgleich sichtbar auf der Seite). Kein „Organization"-Eintrag, weil der Betreiber eine Person ist und
  nur im Impressum steht. Google zeigt FAQ-Kästen seit Mai 2026 nicht mehr an (laut Fachberichten); die
  Auszeichnung bleibt für andere Dienste.
- **KI-Sammler:** Suchdienste und Trainings-Sammler dürfen die Startseite lesen (Entscheidung des
  Eigentümers; statische Seite, keine Last, keine Personendaten). Impressum und Datenschutz sind für
  Trainings-Sammler gesperrt, weil dort Name und Anschrift stehen.
- **Server:** `seite-bauen.sh` setzt die Platzhalter auch in `.txt` und `.xml` ein (neu: `{{STAND_ISO}}`);
  `seite.caddy` liefert bei unbekannten Adressen `404.html` mit Status 404 und lässt Bilder eine Woche
  zwischenspeichern. Geprüft mit caddy:2 im Behälter gegen `localhost`. **Nicht geprüft:** echter Server,
  echte Geräte, Safari, Lighthouse, Prüfwerkzeuge von Google.
- **Nachtrag (17.12.2026, nach Recherche und Freigabe des Eigentümers):** Einstieg zeigt die App am Tablet
  und am Handy (Aufnahmen aus dem Ablauf-Test); Knopf „Zugang anfragen“; Erprobung 14 Tage kostenlos,
  Antwort innerhalb von zwei Tagen; Abschnitt „Wer steht hinter Dorvomap?“ mit Erreichbarkeit. Name und
  LinkedIn-Adresse des Betreibers stehen nicht im Repository, sondern in `seite.env`
  (`SEITE_GRUENDER`, `SEITE_LINKEDIN`). Kein Login-Feld auf der Hauptseite: „Anmelden“ führt zur App
  (eigene Adresse, eigenes Cookie).
- **Nachtrag: Abschnitt „Was im Gebiet auf euch wartet“.** Das Bild `web/site/bilder/gebietsinfos.webp`
  stammt aus dem „Anreichern“-Ablauf der gemeinsamen Zeichen-Logik (`test/e2e/harness.cjs` mit `ENRICH=1`)
  auf einem künstlichen Gebiet (Luftbild von basemap.at, Grenze von Hand gezeichnet); zwei Durchläufe (farbig und grau) sind zusammengesetzt: innerhalb der Grenze farbig, außerhalb grau. Auf der Seite steht
  es als „kommt als Nächstes“, weil die Web-App Gebietsinfos noch nicht kann (P2-01 offen). **Vor der
  Veröffentlichung klären:** die offenen Lizenzpunkte in QUELLEN.md zu Gemeindebauten und Studentenheimen,
  denn das Bild zeigt diese Daten öffentlich.
- **Nachtrag: „So läuft ein Abend“ mit stehendem Handy.** Ab 940 Punkten Breite bleibt ein Handy-Rahmen
  stehen, die drei Schritte ziehen vorbei, der Bildschirm wechselt (reines CSS, `animation-timeline` mit
  benannter `view-timeline`; kein Skript). Ohne Unterstützung im Browser, bei „weniger Bewegung“ und auf
  schmalen Bildschirmen stehen die drei Schritte mit je einem Bild da. Geprüft in Chromium (Playwright);
  **nicht** in Safari und Firefox.
- **Nachtrag: Geräterahmen.** Handy und Tablet sind in CSS gezeichnet, in den Proportionen heutiger Geräte
  (Metallkante, Kamera-Insel, Tasten, Statusleiste, Griffleiste). Vorlage für Maße: devices.css von
  picturepan2 (MIT), neu geschrieben und mit der Breite skalierend (Container-Einheiten). Das Tablet zeigt
  die App im Querformat; dafür nimmt `abend.mjs` zusätzlich „Tablet-quer“ (breites Querformat 16:10) auf und prüft es (15 Prüfungen).
- **Nachtrag: Tageskarte, die sich ausfüllt.** `tageskarte-leer.webp` und `tageskarte.webp` sind derselbe
  Ausschnitt, einmal ohne und einmal mit den 41 Häusern der Testdaten, gezeichnet mit der gemeinsamen
  Zeichen-Logik (`test/e2e/harness.cjs`, Export „Detail“, Gebietsinfos abgeschaltet) auf einem künstlichen
  Gebiet mit von Hand gezeichneter Grenze. Beim Scrollen öffnet sich die ausgefüllte Karte über der leeren
  (CSS, `clip-path` an `view()`); ohne Unterstützung oder bei „weniger Bewegung“ steht die ausgefüllte da.
- **Nachtrag: Fragen aufklappbar.** Die häufigen Fragen sind `details`/`summary` (ohne Skript, mit Tastatur
  bedienbar); die Antworten stehen weiter im HTML und wortgleich in den strukturierten Angaben.
- **Nachtrag: Kopf- und Fußzeile.** Die Kopfzeile bleibt oben stehen (schmal, deckend): Logo, ab 940 Punkten
  drei Sprungmarken, „Anmelden“ immer sichtbar, ab 720 Punkten zusätzlich „Zugang anfragen“; kein
  Aufklapp-Menü. Die Fußzeile wiederholt Sprungmarken, Zugang, Anmelden, Impressum, Datenschutz und nennt
  die Kartenquellen; sie steht auf allen vier Seiten.

**Nachtrag Rechner (17.12.2026):** Das Rechenbeispiel ist zum Selberstellen: Teamleitungen (1–20),
Einsatztage pro Woche (1–6), Branche. Dafür gibt es das erste Skript der Website, `web/site/rechner.js`
(eigene Datei, keine fremde Bibliothek, Sicherheitsregel der Seite unverändert). Die Rechnung selbst ist
eine Funktion mit Test (`web/test/rechner.test.mjs`). Ohne Skript bleiben die Regler unsichtbar und das
fertige Beispiel mit fünf Teamleitungen steht da; der Rechenweg und die Beträge der drei Branchen stehen
immer als Text auf der Seite, damit Suchmaschinen und KI-Assistenten sie lesen können. Beträge werden auf
zehn Euro gerundet (Stromvertrieb deshalb 680 statt 675 €).

**Nachtrag Karten und Ablauf (17.12.2026):** „Was steht auf der Tageskarte?" und „Was im Gebiet auf euch
wartet" sind ein Abschnitt: beide Karten nebeneinander (Tageskarte nach der Schicht, Gebietskarte vor der
Schicht), darunter der Nutzen in je drei Punkten (kein Haus doppelt, fertig zum Weitergeben an die
Kampagnenleitung, eine Karte statt Screenshot plus Google Maps, gezielt ansteuern). Die zwei Bilder zeigen
verschiedene Gebiete, weil im Testgebiet der Tageskarte kaum Neubauten liegen; das steht in den
Bildunterschriften. Aussagen über Einkommen der Bewohner stehen bewusst nicht auf der Seite. Im Ablauf
„So wertest du den Tag aus" ist das mitlaufende Handy mit den hohen Abständen entfernt; die drei Schritte
stehen nebeneinander. Gewählt hat der Eigentümer danach Variante 2: ein Handy links, die drei Schritte
rechts untereinander. Auf seinen Wunsch blättert man im Handy selbst: Der Bildschirm ist ein eigener
Scroll-Bereich (Mausrad, Finger, Tastatur), sein Stand steuert Balken und Hervorhebung; die Seite bleibt
dabei stehen und scrollt erst am Ende des Handys weiter. Ein Dreh am Mausrad blättert genau einen
Bildschirm weiter; dafür sorgt das kleine Skript `web/site/ablauf.js` (reines Einrasten per CSS sprang bei
einem Mausrad-Schritt zurück). Ohne Skript scrollt das Handy stufenlos. Wo der Browser das
nicht kann oder „weniger Bewegung“ eingestellt ist, stehen weiter drei Handys nebeneinander.

**Nachtrag Daten-Abschnitt (17.12.2026):** Der Eigentümer hat Variante 3 gewählt: zwei Felder „Bleibt"
(Adresse, Lage auf der Karte, Tag) und „Bleibt nicht" (Namen, Uhrzeiten, Nachrichten), darunter 24 Stunden,
90 Tage und auf seinen Wunsch „DSGVO-konform" statt der Nennung von Anthropic. Der Anbieter des
Sprachmodells und die mögliche Verarbeitung in den USA stehen weiter in den häufigen Fragen und in der
Datenschutzerklärung. [OFFEN] Die Aussage „DSGVO-konform" ist nicht fachlich geprüft und muss vor der
Veröffentlichung mit den Rechtstexten bestätigt werden. Über den Feldern läuft ein kleiner Film von gut 14
Sekunden (vom Eigentümer aus sechs Entwürfen gewählt): Eine erfundene Meldung von „Person A" wird gelesen,
die Adressen wandern ins Feld „Bleibt", Name, Uhrzeit und Text lösen sich auf, am Ende steht „Screenshot
gelöscht". Start, sobald der Film im Bild ist (`web/site/daten.js`), mit „Nochmal ansehen". Ohne Skript
oder bei „weniger Bewegung" steht das Endbild da.

**Nachtrag „Macht / macht nicht" (18.12.2026):** Der Abschnitt „Was Dorvomap nicht macht" ist auf Wunsch des
Eigentümers zweispaltig: links vier Punkte „Was Dorvomap macht", rechts die vier Grenzen. Die linke Spalte
wiederholt Aussagen von weiter oben; ob dort gekürzt wird, entscheidet sich bei der Kontrolle der ganzen Seite.

**Nachtrag Foto (18.12.2026):** Im Abschnitt „Wer steht hinter Dorvomap?" steht ein Foto des Eigentümers:
grau, rund um den Mauszeiger in Farbe (`web/site/portraet.js` meldet nur die Zeigerstelle). Das Foto kommt
wie Name und Anschrift nicht ins öffentliche Repository, sondern liegt als `/etc/dorvomap/portraet.jpg` auf
dem Server; `seite-bauen.sh` kopiert es oder entfernt den Platz. Der Text sagt jetzt richtig, dass die App
für einen Teamleiter gebaut wurde, nicht für ein eigenes Team. Gewählt aus drei Entwürfen: Variante 1, großes Foto links, rechts der
Satz „Ein Teamleiter gehört ins Feld. Nicht vor einen Stapel Screenshots.", darunter Text, Name und
LinkedIn; die Anfrage steht als schmale Leiste darunter.

**Nachtrag gestapelte Abschnitte (18.12.2026):** Auf Wunsch des Eigentümers stapeln sich die Abschnitte beim
Scrollen: Jeder bleibt stehen, sobald er ganz zu sehen war, der nächste schiebt sich darüber
(`web/site/stapel.js` rechnet je Abschnitt aus, wo er stehen bleibt; ohne Skript oder bei „weniger Bewegung"
normales Scrollen). Am Rechner mit Maus blättert ein Dreh am Mausrad genau einen Bildschirm weiter (zum
nächsten Abschnitt; bei hohen Abschnitten erst eine Fensterhöhe weiter); am Handy und Tablet mit Finger bleibt
das Scrollen frei. Alle Abschnitte haben mindestens eine Bildschirmhöhe und denselben Abstand oben und unten
(72 px am Handy, 104 px ab 940 px Breite). Der größere Umbau nach der Recherche (Reihenfolge, Farben,
Entrümpeln) ist noch nicht freigegeben.

**Nachtrag Umbau nach Wünschen des Eigentümers (18.12.2026):** Neue Reihenfolge: Einstieg, Vorher/Nachher,
Ablauf („Wie kommst du nach der Schicht zur fertigen Karte?"), Daten (jetzt mit „macht / macht nicht",
Überschrift „Dorvomap speichert Häuser, keine Personen."), Rechner („Was kostet euch die Karte von Hand?",
Kosten des heutigen Zustands statt Ersparnis, Rechenweg zum Aufklappen, Knopf unter dem Ergebnis), Gründer,
Fragen. Einstieg entfrachtet: zwei Sätze, nur noch das Tablet, kein Umschalter; „14 Tage kostenlos" als
Hinweis über der Überschrift und im Knopf („Jetzt kostenlos testen"; Kopf- und Fußzeile „Kostenlos testen").
Vorher/Nachher zeigt links einen nachgestellten Karten-Screenshot einer Teamleitung (Luftbild von basemap.at
mit von Hand gezogener Grenze, aus Testdaten; bewusst kein Google-Maps-Bild, siehe unten), rechts die
Tageskarte desselben Gebiets. Beide Bilder lassen sich vergrößern (`web/site/zoom.js`, ohne Skript öffnet
der Link das Bild). Die Gebietskarte ist nur noch ein Satz („als Nächstes"). [OFFEN] Ein echter
Google-Maps-Screenshot bräuchte die Namensnennung „Kartendaten © Google" und eine Prüfung der
Nutzungsbedingungen von Google.

## E-18 Namen am Gerät überdecken (Versuch, 17.12.2026)
**Auftrag des Eigentümers:** Namen von Kolleginnen und Kollegen sollen auf keinem
Screenshot sichtbar sein, auch nicht in der App. Entschieden: Stufe 2 als Versuch –
überdecken, bevor ein Bild das Gerät verlässt.

**Wie:** `web/public/namen.mjs` sucht ohne Texterkennung, nur über Farben und Lage:
die farbige Namenszeile oben in einer Nachricht (samt „~" und Telefonnummer daneben),
den farbigen Namen in einer zitierten Antwort, farbigen Text in Nachrichten
(Telefonnummern, Links, Erwähnungen), die Profilbilder am linken Rand und die
Kopfzeile mit Gruppenname und Mitgliedern. Messenger geben jeder Person eine eigene
Farbe; deshalb schreibt die App an die Stelle des Namens einen Ersatznamen
(„Person A", „Person B" …) in derselben Farbe, über alle Bilder eines Laufs gleich.
So bleibt für die Adress-Logik erkennbar, wer dieselbe Person ist („17 auch"), und
die Lese-Anweisung der Desktop-App muss nicht geändert werden.

**Ablauf:** Nach der Bildauswahl zeigt die App die überdeckten Bilder („Namen sind
überdeckt"). Erst „Auswerten" lädt hoch. „Bilder unverändert senden" bleibt als
Ausweg, solange es ein Versuch ist. Bilder, auf denen nichts gefunden wird, gehen
unverändert weiter. Überdeckte Bilder werden verlustfrei (PNG) in Originalgröße
gesendet.

**Geprüft** (`web/test/e2e/namen.mjs`, an nachgebauten Chat-Bildern, bei denen der
Test die Lage jedes Namens kennt): hell und dunkel, mit und ohne Profilbilder, zwei
Handygrößen, langer Screenshot, komprimierte Bilder – alle Namen, Nummern,
Profilbilder und die Kopfzeile überdeckt; kein Nachrichtentext, keine Uhrzeit und
keine Datumszeile um einen Bildpunkt verändert; gleiche Person gleicher Ersatzname.
Im Ablauf-Test: nichts wird gesendet, bevor die Vorschau bestätigt ist.

**Nicht geprüft – deshalb „Versuch":**
- Echte Screenshots. Die Testbilder sind Nachbauten; echte Messenger sehen je nach
  Gerät, Version, Schriftgröße und Hintergrundbild anders aus.
- Wie gut das Sprachmodell überdeckte Bilder liest, und ob die Zuordnung der
  Adressen darunter leidet. Messen mit echten Screenshots und dem festen Vergleich
  (Desktop-App gegen Web-App), sobald der Server läuft.

**Bekannte Grenzen:** Namen in grauen Hinweisen („… hat … hinzugefügt") und Namen,
die jemand in eine Nachricht tippt, werden nicht erkannt (sie sind nicht farbig).
Zwei Personen mit sehr ähnlicher Namensfarbe bekommen denselben Ersatznamen. Eigene
Nachrichten haben keine Namenszeile; farbiger Text darin bleibt stehen. „Du" in
einem Zitat wird wie ein Name ersetzt.

**Fotos (ab Desktop 0.11.0 liest die App auch Fotos von Hausnummernschildern):** Ein
farbiges Schild könnte wie ein Name aussehen. Zwei Sicherungen: Ein Bild, das kein
Screenshot ist (zu wenig glatte Flächen), wird gar nicht überdeckt; und farbige
Schrift wird nur überdeckt, wenn sie auf glattem Grund steht – ein Foto innerhalb einer
Nachricht bleibt so unberührt. Geprüft: vier Schild-Fotos in verschiedenen Größen und
ein Schild-Foto im Chat, nichts verändert. (Vor dieser Sicherung wurde ein kleineres
Schild zu 75 % überdeckt.)

**Folgen für die Texte:** Website und Datenschutzerklärung beschreiben den Stand erst
dann als gegeben, wenn der Versuch an echten Bildern bestanden ist.
