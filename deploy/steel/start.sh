#!/bin/sh
# Starts the virtual display, Steel (private, 127.0.0.1:3000) and the key gate (public, $PORT).
# If Steel or the gate stops, the container exits, so the host restarts it.
set -e
: "${STEEL_GATE_KEY:?Set STEEL_GATE_KEY (24+ random characters)}"
export STEEL_GATE_PORT="${PORT:-8080}"

rm -f /tmp/.X10-lock
Xvfb :10 -screen 0 1920x1080x24 -nolisten tcp >/dev/null 2>&1 &

cd /app/api
HOST=127.0.0.1 PORT=3000 node ./build/index.js &
steel=$!

node /gate/steel-gate.mjs &
gate=$!

# Exit as soon as either one exits.
while kill -0 "$steel" 2>/dev/null && kill -0 "$gate" 2>/dev/null; do sleep 5; done
echo "steel or gate stopped; exiting so the host restarts the container" >&2
exit 1
