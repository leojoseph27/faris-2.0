import { guardAdminPage } from "@/lib/adminPageAuth";

/**
 * Gate for the Superadmin console (/admin/super/*). Sits inside the
 * protected layout, so the session is already verified; here the ROLE is
 * what matters — a Department Admin is sent back to their own dashboard.
 * The backend refuses every Superadmin API for other roles regardless.
 */
export default async function SuperAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // redirect() throws a framework-handled signal — do not wrap in try/catch.
  await guardAdminPage(false, "superadmin");
  return <>{children}</>;
}
