/**
 * URL of the Python face recognition service (FastAPI + OpenCV SFace).
 * On Vercel the service binding injects FACE_SERVICE_URL at runtime.
 * The localhost fallback exists for local development only: in a hosted
 * production/preview runtime there is no face service on localhost, so
 * the proxy answers 503 clearly instead of hanging on a dead connection.
 */
const CONFIGURED = process.env.FACE_SERVICE_URL;
export const FACE_SERVICE_URL =
  CONFIGURED ??
  (process.env.NODE_ENV === "production" ? undefined : "http://localhost:8000");
