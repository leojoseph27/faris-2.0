# BLK Users — iPhone (HTTPS) Testing Setup

`getUserMedia()` (camera) is **blocked by iOS Safari on plain HTTP** unless
the origin is `localhost`. The staff app is opened from a PC on the LAN
(e.g. `http://172.20.10.8:3300`), so the camera never activates.

Two supported ways to fix this — pick one.

---

## Option A (recommended): mkcert — fully trusted, no warnings

### 1. Install mkcert on the PC

```powershell
winget install FiloSottile.mkcert      # or: choco install mkcert
mkcert -install                        # creates + trusts a local CA
```

### 2. Generate a certificate for the PC's LAN IP

```powershell
cd "C:\Users\leojo\Downloads\blk users\staff-app"
mkdir certs 2>$null
mkcert -cert-file certs\cert.pem -key-file certs\key.pem localhost 127.0.0.1 ::1 <LAN-IP>
```

Replace `<LAN-IP>` with the PC address shown in `ipconfig`
(e.g. `172.20.10.8`). `certs\` is git-ignored.

### 3. Start the app over HTTPS

```powershell
set FACE_SERVICE_URL=http://localhost:8000
npm run dev:https:trusted
```

### 4. Trust the CA on the iPhone (one time)

1. Copy `%LOCALAPPDATA%\mkcert\rootCA.pem` to the phone
   (email/AirDrop/iCloud — any way to get the file onto it).
2. iPhone: Settings → Profile Downloaded → Install.
3. Settings → General → About → Certificate Trust Settings →
   enable full trust for the mkcert root.

### 5. Open on the iPhone

```
https://<LAN-IP>:3300/staff
```

No warning, no extra taps — camera prompt appears normally.

---

## Option B (quick): Next.js self-signed HTTPS

```powershell
npm run dev:https
```

`next dev --experimental-https` generates a self-signed certificate that
includes the machine's LAN addresses. Open
`https://<LAN-IP>:3300/staff` on the iPhone and accept the certificate
warning (**Website Settings → allow, or tap the warning and choose to
continue**). iOS treats the origin as secure once loaded, so
`getUserMedia()` works. This is fine for quick testing; Option A gives a
clean trusted experience.

---

## Verification checklist

1. Open the HTTPS staff URL on the iPhone → Start.
2. Safari shows the camera permission dialog → Allow.
3. Live front-camera preview appears behind the oval guide.
4. Capture → face verification runs → task starts with timer + GPS.
5. Closing the selfie screen releases the camera (front LED / status
   indicator turns off).
