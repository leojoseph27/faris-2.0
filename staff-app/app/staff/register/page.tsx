import { redirect } from "next/navigation";

/**
 * /staff/register — staff self-registration was removed. Registration is
 * Admin-only now (Admin panel → Settings → Register Staff); anyone
 * entering the old URL is sent back to the staff start screen.
 */
export default function StaffRegisterPage() {
  redirect("/staff");
}
