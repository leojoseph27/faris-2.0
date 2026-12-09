# FARIS — Vercel Deployment Guide (one multi-service project)

Deploying the **entire** BLK Users Staff Field Reporting System as **one
Vercel project** using Vercel's **Services** architecture, from the GitHub
repo `leojoseph27/FARIS` (branch `main`).

One project → one shared domain (e.g. `https://faris.vercel.app`) hosting:

- **Staff app** at the domain root (`/`, `/staff`, `/api/*`, `/uploads/*`)
- **Admin dashboard** under `/admin` (`/admin/login`, `/admin/dashboard`, …)
- **Face service** — internal only, no public route (reachable via a
  service binding from the staff service)

Neon PostgreSQL stays exactly as it is. Media is stored in **Vercel Blob**.

---

## 1. Import the repository (one project)

1. Vercel → **Add New → Project** → import `leojoseph27/FARIS`.
2. Vercel detects the root `vercel.json` with the `services` key and builds
   **all three services together** (one project, one domain, shared env).
3. Framework settings are already described per service in the blueprint —
   no overrides needed.

The root `vercel.json` defines:

```json
{
  "services": {
    "staff": { "root": "staff-app", "framework": "nextjs", "bindings": [ ... ] },
    "admin": { "root": "admin-app", "framework": "nextjs" },
    "face":  { "root": "face-service", "framework": "fastapi", "entrypoint": "app:app" }
  },
  "rewrites": [
    { "source": "/backend/:path*", "destination": { "service": "staff" } },
    { "source": "/admin", "destination": { "service": "admin" } },
    { "source": "/admin/:path*", "destination": { "service": "admin" } },
    { "source": "/((?!admin).*)", "destination": { "service": "staff" } }
  ],
  "crons": [ { "path": "/api/admin/audio-processing/cron", "schedule": "0 3 * * *" } ]
}
```

## 2. Public routes

| Public path | Service | Notes |
|---|---|---|
| `/`, `/staff`, `/api/*`, `/uploads/*` | **staff** | Staff app (UI + APIs + media). `/uploads/*` rewrites internally to `/api/media/*` (range-capable streaming). |
| `/backend/*` | **staff** | Admin app's API path — routed to staff with the `/backend` prefix stripped, so staff sees `/api/*` and its middleware/JWT guard applies. |
| `/admin`, `/admin/*` | **admin** | Admin dashboard (basePath `/admin` — see §3). |
| (nothing) | **face** | Internal only — no public rewrite exists, so the face service is unreachable from the internet. |

## 3. Admin under `/admin` (basePath)

The admin app declares **`basePath: "/admin"`** in its own
`admin-app/next.config.mjs`. That is why both approaches coincide:

- its pages already live at `/admin/login`, `/admin/dashboard`, …
- its JS/CSS assets are emitted under `/admin/_next/*`, so they route to
  the admin service, not the staff service.

The admin middleware normalises the stripped prefix, so the auth logic
(login public, everything else JWT-gated) is unchanged. Login sessions use
the `blk_admin_token` cookie on the shared domain — set once through
`/backend/api/admin/auth/login` — and both apps verify it with the shared
`AUTH_SECRET`.

## 4. Service bindings (internal communication)

| Caller | Binding target | Injected env var | Used by |
|---|---|---|---|
| `staff` | `face` | `FACE_SERVICE_URL` | `/api/face/*` proxy route (registration + verification) |
| `admin` | — | — | Admin talks to staff over the public `/backend/*` route (cookie-authenticated), so no binding is needed |

Bindings are injected at runtime into server-side functions only. Nothing
is hardcoded — do **not** set `FACE_SERVICE_URL` manually in the staff
service environment (the binding provides it). Locally, the existing
`http://localhost:8000` fallback in `lib/faceConfig.ts` still applies.

## 5. Environment variables (project level — shared by all services)

Set these once in Vercel → Project → Settings → Environment Variables:

| Variable | Required | Services | Purpose |
|---|---|---|---|
| `DATABASE_URL` | ✅ | staff, face | Neon **pooled** connection string (`...pooler...neon.tech/neondb?sslmode=require`) |
| `GEMINI_API_KEY` | ✅ | staff | STT, translations, AI reports |
| `AUTH_SECRET` | ✅ | staff, admin | JWT signing (shared — both apps verify the same cookie) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | ✅ | staff | Initial admin provisioning |
| `NEXT_PUBLIC_APP_URL` | – | staff | Public staff URL |
| `BLOB_READ_WRITE_TOKEN` | ✅* | staff | Vercel Blob media storage — auto-created when you add the Blob store (§6) |
| `GEMINI_MODEL` / `GEMINI_TRANSCRIPTION_MODEL` / `GEMINI_API_VERSION` | – | staff | Model overrides (defaults baked in) |
| `CRON_SECRET` | – | staff | Protects the daily stuck-job recovery cron |
| `STAFF_API_ORIGIN` | ❌ not needed | — | Only for the standalone-proxy setup; single-project mode routes `/backend` at the top level |
| `CLOUDFLARE_*` | ❌ | — | Unused (Gemini is the sole STT provider) |
| `FACE_MODELS_DIR` | ❌ | face | Optional writable model-cache override; models ship in git |

## 6. Vercel Blob (media storage)

1. Staff project → **Storage** tab → **Create Blob Store** (Hobby includes
   a free allowance).
2. Vercel injects `BLOB_READ_WRITE_TOKEN` — with it present, every audio
   recording / photo / video upload is stored in Blob and served from a
   permanent URL that survives redeploys.
3. Admin playback works directly (Blob URLs are public-read — acceptable
   for the prototype; use private access + signed URLs in production).
4. Without the token, media falls back to local disk (dev only — not
   durable on Vercel).

## 7. Cron

`vercel.json` schedules the stuck-job recovery endpoint daily at 03:00
(`0 3 * * *` — Hobby allows daily-only crons). Normal processing is driven
by the Admin UI polling the audio-processing endpoint; the cron is a
safety net. `CRON_SECRET` protects the endpoint.

## 8. Local development (unchanged)

- Staff: `npm run dev:lan:win` → `https://localhost:3300`
- Admin: `npm run dev` → `http://localhost:3220` — its own `/backend`
  rewrite proxies to the local HTTPS staff server (`STAFF_API_ORIGIN`
  unset) or to any remote origin if set.
- Face service: `python app.py` → `http://localhost:8000`
- Or run the whole system locally with `vercel dev` from the repo root
  (bindings are injected automatically).

## 9. Post-deployment verification checklist

1. `https://<project>.vercel.app` opens the Staff screen.
2. `https://<project>.vercel.app/admin/login` opens the Admin login.
3. Admin login works (cookie on the shared domain).
4. Staff cannot open `/admin/dashboard` unauthenticated (redirect to login).
5. Face registration + verification succeed (staff → face binding).
6. Start a task — GPS map with green start pin + live blue dot.
7. Record 3 audio clips consecutively — queue shows upload/processing → ✓.
8. Original transcription, English/Arabic toggle, AI Generated Summary per
   recording; Complete Task Audio Summary merges all recordings.
9. Media still plays after a redeploy (Vercel Blob).
10. Admin report shows green start / red end pins and all recordings.
