#!/usr/bin/env bash
# deploy.sh — deploy LeakDetector to peec.biz/LeakDetector
#
#   frontend  → static SPA at peecbiz@peec.biz:public_html/LeakDetector/
#   api/worker+PostGIS → docker on ubuntu@192.9.226.218 (airichardmoon-staging,
#                        interim host until shared-a1 gets A1 capacity)
#   /LeakDetector/api/* and /LeakDetector/uploads/* are proxied by
#   deploy/peecbiz/api-proxy.php → https://192-9-226-218.sslip.io
#
# Usage: bash scripts/deploy.sh          (full deploy)
#        bash scripts/deploy.sh dryrun   (build + show what would ship)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

DRY=0; [ "${1:-}" = "dryrun" ] && DRY=1

PEEC_KEY="$HOME/.ssh/quantumaikido_ed25519"
VM_KEY="$HOME/.ssh/id_ed25519"
PEEC="peecbiz@peec.biz"
PEEC_DIR="public_html/LeakDetector/"
VM="ubuntu@192.9.226.218"

SSHX="-o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o LogLevel=ERROR"

echo "== preflight: dependency audit =="
bash scripts/audit-deps.sh

echo "== build frontend (base=/LeakDetector/) =="
# VITE_PUBLIC_URL makes og:/twitter: URLs absolute — unfurlers ignore
# relative og:image (#28).
# VITE_LINZ_BASEMAPS_KEY: LINZ Developer key (#29), from the caller's env —
# it ships in tile URLs (site-restricted), but stays out of the repo.
[ -n "${VITE_LINZ_BASEMAPS_KEY:-}" ] || echo "WARNING: VITE_LINZ_BASEMAPS_KEY unset — map falls back to OSM public tiles (not allowed for production traffic, #29)" >&2
(cd frontend && VITE_API_BASE_URL=/LeakDetector VITE_PUBLIC_URL=https://peec.biz/LeakDetector VITE_LINZ_BASEMAPS_KEY="${VITE_LINZ_BASEMAPS_KEY:-}" npx vite build --base=/LeakDetector/)

DIST=$(mktemp -d)
cp -r frontend/dist/* "$DIST/"
cp deploy/peecbiz/htaccess "$DIST/.htaccess"
cp deploy/peecbiz/api-proxy.php "$DIST/"
cp deploy/peecbiz/report.php "$DIST/"

# #48 — the PHP proxies prove themselves to the API with a shared secret so
# only proxied requests can assert a client IP for rate limiting. The value
# must equal PROXY_SHARED_SECRET in /opt/leakdetector/leakdetector.env on the
# VM; rsync --delete would wipe a hand-placed local file, so it is rebuilt
# here on every deploy.
if [ -n "${PROXY_SHARED_SECRET:-}" ]; then
  printf '<?php\n$leak_proxy_secret = %s;\n' "'$(printf '%s' "$PROXY_SHARED_SECRET" | sed "s/'/'\\\\''/g")'" \
    > "$DIST/leak-proxy.local.php"
else
  echo "WARNING: PROXY_SHARED_SECRET unset — proxies will not send X-LD-Proxy-Secret;" >&2
  echo "         all visitors share one rate-limit bucket at the API (#48)." >&2
fi

if [ "$DRY" = 1 ]; then
  echo "== dryrun =="
  echo "would rsync $DIST/ -> $PEEC:$PEEC_DIR"
  rsync -avzn --delete -e "ssh -i $PEEC_KEY $SSHX" "$DIST/" "$PEEC:$PEEC_DIR" | tail -15
  echo "would rsync backend/ -> $VM:/opt/leakdetector/backend/ and restart containers"
  rm -rf "$DIST"; exit 0
fi

echo "== push frontend to peec.biz =="
ssh -i "$PEEC_KEY" $SSHX "$PEEC" "mkdir -p $PEEC_DIR"
rsync -avz --delete --chmod=D755,F644 -e "ssh -i $PEEC_KEY $SSHX" "$DIST/" "$PEEC:$PEEC_DIR"
rm -rf "$DIST"

echo "== push backend to $VM =="
ssh -i "$VM_KEY" $SSHX "$VM" "sudo -n mkdir -p /opt/leakdetector/backend && sudo -n chown -R \$USER:\$USER /opt/leakdetector"
rsync -az --delete --exclude node_modules --exclude dist --exclude data \
  -e "ssh -i $VM_KEY $SSHX" backend/ "$VM:/opt/leakdetector/backend/"
scp -i "$VM_KEY" $SSHX deploy/remote-setup.sh "$VM:/opt/leakdetector/remote-setup.sh"

echo "== build + (re)start containers on $VM =="
# Detached: the 1-OCPU box can drop ssh during npm ci / tsc; the log persists.
ssh -i "$VM_KEY" $SSHX "$VM" \
  'rm -f /opt/leakdetector/remote-setup.rc /opt/leakdetector/deploy.log; setsid nohup bash /opt/leakdetector/remote-setup.sh > /opt/leakdetector/deploy.log 2>&1 < /dev/null & echo "remote pid $!"'
echo "remote build running — tail /opt/leakdetector/deploy.log on the VM"
echo "  ssh -i $VM_KEY $VM tail -f /opt/leakdetector/deploy.log"
echo "then verify:"
echo "  curl -sf https://192-9-226-218.sslip.io/healthz"
curl -sf https://peec.biz/LeakDetector/api/reports -o /dev/null && echo "api via proxy: ok"
curl -sf https://peec.biz/LeakDetector/ -o /dev/null && echo "spa: ok"
echo "deploy done"
