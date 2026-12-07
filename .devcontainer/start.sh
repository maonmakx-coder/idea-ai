#!/usr/bin/env bash
# Runs every time the codespace starts: serves the API and the web app together on one port.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${PORT:-8787}"
SECRET_FILE="$HOME/.idea-ai-session-secret"
[ -s "$SECRET_FILE" ] || head -c 48 /dev/urandom | base64 | tr -d '\n/+=' > "$SECRET_FILE"
export SESSION_SECRET="$(cat "$SECRET_FILE")"
export NODE_ENV=production PORT DATA_DIR="${DATA_DIR:-$HOME/idea-ai-data}"
if [ -n "${CODESPACE_NAME:-}" ]; then
  export APP_URL="https://${CODESPACE_NAME}-${PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  export PUBLIC_SITE_BASE_URL="$APP_URL"
fi
mkdir -p "$DATA_DIR"
pkill -f "node dist/index.js" 2>/dev/null || true
cd server
nohup node dist/index.js > "$HOME/idea-ai.log" 2>&1 &
for _ in $(seq 1 30); do
  if curl -fs "http://127.0.0.1:${PORT}/api/health" > /dev/null; then echo "IDEA AI is running: ${APP_URL:-http://localhost:$PORT}"; exit 0; fi
  sleep 1
done
echo "IDEA AI did not start. See $HOME/idea-ai.log"; tail -20 "$HOME/idea-ai.log"; exit 1
