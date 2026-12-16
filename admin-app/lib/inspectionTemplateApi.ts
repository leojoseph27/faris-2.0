import { API_BASE } from "@/lib/api";
import type { TemplateDefinition, TemplateIssue } from "@/lib/inspectionTemplate";

/**
 * Client of the Department Admin's inspection-template API. Unlike `apiFetch`
 * it keeps the server's machine-readable `code` and `issues`, so the editor
 * can show every message in the active language.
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
  draft: TemplateDefinition;
  hasDraft: boolean;
  draftUpdatedAt: string | null;
  unpublishedChanges: boolean;
  versions: VersionInfo[];
}

export type TemplateResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string | null; issues: TemplateIssue[]; message: string | null };

async function call<T>(path: string, init: RequestInit = {}): Promise<TemplateResult<T>> {
  try {
    const res = await fetch(`${API_BASE}/api/admin/inspection-template${path}`, {
      cache: "no-store",
      ...init,
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok) return { ok: true, data: body as T };
    return {
      ok: false,
      status: res.status,
      code: typeof body?.code === "string" ? body.code : null,
      issues: Array.isArray(body?.issues) ? (body!.issues as TemplateIssue[]) : [],
      message: typeof body?.error === "string" ? body.error : null,
    };
  } catch {
    return { ok: false, status: 0, code: "network", issues: [], message: null };
  }
}

export const loadTemplate = () => call<TemplateState>("");
export const saveDraft = (definition: TemplateDefinition) =>
  call<{ draftUpdatedAt: string }>("", { method: "PUT", body: JSON.stringify({ definition }) });
export const discardDraft = () => call<{ ok: true }>("", { method: "DELETE" });
export const publish = (definition: TemplateDefinition) =>
  call<{ versionId: number; version: number }>("/publish", { method: "POST", body: JSON.stringify({ definition }) });
export const loadVersion = (id: number) =>
  call<{ versionId: number; version: number; definition: TemplateDefinition }>(`/versions/${id}`);
