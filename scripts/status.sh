#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ -f .env ]; then
  set -a
  source .env
  set +a
fi

PID_FILE="$ROOT_DIR/data/orchestrator.pid"
PORT="${ORCHESTRATOR_PORT:-4710}"

echo "=== Beethoven Local Status ==="
if systemctl --user is-active --quiet beethoven-orchestrator.service 2>/dev/null; then
  echo "Orchestrator : RUNNING (systemd --user, auto-start enabled: $(systemctl --user is-enabled beethoven-orchestrator.service 2>/dev/null || echo no))"
elif [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "Orchestrator : RUNNING (PID $PID)"
  else
    echo "Orchestrator : STOPPED (stale PID file)"
  fi
else
  echo "Orchestrator : STOPPED"
fi

echo "Database     : SQLite (${SQLITE_DB_PATH:-$ROOT_DIR/data/beethoven.db})"
echo ""
echo "Docker Infrastructure:"
docker compose ps

echo ""
if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  echo "Health Check : $(curl -sf "http://127.0.0.1:${PORT}/api/health")"
  echo "Dashboard    : http://localhost:${PORT}"
  if [ -n "${ORCHESTRATOR_API_TOKEN:-}" ]; then
    echo "Agents       :"
    curl -sf -H "Authorization: Bearer ${ORCHESTRATOR_API_TOKEN}" "http://127.0.0.1:${PORT}/api/system/agents" | \
      node -e "
        const d = JSON.parse(require('fs').readFileSync(0,'utf8'));
        console.log('  Claude Code :', d.claude.version, '| authenticated:', d.claude.authenticated);
        console.log('  Codex CLI   :', d.codex.version, '| authenticated:', d.codex.authenticated);
      "
  fi
else
  echo "Health Check : UNREACHABLE on http://127.0.0.1:${PORT}"
fi
