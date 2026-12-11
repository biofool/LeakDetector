#!/usr/bin/env bash
# remote-setup.sh — runs ON the backend VM (copied there by deploy.sh).
# Builds the image, creates secrets once, then restarts db/api/worker for
# the selected environment.
set -euo pipefail

MODE="${1:-production}"
case "$MODE" in
  production)
    IMAGE=leakdetector-api
    NETWORK=leaknet
    DB=leakdetector-db
    API=leakdetector-api
    WORKER=leakdetector-worker
    PGDATA=leakdetector-pgdata
    UPLOADS=leakdetector-uploads
    ENV_FILE=/opt/leakdetector/leakdetector.env
    BACKEND_DIR=/opt/leakdetector/backend
    RC_FILE=/opt/leakdetector/remote-setup.rc
    HOST_PORT=8002
    PUBLIC_BASE_URL=https://peec.biz/LeakDetector
    API_PUBLIC_URL=https://peec.biz/LeakDetector
    DB_SHARED_BUFFERS=64MB
    ;;
  staging)
    IMAGE=leakdetector-api-staging
    NETWORK=leaknet-staging
    DB=leakdetector-staging-db
    API=leakdetector-staging-api
    WORKER=leakdetector-staging-worker
    PGDATA=leakdetector-staging-pgdata
    UPLOADS=leakdetector-staging-uploads
    ENV_FILE=/opt/leakdetector/leakdetector-staging.env
    BACKEND_DIR=/opt/leakdetector/staging-backend
    RC_FILE=/opt/leakdetector/remote-setup-staging.rc
    HOST_PORT=8003
    PUBLIC_BASE_URL=https://leakdetector.peec.biz
    API_PUBLIC_URL=https://leakdetector.peec.biz
    STAGING_HOST=leakdetector-staging.192-9-226-218.sslip.io
    DB_SHARED_BUFFERS=32MB
    ;;
  *) echo "unknown mode: $MODE" >&2; exit 2 ;;
esac

# Deploy waiters use this exit-status marker; pgrep -f can match the waiter itself.
trap 'printf "%s\n" "$?" > "$RC_FILE"' EXIT
cd "$BACKEND_DIR"

# Host firewall: OCI Ubuntu image REJECTs non-SSH inbound; docker published
# ports bypass INPUT, but host nginx on 80/443 does not. Re-assert on every
# deploy (not persistent across reboots — see docs/test-plan-e2e.md notes).
sudo -n iptables -C INPUT -p tcp --dport 80 -m state --state NEW -j ACCEPT 2>/dev/null || \
  sudo -n iptables -I INPUT 4 -p tcp --dport 80 -m state --state NEW -j ACCEPT
sudo -n iptables -C INPUT -p tcp --dport 443 -m state --state NEW -j ACCEPT 2>/dev/null || \
  sudo -n iptables -I INPUT 5 -p tcp --dport 443 -m state --state NEW -j ACCEPT

docker build -t "$IMAGE" . >/dev/null

if [ ! -f "$ENV_FILE" ]; then
  umask 077
  DB_PASS=$(openssl rand -hex 24); JWT=$(openssl rand -hex 32); PROXY=$(openssl rand -hex 24)
  cat > "$ENV_FILE" <<ENV
DATABASE_URL=postgres://postgres:${DB_PASS}@${DB}:5432/leakdetector
POSTGRES_PASSWORD=${DB_PASS}
JWT_SECRET=${JWT}
NODE_ENV=production
PORT=8080
PUBLIC_BASE_URL=${PUBLIC_BASE_URL}
API_PUBLIC_URL=${API_PUBLIC_URL}
UPLOAD_DIR=/data/uploads
# #48 — the peec.biz PHP proxies send this in X-LD-Proxy-Secret to prove a
# request is proxied; only then does the API trust X-LD-Client-Ip for rate
# limiting. Production deploys use PROXY_SHARED_SECRET; staging deploys use
# STAGING_PROXY_SHARED_SECRET or read this generated value without printing it.
PROXY_SHARED_SECRET=${PROXY}
OUTBOX_INTERVAL_MS=30000
SLA_SWEEP_MS=300000
ENV
  if [ "$MODE" = production ]; then
    cat >> "$ENV_FILE" <<ENV
STORY_GRAPH_INGEST_EMAIL=story_graph@aikifield.com
LEAK_REPORTS_EMAIL=leakreports@aikifield.com
ENV
  fi
  echo "created $ENV_FILE"
fi
set -a
# The env file path is selected by the deploy mode.
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

docker network inspect "$NETWORK" >/dev/null 2>&1 || docker network create "$NETWORK" >/dev/null
docker volume create "$PGDATA" >/dev/null
docker volume create "$UPLOADS" >/dev/null
# The image runs as USER node (uid 1000); volumes created by earlier root-run
# images stay root-owned and the API then cannot write photos. Idempotent.
docker run --rm -u root -v "$UPLOADS:/data/uploads" "$IMAGE" \
  chown -R node:node /data/uploads

docker rm -f "$DB" 2>/dev/null || true
docker run -d --name "$DB" --network "$NETWORK" --restart always \
  -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" -e POSTGRES_DB=leakdetector \
  -v "$PGDATA:/var/lib/postgresql/data" \
  postgis/postgis:16-3.5 -c shared_buffers="$DB_SHARED_BUFFERS" -c work_mem=4MB >/dev/null
ready=0
for _ in $(seq 1 90); do
  docker exec "$DB" pg_isready -U postgres -d leakdetector -q && { ready=1; break; }
  sleep 2
done
[ "$ready" = 1 ] || { echo "$DB never became ready" >&2; exit 1; }

# A first-boot PostGIS container accepts connections during initdb, then
# restarts before its final listener. Retry the migration across that gap.
for attempt in 1 2 3 4 5; do
  if docker run --rm --network "$NETWORK" --env-file "$ENV_FILE" \
    "$IMAGE" node dist/src/migrate.js; then
    break
  fi
  [ "$attempt" -lt 5 ] || exit 1
  echo "migrate attempt $attempt failed; retrying after db startup" >&2
  sleep 3
done
# The seed only creates demo rows with SEED_DEMO=1 (unset here), so neither
# environment creates the demo zone or the default-password login (#31).
docker run --rm --network "$NETWORK" --env-file "$ENV_FILE" \
  "$IMAGE" node dist/scripts/seed.js
# Zones and the contact registry are versioned reference data. Both imports
# are idempotent; staging starts empty, so they are part of every deploy.
docker run --rm --network "$NETWORK" --env-file "$ENV_FILE" \
  "$IMAGE" node dist/scripts/import-zones.js
docker run --rm --network "$NETWORK" --env-file "$ENV_FILE" \
  "$IMAGE" node dist/scripts/import-contacts.js

docker rm -f "$API" "$WORKER" 2>/dev/null || true
if [ "$MODE" = staging ]; then
  # Staging only needs loopback: nginx terminates TLS and proxies to it.
  docker run -d --name "$API" --network "$NETWORK" --restart always \
    -p "127.0.0.1:$HOST_PORT:8080" --env-file "$ENV_FILE" \
    -v "$UPLOADS:/data/uploads" "$IMAGE" >/dev/null
else
  docker run -d --name "$API" --network "$NETWORK" --restart always \
    -p "$HOST_PORT:8080" --env-file "$ENV_FILE" \
    -v "$UPLOADS:/data/uploads" "$IMAGE" >/dev/null
fi
docker run -d --name "$WORKER" --network "$NETWORK" --restart always \
  --env-file "$ENV_FILE" \
  -v "$UPLOADS:/data/uploads" \
  "$IMAGE" node dist/src/worker.js >/dev/null

healthy=0
for _ in $(seq 1 20); do
  curl -sf "http://127.0.0.1:$HOST_PORT/healthz" >/dev/null && { healthy=1; break; }
  sleep 2
done
[ "$healthy" = 1 ] || { echo "$API did not become healthy" >&2; exit 1; }

if [ "$MODE" = staging ]; then
  if [ ! -f /etc/nginx/sites-available/leakdetector-staging ]; then
    sudo tee /etc/nginx/sites-available/leakdetector-staging >/dev/null <<'NGINX'
server {
    listen 80;
    server_name leakdetector-staging.192-9-226-218.sslip.io;

    location / {
        proxy_pass http://127.0.0.1:8003;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}
NGINX
  fi
  sudo ln -sfn /etc/nginx/sites-available/leakdetector-staging /etc/nginx/sites-enabled/leakdetector-staging
  sudo nginx -t >/dev/null
  sudo systemctl reload nginx
  if ! sudo grep -q 'listen 443' /etc/nginx/sites-available/leakdetector-staging 2>/dev/null; then
    sudo certbot --nginx -d "$STAGING_HOST" --non-interactive --agree-tos --register-unsafely-without-email --redirect
  fi
  sudo nginx -t >/dev/null
  sudo systemctl reload nginx
fi

echo "remote setup done ($MODE)"
