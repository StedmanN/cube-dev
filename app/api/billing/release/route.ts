import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { getAppSession } from "@/lib/app-session";
import { isLocalAuth } from "@/lib/auth-mode";
import { ddb } from "@/lib/dynamo";
import { readJsonMutation } from "@/lib/json-mutation-request";
import { ADMINISTRATOR, POWER_USER } from "@/lib/cube-permissions";
import { accessAudit, RBAC_TABLE, userKey } from "@/lib/cube-rbac";
import { billReleaseStatus, currentBillKey, releaseKey, SAVED_BILL_TABLE } from "@/lib/cube-bill-release";

function invalid(error: string, status: number) { return Response.json({ error }, { status }); }
function validPeriod(period: number) { return Number.isSafeInteger(period) && period > 0; }

export async function GET(request: Request) {
  if (!isLocalAuth || !(await getAppSession())?.user) return invalid("Staff access is required.", 403);
  const period = Number(new URL(request.url).searchParams.get("period"));
  if (!validPeriod(period)) return invalid("Choose a billing period.", 400);
  return Response.json(await billReleaseStatus(period));
}

export async function POST(request: Request) {
  const session = isLocalAuth ? await getAppSession("write") : null;
  if (!session?.user) return invalid("Staff access is required.", 403);
  const { body, response } = await readJsonMutation(request);
  if (response) return response;
  const { period, versionId } = body;
  if (typeof period !== "number" || !validPeriod(period) || typeof versionId !== "string" || !versionId) {
    return invalid("Open the saved bill before releasing it.", 400);
  }
  try {
    const { current, released } = await billReleaseStatus(period);
    if (!current || current.versionId !== versionId) return invalid("The saved version changed. Open and review the latest saved bill.", 409);
    if (released?.versionId === versionId) return Response.json({ released });
    const next = { ...current, period, releasedAt: new Date().toISOString() };
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: {
        TableName: SAVED_BILL_TABLE, Key: currentBillKey(period),
        ConditionExpression: "CurrentVersionId = :id", ExpressionAttributeValues: { ":id": versionId },
      } },
      { ConditionCheck: {
        TableName: RBAC_TABLE, Key: userKey(session.user.id),
        ConditionExpression: "enabled = :yes AND roleId IN (:admin, :power)",
        ExpressionAttributeValues: { ":yes": true, ":admin": ADMINISTRATOR, ":power": POWER_USER },
      } },
      { Put: {
        TableName: RBAC_TABLE, Item: { ...releaseKey(period), ...next },
        ConditionExpression: released ? "versionId = :previous" : "attribute_not_exists(PK)",
        ...(released ? { ExpressionAttributeValues: { ":previous": released.versionId } } : {}),
      } },
      { Put: accessAudit(session.user.id, "release-bill", String(period), { before: released, after: next }) },
    ] }));
    return Response.json({ released: next });
  } catch (error) {
    if (error instanceof Error && (error.name === "TransactionCanceledException" || error.name === "TransactionConflictException")) {
      return invalid("Billing or access changed. Reload and review the saved bill.", 409);
    }
    console.error("CUBE bill release failed", error);
    return invalid("Unable to release this bill. Try again.", 503);
  }
}
