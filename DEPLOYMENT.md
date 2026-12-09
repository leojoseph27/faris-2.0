# BLK Users — Production Deployment & Handover Guide

Last updated: 2026-11-24. Read fully before deploying.

## 1. Architecture summary

- **Staff app**: `staff-app` — Next.js 15.5 (port 3300, HTTPS for camera access).
- **Admin app**: `admin-app` — Next.js 15.5 (port 3220), proxies staff API via `/backend/*`.
- **Face service**: `face-service` — Python FastAPI (port 8000, SFace embeddings).
- **Database**: PostgreSQL — Neon (production data), local `thirdeye` (dev).
- **Audio pipeline STT**: Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo`.
- **Text AI**: Gemini `gemini-3.5-flash-lite` (language ID, EN/AR translations,
  per-recording AI report). Transcription model: `gemini-3.5-transcribe`
  (Files API + Interactions API) — kept as fallback if Cloudflare is unconfigured.

## 2. Required environment variables (`staff-app/.env.local` / Vercel project env)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon PostgreSQL (UNPOOLED endpoint) |
| `GEMINI_API_KEY` | Google Gemini server-side key |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` |
| `GEMINI_TRANSCRIPTION_MODEL` | `gemini-3.5-transcribe` (fallback STT) |
| `GEMINI_API_VERSION` | `v1beta` |
| `CLOUDFLARE_ACCOUNT_ID` | Workers AI account |
| `CLOUDFLARE_API_TOKEN` | Workers AI token (STT) |
| `CLOUDFLARE_STT_MODEL` | `@cf/openai/whisper-large-v3-turbo` |
| `AUTH_SECRET` | JWT signing (admin + staff sessions) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | initial admin provisioning only |
| `NEXT_PUBLIC_APP_URL` | public base URL |

`admin-app/.env.local`: `AUTH_SECRET` (same value) + admin credentials for
seeding. The dev script sets `NODE_EXTRA_CA_CERTS` for the HTTPS proxy.

## 3. Database migrations (applied)

- `attachments.optimized_path` — lossless WebP derivative (display only).
- `users.admin_token_version` — admin session invalidation on password change.
- `audio_processing` — per-recording Gemini results (UNIQUE audio_log_id).

All present in `schema.sql`; apply on a new database with:
`psql "$DATABASE_URL" -f schema.sql`

## 4. Startup commands (local / LAN dev)

```bash
# Face service
cd face-service
set DATABASE_URL=<staff .env.local value>
venv\Scripts\python.exe app.py          # 0.0.0.0:8000

# Staff app (HTTPS + auto certs for current LAN IP)
cd staff-app
npm run dev:lan:win                     # 0.0.0.0:3300 HTTPS

# Admin app
cd admin-app
npm run dev:lan                         # 0.0.0.0:3220
```

Note: the LAN IP rotates (hotspot DHCP). Restart `dev:lan:win` after any
rotation — certificates regenerate automatically. The staff root CA
(`certs/blk-rootCA.pem`) is now REUSED across restarts, so the installed
iPhone profile stays valid.

## 5. Production deployment steps

1. Deploy the staff app to Vercel (or Node host) with all env vars above.
2. Run `schema.sql` migrations against the production database.
3. Deploy the admin app with `AUTH_SECRET` + its database URL; ensure its
   `/backend` rewrite targets the staff app over **properly certified**
   HTTPS (remove the dev TLS bypass — it is dev-only and lives in
   `admin-app/next.config.mjs`).
4. Production staff serving must use a real CA-signed certificate; the
   self-signed LAN setup is LAN-only.
5. Seed the initial admin: start once, log in with `ADMIN_EMAIL`/
   `ADMIN_PASSWORD`, complete the forced password change.
6. Keep `GEMINI_API_KEY` and Cloudflare vars set — production disables
   simulated processing by code (`NODE_ENV=production` guard).

## 6. Background processing on Vercel — ACTUAL BEHAVIOUR (verified empirically)

**The pipeline does NOT advance on its own.** Verified by test: a job left
`pending` for 90 seconds with zero HTTP requests did not change. Progress
happens ONLY when a request drives it:

1. **Admin dashboard polling** — while the admin has a report open, the UI
   POSTs every 3 s; each POST advances ONE stage. Closing the browser
   stops progress at the current stage (all completed stages persist).
2. **Vercel Cron** — `vercel.json` defines an hourly cron hitting
   `/api/admin/audio-processing/cron`, which advances up to 5 jobs per
   invocation. The endpoint requires `CRON_SECRET` (Vercel sends
   `Authorization: Bearer $CRON_SECRET` automatically when that env var
   is set on the project).
   ⚠ **Plan limitation**: Vercel Cron on the Hobby plan runs at most
   ONCE PER DAY — pending jobs would advance one stage per day. For
   near-real-time background processing a Pro plan (per-minute crons)
   or an external scheduler hitting the cron endpoint is required.

Quota-exhausted jobs return to `pending` automatically and resume on the
next drive — no infinite retry loops, no paid Cloudflare billing.

## 7. Security model

- Admin JWTs carry `tokenVersion`; every password change bumps
  `users.admin_token_version`, instantly invalidating prior sessions.
- All `/api/admin/*` endpoints require the admin JWT (edge middleware +
  in-route DB version check).
- Staff app and face service never expose keys; Gemini/Cloudflare calls
  are server-side only.
- Admin password (post-rotation): **stored in the admin's own records** —
  rotate again before production go-live.

## 8. Language validation status (final, evidence-based)

| Language | Sample source | Native-script transcription | Language detection | EN / AR translation | AI report | Verdict |
|---|---|---|---|---|---|---|
| English | Synthetic (espeak) | ✅ verbatim | ✅ en (99.9%) | ✅ | ✅ | ✅ PASS (synthetic; genuine-human validation pending) |
| Hindi | ✅ Genuine (Archive.org: Hindi political address) | ✅ Devanagari, near-verbatim | ✅ hi | ✅ | ✅ | ✅ PASS |
| Arabic | ✅ Genuine (Archive.org: Arabic recitation) | ✅ Arabic script | ✅ ar | ✅ | ✅ | ✅ PASS |
| Malayalam | ✅ Genuine human (OpenSLR SLR63 IndicTTS, CC licensed) | ⚠ Phonetic match but written in TAMIL script (Whisper ml→ta script confusion) | ⚠ detected ta | ✅ phonetic EN/AR | ✅ | ⚠ PARTIAL FAIL — wrong script |
| Tamil | ✅ Genuine human (OpenSLR SLR65 IndicTTS) | ✅ Tamil script, ~90% word accuracy (minor errors) | ✅ ta | ✅ | ✅ | ✅ PASS (minor WER) |
| Telugu | ✅ Genuine human (OpenSLR SLR66 IndicTTS) | ⚠ Phonetic match but written in TAMIL script (Whisper te→ta confusion) | ⚠ detected ta | ✅ phonetic EN/AR | ✅ | ⚠ PARTIAL FAIL — wrong script |

Sources: OpenSLR SLR63/65/66 (IndicTTS, IIT Madras, CC-licensed,
`openslr.org/resources/63|65|66`), Archive.org items (Hindi address,
Arabic recitation). Sample WAVs + human reference transcripts:
`staff-app/test-samples/*-human.wav` / `*-reference.txt`.

Known model limitation: Whisper large-v3-turbo confuses Malayalam and
Telugu with Tamil script (phonetic content is preserved; the EN/AR
translations still convey the spoken meaning). This is a provider-model
limitation, not a pipeline defect — the pipeline does not force a
language and preserves whatever the model produced.
