"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { fetchDepartments, type Department } from "@/lib/api";

/**
 * Session + shared state for every admin page.
 *
 * Two roles share this dashboard and the same login:
 *   - admin       Department Admin — sees Department Admin pages only
 *   - superadmin  sees the Superadmin console (/admin/super/*)
 *
 * For the Superadmin the shell also owns the DEPARTMENT FILTER. It lives
 * here (not in a page) so the selected department follows the user between
 * the overview, reports, staff and admin pages, and survives a reload. The
 * value is only ever a *view* filter — which data may be returned at all is
 * decided by the backend on every request.
 */

export type ManagementRole = "admin" | "superadmin";

const FILTER_KEY = "blk-super-department-filter";

/** Pages a Superadmin is moved from to their own console. */
const SUPER_EQUIVALENT: Record<string, string> = {
  "/admin": "/admin/super/dashboard",
  "/admin/dashboard": "/admin/super/dashboard",
  "/admin/reports": "/admin/super/reports",
  "/admin/settings": "/admin/super/staff",
  "/admin/tasks": "/admin/super/tasks",
  "/admin/inspections": "/admin/super/inspections",
};

interface ShellValue {
  role: ManagementRole;
  email: string;
  /** Every department, active first. Empty for Department Admins. */
  departments: Department[];
  departmentsState: "loading" | "ready" | "error";
  refreshDepartments: () => Promise<void>;
  /** Superadmin: selected department id; null = All Departments. */
  departmentFilter: number | null;
  /** False until the stored selection has been read (Superadmin only). */
  filterReady: boolean;
  setDepartmentFilter: (id: number | null) => void;
}

const ShellContext = createContext<ShellValue | null>(null);

export function useAdminShell(): ShellValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error("useAdminShell must be used inside <AdminShell>.");
  return value;
}

export default function AdminShell({
  role,
  email,
  children,
}: {
  role: ManagementRole;
  email: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const isSuper = role === "superadmin";

  const [departments, setDepartments] = useState<Department[]>([]);
  const [departmentsState, setDepartmentsState] = useState<"loading" | "ready" | "error">("loading");
  const [departmentFilter, setFilter] = useState<number | null>(null);
  const [filterReady, setFilterReady] = useState(!isSuper);

  const loadDepartments = useCallback(async () => {
    try {
      setDepartments(await fetchDepartments());
      setDepartmentsState("ready");
    } catch {
      setDepartmentsState("error");
    }
  }, []);

  useEffect(() => {
    if (!isSuper) return;
    void loadDepartments();
  }, [isSuper, loadDepartments]);

  // Restore the stored department selection once the list is known, and
  // fall back to All Departments if that department no longer exists.
  useEffect(() => {
    if (!isSuper || departmentsState !== "ready") return;
    const raw = window.localStorage.getItem(FILTER_KEY);
    const stored = raw === null ? Number.NaN : Number(raw);
    const valid = Number.isInteger(stored) && departments.some((d) => d.id === stored);
    setFilter(valid ? stored : null);
    setFilterReady(true);
  }, [isSuper, departmentsState, departments]);

  // Keep the Superadmin out of the Department Admin pages: those have a
  // Superadmin equivalent that carries the department filter.
  const redirectTo = isSuper ? SUPER_EQUIVALENT[pathname] : undefined;
  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  const setDepartmentFilter = useCallback((id: number | null) => {
    setFilter(id);
    try {
      if (id === null) window.localStorage.removeItem(FILTER_KEY);
      else window.localStorage.setItem(FILTER_KEY, String(id));
    } catch {
      /* storage unavailable — the selection simply won't persist */
    }
  }, []);

  const value = useMemo<ShellValue>(
    () => ({
      role,
      email,
      departments,
      departmentsState,
      refreshDepartments: loadDepartments,
      departmentFilter,
      filterReady,
      setDepartmentFilter,
    }),
    [
      role,
      email,
      departments,
      departmentsState,
      loadDepartments,
      departmentFilter,
      filterReady,
      setDepartmentFilter,
    ],
  );

  return (
    <ShellContext.Provider value={value}>
      {redirectTo ? null : children}
    </ShellContext.Provider>
  );
}
