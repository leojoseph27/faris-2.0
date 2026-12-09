"use client";

import type { ReactNode } from "react";
import { PageHeader } from "@/components/super/SuperUI";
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
    <PageHeader
      crumbRoot={superadmin ? t("navigation.superadminBreadcrumb") : t("navigation.dashboard")}
      crumb={t("navigation.dailyTasks")}
      title={title}
      subtitle={subtitle}
      action={action}
    />
  );
}
