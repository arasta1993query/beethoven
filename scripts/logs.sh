#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tail -n 100 -f "$ROOT_DIR/logs/orchestrator.log" "$ROOT_DIR/logs/orchestrator.err.log"
