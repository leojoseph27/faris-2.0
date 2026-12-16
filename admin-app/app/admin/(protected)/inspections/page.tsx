"use client";

import { Suspense } from "react";
import InspectionReportsList from "@/components/InspectionReportsList";
import LoadingScreen from "@/components/LoadingScreen";

/**
 * /admin/inspections — Maintenance Inspection Reports for the Department
 * Admin. No department is sent: the backend scopes the list (and every single
 * report) to the signed-in Admin's own department.
 */
export default function AdminInspectionsPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <InspectionReportsList basePath="/admin/inspections" />
    </Suspense>
  );
}
