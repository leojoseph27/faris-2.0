// Every guarded page is per-request: the guard reads the session
// cookie, so none of this subtree may be statically prerendered.
export const dynamic = "force-dynamic";

import { guardAdminPage } from "@/lib/adminPageAuth";
import AdminShell from "@/components/AdminShell";

/**
 * Auth gate for dashboard / reports / settings / the Superadmin console.
 * The signed-in role decides which navigation the shell draws; a
 * Department Admin never receives Superadmin navigation.
 */
export default async function ProtectedAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Server component — runs on Node.js, no Edge output.
  // guardAdminPage uses next/navigation redirect(), which throws a
  // framework-handled signal — do not wrap it in try/catch.
  const session = await guardAdminPage(false);
  return (
    <AdminShell role={session.role} email={session.email}>
      {children}
    </AdminShell>
  );
}
