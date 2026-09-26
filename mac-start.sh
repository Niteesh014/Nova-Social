#!/bin/bash
# Starts Nova locally and opens a free public link to it via Cloudflare Tunnel,
# so anyone can reach it from anywhere while this is running -- no hosting
# needed. Just double-click this file (or run `./mac-start.sh` in Terminal)
# whenever you want the site up. Press Ctrl+C in this window to shut
# everything down.
#
# One-time setup before the first run:
#   1. Install Node.js:      brew install node
#   2. Install the tunnel:   brew install cloudflared
#   3. In this folder, run:  npm install
#   4. Copy .env.example to .env and set a real JWT_SECRET (see README below)
#   5. Make this script runnable: chmod +x mac-start.sh

set -e
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "No .env file found. Copy .env.example to .env and set a real JWT_SECRET first."
  echo "  cp .env.example .env"
  echo "  echo \"JWT_SECRET=\$(openssl rand -hex 32)\" >> .env   # or edit it by hand"
  exit 1
fi

echo "Starting Nova server..."
node src/server.js &
SERVER_PID=$!

# Make sure the server (and the tunnel, once it starts) both get shut down
# together when you press Ctrl+C, instead of the server quietly staying alive
# in the background after this window closes.
cleanup() {
  echo ""
  echo "Shutting down..."
  kill $SERVER_PID 2>/dev/null
  exit 0
}
trap cleanup INT TERM

sleep 2

echo ""
echo "Opening a public link (a new one is generated every time you run this) ..."
echo ""
cloudflared tunnel --url http://localhost:3000

# If cloudflared exits on its own, stop the server too instead of leaving it running.
cleanup
