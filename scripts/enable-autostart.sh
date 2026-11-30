#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Enabling Beethoven Auto-Start on Ubuntu Login ==="

if [ ! -f .env ]; then
  echo "ERROR: .env not found. Run ./scripts/install.sh first."
  exit 1
fi

# Stop any manual background instance first to avoid duplicate PID lock
if [ -f "$ROOT_DIR/data/orchestrator.pid" ]; then
  OLD_PID=$(cat "$ROOT_DIR/data/orchestrator.pid" 2>/dev/null || true)
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill -TERM "$OLD_PID" || true
    sleep 1
  fi
  rm -f "$ROOT_DIR/data/orchestrator.pid"
fi

# Start n8n container with restart: unless-stopped
docker compose up -d n8n

mkdir -p "$HOME/.config/systemd/user"
cp "$ROOT_DIR/scripts/beethoven-orchestrator.service" "$HOME/.config/systemd/user/beethoven-orchestrator.service"
systemctl --user daemon-reload
systemctl --user enable --now beethoven-orchestrator.service

sleep 2
systemctl --user status beethoven-orchestrator.service --no-pager | head -n 15
echo ""
echo "Auto-start enabled! Beethoven will now start automatically whenever Ubuntu boots/logs in."
echo "To remove auto-start and all runtime artifacts later, run: ./scripts/uninstall.sh"
