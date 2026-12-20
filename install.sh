#!/bin/sh
# SudoPay installer for a Linux server. Run it as root:
#
#   curl -fsSL https://raw.githubusercontent.com/foundervoskres/sudopay/main/install.sh | sh -s -- --domain pay.example.com
#
# Without --domain it starts on http://IP:8080, just to try it out.
# It takes the latest release. Run it again to update, or with --domain to connect a domain later. Data is kept.
set -eu

DIR=/opt/sudopay
REPO=https://github.com/foundervoskres/sudopay
DOMAIN=

say() { printf '\n\033[1m# %s\033[0m\n' "$1"; }
die() { printf '\n%s\n' "$1" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN=${2:-}; [ -n "$DOMAIN" ] || die "--domain needs a name, like pay.example.com"; shift 2 ;;
    *) die "Unknown option: $1" ;;
  esac
done
DOMAIN=$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z' | sed -e 's#^https*://##' -e 's#/.*$##')

[ "$(uname -s)" = Linux ] || die "This installer is for a Linux server. To try SudoPay on your computer, see the README."
[ "$(id -u)" = 0 ] || die "Run it as root: add sudo before sh."
command -v curl >/dev/null || die "curl is required: apt install curl"

# An update keeps the domain chosen before.
if [ -z "$DOMAIN" ] && [ -f "$DIR/.env" ]; then
  DOMAIN=$(sed -n 's/^SUDOPAY_DOMAIN=//p' "$DIR/.env")
fi
if [ -n "$DOMAIN" ] && ! getent hosts "$DOMAIN" >/dev/null; then
  die "$DOMAIN does not point anywhere yet. Add an A record with this server's IP, wait a few minutes and run the command again."
fi

if ! command -v docker >/dev/null; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing: https://docs.docker.com/compose/install/linux/"

# GitHub redirects releases/latest to the page of the latest release, which ends with its tag.
TAG=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$REPO/releases/latest")
TAG=${TAG##*/}
say "Downloading SudoPay $TAG"
mkdir -p "$DIR"
curl -fsSL "$REPO/archive/refs/tags/$TAG.tar.gz" -o "$DIR/source.tar.gz"
rm -rf /opt/sudopay/src /opt/sudopay/web
tar -xzf "$DIR/source.tar.gz" -C "$DIR" --strip-components=1
rm "$DIR/source.tar.gz"

# The ready image of this release. If there is none for this server (yet), it's built from the code above.
IMAGE=ghcr.io/foundervoskres/sudopay:${TAG#v}
BUILD=--build
if docker pull -q "$IMAGE" >/dev/null 2>&1; then
  # Under the name docker-compose.yml uses; the old image loses it and is cleaned up below.
  docker tag "$IMAGE" sudopay
  docker rmi "$IMAGE" >/dev/null
  BUILD=
fi

if [ -n "$DOMAIN" ]; then
  # The app listens on localhost only; Caddy in front of it takes care of HTTPS.
  URL="https://$DOMAIN"
  cat > "$DIR/.env" <<EOF
SUDOPAY_DOMAIN=$DOMAIN
SUDOPAY_PUBLIC_URL=$URL
SUDOPAY_LISTEN=127.0.0.1:8080
SUDOPAY_TRUST_PROXY=1
COMPOSE_PROFILES=https
EOF
else
  IP=$(curl -4 -fsS --max-time 10 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')
  URL="http://$IP:8080"
  printf 'SUDOPAY_PUBLIC_URL=%s\n' "$URL" > "$DIR/.env"
fi

if [ -n "$BUILD" ]; then say "Building and starting (takes a few minutes)"; else say "Starting"; fi
cd "$DIR"
docker compose up -d $BUILD --remove-orphans
docker image prune -f >/dev/null

i=0
until docker exec sudopay node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; do
  i=$((i + 1))
  [ $i -lt 60 ] || die "SudoPay did not start. Look at: docker logs sudopay"
  sleep 1
done

say "SudoPay is running: $URL"
# The code is needed only until the owner is created; the log may still hold a used one.
if docker exec sudopay node -e "fetch('http://127.0.0.1:8080/api/setup').then(r=>r.json()).then(s=>process.exit(s.needed?0:1),()=>process.exit(1))"; then
  CODE=$(docker logs sudopay 2>&1 | grep -A1 'enter this install code' | tail -n 1 | awk '{print $NF}')
  [ -z "$CODE" ] || printf 'Open it and enter the install code: \033[1m%s\033[0m\n' "$CODE"
fi
