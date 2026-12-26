#!/usr/bin/env bash
# Puts a backup back:  deploy/restore.sh supply-20270101-230000.dump
# With --test it only proves that the backup is good: it is loaded into a separate database, counted and removed again.
set -euo pipefail
cd "$(dirname "$0")"
test=; [ "${1:-}" = --test ] && { test=1; shift; }
file=$(basename "${1:-}")
# Backups can be read by root only, so everything goes through the containers and this script needs no sudo.
inside() { docker compose run --rm --no-deps -T --entrypoint "$1" backup "${@:2}" </dev/null; }
[ -n "$file" ] && inside test -f "/backups/$file" || { echo 'Usage: deploy/restore.sh [--test] <file in deploy/backups>' >&2; inside ls /backups >&2; exit 1; }
sql() { docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -qAt -U supply_owner -d "$1" -c "$2" </dev/null; }
load() { inside pg_restore --exit-on-error --single-transaction -d "$1" "/backups/$file"; }
count="SELECT 'companies ' || (SELECT count(*) FROM companies) || ', invoices ' || (SELECT count(*) FROM invoices) || ', journals ' || (SELECT count(*) FROM journals) || ', debit minus credit ' || (SELECT coalesce(sum(debit - credit), 0) FROM journal_lines)"

sql postgres 'DROP DATABASE IF EXISTS supply_restore' 2>/dev/null
sql postgres 'CREATE DATABASE supply_restore'
load supply_restore || { sql postgres 'DROP DATABASE supply_restore'; echo 'This file is damaged. Nothing was changed.' >&2; exit 1; }
echo "In the backup: $(sql supply_restore "$count")"
if [ -n "$test" ]; then sql postgres 'DROP DATABASE supply_restore'; echo 'The backup is good.'; exit; fi

sql supply_restore ANALYZE # without this, reports are slow until PostgreSQL has measured the tables itself
echo "In use now:    $(sql supply "$count")"
read -r -p "Everything entered after this backup will be out of use. Type RESTORE to go on: " answer
[ "$answer" = RESTORE ] || { sql postgres 'DROP DATABASE supply_restore'; echo 'Nothing was changed.'; exit 1; }
docker compose stop api backup
old="supply_before_$(date -u +%Y%m%d_%H%M%S)"
sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('supply', 'supply_restore')" >/dev/null
sql postgres "ALTER DATABASE supply RENAME TO $old"
sql postgres 'ALTER DATABASE supply_restore RENAME TO supply'
docker compose up --detach --wait api backup
echo "Done. The database from before is still there as $old. When all is well: docker compose exec postgres dropdb -U supply_owner $old"
