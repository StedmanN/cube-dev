import { getDevSession, recordDevSessionActivity } from "@/dev-only/auth/session";
import { isLocalAuth } from "@/lib/auth-mode";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function sessionStatus(expiresAt: number | null) {
  const remainingMs = expiresAt === null ? 0 : expiresAt - Date.now();
  return remainingMs > 0
    ? Response.json({ remainingMs }, { headers })
    : new Response(null, { status: 401, headers });
}

export async function GET() {
  if (!isLocalAuth) return new Response(null, { status: 404, headers });
  const session = await getDevSession();
  return sessionStatus(session ? Date.parse(session.expires) : null);
}

export async function POST(request: Request) {
  if (!isLocalAuth) return new Response(null, { status: 404, headers });
  // The browser supplies Fetch Metadata. The custom header also prevents a form submission.
  if (request.headers.get("sec-fetch-site") !== "same-origin" || request.headers.get("x-cube-activity") !== "1") {
    return new Response(null, { status: 403, headers });
  }
  return sessionStatus(await recordDevSessionActivity());
}
