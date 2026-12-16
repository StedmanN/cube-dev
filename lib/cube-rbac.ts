import "server-only";

import { randomUUID } from "node:crypto";
import { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@/lib/dynamo";
import { ADMINISTRATOR, CUSTOMER, POWER_USER, READ_ONLY, type AccessAssignment, type CustomerRole } from "@/lib/cube-permissions";

export const RBAC_TABLE = "p72-CUBE-RBAC";
export const AUDIT_TABLE = "p72-CUBE-AUDIT";
export const AUDIT_PARTITION = "APP#cube#ENV#dev";
export const ACCESS_STATE = { PK: "STATE", SK: "ACCESS" };
export const userKey = (id: string) => ({ PK: "USER", SK: id });
type Key = { PK: string; SK: string };
type AccessState = { revision: number; administratorCount: number };

export class AccessError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export async function readRbac<T>(key: Key) {
  const result = await ddb.send(new GetCommand({ TableName: RBAC_TABLE, Key: key, ConsistentRead: true }));
  return (result.Item as T | undefined) ?? null;
}

export async function listRbac<T>(partition: string) {
  const items: (T & Key)[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const result = await ddb.send(new QueryCommand({
      TableName: RBAC_TABLE, KeyConditionExpression: "PK = :partition",
      ExpressionAttributeValues: { ":partition": partition }, ExclusiveStartKey: cursor, ConsistentRead: true,
    }));
    items.push(...(result.Items ?? []) as (T & Key)[]);
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return items;
}

type DevLogin = {
  username: string;
  name?: string;
  email?: string;
  enabled?: boolean;
  passwordHash?: string;
  groups?: string[];
  sessionVersion?: string;
};

export type UserRecord = AccessAssignment & {
  devLogin?: Pick<DevLogin, "name" | "email" | "passwordHash" | "groups">;
  removed?: boolean;
  sessionVersion?: string;
};

export function publicAssignment(row: AccessAssignment | null): AccessAssignment | null {
  if (!row) return null;
  const { roleId, enabled, customerIds, permissions } = row;
  return { roleId, enabled, customerIds, ...(permissions ? { permissions } : {}) };
}

function hasDevPassword(hash?: string) {
  return typeof hash === "string" && /^scrypt\$131072\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(hash);
}

export async function findDevLogin(input: string): Promise<DevLogin | null> {
  const username = input.trim().toLowerCase();
  const row = await readRbac<UserRecord>(userKey("dev:" + username));
  if (!row?.devLogin || row.removed) return null;
  return { ...row.devLogin, username, enabled: true, sessionVersion: row.sessionVersion };
}

export async function localAccounts(rows?: (UserRecord & Key)[]) {
  const assignments = rows ?? await listRbac<UserRecord>("USER");
  return assignments.flatMap(row => {
    if (!row.devLogin || row.removed || !row.SK.startsWith("dev:")) return [];
    const username = row.SK.slice(4);
    return [{
      id: row.SK, username, email: row.devLogin.email ?? "", name: row.devLogin.name || username,
      hasPassword: hasDevPassword(row.devLogin.passwordHash),
    }];
  });
}

export async function resolveCubeAccess(id: string) {
  try {
    const assignment = await readRbac<UserRecord>(userKey(id));
    if (!assignment?.enabled || assignment.removed) return null;
    const administrator = assignment.roleId === ADMINISTRATOR;
    const canWrite = administrator || assignment.roleId === POWER_USER;
    const staff = canWrite || assignment.roleId === READ_ONLY;
    if (assignment.roleId === CUSTOMER) {
      if (!assignment.permissions?.includes("bill.view") || !assignment.customerIds.length) return null;
      return { administrator: false, staff: false, canWrite: false, permissions: assignment.permissions, customerIds: assignment.customerIds };
    }
    const role = staff ? null : await readRbac<CustomerRole>({ PK: "ROLE", SK: assignment.roleId });
    if (!staff && !role) return null;
    const customerIds = role?.customerId ? assignment.customerIds.filter(id => id === role.customerId) : assignment.customerIds;
    if (!staff && (!role?.permissions.includes("bill.view") || !customerIds.length)) return null;
    return { administrator, staff, canWrite, permissions: role?.permissions ?? [], customerIds };
  } catch (error) {
    if (error instanceof Error && error.name === "ResourceNotFoundException") return null;
    throw error;
  }
}

export function accessAudit(actor: string, action: string, target: string, details?: object, outcome = "success") {
  const timestamp = new Date().toISOString();
  return {
    TableName: AUDIT_TABLE,
    Item: { PK: AUDIT_PARTITION, SK: `EVENT#${timestamp}#${randomUUID()}`, event: action, actor, target, timestamp, outcome, ...details },
    ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
  };
}

export async function accessState(actor: string) {
  // Read the revision before any authorization or target lookup used by the write.
  const state = await readRbac<AccessState>(ACCESS_STATE);
  if (!state || !(await resolveCubeAccess(actor))?.administrator) throw new AccessError("Administrator access is required.", 403);
  return state;
}

export async function commitAccessChange(
  state: AccessState, count: number, key: Key, values: object, actor: string, action: string, details: object, deleteRecord = false,
) {
  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { Update: {
        TableName: RBAC_TABLE, Key: ACCESS_STATE,
        UpdateExpression: "SET revision = revision + :one, administratorCount = :count",
        ConditionExpression: "revision = :revision AND :count >= :one",
        ExpressionAttributeValues: { ":revision": state.revision, ":one": 1, ":count": count },
      } },
      deleteRecord ? { Delete: { TableName: RBAC_TABLE, Key: key } }
        : { Put: { TableName: RBAC_TABLE, Item: { ...key, ...values } } },
      { Put: accessAudit(actor, action, key.SK, details) },
    ] }));
  } catch (error) {
    if (error instanceof Error && (error.name === "TransactionCanceledException" || error.name === "TransactionConflictException")) {
      throw new AccessError("Access changed or could not be saved. Reload and review your change.", 409);
    }
    throw error;
  }
}
