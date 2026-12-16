"use client";

import InspectionTemplateEditor from "@/components/InspectionTemplateEditor";

/**
 * /admin/reports/inspection-template - Update Inspection Report.
 * The Department Admin edits the inspection report template of their own
 * department. Opened from the button next to the search box on the Reports
 * page. The Superadmin has no such button, and the API refuses them (403),
 * so opening this address as the Superadmin only shows that notice.
 */
export default function InspectionTemplatePage() {
  return <InspectionTemplateEditor />;
}
