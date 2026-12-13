"""
BLK Kuwait — Face Recognition Service (BLK Users)
=====================================

Stack: Python 3.11+ · FastAPI · OpenCV (YuNet face detector + SFace
recognizer, the InsightFace-family SFace model) · local PostgreSQL.

What it does:
  • Detects faces in images (YuNet, CPU, millisecond-fast).
  • Produces 128-d face embeddings (SFace) for recognition.
  • Recognises known people with the policy in matching.py: one score per
    person, multi-frame agreement, a strict accept score and a margin over
    the runner-up, with explicit "uncertain" / "no match" outcomes.
  • Designed for the real-time camera flow: the web app grabs frames and
    POSTs them here; responses are millisecond-scale on CPU.

Run:
    pip install -r requirements.txt
    set DATABASE_URL=postgresql://postgres:apple123@localhost:5432/thirdeye
    python app.py            → http://localhost:8000
"""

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

from matching import DEFAULT_POLICY, Gallery, decide  # noqa: E402

# Kept for /health and older clients; the real decision is matching.decide().
MATCH_THRESHOLD = DEFAULT_POLICY.accept

# Image-quality gates (uncalibrated defaults — tune with eval_faces.py).
MIN_FACE_RATIO = float(os.environ.get("FACE_MIN_FACE_RATIO", "0.16"))  # face width / frame width
MAX_FACE_RATIO = float(os.environ.get("FACE_MAX_FACE_RATIO", "0.90"))
MIN_SHARPNESS = float(os.environ.get("FACE_MIN_SHARPNESS", "25"))  # Laplacian variance, 112px crop
MIN_LUMA = float(os.environ.get("FACE_MIN_LUMA", "55"))
MAX_LUMA = float(os.environ.get("FACE_MAX_LUMA", "205"))
MAX_YAW = float(os.environ.get("FACE_MAX_YAW", "0.38"))  # |nose offset| / inter-eye distance
GALLERY_TTL_S = float(os.environ.get("FACE_GALLERY_TTL", "30"))
MAX_BURST = 3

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
_download(RECOGNIZER_URL, RECOGNIZER_PATH)

_detector = cv2.FaceDetectorYN.create(str(DETECTOR_PATH), "", (320, 320), 0.9)
_recognizer = cv2.FaceRecognizerSF.create(str(RECOGNIZER_PATH), "")
_recognizer_lock = threading.Lock()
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

import time  # noqa: E402


def decode_image(data: bytes) -> np.ndarray | None:
    """Decodes raw image bytes into a BGR ndarray."""
    arr = np.frombuffer(data, dtype=np.uint8)
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def detect_faces(img: np.ndarray) -> list[np.ndarray]:
    """All YuNet faces, largest first. Caller must NOT hold the lock."""
    h, w = img.shape[:2]
    with _detector_lock:
        _detector.setInputSize((w, h))
        ok, faces = _detector.detect(img)
    if not ok or faces is None or len(faces) == 0:
        return []
    return sorted(faces, key=lambda f: f[2] * f[3], reverse=True)


def largest_face(img: np.ndarray) -> np.ndarray | None:
    faces = detect_faces(img)
    return faces[0] if faces else None


def face_quality(img: np.ndarray, faces: list[np.ndarray], live: bool = False) -> list[str]:
    """
    Reasons the largest face is not good enough to identify (empty = fine).
    Plain RGB heuristics: size, sharpness, exposure, head turn, 2nd face.
    `live=True` (the /detect guidance on a small, viewport-cropped frame)
    skips size and sharpness, which only mean something on the square
    frame that /verify receives; the on-screen guide already handles size.
    """
    issues: list[str] = []
    f = faces[0]
    ih, iw = img.shape[:2]
    ratio = float(f[2]) / iw
    if not live:
        if ratio < MIN_FACE_RATIO:
            issues.append("too_far")
        elif ratio > MAX_FACE_RATIO:
            issues.append("too_close")
    if len(faces) > 1 and float(faces[1][2] * faces[1][3]) >= 0.5 * float(f[2] * f[3]) and float(faces[1][14]) >= 0.9:
        issues.append("multiple_faces")

    x0, y0 = max(int(f[0]), 0), max(int(f[1]), 0)
    x1, y1 = min(int(f[0] + f[2]), iw), min(int(f[1] + f[3]), ih)
    if x1 - x0 < 8 or y1 - y0 < 8:
        return issues + ["too_far"]
    gray = cv2.cvtColor(img[y0:y1, x0:x1], cv2.COLOR_BGR2GRAY)
    gray = cv2.resize(gray, (112, 112), interpolation=cv2.INTER_AREA)
    luma = float(gray.mean())
    if luma < MIN_LUMA:
        issues.append("too_dark")
    elif luma > MAX_LUMA:
        issues.append("too_bright")
    if not live and float(cv2.Laplacian(gray, cv2.CV_64F).var()) < MIN_SHARPNESS:
        issues.append("blurry")

    # YuNet row: 4-5 right eye, 6-7 left eye, 8-9 nose tip.
    eye_r, eye_l, nose = f[4:6], f[6:8], f[8:10]
    eye_dist = float(np.linalg.norm(eye_l - eye_r))
    if eye_dist > 1:
        mid_x = float((eye_r[0] + eye_l[0]) / 2)
        if abs(float(nose[0]) - mid_x) / eye_dist > MAX_YAW:
            issues.append("turn_head")
    return issues


def align(img: np.ndarray, face: np.ndarray) -> np.ndarray:
    with _recognizer_lock:
        return _recognizer.alignCrop(img, face)


def embed(aligned: np.ndarray) -> np.ndarray:
    """128-d L2-normalised embedding for an aligned face crop."""
    with _recognizer_lock:
        vec = _recognizer.feature(aligned).flatten().astype(np.float32)
    norm = np.linalg.norm(vec)
    return vec / norm if norm > 0 else vec


def prepare(data: bytes):
    """bytes -> (issues, embedding|None, face_found). Mirrors selfie frames
    first so they match the stored (un-mirrored) enrolment convention."""
    img = decode_image(data)
    if img is None:
        return [], None, False
    img = cv2.flip(img, 1)
    faces = detect_faces(img)
    if not faces:
        return [], None, False
    issues = face_quality(img, faces)
    if issues:
        return issues, None, True
    return [], embed(align(img, faces[0])), True


# ------------------------------------------------------- gallery (cached) ---

_gallery_lock = threading.Lock()
_gallery: Gallery | None = None
_gallery_at = 0.0


def _connect():
    # Neon's pooler rejects startup parameters in `options`; its default
    # search_path already resolves unqualified names to `public`, so the
    # pin is only applied for local (non-SSL) connections.
    if "sslmode=" in DATABASE_URL:
        return psycopg.connect(DATABASE_URL)
    return psycopg.connect(DATABASE_URL, options="-c search_path=public")


def load_gallery(force: bool = False) -> Gallery:
    """Enrolled templates grouped per person, cached for GALLERY_TTL_S."""
    global _gallery, _gallery_at
    with _gallery_lock:
        if not force and _gallery is not None and time.monotonic() - _gallery_at < GALLERY_TTL_S:
            return _gallery
        with _connect() as conn:
            rows = conn.execute(
                """
                SELECT id, name, face_embedding, face_embeddings
                FROM users
                WHERE role = 'labor' AND removed_at IS NULL
                  AND (face_embeddings IS NOT NULL OR face_embedding IS NOT NULL)
                """
            ).fetchall()
        g = Gallery()
        for user_id, name, single, multi in rows:
            vecs = []
            if multi:
                vecs.extend(v for v in multi if isinstance(v, list) and v)
            if isinstance(single, list) and single:
                vecs.append(single)
            # `face_embedding` is the first of `face_embeddings`; drop the
            # duplicate so the same capture is not counted twice.
            uniq: list[list[float]] = []
            for v in vecs:
                if not any(v == u for u in uniq):
                    uniq.append(v)
            g.add(user_id, name, [np.array(v, dtype=np.float32) for v in uniq])
        _gallery, _gallery_at = g, time.monotonic()
        return g


# ---------------------------------------------------------------- routes ---


class EmbedResponse(BaseModel):
    faceFound: bool
    embedding: list[float] | None = None
    issues: list[str] = []


class VerifyResponse(BaseModel):
    faceFound: bool
    matched: bool = False
    # match | uncertain | no_match | no_face | poor_quality
    status: str = "no_face"
    issues: list[str] = []
    userId: int | None = None
    name: str | None = None  # only ever set when status == "match"
    similarity: float | None = None
    threshold: float = MATCH_THRESHOLD
    frames: int = 0


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "blk-users-face",
        "accept": DEFAULT_POLICY.accept,
        "floor": DEFAULT_POLICY.floor,
        "margin": DEFAULT_POLICY.margin,
    }


@app.post("/embed", response_model=EmbedResponse)
def embed_image(file: UploadFile = File(...)):
    """
    Enrolment: the embedding is returned only when the capture passes the
    same quality gates as verification, so weak images never become templates.
    """
    issues, vec, found = prepare(file.file.read())
    if not found:
        return EmbedResponse(faceFound=False)
    if vec is None:
        return EmbedResponse(faceFound=True, issues=issues)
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
    issues: list[str] = []


@app.post("/detect", response_model=DetectResponse)
def detect_face(file: UploadFile = File(...)):
    """
    Live positioning for the selfie screen: YuNet box + quality guidance
    (distance, light, sharpness, head turn, second face). No embedding is
    computed and the database is never touched — a detection never
    identifies anyone. Frames arrive un-mirrored, same as /verify.
    """
    img = decode_image(file.file.read())
    if img is None:
        return DetectResponse(faceFound=False)
    faces = detect_faces(img)
    if not faces:
        return DetectResponse(faceFound=False)
    f = faces[0]
    return DetectResponse(
        faceFound=True,
        face=FaceBox(x=float(f[0]), y=float(f[1]), w=float(f[2]), h=float(f[3]), score=float(f[14])),
        issues=face_quality(img, faces, live=True),
    )


@app.post("/verify", response_model=VerifyResponse)
def verify_face(
    file: UploadFile = File(...),
    file2: UploadFile | None = File(None),
    file3: UploadFile | None = File(None),
):
    """
    Identification from one frame or a short burst (file, file2, file3).
    Outcomes: match / uncertain / no_match, plus no_face / poor_quality with
    guidance. A name is returned ONLY for a confident match.
    """
    blobs = [u.file.read() for u in (file, file2, file3) if u is not None][:MAX_BURST]
    embs: list[np.ndarray] = []
    seen_face = False
    issues_all: list[str] = []
    for data in blobs:
        issues, vec, found = prepare(data)
        seen_face = seen_face or found
        if vec is not None:
            embs.append(vec)
        else:
            issues_all.extend(i for i in issues if i not in issues_all)
    if not seen_face:
        return VerifyResponse(faceFound=False, status="no_face")
    if not embs:
        return VerifyResponse(faceFound=True, status="poor_quality", issues=issues_all)

    gallery = load_gallery()
    d = decide(embs, gallery)
    matched = d.status == "match"
    name = gallery.people[d.user_id][0] if matched and d.user_id is not None else None
    return VerifyResponse(
        faceFound=True,
        matched=matched,
        status=d.status,
        userId=d.user_id if matched else None,
        name=name,
        similarity=round(max(d.score, 0.0), 4),
        frames=d.frames,
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=PORT)
