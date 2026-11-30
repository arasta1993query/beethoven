#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <path-to-beethoven-backup.db.gz>"
  exit 1
fi

BACKUP_FILE="$1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
[ -f "$ROOT_DIR/.env" ] && source "$ROOT_DIR/.env"

DB_PATH="${SQLITE_DB_PATH:-$ROOT_DIR/data/beethoven.db}"

"$SCRIPT_DIR/stop.sh" || true
rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
gunzip -c "$BACKUP_FILE" > "$DB_PATH"
echo "Restored SQLite database to $DB_PATH."
