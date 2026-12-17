# FundraisingKnecht

App für Windows und macOS für D2D-Fundraising in Wien: Sie trägt die Adressen, die das Team in der WhatsApp-Gruppe meldet, automatisch auf die Einsatzkarte des Teamleiters ein. Niemand muss mehr Screenshots von Hand bemalen.

## So funktioniert es

1. **Karte einfügen:** Den Google-Maps-Screenshot vom Teamleiter im Tab *Karte* mit `Strg`+`V` einfügen. Die App findet selbst, wo in Wien der Ausschnitt liegt, in dieser Reihenfolge – sobald eine Stufe sicher ist, ist sie fertig:
   - **Lesen:** Claude liest die Straßennamen auf der Karte samt ihrer Stelle im Bild, dazu andere Orte (Bahnhöfe, Viertel wie „Sonnwendviertel“, Parks, Höfe, Hotels, Lokale) und eine Postleitzahl (z. B. „1210 Wien“ in der Suchleiste). Die Orte schlägt die App in einer mitgelieferten Liste von rund 11.000 benannten Orten nach (offene Daten der Stadt Wien, `src/data/orte.json`).
   - **Bekanntes Gebiet:** Währenddessen vergleicht sie das Bild schon mit den neuesten früheren Karten. Kommt dieselbe Gegend wieder, ist die Karte sofort eingepasst.
   - **Straßennamen + Luftbild:** Ab 4 lesbaren Straßennamen (bei gedrehten Karten 5) geben die Namen Lage, Drehung und Größe auf 10–30 m vor; ein kurzer genauer Abgleich mit dem Luftbild von basemap.at erledigt den Rest. Das ist der Normalfall und dauert wenige Sekunden.
   - **Ganzes Bild:** Sind es weniger Namen, schiebt die App die verkleinerte Karte in allen Drehungen und Größen über das Luftbild der Gegend, die Straßen oder Orte verraten (zuerst „Norden oben“, weil das meistens stimmt), verteilt auf mehrere Prozessorkerne. Das klappt auch bei stark herausgezoomten Karten. Steht nur eine Postleitzahl da, sucht sie im ganzen Bezirk (das dauert Minuten).
   - **Gegenprobe:** Jede gefundene Lage wird mit Straßennamen und Orten gegengeprüft: Liegen sie nicht dort, wo sie stehen, wird die Lage verworfen. Ist die App nicht sicher, steht *bitte kurz prüfen* dabei. Sagt die Karte beim ersten Lesen nichts über die Gegend, liest Claude ein zweites Mal gründlicher.
   Klappt es nicht, sagt die App, warum. Mehrere Karten werden gleichzeitig eingepasst (je nach Rechner 1–3). Als letzter Ausweg gibt es *Von Hand*: 3–4 Kreuzungen links im Screenshot und rechts im Luftbild anklicken. **Groß ansehen und Bezirk wählen:** Ein Doppelklick auf eine Karte in der Liste *Einsatzkarten* (oder Rechtsklick → *Groß ansehen*) zeigt sie im Großformat; ein Klick ins Bild vergrößert auf Originalgröße. Dort den Bezirk wählen und *In diesem Bezirk suchen*: Die App sucht dann nur in diesem Bezirk, ganz ohne Namen. *Zum Bezirk springen* zeigt den Bezirk im Luftbild, *Dort von Hand einpassen* öffnet das Einpassen von Hand gleich an der richtigen Stelle. Das Rechtsklick-Menü bietet außerdem *Automatisch einpassen*, *Von Hand einpassen* und *Karte löschen*. Damit die Suche nicht auf Downloads wartet, lädt die App einmalig im Hintergrund das Luftbild von ganz Wien in grober Auflösung (etwa 30 MB).
2. **Nachrichten einlesen:** Im Tab *Nachrichten* die WhatsApp-Screenshots einfügen (`Win`+`Shift`+`S`, dann `Strg`+`V`). Reihenfolge und Überlappungen sind egal. *Mit Claude auslesen* erkennt Absender, Uhrzeit, Antworten (Zitate), Bildunterschriften und die Datumstrenner von WhatsApp („12.11.2026“, „Gestern“, „Montag“). Geteilte Orte (z. B. das Restaurant für die Pause) und Plaudereien werden übersprungen. Die Screenshots werden einzeln gelesen, mit Fortschrittsanzeige; was schon gelesen ist, wird bei einem weiteren Klick nicht noch einmal an Claude geschickt – nur neue und fehlgeschlagene. Lange, gescrollte Screenshots zerlegt die App in überlappende Stücke, damit die Schrift lesbar bleibt. „Heute“ und „Gestern“ zählen ab dem Tag, an dem der Screenshot gemacht wurde (Dateidatum). Zeigt ein Folge-Screenshot keinen Datumstrenner, gilt der Tag des Screenshots davor.
3. **Prüfen:** Die App ordnet reine Nummern wie „36“ der richtigen Gasse zu, über das Zitat, die letzte Gasse derselben Person oder die zuletzt im Chat genannte Gasse. „Stiege 2“ / „Porzellangasse stiege 3“ zählt als weitere Stiege im selben Haus, „Canisiusgasse 16 komplett“ als ein Haus. Bereiche wie „26-24“ werden zu „24-26“. Jede Adresse wird im Adressregister der Stadt Wien nachgeschlagen; Tippfehler werden mit den Gassen im Einsatzgebiet abgeglichen („tigerstraße“ → *Tigergasse*, „Hammerlingplatz“ → *Hamerlingplatz*, „Ledergasse“ → *Lederergasse*, „Georg Sigl Gasse“ → *Georg-Sigl-Gasse*). Unsichere Fälle sind gelb markiert und lassen sich in der Tabelle ändern. Häuser früherer Tage sind als „schon besucht“ gekennzeichnet. Eine Nachricht kann mehrere Adressen enthalten (Zeilen, Kommas, „und“); Emoji, „Top 5“, Postleitzahl und Füllwörter („bin jetzt in der …“) stören nicht. Steht nach der Nummer noch Text („Tigergasse 5 niemand da“), wird die Adresse genommen und gelb markiert. Was nach einer Adresse aussieht, aber nicht verstanden wird, bleibt als offene Zeile zum Ausfüllen in der Liste. Nicht von selbst angehakt sind Adressen, die weit außerhalb des Gebiets liegen oder für den Tag schon eingetragen sind.
4. **Nachträge:** Jede Zeile hat ihr eigenes Datum (aus dem Chat oder der Einsatztag) und kann auf einen anderen Tag gelegt werden – für Adressen, die erst später gemeldet werden.
5. **Fehler korrigieren:** Auf der Karte einen Besuch oder eine Linie anklicken → *Tag ändern* oder *Löschen* (auch `Entf`). Vergessene Gassen mit *Gasse einzeichnen*: Anfang und Ende anklicken, die Linie folgt dem Straßenverlauf.
6. **Gebietsinfos:** Zu jeder eingepassten Karte lädt die App innerhalb der blauen Grenze des Teamleiters: **Neubauten seit 2011** (Statistik Austria, Neubauten-Atlas; nur fertiggestellte Wohnhäuser, als violette Punkte; jedes Gebiet wird nur einmal abgefragt, dann dauerhaft in Kacheln von etwa 750 m gespeichert und nach 30 Tagen im Hintergrund aufgefrischt – die Abfrage startet schon, während die Karte noch eingepasst wird), **Studentenheime** (Liste von studium.at, `src/data/studentenheime.json`, aktualisierbar mit `tools/build-dorms.cjs`) und **Gemeindebauten mit Lift** (Stadt Wien; alle 1.776 Gemeindebauten mit Baujahr und Geschosszahl sind fest in der App gespeichert, `src/data/gemeindebauten.json`, aktualisierbar mit `tools/build-council.cjs` – dafür ist keine Abfrage mehr nötig; die öffentlichen Daten enthalten keine Lift-Angabe, daher schätzt die App aus Baujahr und Geschossen: ab 1980 mit 4+ Geschossen oder 1950–1979 mit 6+ Geschossen „mit Lift“; 1950–1979 mit 4–5 Geschossen und ältere Bauten ab 5 Geschossen „Lift möglich“ – dort hat Wiener Wohnen oft nachgerüstet; niedrigere Bauten werden nicht angezeigt). Einen Gemeindebau auf der Karte anklicken → *Lift ja* / *Lift nein* merkt sich die Korrektur dauerhaft. *Infokarte kopieren* erzeugt das Bild für die Antwort an den Teamleiter.
   **Alles in einem Schritt, von Hand:** Der Knopf *Teamleiter-Karte anreichern* (ganz oben im Tab *Karte*) nimmt den Screenshot des Teamleiters aus der Zwischenablage, als Datei oder per Ziehen, passt ihn ein, lädt die Gebietsinfos und zeichnet die Detailkarte (gleicher Ausschnitt, alle Gassennamen, keine Hausnummern) mit Neubauten, Studentenheimen und Gemeindebauten mit Lift. Danach *Bild kopieren* und *Text kopieren* und in WhatsApp selbst posten, ohne Automatik und ohne Hinweis auf den Bot.
7. **Teilen:** *Darstellung* Linien (wie der Teamleiter) oder Punkte; *Bild* „Nur Screenshot (wie der Teamleiter)“, „Detailkarte“ oder „Mit Luftbild rundherum“. Die **Detailkarte** zeigt genau den Ausschnitt des Teamleiters mit seiner blauen Grenze und seinen roten Linien, aber mit schärferem Luftbild und allen Gassen- und Straßennamen (basemap.at) – ohne Handy-Knöpfe und ohne Hausnummern, damit sie übersichtlich bleibt. In WhatsApp als *HD* senden, dann kann man im Feld hineinzoomen. Die Auswahl gilt auch für die Infokarte (die Antwort auf die Karte des Teamleiters hat nie Hausnummern). Bei der Auswertung (mit *Hausnummern* eingeschaltet, abends automatisch) stehen nur die Nummern der gelaufenen Häuser drin, als Kästchen in der Farbe des Tages.
8. **Automatik in WhatsApp Desktop** (*Einstellungen*, nur unter Windows): Die App bedient WhatsApp Desktop selbst. Vormittags schaut sie alle paar Minuten in die Gruppe; postet der Teamleiter seine Karte, kopiert sie das Bild, passt es ein, lädt die Gebietsinfos und antwortet mit der Infokarte. Abends scrollt sie den Chat bis zum Tagesbeginn zurück, liest die Meldungen, trägt alle gefundenen Adressen ein und postet die Tageskarte mit Hausnummern. Jeder Beitrag endet mit „🤖 Automatisch erstellt vom FundraisingKnecht“. Vor dem Senden prüft sie auf einem Bildschirmfoto (Claude), dass die richtige Gruppe offen ist; im **Probelauf** wird nichts gesendet, sondern Bild und Text unter `%APPDATA%\FundraisingKnecht\Probelauf` gespeichert. Sie übernimmt Maus und Tastatur nur, wenn eine Minute niemand am PC gearbeitet hat (spätestens nach 20 Minuten mit Vorwarnung), und nicht bei gesperrtem Bildschirm. Mit *Mit Windows starten* läuft sie im Hintergrund (Symbol neben der Uhr); Schließen des Fensters beendet sie dann nicht. Scheitert der Abendlauf, versucht sie es nach 10 Minuten noch einmal, höchstens dreimal am Tag, und meldet sich dann. Protokoll: `%APPDATA%\FundraisingKnecht\automatik.log`. *Kopieren* und in WhatsApp mit `Strg`+`V` posten. Ältere Tage erscheinen in helleren Rottönen. **Gebiete bleiben getrennt:** Jede Karte des Teamleiters steht für ihr Gebiet; angezeigt, gezählt und exportiert werden nur die Besuche in diesem Gebiet (Ausschnitt plus ein Rand). Kommt nach zwei, drei Tagen ein neuer Bezirk, einfach die neue Karte einfügen – die alten Besuche bleiben gespeichert, tauchen dort aber nicht auf und müssen nicht gelöscht werden. Der Schalter *Nur dieses Gebiet* blendet sie bei Bedarf wieder ein. **Tage auswählen:** Unter *Besuche → Angezeigte Tage* hakt man an, welche Tage auf der Karte (und im Bild zum Teilen) eingezeichnet werden; *Alle* / *Keine* setzen alle Häkchen auf einmal. Jede Karte merkt sich ihre Auswahl, neu eingetragene Tage sind zunächst angehakt. Liegen Häuser außerhalb des Screenshots, weist die App darauf hin.

## Installation und Updates

Einmalig das Installationsprogramm `FundraisingKnecht-Setup-x.y.z.exe` von der Release-Seite laden und starten: https://github.com/milanbo997/fundraisermap/releases/latest. Es installiert ohne Administratorrechte für den eigenen Windows-Benutzer und legt eine Verknüpfung im Startmenü an. Weil das Programm nicht signiert ist, warnt Windows beim ersten Start: *Weitere Informationen → Trotzdem ausführen*.

Danach aktualisiert sich die App selbst: Sie sucht beim Start und alle 4 Stunden nach einer neuen Version, lädt sie im Hintergrund und zeigt oben „Version … ist bereit – Jetzt neu starten“. Wer nicht neu startet, bekommt das Update beim nächsten Schließen.

**Mac** (Intel und Apple Silicon): Von derselben Seite `FundraisingKnecht-x.y.z.dmg` laden, öffnen und *FundraisingKnecht* in den Ordner *Programme* ziehen. Weil die App nicht von Apple geprüft ist, blockiert macOS den ersten Start: einmal versuchen zu öffnen, dann *Systemeinstellungen → Datenschutz & Sicherheit* → ganz unten bei „FundraisingKnecht“ *Dennoch öffnen*. Meldet macOS, die App sei „beschädigt“, hilft im Terminal einmalig `xattr -dr com.apple.quarantine /Applications/FundraisingKnecht.app`. Auf dem Mac installiert sich ein Update nicht selbst: Die App zeigt oben „Version … ist da – Herunterladen“, dann die neue `.dmg` wie oben installieren (die Daten bleiben erhalten). Die WhatsApp-Automatik gibt es auf dem Mac nicht; statt `Strg` gilt `⌘`.

**Claude-Zugang** (*Einstellungen → Claude*), zwei Wege:
- **Über Claude Code (Abo):** Die App ruft das auf dem Computer installierte Claude Code auf (`claude -p`, ohne Werkzeuge, in einem leeren Ordner). Kein API-Schlüssel nötig; es zählt zum Nutzungslimit des Claude-Abos, mit dem Claude Code angemeldet ist. Voraussetzung: Claude Code installieren (claude.com/claude-code) und einmal im Terminal `claude` starten und anmelden. *Prüfen* zeigt, ob die App es findet. Ist kein API-Schlüssel gespeichert, ist das die Voreinstellung.
- **Über API-Schlüssel:** Schlüssel von console.anthropic.com → API Keys eintragen (Abrechnung nach Verbrauch). Er wird verschlüsselt (Windows-Verschlüsselung bzw. Mac-Schlüsselbund) nur lokal gespeichert; die geschätzten Kosten stehen nach jedem Auslesen da.

Beide Wege gelten auch für die WhatsApp-Automatik. In den Einstellungen lässt sich auch das Farbschema wählen: hell, dunkel oder wie in Windows eingestellt.

**Neue Version veröffentlichen:** Versionsnummer in `package.json` erhöhen und pushen – GitHub Actions baut, testet und veröffentlicht automatisch ein Release `vX.Y.Z`, sobald es die Version noch nicht gibt.

## Daten und Dienste

| Was | Wohin |
|---|---|
| WhatsApp-Screenshots | Claude-API (Anthropic), nur zum Auslesen |
| Bildschirmfotos des WhatsApp-Fensters (nur mit eingeschalteter Automatik) | Claude-API, um Knöpfe, Bilder und den offenen Chat zu erkennen |
| Adressen | Adressdienst der Stadt Wien (data.wien.gv.at, Open Government Data) |
| Straßenverläufe | Straßengraph Wien (data.wien.gv.at, OGD), wird lokal zwischengespeichert |
| Daten-Sicherheit | `data.json` (Karten, Besuche, Einstellungen) wird erst vollständig geschrieben und dann ausgetauscht; pro Tag legt die App eine Kopie unter `backups` ab (die letzten 14). Ist die Datendatei beschädigt, wird sie als Kopie aufbewahrt und der Stand der letzten Tageskopie geladen; nur ein App-Fenster gleichzeitig |
| Zwischenspeicher | `cache.json` (Adressen, Straßenverläufe, Gebietsinfos) und der Ordner `tiles` (Luftbild, höchstens etwa 1,5 GB) lassen sich jederzeit löschen; die App lädt alles neu |
| Luftbild, Gassennamen, Hausnummern | basemap.at (mapsneu.wien.gv.at), wird lokal zwischengespeichert |
| Neubauten, Gemeindebauten | Statistik Austria (Neubauten-Atlas; dauerhaft gespeichert, monatlich aufgefrischt), Stadt Wien (data.wien.gv.at) |
| Orte (Bahnhöfe, Viertel, Parks, Lokale …) | Liste aus den offenen Daten der Stadt Wien, mit der App mitgeliefert (`tools/build-places.cjs` frischt sie auf) |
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
- `src/core/label-fit.mjs`: Einpassen und Gegenprüfen über die Straßennamen auf der Karte
- `src/main/map-locate.cjs`: Straßennamen samt Position von der Karte lesen (Claude) und nachschlagen
- `src/core/streets.mjs`: besuchte Häuser → rote Straßenabschnitte
- `src/main/`: Electron-Hauptprozess, Claude-API, Adressdienst, lokaler Speicher
- `src/core/summary.mjs`: der Satz „Im Gebiet: …“ für Infokarte und Automatik
- `src/renderer/app.mjs`: die Oberfläche (Karte, Nachrichten, Einstellungen)
- `src/renderer/render.mjs`: Kartendarstellung und Export-Bilder
- `src/renderer/dom.mjs`: kleine Helfer (Elemente, Dialoge, Hinweise)
- `src/renderer/enrich-dialog.mjs`, `manual-georef.mjs`, `automation-settings.mjs`, `updates.mjs`: je ein Dialog bzw. eine Einstellungskarte
- `src/renderer/georef.mjs`: automatisches Einpassen (OpenCV im Web-Worker: Bildmerkmale/ORB und Vergleich des ganzen Bildes)
- `src/core/districts.mjs`: die 23 Bezirke mit Mittelpunkt und Ausdehnung
- `src/core/places.mjs`: benannte Orte auf der Karte (Bahnhof, Viertel, Park …) als Anker und Gegenprobe
- `src/renderer/style.css`: Aussehen, helles und dunkles Farbschema
