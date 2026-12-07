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

/** The translate function handed to helpers outside React components. */
export type AdminT = (key: string, params?: Record<string, string | number>) => string;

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
      // Arabic: each inserted value is a bidi isolate (FSI…PDI), so English
      // names, e-mails, task numbers and times keep their own order and the
      // punctuation/arrows around them follow the Arabic sentence.
      text = text.replaceAll(`{${p}}`, lang === "ar" ? `\u2068${String(v)}\u2069` : String(v));
    }
  }
  return text;
}

/**
 * Picks an Intl locale for dates/times matching the active language.
 * Arabic uses Kuwaiti Arabic month/day names with Latin digits (`nu-latn`),
 * so times, task numbers, IDs and durations read the same in both languages.
 */
export function adminIntlLocale(lang: AdminLang): string {
  return lang === "ar" ? "ar-KW-u-nu-latn" : "en-GB";
}

/**
 * Like `adminTranslate`, but placeholders may be React nodes (e.g. a bold
 * name). Returns the pieces in order so the sentence keeps the word order
 * of the active language.
 */
export function adminTranslateParts<N>(
  lang: AdminLang,
  key: string,
  params: Record<string, N | string | number>,
): Array<N | string> {
  const text = adminTranslate(lang, key);
  const parts: Array<N | string> = [];
  let last = 0;
  for (const m of text.matchAll(/\{(\w+)\}/g)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push(text.slice(last, idx));
    const v = params[m[1]];
    const iso = (s: string) => (lang === "ar" ? `\u2068${s}\u2069` : s);
    parts.push(
      v === undefined ? m[0] : typeof v === "number" ? iso(String(v)) : typeof v === "string" ? iso(v) : (v as N),
    );
    last = idx + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** "Audio 3" (the label the API mapping gives each recording) in the active language. */
export function audioName(name: string, t: AdminT): string {
  const m = /^Audio (\d+)$/.exec(name);
  return m ? t("transcriptions.audioN", { n: m[1] }) : name;
}
