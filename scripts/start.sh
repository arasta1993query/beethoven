#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f .env ]; then
  echo "ERROR: .env not found. Run ./scripts/install.sh first."
  exit 1
fi

set -a
source .env
set +a

PID_FILE="$ROOT_DIR/data/orchestrator.pid"
mkdir -p "$ROOT_DIR/data/worktrees" "$ROOT_DIR/logs"

# If systemd --user service is active, report it
if systemctl --user is-active --quiet beethoven-orchestrator.service 2>/dev/null; then
  echo "Beethoven Orchestrator is already running via systemd --user."
  echo "Dashboard: http://localhost:${ORCHESTRATOR_PORT:-4710}"
  exit 0
fi

# Prevent duplicate manual instances
if [ -f "$PID_FILE" ]; then
  EXISTING_PID=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$EXISTING_PID" ] && kill -0 "$EXISTING_PID" 2>/dev/null; then
    echo "Beethoven Orchestrator is already running (PID $EXISTING_PID)."
    echo "Dashboard: http://localhost:${ORCHESTRATOR_PORT:-4710}"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

# Detect port conflict and pick next free port if preferred port is occupied
PORT="${ORCHESTRATOR_PORT:-4710}"
if ss -tln "( sport = :$PORT )" 2>/dev/null | grep -q ":$PORT"; then
  echo "WARNING: Preferred port $PORT is already in use; searching for an available port..."
  for candidate in 4711 4712 4713 10100 10101; do
    if ! ss -tln "( sport = :$candidate )" 2>/dev/null | grep -q ":$candidate"; then
      PORT="$candidate"
      echo "Using fallback port $PORT."
      break
    fi
  done
fi

echo "Starting local n8n (SQLite)..."
ORCHESTRATOR_PORT="$PORT" docker compose up -d n8n

echo "Ensuring SQLite migrations are up to date..."
(cd "$ROOT_DIR/orchestrator" && npm run migrate >/dev/null)

echo "Starting Beethoven Orchestrator & Dashboard on http://127.0.0.1:${PORT} ..."
setsid -f env ORCHESTRATOR_PORT="$PORT" ORCHESTRATOR_HOST="127.0.0.1" \
  node "$ROOT_DIR/orchestrator/dist/index.js" \
  </dev/null >> "$ROOT_DIR/logs/orchestrator.log" 2>> "$ROOT_DIR/logs/orchestrator.err.log"

STARTED=false
for _ in $(seq 1 25); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    STARTED=true
    break
  fi
  sleep 0.4
done

if [ "$STARTED" != "true" ]; then
  echo "ERROR: Orchestrator failed to become healthy. Recent logs:"
  tail -n 30 "$ROOT_DIR/logs/orchestrator.err.log" "$ROOT_DIR/logs/orchestrator.log" || true
  exit 1
fi

NEW_PID=$(cat "$PID_FILE" 2>/dev/null || echo "unknown")
echo ""
echo "Beethoven is running locally!"
echo "  Orchestrator PID : $NEW_PID"
echo "  Dashboard URL    : http://localhost:${PORT}"
echo "  n8n URL          : http://localhost:${N8N_HOST_PORT:-5678}"
echo "  SQLite Database  : ${SQLITE_DB_PATH:-$ROOT_DIR/data/beethoven.db}"
echo ""
echo "Agent diagnostics:"
curl -sf -H "Authorization: Bearer ${ORCHESTRATOR_API_TOKEN}" "http://127.0.0.1:${PORT}/api/system/agents" | \
  node -e "
    const d = JSON.parse(require('fs').readFileSync(0,'utf8'));
    console.log('  Claude Code :', d.claude.version, '| authenticated:', d.claude.authenticated, '|', d.claude.details);
    console.log('  Codex CLI   :', d.codex.version, '| authenticated:', d.codex.authenticated, '|', d.codex.details);
  "
