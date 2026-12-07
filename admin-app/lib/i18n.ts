import translations from "./admin-translations.json";

/**
 * Admin portal i18n — English ⇄ Arabic, following the same pattern as the
 * staff portal's `lib/i18n.ts` (dictionary module + persisted selection),
 * keyed by "namespace.key" against `admin-translations.json` (535 entries,
 * generated from the translation audit — see Downloads/trans).
 *
 * Placeholders: dictionary values may contain `{name}`-style placeholders;
 * pass params and they are substituted in order, `{from} → {to}` preserved.
 * The Staff portal and its six-language dictionary are untouched.
 */

export type AdminLang = "en" | "ar";

export const ADMIN_LANG_STORAGE_KEY = "blk-admin-lang";
export const ADMIN_LANGS: ReadonlyArray<{ code: AdminLang; label: string }> = [
  { code: "en", label: "English" },
  { code: "ar", label: "العربية" },
];

type Entry = { en: string; ar?: string };
type Namespace = Record<string, Entry>;

const DICT = translations as unknown as Record<string, Namespace>;

/** Reads a language from localStorage; falls back to English. */
export function loadAdminLang(): AdminLang {
  try {
    const stored = localStorage.getItem(ADMIN_LANG_STORAGE_KEY);
    return stored === "ar" ? "ar" : "en";
  } catch {
    return "en";
  }
}

/** True when the language renders right-to-left. */
export function adminLangIsRtl(lang: AdminLang): boolean {
  return lang === "ar";
}

/**
 * Translates "namespace.key" in `lang`, falling back to English, then to the
 * key itself. `{placeholder}` tokens are substituted from `params`.
 */
export function adminTranslate(
  lang: AdminLang,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dot = key.indexOf(".");
  const ns = dot > 0 ? key.slice(0, dot) : "common";
  const k = dot > 0 ? key.slice(dot + 1) : key;
  const entry: Entry | undefined = DICT[ns]?.[k];
  let text = entry ? (lang === "ar" ? entry.ar || entry.en : entry.en) : key;
  if (params) {
    for (const [p, v] of Object.entries(params)) {
      text = text.replaceAll(`{${p}}`, String(v));
    }
  }
  return text;
}

/** Picks an Intl locale for dates/times matching the active language. */
export function adminIntlLocale(lang: AdminLang): string {
  return lang === "ar" ? "ar-KW" : "en-GB";
}
