import { promises as fs } from "fs";
import path from "path";
import { checkEnrolment } from "@/lib/faceEnrolment";
import pool from "@/lib/db";
import { hashPin, isValidPin } from "@/lib/staffPin";
import {
  DEPARTMENT_MISMATCH_ERROR,
  canAccessDepartment,
  resolveDepartmentScope,
  type AdminPayload,
  type DepartmentScope,
} from "@/lib/adminGuard";
import { getActiveDepartment } from "@/lib/departments";
import { recordAudit } from "@/lib/auditLog";

/**
 * Staff creation and management, shared by the admin-only APIs under
 * /api/admin/staff. Registration is no longer reachable from the staff
 * interface — this logic lives server-side and is only invoked behind the
 * admin guard.
 *
 * Department isolation is enforced in every function: the caller's scope is
 * resolved from the authenticated account (never from a client-supplied id
 * alone) and applied in SQL. A Department Admin who names another
 * department, or targets a member of another department, gets a 403.
 */

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

export interface RegisterResult {
  ok: boolean;
  userId?: number;
  error?: string;
  /** True when the failure was a duplicate staff name (HTTP 409). */
  conflict?: boolean;
  /** HTTP status the route should answer with when ok is false. */
  status?: number;
}

/** Error message shown for duplicate staff names (UI and API share it). */
export const DUPLICATE_NAME_ERROR = "Staff already exists.";

/** Staff member as listed in Staff Management — no embeddings leave the server. */
export interface StaffListItem {
  id: number;
  name: string;
  hasFace: boolean;
  createdAt: string;
  departmentId: number | null;
  departmentName: string | null;
  departmentStatus: "active" | "archived" | null;
}

/**
 * Names are compared case-insensitively with surrounding whitespace
 * trimmed: "Leo Joseph", "leo joseph" and " LEO JOSEPH " are the same.
 * Removed staff keep their row, so their names stay reserved too. The check
 * is organisation-wide: two staff members may never share a name, whatever
 * their department.
 */
export async function staffNameExists(name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const res = await pool.query(
    `SELECT 1 FROM users
     WHERE role = 'labor' AND lower(btrim(name)) = lower(btrim($1))
     LIMIT 1`,
    [trimmed],
  );
  return res.rows.length > 0;
}

/** Stores a face-image data URL; returns its public path/URL. */
async function saveDataUrl(
  seed: string,
  dataUrl: string,
  prefix: string,
): Promise<string | null> {
  const base64 = dataUrl.split(",")[1] ?? "";
  const buffer = Buffer.from(base64, "base64");
  const fileName = `${prefix}-${seed.replace(/\s+/g, "_")}-${Date.now()}.jpg`;

  // Vercel Blob mode (production): the deployment filesystem is
  // read-only, so face images go to Blob and get permanent URLs.
  // The token is server-side only; the store is public-read (prototype).
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const { put } = await import("@vercel/blob");
      const blob = await put(`faces/${fileName}`, buffer, {
        // Private (Part 17.2): face images are never publicly readable;
        // they are served authorized through /api/media-source?ref=p<id>.
        access: "private",
        contentType: "image/jpeg",
        addRandomSuffix: false,
      });
      return blob.url;
    } catch (e) {
      console.error(
        `[saveDataUrl] Blob upload failed for ${fileName}:`,
        e instanceof Error ? e.message : e,
      );
      return null;
    }
  }

  // Disk mode (local dev / persistent-disk hosting).
  try {
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(path.join(UPLOAD_DIR, fileName), buffer);
    return `/uploads/${fileName}`;
  } catch (e) {
    console.error(
      `[saveDataUrl] disk write failed for ${fileName}:`,
      e instanceof Error ? e.message : e,
    );
    return null;
  }
}

/**
 * The department a new staff member joins. A Department Admin always
 * registers into their own department — a different `requestedDepartmentId`
 * in the request is refused, and none at all means their own. The Superadmin
 * must name the department explicitly.
 */
async function departmentForNewStaff(
  actor: AdminPayload,
  requestedDepartmentId: number | string | null | undefined,
): Promise<
  | { ok: true; department: { id: number; name: string } }
  | { ok: false; error: string; status: number }
> {
  const scoped = await resolveDepartmentScope(actor, requestedDepartmentId);
  if (!scoped.ok) return { ok: false, error: DEPARTMENT_MISMATCH_ERROR, status: 403 };
  const department = await getActiveDepartment(scoped.scope.all ? null : scoped.scope.departmentId);
  if (!department) {
    return {
      ok: false,
      status: 400,
      error: scoped.scope.all
        ? "Select a department for this staff member."
        : "Your department is no longer active.",
    };
  }
  return { ok: true, department };
}

function validCaptures(embeddings: number[][], photos: string[]): boolean {
  return Array.isArray(embeddings) && Array.isArray(photos) && embeddings.length === 3 && photos.length === 3;
}

/**
 * Registers a staff member with three face captures. Each capture ships
 * with its own service-generated embedding; all three are stored so
 * verification can match against any of them. The member is created in the
 * caller's department (Department Admin) or the named one (Superadmin).
 */
export async function createStaffMember(
  actor: AdminPayload,
  name: string,
  embeddings: number[][],
  photos: string[], // data URLs, in capture order
  departmentId?: number | string | null,
  pin?: unknown, // required: the member's personal four-digit PIN
): Promise<RegisterResult> {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: "Name is required.", status: 400 };
  if (!validCaptures(embeddings, photos)) {
    return { ok: false, error: "All three face images are required.", status: 400 };
  }
  // PIN setup is MANDATORY: a member without a PIN can never pass the
  // two-step identity verification, so registration refuses to finish
  // without one. Exactly four digits, leading zeroes preserved ("0027");
  // only the bcrypt hash is stored.
  if (!isValidPin(pin)) {
    return { ok: false, error: "A four-digit PIN is required.", status: 400 };
  }
  const target = await departmentForNewStaff(actor, departmentId);
  if (!target.ok) return { ok: false, error: target.error, status: target.status };

  const enrol = await checkEnrolment(embeddings);
  if (!enrol.ok) return { ok: false, error: enrol.error, status: enrol.status };

  try {
    // Reject duplicate names BEFORE anything is stored — no face images
    // are written for a name that already exists (including removed
    // staff, whose names stay reserved).
    if (await staffNameExists(trimmed)) {
      return { ok: false, conflict: true, status: 409, error: DUPLICATE_NAME_ERROR };
    }
    console.log(
      `[staffRegistration] received: photos=${photos.length}, embeddings=${embeddings.length}, ` +
        `dims=[${embeddings.map((e) => e?.length ?? 0).join(",")}]`,
    );
    const photoPaths: string[] = [];
    for (let i = 0; i < photos.length; i++) {
      const saved = await saveDataUrl(trimmed, photos[i], `face${i + 1}`);
      if (!saved) {
        return {
          ok: false,
          error: `Could not store face image ${i + 1} (storage error).`,
        };
      }
      photoPaths.push(saved);
    }
    const pinHash = await hashPin(String(pin));
    const res = await pool.query(
      `INSERT INTO users (name, role, face_embedding, face_embeddings, face_images, photo_path, department_id, staff_pin_hash, staff_pin_set_at)
       VALUES ($1, 'labor', $2::jsonb, $3::jsonb, $4::jsonb, $5, $6, $7, now())
       RETURNING id`,
      [
        trimmed,
        JSON.stringify(embeddings[0]),
        JSON.stringify(embeddings),
        JSON.stringify(photoPaths),
        photoPaths[0],
        target.department.id,
        pinHash,
      ],
    );
    return { ok: true, userId: res.rows[0]?.id as number | undefined };
  } catch (e) {
    console.error("staffRegistration failed:", e);
    // The partial unique index on lower(btrim(name)) catches simultaneous
    // registrations that both pass the pre-check above.
    if (e instanceof Error && "code" in e && (e as { code?: string }).code === "23505") {
      return { ok: false, conflict: true, status: 409, error: DUPLICATE_NAME_ERROR };
    }
    return {
      ok: false,
      error:
        e instanceof Error && e.message.includes("EROFS")
          ? "Server storage is read-only."
          : "Registration failed on the server.",
    };
  }
}

/**
 * Loads a staff member and checks the caller may touch them. Only `labor`
 * rows can receive a face or be removed, so an Admin account can never be
 * enrolled for staff verification or removed as staff.
 */
async function scopedStaffMember(
  actor: AdminPayload,
  userId: number,
): Promise<
  | { ok: true; staff: { id: number; name: string; departmentId: number | null } }
  | { ok: false; error: string; status: number }
> {
  if (!Number.isInteger(userId) || userId <= 0) {
    return { ok: false, error: "A staff member must be selected.", status: 400 };
  }
  const res = await pool.query(
    `SELECT id, name, department_id FROM users
     WHERE id = $1 AND role = 'labor' AND removed_at IS NULL`,
    [userId],
  );
  const staff = res.rows[0];
  if (!staff) return { ok: false, error: "Staff member not found.", status: 404 };
  const departmentId = staff.department_id == null ? null : Number(staff.department_id);
  if (!canAccessDepartment(actor, departmentId)) {
    return { ok: false, error: DEPARTMENT_MISMATCH_ERROR, status: 403 };
  }
  return {
    ok: true,
    staff: { id: Number(staff.id), name: String(staff.name), departmentId },
  };
}

/**
 * Registers (or re-registers) the face of an EXISTING staff member with
 * three captures — the same images/embeddings layout createStaffMember
 * stores, applied to the member the Admin selected instead of a new row.
 * The member must be inside the caller's department scope.
 */
export async function registerStaffFace(
  actor: AdminPayload,
  userId: number,
  embeddings: number[][],
  photos: string[], // data URLs, in capture order
): Promise<RegisterResult> {
  const found = await scopedStaffMember(actor, userId);
  if (!found.ok) return { ok: false, error: found.error, status: found.status };
  if (!validCaptures(embeddings, photos)) {
    return { ok: false, error: "All three face images are required.", status: 400 };
  }
  const enrol = await checkEnrolment(embeddings, userId);
  if (!enrol.ok) return { ok: false, error: enrol.error, status: enrol.status };

  try {
    // Image files are named after the STORED member name.
    const seed = found.staff.name;
    const photoPaths: string[] = [];
    for (let i = 0; i < photos.length; i++) {
      const saved = await saveDataUrl(seed, photos[i], `face${i + 1}`);
      if (!saved) {
        return {
          ok: false,
          error: `Could not store face image ${i + 1} (storage error).`,
        };
      }
      photoPaths.push(saved);
    }
    // The scope is repeated in the UPDATE itself so nothing can slip
    // through between the check above and this write.
    const res = await pool.query(
      `UPDATE users
       SET face_embedding = $3::jsonb,
           face_embeddings = $4::jsonb,
           face_images      = $5::jsonb,
           photo_path       = $6
       WHERE id = $1 AND role = 'labor' AND removed_at IS NULL
         AND ($2::int IS NULL OR department_id = $2)
       RETURNING id`,
      [
        userId,
        actor.role === "superadmin" ? null : actor.departmentId,
        JSON.stringify(embeddings[0]),
        JSON.stringify(embeddings),
        JSON.stringify(photoPaths),
        photoPaths[0],
      ],
    );
    if (!res.rows.length) {
      await removeLocalImages(photoPaths);
      return { ok: false, error: "Staff member not found.", status: 404 };
    }
    return { ok: true, userId: res.rows[0].id as number };
  } catch (e) {
    console.error("registerStaffFace failed:", e);
    return { ok: false, error: "Registration failed on the server." };
  }
}

/** Best-effort removal of just-written local face images when a save is rolled back. */
async function removeLocalImages(paths: string[]): Promise<void> {
  await Promise.all(
    paths
      .filter((p) => p.startsWith("/uploads/"))
      .map((p) => fs.unlink(path.join(UPLOAD_DIR, path.basename(p))).catch(() => undefined)),
  );
}

/**
 * Staff members (role `labor`, not removed) for the Staff Management list —
 * no embeddings leave the server. Department Admins receive their own
 * department only; the Superadmin every department (or the selected one).
 */
export async function listStaff(scope: DepartmentScope): Promise<StaffListItem[]> {
  const res = await pool.query(
    `SELECT u.id, u.name,
            (u.face_embeddings IS NOT NULL OR u.face_embedding IS NOT NULL) AS has_face,
            u.created_at,
            d.id AS department_id, d.name AS department_name, d.status AS department_status
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.role = 'labor' AND u.removed_at IS NULL
       AND ($1::int IS NULL OR u.department_id = $1)
     ORDER BY u.name, u.id`,
    [scope.all ? null : scope.departmentId],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    hasFace: Boolean(r.has_face),
    createdAt: new Date(r.created_at).toISOString(),
    departmentId: r.department_id == null ? null : Number(r.department_id),
    departmentName: r.department_name == null ? null : String(r.department_name),
    departmentStatus:
      r.department_status === "active" || r.department_status === "archived"
        ? r.department_status
        : null,
  }));
}

/**
 * Removes a staff member (Admin → Settings → Staff Management → Remove).
 *
 * Soft removal: the row is stamped `removed_at` and the registered face is
 * cleared, so the member leaves the staff list and can no longer pass face
 * verification. The row itself is kept because tasks.labor_id cascades on
 * delete — a hard delete would erase every report the member produced.
 * Only `labor` rows can be removed; Admin accounts are never touched, and
 * a Department Admin can only remove members of their own department.
 */
export async function removeStaffMember(
  actor: AdminPayload,
  userId: number,
): Promise<RegisterResult> {
  const found = await scopedStaffMember(actor, userId);
  if (!found.ok) return { ok: false, error: found.error, status: found.status };
  try {
    const res = await pool.query(
      `UPDATE users
       SET removed_at       = now(),
           face_embedding   = NULL,
           face_embeddings  = NULL,
           face_images      = NULL
       WHERE id = $1 AND role = 'labor' AND removed_at IS NULL
         AND ($2::int IS NULL OR department_id = $2)
       RETURNING id`,
      [userId, actor.role === "superadmin" ? null : actor.departmentId],
    );
    if (!res.rows.length) return { ok: false, error: "Staff member not found.", status: 404 };
    return { ok: true, userId: res.rows[0].id as number };
  } catch (e) {
    console.error("removeStaffMember failed:", e);
    return { ok: false, error: "Removal failed on the server." };
  }
}

export type ReassignResult =
  | { ok: true; staff: StaffListItem }
  | { ok: false; error: string; status?: number };

/**
 * Moves a staff member to another ACTIVE department (Superadmin only — the
 * route enforces the role). The same row is updated, so no duplicate staff
 * record is ever created and the name stays unique. Face registrations are
 * untouched. Tasks already done stay attached to the department they were
 * started under; only future tasks join the new department.
 */
export async function reassignStaff(
  actor: AdminPayload,
  userId: number,
  departmentId: number | string | null | undefined,
): Promise<ReassignResult> {
  const res = await pool.query(
    `SELECT u.id, u.name, u.department_id, d.name AS department_name
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = $1 AND u.role = 'labor' AND u.removed_at IS NULL`,
    [userId],
  );
  const staff = res.rows[0];
  if (!staff) return { ok: false, error: "Staff member not found.", status: 404 };

  const department = await getActiveDepartment(departmentId === "" ? null : Number(departmentId));
  if (!department) {
    return { ok: false, status: 400, error: "Select an active department for this staff member." };
  }
  const from = {
    departmentId: staff.department_id == null ? null : Number(staff.department_id),
    departmentName: staff.department_name == null ? null : String(staff.department_name),
  };
  if (from.departmentId === department.id) {
    return { ok: false, status: 400, error: "This staff member is already in that department." };
  }
  await pool.query(`UPDATE users SET department_id = $2 WHERE id = $1 AND role = 'labor'`, [
    userId,
    department.id,
  ]);
  await recordAudit(
    actor,
    "staff.reassign",
    { type: "staff", id: Number(staff.id), label: String(staff.name) },
    { from, to: { departmentId: department.id, departmentName: department.name } },
  );
  const row = (await listStaff({ all: true })).find((s) => s.id === Number(staff.id));
  return row ? { ok: true, staff: row } : { ok: false, error: "Staff member was moved but could not be loaded." };
}
