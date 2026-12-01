#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Beethoven Clean Uninstall ==="
"$ROOT_DIR/scripts/stop.sh" || true

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now beethoven-orchestrator.service 2>/dev/null || true
  rm -f "$HOME/.config/systemd/user/beethoven-orchestrator.service"
  systemctl --user daemon-reload 2>/dev/null || true
fi

if [ "$(uname -s)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist"
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
fi

rm -f "$HOME/.local/bin/beethoven"
rm -rf "$ROOT_DIR/data" "$ROOT_DIR/logs" "$ROOT_DIR/orchestrator/node_modules" "$ROOT_DIR/dashboard/node_modules"
echo "Beethoven uninstalled cleanly. Your Git repositories and Claude/Codex CLIs were NOT touched."
