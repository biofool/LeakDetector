# Staging: leakdetector.peec.biz

Staging is the `staging` branch deployed with:

```bash
bash scripts/deploy.sh staging
```

Use `bash scripts/deploy.sh staging dryrun` for a no-push build and rsync preview.

The scripts read the backend VM address from `LEAK_VM_IP`, or from
`~/.config/leakdetector/deploy.env` (`LEAK_VM_IP=<IPv4 address>`). It is not
stored here because this repository is public.

## Surfaces

| Surface | Target |
|---|---|
| `https://leakdetector.peec.biz/` | Static SPA + PHP proxy in `public_html/leakdetector.peec.biz/` on peec.biz |
| `https://leakdetector-staging.<vm-address-with-dashes>.sslip.io` | Nginx TLS origin on the interim OCI VM; peec.biz proxies to it |
| Docker | `leakdetector-staging-db`, `leakdetector-staging-api`, `leakdetector-staging-worker` |
| Data | Independent Docker volumes `leakdetector-staging-pgdata` and `leakdetector-staging-uploads` |

The staging API listens only on VM loopback port 8003. Nginx terminates TLS on
port 443 and is the only public path. Production stays on port 8002 and uses the
`peec.biz/LeakDetector/` path.

## Safety and secrets

- The staging database, uploads, JWT secret, database password, and proxy secret
  are independent of production.
- `deploy/remote-setup.sh staging` creates
  `/opt/leakdetector/leakdetector-staging.env` once with random secrets. The
  deploy copies the proxy secret into the peec.biz PHP proxy without printing
  it. Set `STAGING_PROXY_SHARED_SECRET` only when restoring an existing secret.
- The generated staging env has no email-provider token and no ops ingest
  recipient, so report workers cannot send real council or corpus email by
  default.
- The demo council and default-password login are not seeded.
- Real council boundaries and the public contact registry import on every deploy.

## One-time host setup

The peec.biz subdomain is a cPanel subdomain with docroot
`public_html/leakdetector.peec.biz`. The first VM deploy creates the nginx
server block and requests a Let's Encrypt certificate for the staging sslip
origin with certbot. peec.biz AutoSSL must have a valid certificate for
`leakdetector.peec.biz` before the public staging URL can use HTTPS.

## Verify

```bash
curl -sf https://leakdetector.peec.biz/ >/dev/null
curl -sf https://leakdetector.peec.biz/api/reports >/dev/null
curl -sf https://leakdetector-staging.<vm-address-with-dashes>.sslip.io/healthz
```

The deploy command runs the first two checks itself after it waits for the
remote container build and restart.
