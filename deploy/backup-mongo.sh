#!/bin/sh
# Nightly database backup for the free stack. Atlas M0 has no automatic backups,
# so the VM keeps its own: one compressed dump a night, the last 14 kept.
#
#   crontab -e
#   30 2 * * * /home/ubuntu/Dastak/deploy/backup-mongo.sh >> /home/ubuntu/backups/backup.log 2>&1
#
# Restore one with:
#   docker run --rm -v /home/ubuntu/backups:/backup mongo:7 \
#     mongorestore --uri "$MONGODB_URI" --gzip --archive=/backup/dastak-YYYYMMDD.gz
set -eu
cd "$(dirname "$0")/.."
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
mkdir -p "$BACKUP_DIR"
URI=$(grep '^MONGODB_URI=' server/.env.production | cut -d= -f2-)
STAMP=$(date +%Y%m%d)
docker run --rm -v "$BACKUP_DIR:/backup" mongo:7 \
  mongodump --uri "$URI" --gzip --archive="/backup/dastak-$STAMP.gz"
ls -1t "$BACKUP_DIR"/dastak-*.gz | tail -n +15 | xargs -r rm --
echo "$(date -Is) backup dastak-$STAMP.gz done"
