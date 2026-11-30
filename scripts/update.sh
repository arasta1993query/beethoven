#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

WAS_RUNNING=false
if [ -f "$ROOT_DIR/data/orchestrator.pid" ] && kill -0 "$(cat "$ROOT_DIR/data/orchestrator.pid")" 2>/dev/null; then
  WAS_RUNNING=true
fi

echo "Rebuilding orchestrator and dashboard..."
(cd orchestrator && npm install && npm run build)
(cd dashboard && npm install && npm run build)

if [ "$WAS_RUNNING" = "true" ]; then
  echo "Restarting Beethoven..."
  ./scripts/restart.sh
else
  echo "Update complete. Run ./scripts/start.sh to start."
fi
