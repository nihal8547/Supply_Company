#!/usr/bin/env bash
# Starts the system, and brings it to the version of this folder. For a new version: git pull && deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")"
[ -e .env ] || { echo 'Run deploy/setup.sh first' >&2; exit 1; }
# Another web server on this machine would stop ours at the very end.
if ! docker compose ps --status running --services 2>/dev/null | grep -qx proxy; then
  for port in 80 443; do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then echo "Port $port is already in use on this server. Stop the program that uses it (often nginx or apache), then run this again. To see it: sudo ss -ltnp 'sport = :$port'" >&2; exit 1; fi
  done
fi
docker compose build
# The database is saved before a new version touches it.
if docker compose ps --status running --services | grep -qx backup; then docker compose exec -T backup bash /backup.sh now; fi
docker compose up --detach --remove-orphans --wait --wait-timeout 300 proxy web api postgres redis backup
docker compose ps
