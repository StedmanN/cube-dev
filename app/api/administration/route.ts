import { randomUUID } from "node:crypto";
import { GetCommand, PutCommand, QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { getAuthenticatedSession } from "@/lib/app-session";
import { isLocalAuth } from "@/lib/auth-mode";
import { readJsonMutation } from "@/lib/json-mutation-request";
import { ddb } from "@/lib/dynamo";
import { ADMINISTRATOR, CUSTOMER, POWER_USER, READ_ONLY, CUSTOMER_PERMISSIONS, type CustomerPermission, type CustomerRole } from "@/lib/cube-permissions";
import { AUDIT_PARTITION, AUDIT_TABLE, AccessError, accessAudit, accessState, commitAccessChange, listRbac, localAccounts, publicAssignment, resolveCubeAccess, userKey, type UserRecord } from "@/lib/cube-rbac";

import { hashDevPassword } from "@/dev-only/auth/users.mjs";

const CUSTOMERS = "p72-CUBE-CUSTOMERS";
function fail(error: unknown) {
  if (error instanceof AccessError) return Response.json({ error: error.message }, { status: error.status });
  console.error("CUBE Administration request failed", error);
  return Response.json({ error: "Administration is unavailable. Check that the local access tables are set up." }, { status: 503 });
}

async function administrator() {
  const session = isLocalAuth ? await getAuthenticatedSession() : null;
  if (!session?.user) throw new AccessError("Sign in to continue.", 401);
  if (!(await resolveCubeAccess(session.user.id))?.administrator) throw new AccessError("Administrator access is required.", 403);
  return session.user.id;
}

async function customers() {
  const list: { id: string; name: string }[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const result = await ddb.send(new ScanCommand({
      TableName: CUSTOMERS, ProjectionExpression: "CustomerID, CustomerName",
      ExclusiveStartKey: cursor,
    }));
    for (const row of result.Items ?? []) {
      if (typeof row.CustomerID === "string") list.push({ id: row.CustomerID, name: String(row.CustomerName || row.CustomerID) });
    }
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export async function GET(request: Request) {
  try {
    await administrator();
    if (new URL(request.url).searchParams.get("view") === "audit") {
      const events: Record<string, unknown>[] = [];
      let cursor: Record<string, unknown> | undefined;
      do {
        const page = await ddb.send(new QueryCommand({
          TableName: AUDIT_TABLE, KeyConditionExpression: "PK = :pk", ExclusiveStartKey: cursor,
          ExpressionAttributeValues: { ":pk": AUDIT_PARTITION },
        }));
        for (const row of page.Items ?? []) {
          events.push({
            id: row.SK, event: row.event, timestamp: row.timestamp, actor: row.actor,
            target: row.target, outcome: row.outcome, reason: row.reason, before: row.before, after: row.after,
          });
        }
        cursor = page.LastEvaluatedKey;
      } while (cursor);
      events.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
      return Response.json({ events: events.slice(0, 200) });
    }
    const [assignments, roles, billingAccounts] = await Promise.all([
      listRbac<UserRecord>("USER"), listRbac<CustomerRole>("ROLE"), customers(),
    ]);
    const accounts = await localAccounts(assignments);
    const byUser = new Map(assignments.map(row => [row.SK, row]));
    return Response.json({
      users: accounts.map(account => ({ ...account, assignment: publicAssignment(byUser.get(account.id) ?? null) })),
      roles, customers: billingAccounts,
    });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await administrator();
    const { body, response } = await readJsonMutation(request);
    if (response) return response;
    const state = await accessState(actor);
    if (body.action === "save-user" || body.action === "remove-user") {
      return await saveUser(body, actor, state);
    }
    throw new AccessError("Choose a supported user action.");
  } catch (error) { return fail(error); }
}



async function saveUser(body: Record<string, unknown>, actor: string, state: Awaited<ReturnType<typeof accessState>>) {
  const removing = body.action === "remove-user";
  const creating = !removing && body.userId === undefined;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 500) throw new AccessError("Enter a reason for this access change.");

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (creating && (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new AccessError("Enter a valid email address.");
  }
  const id = creating ? "dev:" + email : body.userId;
  if (typeof id !== "string" || !id.startsWith("dev:") || id.length > 256) throw new AccessError("Select a Dev user.");
  const key = userKey(id);
  const rows = await listRbac<UserRecord>("USER");
  const accounts = await localAccounts(rows);
  const account = accounts.find(user => user.id === id);
  const before = rows.find(row => row.SK === id) ?? null;
  if (creating && (before || accounts.some(user => user.id.toLowerCase() === id || user.email.toLowerCase() === email))) {
    throw new AccessError("This email is already associated with a Dev login.", 409);
  }
  if (removing && !account) return Response.json({ ok: true, id });
  if (!creating && !account) throw new AccessError("This user could not be found.", 404);

  const roleId = removing ? "" : body.roleId;
  if (roleId !== "" && roleId !== ADMINISTRATOR && roleId !== POWER_USER && roleId !== READ_ONLY && roleId !== CUSTOMER) {
    throw new AccessError("Choose Administrator, Power User, Read Only, Customer, or No role.");
  }
  if (!removing && typeof body.enabled !== "boolean") throw new AccessError("Choose an access status.");
  const enabled = !removing && !!roleId && body.enabled === true;

  const permissions: CustomerPermission[] = [];
  const customerIds: string[] = [];
  if (roleId === CUSTOMER) {
    if (!Array.isArray(body.permissions) || body.permissions.some(p => typeof p !== "string" || !Object.hasOwn(CUSTOMER_PERMISSIONS, p))) {
      throw new AccessError("Select valid customer permissions.");
    }
    if (!Array.isArray(body.customerIds) || body.customerIds.length > 50 ||
        body.customerIds.some(id => typeof id !== "string" || !id || id.length > 120)) {
      throw new AccessError("Select valid customer accounts.");
    }
    permissions.push(...new Set(body.permissions as CustomerPermission[]));
    customerIds.push(...new Set(body.customerIds as string[]));
    if (enabled && (!permissions.includes("bill.view") || customerIds.length === 0)) {
      throw new AccessError("Choose at least one customer account and enable View released bills.");
    }
    for (const CustomerID of customerIds) {
      const found = await ddb.send(new GetCommand({ TableName: CUSTOMERS, Key: { CustomerID }, ConsistentRead: true }));
      if (!found.Item) throw new AccessError("A selected customer account no longer exists.");
    }
  }

  const password = removing ? "" : body.password ?? "";
  if (typeof password !== "string" || (password && (password.length < 12 || password.length > 1024 || !password.trim()))
      || (creating && !password)) {
    throw new AccessError("Enter a Dev password between 12 and 1,024 characters.");
  }
  const canSignIn = Boolean(password) || Boolean(account?.hasPassword);
  if (enabled && !canSignIn) throw new AccessError("Set a Dev password before granting CUBE access.");

  const otherAdmins = rows.filter(row => row.SK !== id && row.enabled && !row.removed && row.roleId === ADMINISTRATOR
    && accounts.some(login => login.id === row.SK && login.hasPassword)).length;
  const count = otherAdmins + Number(enabled && canSignIn && roleId === ADMINISTRATOR);
  if (!count) {
    await ddb.send(new PutCommand(accessAudit(actor, String(body.action), id, { reason: "Last active Administrator" }, "denied")));
    throw new AccessError("Assign another active Administrator before removing, disabling, or changing this one.", 409);
  }

  const after: UserRecord = {
    roleId, enabled, customerIds, permissions,
    sessionVersion: (before?.enabled && !enabled) ? randomUUID() : before?.sessionVersion,
    devLogin: {
      ...before?.devLogin,
      ...(creating ? { email } : {}),
      ...(password ? { passwordHash: await hashDevPassword(password) } : {}),
    },
  };
  const action = removing ? "remove-user" : creating ? "create-user" : "save-user";
  await commitAccessChange(state, count, key, after, actor, action, {
    reason,
    before: publicAssignment(before),
    after: removing ? null : { ...publicAssignment(after), passwordChanged: Boolean(password) },
  }, removing);
  return Response.json({ ok: true, id });
}
