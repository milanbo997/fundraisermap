#!/usr/bin/env bash
# Holt den neuesten Stand von Dorvomap, baut ihn und startet ihn. Als root:
#   bash /opt/dorvomap/web/betrieb/aktualisieren.sh
# Auch nach einer Änderung an /etc/dorvomap/app.env (z.B. neuer Schlüssel) ausführen.
set -euo pipefail
HIER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HIER/../.." && pwd)"
CONF="${DORVOMAP_CONF:-/etc/dorvomap}"
[ -f "$CONF/app.env" ] || { echo "Noch nicht eingerichtet: zuerst einrichten.sh ausführen." >&2; exit 1; }

if [ "${1:-}" != "--ohne-abholen" ]; then
  echo "Neuesten Stand holen …"
  git -C "$REPO" pull --ff-only
fi
bash "$HIER/seite-bauen.sh"
cp "$HIER/caddy/app.caddy" "$CONF/caddy/app.caddy"
[ -f "$CONF/seite.env" ] && cp "$HIER/caddy/seite.caddy" "$CONF/caddy/seite.caddy"

DC=(docker compose --env-file "$CONF/compose.env" -f "$HIER/compose.yml")
echo "Bauen …"
"${DC[@]}" build --pull
echo "Starten …"
"${DC[@]}" up -d --remove-orphans
docker image prune -f >/dev/null   # alte Stände wegräumen

printf 'Warten, bis die App antwortet '
for _ in $(seq 1 40); do
  if [ "$("${DC[@]}" ps --format '{{.Health}}' app 2>/dev/null)" = "healthy" ]; then echo " läuft."; exit 0; fi
  printf '.'; sleep 3
done
echo; echo "Die App antwortet nicht. Das Protokoll zeigt, warum:  ${DC[*]} logs --tail 50 app" >&2
exit 1
