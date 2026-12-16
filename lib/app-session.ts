import "server-only";

import { auth } from "@/lib/auth";
import { resolveCubeAccess } from "@/lib/cube-rbac";
import { isLocalAuth } from "@/lib/auth-mode";

// DEV ONLY: exclude this connection from production promotion.
import { getDevSession } from "@/dev-only/auth/session";

export async function getAuthenticatedSession() {
  if (isLocalAuth) return getDevSession();
  return auth();
}

export async function getAppSession(scope: "staff" | "authenticated" | "write" = "staff") {
  const session = await getAuthenticatedSession();
  if (scope === "authenticated" || !isLocalAuth || !session?.user) return session;
  const access = await resolveCubeAccess(session.user.id);
  return access?.staff && (scope !== "write" || access.canWrite) ? session : null;
}

export async function requireAppSession() {
  const session = await getAppSession();
  return session?.user ? session : null;
}