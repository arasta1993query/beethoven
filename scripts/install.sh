#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Beethoven Local Installer ==="

for cmd in node npm git docker; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required tool '$cmd' not found in PATH."
    exit 1
  fi
done
docker compose version >/dev/null 2>&1 || { echo "ERROR: 'docker compose' not available."; exit 1; }

mkdir -p data/worktrees data/backups logs

if [ ! -f .env ]; then
  PG_PASS=$(openssl rand -hex 16)
  API_TOKEN=$(openssl rand -hex 24)
  DASH_PASS=$(openssl rand -hex 12)
  N8N_KEY=$(openssl rand -hex 20)
  N8N_PASS=$(openssl rand -hex 12)
  sed \
    -e "s|CHANGE_ME_STRONG_DB_PASSWORD|${PG_PASS}|g" \
    -e "s|CHANGE_ME_RANDOM_HEX_TOKEN|${API_TOKEN}|g" \
    -e "s|CHANGE_ME_STRONG_DASHBOARD_PASSWORD|${DASH_PASS}|g" \
    -e "s|CHANGE_ME_RANDOM_32_CHAR_ENCRYPTION_KEY|${N8N_KEY}|g" \
    -e "s|CHANGE_ME_STRONG_N8N_PASSWORD|${N8N_PASS}|g" \
    .env.example > .env
  chmod 600 .env
  echo "Created .env (chmod 600)."
else
  echo "Existing .env preserved."
fi

echo "Installing orchestrator dependencies and building..."
(cd orchestrator && npm install && npm run build)

echo "Installing dashboard dependencies and building..."
(cd dashboard && npm install && npm run build)

echo "Starting PostgreSQL to apply migrations..."
docker compose up -d postgres
for _ in $(seq 1 20); do
  if docker exec beethoven-postgres pg_isready -q 2>/dev/null; then
    break
  fi
  sleep 1
done

(cd orchestrator && npm run migrate)

echo ""
echo "Installation complete! Run ./scripts/start.sh to start Beethoven locally."
