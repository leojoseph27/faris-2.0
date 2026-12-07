"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import LoadingScreen from "@/components/LoadingScreen";

/** /staff on the desktop app redirects to the reports dashboard. */
export default function StaffRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/");
  }, [router]);
  return <LoadingScreen as="main" labelKey="common.redirecting" spinner={false} />;
}
