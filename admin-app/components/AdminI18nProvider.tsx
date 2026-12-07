"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Fragment, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import {
  adminIntlLocale,
  adminTranslateParts,
  adminLangIsRtl,
  adminTranslate,
  ADMIN_LANG_STORAGE_KEY,
  type AdminLang,
} from "@/lib/i18n";
import { setDisplayLocale as setDataDisplayLocale } from "@/lib/data";
import { setDisplayLocale as setTicketDisplayLocale } from "@/lib/tickets";

/**
 * Language context for the Admin/Super Admin portals (English ⇄ Arabic),
 * following the Staff portal's I18nProvider pattern: the choice persists in
 * localStorage, drives every label via `t()`, and flips the document to
 * RTL for Arabic.
 */

interface AdminI18nValue {
  lang: AdminLang;
  setLang: (lang: AdminLang) => void;
  /** Translate "namespace.key", substituting {placeholder} params. */
  t: (key: string, params?: Record<string, string | number>) => string;
  /** Translate "namespace.key" where placeholders are React nodes (bold names, links). */
  tn: (key: string, params: Record<string, ReactNode>) => ReactNode;
  rtl: boolean;
  /** Intl locale matching the active language (dates/times). */
  intlLocale: string;
}

const AdminI18nContext = createContext<AdminI18nValue | null>(null);

export function AdminI18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<AdminLang>("en");

  useEffect(() => {
    try {
      const stored = localStorage.getItem(ADMIN_LANG_STORAGE_KEY);
      if (stored === "ar" || stored === "en") setLangState(stored);
    } catch {
      /* storage unavailable — English stays */
    }
  }, []);

  const rtl = adminLangIsRtl(lang);

  // Human-readable date/time formatting in lib/data and lib/tickets follows
  // the active language (display only, never serialization or filtering).
  // Applied during render, before any child formats a date, so the very
  // render that switches the language already shows localized dates.
  const locale = adminIntlLocale(lang);
  const appliedLocale = useRef<string | null>(null);
  if (appliedLocale.current !== locale) {
    appliedLocale.current = locale;
    setDataDisplayLocale(locale);
    setTicketDisplayLocale(locale);
  }

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = rtl ? "rtl" : "ltr";
  }, [lang, rtl]);

  // Tab title in the active language. Next re-applies the static metadata
  // title on every navigation, so this follows the route too.
  const pathname = usePathname();
  useEffect(() => {
    const title = adminTranslate(lang, "navigation.appNameTitle");
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    // Next.js writes the static metadata title back after navigations;
    // put the translated one back whenever that happens.
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [lang, pathname]);

  const setLang = useCallback((next: AdminLang) => {
    setLangState(next);
    try {
      localStorage.setItem(ADMIN_LANG_STORAGE_KEY, next);
    } catch {
      /* storage unavailable — the choice applies for this session only */
    }
  }, []);

  const value = useMemo<AdminI18nValue>(
    () => ({
      lang,
      setLang,
      t: (key, params) => adminTranslate(lang, key, params),
      tn: (key, params) =>
        adminTranslateParts<ReactNode>(lang, key, params).map((part, i) => <Fragment key={i}>{part}</Fragment>),
      rtl,
      intlLocale: adminIntlLocale(lang),
    }),
    [lang, setLang, rtl],
  );

  return <AdminI18nContext.Provider value={value}>{children}</AdminI18nContext.Provider>;
}

export function useAdminI18n(): AdminI18nValue {
  const ctx = useContext(AdminI18nContext);
  if (!ctx) throw new Error("useAdminI18n must be used within AdminI18nProvider");
  return ctx;
}