"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  adminIntlLocale,
  adminLangIsRtl,
  adminTranslate,
  ADMIN_LANG_STORAGE_KEY,
  type AdminLang,
} from "@/lib/i18n";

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

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = rtl ? "rtl" : "ltr";
  }, [lang, rtl]);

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