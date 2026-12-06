#!/usr/bin/env bash
# BLK Users — generates a local CA + server certificate for HTTPS dev
# access from phones on the LAN (iPhone Safari camera requires HTTPS).
#
# Usage:  bash scripts/gen-dev-certs.sh
# Output: staff-app/certs/blk-rootCA.pem      (install on the iPhone)
#         staff-app/certs/blk-server-key.pem
#         staff-app/certs/blk-server-cert.pem (already includes SANs)
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p certs

# Git Bash on Windows rewrites leading-slash args (e.g. /CN=...) into
# Windows paths — disable that conversion for openssl in this script.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

# Collect every non-internal IPv4/IPv6 on this machine.
IPS=$(node -e "
const os = require('os');
const ips = [];
for (const list of Object.values(os.networkInterfaces()))
  for (const n of list) if (!n.internal) ips.push(n.address);
console.log(ips.join('\n'));
")

SAN="DNS:localhost,DNS:blkusers.local,IP:127.0.0.1,IP:::1"
while IFS= read -r ip; do
  [ -z "$ip" ] && continue
  SAN="$SAN,IP:$ip"
done <<< "$IPS"

echo "SANs: $SAN"

# 1) Local CA (10 years)
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout certs/blk-ca-key.pem -out certs/blk-rootCA.pem \
  -days 3650 -subj "/CN=BLK Users Dev CA" \
  -addext "basicConstraints=critical,CA:TRUE" 2>/dev/null

# 2) Server key + certificate signed by that CA (1 year)
openssl req -newkey rsa:2048 -nodes \
  -keyout certs/blk-server-key.pem -out certs/blk-server-csr.pem \
  -subj "/CN=BLK Users Dev" 2>/dev/null

printf "subjectAltName=%s\nbasicConstraints=CA:FALSE\n" "$SAN" > certs/san.ext
openssl x509 -req -in certs/blk-server-csr.pem \
  -CA certs/blk-rootCA.pem -CAkey certs/blk-ca-key.pem -CAcreateserial \
  -out certs/blk-server-cert.pem -days 365 -extfile certs/san.ext

rm -f certs/blk-server-csr.pem
echo "Certificates written to certs/"
echo "Install certs/blk-rootCA.pem on the iPhone (see HTTPS-SETUP.md)."
