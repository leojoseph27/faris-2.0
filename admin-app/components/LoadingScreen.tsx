"use client";

import { Loader2 } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/** Full-page loading / redirect placeholder, in the active language. */
export default function LoadingScreen({
  labelKey = "common.loadingReports",
  spinner = true,
  as: Tag = "div",
}: {
  labelKey?: string;
  spinner?: boolean;
  as?: "div" | "main";
}) {
  const { t } = useAdminI18n();
  return (
    <Tag className="flex min-h-screen items-center justify-center gap-2 bg-[#F4F5FB] text-[15px] text-charcoal/60">
      {spinner && <Loader2 className="h-5 w-5 animate-spin" />}
      {t(labelKey)}
    </Tag>
  );
}
