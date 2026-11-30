#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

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
      echo "Orchestrator still stopping; sending SIGKILL to PID $PID..."
      kill -KILL "$PID" 2>/dev/null || true
    fi
    echo "Orchestrator stopped (unrelated Claude/Codex sessions untouched)."
  else
    echo "Stale PID file removed."
  fi
  rm -f "$PID_FILE"
else
  echo "Beethoven Orchestrator is not running."
fi

echo "Stopping Beethoven Docker services (PostgreSQL + n8n)..."
docker compose stop postgres n8n
echo "All Beethoven services stopped cleanly."
