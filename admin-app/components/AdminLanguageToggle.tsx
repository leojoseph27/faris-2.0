"use client";

import { Languages } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import type { AdminLang } from "@/lib/i18n";

/**
 * English ⇄ العربية toggle for the Admin/Super Admin portals. One button —
 * it shows the language you would switch TO. Two variants:
 *   - "light"  (default) for white cards/pages — dark text
 *   - "onDark" for the navy header bars — white text
 */
export default function AdminLanguageToggle({
  compact = false,
  variant = "light",
}: {
  compact?: boolean;
  variant?: "light" | "onDark";
}) {
  const { lang, setLang } = useAdminI18n();
  const next: AdminLang = lang === "en" ? "ar" : "en";
  const label = lang === "en" ? "العربية" : "English";

  const sizeCls = compact
    ? "h-[34px] px-[10px] text-[13px]"
    : "h-[38px] px-[12px] text-[14px]";
  const skinCls =
    variant === "onDark"
      ? "border border-white/20 bg-white/10 text-white hover:bg-white/20"
      : "border border-[#D8DCE8] bg-white text-charcoal hover:bg-[#F4F5FB]";

  return (
    <button
      type="button"
      onClick={() => setLang(next)}
      aria-label={lang === "en" ? "Switch to Arabic" : "التبديل إلى الإنجليزية"}
      title={lang === "en" ? "العربية / Arabic" : "English / العربية"}
      className={`flex shrink-0 items-center gap-[6px] rounded-[10px] font-semibold transition active:scale-95 ${sizeCls} ${skinCls}`}
    >
      <Languages className="h-[16px] w-[16px] shrink-0 opacity-80" strokeWidth={2} />
      <span dir="auto">{label}</span>
    </button>
  );
}
