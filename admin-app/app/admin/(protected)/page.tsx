"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** /admin on the desktop app redirects to the reports dashboard. */
export default function AdminRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/admin/dashboard");
  }, [router]);
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F4F5FB] text-[15px] text-charcoal/60">
      Redirecting to Reports…
    </main>
  );
}
