#!/usr/bin/env bash
# For when no platform admin can sign in any more: prints a temporary password. With several admins, name one: deploy/reset-admin.sh you@example.com
set -euo pipefail
cd "$(dirname "$0")"
docker compose run --rm --no-deps setup node dist/reset-admin.js "$@"
