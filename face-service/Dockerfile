# BLK Users — Face Recognition Service (FastAPI + OpenCV)
# Includes OpenCV's native dependencies (libGL / glib) required by
# cv2 on slim Debian images, and bundles the YuNet/SFace ONNX models.

FROM python:3.11-slim

# OpenCV runtime native libraries.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py matching.py ./
COPY models ./models

# Render injects PORT; the app reads FACE_SERVICE_PORT.
ENV FACE_SERVICE_PORT=8000
EXPOSE 8000

CMD ["sh", "-c", "FACE_SERVICE_PORT=${PORT:-8000} python app.py"]
