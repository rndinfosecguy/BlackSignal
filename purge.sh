#!/usr/bin/env bash
#
# Offline purge for large databases.
#
# Dropping the tables inside SQLite is proportional to database size: on a
# 10 GB file it can take minutes. Deleting the database file is constant time.
# This script stops the stack, preserves accounts and audit history in a purge
# marker, removes the database (and its WAL files) and starts it again.
# Settings, reports and accounts under data/ are kept.
#
# Usage:
#   ./purge.sh          # ask for confirmation
#   ./purge.sh --yes    # unattended
#   DATA_DIR=/srv/bs ./purge.sh --yes
#
set -euo pipefail

cd "$(dirname "$0")"

DATA_DIR="${DATA_DIR:-data}"
DB="${DATA_DIR}/pastes.db"

if ! command -v docker >/dev/null 2>&1; then
    echo "docker is not installed or not on PATH." >&2
    exit 1
fi

if docker compose version >/dev/null 2>&1; then
    COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE=(docker-compose)
else
    echo "docker compose is not available." >&2
    exit 1
fi

if [ ! -f "$DB" ]; then
    echo "No database found at $DB. Nothing to purge."
    exit 0
fi

if [ "${1:-}" != "--yes" ] && [ "${PURGE_YES:-}" != "1" ]; then
    size="$(du -h "$DB" | cut -f1)"
    echo "This deletes the indexed paste database ($size at $DB) and starts a full reindex."
    echo "Settings, reports, accounts, audit history and raw_pastes are kept."
    read -r -p "Continue? [y/N] " answer
    case "$answer" in
        [yY]|[yY][eE][sS]) ;;
        *) echo "Aborted."; exit 1 ;;
    esac
fi

echo "Stopping BlackSignal..."
"${COMPOSE[@]}" stop

echo "Preserving accounts and audit history..."
if ! "${COMPOSE[@]}" run --rm -T --no-deps --entrypoint python3 app manage.py prepare-purge; then
    echo "Could not preserve accounts and audit history; the database was not deleted." >&2
    echo "Rebuild the image with 'docker compose build' and try again." >&2
    exit 1
fi

echo "Removing the database..."
rm -f "$DB" "$DB-wal" "$DB-shm" "$DB-journal"

echo "Starting BlackSignal (a full reindex will run)..."
"${COMPOSE[@]}" up -d

echo
echo "Done. Follow the reindex with:"
echo "  ${COMPOSE[*]} logs -f"
