#!/usr/bin/env bash
# Richtet Dorvomap auf einem frischen Server ein (Ubuntu 24.04). Als root ausführen:
#
#   apt-get update && apt-get install -y git
#   git clone --branch claude/confident-franklin-f773y1 https://github.com/milanbo997/fundraisermap /opt/dorvomap
#   bash /opt/dorvomap/web/betrieb/einrichten.sh
#
# Das Skript fragt nach Domain, E-Mail-Postfach und Schlüsseln. Geheimes wird nur auf dem Server
# gespeichert (/etc/dorvomap, nur für root lesbar) und beim Tippen nicht angezeigt. Es kann gefahrlos
# noch einmal gestartet werden: Vorhandene Einstellungen bleiben, nichts wird überschrieben.
#
#   --nur-konfiguration   nur die Einstellungen anlegen (nichts installieren, nichts starten)
set -euo pipefail

HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HIER/../.." && pwd)"
CONF="${DORVOMAP_CONF:-/etc/dorvomap}"
DATA="${DORVOMAP_SRV:-/srv/dorvomap}"
NUR_KONFIG=0
[ "${1:-}" = "--nur-konfiguration" ] && NUR_KONFIG=1

sag() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ende() { printf '\nAbbruch: %s\n' "$*" >&2; exit 1; }

# frage VARIABLE "Text" [Vorgabe] – normale Eingabe;  geheim VARIABLE "Text" – wird nicht angezeigt
frage() {
  local __v="$1" text="$2" vorgabe="${3:-}" antwort
  read -r -p "$text${vorgabe:+ [$vorgabe]}: " antwort
  antwort="${antwort:-$vorgabe}"
  [ -n "$antwort" ] || ende "Diese Angabe wird gebraucht."
  case "$antwort" in *\'*|*$'\n'*) ende "Bitte ohne das Zeichen ' eingeben.";; esac
  printf -v "$__v" '%s' "$antwort"
}
geheim() {
  local __v="$1" text="$2" antwort
  read -r -s -p "$text (wird nicht angezeigt): " antwort; echo
  [ -n "$antwort" ] || ende "Diese Angabe wird gebraucht."
  case "$antwort" in *\'*) ende "Dieser Wert enthält das Zeichen ' – bitte beim Anbieter einen ohne dieses Zeichen erzeugen.";; esac
  printf -v "$__v" '%s' "$antwort"
}

konfiguration() {
  mkdir -p "$CONF/caddy" "$DATA/daten" "$DATA/seite"
  chmod 700 "$CONF"

  if [ -f "$CONF/app.env" ]; then
    echo "Einstellungen gibt es schon ($CONF/app.env) – sie bleiben, wie sie sind."
  else
    sag "1. Adresse"
    frage DOMAIN "Deine Domain (ohne www und ohne app.)" "dorvomap.at"
    case "$DOMAIN" in *[!a-z0-9.-]*|.*|*.) ende "Das sieht nicht nach einer Domain aus.";; esac
    frage KONTAKT_EMAIL "Deine E-Mail-Adresse (für Hinweise zu den https-Zertifikaten)"

    sag "2. Team"
    frage TEAM_NAME "Name des Teams" "Team Wien"
    frage TEAM_EMAILS "E-Mail-Adressen, die sich anmelden dürfen (mit Komma getrennt)" "$KONTAKT_EMAIL"

    sag "3. Claude-API-Schlüssel (bezahlter Zugang von console.anthropic.com, nicht das Abo)"
    geheim ANTHROPIC_API_KEY "API-Schlüssel"

    sag "4. Postfach für die Anmelde-Codes (die Daten stehen bei deinem Domain-Anbieter unter E-Mail / SMTP)"
    frage SMTP_HOST "Postausgangsserver (SMTP), z.B. mail.dein-anbieter.at"
    frage SMTP_PORT "Port (465 oder 587)" "465"
    frage SMTP_USER "Benutzername des Postfachs (meist die E-Mail-Adresse)"
    geheim SMTP_PASS "Passwort des Postfachs"
    frage SMTP_FROM "Absender-Adresse" "$SMTP_USER"

    umask 077
    {
      echo "# Einstellungen der Dorvomap-App. Nur für root lesbar. Nach einer Änderung: aktualisieren.sh"
      echo "ANTHROPIC_API_KEY='$ANTHROPIC_API_KEY'"
      echo "DORVOMAP_MODEL=''"
      echo "DORVOMAP_LOESCHFRIST_TAGE='90'"
      echo "SMTP_HOST='$SMTP_HOST'"
      echo "SMTP_PORT='$SMTP_PORT'"
      echo "SMTP_USER='$SMTP_USER'"
      echo "SMTP_PASS='$SMTP_PASS'"
      echo "SMTP_FROM='Dorvomap <$SMTP_FROM>'"
    } > "$CONF/app.env"
    { echo "DOMAIN=$DOMAIN"; echo "KONTAKT_EMAIL=$KONTAKT_EMAIL"; } > "$CONF/compose.env"

    if [ ! -f "$DATA/daten/teams.json" ]; then
      local liste="" e
      IFS=',' read -ra adressen <<< "$TEAM_EMAILS"
      for e in "${adressen[@]}"; do
        e="$(echo "$e" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
        case "$e" in *@*.*) ;; *) ende "Keine gültige E-Mail-Adresse: $e";; esac
        case "$e" in *\"*|*\\*) ende "Keine gültige E-Mail-Adresse: $e";; esac
        liste="$liste${liste:+, }\"$e\""
      done
      case "$TEAM_NAME" in *\"*|*\\*) ende "Bitte den Team-Namen ohne Anführungszeichen eingeben.";; esac
      printf '[{ "id": "team-1", "name": "%s", "emails": [%s] }]\n' "$TEAM_NAME" "$liste" > "$DATA/daten/teams.json"
    fi
  fi

  # Welche Adressen der Server bedient: immer die App; die Website nur auf Wunsch
  cp "$HIER/caddy/app.caddy" "$CONF/caddy/app.caddy"
  if [ ! -f "$CONF/seite.env" ] && [ ! -f "$CONF/keine-seite" ]; then
    sag "5. Website"
    echo "Soll die Website (Startseite, Impressum, Datenschutz) auch auf diesem Server liegen?"
    echo "Ja, wenn bei deinem Domain-Anbieter kein eigenes Webhosting für die Hauptadresse läuft."
    frage SEITE "Website hier betreiben? (j/n)" "j"
    if [ "$SEITE" = "j" ] || [ "$SEITE" = "J" ]; then
      echo "Für das Impressum (diese Angaben stehen dann öffentlich auf der Website):"
      frage SEITE_NAME "Vor- und Nachname bzw. Firmenname"
      frage SEITE_ANSCHRIFT "Anschrift (Straße Hausnummer, PLZ Ort)"
      frage SEITE_EMAIL "E-Mail-Adresse für Anfragen"
      frage SEITE_TELEFON "Telefonnummer fürs Impressum (zweiter Kontaktweg; oder - für keine)" "-"
      [ "$SEITE_TELEFON" != "-" ] || SEITE_TELEFON=""
      frage SEITE_SERVER_ORT "Wo steht der Server? Als Satzteil, z.B. „in Nürnberg, Deutschland“ (steht im Kundenbereich des Anbieters)" "in der Europäischen Union"
      echo "Für den Abschnitt „Wer steht hinter Dorvomap?“ auf der Startseite:"
      frage SEITE_GRUENDER "Name, der dort stehen soll" "$SEITE_NAME"
      frage SEITE_LINKEDIN "Adresse des LinkedIn-Profils (oder - für keines)" "-"
      [ "$SEITE_LINKEDIN" != "-" ] || SEITE_LINKEDIN=""
      umask 077
      {
        echo "SEITE_GRUENDER='$SEITE_GRUENDER'"; echo "SEITE_LINKEDIN='$SEITE_LINKEDIN'"; echo "SEITE_TELEFON='$SEITE_TELEFON'"; echo "SEITE_GEWERBE=''"
        echo "SEITE_NAME='$SEITE_NAME'"; echo "SEITE_ANSCHRIFT='$SEITE_ANSCHRIFT'"; echo "SEITE_EMAIL='$SEITE_EMAIL'"
        echo "SEITE_UID=''"; echo "SEITE_SERVER_ORT='$SEITE_SERVER_ORT'"; echo "SEITE_HOSTER='netcup GmbH, Karlsruhe, Deutschland'"
      } > "$CONF/seite.env"
    else
      touch "$CONF/keine-seite"
    fi
  fi
  if [ -f "$CONF/seite.env" ]; then cp "$HIER/caddy/seite.caddy" "$CONF/caddy/seite.caddy"; else rm -f "$CONF/caddy/seite.caddy"; fi
  DORVOMAP_CONF="$CONF" DORVOMAP_SRV="$DATA" bash "$HIER/seite-bauen.sh"
}

if [ "$NUR_KONFIG" = 1 ]; then konfiguration; echo "Einstellungen angelegt in $CONF."; exit 0; fi

[ "$(id -u)" = 0 ] || ende "Bitte als root ausführen."
grep -q 'Ubuntu 24' /etc/os-release 2>/dev/null || echo "Hinweis: Getestet ist Ubuntu 24.04; dieses System ist ein anderes."

sag "Programme installieren und das System auf den neuesten Stand bringen (dauert ein paar Minuten)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -y -q upgrade
apt-get -y -q install docker.io docker-compose-v2 ufw unattended-upgrades fail2ban ca-certificates git

sag "Sicherheits-Updates von selbst einspielen"
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades

sag "Firewall: offen sind nur die Fernwartung (SSH) und die Website (80, 443)"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null
systemctl enable --now fail2ban >/dev/null 2>&1 || true   # sperrt Adressen, die Passwörter durchprobieren

konfiguration
chown -R 1001:1001 "$DATA/daten"   # der Benutzer, unter dem die App im Behälter läuft
chmod 700 "$DATA/daten"

sag "Dorvomap bauen und starten (beim ersten Mal 5–10 Minuten)"
bash "$HIER/aktualisieren.sh" --ohne-abholen

. "$CONF/compose.env"
sag "Fertig."
cat <<TEXT
Damit die Adressen funktionieren, braucht es bei deinem Domain-Anbieter diese DNS-Einträge
(Typ A, Wert = die IP-Adresse dieses Servers):
    app.$DOMAIN$( [ -f "$CONF/seite.env" ] && printf '\n    %s\n    www.%s' "$DOMAIN" "$DOMAIN" )
Sobald sie gesetzt sind, holt der Server die https-Zertifikate von selbst (dauert wenige Minuten).
Dann:  https://app.$DOMAIN
Später aktualisieren:  bash $HIER/aktualisieren.sh
TEXT
