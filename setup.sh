#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Beethoven One-Command Setup (Ubuntu/Linux & macOS)
# - Checks/installs Node.js >= 24, Claude Code CLI, and OpenAI Codex CLI
# - Guides interactive login for Claude and Codex if not already authenticated
# - Generates secure .env (with dynamic $HOME and CLI paths)
# - Installs dependencies, builds orchestrator + dashboard, runs SQLite migrations
# - Configures native background service (systemd on Linux, LaunchAgent on macOS)
# =============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

BOLD="\033[1m"
GREEN="\033[0;32m"
YELLOW="\033[0;33m"
RED="\033[0;31m"
CYAN="\033[0;36m"
RESET="\033[0m"

info()  { echo -e "${CYAN}[beethoven]${RESET} $*"; }
ok()    { echo -e "${GREEN}[ok]${RESET} $*"; }
warn()  { echo -e "${YELLOW}[warn]${RESET} $*"; }
err()   { echo -e "${RED}[error]${RESET} $*" >&2; }

OS_RAW="$(uname -s)"
case "$OS_RAW" in
  Linux*)  PLATFORM="linux" ;;
  Darwin*) PLATFORM="macos" ;;
  *)
    err "Unsupported OS: $OS_RAW. Beethoven supports Linux and macOS."
    exit 1
    ;;
esac

# Ensure common user bin directories are in PATH (Linux & macOS Homebrew/Claude/npm)
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin:$PATH"

echo -e "${BOLD}=== Beethoven Setup (${PLATFORM} / $(uname -m)) ===${RESET}"
echo ""

# -----------------------------------------------------------------------------
# 1. Check basic prerequisites (git, curl, openssl)
# -----------------------------------------------------------------------------
for tool in git curl openssl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    err "Required tool '$tool' not found."
    if [ "$PLATFORM" = "macos" ]; then
      echo "  Install with: xcode-select --install   (or brew install $tool)"
    else
      echo "  Install with: sudo apt-get update && sudo apt-get install -y $tool"
    fi
    exit 1
  fi
done
ok "Core tools found (git, curl, openssl)"

# -----------------------------------------------------------------------------
# 2. Check / Install Node.js >= 24 (required for built-in node:sqlite)
# -----------------------------------------------------------------------------
node_major() {
  if command -v node >/dev/null 2>&1; then
    node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0
  else
    echo 0
  fi
}

NODE_MAJOR="$(node_major)"
if [ "$NODE_MAJOR" -lt 24 ]; then
  warn "Node.js >= 24 is required (found v${NODE_MAJOR}). Attempting to install Node.js 24..."
  if [ "$PLATFORM" = "macos" ]; then
    if command -v brew >/dev/null 2>&1; then
      brew install node@24 || brew install node
      export PATH="$(brew --prefix node@24 2>/dev/null || brew --prefix)/bin:$PATH"
    else
      err "Homebrew not found. Install Homebrew (https://brew.sh) or Node.js 24 (https://nodejs.org) and re-run ./setup.sh"
      exit 1
    fi
  else
    if command -v apt-get >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1; then
      info "Installing Node.js 24 via NodeSource..."
      curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
      sudo apt-get install -y nodejs
    else
      err "Please install Node.js >= 24 (e.g. via nvm: nvm install 24) and re-run ./setup.sh"
      exit 1
    fi
  fi
  NODE_MAJOR="$(node_major)"
  if [ "$NODE_MAJOR" -lt 24 ]; then
    err "Node.js >= 24 still not active in PATH (found v${NODE_MAJOR})."
    exit 1
  fi
fi
NODE_BIN="$(command -v node)"
ok "Node.js $(node --version) (${NODE_BIN})"

# -----------------------------------------------------------------------------
# 3. Check / Install Official Claude Code CLI
# -----------------------------------------------------------------------------
if ! command -v claude >/dev/null 2>&1; then
  info "Claude Code CLI not found. Installing official Claude Code CLI..."
  if curl -fsSL https://claude.ai/install.sh | bash; then
    export PATH="$HOME/.local/bin:$PATH"
  else
    warn "Official install script failed; falling back to npm install -g @anthropic-ai/claude-code"
    npm install -g @anthropic-ai/claude-code
  fi
fi

if ! command -v claude >/dev/null 2>&1; then
  err "Claude Code CLI installation failed. Please install it manually and re-run ./setup.sh"
  exit 1
fi
CLAUDE_BIN="$(command -v claude)"
ok "Claude Code CLI: $(claude --version 2>/dev/null | head -n1 || echo installed) (${CLAUDE_BIN})"

# -----------------------------------------------------------------------------
# 4. Check / Install Official OpenAI Codex CLI
# -----------------------------------------------------------------------------
if ! command -v codex >/dev/null 2>&1; then
  info "OpenAI Codex CLI not found. Installing @openai/codex..."
  if [ "$PLATFORM" = "macos" ] && command -v brew >/dev/null 2>&1; then
    npm install -g @openai/codex || brew install --cask codex
  else
    if ! npm install -g @openai/codex; then
      if command -v sudo >/dev/null 2>&1; then
        sudo npm install -g @openai/codex
      else
        err "Failed to install @openai/codex globally."
        exit 1
      fi
    fi
  fi
fi

if ! command -v codex >/dev/null 2>&1; then
  err "OpenAI Codex CLI installation failed. Please run: npm install -g @openai/codex"
  exit 1
fi
CODEX_BIN="$(command -v codex)"
ok "OpenAI Codex CLI: $(codex --version 2>/dev/null | head -n1 || echo installed) (${CODEX_BIN})"

# -----------------------------------------------------------------------------
# 5. Interactive Authentication Check (Claude & Codex)
# -----------------------------------------------------------------------------
echo ""
info "Checking Claude Code authentication..."
CLAUDE_LOGGED_IN=false
if claude auth status --json 2>/dev/null | grep -q '"loggedIn":[[:space:]]*true'; then
  CLAUDE_LOGGED_IN=true
fi

if [ "$CLAUDE_LOGGED_IN" = "true" ]; then
  ok "Claude Code is already signed in."
else
  warn "Claude Code is NOT signed in yet."
  if [ -t 0 ]; then
    read -r -p "Sign in to Claude Code now? [Y/n]: " ans
    if [[ ! "${ans:-Y}" =~ ^[Nn]$ ]]; then
      claude auth login || warn "Claude login did not complete — you can run 'claude auth login' anytime later."
    fi
  else
    warn "Non-interactive shell detected. Run 'claude auth login' manually."
  fi
fi

info "Checking OpenAI Codex authentication..."
CODEX_LOGGED_IN=false
if codex login status 2>&1 | grep -qi "logged in"; then
  CODEX_LOGGED_IN=true
fi

if [ "$CODEX_LOGGED_IN" = "true" ]; then
  ok "OpenAI Codex is already signed in."
else
  warn "OpenAI Codex is NOT signed in yet."
  if [ -t 0 ]; then
    read -r -p "Sign in to OpenAI Codex now? [Y/n]: " ans
    if [[ ! "${ans:-Y}" =~ ^[Nn]$ ]]; then
      if [ -n "${SSH_CONNECTION:-}" ] && [ "$PLATFORM" = "linux" ]; then
        codex login --device-auth || codex login || warn "Codex login did not complete — run 'codex login' later."
      else
        codex login || warn "Codex login did not complete — run 'codex login' later."
      fi
    fi
  else
    warn "Non-interactive shell detected. Run 'codex login' manually."
  fi
fi

# -----------------------------------------------------------------------------
# 6. Create .env (preserving existing .env if present)
# -----------------------------------------------------------------------------
echo ""
mkdir -p "$ROOT_DIR/data/worktrees" "$ROOT_DIR/data/backups" "$ROOT_DIR/data/tmp" "$ROOT_DIR/logs"

CREATED_NEW_ENV=false
GENERATED_PASS=""
if [ ! -f "$ROOT_DIR/.env" ]; then
  API_TOKEN="$(openssl rand -hex 24)"
  if [ -t 0 ]; then
    read -r -p "Choose Dashboard password (press Enter to auto-generate): " CUSTOM_PASS
  else
    CUSTOM_PASS=""
  fi
  if [ -n "${CUSTOM_PASS:-}" ]; then
    GENERATED_PASS="$CUSTOM_PASS"
  else
    GENERATED_PASS="$(openssl rand -hex 10)"
  fi

  cat > "$ROOT_DIR/.env" <<EOF
# Beethoven Local Configuration (auto-generated by setup.sh)
ORCHESTRATOR_PORT=4710
ORCHESTRATOR_HOST=127.0.0.1
ORCHESTRATOR_API_TOKEN=${API_TOKEN}

DASHBOARD_ADMIN_USER=admin
DASHBOARD_ADMIN_PASSWORD=${GENERATED_PASS}

SQLITE_DB_PATH=${ROOT_DIR}/data/beethoven.db
WORKTREE_BASE_DIR=${ROOT_DIR}/data/worktrees
LOG_DIR=${ROOT_DIR}/logs
ALLOWED_REPO_ROOTS=${HOME}:/tmp/beethoven-tests

CLAUDE_CLI_PATH=${CLAUDE_BIN}
CODEX_CLI_PATH=${CODEX_BIN}

USE_ANTHROPIC_API_KEY=false
USE_OPENAI_API_KEY=false

MAX_CONCURRENT_CLAUDE_EXECUTIONS=1
AGENT_TIMEOUT_MS=900000
VERIFICATION_TIMEOUT_MS=300000

# Optional native Telegram notifications (Node.js direct)
TELEGRAM_ENABLED=false
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
EOF
  chmod 600 "$ROOT_DIR/.env"
  CREATED_NEW_ENV=true
  ok "Created .env (chmod 600)"
else
  ok "Existing .env preserved."
fi

# -----------------------------------------------------------------------------
# 7. Install Dependencies, Build Orchestrator + Dashboard, Run SQLite Migrations
# -----------------------------------------------------------------------------
echo ""
info "Installing & building orchestrator..."
(cd "$ROOT_DIR/orchestrator" && npm install && npm run build && npm run migrate)
ok "Orchestrator built & SQLite database migrated."

info "Installing & building dashboard..."
(cd "$ROOT_DIR/dashboard" && npm install && npm run build)
ok "Dashboard built."

# Install global `beethoven` CLI wrapper in ~/.local/bin/beethoven
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/beethoven" <<EOF
#!/usr/bin/env bash
set -euo pipefail
BEETHOVEN_HOME="${ROOT_DIR}"
CMD="\${1:-status}"
shift || true
case "\$CMD" in
  start)    exec "\$BEETHOVEN_HOME/scripts/start.sh" "\$@" ;;
  stop)     exec "\$BEETHOVEN_HOME/scripts/stop.sh" "\$@" ;;
  restart)  exec "\$BEETHOVEN_HOME/scripts/restart.sh" "\$@" ;;
  status)   exec "\$BEETHOVEN_HOME/scripts/status.sh" "\$@" ;;
  logs)     exec "\$BEETHOVEN_HOME/scripts/logs.sh" "\$@" ;;
  update)   exec "\$BEETHOVEN_HOME/scripts/update.sh" "\$@" ;;
  setup)    exec "\$BEETHOVEN_HOME/setup.sh" "\$@" ;;
  *)
    echo "Usage: beethoven {start|stop|restart|status|logs|update|setup}"
    exit 1
    ;;
esac
EOF
chmod +x "$HOME/.local/bin/beethoven"
ok "Installed global CLI command: beethoven (start|stop|restart|status|logs|update)"

# -----------------------------------------------------------------------------
# 8. Configure Native Auto-Start Service (Linux systemd / macOS launchd)
# -----------------------------------------------------------------------------
echo ""
FULL_PATH="$PATH"
# Append common SDK locations if present so Flutter, Dart, .NET, Java, Android SDK work inside service
for extra in \
  "$HOME/development/flutter/bin" \
  "$HOME/flutter/bin" \
  "$HOME/.pub-cache/bin" \
  "$HOME/.local/bin" \
  "$HOME/.dotnet" \
  "$HOME/.dotnet/tools" \
  "/opt/android-studio/jbr/bin" \
  "$HOME/Android/Sdk/platform-tools" \
  "$HOME/Android/Sdk/cmdline-tools/latest/bin" \
  "$HOME/Library/Android/sdk/platform-tools" \
  "$HOME/Library/Android/sdk/cmdline-tools/latest/bin" \
  "$HOME/.bun/bin" \
  "/opt/homebrew/bin" \
  "/usr/local/bin"; do
  if [ -d "$extra" ] && [[ ":$FULL_PATH:" != *":$extra:"* ]]; then
    FULL_PATH="$extra:$FULL_PATH"
  fi
done

if [ "$PLATFORM" = "linux" ] && command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  info "Installing systemd --user service for automatic startup..."
  mkdir -p "$HOME/.config/systemd/user"
  SERVICE_FILE="$HOME/.config/systemd/user/beethoven-orchestrator.service"
  cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Beethoven AI Software Development Orchestrator
After=network.target

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}/orchestrator
Environment=PATH=${FULL_PATH}
EnvironmentFile=${ROOT_DIR}/.env
ExecStart=${NODE_BIN} ${ROOT_DIR}/orchestrator/dist/index.js
Restart=always
RestartSec=5
StandardOutput=append:${ROOT_DIR}/logs/orchestrator.log
StandardError=append:${ROOT_DIR}/logs/orchestrator.err.log

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now beethoven-orchestrator.service
  systemctl --user restart beethoven-orchestrator.service
  ok "systemd --user service enabled and started."

elif [ "$PLATFORM" = "macos" ]; then
  info "Installing macOS LaunchAgent for automatic startup..."
  mkdir -p "$HOME/Library/LaunchAgents"
  PLIST_FILE="$HOME/Library/LaunchAgents/com.beethoven.orchestrator.plist"
  launchctl unload "$PLIST_FILE" 2>/dev/null || true
  cat > "$PLIST_FILE" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.beethoven.orchestrator</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${ROOT_DIR}/orchestrator/dist/index.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ROOT_DIR}/orchestrator</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${FULL_PATH}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${ROOT_DIR}/logs/orchestrator.log</string>
  <key>StandardErrorPath</key>
  <string>${ROOT_DIR}/logs/orchestrator.err.log</string>
</dict>
</plist>
EOF
  launchctl load -w "$PLIST_FILE"
  ok "macOS LaunchAgent installed and started."

else
  info "Starting Beethoven via ./scripts/start.sh..."
  "$ROOT_DIR/scripts/start.sh"
fi

# -----------------------------------------------------------------------------
# 9. Health Check & Summary
# -----------------------------------------------------------------------------
set -a
source "$ROOT_DIR/.env"
set +a
PORT="${ORCHESTRATOR_PORT:-4710}"

HEALTHY=false
for _ in $(seq 1 25); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    HEALTHY=true
    break
  fi
  sleep 0.4
done

echo ""
if [ "$HEALTHY" = "true" ]; then
  echo -e "${GREEN}${BOLD}=== Beethoven is UP and READY! ===${RESET}"
else
  warn "Service started but health check did not respond yet. Check logs in ${ROOT_DIR}/logs/orchestrator.err.log"
fi

echo "  Dashboard URL : http://localhost:${PORT}"
echo "  Username      : ${DASHBOARD_ADMIN_USER:-admin}"
if [ "$CREATED_NEW_ENV" = "true" ]; then
  echo "  Password      : ${GENERATED_PASS}"
  echo "  (Saved in ${ROOT_DIR}/.env — keep this file private!)"
else
  echo "  Password      : (stored in ${ROOT_DIR}/.env)"
fi
echo ""
echo "Useful commands (from anywhere):"
echo "  beethoven status   - Check status"
echo "  beethoven logs     - Tail live logs"
echo "  beethoven restart  - Restart Beethoven"
echo "  beethoven stop     - Stop Beethoven"
echo "  beethoven update   - Pull latest & rebuild"
