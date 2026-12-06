# BLK Users - generates a local CA + server certificate for HTTPS dev
# access from phones on the LAN (iPhone Safari camera requires HTTPS).
#
# Windows PowerShell 5.1 equivalent of scripts/gen-dev-certs.sh.
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\gen-dev-certs.ps1
# Output: certs/blk-rootCA.pem              (install on the iPhone)
#         certs/blk-server-key.pem
#         certs/blk-server-cert.pem         (already includes SANs)

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

# Run openssl without PowerShell's native-stderr promotion: PS 5.1 turns
# redirected native stderr into error records under Stop preference, and
# openssl writes its keygen progress dots to stderr. Continue + 2>$null
# keeps that noise out of the error stream; the exit code still fails hard.
function Invoke-OpenSsl {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & $openssl @args 2>$null
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($code -ne 0) { throw "openssl failed (exit $code): $args" }
}
New-Item -ItemType Directory -Force -Path "certs" | Out-Null

# Locate openssl: bundled with Git for Windows if not on PATH.
$openssl = "openssl"
if (-not (Get-Command openssl -ErrorAction SilentlyContinue)) {
    $candidates = @(
        "C:\Program Files\Git\usr\bin\openssl.exe",
        "C:\Program Files\Git\mingw64\bin\openssl.exe",
        "C:\Program Files (x86)\Git\usr\bin\openssl.exe"
    )
    $found = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $found) {
        throw "openssl not found. Install Git for Windows (which bundles openssl)."
    }
    $openssl = $found
}
Write-Host "openssl: $openssl"

# Collect every non-internal IPv4/IPv6 on this machine.
$ips = & node -e "const os=require('os');const ips=[];for(const list of Object.values(os.networkInterfaces()))for(const n of list)if(!n.internal)ips.push(n.address);console.log(ips.join('\n'));"

$san = "DNS:localhost,DNS:blkusers.local,IP:127.0.0.1,IP:::1"
foreach ($ip in ($ips -split "`r?`n" | Where-Object { $_ })) {
    $san = "$san,IP:$ip"
}
Write-Host "SANs: $san"

# 1) Local CA (10 years) — REUSED if it already exists, so the admin
# proxy trust and any installed iPhone profiles stay valid across
# server restarts and IP rotations.
if (-not (Test-Path certs/blk-rootCA.pem) -or -not (Test-Path certs/blk-ca-key.pem)) {
    Invoke-OpenSsl req -x509 -newkey rsa:2048 -nodes `
        -keyout certs/blk-ca-key.pem -out certs/blk-rootCA.pem `
        -days 3650 -subj "/CN=BLK Users Dev CA" `
        -addext "basicConstraints=critical,CA:TRUE"
} else {
    Write-Host "Reusing existing CA certs/blk-rootCA.pem"
}

# 2) Server key + certificate signed by that CA (1 year)
Invoke-OpenSsl req -newkey rsa:2048 -nodes `
    -keyout certs/blk-server-key.pem -out certs/blk-server-csr.pem `
    -subj "/CN=BLK Users Dev"

"subjectAltName=$san`nbasicConstraints=CA:FALSE" | Out-File -Encoding ascii -NoNewline certs/san.ext
Invoke-OpenSsl x509 -req -in certs/blk-server-csr.pem `
    -CA certs/blk-rootCA.pem -CAkey certs/blk-ca-key.pem -CAcreateserial `
    -out certs/blk-server-cert.pem -days 365 -extfile certs/san.ext

Remove-Item certs/blk-server-csr.pem -ErrorAction SilentlyContinue
Write-Host "Certificates written to certs/"
Write-Host "Install certs/blk-rootCA.pem on the iPhone (see HTTPS-SETUP.md)."
