import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@/lib/dynamo";
import { DEV_LOGIN_FAILURE_LIMIT, DEV_LOGIN_WINDOW_SECONDS } from "@/lib/session-policy";

// Separate Dev-only partition in the existing LOCAL RBAC table. Conditional
// writes serialize competing browser/process requests without trusting cookies
// for inactivity, lockouts, or concurrent-session limits.
const TABLE = "p72-CUBE-RBAC";
type ActiveSession = {
  ref: string;
  expiresAt: number;
  lastActivityAt: number;
  previousLogin?: number;
  credentialVersion?: string;
};
export type DevAuthState = {
  revision: number;
  failures: number[];
  lockedUntil?: number;
  attempt?: { id: string; until: number };
  lastLogin?: number;
  active?: ActiveSession;
};
type State = DevAuthState;
const seconds = () => Math.floor(Date.now() / 1000);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const key = (username: string) => ({ PK: "DEV_AUTH", SK: digest(username.trim().toLowerCase()) });
export const devSessionKey = key;

async function read(username: string): Promise<State | undefined> {
  const { Item } = await ddb.send(new GetCommand({ TableName: TABLE, Key: key(username), ConsistentRead: true }));
  return Item as State | undefined;
}

async function change<T>(username: string, fn: (state: State, now: number) => { result: T; next?: State }): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const previous = await read(username);
    const state = previous ?? { revision: 0, failures: [] };
    const { result, next } = fn(state, seconds());
    if (!next) return result;
    try {
      await ddb.send(new PutCommand({
        TableName: TABLE, Item: { ...next, ...key(username), revision: state.revision + 1 },
        ConditionExpression: previous ? "revision = :revision" : "attribute_not_exists(PK)",
        ...(previous ? { ExpressionAttributeValues: { ":revision": state.revision } } : {}),
      }));
      return result;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "ConditionalCheckFailedException") throw error;
    }
  }
  throw new Error("Concurrent authentication state changed; please retry.");
}

// Reserve an attempt before the expensive password check. A crash is counted
// conservatively as a failed attempt, and another request cannot bypass it.
export async function reserveDevLogin(username: string): Promise<string | null> {
  return change(username, (state, now) => {
    if ((state.lockedUntil ?? 0) > now || (state.attempt?.until ?? 0) > now) return { result: null };
    const failures = state.failures.filter(time => time > now - DEV_LOGIN_WINDOW_SECONDS);
    const id = randomUUID();
    failures.push(now);
    return { result: id, next: {
      ...state, failures, attempt: { id, until: now + 120 },
      lockedUntil: failures.length >= DEV_LOGIN_FAILURE_LIMIT ? now + DEV_LOGIN_WINDOW_SECONDS : undefined,
    } };
  });
}

export async function finishDevLogin(username: string, attemptId: string, valid: boolean) {
  return change(username, (state, now) => {
    if (state.attempt?.id !== attemptId || state.attempt.until <= now) return { result: false };
    return { result: true, next: {
      ...state, attempt: undefined,
      failures: valid ? [] : state.failures,
      lockedUntil: valid ? undefined : state.lockedUntil,
    } };
  });
}

// One active session per account. A successful login atomically replaces the
// older ID, while a late logout can revoke only the ID it originally received.
export async function registerDevSession(username: string, attemptId: string, sessionId: string, expiresAt: number, credentialVersion?: string) {
  return change(username, (state, now) => {
    if (state.attempt?.id !== attemptId || state.attempt.until <= now) throw new Error("Sign-in attempt expired.");
    const previousLogin = state.lastLogin;
    return { result: previousLogin, next: {
      ...state, failures: [], lockedUntil: undefined, attempt: undefined, lastLogin: now,
      active: { ref: digest(sessionId), expiresAt, lastActivityAt: now, previousLogin, credentialVersion },
    } };
  });
}

export async function checkDevSession(username: string, sessionId: string, idleSeconds: number, touch = false, credentialVersion?: string) {
  type Result = { status: "active"; expiresAt: number; previousLogin?: number }
    | { status: "idle_timeout" | "absolute_timeout"; expiresAt: number } | null;
  return change<Result>(username, (state, now) => {
    const active = state.active;
    if (!active || active.ref !== digest(sessionId)) return { result: null };
    const idleDeadline = active.lastActivityAt + idleSeconds;
    const expiresAt = Math.min(active.expiresAt, idleDeadline);
    if (now >= expiresAt) return {
      result: { status: active.expiresAt <= idleDeadline ? "absolute_timeout" : "idle_timeout", expiresAt },
      next: { ...state, active: undefined },
    };
    if (!touch || now - active.lastActivityAt < 5) return {
      result: { status: "active", expiresAt, previousLogin: active.previousLogin },
      ...(credentialVersion && !active.credentialVersion ? { next: { ...state, active: { ...active, credentialVersion } } } : {}),
    };
    return {
      result: { status: "active", expiresAt: Math.min(active.expiresAt, now + idleSeconds), previousLogin: active.previousLogin },
      next: { ...state, active: { ...active, lastActivityAt: now, ...(credentialVersion ? { credentialVersion } : {}) } },
    };
  });
}

export async function revokeDevSession(username: string, sessionId: string, rollbackLogin = false) {
  return change(username, state => {
    if (state.active?.ref !== digest(sessionId)) return { result: false };
    return { result: true, next: {
      ...state, active: undefined,
      lastLogin: rollbackLogin ? state.active.previousLogin : state.lastLogin,
    } };
  });
}
