import type { PoolClient } from "pg";
import pool from "@/lib/db";
import { TicketError, withTransaction } from "@/lib/tickets";
import {
  defaultTemplate,
  normalizeTemplate,
  validateTemplate,
  type TemplateDefinition,
  type TemplateIssue,
} from "@/lib/inspectionTemplate";

/**
 * Department inspection report templates - server side.
 *
 * Every department owns exactly one template (created from the default by
 * migration 016, by a trigger for a new department, and by `ensureTemplate`
 * as a safety net). It has a working DRAFT the Department Admin edits and a
 * list of immutable published VERSIONS, one of which is ACTIVE: the one new
 * reports start with. A report keeps the version (and a copy of its
 * definition) it was started with, so publishing never changes what a staff
 * member is halfway through or what was already submitted.
 *
 * Which department's template is read or written is always decided here from
 * the signed-in account - never from a department id in a request.
 */

export interface VersionInfo {
  id: number;
  version: number;
  publishedAt: string;
  publishedBy: string | null;
  active: boolean;
}

export interface TemplateState {
  departmentId: number;
  departmentName: string | null;
  active: { versionId: number; version: number; publishedAt: string; definition: TemplateDefinition };
  /** The working copy being edited (the active version when there is no draft). */
  draft: TemplateDefinition;
  hasDraft: boolean;
  draftUpdatedAt: string | null;
  /** The draft differs from the active version. */
  unpublishedChanges: boolean;
  versions: VersionInfo[];
}

type Q = Pick<PoolClient, "query">;
const iso = (v: unknown): string => new Date(v as string).toISOString();
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The department's template row, created (with version 1 = the default) when missing. */
export async function ensureTemplate(q: Q, departmentId: number): Promise<number> {
  const found = await q.query(`SELECT id FROM inspection_templates WHERE department_id = $1`, [departmentId]);
  if (found.rows[0]) {
    const v = await q.query(`SELECT 1 FROM inspection_template_versions WHERE template_id = $1 LIMIT 1`, [found.rows[0].id]);
    if (v.rows[0]) return Number(found.rows[0].id);
  }
  const res = await q.query(`SELECT ensure_inspection_template($1) AS id`, [departmentId]);
  return Number(res.rows[0].id);
}

interface ActiveRow {
  templateId: number;
  versionId: number;
  version: number;
  publishedAt: string;
  definition: TemplateDefinition;
}

/** The department's ACTIVE version. */
export async function activeVersion(q: Q, departmentId: number): Promise<ActiveRow> {
  const templateId = await ensureTemplate(q, departmentId);
  const res = await q.query(
    `SELECT v.id, v.version, v.published_at, v.definition
     FROM inspection_templates t
     JOIN inspection_template_versions v ON v.id = t.active_version_id
     WHERE t.id = $1`,
    [templateId],
  );
  const r = res.rows[0];
  if (!r) throw new TicketError(500, "template_missing", "The inspection template could not be loaded.");
  return {
    templateId,
    versionId: Number(r.id),
    version: Number(r.version),
    publishedAt: iso(r.published_at),
    definition: normalizeTemplate(r.definition),
  };
}

/** A version of THIS department by id (never another department's). */
export async function versionOfDepartment(
  q: Q,
  departmentId: number,
  versionId: number,
): Promise<{ versionId: number; version: number; definition: TemplateDefinition } | null> {
  const res = await q.query(
    `SELECT v.id, v.version, v.definition
     FROM inspection_template_versions v
     JOIN inspection_templates t ON t.id = v.template_id
     WHERE v.id = $1 AND t.department_id = $2`,
    [versionId, departmentId],
  );
  const r = res.rows[0];
  return r ? { versionId: Number(r.id), version: Number(r.version), definition: normalizeTemplate(r.definition) } : null;
}

/** The department's first version (what a report started before templates was answered with). */
export async function firstVersion(q: Q, departmentId: number): Promise<{ versionId: number; version: number; definition: TemplateDefinition }> {
  const templateId = await ensureTemplate(q, departmentId);
  const res = await q.query(
    `SELECT id, version, definition FROM inspection_template_versions WHERE template_id = $1 ORDER BY version ASC LIMIT 1`,
    [templateId],
  );
  const r = res.rows[0];
  return { versionId: Number(r.id), version: Number(r.version), definition: normalizeTemplate(r.definition) };
}

/** The department a staff member belongs to, from the signed-in account (not from the request). */
export async function staffDepartmentId(q: Q, staffId: number): Promise<number | null> {
  const r = await q.query(`SELECT department_id FROM users WHERE id = $1`, [staffId]);
  const v = r.rows[0]?.department_id;
  return v == null ? null : Number(v);
}

/** Full editor state of the department's template. */
export async function readTemplateState(departmentId: number): Promise<TemplateState> {
  const active = await activeVersion(pool, departmentId);
  const [row, versions, dept] = await Promise.all([
    pool.query(`SELECT draft, draft_updated_at FROM inspection_templates WHERE id = $1`, [active.templateId]),
    pool.query(
      `SELECT v.id, v.version, v.published_at, u.name AS by_name
       FROM inspection_template_versions v LEFT JOIN users u ON u.id = v.published_by
       WHERE v.template_id = $1 ORDER BY v.version DESC LIMIT 100`,
      [active.templateId],
    ),
    pool.query(`SELECT name FROM departments WHERE id = $1`, [departmentId]),
  ]);
  const draftRaw = row.rows[0]?.draft ?? null;
  const draft = draftRaw ? normalizeTemplate(draftRaw) : active.definition;
  return {
    departmentId,
    departmentName: dept.rows[0] ? String(dept.rows[0].name) : null,
    active: { versionId: active.versionId, version: active.version, publishedAt: active.publishedAt, definition: active.definition },
    draft,
    hasDraft: draftRaw != null,
    draftUpdatedAt: row.rows[0]?.draft_updated_at ? iso(row.rows[0].draft_updated_at) : null,
    unpublishedChanges: !same(draft, active.definition),
    versions: versions.rows.map((v) => ({
      id: Number(v.id),
      version: Number(v.version),
      publishedAt: iso(v.published_at),
      publishedBy: v.by_name == null ? null : String(v.by_name),
      active: Number(v.id) === active.versionId,
    })),
  };
}

/** Saves the working draft (it may be incomplete). Does not change what staff see. */
export async function saveTemplateDraft(admin: { sub: number; departmentId: number }, raw: unknown): Promise<{ draftUpdatedAt: string }> {
  const def = normalizeTemplate(raw);
  const templateId = await ensureTemplate(pool, admin.departmentId);
  const res = await pool.query(
    `UPDATE inspection_templates
        SET draft = $2::jsonb, draft_updated_at = now(), draft_updated_by = $3, updated_at = now()
      WHERE id = $1
      RETURNING draft_updated_at`,
    [templateId, JSON.stringify(def), admin.sub],
  );
  return { draftUpdatedAt: iso(res.rows[0].draft_updated_at) };
}

/** Throws a 422 `invalid_template` listing every problem when the template cannot be published. */
export function assertPublishable(def: TemplateDefinition): void {
  const issues: TemplateIssue[] = validateTemplate(def);
  if (issues.length > 0) {
    throw new TicketError(422, "invalid_template", "The template is incomplete.", { issues });
  }
}

/**
 * Publishes the given definition (or the saved draft) as the next version and
 * makes it the active one. Staff who start a report afterwards get it; reports
 * already started or submitted keep the version they have.
 */
export async function publishTemplate(
  admin: { sub: number; departmentId: number },
  raw?: unknown,
): Promise<{ versionId: number; version: number }> {
  return withTransaction(async (c) => {
    const templateId = await ensureTemplate(c, admin.departmentId);
    const lock = await c.query(`SELECT draft, active_version_id FROM inspection_templates WHERE id = $1 FOR UPDATE`, [templateId]);
    const source = raw !== undefined ? raw : lock.rows[0]?.draft;
    if (source == null) throw new TicketError(409, "no_changes", "There is nothing new to publish.");
    const def = normalizeTemplate(source);
    assertPublishable(def);
    const current = await c.query(`SELECT definition FROM inspection_template_versions WHERE id = $1`, [lock.rows[0].active_version_id]);
    if (current.rows[0] && same(normalizeTemplate(current.rows[0].definition), def)) {
      throw new TicketError(409, "no_changes", "There is nothing new to publish.");
    }
    const next = await c.query(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM inspection_template_versions WHERE template_id = $1`, [templateId]);
    const version = Number(next.rows[0].n);
    const ins = await c.query(
      `INSERT INTO inspection_template_versions (template_id, version, definition, published_by)
       VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
      [templateId, version, JSON.stringify(def), admin.sub],
    );
    const versionId = Number(ins.rows[0].id);
    await c.query(
      `UPDATE inspection_templates
          SET active_version_id = $2, draft = NULL, draft_updated_at = NULL, draft_updated_by = NULL, updated_at = now()
        WHERE id = $1`,
      [templateId, versionId],
    );
    return { versionId, version };
  });
}

/** Throws the working draft away: the editor returns to the active version. */
export async function discardTemplateDraft(admin: { departmentId: number }): Promise<void> {
  const templateId = await ensureTemplate(pool, admin.departmentId);
  await pool.query(
    `UPDATE inspection_templates SET draft = NULL, draft_updated_at = NULL, draft_updated_by = NULL, updated_at = now() WHERE id = $1`,
    [templateId],
  );
}

/** A published version of the admin's own department (for browsing history). */
export async function readVersion(departmentId: number, versionId: number) {
  return versionOfDepartment(pool, departmentId, versionId);
}

/** The template a staff member starts a NEW report with: their department's active version. */
export async function resolveStaffTemplate(
  q: Q,
  staffId: number,
  ticketDepartmentId: number | null,
): Promise<{ departmentId: number | null; versionId: number | null; version: number | null; definition: TemplateDefinition }> {
  const dept = (await staffDepartmentId(q, staffId)) ?? ticketDepartmentId;
  if (dept == null) {
    // A member without a department (old data): the built-in default, no version.
    return { departmentId: null, versionId: null, version: null, definition: defaultTemplate() };
  }
  const a = await activeVersion(q, dept);
  return { departmentId: dept, versionId: a.versionId, version: a.version, definition: a.definition };
}
