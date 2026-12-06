# BLK Users — Staff Field Reporting System

An independent labor activity monitoring system with face-verified task
check-in, media attachments, audio logging, and an admin reports
dashboard. All processing and storage is local.

> This project is not affiliated with AL-NASSIM GOLDEN GROUP or any of
> its e-commerce, ERP or other systems.

## Components

| Folder | What it is | Runs on |
|---|---|---|
| `staff-app/` | Staff mobile web app (face enrollment, task start/verify, attachments, audio, end task) + Manager view | http://localhost:3300 — `/staff` (mobile) · `/admin` (manager) |
| `admin-app/` | Desktop admin dashboard (reports, route map, gallery, transcriptions EN/AR, AI report, PDF) | http://localhost:3220 |
| `face-service/` | Python face recognition API (FastAPI + OpenCV YuNet + SFace) | http://localhost:8000 |
| `staff-app/schema.sql` | PostgreSQL schema (database `thirdeye`) | localhost:5432 |

## Quick start

1. **Database** — create the `thirdeye` database and run `staff-app/schema.sql`.
2. **Face service**
   ```bash
   cd face-service
   pip install -r requirements.txt
   set DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@localhost:5432/thirdeye
   python app.py
   ```
3. **Staff app**
   ```bash
   cd staff-app
   npm install
   npm run dev          # /staff for labor, /admin for manager
   ```
4. **Admin dashboard**
   ```bash
   cd admin-app
   npm install
   npm run dev          # proxies backend calls to :3300 via /backend
   ```

Environment templates: `staff-app/.env.example`, `admin-app/.env.local`
(backend URL), `face-service` reads `DATABASE_URL`.
