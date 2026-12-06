# BLK Kuwait — Face Recognition Service (BLK Users)

Server-side face detection, embedding and recognition for the staff
tracking system. Built with **Python + FastAPI + OpenCV** (YuNet detector
+ **SFace** recognizer — the InsightFace-family model published in the
OpenCV Zoo). Runs fully local: no cloud, no external API.

## What it does

| Endpoint | Purpose |
|---|---|
| `GET /health` | Service + threshold status |
| `POST /embed` | Image → detect face → return 128-d SFace embedding |
| `POST /verify` | Image → detect → embed → match against every enrolled staff member in PostgreSQL → best match + similarity |

## Stack & why

- **OpenCV YuNet** — millisecond CPU face detection
- **OpenCV SFace** (InsightFace-family) — 128-d embeddings, recommended
  cosine threshold **0.363**
- **FastAPI** — small, typed, async-ready API
- **PostgreSQL (psycopg)** — reads enrolled embeddings straight from the
  `users` table the staff app writes, so enrollment and recognition stay
  in perfect sync with no extra sync step

## Run

```bash
pip install -r requirements.txt
set DATABASE_URL=postgresql://postgres:apple123@localhost:5432/thirdeye
python app.py        # → http://localhost:8000
```

Model files (`face_detection_yunet_2023mar.onnx`,
`face_recognition_sface_2021dec.onnx`) download automatically on first
start and are cached in `models/`.

## Integration

The staff web app calls this service through the Next.js route
`/api/face/embed` during:

1. **Face & name registration** — each of the three poses is embedded
   server-side and stored in `users.face_embeddings`.
2. **Start Task** — the selfie frame is embedded and matched
   (`POST /verify`) together with the GPS capture; the task only starts
   when the returned similarity clears the threshold.

Mirrored selfie frames are unified inside the service, so what the
worker sees on screen matches what is stored.
