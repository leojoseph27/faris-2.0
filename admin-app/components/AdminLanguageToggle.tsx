"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { ADMIN_LANGS, type AdminLang } from "@/lib/i18n";
import { Tooltip } from "@/components/Tooltip";

/**
 * English / العربية language selector for the Admin and Super Admin
 * portals: a globe button showing the active language, opening a two-item
 * menu. Switching re-renders the portal in place — same page, same
 * session — and the choice is saved for the next visit. Two skins:
 *   - "light"  (default) for white cards/pages — dark text
 *   - "onDark" for the navy header bar — white text
 */
export default function AdminLanguageToggle({
  compact = false,
  variant = "light",
}: {
  compact?: boolean;
  variant?: "light" | "onDark";
}) {
  const { lang, setLang, t } = useAdminI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const current = ADMIN_LANGS.find((l) => l.code === lang) ?? ADMIN_LANGS[0];

  // Close on outside click / Escape.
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

  function choose(code: AdminLang) {
    setOpen(false);
    if (code !== lang) setLang(code);
  }

  const sizeCls = compact ? "h-[34px] px-[10px] text-[13px]" : "h-[38px] px-[12px] text-[13.5px]";
  const skinCls =
    variant === "onDark"
      ? "border border-white/20 bg-white/10 text-white hover:bg-white/20"
      : "border border-[var(--g-line)] bg-white/80 text-charcoal shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] hover:border-[var(--g-line-strong)] hover:bg-white";

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Tooltip label={t("navigation.languageLabel")} side="bottom">
        <button
          type="button"
          data-testid="admin-language-toggle"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${t("navigation.languageLabel")}: ${current.label}`}
          onClick={() => setOpen((v) => !v)}
          className={`flex items-center gap-[6px] rounded-full font-semibold transition active:scale-[0.97] ${sizeCls} ${skinCls}`}
        >
          <Globe className="h-[16px] w-[16px] shrink-0 opacity-80" strokeWidth={2} />
          <span lang={current.code} className="max-sm:sr-only">
            {current.label}
          </span>
          <ChevronDown className="h-[14px] w-[14px] shrink-0 opacity-70" strokeWidth={2.2} />
        </button>
      </Tooltip>

      {open && (
        <div
          role="menu"
          aria-label={t("navigation.languageLabel")}
          className="glass-pop anim-pop absolute end-0 top-[calc(100%+8px)] z-[70] min-w-[170px] p-[6px] text-charcoal"
        >
          {ADMIN_LANGS.map((l) => {
            const active = l.code === lang;
            return (
              <button
                key={l.code}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                lang={l.code}
                dir={l.code === "ar" ? "rtl" : "ltr"}
                data-testid={`admin-language-${l.code}`}
                onClick={() => choose(l.code)}
                className={`flex w-full items-center justify-between gap-[12px] rounded-[10px] px-[12px] py-[9px] text-[14.5px] font-semibold transition ${
                  active ? "bg-accent-soft text-[#5B3FD1]" : "hover:bg-[#14182E]/[0.04]"
                }`}
              >
                <span>{l.label}</span>
                {active && <Check className="h-[16px] w-[16px] shrink-0" strokeWidth={2.4} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
