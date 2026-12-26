#!/usr/bin/env bash
# Runs inside the `backup` container. `daily` waits for the hour and repeats; `now` makes one backup and stops.
set -euo pipefail
umask 077

backup() {
  local file="/backups/supply-$(date -u +%Y%m%d-%H%M%S).dump"
  # Written under another name first: a half finished file is never taken for a backup.
  pg_dump --format=custom --compress=6 --file="$file.part"
  pg_restore --list "$file.part" >/dev/null
  mv "$file.part" "$file"
  echo "Saved $(basename "$file"), $(du -h "$file" | cut -f1)"
  # Old ones go only after a new one is safe. The first backup of each month stays for a year.
  find /backups -name 'supply-*.dump' -mtime "+$KEEP_DAYS" | sort | while read -r old; do
    month=$(basename "$old" | cut -c8-13)
    first=$(find /backups -name "supply-$month*.dump" | sort | head -1)
    if [ "$old" != "$first" ] || [ -n "$(find "$old" -mtime +366)" ]; then rm -f "$old"; echo "Removed $(basename "$old")"; fi
  done
  find /backups -name '*.part' -mmin +600 -delete
}

case "${1:-now}" in
  now) backup ;;
  daily)
    [ -n "$(find /backups -name 'supply-*.dump' -mmin -1440 | head -1)" ] || backup || echo 'Backup failed' >&2
    while true; do
      now=$(date -u +%s); next=$(date -u -d "today $BACKUP_HOUR:00" +%s)
      [ "$next" -gt "$now" ] || next=$((next + 86400))
      sleep $((next - now)) & wait $!
      # Tried again when the database was busy or restarting.
      for _ in 1 2 3; do if (backup); then break; else echo 'Backup failed, trying again in 10 minutes' >&2; sleep 600; fi; done
    done ;;
esac
