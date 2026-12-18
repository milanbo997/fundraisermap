# Dorvomap betreiben

Für den Eigentümer, in einfacher Sprache. Alles hier bezieht sich auf **einen Server**
(Ubuntu 24.04, 4 Kerne, 8 GB), auf dem die App und auf Wunsch die Website laufen.

## Was wo liegt
| Ort auf dem Server | Inhalt |
|---|---|
| `/opt/dorvomap` | das Programm (Kopie des Repositorys) |
| `/etc/dorvomap/app.env` | Schlüssel und Postfach-Zugang – **geheim**, nur für root lesbar |
| `/etc/dorvomap/compose.env` | Domain und Kontakt-Adresse |
| `/etc/dorvomap/seite.env` | Angaben für Impressum und Datenschutz; `SEITE_GRUENDER` (Name im Abschnitt „Wer steht hinter Dorvomap?“, sonst `SEITE_NAME`) `SEITE_LINKEDIN` (Profil-Adresse; leer = kein Symbol), `SEITE_TELEFON` (zweiter Kontaktweg im Impressum; leer = keine Zeile), `SEITE_UID` und `SEITE_GEWERBE` (eine Zeile mit Gewerbe, Behörde und Kammer-Mitgliedschaft; leer = kein Abschnitt) |
| `/etc/dorvomap/portraet.jpg` | Foto für den Abschnitt „Wer steht hinter Dorvomap?“ (hochkant, etwa 4:5). Liegt nur auf dem Server, nicht im Repository; fehlt die Datei, erscheint kein Foto. |
| `/srv/dorvomap/daten` | die Daten: `teams.json` (wer sich anmelden darf), je Team Karten und besuchte Häuser, laufende Auswertungen, Kartenkacheln |
| `/srv/dorvomap/seite` | die fertige Website |

Nichts davon steht im öffentlichen Repository.

## Erste Einrichtung
**Vorher bereitlegen:** IP-Adresse des Servers und root-Passwort (vom Server-Anbieter),
Claude-API-Schlüssel (console.anthropic.com), Zugangsdaten des Postfachs (SMTP-Server,
Benutzer, Passwort – beim Domain-Anbieter), Name und Anschrift fürs Impressum.

1. **DNS-Einträge** beim Domain-Anbieter setzen (Typ A, Wert = IP-Adresse des Servers):
   `app` – und, wenn die Website auch auf diesem Server liegen soll, zusätzlich `@`
   (die Domain selbst) und `www`.
2. **Mit dem Server verbinden.** Am eigenen Computer ein Terminal öffnen (Windows:
   „PowerShell", Mac: „Terminal") und eingeben: `ssh root@IP-ADRESSE`. Beim ersten Mal
   mit `yes` bestätigen, dann das root-Passwort eingeben (es wird nicht angezeigt).
3. **Einrichten** – diese drei Zeilen nacheinander:
   ```bash
   apt-get update && apt-get install -y git
   git clone --branch claude/confident-franklin-f773y1 https://github.com/milanbo997/fundraisermap /opt/dorvomap
   bash /opt/dorvomap/web/betrieb/einrichten.sh
   ```
   Das Skript fragt nach Domain, Team, Schlüssel und Postfach. Geheimes wird beim Tippen
   nicht angezeigt und nur auf dem Server gespeichert. Der erste Bau dauert 5–10 Minuten.
4. **Ausprobieren:** `https://app.DEINE-DOMAIN` öffnen, mit der eingetragenen
   E-Mail-Adresse anmelden. Das https-Zertifikat holt der Server von selbst, sobald die
   DNS-Einträge wirken (meist wenige Minuten, selten bis zu einigen Stunden).

Schlüssel und Passwörter nie in einen Chat, eine E-Mail oder das Repository schreiben.

## Aktualisieren
```bash
ssh root@IP-ADRESSE
bash /opt/dorvomap/web/betrieb/aktualisieren.sh
```
Holt den neuesten Stand, baut ihn und startet neu (etwa eine Minute Unterbrechung; eine
laufende Auswertung setzt danach von selbst neu an). Am Ende steht „läuft".

## Einstellungen ändern
| Was | Wie |
|---|---|
| Neue Person darf sich anmelden | in `/srv/dorvomap/daten/teams.json` die Adresse ergänzen, dann `aktualisieren.sh` |
| Neuer API-Schlüssel oder neues Postfach-Passwort | `nano /etc/dorvomap/app.env`, Wert zwischen den `'…'` ersetzen, dann `aktualisieren.sh` |
| Löschfrist | `DORVOMAP_LOESCHFRIST_TAGE` in `app.env` (mindestens 7), dann `aktualisieren.sh` |
| Lesemodell | `DORVOMAP_MODEL` in `app.env`; nur nach einem Lauf über die Testdaten ändern |
| Impressum/Datenschutz | `nano /etc/dorvomap/seite.env`, dann `aktualisieren.sh` |

## Nachsehen, ob alles läuft
```bash
cd /opt/dorvomap/web/betrieb
docker compose --env-file /etc/dorvomap/compose.env ps            # beide Dienste „running", app „healthy"
docker compose --env-file /etc/dorvomap/compose.env logs --tail 50 app
```
Im Protokoll stehen nur Zeiten und Fehlerarten – keine Adressen, Namen oder Nachrichten.
Von außen: `https://app.DEINE-DOMAIN/api/gesund` muss `{"ok":true}` zeigen. Diese Adresse
kann ein kostenloser Überwachungsdienst alle paar Minuten prüfen (noch nicht eingerichtet).

## Wenn etwas nicht geht
| Zeichen | Was tun |
|---|---|
| Seite lädt nicht, Zertifikatsfehler | DNS-Einträge prüfen; `… logs --tail 50 caddy` zeigt, warum kein Zertifikat kam |
| Kein Anmelde-Code kommt | Spam-Ordner; Postfach-Daten in `app.env` prüfen; im Protokoll steht „E-Mail-Versand fehlgeschlagen" |
| „Das hat nicht geklappt" bei jeder Auswertung | Protokoll ansehen; häufig: API-Schlüssel ungültig oder Guthaben aufgebraucht |
| Auswertung sehr langsam | `docker stats` – ist der Arbeitsspeicher voll? Dann den Server neu starten: `reboot` |
| Nach einem Update geht nichts | zum vorigen Stand zurück: `git -C /opt/dorvomap log --oneline -5`, dann `git -C /opt/dorvomap checkout <Kürzel>` und `bash /opt/dorvomap/web/betrieb/aktualisieren.sh --ohne-abholen` |

## Sicherung und Wiederherstellung
- **Automatisches Backup des Server-Anbieters** (gebucht): sichert den ganzen Server.
  Wiederherstellen im Kundenbereich des Anbieters.
- **Von Hand zusätzlich** (vor größeren Änderungen):
  `tar czf /root/dorvomap-$(date +%F).tgz /etc/dorvomap /srv/dorvomap/daten --exclude=/srv/dorvomap/daten/tiles`
  und die Datei mit `scp` auf den eigenen Computer holen. Sie enthält Schlüssel – sicher aufbewahren.
- **Wiederherstellen auf einem neuen Server:** Einrichtung wie oben, dann die Sicherung
  entpacken (`tar xzf … -C /`) und `aktualisieren.sh`.
- [OFFEN] Die Wiederherstellung ist noch nicht geübt (Abnahmepunkt P4-04).

## Was von selbst geschieht
- Sicherheits-Updates des Systems (täglich); ein Neustart nach Kernel-Updates ist
  gelegentlich von Hand nötig (`reboot`, etwa einmal im Monat).
- Firewall: offen sind nur Fernwartung (SSH) und Website (80, 443). Wer Passwörter
  durchprobiert, wird gesperrt.
- https-Zertifikate werden erneuert.
- Chat-Screenshots: gelöscht nach der Auswertung, spätestens nach 24 Stunden.
- Besuche, Karten und Tagesbilder: gelöscht nach 90 Tagen.

## Einmal im Monat (10 Minuten)
1. `aktualisieren.sh` ausführen (holt auch neue Stände des Grundbilds).
2. `reboot`, danach prüfen, ob die App antwortet.
3. Im Kundenbereich des Anbieters nachsehen, ob Backups da sind.
4. Bei Anthropic den Verbrauch ansehen und ein Ausgabenlimit gesetzt lassen.

## Bei einer Datenpanne
Wenn Unbefugte Zugriff hatten oder Daten verloren gingen: Server vom Netz nehmen
(Kundenbereich des Anbieters), Schlüssel und Passwörter tauschen, aufschreiben, was wann
bemerkt wurde. Eine Verletzung des Schutzes personenbezogener Daten ist binnen 72 Stunden
der Datenschutzbehörde zu melden (dsb.gv.at), wenn ein Risiko für Betroffene besteht –
im Zweifel fachkundigen Rat holen.

## Vor dem ersten echten Einsatz noch offen
- Datenschutzerklärung und Impressum fachkundig prüfen lassen (die Texte sind ein Entwurf).
- Mit der Organisation des Teams klären, wer verantwortlich ist und wie das Team
  informiert wird (siehe Recherche-Bericht).
- Bei Anthropic ein monatliches Ausgabenlimit setzen.
- SSH-Anmeldung auf Schlüssel umstellen und das Passwort abschalten (empfohlen, noch
  nicht im Skript).
- Der Browser im Server läuft ohne eigene Abschottung („Sandbox"), aber als Benutzer ohne
  Rechte in einem Behälter. Er öffnet nur Bilder, die angemeldete Teamleitungen hochladen.
