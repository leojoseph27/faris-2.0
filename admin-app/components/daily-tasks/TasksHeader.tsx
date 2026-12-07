"use client";

import type { ReactNode } from "react";
import { Home } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/**
 * Page heading of the Daily Tasks pages. It follows the console's header —
 * navy crumb line, large title, explanatory line, action on the right —
 * with the first crumb being the console the page belongs to.
 */
export default function TasksHeader({
  superadmin,
  title,
  subtitle,
  action,
}: {
  superadmin: boolean;
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  const { t } = useAdminI18n();
  return (
    <>
      <nav
        aria-label={t("navigation.breadcrumb")}
        className="flex flex-wrap items-center gap-[8px] text-[15px] text-charcoal"
      >
        {superadmin ? (
          <span>{t("navigation.superadminBreadcrumb")}</span>
        ) : (
          <>
            <Home className="h-[17px] w-[17px]" strokeWidth={2.2} />
            <span>{t("navigation.dashboard")}</span>
          </>
        )}
        <span className="text-charcoal/40">/</span>
        <span className="text-charcoal/60">{t("navigation.dailyTasks")}</span>
      </nav>
      <div className="mt-[8px] flex flex-col gap-[14px] md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <h1 className="text-[28px] font-bold tracking-[-0.01em] text-charcoal md:text-[34px]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-[4px] max-w-[860px] text-[16px] leading-relaxed text-charcoal/75">
              {subtitle}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </>
  );
}
