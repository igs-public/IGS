#!/bin/sh
# Restore the previous local images without changing Git or replacing data.
set -eu
cd "$(dirname "$0")/../.."
[ "$#" -eq 0 ] || { echo "Rollback uses the last image pair saved by update.sh." >&2; exit 2; }
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$(docker compose ps -aq api)")
[ -s ".igs-deploy/$project-rollback.yml" ] || { echo "No saved update found." >&2; exit 1; }
docker compose -f docker-compose.yml -f ".igs-deploy/$project-rollback.yml" \
  up -d --no-build --pull never --wait --wait-timeout 90 api web
