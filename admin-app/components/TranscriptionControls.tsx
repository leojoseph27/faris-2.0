"use client";

import { FileText } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";

export type TransLang = "en" | "ar";

/**
 * Control bar above the AI Generated Report.
 * "View Original Transcription" opens the complete transcription
 * interface; the English/Arabic pills choose the transcription display
 * language — fully independent of the AI report's own language selector.
 */
export default function TranscriptionControls({
  lang,
  onLangChange,
  open,
  onToggleOpen,
}: {
  lang: TransLang;
  onLangChange: (lang: TransLang) => void;
  open: boolean;
  onToggleOpen: () => void;
}) {
  const { t } = useAdminI18n();
  return (
    <div className="flex items-center justify-between surface px-[16px] py-[12px]">
      <button
        type="button"
        onClick={onToggleOpen}
        aria-expanded={open}
        className="flex items-center gap-[10px] text-[17px] font-bold text-accent transition hover:opacity-80"
      >
        <FileText className="h-[22px] w-[22px]" strokeWidth={2} />
        {open ? t("transcriptions.hideOriginalTranscription") : t("transcriptions.viewOriginalTranscription")}
      </button>

      <div className="segmented">
        {(
          [
            { code: "en" as TransLang, label: t("aiReport.englishUk") },
            { code: "ar" as TransLang, label: t("aiReport.arabicLanguage") },
          ]
        ).map((l) => (
          <button
            key={l.code}
            type="button"
            onClick={() => onLangChange(l.code)}
            aria-pressed={lang === l.code}
          >
            {l.label}
          </button>
        ))}
      </div>
    </div>
  );
}
