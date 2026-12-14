import { redirect } from "next/navigation";
import { getAuthenticatedSession } from "@/lib/app-session";
import { devLogout } from "@/dev-only/auth/actions";

export default async function AccessPending() {
  if (!(await getAuthenticatedSession())?.user) redirect("/");
  return <main className="mx-auto max-w-xl space-y-4 p-8">
    <h1 className="text-2xl font-semibold">CUBE access is pending</h1>
    <p>Ask a CUBE Administrator to assign your login a role.</p>
    <form action={devLogout}><button className="rounded border px-4 py-2">Sign out</button></form>
  </main>;
}
