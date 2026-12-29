import { BarChart3, CalendarDays, Database, FileText, Home, ShieldCheck, Table2 } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthenticatedSession } from "@/lib/app-session";
import { resolveCubeAccess } from "@/lib/cube-rbac";
import DevUserMenu from "@/dev-only/auth/user-menu";
import AdministrationSidebarLink from "@/components/administration-sidebar-link";
import AdministrationClient from "./administration-client";
import "./administration.css";

const links = [
  { href: "/dashboard", label: "Dashboard", icon: Home },
  { href: "/backgrounddata", label: "Background Data", icon: Database },
  { href: "/billing", label: "Billing", icon: FileText },
  { href: "/data-validation", label: "Data Validation", icon: ShieldCheck },
  { href: "/monthly-data", label: "Monthly Data", icon: CalendarDays },
  { href: "/yearly-data", label: "Yearly Data", icon: Table2 },
  { href: "/reports", label: "Report & Analysis", icon: BarChart3 },
];

export default async function AdministrationPage() {
  const session = await getAuthenticatedSession();
  if (!session?.user) redirect("/");
  if (!(await resolveCubeAccess(session.user.id))?.administrator) redirect("/dashboard");

  return <div className="ce-app cube-admin">
    <header className="ce-topbar">
      <div className="ce-topbar-left">
        <div className="ce-app-grid" aria-hidden="true">
          {Array.from({ length: 9 }, (_, index) => <span key={index} />)}
        </div>
        <span className="ce-power-apps">Centralized Utility and Billing Environment</span>
      </div>
      <div className="ce-topbar-right"><DevUserMenu name={session.user.name ?? "Administrator"} previousLogin={session.devPreviousLogin} /></div>
    </header>
    <div className="ce-body">
      <aside className="ce-sidebar">
        <nav className="ce-nav" aria-label="Primary navigation">
          {links.map(({ href, label, icon: Icon }) => <Link key={href} href={href} className="ce-nav-item">
            <Icon size={25} aria-hidden="true" /><span>{label}</span>
          </Link>)}
          <AdministrationSidebarLink userId={session.user.id} active />
        </nav>
      </aside>
      <main className="ce-main">
        <div className="cube-admin-workspace">
          <Link className="cube-admin-mobile-back" href="/dashboard">Back to Dashboard</Link>
          <div className="cube-admin-heading">
            <div className="cube-admin-heading-icon"><ShieldCheck size={26} aria-hidden="true" /></div>
            <div>
              <h1>Administration</h1>
              <p>Manage user access and review security activity.</p>
            </div>
          </div>
          <AdministrationClient />
        </div>
      </main>
    </div>
  </div>;
}
