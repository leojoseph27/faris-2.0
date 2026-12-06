"""
BLK Kuwait — Face Recognition Service (BLK Users)
=====================================

Stack: Python 3.11+ · FastAPI · OpenCV (YuNet face detector + SFace
recognizer, the InsightFace-family SFace model) · local PostgreSQL.

What it does:
  • Detects faces in images (YuNet, CPU, millisecond-fast).
  • Produces 128-d face embeddings (SFace) for recognition.
  • Recognises known people by comparing an incoming face against every
    embedding stored in the BLK Users `users` table (cosine similarity,
    threshold 0.363 — the value recommended for SFace).
  • Designed for the real-time camera flow: the web app grabs frames and
    POSTs them here; responses are millisecond-scale on CPU.

Run:
    pip install -r requirements.txt
    set DATABASE_URL=postgresql://postgres:apple123@localhost:5432/thirdeye
    python app.py            → http://localhost:8000
"""

import io
import os
import threading
import urllib.request
from pathlib import Path

import cv2
import numpy as np
import psycopg
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# ---------------------------------------------------------------- config ---

DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://postgres:apple123@localhost:5432/thirdeye",
)
PORT = int(os.environ.get("FACE_SERVICE_PORT", "8000"))

# OpenCV Zoo model files — cached in a WRITABLE directory (serverless
# platforms like Vercel have a read-only app dir; set FACE_MODELS_DIR
# to /tmp/models there).
MODELS_DIR = Path(os.environ.get("FACE_MODELS_DIR", str(Path(__file__).parent / "models")))
DETECTOR_URL = (
    "https://github.com/opencv/opencv_zoo/raw/main/models/"
    "face_detection_yunet/face_detection_yunet_2023mar.onnx"
)
RECOGNIZER_URL = (
    "https://github.com/opencv/opencv_zoo/raw/main/models/"
    "face_recognition_sface/face_recognition_sface_2021dec.onnx"
)
DETECTOR_PATH = MODELS_DIR / "face_detection_yunet_2023mar.onnx"
RECOGNIZER_PATH = MODELS_DIR / "face_recognition_sface_2021dec.onnx"

# SFace recommended cosine similarity threshold.
MATCH_THRESHOLD = 0.363

# ------------------------------------------------------------- model setup ---

MODELS_DIR.mkdir(exist_ok=True)


def _download(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        return
    print(f"[face-service] downloading {dest.name} …")
    with urllib.request.urlopen(url) as resp, open(dest, "wb") as f:
        f.write(resp.read())
    print(f"[face-service] saved {dest.name}")


_download(DETECTOR_URL, DETECTOR_PATH)
_download(RECOGNIZER_PATH, RECOGNIZER_PATH)

_detector = cv2.FaceDetectorYN.create(str(DETECTOR_PATH), "", (320, 320), 0.9)
_recognizer = cv2.FaceRecognizerSF.create(str(RECOGNIZER_PATH), "")
# The detector is a single shared instance and setInputSize()/detect() are
# not thread-safe; FastAPI runs sync handlers on a thread pool, so live
# detection polling from several devices must take turns.
_detector_lock = threading.Lock()

app = FastAPI(title="BLK Kuwait — Face Recognition Service (BLK Users)")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # local deployment; tighten for production
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------------------- helpers ---


def decode_image(data: bytes) -> np.ndarray | None:
    """Decodes raw image bytes into a BGR ndarray."""
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    return img


def detect_and_align(img: np.ndarray) -> np.ndarray | None:
    """
    Finds the largest face in the frame and returns the 112×112 aligned
    crop SFace expects. Mirrors horizontally first so selfie captures
    (already mirrored in the browser) match stored un-mirrored faces.
    """
    img = cv2.flip(img, 1)  # unify mirrored selfie frames
    with _detector_lock:
        face = largest_face(img)
        if face is None:
            return None
        aligned = _recognizer.alignCrop(img, face)
    return aligned


def largest_face(img: np.ndarray) -> np.ndarray | None:
    """
    YuNet detection on the image as sent. Returns the largest face row
    [x, y, w, h, …landmarks…, score] in image pixel coordinates, or None.
    Caller holds `_detector_lock`.
    """
    h, w = img.shape[:2]
    _detector.setInputSize((w, h))
    ok, faces = _detector.detect(img)
    if not ok or faces is None or len(faces) == 0:
        return None
    # largest face = the subject
    return max(faces, key=lambda f: f[2] * f[3])


def embed(aligned: np.ndarray) -> np.ndarray:
    """128-d unit-scale embedding for an aligned face crop."""
    vec = _recognizer.feature(aligned).flatten().astype(np.float32)
    norm = np.linalg.norm(vec)
    return vec / norm if norm > 0 else vec


def load_known_faces():
    """Fetches every enrolled embedding from the BLK Users database."""
    known = []
    # Neon's pooler rejects startup parameters in `options`; its default
    # search_path already resolves unqualified names to `public`, so the
    # pin is only applied for local (non-SSL) connections.
    if "sslmode=" in DATABASE_URL:
        conn_ctx = psycopg.connect(DATABASE_URL)
    else:
        conn_ctx = psycopg.connect(DATABASE_URL, options="-c search_path=public")
    with conn_ctx as conn:
        rows = conn.execute(
            """
            SELECT id, name, face_embedding, face_embeddings
            FROM users
            WHERE role = 'labor'
              AND (face_embeddings IS NOT NULL OR face_embedding IS NOT NULL)
            """
        ).fetchall()
    for user_id, name, single, multi in rows:
        vectors = []
        if multi:
            vectors.extend(v for v in multi if isinstance(v, list) and len(v) > 0)
        if isinstance(single, list) and len(single) > 0:
            vectors.append(single)
        for vec in vectors:
            known.append({"user_id": user_id, "name": name, "embedding": np.array(vec, dtype=np.float32)})
    return known


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    denom = np.linalg.norm(a) * np.linalg.norm(b)
    return float(np.dot(a, b) / denom) if denom > 0 else 0.0


# ---------------------------------------------------------------- routes ---


class EmbedResponse(BaseModel):
    faceFound: bool
    embedding: list[float] | None = None


class VerifyResponse(BaseModel):
    faceFound: bool
    matched: bool = False  # omitted on the no-face path without this default
    userId: int | None = None
    name: str | None = None
    similarity: float | None = None
    threshold: float = MATCH_THRESHOLD


@app.get("/health")
def health():
    return {"status": "ok", "service": "blk-users-face", "threshold": MATCH_THRESHOLD}


@app.post("/embed", response_model=EmbedResponse)
def embed_image(file: UploadFile = File(...)):
    """Detects a face in the image and returns its 128-d embedding."""
    print("[/embed] request received")
    data = file.file.read()
    print(f"[/embed] bytes={len(data)}")
    img = decode_image(data)
    if img is None:
        return EmbedResponse(faceFound=False)
    aligned = detect_and_align(img)
    if aligned is None:
        return EmbedResponse(faceFound=False)
    vec = embed(aligned)
    return EmbedResponse(faceFound=True, embedding=[float(v) for v in vec])


class FaceBox(BaseModel):
    x: float
    y: float
    w: float
    h: float
    score: float


class DetectResponse(BaseModel):
    faceFound: bool
    face: FaceBox | None = None


@app.post("/detect", response_model=DetectResponse)
def detect_face(file: UploadFile = File(...)):
    """
    Live face detection for the staff selfie screen: runs the same YuNet
    detector the verify path uses and returns the largest face box in the
    coordinates of the image as sent. No embedding is computed and the
    database is never touched — a detection never identifies anyone.
    """
    img = decode_image(file.file.read())
    if img is None:
        return DetectResponse(faceFound=False)
    with _detector_lock:
        face = largest_face(img)
    if face is None:
        return DetectResponse(faceFound=False)
    return DetectResponse(
        faceFound=True,
        face=FaceBox(
            x=float(face[0]),
            y=float(face[1]),
            w=float(face[2]),
            h=float(face[3]),
            score=float(face[14]),
        ),
    )


@app.post("/verify", response_model=VerifyResponse)
def verify_face(file: UploadFile = File(...)):
    """
    Real-time recognition: detects the face, embeds it, and matches it
    against every enrolled staff member in the database.
    """
    data = file.file.read()
    img = decode_image(data)
    if img is None:
        return VerifyResponse(faceFound=False)
    aligned = detect_and_align(img)
    if aligned is None:
        return VerifyResponse(faceFound=False)

    incoming = embed(aligned)
    best_name, best_user, best_sim = None, None, -1.0
    for known in load_known_faces():
        if known["embedding"].shape != incoming.shape:
            continue  # incompatible embedding generation — skip safely
        sim = cosine(incoming, known["embedding"])
        if sim > best_sim:
            best_sim, best_name, best_user = sim, known["name"], known["user_id"]

    matched = best_user is not None and best_sim >= MATCH_THRESHOLD
    return VerifyResponse(
        faceFound=True,
        matched=matched,
        userId=best_user if matched else None,
        name=best_name if matched else None,
        similarity=round(max(best_sim, 0.0), 4),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=PORT)
