#!/usr/bin/env bash
# Ship notrail to https://notrail.fun on the hooke-admin box (ssh alias hooke-admin = 116.203.84.21, Ubuntu 22.04 ARM64,
# pinned host key in ~/.ssh/hooke/known_hosts via ~/.ssh/config — host key checking stays ON, key auth only).
#   bash deploy/ship.sh            (from bull/zhh)       DRY=1 bash deploy/ship.sh   → build + list the package, upload nothing
# systemd unit `notrail`, app user `notrail` (created if missing), code /srv/notrail/releases/<ts> → /srv/notrail/current,
# env /etc/notrail.env (root 600, read by systemd), 127.0.0.1:4690 behind nginx. No data dir: the server keeps nothing on disk.
# NEVER touches the other sites on the box: it only installs/restarts the `notrail` unit and writes the notrail.fun vhost;
# quta (:4620), sphinx (:4670), qitsune (:4680) and everything else are left alone (nginx is only reloaded after `nginx -t`).
# The ship aborts if port 4690 is held by a process that is not the notrail unit.
# Env: allow-listed keys from ~/.codex/private/zhh/zhh.env (ONECLICK_API_KEY, APP_FEE_BPS, TREASURY, …) are merged over the
# existing /etc/notrail.env (keys set only on the box are kept). deployer.env is never read. Values are never printed.
# Dependencies: none on the box. ethers comes from web/vendor/ethers.min.js (one ESM file used by browser and server).
# Contracts: only contracts/deployments/bsc-notrail.json ships (server reads the router from it); without it /api/config
# reports routerAddress null. The fork record (*.local.json) never ships.
# nginx: HTTP vhost while there is no cert; a one-shot job `notrail-cert` waits (≤ 12 h) for notrail.fun + www to resolve here,
# gets a Let's Encrypt cert (webroot) and switches to HTTPS (www → apex, HSTS). Access log is OFF for this vhost (privacy).
# Health check after restart; if /healthz fails the previous release is restored. Keeps 3 releases.
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."
H=hooke-admin; APP=notrail; PORT=4690; DOMAIN=notrail.fun; IP=116.203.84.21
SSH="ssh -o BatchMode=yes -o ConnectTimeout=20 $H"
TS=$(date -u +%Y%m%d-%H%M%S)
PRIV="$HOME/.codex/private/zhh"
ENVF="$PRIV/zhh.env"
DEPLOYMENT=contracts/deployments/bsc-notrail.json
# keys that may leave this machine (never DEPLOYER*, never *PRIVATE*, never MNEMONIC)
ENV_ALLOW='ONECLICK_API_KEY|APP_FEE_BPS|TREASURY|ROUTER_ADDRESS|ROUTER_FEE_BPS|BSC_RPCS|NYM_STRICT'

echo "== preflight"
for f in server/*.mjs engine/*.mjs; do node --check "$f" || { echo "syntax error in $f"; exit 1; }; done
[ -f web/vendor/ethers.min.js ] || { echo "missing web/vendor/ethers.min.js (ethers v6 ESM build)"; exit 1; }
for p in index.html app.html; do [ -f "web/$p" ] || { echo "missing web/$p"; exit 1; }; done
node --test server/test/*.test.mjs >/dev/null 2>&1 || { echo "server tests fail — run: node --test server/test/*.test.mjs"; exit 1; }
echo "server tests ok"

echo "== contracts"
if [ -f "$DEPLOYMENT" ]; then
  node -e 'const d=require("./'"$DEPLOYMENT"'");const a=d.contracts&&d.contracts.NotrailRouter&&d.contracts.NotrailRouter.address;if(d.chainId!==56||d.network==="hardhat"||!/^0x[0-9a-fA-F]{40}$/.test(a||""))process.exit(1);console.log("router",a,"fee",d.feeBps,"bps, block",d.block)' \
    || { echo "$DEPLOYMENT is not a BSC mainnet NotrailRouter record"; exit 1; }
else
  echo "WARNING: no $DEPLOYMENT — /api/config will report routerAddress null"
fi

echo "== pack"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
STAGE="$TMP/stage"; mkdir -p "$STAGE/contracts/deployments"
[ -f "$DEPLOYMENT" ] && cp "$DEPLOYMENT" "$STAGE/contracts/deployments/"
for f in LICENSE README.md; do [ -f "$f" ] && cp "$f" "$STAGE/"; done
for m in web/media/*.mp4 web/media/*.webm; do [ -f "$m" ] && echo "film      $m ($(du -h "$m" | cut -f1))"; done 2>/dev/null || true
tar --exclude='node_modules' --exclude='.git' --exclude='*.env' --exclude='.env*' --exclude='*.log' \
  --exclude='server/test' --exclude='server/_*.mjs' --exclude='web/test' --exclude='*.test.mjs' \
  --exclude='engine/test' --exclude='engine/tools' \
  --exclude='web/tools' --exclude='web/brand/src' --exclude='web/brand/shots' --exclude='shots' \
  --exclude='web/media/src' --exclude='*.mov' --exclude='*.mkv' --exclude='*.wav' --exclude='*.aiff' --exclude='*.psd' \
  --exclude='*.blend' --exclude='*.blend1' --exclude='*.aep' --exclude='*.prproj' --exclude='*.kra' --exclude='*.xcf' \
  -czf "$TMP/rel.tgz" server engine web -C "$STAGE" .
tar -tzf "$TMP/rel.tgz" > "$TMP/list.txt"   # list to a file: `tar | grep -q` + pipefail would hide a match (SIGPIPE)
echo "package   $(du -h "$TMP/rel.tgz" | cut -f1), $(grep -vc '/$' "$TMP/list.txt") files"
BAD='(\.env$|deployer|/test/|/tools/|brand/src/|shots/|node_modules/|\.local\.json$|\.test\.mjs$)'
if grep -qE "$BAD" "$TMP/list.txt"; then
  echo "package contains files that must not ship:"; grep -E "$BAD" "$TMP/list.txt" | head -20; exit 1
fi

echo "== env"
{ if [ -f "$ENVF" ]; then sed 's/\r$//' "$ENVF" | grep -E "^($ENV_ALLOW)=" || true; else echo "# no $ENVF" >&2; fi
  echo "PORT=$PORT"; echo "HOST=127.0.0.1"; echo "NODE_ENV=production"
} > "$TMP/app.env"
[ -f "$ENVF" ] || echo "WARNING: $ENVF missing — no partner key shipped (mode stays 'public' unless the box already has one)"
echo "env keys: $(cut -d= -f1 "$TMP/app.env" | grep -v '^#' | tr '\n' ' ')"   # names only, never values

if [ "${DRY:-0}" = 1 ]; then
  echo "== DRY=1: package contents (top level)"; cut -d/ -f1-2 "$TMP/list.txt" | sort -u | head -80
  echo "DRY run — nothing uploaded"; exit 0
fi

echo "== upload"
scp -q -o BatchMode=yes "$TMP/rel.tgz" $H:/root/$APP-rel.tgz
scp -q -o BatchMode=yes "$TMP/app.env" $H:/root/$APP-app.env

$SSH "TS=$TS APP=$APP PORT=$PORT DOMAIN=$DOMAIN IP=$IP bash -s" <<'REMOTE'
set -euo pipefail
umask 022
cleanup_uploads(){ rm -f /root/$APP-rel.tgz /root/$APP-app.env; }
# port guard: 127.0.0.1:$PORT must be free or held by our own unit (never stop anything else)
HOLDER=$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)
if [ -n "$HOLDER" ]; then
  UNIT=$(ps -o unit= -p "$HOLDER" 2>/dev/null | tr -d ' ' || true)
  if [ "$UNIT" != "$APP.service" ]; then echo "port $PORT is held by pid $HOLDER (${UNIT:-no unit}), not $APP.service — nothing changed"; cleanup_uploads; exit 1; fi
fi
[ -x /opt/node24/bin/node ] || { echo "/opt/node24/bin/node missing — nothing changed"; cleanup_uploads; exit 1; }
id $APP >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin $APP
mkdir -p /srv/$APP/releases /var/lib/letsencrypt
R=/srv/$APP/releases/$TS
mkdir -p $R && tar -xzf /root/$APP-rel.tgz -C $R --no-same-owner && rm -f /root/$APP-rel.tgz
chown -R root:root $R; chmod -R a+rX,go-w $R

# env: keep keys that only exist on the box, overwrite the ones we ship
NEWENV=$(mktemp)
if [ -f /etc/$APP.env ]; then
  awk -F= 'NR==FNR { if ($0 ~ /^[A-Za-z_][A-Za-z0-9_]*=/) k[$1]=1; next } !($0 ~ /^[A-Za-z_][A-Za-z0-9_]*=/ && ($1 in k))' /root/$APP-app.env /etc/$APP.env > "$NEWENV"
fi
grep -E '^[A-Za-z_][A-Za-z0-9_]*=' /root/$APP-app.env >> "$NEWENV" || true
install -m 600 -o root -g root "$NEWENV" /etc/$APP.env && rm -f "$NEWENV" /root/$APP-app.env

cat > /etc/systemd/system/$APP.service <<UNIT
[Unit]
Description=notrail on $DOMAIN (private memecoin buys on BNB Chain)
After=network-online.target
Wants=network-online.target
[Service]
User=$APP
Group=$APP
WorkingDirectory=/srv/$APP/current/server
EnvironmentFile=/etc/$APP.env
ExecStart=/opt/node24/bin/node /srv/$APP/current/server/server.mjs
Restart=always
RestartSec=3
MemoryHigh=384M
MemoryMax=512M
TasksMax=128
KillMode=mixed
TimeoutStopSec=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
[Install]
WantedBy=multi-user.target
UNIT

PREV=$( [ -L /srv/$APP/current ] && readlink -f /srv/$APP/current 2>/dev/null || true)
ln -sfn $R /srv/$APP/current
systemctl daemon-reload && systemctl enable $APP >/dev/null 2>&1 && systemctl restart $APP
OK=0; for i in $(seq 1 30); do curl -fsS http://127.0.0.1:$PORT/healthz >/dev/null 2>&1 && { OK=1; break; }; sleep 1; done
if [ $OK != 1 ]; then
  echo "health check FAILED for $TS"; journalctl -u $APP -n 30 --no-pager || true
  if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$R" ]; then ln -sfn "$PREV" /srv/$APP/current; systemctl restart $APP; echo "rolled back to $(basename "$PREV")"; fi
  exit 1
fi
curl -fsS http://127.0.0.1:$PORT/healthz; echo
curl -fsS http://127.0.0.1:$PORT/api/config | head -c 500; echo

# ── nginx vhost generator (HTTP until the cert exists, then HTTPS with www → apex) ──
cat > /root/$APP-vhost.sh <<'VH'
#!/usr/bin/env bash
# writes /etc/nginx/sites-available/$DOMAIN for the current cert state, tests it, reloads; restores the old file if nginx -t fails
set -euo pipefail
DOMAIN=${DOMAIN:-notrail.fun}; PORT=${PORT:-4690}
F=/etc/nginx/sites-available/$DOMAIN; NEW=$(mktemp)
PROXY="proxy_http_version 1.1; proxy_set_header Host \$host; proxy_set_header X-Real-IP \$remote_addr; proxy_set_header X-Forwarded-Proto \$scheme; proxy_set_header Connection \"\";"
# privacy: no access log (it would pair client IPs with /api/coin/<address>); errors only at crit
COMMON="  access_log off; error_log /var/log/nginx/$DOMAIN.error.log crit;
  gzip on; gzip_vary on; gzip_min_length 1024; gzip_types text/css text/javascript application/javascript application/json image/svg+xml application/manifest+json;
  client_max_body_size 128k;"
LOC="  location / { proxy_pass http://127.0.0.1:$PORT; $PROXY proxy_read_timeout 60s; }"
if [ -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ]; then
  SSL="ssl_certificate /etc/letsencrypt/live/$DOMAIN/fullchain.pem; ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem; ssl_protocols TLSv1.2 TLSv1.3; ssl_session_cache shared:notrailssl:10m;"
  cat > "$NEW" <<NG
server {
  listen 80; listen [::]:80; server_name $DOMAIN www.$DOMAIN;
  access_log off;
  location /.well-known/acme-challenge/ { root /var/lib/letsencrypt; }
  location / { return 301 https://$DOMAIN\$request_uri; }
}
server {
  listen 443 ssl http2; listen [::]:443 ssl http2; server_name www.$DOMAIN;
  access_log off;
  $SSL
  return 301 https://$DOMAIN\$request_uri;
}
server {
  listen 443 ssl http2; listen [::]:443 ssl http2; server_name $DOMAIN;
  $SSL
$COMMON
  add_header Strict-Transport-Security "max-age=31536000" always;
$LOC
}
NG
else
  cat > "$NEW" <<NG
server {
  listen 80; listen [::]:80; server_name $DOMAIN www.$DOMAIN;
$COMMON
  location /.well-known/acme-challenge/ { root /var/lib/letsencrypt; }
$LOC
}
NG
fi
OLD=""; [ -f "$F" ] && { OLD=$(mktemp); cp "$F" "$OLD"; }
install -m 644 "$NEW" "$F"; rm -f "$NEW"
ln -sf "$F" /etc/nginx/sites-enabled/$DOMAIN
if nginx -t >/dev/null 2>&1; then systemctl reload nginx; echo "vhost $DOMAIN: $([ -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ] && echo HTTPS || echo HTTP)"; rm -f "${OLD:-/nonexistent}"
else
  echo "nginx -t FAILED for the new $DOMAIN vhost — restoring the previous one"; nginx -t || true
  if [ -n "$OLD" ]; then install -m 644 "$OLD" "$F"; rm -f "$OLD"; else rm -f "$F" /etc/nginx/sites-enabled/$DOMAIN; fi
  nginx -t >/dev/null 2>&1 && systemctl reload nginx; exit 1
fi
exit 0
VH
chmod 700 /root/$APP-vhost.sh
DOMAIN=$DOMAIN PORT=$PORT /root/$APP-vhost.sh

# ── cert job: wait for DNS (apex + www → this box), certbot webroot, switch the vhost to HTTPS ──
cat > /root/$APP-cert.sh <<'CERT'
#!/usr/bin/env bash
set -uo pipefail
DOMAIN=${DOMAIN:-notrail.fun}; IP=${IP:-116.203.84.21}; PORT=${PORT:-4690}; APP=${APP:-notrail}
log(){ echo "$(date -u +%FT%TZ) $*"; }
resolves(){   # $1 host → 0 if its A records (via Cloudflare + Google DoH, CNAMEs followed) include $IP
  for u in "https://cloudflare-dns.com/dns-query?name=$1&type=A" "https://dns.google/resolve?name=$1&type=A"; do
    curl -fsS -m 10 -H 'accept: application/dns-json' "$u" 2>/dev/null | jq -r '.Answer[]? | select(.type==1) | .data' | grep -qx "$IP" && return 0
  done; return 1; }
for i in $(seq 1 1440); do   # ≤ 12 h, every 30 s
  if resolves "$DOMAIN" && resolves "www.$DOMAIN"; then
    log "DNS ok: $DOMAIN + www → $IP"; sleep 5
    if certbot certonly --webroot -w /var/lib/letsencrypt -d "$DOMAIN" -d "www.$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring --deploy-hook "nginx -t && systemctl reload nginx"; then
      DOMAIN=$DOMAIN PORT=$PORT /root/$APP-vhost.sh && { log "HTTPS live: https://$DOMAIN"; exit 0; }
      log "vhost switch failed (see above)"; exit 1
    fi
    log "certbot failed — retrying in 5 min"; sleep 270
  fi
  [ $((i % 20)) -eq 1 ] && log "waiting for DNS: $DOMAIN and www.$DOMAIN → $IP"
  sleep 30
done
log "gave up after 12 h — run: systemd-run --unit=$APP-cert --collect -E APP=$APP -E DOMAIN=$DOMAIN -E IP=$IP -E PORT=$PORT /bin/bash -c '/root/$APP-cert.sh >> /root/$APP-cert.log 2>&1'"; exit 1
CERT
chmod 700 /root/$APP-cert.sh
if [ -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ]; then echo "cert present"
elif systemctl is-active --quiet $APP-cert; then echo "cert job already waiting (log /root/$APP-cert.log)"
else
  systemctl reset-failed $APP-cert >/dev/null 2>&1 || true
  systemd-run --unit=$APP-cert --collect -E APP=$APP -E DOMAIN=$DOMAIN -E IP=$IP -E PORT=$PORT /bin/bash -c "/root/$APP-cert.sh >> /root/$APP-cert.log 2>&1" >/dev/null
  echo "cert job started (log /root/$APP-cert.log) — waiting up to 2 min for HTTPS"
  for i in $(seq 1 24); do [ -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ] && ! systemctl is-active --quiet $APP-cert && break; sleep 5; done
  tail -n 3 /root/$APP-cert.log 2>/dev/null || true
fi
cd /srv/$APP/releases && ls -1t | tail -n +4 | xargs -r rm -rf
echo "release $TS live on :$PORT"
REMOTE

echo "== public check"
for u in "http://$DOMAIN/healthz" "https://$DOMAIN/healthz" "https://$DOMAIN/api/config"; do
  printf '%-36s %s\n' "$u" "$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$u" || echo ERR)"
done
