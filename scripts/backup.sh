#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${1:-$ROOT_DIR/data/backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"
source "$ROOT_DIR/.env"

OUT_FILE="$BACKUP_DIR/beethoven-${TIMESTAMP}.sql.gz"
docker exec beethoven-postgres pg_dump -U "${POSTGRES_USER:-beethoven}" -d "${POSTGRES_DB:-beethoven}" | gzip > "$OUT_FILE"

N8N_FILE="$BACKUP_DIR/n8n-${TIMESTAMP}.sql.gz"
docker exec beethoven-postgres pg_dump -U "${POSTGRES_USER:-beethoven}" -d n8n | gzip > "$N8N_FILE"

# Keep latest 14 backups
ls -tp "$BACKUP_DIR"/beethoven-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm -f
ls -tp "$BACKUP_DIR"/n8n-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm -f

echo "Backup created:"
echo "  $OUT_FILE"
echo "  $N8N_FILE"
