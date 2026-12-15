import { notFound } from "next/navigation";
import InspectionFormPage from "@/components/InspectionForm";

/**
 * /staff/inspection/<task id> - the Maintenance Inspection Form of a
 * completed task (opened from the document icon of the task list). Who may
 * open it is decided by the API from the session cookie, not by this page.
 */
export default async function StaffInspectionPage({ params }: { params: Promise<{ ticketId: string }> }) {
  const id = Number((await params).ticketId);
  if (!Number.isInteger(id) || id <= 0) notFound();
  return <InspectionFormPage ticketId={id} />;
}
