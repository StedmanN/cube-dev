import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { isLocalAuth } from "@/lib/auth-mode";
import { resolveCubeAccess } from "@/lib/cube-rbac";

export default async function AdministrationSidebarLink({ userId, active = false }: { userId: string; active?: boolean }) {
  if (!isLocalAuth || !(await resolveCubeAccess(userId))?.administrator) return null;
  return <Link href="/administration" className={active ? "ce-nav-item ce-nav-active" : "ce-nav-item"} aria-current={active ? "page" : undefined}>
    <ShieldCheck size={25} aria-hidden="true" /><span>Administration</span>
  </Link>;
}
