-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- Migration: multi-image face registration + media durations.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS face_images JSONB,        -- [path1, path2, path3]
  ADD COLUMN IF NOT EXISTS face_embeddings JSONB;    -- [[...],[...],[...]] normalized vectors

ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS duration_secs INTEGER;    -- videos only

ALTER TABLE audio_logs
  ADD COLUMN IF NOT EXISTS duration_secs INTEGER;
