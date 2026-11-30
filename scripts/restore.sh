#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <path-to-beethoven-backup.sql.gz>"
  exit 1
fi

BACKUP_FILE="$1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$ROOT_DIR/.env"

echo "Restoring $BACKUP_FILE into database ${POSTGRES_DB:-beethoven}..."
gunzip -c "$BACKUP_FILE" | docker exec -i beethoven-postgres psql -U "${POSTGRES_USER:-beethoven}" -d "${POSTGRES_DB:-beethoven}"
echo "Restore complete."
