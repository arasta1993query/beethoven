#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Beethoven One-Line Installer (Linux & macOS)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/arasta1993query/beethoven/main/install.sh | bash
# =============================================================================

REPO_URL="${BEETHOVEN_REPO_URL:-https://github.com/arasta1993query/beethoven.git}"
INSTALL_DIR="${BEETHOVEN_INSTALL_DIR:-$HOME/.beethoven}"

if ! command -v git >/dev/null 2>&1; then
  echo "ERROR: git is required. Please install git first." >&2
  exit 1
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "[beethoven] Updating existing installation in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  echo "[beethoven] Cloning Beethoven into $INSTALL_DIR..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

chmod +x "$INSTALL_DIR/setup.sh"
exec "$INSTALL_DIR/setup.sh" "$@"
