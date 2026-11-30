#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-orchestrator}"

case "$TARGET" in
  orchestrator)
    tail -n 100 -f "$ROOT_DIR/logs/orchestrator.log" "$ROOT_DIR/logs/orchestrator.err.log"
    ;;
  n8n|postgres)
    (cd "$ROOT_DIR" && docker compose logs -f --tail 100 "$TARGET")
    ;;
  all)
    (cd "$ROOT_DIR" && docker compose logs --tail 50)
    tail -n 50 "$ROOT_DIR/logs/orchestrator.log" "$ROOT_DIR/logs/orchestrator.err.log"
    ;;
  *)
    echo "Usage: $0 [orchestrator|n8n|postgres|all]"
    exit 1
    ;;
esac
