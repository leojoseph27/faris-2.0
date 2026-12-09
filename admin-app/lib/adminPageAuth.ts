import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { jwtVerify } from "jose";

/**
 * Server-side page guard replacing the old Edge middleware (Vercel
 * Services do not support Edge Runtime functions).
 *
 * - verified management token → allowed
 * - mustChangePassword       → redirected to /admin/change-password unless
 *   the change-password page itself is being viewed (allowMustChange)
 * - no/invalid token         → redirected to /admin/login
 * - requireRole "superadmin" → Department Admins are redirected to their
 *   own dashboard (the backend refuses the Superadmin APIs for them anyway)
 *
 * Returns the signed-in role so the layout can show the right navigation.
 * Runs on the Node.js runtime inside the route-group layouts.
 */

export type PageRole = "admin" | "superadmin";

export interface AdminPageSession {
  role: PageRole;
  email: string;
  mustChange: boolean;
}

export async function guardAdminPage(
  allowMustChange: boolean,
  requireRole?: "superadmin",
): Promise<AdminPageSession> {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_SECRET is missing or too short.");
  }

  const store = await cookies();
  const token = store.get("blk_admin_token")?.value;
  let valid = false;
  let mustChange = false;
  let role: PageRole = "admin";
  let email = "";
  if (token) {
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
      // The token only decides which shell to draw. Which DATA the session
      // may see is settled per request by the backend, which re-reads the
      // account (active, department, token version) every time.
      valid = payload.role === "admin" || payload.role === "superadmin";
      role = payload.role === "superadmin" ? "superadmin" : "admin";
      mustChange = Boolean(payload.mustChangePassword);
      email = typeof payload.email === "string" ? payload.email : "";
    } catch {
      valid = false;
    }
  }

  if (!valid) {
    redirect("/admin/login");
  }
  if (mustChange && !allowMustChange) {
    redirect("/admin/change-password");
  }
  if (requireRole === "superadmin" && role !== "superadmin") {
    redirect("/admin/dashboard");
  }
  return { role, email, mustChange };
}
