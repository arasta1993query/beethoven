#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if command -v systemctl >/dev/null 2>&1 && systemctl --user list-unit-files beethoven-orchestrator.service >/dev/null 2>&1; then
  systemctl --user restart beethoven-orchestrator.service
  exit 0
fi
if [ "$(uname -s)" = "Darwin" ] && [ -f "$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist" ]; then
  launchctl unload "$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist" 2>/dev/null || true
  launchctl load -w "$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist"
  exit 0
fi
"$SCRIPT_DIR/stop.sh"
"$SCRIPT_DIR/start.sh"
