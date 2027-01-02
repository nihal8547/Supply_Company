#!/usr/bin/env bash
# First time on a new server:  deploy/setup.sh erp.example.com you@example.com
# Writes deploy/.env with new, random passwords. An existing file is never replaced: its passwords are the ones the database knows.
set -euo pipefail
cd "$(dirname "$0")"
domain=${1:-}; email=${2:-}
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ && "$email" == *@*.* ]] || { echo 'Usage: deploy/setup.sh <domain> <email of the platform admin>' >&2; exit 1; }
[ ! -e .env ] || { echo 'deploy/.env is already there. Change it by hand, then run deploy/update.sh' >&2; exit 1; }
umask 077
secret() { openssl rand -hex 24; }
admin="$(openssl rand -hex 10)-Aa1"
cat > .env <<EOF
DOMAIN=$domain
# Made on $(date -u +%F). Keep a copy of this file in a safe place, apart from the backups.
OWNER_DB_PASSWORD=$(secret)
APP_DB_PASSWORD=$(secret)
REDIS_PASSWORD=$(secret)
# Locks the keys that are entered in the app, such as the AI key. A backup of the database is of no use for them without it.
SETTINGS_KEY=$(secret)

# The first sign-in. Change the password in the app afterwards; this one is only used while there is no admin.
PLATFORM_ADMIN_EMAIL=$email
PLATFORM_ADMIN_PASSWORD=$admin

# Hour (UTC) of the nightly backup, and how many days each one is kept.
BACKUP_HOUR=23
BACKUP_KEEP_DAYS=30

# Addresses of Cloudflare or a load balancer in front of this server, separated by spaces. Leave out when there is none.
#TRUSTED_PROXIES=

# The AI key is entered in the app: sign in as the platform admin and open AI. A key here is only used while none is entered there.
ANTHROPIC_API_KEY=
AI_MODEL=
# From infra/n8n/out/app.env. Empty: messages wait and nothing is sent.
MESSAGE_GATEWAY_URL=
MESSAGE_GATEWAY_KEY=
MESSAGE_HOOK_KEY=
MESSAGE_MAIL_INBOX=
SPEECH_URL=
SPEECH_KEY=
SPEECH_MODEL=
# Map pictures for Live Tracking, from a map company. Empty: OpenStreetMap, which is only for trying out.
NEXT_PUBLIC_MAP_TILES=
EOF
mkdir -p backups
echo "deploy/.env is ready. Sign in as $email with the password written there (PLATFORM_ADMIN_PASSWORD)."
echo 'Next: point the domain to this server, then run deploy/update.sh'
