"use server";

import { redirect } from "next/navigation";

import { isLocalAuth } from "@/lib/auth-mode";
import { auditDevAuthEvent } from "./audit";
import { NOTICE_FIELD, NOTICE_VERSION } from "@/lib/notice-and-consent";
import {
  clearDevNoticeAcknowledgment,
  endDevSession,
  hasDevNoticeAcknowledgment,
  setDevNoticeAcknowledgment,
  startDevSession,
} from "./session";

type LoginLimits = {
  windowStarted: number;
  attempts: number;
  usernames: Map<string, number>;
  inFlight: number;
};

const serverState = globalThis as typeof globalThis & {
  cubeDevLoginLimits?: LoginLimits;
};

const limits = (serverState.cubeDevLoginLimits ??= {
  windowStarted: Date.now(),
  attempts: 0,
  usernames: new Map<string, number>(),
  inFlight: 0,
});

export async function devAcceptNotice(formData: FormData) {
  if (!isLocalAuth) {
    throw new Error("Dev login is disabled.");
  }

  const [noticeVersion, ...extraAcknowledgments] = formData.getAll(NOTICE_FIELD);
  if (noticeVersion !== NOTICE_VERSION || extraAcknowledgments.length > 0) {
    redirect("/?devLogin=notice-required");
  }

  await setDevNoticeAcknowledgment();
  redirect("/");
}

export async function devDeclineNotice() {
  if (!isLocalAuth) throw new Error("Dev login is disabled.");
  await clearDevNoticeAcknowledgment();
  redirect("/?devLogin=notice-declined");
}

async function auditDeniedSignIn(reason: Extract<Parameters<typeof auditDevAuthEvent>[0], { event: "sign_in_failed" }>["reason"]) {
  await auditDevAuthEvent({ event: "sign_in_failed", reason })
    .catch(() => console.error("CUBE Dev could not persist the denied sign-in audit event."));
}

export async function devLogin(formData: FormData) {
  if (!isLocalAuth) throw new Error("Dev login is disabled.");
  if (!(await hasDevNoticeAcknowledgment())) {
    await auditDeniedSignIn("notice_required");
    redirect("/?devLogin=notice-required");
  }

  const username = formData.get("username");
  const password = formData.get("password");

  if (
    typeof username !== "string" ||
    typeof password !== "string" ||
    !username.trim() ||
    username.length > 100 ||
    !password ||
    password.length > 1024
  ) {
    await auditDeniedSignIn("invalid_request");
    redirect("/?devLogin=failed");
  }

  const now = Date.now();

  if (now - limits.windowStarted >= 15 * 60 * 1000) {
    limits.windowStarted = now;
    limits.attempts = 0;
    limits.usernames.clear();
  }

  const key = username.trim().toLowerCase();
  const attempts = limits.usernames.get(key) ?? 0;

  if (
    limits.attempts >= 50 ||
    attempts >= 10 ||
    limits.inFlight >= 2
  ) {
    await auditDeniedSignIn("rate_limited");
    redirect("/?devLogin=limited");
  }

  limits.attempts += 1;
  limits.usernames.set(key, attempts + 1);
  limits.inFlight += 1;

  let signedIn: boolean | "no-access" = false;
  let failure: "credentials_rejected" | "session_unavailable" = "credentials_rejected";

  try {
    signedIn = await startDevSession(username.trim(), password);
  } catch {
    failure = "session_unavailable";
    console.error("Dev sign-in failed. Check the private auth configuration.");
  } finally {
    limits.inFlight -= 1;
  }

  if (signedIn === "no-access") {
    await auditDeniedSignIn("no_cube_access");
    redirect("/?devLogin=no-access");
  }

  if (!signedIn) {
    await auditDeniedSignIn(failure);
    redirect("/?devLogin=failed");
  }

  redirect("/dashboard");
}

export async function devLogout() {
  await endDevSession();
  await clearDevNoticeAcknowledgment();
  redirect("/");
}
