#!/usr/bin/env bash
# deploy.sh — deploy LeakDetector production or staging.
#
#   production frontend → peecbiz@peec.biz:public_html/LeakDetector/
#   staging frontend    → peecbiz@peec.biz:public_html/leakdetector.peec.biz/
#   api/worker+PostGIS  → docker on the backend VM (airichardmoon-staging,
#                         interim host until shared-a1 gets A1 capacity)
#
# Usage: bash scripts/deploy.sh [production|staging] [dryrun]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

MODE=production
DRY=0
for arg in "$@"; do
  case "$arg" in
    production|prod|--production|--prod) MODE=production ;;
    staging|--staging|--staging-only) MODE=staging ;;
    dryrun|--dry-run) DRY=1 ;;
    *) echo "usage: bash scripts/deploy.sh [production|staging] [dryrun]" >&2; exit 2 ;;
  esac
done

PEEC_KEY="$HOME/.ssh/quantumaikido_ed25519"
# LEAK_SSH_KEY overrides — psql-remote.sh uses the same variable. The
# existence check picks wrong on hosts whose default key the VM rejects.
if [ -n "${LEAK_SSH_KEY:-}" ]; then
  VM_KEY="$LEAK_SSH_KEY"
elif [ -f "$HOME/.ssh/id_ed25519" ]; then
  VM_KEY="$HOME/.ssh/id_ed25519"
else
  VM_KEY="$HOME/.ssh/quantumaikido_ed25519"
fi
PEEC="peecbiz@peec.biz"
# shellcheck source=scripts/lib-host.sh
source scripts/lib-host.sh
SSHX=(-o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o LogLevel=ERROR)
SSHX_STR="${SSHX[*]}"

if [ "$MODE" = staging ]; then
  PEEC_DIR="public_html/leakdetector.peec.biz/"
  FRONTEND_BASE="/"
  API_BASE="/"
  PUBLIC_URL="https://leakdetector.peec.biz"
  API_ORIGIN="https://leakdetector-staging.$VM_SSLIP"
  PROXY_BASE=""
  BACKEND_DIR="/opt/leakdetector/staging-backend"
  ENV_FILE="/opt/leakdetector/leakdetector-staging.env"
  SETUP_SCRIPT="/opt/leakdetector/remote-setup-staging.sh"
  SETUP_RC="/opt/leakdetector/remote-setup-staging.rc"
  DEPLOY_LOG="/opt/leakdetector/deploy-staging.log"
  SECRET_VAR="STAGING_PROXY_SHARED_SECRET"
  HTACCESS="deploy/peecbiz/htaccess-staging"
  SPA_URL="https://leakdetector.peec.biz/"
  API_SMOKE_URL="https://leakdetector.peec.biz/api/reports"
else
  PEEC_DIR="public_html/LeakDetector/"
  FRONTEND_BASE="/LeakDetector/"
  API_BASE="/LeakDetector"
  PUBLIC_URL="https://peec.biz/LeakDetector"
  API_ORIGIN="https://$VM_SSLIP"
  PROXY_BASE="/LeakDetector"
  BACKEND_DIR="/opt/leakdetector/backend"
  ENV_FILE="/opt/leakdetector/leakdetector.env"
  SETUP_SCRIPT="/opt/leakdetector/remote-setup.sh"
  SETUP_RC="/opt/leakdetector/remote-setup.rc"
  DEPLOY_LOG="/opt/leakdetector/deploy.log"
  SECRET_VAR="PROXY_SHARED_SECRET"
  HTACCESS="deploy/peecbiz/htaccess"
  SPA_URL="https://peec.biz/LeakDetector/"
  API_SMOKE_URL="https://peec.biz/LeakDetector/api/reports"
fi

php_quote() {
  printf '%s' "$1" | sed "s/[\\\\']/\\\\&/g"
}

echo "== preflight: dependency audit ($MODE) =="
bash scripts/audit-deps.sh

echo "== build frontend (base=$FRONTEND_BASE) =="
# VITE_PUBLIC_URL makes og:/twitter: URLs absolute — unfurlers ignore
# relative og:image (#28). VITE_LINZ_BASEMAPS_KEY ships in tile URLs (#29),
# but stays out of the repo.
[ -n "${VITE_LINZ_BASEMAPS_KEY:-}" ] || echo "WARNING: VITE_LINZ_BASEMAPS_KEY unset — map falls back to OSM public tiles (not allowed for production traffic, #29)" >&2
(cd frontend && VITE_API_BASE_URL="$API_BASE" VITE_PUBLIC_URL="$PUBLIC_URL" VITE_LINZ_BASEMAPS_KEY="${VITE_LINZ_BASEMAPS_KEY:-}" npx vite build --base="$FRONTEND_BASE")

DIST=$(mktemp -d)
trap 'rm -rf "$DIST"' EXIT
cp -r frontend/dist/* "$DIST/"
cp "$HTACCESS" "$DIST/.htaccess"
cp deploy/peecbiz/api-proxy.php "$DIST/"
cp deploy/peecbiz/report.php "$DIST/"

if [ "$DRY" = 1 ]; then
  echo "== dryrun =="
  echo "would rsync $DIST/ -> $PEEC:$PEEC_DIR"
  rsync -avzn --delete -e "ssh -i $PEEC_KEY $SSHX_STR" "$DIST/" "$PEEC:$PEEC_DIR" | tail -15
  echo "would rsync backend/ -> $VM:$BACKEND_DIR/ and restart $MODE containers"
  exit 0
fi

echo "== push backend to $VM =="
ssh -i "$VM_KEY" "${SSHX[@]}" "$VM" "sudo -n mkdir -p '$BACKEND_DIR' && sudo -n chown -R \$USER:\$USER /opt/leakdetector"
rsync -az --delete --exclude node_modules --exclude dist \
  -e "ssh -i $VM_KEY $SSHX_STR" backend/ "$VM:$BACKEND_DIR/"
scp -i "$VM_KEY" "${SSHX[@]}" deploy/remote-setup.sh "$VM:$SETUP_SCRIPT"

echo "== build + restart $MODE containers on $VM =="
# Detached: the 1-OCPU box can drop ssh during npm ci / tsc; the log persists.
ssh -i "$VM_KEY" "${SSHX[@]}" "$VM" "rm -f '$SETUP_RC' '$DEPLOY_LOG'; setsid nohup bash '$SETUP_SCRIPT' '$MODE' 'leakdetector-staging.$VM_SSLIP' > '$DEPLOY_LOG' 2>&1 < /dev/null & echo remote-started"

echo "== wait for remote setup =="
for i in $(seq 1 150); do
  rc=$(ssh -i "$VM_KEY" "${SSHX[@]}" "$VM" "cat '$SETUP_RC' 2>/dev/null || true")
  if [ -n "$rc" ]; then
    if [ "$rc" = 0 ]; then
      echo "remote setup: ok"
      break
    fi
    echo "remote setup failed with exit $rc" >&2
    ssh -i "$VM_KEY" "${SSHX[@]}" "$VM" "tail -40 '$DEPLOY_LOG'" >&2 || true
    exit 1
  fi
  if [ "$i" = 150 ]; then
    echo "remote setup timed out" >&2
    ssh -i "$VM_KEY" "${SSHX[@]}" "$VM" "tail -40 '$DEPLOY_LOG'" >&2 || true
    exit 1
  fi
  sleep 10
done

proxy_secret=$(printenv "$SECRET_VAR" 2>/dev/null || true)
if [ "$MODE" = staging ] && [ -z "$proxy_secret" ]; then
  # Read the generated staging secret into the deploy process only. It is never printed.
  proxy_secret=$(ssh -i "$VM_KEY" "${SSHX[@]}" "$VM" "sed -n 's/^PROXY_SHARED_SECRET=//p' '$ENV_FILE' | head -1")
fi

# #48 — the PHP proxies prove themselves to the API with a shared secret so
# only proxied requests can assert a client IP for rate limiting. rsync
# --delete would wipe a hand-placed file, so it is rebuilt on every deploy.
{
  printf '<?php\n'
  # shellcheck disable=SC2016 # literal PHP variable names are intentional
  printf '$leak_api_origin = '\''%s'\'';\n' "$(php_quote "$API_ORIGIN")"
  # shellcheck disable=SC2016 # literal PHP variable names are intentional
  printf '$leak_base_path = '\''%s'\'';\n' "$(php_quote "$PROXY_BASE")"
  if [ -n "$proxy_secret" ]; then
    # shellcheck disable=SC2016 # literal PHP variable names are intentional
    printf '$leak_proxy_secret = '\''%s'\'';\n' "$(php_quote "$proxy_secret")"
  fi
} > "$DIST/leak-proxy.local.php"
if [ -z "$proxy_secret" ]; then
  echo "WARNING: $SECRET_VAR unavailable — proxies will not send X-LD-Proxy-Secret (#48)." >&2
fi

echo "== push frontend to peec.biz =="
ssh -i "$PEEC_KEY" "${SSHX[@]}" "$PEEC" "mkdir -p '$PEEC_DIR'"
rsync -avz --delete --chmod=D755,F644 -e "ssh -i $PEEC_KEY $SSHX_STR" "$DIST/" "$PEEC:$PEEC_DIR"
# leak-proxy.local.php contains the proxy shared secret. PHP runs as the
# deploy user on peec.biz, so group/other read is unnecessary.
ssh -i "$PEEC_KEY" "${SSHX[@]}" "$PEEC" "chmod 600 '$PEEC_DIR/leak-proxy.local.php'"

smoke_curl() {
  local label="$1" url="$2" rc ip
  if curl -sf "$url" -o /dev/null; then
    echo "$label: ok"
    return 0
  else
    rc=$?
  fi
  # Home-router DNS can cache the subdomain NXDOMAIN after cPanel creates it.
  # Retry only resolution failures against the parent domain's peec.biz host IP.
  if [ "$MODE" = staging ] && [ "$rc" -eq 6 ]; then
    ip=$(dig +short peec.biz A | sed -n '1p')
    if [ -n "$ip" ] && curl -sf --resolve "leakdetector.peec.biz:443:$ip" "$url" -o /dev/null; then
      echo "$label: ok (local DNS cache bypassed)"
      return 0
    fi
  fi
  return "$rc"
}

smoke_curl "api via proxy" "$API_SMOKE_URL"
smoke_curl "spa" "$SPA_URL"
echo "deploy done ($MODE)"
