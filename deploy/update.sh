#!/usr/bin/env bash
# Starts the system, and brings it to the version of this folder. For a new version: git pull && deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")"
[ -e .env ] || { echo 'Run deploy/setup.sh first' >&2; exit 1; }
docker compose build
# The database is saved before a new version touches it.
if docker compose ps --status running --services | grep -qx backup; then docker compose exec -T backup bash /backup.sh now; fi
docker compose up --detach --remove-orphans --wait --wait-timeout 300 proxy web api postgres redis backup
docker compose ps
