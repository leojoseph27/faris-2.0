/**
 * Static offline fallback served by the service worker when a navigation
 * cannot reach the network. Deliberately NOT the app shell: the staff
 * portal is authentication-gated and shows live task data, so none of it
 * may be served from a cache. This page carries no protected content.
 */
export default function OfflinePage() {
  return (
    <main
      className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-gradient-to-br from-[#F7F8FF] to-[#EDF1FF] px-6 text-center"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <div className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-[#ECEEF6]">
        {/* simple crossed-cloud glyph */}
        <svg viewBox="0 0 24 24" className="h-[36px] w-[36px]" aria-hidden="true">
          <path
            d="M6.5 18a4.5 4.5 0 0 1-.42-8.98 6 6 0 0 1 11.48-1.1A4.5 4.5 0 0 1 17.5 18h-11Z"
            fill="none"
            stroke="#8E93B0"
            strokeWidth="1.8"
          />
          <line x1="4" y1="20" x2="20" y2="4" stroke="#E8352A" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </div>
      <h1 className="text-[22px] font-bold text-[#1E2952]">You are offline</h1>
      <p className="max-w-[320px] text-[15px] leading-snug text-[#1E2952]/60">
        FARIS needs a connection to show your tasks and uploads. Reconnect and try again.
      </p>
      <p dir="rtl" className="max-w-[320px] text-[15px] leading-snug text-[#1E2952]/60">
        يحتاج فارس إلى اتصال بالشبكة لعرض مهامك ورفع الملفات. أعد الاتصال وحاول مرة أخرى.
      </p>
    </main>
  );
}
