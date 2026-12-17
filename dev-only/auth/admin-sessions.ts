import "server-only";

import { createHash } from "node:crypto";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@/lib/dynamo";
import { ADMINISTRATOR } from "@/lib/cube-permissions";
import { AccessError, accessAudit, listRbac, readRbac, RBAC_TABLE, resolveCubeAccess, userKey, type UserRecord } from "@/lib/cube-rbac";
import { ADMINISTRATOR_IDLE_SECONDS, NONPRIVILEGED_IDLE_SECONDS } from "@/lib/session-policy";
import { devSessionKey, type DevAuthState } from "./session-store";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
// Separate, non-authenticating selector. Neither the cookie ID nor its stored
// hash is sent to the browser or included in the audit event.
const selector = (ref: string) => digest("cube-admin-session:" + ref);
const nowSeconds = () => Math.floor(Date.now() / 1000);

function deadline(state: DevAuthState, user: UserRecord, now: number) {
  const active = state.active;
  const passwordHash = user.devLogin?.passwordHash;
  if (!active || !user.enabled || user.removed || !passwordHash || !Number.isFinite(state.lastLogin)) return null;
  const credentialVersion = digest(user.sessionVersion ? passwordHash + ":" + user.sessionVersion : passwordHash);
  // Existing sessions are included after their next successful auth check,
  // which backfills this binding without extending their idle deadline.
  if (active.credentialVersion !== credentialVersion) return null;
  const idleLimit = user.roleId === ADMINISTRATOR ? ADMINISTRATOR_IDLE_SECONDS : NONPRIVILEGED_IDLE_SECONDS;
  const end = Math.min(active.expiresAt, active.lastActivityAt + idleLimit);
  return Number.isFinite(end) && end > now ? end : null;
}

export async function listActiveDevSessions(actor: string) {
  const [states, users] = await Promise.all([listRbac<DevAuthState>("DEV_AUTH"), listRbac<UserRecord>("USER")]);
  const byKey = new Map(states.map(state => [state.SK, state]));
  const now = nowSeconds();
  const sessions = await Promise.all(users.map(async user => {
    if (!user.SK.startsWith("dev:")) return null;
    const username = user.SK.slice(4);
    const state = byKey.get(devSessionKey(username).SK);
    const end = state && deadline(state, user, now);
    if (!state?.active || !end || !(await resolveCubeAccess(user.SK))) return null;
    return {
      userId: user.SK, username, name: user.devLogin?.name || username, roleId: user.roleId,
      signedInAt: state.lastLogin! * 1000, lastActivityAt: state.active.lastActivityAt * 1000,
      expiresAt: end * 1000, actionRef: selector(state.active.ref), current: actor === user.SK,
    };
  }));
  return sessions.filter(session => session !== null).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

export async function terminateActiveDevSession(actor: string, target: unknown, actionRef: unknown, reason: unknown) {
  if (typeof target !== "string" || !target.startsWith("dev:") || target.length > 256 ||
      typeof actionRef !== "string" || !/^[a-f0-9]{64}$/.test(actionRef) ||
      typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) {
    throw new AccessError("Select an active session and enter a reason (up to 500 characters).");
  }
  if (actor === target) throw new AccessError("Use Sign Out to end your own session.");
  const key = devSessionKey(target.slice(4));
  const [state, user] = await Promise.all([readRbac<DevAuthState>(key), readRbac<UserRecord>(userKey(target))]);
  const now = nowSeconds();
  if (!state?.active || !user || !deadline(state, user, now) || selector(state.active.ref) !== actionRef) {
    throw new AccessError("That session has ended or changed. Refresh and review the new session.", 409);
  }
  const idleLimit = user.roleId === ADMINISTRATOR ? ADMINISTRATOR_IDLE_SECONDS : NONPRIVILEGED_IDLE_SECONDS;
  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: {
        TableName: RBAC_TABLE, Key: userKey(actor),
        ConditionExpression: "#enabled = :enabled AND #role = :admin AND (attribute_not_exists(#removed) OR #removed = :removed)",
        ExpressionAttributeNames: { "#enabled": "enabled", "#role": "roleId", "#removed": "removed" },
        ExpressionAttributeValues: { ":enabled": true, ":admin": ADMINISTRATOR, ":removed": false },
      } },
      { Update: {
        TableName: RBAC_TABLE, Key: key,
        UpdateExpression: "SET #revision = #revision + :one REMOVE #active",
        ConditionExpression: "#active.#ref = :ref AND #active.#expires > :now AND #active.#activity > :idleCutoff",
        ExpressionAttributeNames: { "#revision": "revision", "#active": "active", "#ref": "ref", "#expires": "expiresAt", "#activity": "lastActivityAt" },
        ExpressionAttributeValues: { ":one": 1, ":ref": state.active.ref, ":now": now, ":idleCutoff": now - idleLimit },
      } },
      { Put: accessAudit(actor, "terminate-session", target, { reason: reason.trim() }) },
    ] }));
  } catch (error) {
    if (error instanceof Error && ["TransactionCanceledException", "TransactionConflictException"].includes(error.name)) {
      throw new AccessError("The session or your access changed, or the audit could not be saved. Refresh and try again.", 409);
    }
    throw error;
  }
}
