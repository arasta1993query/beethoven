#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f .env ]; then
  echo "ERROR: .env not found. Run ./setup.sh first."
  exit 1
fi

NODE_BIN="$(command -v node)"
mkdir -p "$HOME/.config/systemd/user"
sed \
  -e "s|__ROOT_DIR__|${ROOT_DIR}|g" \
  -e "s|__NODE_BIN__|${NODE_BIN}|g" \
  -e "s|__PATH__|${PATH}|g" \
  "$ROOT_DIR/scripts/beethoven-orchestrator.service" \
  > "$HOME/.config/systemd/user/beethoven-orchestrator.service"

systemctl --user daemon-reload
systemctl --user enable --now beethoven-orchestrator.service
systemctl --user status beethoven-orchestrator.service --no-pager | head -n 12
