#!/bin/sh
# Zkouší synchronizaci kalendáře a kontaktů proti skutečnému serveru CalDAV/CardDAV (Radicale) v dočasné složce.
# Vyžaduje Python s balíčkem radicale; cestu k němu zadej v MP_PYTHON.
set -e
PY="${MP_PYTHON:-python3}" T="$(mktemp -d)" DAV=15232 WEB=18787
trap 'kill $A $B 2>/dev/null; rm -rf "$T"' EXIT INT TERM
echo 'eva:tajne' >"$T/users"
"$PY" -m radicale --server-hosts "127.0.0.1:$DAV" --storage-filesystem-folder "$T/dav" --auth-type htpasswd --auth-htpasswd-filename "$T/users" --auth-htpasswd-encryption plain >"$T/dav.log" 2>&1 & A=$!
MAILPOINT_TEST_LOCAL=1 MAILPOINT_PASSWORD=zkusebni-heslo-123 MAILPOINT_DATA="$T/data" MAILPOINT_LISTEN="127.0.0.1:$WEB" ${MP_SERVER:-target/debug/mailpoint-server} >"$T/web.log" 2>&1 & B=$!
for i in $(seq 40); do nc -z 127.0.0.1 $DAV 2>/dev/null && nc -z 127.0.0.1 $WEB 2>/dev/null && break; sleep 0.25; done
make() { curl -sf -o /dev/null -u eva:tajne -X MKCOL "http://127.0.0.1:$DAV/eva/$1/" -H 'content-type: application/xml' --data "<d:mkcol xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\" xmlns:a=\"urn:ietf:params:xml:ns:carddav\" xmlns:i=\"http://apple.com/ns/ical/\"><d:set><d:prop><d:resourcetype><d:collection/>$2</d:resourcetype><d:displayname>$3</d:displayname>$4</d:prop></d:set></d:mkcol>"; }
make prace '<c:calendar/>' 'Práce' '<i:calendar-color>#ff8800ff</i:calendar-color>'
make ukoly '<c:calendar/>' 'Nákupy' '<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>'
make lide '<a:addressbook/>' 'Lidé' ''
MP_DAV="http://127.0.0.1:$DAV" MP_WEB="http://127.0.0.1:$WEB" "$@" || { tail -20 "$T/dav.log" "$T/web.log"; exit 1; }
