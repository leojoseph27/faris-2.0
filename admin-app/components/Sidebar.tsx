"use client";


import { useRouter, usePathname } from "next/navigation";
import {
  Building2,
  ClipboardCheck,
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
  ChevronDown,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { API_BASE } from "@/lib/api";
import { fetchTicketSummary, summaryKey } from "@/lib/tickets";
import { peek } from "@/lib/apiCache";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import AdminLanguageToggle from "@/components/AdminLanguageToggle";
import DepartmentFilter from "@/components/DepartmentFilter";
import { Tooltip } from "@/components/Tooltip";


// /admin/reports is the same screen as /admin/dashboard (it re-renders the
// dashboard page), so it is not listed separately — see DASHBOARD_ALIASES.
// `key` points at the navigation.* entry in admin-translations.json.
const ADMIN_NAV = [
  { href: "/admin/dashboard", label: "Dashboard", key: "navigation.dashboard", icon: LayoutDashboard },
  { href: "/admin/tasks", label: "Daily Tasks", key: "navigation.dailyTasks", icon: CalendarCheck },
  { href: "/admin/settings", label: "Registration", key: "navigation.registration", icon: Settings },
  { href: "/admin/inspections", label: "Maintenance Inspection Reports", key: "navigation.inspections", icon: ClipboardCheck },
] as const;

/** Superadmin console — one entry per section of the Superadmin dashboard. */
const SUPER_NAV = [
  { href: "/admin/super/dashboard", label: "Overview", key: "navigation.overview", icon: LayoutDashboard },
  { href: "/admin/super/tasks", label: "Daily Tasks", key: "navigation.dailyTasks", icon: CalendarCheck },
  { href: "/admin/super/departments", label: "Departments", key: "navigation.departments", icon: Building2 },
  { href: "/admin/super/admins", label: "Admins", key: "navigation.admins", icon: UserCog },
  { href: "/admin/super/staff", label: "Staff", key: "navigation.staff", icon: Users },
  { href: "/admin/super/reports", label: "Reports", key: "navigation.reports", icon: FileText },
  { href: "/admin/super/inspections", label: "Maintenance Inspection Reports", key: "navigation.inspections", icon: ClipboardCheck },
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
  const scopeForBadge = isSuper ? departmentFilter : null;

  // The count follows the department filter (Superadmin) and refreshes
  // every 30 s; it never blocks navigation — a failure just leaves the
  // badge out.
  useEffect(() => {
    let cancelled = false;
    const ready = !isSuper || filterReady;
    if (!ready) return;
    // The header is drawn by every page, so it re-mounts on each
    // navigation: show the last count at once and only ask the server again
    // when that count is older than 30 s (the timer below refreshes it).
    const seen = peek<{ needsAttention: number }>(summaryKey(null, scopeForBadge));
    if (seen) setAttention(seen.needsAttention);
    const load = async (maxAgeMs: number) => {
      try {
        const summary = await fetchTicketSummary(null, scopeForBadge, maxAgeMs);
        if (!cancelled) setAttention(summary.needsAttention);
      } catch {
        if (!cancelled) setAttention(null);
      }
    };
    void load(30_000);
    const id = setInterval(() => void load(0), 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isSuper, scopeForBadge, filterReady]);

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

  /** Delayed/overdue badge on the Daily Tasks entries (hidden when zero). */
  const badge = (href: string) =>
    attention != null && attention > 0 && (href === "/admin/tasks" || href === "/admin/super/tasks") ? (
      <span
        data-testid="tasks-attention-count"
        className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#E5231B] px-[5px] text-[11px] font-bold leading-none text-white shadow-[0_2px_6px_-1px_rgba(229,35,27,0.5)]"
      >
        {attention}
      </span>
    ) : null;

  // Desktop section links: one rounded track, the current page raised as
  // a white pill (macOS segmented style). Scrolls sideways if it ever
  // runs out of room instead of wrapping.
  const desktopNav = (
    <nav
      aria-label={t("navigation.adminSections")}
      className="no-scrollbar hidden min-w-0 items-center gap-[2px] overflow-x-auto rounded-[13px] bg-[#14182E]/[0.045] p-[3px] md:flex"
    >
      {items.map(({ href, key: navKey, icon: Icon }) => {
        const active = isCurrent(pathname, href, aliases);
        return (
          <button
            key={href}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => go(href)}
            className={`flex h-[34px] shrink-0 items-center gap-[7px] rounded-[10px] px-[12px] text-[13.5px] font-semibold transition-[background-color,color,box-shadow] duration-200 ${
              active
                ? "bg-white text-charcoal shadow-[0_1px_2px_rgba(20,26,46,0.08),0_3px_10px_-3px_rgba(20,26,46,0.14)]"
                : "text-charcoal/60 hover:bg-white/60 hover:text-charcoal"
            }`}
          >
            <Icon className={`h-[16px] w-[16px] ${active ? "text-accent" : ""}`} strokeWidth={2.1} />
            {t(navKey)}
            {badge(href)}
          </button>
        );
      })}
    </nav>
  );

  const roleLabel = isSuper ? t("navigation.superadminBadge") : t("navigation.adminBreadcrumb");

  return (
    <>
      <header className="glass-bar sticky top-0 z-30">
        <div className="mx-auto flex h-[60px] max-w-[1560px] items-center gap-[12px] px-[12px] md:px-[24px]">
          {/* Mobile-only menu button */}
          <Tooltip label={t("navigation.openNavigationMenu")} side="bottom">
            <button
              type="button"
              aria-label={t("navigation.openNavigationMenu")}
              aria-expanded={navOpen}
              onClick={() => setNavOpen((v) => !v)}
              className={`btn btn-ghost h-[38px] w-[38px] shrink-0 p-0 ${isSuper ? "lg:hidden" : "md:hidden"}`}
            >
              {navOpen ? <X className="h-[20px] w-[20px]" strokeWidth={2.2} /> : <Menu className="h-[20px] w-[20px]" strokeWidth={2.2} />}
            </button>
          </Tooltip>

          {/* Brand: product mark + system name */}
          <div className="flex min-w-0 flex-1 items-center gap-[10px] md:flex-none">
            <span
              aria-hidden="true"
              className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] bg-gradient-to-b from-[#8A6DFF] to-[#6A4BE6] text-[15px] font-extrabold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_12px_-4px_rgba(106,75,230,0.6)]"
            >
              F
            </span>
            <h1
              className="anywhere line-clamp-2 min-w-0 text-[13px] font-bold leading-tight tracking-[-0.01em] text-charcoal md:max-w-[220px] lg:max-w-[300px] lg:text-[14px]"
              title={t("navigation.systemFullName")}
            >
              {t("navigation.systemFullName")}
            </h1>
          </div>

          {/* Department Admin: the section links sit in the top bar */}
          {!isSuper && <div className="flex min-w-0 flex-1 justify-center">{desktopNav}</div>}
          {isSuper && <div className="hidden flex-1 lg:block" />}

          {/* Superadmin: department scope, always reachable */}
          {isSuper && (
            <div className="hidden min-w-0 lg:block">
              <DepartmentFilter />
            </div>
          )}

          <AdminLanguageToggle />
          <ProfileMenu email={email} roleLabel={roleLabel} isSuper={isSuper} onLogout={handleLogout} />
        </div>

        {/* Superadmin console sections (desktop) */}
        {isSuper && (
          <div
            data-testid="superadmin-nav"
            className="hidden border-t border-[var(--g-hairline)] lg:block"
          >
            <div className="mx-auto flex max-w-[1560px] items-center gap-[12px] px-[24px] py-[8px]">
              {desktopNav}
            </div>
          </div>
        )}
      </header>

      {/* Mobile navigation drawer */}
      {navOpen && (
        <div className={`fixed inset-0 z-[60] ${isSuper ? "lg:hidden" : "md:hidden"}`}>
          <div className="anim-fade absolute inset-0 bg-[#14182E]/30 backdrop-blur-[2px]" onClick={() => setNavOpen(false)} />
          <nav
            aria-label={t("navigation.adminSections")}
            className="glass-pop anim-pop absolute inset-x-[10px] top-[66px] max-h-[calc(100dvh-80px)] overflow-y-auto p-[8px]"
          >
            {items.map(({ href, key: navKey, icon: Icon }) => {
              const active = isCurrent(pathname, href, aliases);
              return (
                <button
                  key={href}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => go(href)}
                  className={`flex w-full items-center gap-[12px] rounded-[12px] px-[14px] py-[12px] text-[15px] font-semibold transition ${
                    active ? "bg-accent-soft text-[#5B3FD1]" : "text-charcoal hover:bg-[#14182E]/[0.04]"
                  }`}
                >
                  <Icon className="h-[19px] w-[19px]" strokeWidth={2} />
                  <span className="flex-1 text-start">{t(navKey)}</span>
                  {badge(href)}
                </button>
              );
            })}
            {isSuper && (
              <div className="mt-[6px] border-t border-[var(--g-hairline)] px-[6px] pb-[6px] pt-[12px]">
                <span className="mb-[8px] block px-[8px] text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/45">
                  {t("common.department")}
                </span>
                <DepartmentFilter />
              </div>
            )}
          </nav>
        </div>
      )}
    </>
  );
}

/**
 * Account menu: who is signed in, their role, and Logout. Replaces the
 * old always-visible red button so the header stays calm; Logout is one
 * click away and still clearly marked.
 */
function ProfileMenu({
  email,
  roleLabel,
  isSuper,
  onLogout,
}: {
  email: string;
  roleLabel: string;
  isSuper: boolean;
  onLogout: () => void;
}) {
  const { t } = useAdminI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const initial = (email || "?").slice(0, 1).toUpperCase();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Tooltip label={t("navigation.accountMenu")} side="bottom">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t("navigation.accountMenu")}
          data-testid="account-menu"
          onClick={() => setOpen((v) => !v)}
          className="flex h-[38px] items-center gap-[8px] rounded-full border border-[var(--g-line)] bg-white/80 ps-[3px] pe-[10px] shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] transition hover:border-[var(--g-line-strong)] hover:bg-white"
        >
          <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-gradient-to-b from-[#EEE9FF] to-[#DCD3FF] text-[13px] font-bold text-[#5B3FD1]">
            {initial}
          </span>
          <span className="hidden max-w-[180px] truncate text-[13px] font-semibold text-charcoal xl:block">
            <bdi className="ltr-isolate">{email}</bdi>
          </span>
          <ChevronDown className={`h-[14px] w-[14px] text-charcoal/50 transition-transform duration-200 ${open ? "rotate-180" : ""}`} strokeWidth={2.4} />
        </button>
      </Tooltip>

      {open && (
        <div
          role="menu"
          className="glass-pop anim-pop absolute end-0 top-[calc(100%+8px)] z-[70] w-[260px] p-[6px]"
        >
          <div className="px-[12px] pb-[10px] pt-[8px]">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-charcoal/45">
              {t("navigation.signedInAs")}
            </p>
            <p className="mt-[2px] truncate text-[14px] font-semibold text-charcoal" title={email}>
              <bdi className="ltr-isolate">{email}</bdi>
            </p>
            <span
              data-testid={isSuper ? "superadmin-badge" : undefined}
              className="mt-[8px] inline-flex items-center gap-[5px] rounded-full bg-[#EEE9FF] px-[9px] py-[3px] text-[12px] font-semibold text-[#5B3FD1] ring-1 ring-inset ring-accent/15"
            >
              <ShieldCheck className="h-[13px] w-[13px]" strokeWidth={2.2} />
              {roleLabel}
            </span>
          </div>
          <div className="my-[4px] h-px bg-[var(--g-hairline)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
            className="flex w-full items-center gap-[10px] rounded-[10px] px-[12px] py-[10px] text-[14px] font-semibold text-[#C21C12] transition hover:bg-[#FDEEEE]"
          >
            <LogOut className="rtl-flip h-[16px] w-[16px]" strokeWidth={2.2} />
            {t("navigation.logout")}
          </button>
        </div>
      )}
    </div>
  );
}
