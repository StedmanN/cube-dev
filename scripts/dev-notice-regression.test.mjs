import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeJwt, SignJWT } from "jose";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = new URL("../", import.meta.url);
const authMode = { isLocalAuth: true };
const sessionCookie = "cube-dev-browser-session";
const noticeCookie = "cube-dev-browser-notice";
const activityCookie = "cube-dev-browser-activity";

function load(path, doubles = {}) {
  const source = readFileSync(new URL(path, root), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: path,
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", outputText)(
    (dependency) => Object.hasOwn(doubles, dependency) ? doubles[dependency] : require(dependency),
    module,
    module.exports,
  );
  return module.exports;
}

const notice = load("lib/notice-and-consent.ts");
const sessionPolicy = load("lib/session-policy.ts");
const noticeDialog = load("components/notice-dialog.tsx", { "@/lib/notice-and-consent": notice });
const secret = "a".repeat(64);
const user = { username: "notice-test", passwordHash: "fixture-hash", enabled: true };

function authStateDb() {
  const rows = new Map();
  return { rows, ddb: { send: async ({ input }) => {
    assert.equal(input.TableName, "p72-CUBE-RBAC");
    if (input.Key) return { Item: structuredClone(rows.get(input.Key.SK)) };
    const current = rows.get(input.Item.SK);
    if (current ? current.revision !== input.ExpressionAttributeValues?.[":revision"] : input.ConditionExpression !== "attribute_not_exists(PK)") {
      throw Object.assign(new Error("Concurrent state"), { name: "ConditionalCheckFailedException" });
    }
    const item = structuredClone(input.Item);
    for (const key of Object.keys(item)) if (item[key] === undefined) delete item[key];
    rows.set(item.SK, item);
    return {};
  } } };
}
function loadStore(db) {
  return load("dev-only/auth/session-store.ts", {
    "server-only": {}, "@/lib/dynamo": db, "@/lib/session-policy": sessionPolicy,
  });
}
function fixture(storeOverrides = {}, auditOverride, hasAccess = true, administrator = false) {
  const cookieJar = new Map();
  const store = loadStore(authStateDb());
  const auditEvents = [];
  const audit = { auditDevAuthEvent: auditOverride ?? (async (event) => { auditEvents.push(event); }) };
  let verificationCount = 0;
  const session = load("dev-only/auth/session.ts", {
    "server-only": {},
    "@/lib/cube-rbac": {
      findDevLogin: async username => username === user.username ? user : null,
      resolveCubeAccess: async () => hasAccess ? { staff: true, administrator } : null,
    },
    "@/lib/auth-mode": authMode,
    "@/lib/notice-and-consent": notice,
    "./audit": audit,
    "@/lib/session-policy": sessionPolicy,
    "./session-store": {
      ...store,
      ...storeOverrides,
    },
    "./users.mjs": {
      verifyDevCredentials: async (username, password) => {
        verificationCount++;
        return username === user.username && password === "fixture-password";
      },
    },
    "node:fs/promises": {
      readFile: async (path) => path.endsWith("session-secret") ? secret : JSON.stringify({ users: [user] }),
    },
    "next/headers": {
      headers: async () => new Headers({ host: "localhost:3001" }),
      cookies: async () => ({
        get: (name) => cookieJar.get(name),
        set: (name, value, options) => {
          if (options.maxAge === 0) cookieJar.delete(name);
          else cookieJar.set(name, { value, options });
        },
      }),
    },
  });
  const actions = load("dev-only/auth/actions.ts", {
    "@/lib/auth-mode": authMode,
    "@/lib/notice-and-consent": notice,
    "./audit": audit,
    "./session": session,
    "next/navigation": { redirect: (url) => { throw new Error(url); } },
  });
  const appSession = load("lib/app-session.ts", {
    "server-only": {},
    "@/lib/auth-mode": authMode,
    "@/lib/auth": { auth: () => assert.fail("Dev must use local auth") },
    "@/lib/cube-rbac": { resolveCubeAccess: async () => ({ staff: true, administrator: true }) },
    "@/dev-only/auth/session": session,
  });
  return {
    actions,
    session,
    appSession,
    auditEvents,
    readCookie: (name = sessionCookie) => cookieJar.get(name),
    readVerificationCount: () => verificationCount,
    setCookie: (value, name = sessionCookie) => { cookieJar.set(name, { value }); },
  };
}

function signInForm() {
  const data = new FormData();
  data.set("username", user.username);
  data.set("password", "fixture-password");
  return data;
}

function noticeForm(...acknowledgments) {
  const data = new FormData();
  for (const acknowledgment of acknowledgments) data.append(notice.NOTICE_FIELD, acknowledgment);
  return data;
}

function devSessionRoute(session) {
  return load("app/api/dev/session/route.ts", {
    "@/dev-only/auth/session": session,
    "@/lib/auth-mode": authMode,
  });
}

async function activityRequest(route, site = "same-origin", previousView) {
  const status = await route.GET();
  const view = previousView ?? (status.ok ? (await status.json()).view : "expired");
  return new Request("http://localhost:3001/api/dev/session", {
    method: "POST",
    headers: { "Sec-Fetch-Site": site, "X-CUBE-Session-View": view },
  });
}

async function openDevSession(session) {
  await session.setDevNoticeAcknowledgment();
  assert.equal(await session.startDevSession(user.username, "fixture-password"), true);
}

test("the notice overlays a locked login and requires a checkbox before continuing", async () => {
  const { actions, appSession, session } = fixture();
  const { default: home } = load("app/page.tsx", {
    "@/lib/cube-rbac": {}, "@/components/access-denied-dialog": { default: () => null },
    "@/lib/auth": {},
    "@/lib/auth-mode": authMode,
    "@/lib/app-session": appSession,
    "@/dev-only/auth/login-form": load("dev-only/auth/login-form.tsx", { "./actions": actions }),
    "@/dev-only/auth/notice-page": load("dev-only/auth/notice-page.tsx", { "./actions": actions, "@/components/notice-dialog": noticeDialog }),
    "@/dev-only/auth/session": session,
    "./login.css": {},
  });
  const render = async (devLogin) => renderToStaticMarkup(await home({ searchParams: Promise.resolve({ devLogin }) }));
  const html = await render();
  assert.match(await render("signed-out"), /You have successfully signed out./);
  assert.match(html, /<main class="cube-login-page" inert="">/);
  assert.match(html, /role="dialog" aria-modal="true"/);
  assert.match(html, /<h1[^>]*>U\.S\. Government Notice and Consent<\/h1>/);
  assert.match(html, /U\.S\. Government \(USG\) Information System \(IS\)/);
  assert.equal(html.match(/<div class="cube-notice-text">((?:<p>[^<]+<\/p>)+)<\/div>/)?.[1].match(/<p>/g)?.length, 7);
  assert.match(html, /Such communications and work product are private and confidential\./);
  assert.match(html, /See User Agreement for details\./);
  const checkbox = html.match(/<input[^>]+type="checkbox"[^>]*>/)?.[0];
  assert.ok(checkbox);
  assert.match(checkbox, /required=""/);
  assert.match(checkbox, /name="devNoticeAcknowledgment"/);
  assert.doesNotMatch(checkbox, /checked=""/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Acknowledge &amp; Continue to Sign-In<\/button>/);
  assert.match(html, />Decline<\/button>/);
  assert.match(html, /<input[^>]*disabled=""[^>]*name="username"/);
  assert.match(html, /<input[^>]*disabled=""[^>]*name="password"/);

  await assert.rejects(actions.devAcceptNotice(noticeForm(notice.NOTICE_VERSION)), { message: "/" });
  const signIn = await render();
  assert.match(signIn, /name="username"/);
  assert.match(signIn, /name="password"/);
  assert.doesNotMatch(signIn, /role="dialog"|inert=""|disabled=""/);

  await assert.rejects(actions.devDeclineNotice(), { message: "/?devLogin=notice-declined" });
  const declined = await render("notice-declined");
  assert.match(declined, /You declined the notice\. You are signed out\./);
  assert.match(declined, /<input[^>]*disabled=""[^>]*name="password"/);
});

test("missing, incorrect, and duplicate acknowledgments are rejected before password verification", async () => {
  const { actions, readCookie, readVerificationCount, setCookie } = fixture();
  for (const data of [noticeForm(), noticeForm("asd-v6r5-v222434"), noticeForm(notice.NOTICE_VERSION, notice.NOTICE_VERSION)]) {
    await assert.rejects(actions.devAcceptNotice(data), { message: "/?devLogin=notice-required" });
    assert.equal(readCookie(noticeCookie), undefined);
  }
  await assert.rejects(actions.devLogin(signInForm()), { message: "/?devLogin=notice-required" });
  setCookie(notice.NOTICE_VERSION, noticeCookie);
  await assert.rejects(actions.devLogin(signInForm()), { message: "/?devLogin=notice-required" });
  assert.equal(readCookie(), undefined);
  assert.equal(readVerificationCount(), 0);
});

test("current acknowledgment and valid credentials create a session, and logout clears it", async () => {
  const { actions, appSession, session } = fixture();
  await assert.rejects(actions.devAcceptNotice(noticeForm(notice.NOTICE_VERSION)), { message: "/" });
  assert.equal(await appSession.getAppSession(), null);
  const invalid = signInForm();
  invalid.set("password", "incorrect");
  await assert.rejects(actions.devLogin(invalid), { message: "/?devLogin=failed" });
  assert.equal(await appSession.getAppSession(), null);

  await assert.rejects(actions.devLogin(signInForm()), { message: "/dashboard" });
  assert.equal((await appSession.getAppSession()).user.id, `dev:${user.username}`);
  assert.equal(await session.hasDevNoticeAcknowledgment(), false);
  await assert.rejects(actions.devLogout(), { message: "/?devLogin=signed-out" });
  assert.equal(await appSession.getAppSession(), null);
});

test("new login atomically replaces the old session across server loads and old logout cannot revoke the new login", async () => {
  const db = authStateDb();
  const first = fixture(loadStore(db));
  await openDevSession(first.session);
  const signedIn = first.readCookie().value;
  const second = fixture(loadStore(db));
  await openDevSession(second.session);
  assert.equal(await first.appSession.getAppSession(), null);
  await assert.rejects(first.actions.devLogout(), { message: "/?devLogin=signed-out" });
  assert.equal(first.readCookie(), undefined);
  assert.ok(await second.appSession.getAppSession());
  const restarted = fixture(loadStore(db));
  restarted.setCookie(signedIn);
  assert.equal(await restarted.appSession.getAppSession(), null);
  const { proxy } = load("proxy.ts", {
    "@/lib/auth-mode": authMode,
    "@/lib/cube-rbac": { resolveCubeAccess: async () => ({ staff: true, administrator: true }) },
    "@/lib/app-session": restarted.appSession,
    "next/server": { NextResponse: Response },
  });
  const url = new URL("http://localhost:3001/billing");
  assert.equal(new URL((await proxy({ nextUrl: url, url: url.href })).headers.get("location")).searchParams.get("callbackUrl"), "/billing");
  assert.equal((await devSessionRoute(restarted.session).GET()).status, 401);
  assert.equal(restarted.readCookie(), undefined);
  const current = second.readCookie().value;
  await assert.rejects(second.actions.devLogout(), { message: "/?devLogin=signed-out" });
  restarted.setCookie(current);
  assert.equal(await restarted.appSession.getAppSession(), null);
  assert.equal([...db.rows.values()][0].active, undefined);
});

test("logout only clears cookies after server revocation succeeds", async () => {
  const failure = new Error("Session store unavailable");
  const { actions, session, readCookie } = fixture({
    revokeDevSession: async () => { throw failure; },
  });
  await openDevSession(session);
  const original = readCookie().value;
  await assert.rejects(actions.devLogout(), failure);
  assert.equal(readCookie().value, original);
});

test("Dev cookies end with the browser session and earlier persistent cookies are ignored", async () => {
  const { actions, appSession, session, readCookie, setCookie } = fixture();
  await assert.rejects(actions.devAcceptNotice(noticeForm(notice.NOTICE_VERSION)), { message: "/" });
  const acknowledgment = readCookie(noticeCookie);
  await assert.rejects(actions.devLogin(signInForm()), { message: "/dashboard" });
  const login = readCookie(sessionCookie);

  for (const [cookie, lifetime] of [[acknowledgment, 900], [login, 28800]]) {
    assert.equal(cookie.options.httpOnly, true);
    assert.equal(Object.hasOwn(cookie.options, "maxAge"), false);
    assert.equal(Object.hasOwn(cookie.options, "expires"), false);
    const { exp, iat } = decodeJwt(cookie.value);
    assert.equal(exp - iat, lifetime);
  }

  await assert.rejects(actions.devLogout(), { message: "/?devLogin=signed-out" });
  setCookie(acknowledgment.value, "cube-dev-notice");
  setCookie(login.value, "cube-dev-session");
  assert.equal(await session.hasDevNoticeAcknowledgment(), false);
  assert.equal(await appSession.getAppSession(), null);
});

test("an expired acknowledgment returns to the notice before checking credentials", async () => {
  const { actions, readVerificationCount, setCookie } = fixture();
  const expired = await new SignJWT({ noticeVersion: notice.NOTICE_VERSION })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("cube-dev")
    .setAudience("cube-dev-notice")
    .setIssuedAt(Math.floor(Date.now() / 1000) - 1200)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 300)
    .sign(Buffer.from(secret, "hex"));
  setCookie(expired, noticeCookie);
  await assert.rejects(actions.devLogin(signInForm()), { message: "/?devLogin=notice-required" });
  assert.equal(readVerificationCount(), 0);
});

test("the session issuer itself rejects missing acknowledgment", async () => {
  const { session, readCookie, readVerificationCount } = fixture();
  assert.equal(await session.startDevSession(user.username, "fixture-password"), false);
  assert.equal(readCookie(), undefined);
  assert.equal(readVerificationCount(), 0);
});

test("read-only session checks do not extend the 15-minute idle window", async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const { appSession, session, readCookie } = fixture();
  const route = devSessionRoute(session);
  await openDevSession(session);
  const initial = await route.GET();
  assert.equal(initial.headers.get("cache-control"), "no-store");
  const { remainingMs } = await initial.json();
  assert.ok(remainingMs > 899_000 && remainingMs <= 900_000);

  t.mock.timers.setTime(now + 14 * 60_000);
  assert.equal((await route.GET()).status, 200);
  assert.ok(await appSession.getAppSession());
  assert.equal((await route.POST(await activityRequest(route, "same-site"))).status, 403);
  assert.equal(readCookie(activityCookie), undefined);

  t.mock.timers.setTime(now + remainingMs);
  assert.equal(await appSession.getAppSession(), null);
  assert.equal((await route.GET()).status, 401);
  assert.equal((await route.POST(await activityRequest(route))).status, 401);
  assert.equal(readCookie(activityCookie), undefined);
});

test("activity extends idle time without rewriting the sign-in cookie or its absolute deadline", async (t) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const { session, appSession, readCookie } = fixture();
  const route = devSessionRoute(session);
  await openDevSession(session);
  const authCookie = readCookie().value;
  const absoluteExpiry = decodeJwt(authCookie).exp * 1000;

  for (let minute = 14; now + minute * 60_000 < absoluteExpiry; minute += 14) {
    t.mock.timers.setTime(now + minute * 60_000);
    const active = await route.POST(await activityRequest(route));
    assert.equal(active.status, 200);
    assert.equal((await active.json()).remainingMs, Math.min(900_000, absoluteExpiry - Date.now()));
  }

  assert.equal(readCookie().value, authCookie);
  assert.equal(readCookie(activityCookie), undefined);
  t.mock.timers.setTime(absoluteExpiry);
  assert.equal(await appSession.getAppSession(), null);
  assert.equal((await route.POST(await activityRequest(route))).status, 401);
});

test("an acknowledgment of activity for an earlier login cannot extend a newer login", async (t) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const { session, appSession, readCookie, setCookie } = fixture();
  const route = devSessionRoute(session);
  await openDevSession(session);
  const firstLogin = readCookie().value;

  t.mock.timers.setTime(now + 60_000);
  await openDevSession(session);
  const secondLogin = readCookie().value;

  t.mock.timers.setTime(now + 14 * 60_000);
  setCookie(firstLogin);
  assert.equal((await route.POST(await activityRequest(route))).status, 401);
  setCookie(secondLogin);
  t.mock.timers.setTime(now + 16 * 60_000);
  assert.equal(await appSession.getAppSession(), null);
});

test("protected page and API reject signed cookies with missing or outdated acknowledgment", async () => {
  const { appSession, setCookie } = fixture();
  const { proxy } = load("proxy.ts", {
    "@/lib/auth-mode": authMode,
    "@/lib/cube-rbac": { resolveCubeAccess: async () => ({ staff: true, administrator: true }) },
    "@/lib/app-session": appSession,
    "next/server": { NextResponse: Response },
  });
  const crosswalk = load("app/api/billing/3556/accounting-crosswalk/route.ts", {
    "@/lib/auth-mode": authMode,
    "@/lib/app-session": appSession,
    "@/lib/dynamo": { ddb: { send: () => assert.fail("Unauthorized request must not reach DynamoDB") } },
    "@/lib/reporting-crosswalk": {},
    "next/server": { NextResponse: Response },
  });
  for (const noticeClaims of [{}, { noticeVersion: "asd-v6r5-v222434" }]) {
    setCookie(await new SignJWT({
      passwordVersion: createHash("sha256").update(user.passwordHash).digest("hex"),
      ...noticeClaims,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setJti("previous-notice-session")
      .setIssuer("cube-dev")
      .setAudience("cube-dev")
      .setSubject(user.username)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(Buffer.from(secret, "hex")));

    const url = new URL("http://localhost:3001/billing");
    const pageResponse = await proxy({ nextUrl: url, url: url.href });
    assert.equal(new URL(pageResponse.headers.get("location")).searchParams.get("callbackUrl"), "/billing");
    assert.equal((await crosswalk.GET()).status, 401);
  }
});

test("Dev auth events are recorded, with duplicate idle checks and logout retries deduplicated", async (t) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const auditRoot = await mkdtemp(join(tmpdir(), "cube-dev-audit-test-"));
  const privateDir = join(auditRoot, ".dev-auth");
  const pendingDir = join(privateDir, "audit-pending");
  t.after(async () => {
    for (const name of await readdir(pendingDir).catch(() => [])) await unlink(join(pendingDir, name));
    for (const dir of [pendingDir, privateDir, auditRoot]) {
      await rmdir(dir).catch((error) => { if (error.code !== "ENOENT") throw error; });
    }
  });

  const records = new Map();
  let databaseAvailable = false;
  const { auditDevAuthEvent } = load("dev-only/auth/audit.ts", {
    "server-only": {},
    "node:process": { cwd: () => auditRoot },
    "@/lib/real-property-tables": {},
    "@/lib/dynamo": { ddb: { send: async ({ input }) => {
      assert.equal(input.TableName, "p72-CUBE-AUDIT");
      assert.match(input.ConditionExpression, /attribute_not_exists\(SK\)/);
      if (!databaseAvailable) throw new Error("DynamoDB unavailable");
      if (records.has(input.Item.SK)) {
        const error = new Error("Duplicate audit event");
        error.name = "ConditionalCheckFailedException";
        throw error;
      }
      records.set(input.Item.SK, input.Item);
    } } },
  });
  const { actions, session, readCookie, setCookie } = fixture({}, auditDevAuthEvent);
  await session.setDevNoticeAcknowledgment();
  const invalid = signInForm();
  invalid.set("password", "sensitive-test-password");
  await assert.rejects(actions.devLogin(invalid), { message: "/?devLogin=failed" });
  assert.equal(records.size, 0);
  assert.equal((await readdir(pendingDir)).length, 1);

  databaseAvailable = true;
  await openDevSession(session);
  assert.deepEqual(await readdir(pendingDir), []);
  const original = readCookie().value;
  const rawSessionId = decodeJwt(original).jti;
  const route = devSessionRoute(session);
  t.mock.timers.setTime(now + 14 * 60_000);
  assert.equal((await route.POST(await activityRequest(route))).status, 200);
  t.mock.timers.setTime(now + 29 * 60_000);
  assert.equal((await route.GET()).status, 401);
  assert.equal((await route.GET()).status, 401);

  await assert.rejects(actions.devLogout(), { message: "/?devLogin=signed-out" });
  setCookie(original);
  await assert.rejects(actions.devLogout(), { message: "/?devLogin=signed-out" });
  const events = [...records.values()];
  assert.deepEqual(events.map(({ event }) => event).sort(), ["idle_timeout", "sign_in", "sign_in_failed"]);
  assert.equal(events.find(({ event }) => event === "idle_timeout").idleDeadline, new Date(now + 29 * 60_000).toISOString());
  assert.equal(events.find(({ event }) => event === "sign_in_failed").reason, "credentials_rejected");
  const stored = JSON.stringify(events);
  for (const secret of [original, rawSessionId, "sensitive-test-password", user.passwordHash]) {
    assert.equal(stored.includes(secret), false);
  }
});

test("valid Dev credentials without a CUBE role return to sign-in without issuing a session", async () => {
  const { actions, session, readCookie, auditEvents } = fixture({}, undefined, false);
  await session.setDevNoticeAcknowledgment();
  await assert.rejects(actions.devLogin(signInForm()), { message: "/?devLogin=no-access" });
  assert.equal(readCookie(), undefined);
  assert.deepEqual(auditEvents, [{ event: "sign_in_failed", reason: "no_cube_access" }]);
});

test("an old tab cannot extend a new login using its previous session view", async () => {
  const { session, readCookie } = fixture();
  const route = devSessionRoute(session);
  await openDevSession(session);
  const first = await (await route.GET()).json();
  await openDevSession(session);
  const second = await (await route.GET()).json();
  assert.notEqual(first.view, second.view);
  assert.equal((await route.POST(await activityRequest(route, "same-origin", first.view))).status, 409);
  assert.equal(readCookie(activityCookie), undefined);
  assert.equal((await route.POST(await activityRequest(route, "same-origin", second.view))).status, 200);
});

test("Administrator has a ten-minute server-side inactivity limit", async t => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const { session, appSession } = fixture({}, undefined, true, true);
  const route = devSessionRoute(session);
  await openDevSession(session);
  assert.equal((await (await route.GET()).json()).remainingMs, 600_000);
  t.mock.timers.setTime(now + 9 * 60_000);
  assert.ok(await appSession.getAppSession());
  assert.equal((await (await route.POST(await activityRequest(route))).json()).remainingMs, 600_000);
  t.mock.timers.setTime(now + 19 * 60_000);
  assert.equal((await route.GET()).status, 401);
  assert.equal(await appSession.getAppSession(), null);
});

test("three consecutive failed attempts lock the user across reloads and reset only after the window or valid login", async t => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const db = authStateDb();
  const initial = fixture(loadStore(db));
  await initial.session.setDevNoticeAcknowledgment();
  for (let i = 0; i < 3; i++) assert.equal(await initial.session.startDevSession(user.username, "wrong"), false);
  const restarted = fixture(loadStore(db));
  await restarted.session.setDevNoticeAcknowledgment();
  assert.equal(await restarted.session.startDevSession(user.username, "fixture-password"), "locked");
  assert.equal(restarted.readVerificationCount(), 0);
  t.mock.timers.setTime(now + 15 * 60_000);
  await openDevSession(restarted.session);
  await restarted.session.setDevNoticeAcknowledgment();
  assert.equal(await restarted.session.startDevSession(user.username, "wrong"), false);
  assert.equal(await restarted.session.startDevSession(user.username, "fixture-password"), true);
  assert.equal([...db.rows.values()][0].failures.length, 0);
});

test("last login reflects the previous successful login and does not advance after failures", async t => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const db = authStateDb();
  const first = fixture(loadStore(db));
  await openDevSession(first.session);
  assert.equal((await first.session.getDevSession()).devPreviousLogin, null);
  t.mock.timers.setTime(now + 60_000);
  const second = fixture(loadStore(db));
  await second.session.setDevNoticeAcknowledgment();
  assert.equal(await second.session.startDevSession(user.username, "wrong"), false);
  await openDevSession(second.session);
  assert.equal((await second.session.getDevSession()).devPreviousLogin, new Date(now).toISOString());
  const persisted = JSON.stringify([...db.rows.values()]);
  assert.equal(persisted.includes(decodeJwt(second.readCookie().value).jti), false);
});

test("an existing session gains monitoring metadata without extending its idle deadline", async t => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const db = authStateDb();
  const { session } = fixture(loadStore(db));
  await openDevSession(session);
  const row = [...db.rows.values()][0];
  assert.equal(typeof row.active.credentialVersion, "string");
  delete row.active.credentialVersion;
  const originalActivity = row.active.lastActivityAt;
  t.mock.timers.setTime(now + 60_000);
  const result = await session.getDevSession();
  assert.ok(result);
  const backfilled = [...db.rows.values()][0];
  assert.equal(typeof backfilled.active.credentialVersion, "string");
  assert.equal(backfilled.active.lastActivityAt, originalActivity);
  assert.equal(result.expires, new Date(now + 900_000).toISOString());
});

test("parallel requests cannot reserve two password attempts or create two active sessions", async () => {
  const db = authStateDb();
  const store1 = loadStore(db), store2 = loadStore(db);
  const reserved = await Promise.all([store1.reserveDevLogin(user.username), store2.reserveDevLogin(user.username)]);
  assert.equal(reserved.filter(Boolean).length, 1);
  const id = reserved.find(Boolean);
  const now = Math.floor(Date.now() / 1000);
  await store1.registerDevSession(user.username, id, "new-session", now + 3600);
  assert.equal((await store2.checkDevSession(user.username, "new-session", 900)).status, "active");
  assert.equal(await store2.checkDevSession(user.username, "other-session", 900), null);
});

test("the authenticated account menu displays the preceding login with timezone", () => {
  const { default: menu } = load("dev-only/auth/user-menu.tsx", {
    "./actions": { devLogout: async () => {} },
    "./idle-session": { default: () => null },
  });
  assert.match(renderToStaticMarkup(menu({ name: "Test User", previousLogin: "2026-12-16T16:30:00.000Z" })), /Last sign-in:.*UTC/);
  assert.match(renderToStaticMarkup(menu({ name: "Test User", previousLogin: null })), /No previous sign-in recorded/);
});
