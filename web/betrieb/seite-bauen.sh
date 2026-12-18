#!/usr/bin/env bash
# Baut die Website: kopiert web/site nach /srv/dorvomap/seite und setzt die persönlichen Angaben ein
# (Impressum, Kontakt). Diese Angaben stehen nur auf dem Server (/etc/dorvomap/seite.env), nicht im
# öffentlichen Repository.
set -euo pipefail
HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="${DORVOMAP_CONF:-/etc/dorvomap}"
DATA="${DORVOMAP_SRV:-/srv/dorvomap}"
[ -f "$CONF/seite.env" ] || exit 0   # keine Website auf diesem Server
# shellcheck disable=SC1091
. "$CONF/seite.env"; . "$CONF/compose.env"

ziel="$DATA/seite"
rm -rf "$ziel.neu"; mkdir -p "$ziel.neu"
cp -r "$HIER/../site/." "$ziel.neu/"

html() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'; }
export P_NAME="$(html "$SEITE_NAME")" P_ANSCHRIFT="$(html "$SEITE_ANSCHRIFT")" P_EMAIL="$(html "$SEITE_EMAIL")"
export P_UID="$( [ -n "${SEITE_UID:-}" ] && printf '<p>UID-Nummer: %s</p>' "$(html "$SEITE_UID")" )"
export P_SERVER_ORT="$(html "$SEITE_SERVER_ORT")" P_HOSTER="$(html "$SEITE_HOSTER")" P_DOMAIN="$(html "$DOMAIN")"
# Telefon und Gewerbe-Angaben erscheinen im Impressum nur, wenn sie eingetragen sind
tel="${SEITE_TELEFON:-}"
export P_TELEFON="$( [ -n "$tel" ] && printf '<br />Telefon: <a href="tel:%s">%s</a>' "$(html "$(printf '%s' "$tel" | tr -d ' /()-')")" "$(html "$tel")" )"
export P_GEWERBE="$( [ -n "${SEITE_GEWERBE:-}" ] && printf '<h2>Gewerbe</h2>\n      <p>%s</p>' "$(html "$SEITE_GEWERBE")" )"
export P_GRUENDER="$(html "${SEITE_GRUENDER:-$SEITE_NAME}")" P_LINKEDIN="$(html "${SEITE_LINKEDIN:-}")"
export P_STAND="$(date +%d.%m.%Y)" P_STAND_ISO="$(date +%F)"
# ohne LinkedIn-Adresse verschwindet das Symbol samt Link
[ -n "${SEITE_LINKEDIN:-}" ] || find "$ziel.neu" -name '*.html' -print0 | xargs -0 perl -0pi -e 's/<!--LINKEDIN-->.*?<!--\/LINKEDIN-->//gs'
# Das Foto im Abschnitt „Wer steht hinter Dorvomap?" liegt nur auf dem Server; ohne Foto verschwindet der Platz
if [ -f "$CONF/portraet.jpg" ]; then cp "$CONF/portraet.jpg" "$ziel.neu/bilder/portraet.jpg"
else find "$ziel.neu" -name '*.html' -print0 | xargs -0 perl -0pi -e 's/<!--PORTRAET-->.*?<!--\/PORTRAET-->//gs'; fi
# auch robots.txt, sitemap.xml und llms.txt nennen die Domain und den Stand
find "$ziel.neu" \( -name '*.html' -o -name '*.txt' -o -name '*.xml' \) -print0 | xargs -0 perl -pi -e 's/\{\{(NAME|ANSCHRIFT|EMAIL|UID|TELEFON|GEWERBE|SERVER_ORT|HOSTER|DOMAIN|GRUENDER|LINKEDIN|STAND_ISO|STAND)\}\}/$ENV{"P_$1"}/g'
if grep -rl '{{' "$ziel.neu" --include='*.html' --include='*.txt' --include='*.xml' >/dev/null; then echo "In der Website sind Platzhalter übrig geblieben." >&2; exit 1; fi

chmod -R a+rX "$ziel.neu"
# den Ordner selbst behalten (der Webserver hat ihn eingebunden), nur den Inhalt tauschen
mkdir -p "$ziel"
find "$ziel" -mindepth 1 -delete
cp -r "$ziel.neu/." "$ziel/"
rm -rf "$ziel.neu"
echo "Website gebaut: $ziel"
