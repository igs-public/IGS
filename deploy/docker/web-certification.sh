#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"
# Keep disposable HTTP checks independent of the installed LAN override.
unset COMPOSE_PROFILES

stamp=$(date -u +%Y%m%dT%H%M%SZ)
report_dir=${IGS_WEB_CERT_REPORT_DIR:-/tmp}
items=${IGS_WEB_CERT_ITEMS:-3000}
project="igs-web-cert-$$"
port=${IGS_WEB_CERT_PORT:-31911}
secret="igs-web-cert-session-$stamp-$$"
bootstrap_token="igs-web-cert-bootstrap-$stamp-$$"

stack() {
  SESSION_SECRET="$secret" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" IGS_WEB_PORT="$port" \
    IGS_BACKUP_PASSWORD="" docker compose --env-file /dev/null -f docker-compose.v2.yml -p "$project" "$@"
}

cleanup() {
  stack down -v --remove-orphans --rmi local >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

wait_ready() {
  attempts=0
  until curl -fsS "http://127.0.0.1:$port/api/ready" >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    [ "$attempts" -lt 60 ] || { echo 'Timed out waiting for web certification stack' >&2; return 1; }
    sleep 1
  done
}

mkdir -p "$report_dir"
report="$report_dir/igs-web-certification-$stamp.json"
evidence="$report_dir/igs-web-certification-evidence-$stamp"
log="$report_dir/igs-web-certification-$stamp.log"

stack up --build -d
wait_ready
IGS_WEB_CERT_BASE="http://127.0.0.1:$port" IGS_WEB_CERT_ITEMS="$items" IGS_BOOTSTRAP_TOKEN="$bootstrap_token" \
  node tests/web/browser.js --base "http://127.0.0.1:$port" --items "$items" --report "$report" --evidence "$evidence" --disposable-restore
stack logs --no-color api web >"$log"
if grep -E 'Unhandled request error|UnhandledRejection|Uncaught exception' "$log"; then
  echo "Unexpected service errors found in $log" >&2
  exit 1
fi

printf '%s\n' 'Web certification passed. Evidence:' "  $report" "  $evidence" "  $log"
