#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${1:-$ROOT_DIR/data/backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"
[ -f "$ROOT_DIR/.env" ] && source "$ROOT_DIR/.env"

DB_PATH="${SQLITE_DB_PATH:-$ROOT_DIR/data/beethoven.db}"
OUT_FILE="$BACKUP_DIR/beethoven-${TIMESTAMP}.db.gz"

if [ ! -f "$DB_PATH" ]; then
  echo "ERROR: SQLite database not found at $DB_PATH"
  exit 1
fi

# Safe SQLite online backup via Node's built-in node:sqlite VACUUM INTO
TMP_COPY="$BACKUP_DIR/.beethoven-${TIMESTAMP}.db"
node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(process.argv[1]);
  db.prepare('VACUUM INTO ?').run(process.argv[2]);
  db.close();
" "$DB_PATH" "$TMP_COPY"
gzip -c "$TMP_COPY" > "$OUT_FILE"
rm -f "$TMP_COPY"

# Keep latest 14 backups
ls -tp "$BACKUP_DIR"/beethoven-*.db.gz 2>/dev/null | tail -n +15 | xargs -r rm -f

echo "SQLite backup created: $OUT_FILE"
