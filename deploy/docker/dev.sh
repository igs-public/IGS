#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .igs-deploy/v3-setup
if [ ! -f .env ]; then
  session=$(openssl rand -hex 32)
  backup=$(openssl rand -hex 32)
  (set -C; printf 'SESSION_SECRET=%s\nIGS_BACKUP_PASSWORD=%s\n' "$session" "$backup" > .env)
fi
docker compose up -d --build --wait api web
if [ -f .igs-deploy/v3-setup/token.txt ]; then
  echo 'First administrator setup token is in .igs-deploy/v3-setup/token.txt'
fi
