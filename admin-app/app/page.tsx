import { redirect } from "next/navigation";

/** Root redirects to the admin dashboard (protected by middleware). */
export default function Home() {
  redirect("/admin/dashboard");
}
