#!/bin/sh
# Update the local stack from the current checkout. Keep the actual running images.
set -eu
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .igs-deploy
docker compose config --quiet
api=$(docker compose ps -q api)
web=$(docker compose ps -q web)
[ -n "$api" ] && [ -n "$web" ] || { echo "Start both services before updating." >&2; exit 1; }
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$api")
api_image=$(docker inspect -f '{{.Image}}' "$api")
web_image=$(docker inspect -f '{{.Image}}' "$web")
# BuildKit can discard an untagged manifest even while its container exists.
api_saved="$project-api:before-update-$$"
web_saved="$project-web:before-update-$$"
docker image tag "$api_image" "$api_saved"
docker image tag "$web_image" "$web_saved"
trap 'docker image rm "$api_saved" "$web_saved" >/dev/null 2>&1 || true' EXIT
docker compose build api web
./deploy/docker/backup.sh
docker image tag "$api_saved" "$project-api:previous"
docker image tag "$web_saved" "$project-web:previous"
printf 'services:\n  api:\n    image: %s-api:previous\n  web:\n    image: %s-web:previous\n' "$project" "$project" > .igs-deploy/$project-rollback.yml
docker compose up -d --no-build --wait --wait-timeout 90 api web
docker compose ps
