/**
 * In-memory login rate limiter (brute-force protection).
 * Keyed by email+IP; 5 failures per 10-minute window → locked with
 * Retry-After. Resets on success. Local single-process deployment.
 */

interface Attempt {
  count: number;
  windowStart: number;
  lockedUntil: number | null;
}

const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 5;
const LOCK_MS = 10 * 60 * 1000;

const buckets = new Map<string, Attempt>();

function nowMs(): number {
  return Date.now();
}

export function checkRateLimit(key: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const b = buckets.get(key);
  const now = nowMs();
  if (!b) return { allowed: true, retryAfterSec: 0 };
  if (b.lockedUntil && b.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((b.lockedUntil - now) / 1000),
    };
  }
  if (now - b.windowStart > WINDOW_MS) {
    buckets.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordFailure(key: string): { locked: boolean; retryAfterSec: number } {
  const now = nowMs();
  let b = buckets.get(key);
  if (!b || now - b.windowStart > WINDOW_MS) {
    b = { count: 0, windowStart: now, lockedUntil: null };
    buckets.set(key, b);
  }
  b.count += 1;
  if (b.count >= MAX_FAILURES) {
    b.lockedUntil = now + LOCK_MS;
    return { locked: true, retryAfterSec: Math.ceil(LOCK_MS / 1000) };
  }
  return { locked: false, retryAfterSec: 0 };
}

export function clearFailures(key: string): void {
  buckets.delete(key);
}
