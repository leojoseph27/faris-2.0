"use client";


import { useRouter, usePathname } from "next/navigation";
import {
  Building2,
  CalendarCheck,
  FileText,
  LayoutDashboard,
  ScrollText,
  Settings,
  ShieldCheck,
  LogOut,
  Menu,
  UserCog,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { API_BASE } from "@/lib/api";
import { fetchTicketSummary } from "@/lib/tickets";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import AdminLanguageToggle from "@/components/AdminLanguageToggle";
import DepartmentFilter from "@/components/DepartmentFilter";


// /admin/reports is the same screen as /admin/dashboard (it re-renders the
// dashboard page), so it is not listed separately — see DASHBOARD_ALIASES.
// `key` points at the navigation.* entry in admin-translations.json.
const ADMIN_NAV = [
  { href: "/admin/dashboard", label: "Dashboard", key: "navigation.dashboard", icon: LayoutDashboard },
  { href: "/admin/tasks", label: "Daily Tasks", key: "navigation.dailyTasks", icon: CalendarCheck },
  { href: "/admin/settings", label: "Settings", key: "navigation.settings", icon: Settings },
] as const;

/** Superadmin console — one entry per section of the Superadmin dashboard. */
const SUPER_NAV = [
  { href: "/admin/super/dashboard", label: "Overview", key: "navigation.overview", icon: LayoutDashboard },
  { href: "/admin/super/tasks", label: "Daily Tasks", key: "navigation.dailyTasks", icon: CalendarCheck },
  { href: "/admin/super/departments", label: "Departments", key: "navigation.departments", icon: Building2 },
  { href: "/admin/super/admins", label: "Admins", key: "navigation.admins", icon: UserCog },
  { href: "/admin/super/staff", label: "Staff", key: "navigation.staff", icon: Users },
  { href: "/admin/super/reports", label: "Reports", key: "navigation.reports", icon: FileText },
  { href: "/admin/super/audit-log", label: "Audit Log", key: "navigation.auditLog", icon: ScrollText },
] as const;

/** Extra paths that should light up a nav item as the current section. */
const DASHBOARD_ALIASES = ["/admin/reports"];

function isCurrent(pathname: string, href: string, adminAliases: readonly string[]): boolean {
  if (pathname === href || pathname.startsWith(href + "/")) return true;
  return href === "/admin/dashboard" && adminAliases.includes(pathname);
}

/**
 * Top header — system name on the left, red Logout button pinned to the
 * far right; the section links sit between them on desktop. Below the md
 * breakpoint a hamburger button opens a compact navigation drawer with the
 * same links, which closes after selecting a page.
 *
 * The links depend on the signed-in role, so a Department Admin never sees
 * Superadmin navigation or management options:
 *   - Department Admin: Dashboard / Settings (unchanged layout)
 *   - Superadmin: a second bar with the console sections and the
 *     department filter, which stays available on every Superadmin page.
 */
export default function Sidebar() {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const { role, email, departmentFilter, departments, departmentsState, filterReady } = useAdminShell();
  const { t } = useAdminI18n();
  const [navOpen, setNavOpen] = useState(false);
  const isSuper = role === "superadmin";
  const items = isSuper ? SUPER_NAV : ADMIN_NAV;
  const aliases = isSuper ? [] : DASHBOARD_ALIASES;
  /** Delayed + overdue ticket count across the caller's scope (Part 18). */
  const [attention, setAttention] = useState<number | null>(null);

  // The count follows the department filter (Superadmin) and refreshes
  // every 30 s; it never blocks navigation — a failure just leaves the
  // badge out.
  useEffect(() => {
    let cancelled = false;
    const ready = !isSuper || filterReady;
    if (!ready) return;
    const load = async () => {
      try {
        const summary = await fetchTicketSummary(null, isSuper ? departmentFilter : null);
        if (!cancelled) setAttention(summary.needsAttention);
      } catch {
        if (!cancelled) setAttention(null);
      }
    };
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isSuper, departmentFilter, filterReady, departmentsState, departments]);

  // Close the drawer whenever the route changes (e.g. after selecting).
  useEffect(() => {
    setNavOpen(false);
  }, [pathname]);

  async function handleLogout() {
    try {
      await fetch(API_BASE + "/api/admin/auth/logout", { method: "POST" });
    } catch {
      /* cookie is cleared regardless */
    }
    router.replace("/admin/login");
  }

  function go(href: string) {
    setNavOpen(false);
    router.push(href);
  }

  const linkClass = (active: boolean) =>
    `flex items-center gap-[8px] rounded-[12px] px-[14px] py-[8px] text-[15px] font-semibold transition ${
      active ? "bg-white/15 text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
    }`;

  /** Delayed/overdue badge on the Daily Tasks entries (hidden when zero). */
  const badge = (href: string) =>
    attention != null && attention > 0 && (href === "/admin/tasks" || href === "/admin/super/tasks") ? (
      <span
        data-testid="tasks-attention-count"
        className="ms-auto flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-[#E5231B] px-[6px] text-[12px] font-bold text-white"
      >
        {attention}
      </span>
    ) : null;

  const desktopNav = (
    <nav aria-label={t("navigation.adminSections")} className="hidden shrink-0 items-center gap-[6px] md:flex">
      {items.map(({ href, label, key: navKey, icon: Icon }) => (
        <button
          key={href}
          type="button"
          aria-current={isCurrent(pathname, href, aliases) ? "page" : undefined}
          onClick={() => go(href)}
          className={`${linkClass(isCurrent(pathname, href, aliases))} min-h-[38px]`}
        >
          <Icon className="h-[17px] w-[17px]" strokeWidth={2} />
          {t(navKey)}
          {badge(href)}
        </button>
      ))}
    </nav>
  );

  return (
    <>
      <header className="sticky top-0 z-30 bg-navy text-white">
        <div className="flex items-center justify-between gap-[12px] px-[14px] py-[8px]">
          {/* Mobile-only hamburger (desktop header layout untouched) */}
          <button
            type="button"
            aria-label={t("navigation.openNavigationMenu")}
            aria-expanded={navOpen}
            onClick={() => setNavOpen((v) => !v)}
            className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] text-white transition hover:bg-white/10 active:scale-95 md:hidden"
          >
            {navOpen ? (
              <X className="h-[22px] w-[22px]" strokeWidth={2.2} />
            ) : (
              <Menu className="h-[22px] w-[22px]" strokeWidth={2.2} />
            )}
          </button>

          {/* System name — compact, wraps to two short lines on narrow screens */}
          <h1
            className="anywhere line-clamp-2 min-w-0 flex-1 text-[14px] font-bold leading-tight tracking-[-0.01em] text-white sm:text-[16px]"
            title={t("navigation.systemFullName")}
          >
            {t("navigation.systemFullName")}
          </h1>

          {/* Department Admin: section links stay in the top row as before */}
          {!isSuper && desktopNav}

          {/* Who is signed in (Superadmin) — never shown to a Department Admin */}
          {isSuper && (
            <span
              data-testid="superadmin-badge"
              className="hidden shrink-0 items-center gap-[6px] rounded-full border border-white/25 bg-white/10 px-[12px] py-[6px] text-[13px] font-bold text-white lg:flex"
            >
              <ShieldCheck className="h-[15px] w-[15px]" strokeWidth={2.2} />
              {t("navigation.superadminBadge")}
            </span>
          )}

          {/* Language toggle (English ⇄ العربية) + Logout */}
          <AdminLanguageToggle variant="onDark" />
          <button
            type="button"
            onClick={handleLogout}
            className="flex shrink-0 items-center gap-[6px] rounded-[12px] bg-[#E5231B] px-[14px] py-[8px] text-[15px] font-semibold text-white transition hover:bg-[#c92017] active:scale-[0.98]"
          >
            <LogOut className="h-[16px] w-[16px]" strokeWidth={2.1} />
            {t("navigation.logout")}
          </button>
        </div>

        {/* Superadmin console bar (desktop): sections on the left, the
            department filter on the right. On mobile both live in the drawer. */}
        {isSuper && (
          <div
            data-testid="superadmin-nav"
            className="hidden items-center justify-between gap-[12px] border-t border-white/10 bg-navy-deep px-[18px] py-[8px] md:flex"
          >
            {desktopNav}
            <div className="flex min-w-0 items-center gap-[12px]">
              <DepartmentFilter />
              <bdi className="ltr-isolate hidden max-w-[220px] truncate text-[13px] text-white/60 xl:block" title={email}>
                {email}
              </bdi>
            </div>
          </div>
        )}
      </header>

      {/* Mobile navigation drawer */}
      {navOpen && (
        <div className="fixed inset-0 z-[60] md:hidden">
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-black/45"
            onClick={() => setNavOpen(false)}
          />
          <nav
            aria-label={t("navigation.adminSections")}
            className="absolute inset-x-[12px] top-[58px] rounded-[18px] border border-[#E7E9F1] bg-white p-[10px] shadow-[0_16px_50px_rgba(20,26,46,0.30)]"
          >
            {items.map(({ href, label, key: navKey, icon: Icon }) => {
              const active = isCurrent(pathname, href, aliases);
              return (
                <button
                  key={href}
                  type="button"
                  onClick={() => go(href)}
                  className={`flex w-full items-center gap-[12px] rounded-[12px] px-[14px] py-[13px] text-[16px] font-semibold transition ${
                    active
                      ? "bg-accent-soft text-accent"
                      : "text-charcoal hover:bg-[#F7F8FC]"
                  }`}
                >
                  <Icon className="h-[20px] w-[20px]" strokeWidth={2} />
                  {t(navKey)}
                  {badge(href)}
                </button>
              );
            })}
            {isSuper && (
              <div className="mt-[8px] border-t border-[#EEF0F6] px-[4px] pb-[4px] pt-[12px] text-charcoal">
                <span className="mb-[8px] block px-[10px] text-[13px] font-bold uppercase tracking-wide text-charcoal/55">
                  {t("common.department")}
                </span>
                <div className="[&_label]:border-[#E4E6F0] [&_label]:bg-white [&_label]:focus-within:border-accent [&_label>svg]:text-charcoal/55 [&_select]:text-charcoal [&_select]:disabled:text-charcoal/50">
                  <DepartmentFilter />
                </div>
              </div>
            )}
          </nav>
        </div>
      )}
    </>
  );
}
