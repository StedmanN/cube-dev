import { clearDevSessionCookies, getDevSessionStatus, recordDevSessionActivity } from "@/dev-only/auth/session";
import { isLocalAuth } from "@/lib/auth-mode";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

async function sessionStatus(status: { expiresAt: number; view: string } | null | "changed") {
  if (status === "changed") return new Response(null, { status: 409, headers });
  const remainingMs = status ? status.expiresAt - Date.now() : 0;
  if (status && remainingMs > 0) return Response.json({ remainingMs, view: status.view }, { headers });
  await clearDevSessionCookies();
  return new Response(null, { status: 401, headers });
}

export async function GET() {
  if (!isLocalAuth) return new Response(null, { status: 404, headers });
  return sessionStatus(await getDevSessionStatus());
}

export async function POST(request: Request) {
  if (!isLocalAuth) return new Response(null, { status: 404, headers });
  // The browser supplies Fetch Metadata. The custom header also prevents a form submission.
  if (request.headers.get("sec-fetch-site") !== "same-origin" || !request.headers.has("x-cube-session-view")) {
    return new Response(null, { status: 403, headers });
  }
  return sessionStatus(await recordDevSessionActivity(request.headers.get("x-cube-session-view")!));
}
