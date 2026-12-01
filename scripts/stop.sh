#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet beethoven-orchestrator.service 2>/dev/null; then
  echo "Stopping Beethoven systemd --user service..."
  systemctl --user stop beethoven-orchestrator.service
fi
if [ "$(uname -s)" = "Darwin" ] && [ -f "$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist" ]; then
  echo "Stopping Beethoven macOS LaunchAgent..."
  launchctl unload "$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist" 2>/dev/null || true
fi

PID_FILE="$ROOT_DIR/data/orchestrator.pid"
if [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "Stopping Beethoven Orchestrator (PID $PID) gracefully..."
    kill -TERM "$PID"
    for _ in $(seq 1 20); do
      if ! kill -0 "$PID" 2>/dev/null; then
        break
      fi
      sleep 0.5
    done
    if kill -0 "$PID" 2>/dev/null; then
      kill -KILL "$PID" 2>/dev/null || true
    fi
    echo "Orchestrator stopped (unrelated Claude/Codex sessions untouched)."
  fi
  rm -f "$PID_FILE"
fi

echo "Stopping Beethoven n8n container..."
docker compose stop n8n 2>/dev/null || true
echo "All Beethoven services stopped cleanly."
