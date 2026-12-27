#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"
# Keep disposable HTTP checks independent of the installed LAN override.
unset COMPOSE_PROFILES
export IGS_BACKUP_PASSWORD= COMPOSE_FILE=docker-compose.v2.yml

stamp=$(date -u +%Y%m%dT%H%M%SZ)
report_dir=${IGS_CERT_REPORT_DIR:-/tmp}
items=${IGS_CERT_ITEMS:-3000}
web_project="igs-cert-web-$$"
api_project="igs-cert-api-$$"
web_port=${IGS_CERT_WEB_PORT:-31901}
api_port=${IGS_CERT_API_PORT:-31902}
secret=$(openssl rand -hex 32)
username=${IGS_CERT_ADMIN_USERNAME:-cert-admin}
password=${IGS_CERT_ADMIN_PASSWORD:-$(openssl rand -hex 24)}
bootstrap_token=$(openssl rand -hex 24)

cleanup() {
  SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_WEB_PORT="$web_port" docker compose --env-file /dev/null -p "$web_project" down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
  SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_API_PORT="$api_port" docker compose --env-file /dev/null -p "$api_project" -f docker-compose.api.yml down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

wait_ready() {
  url=$1
  attempts=0
  until curl -fsS "$url/api/ready" >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 60 ]; then
      echo "Timed out waiting for $url/api/ready" >&2
      return 1
    fi
    sleep 1
  done
}

run_harness() {
  base=$1
  report=$2
  IGS_CERT_ADMIN_USERNAME="$username" IGS_CERT_ADMIN_PASSWORD="$password" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" \
    node backend/server/scripts/api-certification.js --base "$base" --items "$items" --report "$report"
}

mkdir -p "$report_dir"
web_report="$report_dir/igs-api-certification-web-$stamp.json"
api_report="$report_dir/igs-api-certification-api-$stamp.json"
web_restart_report="$report_dir/igs-api-certification-web-restart-$stamp.json"
api_restart_report="$report_dir/igs-api-certification-api-restart-$stamp.json"
web_log="$report_dir/igs-api-certification-web-$stamp.log"
api_log="$report_dir/igs-api-certification-api-$stamp.log"

assert_clean_logs() {
  log=$1
  if grep -E 'Unhandled request error|UnhandledRejection|Uncaught exception' "$log"; then
    echo "Unexpected API errors found in $log" >&2
    return 1
  fi
}

SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_WEB_PORT="$web_port" docker compose --env-file /dev/null -p "$web_project" up --build -d
wait_ready "http://127.0.0.1:$web_port"
run_harness "http://127.0.0.1:$web_port" "$web_report"
SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_WEB_PORT="$web_port" docker compose --env-file /dev/null -p "$web_project" restart api
wait_ready "http://127.0.0.1:$web_port"
IGS_CERT_ADMIN_USERNAME="$username" IGS_CERT_ADMIN_PASSWORD="$password" \
  node backend/server/scripts/api-certification.js --base "http://127.0.0.1:$web_port" --verify-only --report "$web_restart_report"
SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_WEB_PORT="$web_port" docker compose --env-file /dev/null -p "$web_project" logs --no-color api web >"$web_log"
assert_clean_logs "$web_log"

SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_API_PORT="$api_port" docker compose --env-file /dev/null -p "$api_project" -f docker-compose.api.yml up --build -d
wait_ready "http://127.0.0.1:$api_port"
run_harness "http://127.0.0.1:$api_port" "$api_report"
SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_API_PORT="$api_port" docker compose --env-file /dev/null -p "$api_project" -f docker-compose.api.yml restart api
wait_ready "http://127.0.0.1:$api_port"
IGS_CERT_ADMIN_USERNAME="$username" IGS_CERT_ADMIN_PASSWORD="$password" \
  node backend/server/scripts/api-certification.js --base "http://127.0.0.1:$api_port" --verify-only --report "$api_restart_report"
SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_API_PORT="$api_port" docker compose --env-file /dev/null -p "$api_project" -f docker-compose.api.yml logs --no-color api >"$api_log"
assert_clean_logs "$api_log"

echo "API certification passed. Reports:"
printf '%s\n' "  $web_report" "  $web_restart_report" "  $web_log" "  $api_report" "  $api_restart_report" "  $api_log"
