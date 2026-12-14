import type { Metadata } from "next";
import { Noto_Sans_Arabic } from "next/font/google";
import { AdminI18nProvider } from "@/components/AdminI18nProvider";
import { TooltipHost } from "@/components/Tooltip";
import { ADMIN_LANG_STORAGE_KEY } from "@/lib/i18n";
import "./globals.css";

/**
 * Arabic script font, the same Noto Sans Arabic the Staff portal uses.
 * Exposed as `--font-ar`; globals.css applies it only to `html[lang="ar"]`,
 * so the English typography is unchanged.
 */
const notoArabic = Noto_Sans_Arabic({
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-ar",
  display: "swap",
});

export const metadata: Metadata = {
  title: "BLK Users — Admin Dashboard",
  description: "Admin dashboard for the staff field reporting system",
};

/**
 * Applies the saved language to <html> before the first paint, so an
 * Arabic session reloads straight into RTL instead of flashing the LTR
 * layout. AdminI18nProvider keeps lang/dir in step afterwards.
 */
const restoreDirection = `try{var l=localStorage.getItem(${JSON.stringify(
  ADMIN_LANG_STORAGE_KEY,
)});if(l==="ar"){document.documentElement.lang="ar";document.documentElement.dir="rtl";}}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // lang/dir are set per-language by AdminI18nProvider (Arabic → RTL).
    <html lang="en" dir="ltr" className={notoArabic.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: restoreDirection }} />
      </head>
      <body className="font-sans">
        <AdminI18nProvider>{children}</AdminI18nProvider>
        <TooltipHost />
      </body>
    </html>
  );
}
