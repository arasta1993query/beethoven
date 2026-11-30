#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

AUTO_CONFIRM=false
if [ "${1:-}" = "--yes" ] || [ "${1:-}" = "-y" ]; then
  AUTO_CONFIRM=true
fi

echo "=== Beethoven Complete Local Uninstall ==="
echo "This will:"
echo "  1. Stop and disable systemd --user service (beethoven-orchestrator.service) and delete its unit file"
echo "  2. Stop Beethoven Orchestrator PID (unrelated Claude/Codex terminals are NOT touched)"
echo "  3. Remove Beethoven Docker container (beethoven-n8n), its volume, and network (other containers are NOT touched)"
echo "  4. Delete Beethoven SQLite database, worktrees, backups, logs, .env, build outputs, and node_modules"
echo ""
echo "Your source repositories outside Beethoven and your ~/.claude / ~/.codex accounts will NOT be touched."
echo ""

if [ "$AUTO_CONFIRM" != "true" ]; then
  read -r -p "Are you sure you want to uninstall Beethoven? [y/N] " reply
  if [[ ! "$reply" =~ ^[Yy]$ ]]; then
    echo "Uninstall cancelled."
    exit 0
  fi
fi

# 1. Disable & remove systemd user unit
if systemctl --user list-unit-files beethoven-orchestrator.service >/dev/null 2>&1; then
  systemctl --user disable --now beethoven-orchestrator.service 2>/dev/null || true
fi
rm -f "$HOME/.config/systemd/user/beethoven-orchestrator.service"
systemctl --user daemon-reload 2>/dev/null || true

# 2. Stop manual Beethoven PID if running
if [ -f "$ROOT_DIR/data/orchestrator.pid" ]; then
  PID=$(cat "$ROOT_DIR/data/orchestrator.pid" 2>/dev/null || true)
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID" 2>/dev/null || true
    sleep 1
    kill -KILL "$PID" 2>/dev/null || true
  fi
  rm -f "$ROOT_DIR/data/orchestrator.pid"
fi

# 3. Remove Beethoven Docker container, volume, and network
docker compose down -v --remove-orphans 2>/dev/null || true

# 4. Remove local runtime data, SQLite DB, logs, .env, build outputs, and dependencies
rm -rf \
  "$ROOT_DIR/data" \
  "$ROOT_DIR/logs" \
  "$ROOT_DIR/.env" \
  "$ROOT_DIR/orchestrator/node_modules" \
  "$ROOT_DIR/orchestrator/dist" \
  "$ROOT_DIR/dashboard/node_modules" \
  "$ROOT_DIR/dashboard/dist"

echo ""
echo "Beethoven has been completely uninstalled from your system."
echo "(The source code folder $ROOT_DIR remains if you want to delete it manually or re-install later.)"
