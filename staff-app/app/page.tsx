import { redirect } from "next/navigation";

/** Root redirects to the staff mobile app. */
export default function Home() {
  redirect("/staff");
}
