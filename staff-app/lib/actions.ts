"use server";

import { promises as fs } from "fs";
import path from "path";
import pool from "@/lib/db";
import { TASK_ENDED_ERROR, taskIsActive } from "@/lib/taskLifecycle";
import { resolveStaff, type StaffIdentity } from "@/lib/staffAuth";

/**
 * Server-side data access for BLK Users (full staff workflow).
 * Media files live in /public/uploads; only relative paths are stored.
 *
 * Authorization (Part 16): every action resolves the caller from the
 * httpOnly staff-session cookie — a userId sent by the browser is ignored
 * — and only acts on rows the signed-in member owns. Another member's row
 * behaves as if it did not exist.
 */

/** The signed-in member, or null (the action then reports not found). */
async function currentStaff(): Promise<StaffIdentity | null> {
  const auth = await resolveStaff();
  return auth.ok ? auth.staff : null;
}

/** True when the row (attachment or audio log) belongs to the member's task. */
async function ownsRow(
  table: "attachments" | "audio_logs",
  rowId: number,
  staffId: number,
): Promise<boolean> {
  if (!Number.isInteger(rowId) || rowId <= 0) return false;
  const res = await pool.query(
    `SELECT 1 FROM ${table} x JOIN tasks k ON k.id = x.task_id
     WHERE x.id = $1 AND k.labor_id = $2 LIMIT 1`,
    [rowId, staffId],
  );
  return res.rows.length > 0;
}

/**
 * Server-side data access for BLK Users (full staff workflow).
 * Media files live in /public/uploads; only relative paths are stored.
 */

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

/* ------------------------------------------------------------------ */
/* Shared types (consumed by client components).                       */
/* ------------------------------------------------------------------ */

export interface UiAttachment {
  id: string;
  kind: "photo" | "video";
  url: string;
  duration?: number;
}

export interface UiAudioLog {
  id: string;
  url: string;
  duration: number;
}

export interface SessionState {
  user: { id: number; name: string; photoPath: string | null };
  /** Latest task for this user (any status); null when none exists. */
  task: {
    id: number;
    status: "active" | "completed";
    startedAt: string; // ISO
    endedAt: string | null;
    startLocation: { lat: number; lng: number };
    endLocation: { lat: number; lng: number } | null;
    /** The Superadmin ended this task; the device could not record anything after it. */
    endedByAdmin: boolean;
  } | null;
  attachments: UiAttachment[];
  audio: UiAudioLog[];
}

/* ------------------------------------------------------------------ */
/* Identification.                                                     */
/* ------------------------------------------------------------------ */

export interface MatchResult {
  matched: boolean;
  userId?: number;
  name?: string;
  similarity?: number;
}

/**
 * Verifies an embedding against every stored embedding of every enrolled
 * user (each user has up to three). Returns the single best match; the
 * client enforces the 0.80 cosine threshold.
 */
export async function verifyFace(embedding: number[]): Promise<MatchResult> {
  if (!Array.isArray(embedding) || embedding.length === 0)
    return { matched: false };

  const res = await pool.query(
    `SELECT id, name, face_embeddings, face_embedding
     FROM users WHERE role = 'labor'
     AND (face_embeddings IS NOT NULL OR face_embedding IS NOT NULL)`,
  );
  console.log(`[verifyFace] enrolled users with embeddings: ${res.rows.length}`);

  let bestSimilarity = 0;
  let best: { id: number; name: string } | null = null;

  for (const row of res.rows) {
    const candidates: number[][] = [];
    if (Array.isArray(row.face_embeddings)) {
      for (const e of row.face_embeddings) {
        if (Array.isArray(e) && e.length > 0) candidates.push(e);
      }
    }
    if (Array.isArray(row.face_embedding)) candidates.push(row.face_embedding);

    for (const known of candidates) {
      const sim = cosineSimilarity(embedding, known);
      if (sim > bestSimilarity) {
        bestSimilarity = sim;
        best = { id: row.id, name: row.name };
      }
    }
  }

  console.log(
    `[verifyFace] best similarity: ${bestSimilarity.toFixed(3)} — ` +
      (best ? `matched "${best.name}" (id ${best.id})` : "no match"),
  );

  if (!best) return { matched: false };
  return {
    matched: true,
    userId: best.id,
    name: best.name,
    similarity: bestSimilarity,
  };
}

/* ------------------------------------------------------------------ */
/* Task lifecycle.                                                     */
/* ------------------------------------------------------------------ */

export type StartTaskResult =
  | { ok: true; taskId: number; startedAt: string }
  | {
      ok: false;
      /** Why the task could not be started (no task row is created). */
      reason?: "account_unavailable" | "department_unavailable";
    };

/**
 * Starts a task for a staff member and stamps it with that member's
 * department, so every attachment, recording and report of the task belongs
 * to the department it was performed under.
 *
 * The task is only created when the member can currently work: an existing
 * staff account that has not been removed, assigned to an ACTIVE
 * department. A member whose department was deleted (archived) therefore
 * cannot start a new task, while a task already in progress can still be
 * finished. The check lives in the INSERT itself, so it cannot be bypassed
 * by calling this action directly.
 */
export async function startTask(
  userId: number,
  lat: number,
  lng: number,
  /** Staff-entered task number (validated non-empty by the caller). */
  taskNumber: string,
): Promise<StartTaskResult> {
  const trimmedNumber = taskNumber.trim();
  if (!trimmedNumber) return { ok: false };
  try {
    const res = await pool.query(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, task_number, department_id)
       SELECT u.id, 'active', $2::jsonb, now(), $3, u.department_id
       FROM users u
       JOIN departments d ON d.id = u.department_id AND d.status = 'active'
       WHERE u.id = $1 AND u.role = 'labor' AND u.removed_at IS NULL
       RETURNING id, start_time`,
      [userId, JSON.stringify({ lat, lng }), trimmedNumber],
    );
    if (!res.rows.length) {
      return { ok: false, reason: await startRefusalReason(userId) };
    }
    return {
      ok: true,
      taskId: res.rows[0].id as number,
      startedAt: new Date(res.rows[0].start_time).toISOString(),
    };
  } catch (e) {
    // Race/double-submit: a unique index guarantees at most one active
    // task per labor — return the existing one instead of erroring.
    if ((e as { code?: string }).code === "23505") {
      const existing = await pool.query(
        `SELECT id, start_time FROM tasks
         WHERE labor_id = $1 AND status = 'active' LIMIT 1`,
        [userId],
      );
      if (existing.rows[0]) {
        return {
          ok: true,
          taskId: existing.rows[0].id as number,
          startedAt: new Date(existing.rows[0].start_time).toISOString(),
        };
      }
    }
    throw e;
  }
}

/** Why startTask refused: distinguishes an archived department from a removed account. */
async function startRefusalReason(
  userId: number,
): Promise<"account_unavailable" | "department_unavailable"> {
  try {
    const res = await pool.query(
      `SELECT u.department_id, d.status AS department_status
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.id = $1 AND u.role = 'labor' AND u.removed_at IS NULL`,
      [userId],
    );
    return res.rows.length ? "department_unavailable" : "account_unavailable";
  } catch {
    return "account_unavailable";
  }
}

export type EndTaskResult =
  | { ok: true; endedAt: string | null; endedByAdmin: boolean }
  | { ok: false; error: string };

/**
 * Ends a task from the staff member's device. It only applies while the
 * task is still running: if the Superadmin already stopped it, the stored
 * end (status and end time) is kept and returned as it is — never
 * overwritten with a later one.
 */
export async function endTask(
  taskId: number,
  lat: number,
  lng: number,
): Promise<EndTaskResult> {
  const res = await pool.query(
    `UPDATE tasks
     SET status = 'completed', end_location = $2::jsonb, end_time = now()
     WHERE id = $1 AND status = 'active'
     RETURNING end_time`,
    [taskId, JSON.stringify({ lat, lng })],
  );
  if (res.rows[0]) {
    return { ok: true, endedAt: new Date(res.rows[0].end_time).toISOString(), endedByAdmin: false };
  }
  // Nothing was updated: the task had already ended, or does not exist.
  const cur = await pool.query(
    `SELECT end_time, ended_by_admin_id FROM tasks WHERE id = $1`,
    [taskId],
  );
  if (!cur.rows[0]) return { ok: false, error: "Task not found." };
  return {
    ok: true,
    endedAt: cur.rows[0].end_time
      ? new Date(cur.rows[0].end_time).toISOString()
      : null,
    endedByAdmin: cur.rows[0].ended_by_admin_id != null,
  };
}

/* ------------------------------------------------------------------ */
/* Attachments (photos + videos).                                      */
/* ------------------------------------------------------------------ */

export interface SavedAttachment {
  id: string;
  kind: "photo" | "video";
  url: string;
  duration?: number;
}

export async function saveAttachment(
  taskId: number,
  formData: FormData,
): Promise<{ ok: boolean; attachment?: SavedAttachment; error?: string }> {
  const staff = await currentStaff();
  if (!staff) return { ok: false, error: "Not signed in." };
  const own = await pool.query(
    `SELECT 1 FROM tasks WHERE id = $1 AND labor_id = $2 AND status = 'active' LIMIT 1`,
    [taskId, staff.userId],
  );
  if (!own.rows.length) {
    // Ended or somebody else's task: the latter is "not found"-like.
    return { ok: false, error: TASK_ENDED_ERROR };
  }
  const file = formData.get("file") as File | null;
  const kind = (formData.get("kind") as string) === "video" ? "video" : "photo";
  const durationRaw = formData.get("duration");
  const duration = durationRaw ? Math.round(Number(durationRaw)) : undefined;

  if (!file || file.size === 0) return { ok: false, error: "No file received." };

  try {
    const ext = extFor(file.type, file.name);
    const fileName = `task${taskId}-${kind}-${Date.now()}.${ext}`;
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(
      path.join(UPLOAD_DIR, fileName),
      Buffer.from(await file.arrayBuffer()),
    );
    const filePath = `/uploads/${fileName}`;

    const res = await pool.query(
      `INSERT INTO attachments (task_id, file_path, file_type, duration_secs)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [taskId, filePath, kind, duration ?? null],
    );
    return {
      ok: true,
      attachment: {
        id: String(res.rows[0].id),
        kind: kind as "photo" | "video",
        url: filePath,
        duration,
      },
    };
  } catch (e) {
    console.error("saveAttachment failed:", e);
    return { ok: false, error: "Upload failed on the server." };
  }
}

export async function deleteAttachment(id: number): Promise<{ ok: boolean }> {
  const staff = await currentStaff();
  if (!staff || !(await ownsRow("attachments", id, staff.userId))) return { ok: true };
  const res = await pool.query(
    `DELETE FROM attachments WHERE id = $1 RETURNING file_path`,
    [id],
  );
  if (res.rows[0]?.file_path) {
    try {
      await fs.unlink(
        path.join(UPLOAD_DIR, path.basename(res.rows[0].file_path as string)),
      );
    } catch {
      /* file may already be gone — row removal is what matters */
    }
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Audio logs.                                                         */
/* ------------------------------------------------------------------ */

export interface SavedAudio {
  id: string;
  url: string;
  duration: number;
}

export async function saveAudioLog(
  taskId: number,
  formData: FormData,
): Promise<{ ok: boolean; audio?: SavedAudio; error?: string }> {
  const staff = await currentStaff();
  if (!staff) return { ok: false, error: "Not signed in." };
  const own = await pool.query(
    `SELECT 1 FROM tasks WHERE id = $1 AND labor_id = $2 AND status = 'active' LIMIT 1`,
    [taskId, staff.userId],
  );
  if (!own.rows.length) {
    return { ok: false, error: TASK_ENDED_ERROR };
  }
  const file = formData.get("audio") as File | null;
  const raw = (formData.get("raw") as string) || "";
  const en = (formData.get("en") as string) || "";
  const ar = (formData.get("ar") as string) || "";
  const durationRaw = formData.get("duration");
  const duration = durationRaw ? Math.round(Number(durationRaw)) : 0;

  if (!file || file.size === 0) return { ok: false, error: "No audio received." };

  try {
    const fileName = `task${taskId}-audio-${Date.now()}.webm`;
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(
      path.join(UPLOAD_DIR, fileName),
      Buffer.from(await file.arrayBuffer()),
    );
    const filePath = `/uploads/${fileName}`;

    const res = await pool.query(
      `INSERT INTO audio_logs
         (task_id, audio_file_path, raw_transcript, english_translation,
          arabic_translation, duration_secs)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [taskId, filePath, raw, en, ar, duration],
    );
    return {
      ok: true,
      audio: { id: String(res.rows[0].id), url: filePath, duration },
    };
  } catch (e) {
    console.error("saveAudioLog failed:", e);
    return { ok: false, error: "Audio log failed on the server." };
  }
}

export async function deleteAudioLog(id: number): Promise<{ ok: boolean }> {
  const staff = await currentStaff();
  if (!staff || !(await ownsRow("audio_logs", id, staff.userId))) return { ok: true };
  await pool.query(`DELETE FROM audio_logs WHERE id = $1`, [id]);
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Session state (single call to rebuild the whole screen).            */
/* ------------------------------------------------------------------ */

export async function getSessionState(_browserUserId: number): Promise<SessionState | null> {
  // The member comes from the session cookie; the browser-sent id is
  // ignored (Part 12/16). No session → no state.
  const staff = await currentStaff();
  if (!staff) return null;
  const userRes = await pool.query(
    `SELECT id, name, photo_path FROM users WHERE id = $1`,
    [staff.userId],
  );
  if (userRes.rows.length === 0) return null;
  const u = userRes.rows[0];

  const taskRes = await pool.query(
    `SELECT id, status, start_time, end_time, start_location, end_location, ended_by_admin_id
     FROM tasks WHERE labor_id = $1 ORDER BY start_time DESC LIMIT 1`,
    [staff.userId],
  );
  const task = taskRes.rows[0]
    ? {
        id: taskRes.rows[0].id as number,
        status: taskRes.rows[0].status as "active" | "completed",
        startedAt: new Date(taskRes.rows[0].start_time).toISOString(),
        endedAt: taskRes.rows[0].end_time
          ? new Date(taskRes.rows[0].end_time).toISOString()
          : null,
        startLocation: taskRes.rows[0].start_location,
        endLocation: taskRes.rows[0].end_location ?? null,
        endedByAdmin: taskRes.rows[0].ended_by_admin_id != null,
      }
    : null;

  const attachments: UiAttachment[] = task
    ? (
        await pool.query(
          `SELECT id, file_path, optimized_path, file_type, duration_secs FROM attachments
           WHERE task_id = $1 ORDER BY id`,
          [task.id],
        )
      ).rows.map((r) => ({
        id: String(r.id),
        kind: r.file_type === "video" ? "video" : "photo",
        url: r.file_path,
        optimizedUrl: r.optimized_path ?? undefined,
        duration: r.duration_secs ?? undefined,
      }))
    : [];

  const audio: UiAudioLog[] = task
    ? (
        await pool.query(
          `SELECT id, audio_file_path, duration_secs FROM audio_logs
           WHERE task_id = $1 ORDER BY id`,
          [task.id],
        )
      ).rows.map((r) => ({
        id: String(r.id),
        url: r.audio_file_path,
        duration: r.duration_secs ?? 0,
      }))
    : [];

  return {
    user: { id: u.id, name: u.name, photoPath: u.photo_path ?? null },
    task,
    attachments,
    audio,
  };
}

/* ----------------------------- helpers ----------------------------- */

function extFor(mime: string, fallbackName: string): string {
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("mp4")) return "mp4";
  const m = fallbackName.match(/\.(\w+)$/);
  return m ? m[1] : "bin";
}

function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
