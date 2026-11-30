#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Beethoven Local Installer (SQLite + Port 4710) ==="

for cmd in node npm git docker; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required tool '$cmd' not found in PATH."
    exit 1
  fi
done
docker compose version >/dev/null 2>&1 || { echo "ERROR: 'docker compose' not available."; exit 1; }

mkdir -p data/worktrees data/backups logs

if [ ! -f .env ]; then
  API_TOKEN=$(openssl rand -hex 24)
  DASH_PASS=$(openssl rand -hex 12)
  N8N_KEY=$(openssl rand -hex 20)
  sed \
    -e "s|CHANGE_ME_RANDOM_HEX_TOKEN|${API_TOKEN}|g" \
    -e "s|CHANGE_ME_STRONG_DASHBOARD_PASSWORD|${DASH_PASS}|g" \
    -e "s|CHANGE_ME_RANDOM_32_CHAR_ENCRYPTION_KEY|${N8N_KEY}|g" \
    .env.example > .env
  chmod 600 .env
  echo "Created .env (chmod 600)."
else
  echo "Existing .env preserved."
fi

echo "Installing orchestrator dependencies and building..."
(cd orchestrator && npm install && npm run build && npm run migrate)

echo "Installing dashboard dependencies and building..."
(cd dashboard && npm install && npm run build)

echo ""
echo "Installation complete!"
echo "  Run ./scripts/start.sh            to start manually"
echo "  Run ./scripts/enable-autostart.sh to enable automatic start on Ubuntu login"
