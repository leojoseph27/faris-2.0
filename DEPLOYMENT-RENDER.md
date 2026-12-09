# BLK Users / FARIS — Deployment Guide for Render

Complete production deployment of the Staff Field Reporting System on
**Render**, using this GitHub repository (`leojoseph27/FARIS`) and the
existing **Neon PostgreSQL** database.

---

## 1. Architecture on Render

| Render service | Type | Root directory | What it runs |
|---|---|---|---|
| `blk-staff` | Web Service (Node) | `staff-app` | Staff Next.js app: tasks, face verification proxy, audio upload/transcription/translation, media storage (persistent disk), admin APIs |
| `blk-admin` | Web Service (Node) | `admin-app` | Admin dashboard; `/backend/*` proxies to `blk-staff` |
| `blk-face` | Web Service (Docker) | `face-service` | FastAPI + OpenCV face verification (YuNet/SFace ONNX models bundled) |
| `blk-audio-cron` | Cron Job (hourly) | `staff-app` | Advances queued/stuck audio-processing jobs via the staff cron endpoint |

All four are described in **`render.yaml`** at the repo root — a Render
Blueprint, so the whole system deploys in one click.

## 2. Prerequisites

- GitHub repo connected: `leojoseph27/FARIS` (main branch).
- A [Render](https://render.com) account (the persistent disk and the
  Docker web service require at least the **Starter** paid instance type).
- Neon console open (for the connection strings).
- A Gemini API key.

## 3. First-time deployment (Blueprint)

1. Render dashboard → **New → Blueprint** → select the
   `leojoseph27/FARIS` repo. Render reads `render.yaml` and shows the four
   services.
2. You will be asked for the **sync:false** secrets. Have these ready:

   | Variable | Used by | Purpose |
   |---|---|---|
   | `DATABASE_URL` | staff, face | Neon connection string (see §4) |
   | `GEMINI_API_KEY` | staff | Google Gemini — STT, translations, AI reports |
   | `AUTH_SECRET` | staff | JWT signing for admin sessions (32+ random chars) |
   | `ADMIN_EMAIL` / `ADMIN_PASSWORD` | staff | Initial admin provisioning |
   | `NEXT_PUBLIC_APP_URL` | staff | Public staff URL (`https://blk-staff.onrender.com`) |
   | `CRON_SECRET` | staff + cron | Bearer secret protecting the cron endpoint |

3. Click **Apply**. Render builds and starts all services.

> **GEMINI_MODEL / GEMINI_TRANSCRIPTION_MODEL / GEMINI_API_VERSION** have
> sensible defaults baked into the blueprint; override if Google renames
> models.

## 4. Neon connection strings

- **Staff app:** use the **pooled** connection string
  (`...-pooler...neon.tech/neondb?sslmode=require`) — many concurrent
  server processes.
- **Face service + cron:** the pooled string also works; the direct
  (non-pooled) endpoint is only preferable for long-lived heavy sessions.
- No database migration is needed — the existing schema is used as-is.

## 5. Media storage (persistent disk)

Uploaded audio/photos/videos are written to `MEDIA_DIR`:

- `blk-staff` mounts a **5 GB persistent disk** at `/var/data`, with
  `MEDIA_DIR=/var/data/uploads`.
- Files survive redeploys and restarts, and are served through the
  staff app's range-capable `/api/media/*` (and the `/uploads/*` URL
  rewrite, so existing `/uploads/...` references keep working).
- The Admin app displays them through its `/backend` proxy — no CORS or
  public URLs involved.
- Grow the disk anytime: Render → `blk-staff` → Disks → resize.
- **No object storage / paid third-party service is required.** The
  persistent disk is part of the paid Render instance.
- If you would prefer S3/R2 instead, that is a code change in
  `staff-app/lib/uploads.ts` — not required for this deployment.

## 6. Service URLs (internal wiring)

After the first deploy, Render assigns public URLs:

- `https://blk-staff.onrender.com`
- `https://blk-admin.onrender.com`
- `https://blk-face.onrender.com`

The blueprint pre-fills `FACE_SERVICE_URL` (staff → face) and
`STAFF_API_ORIGIN` (admin → staff) with these values. If Render names the
services differently, update those two environment variables and redeploy
the depending service.

The cron job talks to the staff service over the public URL using
`CRON_SECRET` — endpoints stay protected; no internal URL exposure.

## 7. Deployment order

Blueprints deploy everything in one pass. If creating services manually:

1. `blk-face` first (staff needs `FACE_SERVICE_URL`).
2. `blk-staff` second (admin needs `STAFF_API_ORIGIN`; cron needs
   `STAFF_API_ORIGIN` + `CRON_SECRET`).
3. `blk-admin` last.
4. `blk-audio-cron` — anytime after staff.

## 8. Health checks

- `blk-staff`: `GET /api/health` → `{"ok":true}` (no auth, no DB call).
- `blk-admin`: `GET /` (200).
- `blk-face`: `GET /` (FastAPI default).

## 9. Security notes

- Admin routes/APIs are guarded by the staff app's middleware + JWT
  (`AUTH_SECRET`); the admin app is a UI only — all privileged calls run
  through the staff API.
- Cron endpoint requires `Authorization: Bearer <CRON_SECRET>`.
- The face service is reached only through the staff app's proxy for the
  browser; keep the direct `blk-face.onrender.com` URL private, and rotate
  `DATABASE_URL` if it ever leaks.
- Media is not public-browsable: every media request passes through the
  staff app (direct `/uploads/...` file listing is not exposed on the
  persistent-disk setup).
- Secrets live only in Render environment settings — never in git
  (`.gitignore` excludes `.env.local`, `certs/`, `uploads/`,
  `qa-admin-cookie.txt`).

## 10. Post-deployment verification checklist

1. Staff app loads: `https://blk-staff.onrender.com` → staff login/register.
2. Admin app loads: `https://blk-admin.onrender.com` → admin login works
   (`ADMIN_EMAIL` / your password).
3. Staff face **registration** completes (proves staff → face service).
4. Staff face **verification** succeeds on task start (proves recognition).
5. Start a task — GPS/map show the green start pin + live blue dot.
6. Record **3 audio clips consecutively** — queue indicator shows
   Uploading → Processing → ✓ Saved for each; no waiting between clips.
7. Audio Logs show original transcription, English (UK)/Arabic toggle, and
   the AI Generated Summary for each clip.
8. Photos and audio **play back** after the next redeploy (proves the
   persistent disk).
9. End the task — admin report shows the task with green start / red end
   pins, recordings, translations, per-recording summaries, and the
   combined **Complete Task Audio Summary**.
10. Hourly cron: pending/failed jobs recover without duplicate processing.

## 11. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Admin shows "Could not reach the backend" | `STAFF_API_ORIGIN` wrong or staff service sleeping/crashed — check staff logs. |
| Face verification fails | `FACE_SERVICE_URL` wrong, or face service DB string lacks the Neon direct/pooled setting — check `blk-face` logs. |
| Transcription time-outs | Gemini 503s (retried automatically) or function time limit — check staff logs for `Gemini ... failed`. |
| Media 404 after redeploy | `MEDIA_DIR` not set to the disk mount, or disk not attached to `blk-staff`. |
| Cron does nothing | `CRON_SECRET` mismatch between `blk-cron` and `blk-staff`. |
| Build fails with `window is not defined` | A component imports a browser-only lib statically — keep browser libs behind dynamic imports (see `LiveLocationMap.tsx`). |

## 12. Local development (unchanged)

- Staff: `npm run dev:lan:win` → `https://localhost:3300`
- Admin: `npm run dev` → `http://localhost:3220` (proxy targets the local
  HTTPS staff server when `STAFF_API_ORIGIN` is unset)
- Face service: `python app.py` → `http://localhost:8000`
- No `MEDIA_DIR` locally — media keeps using `public/uploads`.
