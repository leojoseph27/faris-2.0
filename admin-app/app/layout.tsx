import type { Metadata } from "next";
import { AdminI18nProvider } from "@/components/AdminI18nProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "BLK Users — Admin Dashboard",
  description: "Admin dashboard for the staff field reporting system",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // lang/dir are set per-language by AdminI18nProvider (Arabic → RTL).
    <html lang="en" suppressHydrationWarning>
      <body className="font-sans">
        <AdminI18nProvider>{children}</AdminI18nProvider>
      </body>
    </html>
  );
}
