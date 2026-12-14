import type { Metadata, Viewport } from "next";
import {
  Noto_Sans_Arabic,
  Noto_Sans_Devanagari,
  Noto_Sans_Malayalam,
  Noto_Sans_Tamil,
  Noto_Sans_Telugu,
} from "next/font/google";
import { I18nProvider } from "@/components/I18nProvider";
import { TooltipHost } from "@/components/Tooltip";
import PwaRegister from "@/components/PwaRegister";
import "./globals.css";

/**
 * Per-script Noto fonts, each exposed as a CSS variable. globals.css maps
 * `html[lang=…]` to the right variable, so complex scripts (Malayalam
 * vowel signs, Devanagari matras, Tamil spacing, Telugu vowel marks,
 * Arabic shaping) always render with a font that supports them.
 */
const notoArabic = Noto_Sans_Arabic({
  subsets: ["arabic"],
  variable: "--font-ar",
  display: "swap",
});
const notoDevanagari = Noto_Sans_Devanagari({
  subsets: ["devanagari"],
  variable: "--font-hi",
  display: "swap",
});
const notoMalayalam = Noto_Sans_Malayalam({
  subsets: ["malayalam"],
  variable: "--font-ml",
  display: "swap",
});
const notoTamil = Noto_Sans_Tamil({
  subsets: ["tamil"],
  variable: "--font-ta",
  display: "swap",
});
const notoTelugu = Noto_Sans_Telugu({
  subsets: ["telugu"],
  variable: "--font-te",
  display: "swap",
});

export const metadata: Metadata = {
  title: "BLK Users – Staff Field Reporting System",
  description: "Face-verified labor task monitoring with local media storage",
  // PWA: standalone installable app (service worker registered by PwaRegister).
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "FARIS",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // viewportFit=cover lets content reach screen edges in standalone mode;
  // safe-area insets are applied per layout container (see LaborPage).
  viewportFit: "cover",
  themeColor: "#10152A",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${notoArabic.variable} ${notoDevanagari.variable} ${notoMalayalam.variable} ${notoTamil.variable} ${notoTelugu.variable}`}
    >
      <body>
        <I18nProvider>{children}</I18nProvider>
        <TooltipHost />
        <PwaRegister />
      </body>
    </html>
  );
}
