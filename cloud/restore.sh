#!/bin/sh
# Brings shops back from the off-server backup. Run next to .env and docker-compose.yml.
#   ./restore.sh          a new server: the cloud's own database and every shop
#   ./restore.sh coffee   one shop
# What a shop had on this server is kept in its volume under backups/before-restore-*.
set -eu
restic() { docker run --rm --env-file .env "$@"; }
IMAGE=restic/restic:0.18.1

shops=${1:-$(restic $IMAGE ls latest /backup/shops | sed -n 's|^/backup/shops/\([^/]*\)$|\1|p')}
docker compose stop cloud
if [ $# -eq 0 ]; then
  restic -v cloud-data:/data --entrypoint sh $IMAGE -ec '
    rm -f /data/cloud.db-wal /data/cloud.db-shm
    restic dump latest /backup/cloud/backup.db > /data/cloud.db'
fi
for shop in $shops; do
  echo "== $shop"
  docker rm -f "shop-$shop" >/dev/null 2>&1 || true
  # The shop finds *.restore on its start, puts them in place and skips ahead so no address is given out twice.
  restic -v "shop-$shop:/data" --entrypoint sh $IMAGE -ec "
    restic restore latest:/backup/shops/$shop --target /data/from-backup
    cd /data/from-backup
    mv \"\$(ls backups/sudopay-*.db | tail -1)\" /data/sudopay.db.restore
    mv receiving-seed.txt /data/receiving-seed.txt.restore
    [ ! -f backup-key.json ] || mv backup-key.json /data/backup-key.json
    cd / && rm -rf /data/from-backup
    chown -R 1000:1000 /data"
done
docker compose up -d # the cloud starts the shops
