"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import LoadingScreen from "@/components/LoadingScreen";

/** /admin on the desktop app redirects to the reports dashboard. */
export default function AdminRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/admin/dashboard");
  }, [router]);
  return <LoadingScreen as="main" labelKey="common.redirecting" spinner={false} />;
}
