-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- Migration 003: Admin authentication & role-based access control.
-- Adds admin role, email/password identity fields, and a geocode-free
-- auth surface. Existing staff rows are untouched.

-- Allow the 'admin' role alongside labor/manager.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('labor', 'manager', 'admin'));

-- Admin identity: unique email + bcrypt password hash (never plaintext).
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS password_hash TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
