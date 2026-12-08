import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";
import type { Session } from "next-auth";

import { isLocalAuth } from "@/lib/auth-mode";
import {
  ABSOLUTE_SESSION_SECONDS,
  NONPRIVILEGED_IDLE_SECONDS,
  NOTICE_ACKNOWLEDGMENT_SECONDS,
} from "@/lib/session-policy";
import { auditDevAuthEvent } from "./audit";
import { NOTICE_VERSION } from "@/lib/notice-and-consent";
import { isDevSessionActive, registerDevSession, revokeDevSession } from "./session-store";
import { verifyDevCredentials } from "./users.mjs";

// Use new names so existing persistent cookies cannot carry over into this flow.
const COOKIE_NAME = "cube-dev-browser-session";
const NOTICE_COOKIE_NAME = "cube-dev-browser-notice";
const ACTIVITY_COOKIE_NAME = "cube-dev-browser-activity";
const ISSUER = "cube-dev";
const AUDIENCE = "cube-dev";
const NOTICE_AUDIENCE = "cube-dev-notice";
const ACTIVITY_AUDIENCE = "cube-dev-activity";

type DevUser = {
  username: string;
  name?: string;
  email?: string;
  passwordHash: string;
  enabled: boolean;
  groups?: string[];
};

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

async function verifySessionToken(token: string, key: Buffer) {
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
    issuer: ISSUER,
    audience: AUDIENCE,
    requiredClaims: ["sub", "exp", "iat", "jti", "passwordVersion", "noticeVersion"],
  });
  return payload;
}

async function findUser(username: string): Promise<DevUser | null> {
  const config = JSON.parse(
    await readFile(
      resolve(process.cwd(), ".dev-auth", "users.json"),
      "utf8",
    ),
  );

  if (!Array.isArray(config.users)) return null;

  const matches = config.users.filter(
    (user: DevUser) =>
      typeof user?.username === "string" &&
      user.username.trim().toLowerCase() ===
        username.trim().toLowerCase(),
  );

  if (matches.length !== 1) return null;

  const user = matches[0] as DevUser;

  return user.enabled === true &&
    typeof user.passwordHash === "string"
    ? user
    : null;
}

function passwordVersion(user: DevUser) {
  return createHash("sha256")
    .update(user.passwordHash)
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
): Promise<boolean> {
  if (!isLocalAuth) throw new Error("Dev login is disabled.");
  if (!(await hasDevNoticeAcknowledgment())) return false;

  const user = await findUser(username);
  const verified = await verifyDevCredentials(username, password);

  if (!user || !verified) return false;

  const issuedAt = Math.floor(Date.now() / 1000);
  const absoluteExpiry = issuedAt + ABSOLUTE_SESSION_SECONDS;
  const sessionId = randomUUID();
  const token = await new SignJWT({
    passwordVersion: passwordVersion(user),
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

  await registerDevSession(sessionId, absoluteExpiry);
  try {
    await auditDevAuthEvent({ event: "sign_in", actor: user.username, sessionId });
  } catch (error) {
    await revokeDevSession(sessionId, absoluteExpiry);
    throw error;
  }
  (await cookies()).set(COOKIE_NAME, token, await cookieOptions());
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
    const payload = await verifySessionToken(token, key);

    if (payload.noticeVersion !== NOTICE_VERSION) return null;

    let idleDeadline = payload.iat! + NONPRIVILEGED_IDLE_SECONDS;
    const activity = jar.get(ACTIVITY_COOKIE_NAME)?.value;
    if (activity) {
      // A late response from another login can only affect that login's session ID.
      const verified = await jwtVerify(activity, key, {
        algorithms: ["HS256"],
        issuer: ISSUER,
        audience: ACTIVITY_AUDIENCE,
        subject: payload.jti!,
        requiredClaims: ["exp"],
        // Read expired signed activity deadlines for auditing. Access is checked against the real clock below.
        clockTolerance: ABSOLUTE_SESSION_SECONDS,
      }).catch(() => null);
      if (verified) idleDeadline = Math.max(idleDeadline, verified.payload.exp!);
    }

    const expiresAt = Math.min(payload.exp!, idleDeadline) * 1000;
    const user = await findUser(payload.sub!);

    if (
      !user ||
      payload.passwordVersion !== passwordVersion(user) ||
      !(await isDevSessionActive(payload.jti!, payload.exp!))
    ) {
      return null;
    }

    if (Date.now() >= expiresAt) {
      if (idleDeadline < payload.exp!) {
        await auditDevAuthEvent({ event: "idle_timeout", actor: user.username, sessionId: payload.jti!, deadline: expiresAt })
          .catch(() => console.error("CUBE Dev could not persist the idle-timeout audit event."));
      }
      return null;
    }

    return { user, expiresAt, sessionId: payload.jti!, absoluteExpiry: payload.exp! };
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
    user: {
      id: `dev:${user.username}`,
      name: user.name || user.username,
      email: user.email || null,
      groups: Array.isArray(user.groups)
        ? user.groups.filter((group) => typeof group === "string")
        : [],
    },
  };
}

export async function recordDevSessionActivity(): Promise<number | null> {
  const session = await readDevSession();
  if (!session || Date.now() >= session.expiresAt) return null;

  const expires = Math.min(session.absoluteExpiry, Math.floor(Date.now() / 1000) + NONPRIVILEGED_IDLE_SECONDS);
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(ACTIVITY_AUDIENCE)
    .setSubject(session.sessionId)
    .setExpirationTime(expires)
    .sign(await signingKey());

  // Activity never writes the sign-in cookie, including a response racing logout.
  (await cookies()).set(ACTIVITY_COOKIE_NAME, token, await cookieOptions());
  return expires * 1000;
}

export async function endDevSession() {
  if (!isLocalAuth) throw new Error("Dev login is disabled.");

  const jar = await cookies();
  const token = jar.get(COOKIE_NAME)?.value;
  if (token) {
    const key = await signingKey();
    // Logout can revoke a valid sign-in token after the idle timeout has elapsed.
    const payload = await verifySessionToken(token, key).catch(() => null);
    if (payload && await revokeDevSession(payload.jti!, payload.exp!)) {
      await auditDevAuthEvent({ event: "logout", actor: payload.sub!, sessionId: payload.jti! })
        .catch(() => console.error("CUBE Dev could not persist the logout audit event."));
    }
  }

  const expired = { ...(await cookieOptions()), maxAge: 0 };
  jar.set(COOKIE_NAME, "", expired);
  jar.set(ACTIVITY_COOKIE_NAME, "", expired);
}
