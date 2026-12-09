#!/usr/bin/env bash
# Did the journey's requests go over the lines? The multipath server terminates every line and
# splices each stream into nginx's PROXY protocol ports, so a request that rode a line is logged
# with in=81 or in=82 (deploy/nginx.conf); one sent directly came in on :80. A client that cannot bring a
# session up sends its requests directly, which works — so every step of a journey passes with the
# lines doing nothing, and only this asks.
#
# Usage: carried.sh [at least]   — fails unless nginx served at least that many /mt/ and /api/
#                                  requests over the lines (default 20); unless the
#                                  app's two WebSockets — the updates socket and a live screen —
#                                  were each opened over the lines and never directly (a viewer
#                                  the journey opens from outside the app, named by its User-Agent,
#                                  is not the app's); and, with a
#                                  machine (machine.sh), unless its control link was only ever
#                                  opened over its multipath client, and a short command
#                                  (`microteams api`) run now goes over it too; prints the counts
#
# The stack must be up (stack.sh), as project e2e.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WANT="${1:-20}"
ip() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1" 2>/dev/null || true; }
MACHINE_IP="$(ip e2e-machine)"
LOG="$(docker logs e2e-nginx-1 2>/dev/null)"
LINES=' in=8[12]$'
CARRIED="$(grep "\"[A-Z]* /\(mt\|api\)/" <<<"$LOG" | grep -c "$LINES" || true)"
echo "$CARRIED requests reached nginx over the lines (in=81/82, from the multipath server)"
[ "$CARRIED" -ge "$WANT" ] || { echo "FAIL: fewer than $WANT: the client is not using the lines" >&2; exit 1; }
for socket in /mt/updates /mt/machine/screen/; do
  over="$(grep "\"GET $socket" <<<"$LOG" | grep -c "$LINES" || true)"
  # The journey's second viewer of a live screen is another client, outside the app, and says so.
  direct="$(grep "\"GET $socket" <<<"$LOG" | grep -v 'ua="e2e-outside-viewer"' | grep -vc "$LINES" || true)"
  echo "$socket: $over over the lines, $direct directly"
  [ "$over" -ge 1 ] && [ "$direct" = 0 ] || { echo "FAIL: $socket was not opened over the lines alone" >&2; exit 1; }
done

[ -n "$MACHINE_IP" ] || exit 0
over="$(grep "\"GET /mt/machine/link" <<<"$LOG" | grep -c "$LINES" || true)"
direct="$(grep "^$MACHINE_IP .*\"GET /mt/machine/link" <<<"$LOG" | grep -vc "$LINES" || true)"
echo "the machine's control link: $over over its multipath client, $direct directly"
[ "$over" -ge 1 ] && [ "$direct" = 0 ] || { echo "FAIL: the control link was not opened over the multipath client alone" >&2; exit 1; }
applets() { docker logs e2e-nginx-1 2>/dev/null | grep "\"GET /mt/agent/cli-applet" | grep -c "$LINES" || true; }
before="$(applets)"
said="$(bash "$HERE/machine.sh" api)"
after="$(applets)"
echo "a short command on the machine: $((after - before)) request(s) over the multipath client${said:+; it said: $said}"
[ "$after" -gt "$before" ] && ! grep -q "directly" <<<"$said" || { echo "FAIL: the short command did not go over the multipath client" >&2; exit 1; }
