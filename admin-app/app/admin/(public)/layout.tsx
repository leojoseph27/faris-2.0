// The guard reads the session cookie per request; never prerender this
// subtree (a build-time attempt would fail before the dynamic API is hit).
export const dynamic = "force-dynamic";

import { guardAdminPage } from "@/lib/adminPageAuth";
import AdminShell from "@/components/AdminShell";

/**
 * Auth gate for the change-password page (mustChange users allowed). Both
 * roles use this page to replace a temporary password, so the shell is
 * provided here too (without the department filter — it is not needed yet).
 */
export default async function PublicAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await guardAdminPage(true);
  return (
    <AdminShell role={session.role} email={session.email}>
      {children}
    </AdminShell>
  );
}
