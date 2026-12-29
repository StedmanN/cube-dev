import { BarChart3, CalendarDays, Database, FileText, Home, ShieldCheck, Table2 } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppSession } from "@/lib/app-session";
import DevUserMenu from "@/dev-only/auth/user-menu";
import AdministrationSidebarLink from "@/components/administration-sidebar-link";
import ReportsClient from "./reports-client";
import { previousBillingMonth } from "./report-catalog";
import "./reports.css";

const navigation = [
  { href: "/dashboard", label: "Dashboard", icon: Home },
  { href: "/backgrounddata", label: "Background Data", icon: Database },
  { href: "/billing", label: "Billing", icon: FileText },
  { href: "/data-validation", label: "Data Validation", icon: ShieldCheck },
  { href: "/monthly-data", label: "Monthly Data", icon: CalendarDays },
  { href: "/yearly-data", label: "Yearly Data", icon: Table2 },
  { href: "/reports", label: "Report & Analysis", icon: BarChart3 },
];

export default async function ReportsPage() {
  // Same staff access boundary as the other operational pages. Customers
  // remain restricted to My Bills; no report data is loaded for them.
  const session = await getAppSession();
  if (!session?.user) redirect("/");
  const name = session.user.name?.trim() || session.user.email?.trim() || "CUBE User";

  return <div className="ce-app cube-reports">
    <header className="ce-topbar">
      <div className="ce-topbar-left">
        <div className="ce-app-grid" aria-hidden="true">{Array.from({ length: 9 }, (_, index) => <span key={index} />)}</div>
        <span className="ce-power-apps">Centralized Utility and Billing Environment</span>
      </div>
      <div className="ce-topbar-right"><DevUserMenu name={name} previousLogin={session.devPreviousLogin} /></div>
    </header>
    <div className="ce-body">
      <aside className="ce-sidebar">
        <nav className="ce-nav" aria-label="Primary navigation">
          {navigation.map(({ href, label, icon: Icon }) => <Link key={href} href={href} className={`ce-nav-item${href === "/reports" ? " ce-nav-active" : ""}`} aria-current={href === "/reports" ? "page" : undefined}>
            <Icon size={25} aria-hidden="true" /><span>{label}</span>
          </Link>)}
          <AdministrationSidebarLink userId={session.user.id} />
        </nav>
      </aside>
      <main className="ce-main reports-main">
        <div className="reports-workspace">
          <Link href="/dashboard" className="reports-mobile-back">Back to Dashboard</Link>
          <header className="reports-heading">
            <div className="reports-heading-icon"><BarChart3 size={27} aria-hidden="true" /></div>
            <div><h1>Report &amp; Analysis</h1><p>Utility, billing, facility and meter reporting.</p></div>
          </header>
          <ReportsClient defaultMonth={previousBillingMonth()} />
        </div>
      </main>
    </div>
  </div>;
}
