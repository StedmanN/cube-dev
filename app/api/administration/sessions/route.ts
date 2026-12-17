import { getAuthenticatedSession } from "@/lib/app-session";
import { isLocalAuth } from "@/lib/auth-mode";
import { AccessError, resolveCubeAccess } from "@/lib/cube-rbac";
import { readJsonMutation } from "@/lib/json-mutation-request";
import { listActiveDevSessions, terminateActiveDevSession } from "@/dev-only/auth/admin-sessions";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

async function administrator() {
  if (!isLocalAuth) throw new AccessError("Not available.", 404);
  const session = await getAuthenticatedSession();
  if (!session?.user) throw new AccessError("Sign in to continue.", 401);
  if (!(await resolveCubeAccess(session.user.id))?.administrator) throw new AccessError("Administrator access is required.", 403);
  return session.user.id;
}

function fail(error: unknown) {
  if (error instanceof AccessError) return Response.json({ error: error.message }, { status: error.status, headers });
  console.error("CUBE session administration unavailable", error instanceof Error ? error.name : "Unknown error");
  return Response.json({ error: "Session administration is unavailable." }, { status: 503, headers });
}

export async function GET() {
  try {
    const actor = await administrator();
    const sessions = await listActiveDevSessions(actor);
    return Response.json({ sessions, serverTime: Date.now() }, { headers });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await administrator();
    const { body, response } = await readJsonMutation(request);
    if (response) return response;
    await terminateActiveDevSession(actor, body.userId, body.actionRef, body.reason);
    return Response.json({ ok: true }, { headers });
  } catch (error) { return fail(error); }
}
