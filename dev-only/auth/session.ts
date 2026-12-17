import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";
import type { Session } from "next-auth";

import { findDevLogin, resolveCubeAccess } from "@/lib/cube-rbac";
import { isLocalAuth } from "@/lib/auth-mode";
import {
  ABSOLUTE_SESSION_SECONDS,
  ADMINISTRATOR_IDLE_SECONDS,
  NONPRIVILEGED_IDLE_SECONDS,
  NOTICE_ACKNOWLEDGMENT_SECONDS,
} from "@/lib/session-policy";
import { auditDevAuthEvent } from "./audit";
import { NOTICE_VERSION } from "@/lib/notice-and-consent";
import { checkDevSession, finishDevLogin, registerDevSession, reserveDevLogin, revokeDevSession } from "./session-store";
import { verifyDevCredentials } from "./users.mjs";

// Use new names so existing persistent cookies cannot carry over into this flow.
const COOKIE_NAME = "cube-dev-browser-session";
const NOTICE_COOKIE_NAME = "cube-dev-browser-notice";
const ACTIVITY_COOKIE_NAME = "cube-dev-browser-activity";
const ISSUER = "cube-dev";
const AUDIENCE = "cube-dev";
const NOTICE_AUDIENCE = "cube-dev-notice";

async function signingKey() {
  const secret = (
    await readFile(
      resolve(process.cwd(), ".dev-auth", "session-secret"),
      "utf8",
    )
  ).trim();

  if (!/^[a-f0-9]{64}$/.test(secret)) {
    throw new Error("Invalid dev session secret.");
  }

  return Buffer.from(secret, "hex");
}

async function verifySessionToken(token: string, key: Buffer, cleanup = false) {
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
    issuer: ISSUER,
    audience: AUDIENCE,
    requiredClaims: ["sub", "exp", "iat", "jti", "passwordVersion", "noticeVersion"],
    ...(cleanup ? { clockTolerance: ABSOLUTE_SESSION_SECONDS } : {}),
  });
  return payload;
}

function passwordVersion(passwordHash: string, sessionVersion?: string) {
  return createHash("sha256")
    .update(sessionVersion ? passwordHash + ":" + sessionVersion : passwordHash)
    .digest("hex");
}

async function cookieOptions() {
  const host = (await headers()).get("host") ?? "";
  const loopback =
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);

  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: !loopback,
    path: "/",
  };
}

export async function setDevNoticeAcknowledgment() {
  const issuedAt = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ noticeVersion: NOTICE_VERSION })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(NOTICE_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + NOTICE_ACKNOWLEDGMENT_SECONDS)
    .sign(await signingKey());

  (await cookies()).set(NOTICE_COOKIE_NAME, token, await cookieOptions());
}

export async function hasDevNoticeAcknowledgment(): Promise<boolean> {
  const token = (await cookies()).get(NOTICE_COOKIE_NAME)?.value;
  if (!token) return false;

  try {
    const { payload } = await jwtVerify(token, await signingKey(), {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: NOTICE_AUDIENCE,
      requiredClaims: ["exp", "iat", "noticeVersion"],
    });
    return payload.noticeVersion === NOTICE_VERSION;
  } catch {
    return false;
  }
}

export async function clearDevNoticeAcknowledgment() {
  (await cookies()).set(NOTICE_COOKIE_NAME, "", {
    ...(await cookieOptions()),
    maxAge: 0,
  });
}

export async function startDevSession(
  username: string,
  password: string,
): Promise<boolean | "no-access" | "locked"> {
  if (!isLocalAuth) throw new Error("Dev login is disabled.");
  if (!(await hasDevNoticeAcknowledgment())) return false;

  const attempt = await reserveDevLogin(username);
  if (!attempt) return "locked";
  const user = await findDevLogin(username);
  const verified = await verifyDevCredentials(username, password, user);
  if (!user?.passwordHash || !verified) {
    await finishDevLogin(username, attempt, false);
    return false;
  }
  if (!(await resolveCubeAccess("dev:" + user.username))) {
    await finishDevLogin(username, attempt, true);
    await endDevSession();
    return "no-access";
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const absoluteExpiry = issuedAt + ABSOLUTE_SESSION_SECONDS;
  const sessionId = randomUUID();
  const token = await new SignJWT({
    passwordVersion: passwordVersion(user.passwordHash, user.sessionVersion),
    noticeVersion: NOTICE_VERSION,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(sessionId)
    .setSubject(user.username)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(absoluteExpiry)
    .sign(await signingKey());

  await registerDevSession(user.username, attempt, sessionId, absoluteExpiry, passwordVersion(user.passwordHash, user.sessionVersion));
  try {
    await auditDevAuthEvent({ event: "sign_in", actor: user.username, sessionId });
  } catch (error) {
    await revokeDevSession(user.username, sessionId, true);
    throw error;
  }
  (await cookies()).set(COOKIE_NAME, token, await cookieOptions());
  (await cookies()).set(ACTIVITY_COOKIE_NAME, "", { ...(await cookieOptions()), maxAge: 0 });
  await clearDevNoticeAcknowledgment();

  return true;
}

async function readDevSession() {
  if (!isLocalAuth) return null;

  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (!token) return null;

  try {
    const key = await signingKey();
    // Tolerance allows revoking/auditing expired IDs; the server deadline
    // below is authoritative and expired tokens never authenticate.
    const payload = await verifySessionToken(token, key, true);
    if (payload.noticeVersion !== NOTICE_VERSION) return null;
    const user = await findDevLogin(payload.sub!);
    const access = user && await resolveCubeAccess("dev:" + user.username);
    if (!user?.enabled || !user.passwordHash || !access ||
        payload.passwordVersion !== passwordVersion(user.passwordHash, user.sessionVersion)) {
      await revokeDevSession(payload.sub!, payload.jti!);
      return null;
    }
    const idleSeconds = access.administrator ? ADMINISTRATOR_IDLE_SECONDS : NONPRIVILEGED_IDLE_SECONDS;
    const status = await checkDevSession(user.username, payload.jti!, idleSeconds, false, passwordVersion(user.passwordHash, user.sessionVersion));
    if (!status) return null;
    if (status.status !== "active") {
      await auditDevAuthEvent({ event: status.status, actor: user.username, sessionId: payload.jti!, deadline: status.expiresAt * 1000 })
        .catch(() => console.error("CUBE Dev could not persist the session-timeout audit event."));
      return null;
    }
    if (Date.now() >= payload.exp! * 1000) return null;
    return { user, expiresAt: status.expiresAt * 1000, sessionId: payload.jti!, idleSeconds, previousLogin: status.previousLogin };

  } catch {
    return null;
  }
}

export async function getDevSession(): Promise<Session | null> {
  const session = await readDevSession();
  if (!session) return null;

  const { user, expiresAt } = session;
  return {
    expires: new Date(expiresAt).toISOString(),
    devPreviousLogin: session.previousLogin === undefined ? null : new Date(session.previousLogin * 1000).toISOString(),
    user: {
      id: `dev:${user.username.trim()}`,
      name: user.name || user.username,
      email: user.email || null,
      groups: Array.isArray(user.groups)
        ? user.groups.filter((group) => typeof group === "string")
        : [],
    },
  };
}

function sessionView(sessionId: string) {
  return createHash("sha256").update("activity:" + sessionId).digest("hex");
}

export async function getDevSessionStatus() {
  const session = await readDevSession();
  return session ? { expiresAt: session.expiresAt, view: sessionView(session.sessionId) } : null;
}

export async function recordDevSessionActivity(expectedView: string) {
  const session = await readDevSession();
  if (!session || Date.now() >= session.expiresAt) return null;
  const view = sessionView(session.sessionId);
  if (expectedView !== view) return "changed" as const;

  const status = await checkDevSession(session.user.username, session.sessionId, session.idleSeconds, true);
  if (!status) return null;
  if (status.status !== "active") {
    await auditDevAuthEvent({ event: status.status, actor: session.user.username, sessionId: session.sessionId, deadline: status.expiresAt * 1000 })
      .catch(() => console.error("CUBE Dev could not persist the session-timeout audit event."));
    return null;
  }
  return { expiresAt: status.expiresAt * 1000, view };
}

export async function clearDevSessionCookies() {
  const jar = await cookies();
  const expired = { ...(await cookieOptions()), maxAge: 0 };
  jar.set(COOKIE_NAME, "", expired);
  jar.set(ACTIVITY_COOKIE_NAME, "", expired);
  jar.set(NOTICE_COOKIE_NAME, "", expired);
}

export async function endDevSession() {
  if (!isLocalAuth) throw new Error("Dev login is disabled.");

  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (token) {
    const key = await signingKey();
    // Logout can revoke a valid sign-in token after the idle timeout has elapsed.
    const payload = await verifySessionToken(token, key, true).catch(() => null);
    if (payload && await revokeDevSession(payload.sub!, payload.jti!)) {
      await auditDevAuthEvent({ event: "logout", actor: payload.sub!, sessionId: payload.jti! })
        .catch(() => console.error("CUBE Dev could not persist the logout audit event."));
    }
  }

  await clearDevSessionCookies();
}
