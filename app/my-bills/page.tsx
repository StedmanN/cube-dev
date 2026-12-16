import { redirect } from "next/navigation";
import { getAuthenticatedSession } from "@/lib/app-session";
import { resolveCubeAccess } from "@/lib/cube-rbac";
import { customerReleasedBills, latestBillsByAccount } from "@/lib/cube-bill-release";
import DevUserMenu from "@/dev-only/auth/user-menu";
import MyBillsClient from "./my-bills-client";

export default async function MyBills() {
  const session = await getAuthenticatedSession();
  if (!session?.user) redirect("/");
  const access = await resolveCubeAccess(session.user.id);
  if (!access) redirect("/access-pending");
  if (access.staff) redirect("/dashboard");
  const allowed = access.permissions.includes("bill.view");
  const released = allowed ? await customerReleasedBills(access.customerIds) : [];
  const bills = access.permissions.includes("bill.history") ? released : latestBillsByAccount(released);
  return <main className="mx-auto max-w-4xl space-y-6 p-6">
    <header className="flex items-center justify-between gap-4 print:hidden">
      <h1 className="text-3xl font-semibold">My Bills</h1><DevUserMenu name={session.user.name ?? "Customer"} previousLogin={session.devPreviousLogin} />
    </header>
    {allowed ? <MyBillsClient bills={bills} canDownload={access.permissions.includes("bill.download")} /> :
      <p>Ask a CUBE Administrator to grant bill access for your account.</p>}
  </main>;
}
