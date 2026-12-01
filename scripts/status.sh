#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ -f .env ]; then
  set -a
  source .env
  set +a
fi

PORT="${ORCHESTRATOR_PORT:-4710}"

echo "=== Beethoven Status ==="
if command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet beethoven-orchestrator.service 2>/dev/null; then
  echo "Service : active (systemd --user)"
elif [ "$(uname -s)" = "Darwin" ] && launchctl list com.beethoven.orchestrator >/dev/null 2>&1; then
  echo "Service : active (macOS LaunchAgent)"
elif [ -f "$ROOT_DIR/data/orchestrator.pid" ] && kill -0 "$(cat "$ROOT_DIR/data/orchestrator.pid" 2>/dev/null)" 2>/dev/null; then
  echo "Service : active (PID $(cat "$ROOT_DIR/data/orchestrator.pid"))"
else
  echo "Service : stopped"
fi

echo ""
echo "Health (http://127.0.0.1:${PORT}/api/health):"
curl -sS "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || echo "Unreachable"
echo ""
