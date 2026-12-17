import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
function load(path, doubles = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", outputText)(
    key => Object.hasOwn(doubles, key) ? doubles[key] : require(key), module, module.exports,
  );
  return module.exports;
}

const permissions = load("lib/cube-permissions.ts");
const authMode = { isLocalAuth: true };
const session = { user: { id: "dev:test" } };

test("customer and disabled users cannot enter the existing staff session boundary", async () => {
  let access = { staff: false };
  const auth = load("lib/app-session.ts", {
    "server-only": {}, "@/lib/auth-mode": authMode, "@/lib/auth": {},
    "@/lib/cube-rbac": { resolveCubeAccess: async () => access },
    "@/dev-only/auth/session": { getDevSession: async () => session },
  });
  assert.equal(await auth.getAppSession(), null);
  assert.equal(await auth.getAuthenticatedSession(), session);
  access = null;
  assert.equal(await auth.getAppSession(), null);
  access = { staff: true, canWrite: false };
  assert.equal(await auth.getAppSession(), session);
  assert.equal(await auth.getAppSession("write"), null);
  access = { staff: true, canWrite: true };
  assert.equal(await auth.getAppSession("write"), session);
});

test("access mutations fence concurrent Administrator removals and include audit atomically", async () => {
  let revision = 4;
  let count = 2;
  const rbac = load("lib/cube-rbac.ts", {
    "server-only": {}, "@/lib/cube-permissions": permissions,
    "@/lib/dynamo": { ddb: { send: async ({ input }) => {
      const [state, assignment, audit] = input.TransactItems;
      assert.match(state.Update.ConditionExpression, /revision = :revision AND :count >= :one/);
      assert.equal(assignment.Put.TableName, "p72-CUBE-RBAC");
      assert.equal(audit.Put.TableName, "p72-CUBE-AUDIT");
      const values = state.Update.ExpressionAttributeValues;
      if (revision !== values[":revision"] || values[":count"] < values[":one"]) {
        throw Object.assign(new Error(), { name: "TransactionCanceledException" });
      }
      count = values[":count"];
      revision++;
    } } },
  });
  const state = { revision, administratorCount: count };
  const remove = (key, snapshot, nextCount) => rbac.commitAccessChange(
    snapshot, nextCount, rbac.userKey(key), { enabled: false }, "dev:test", "assign-user", {},
  );
  const outcomes = await Promise.allSettled([remove("dev:first", state, 1), remove("dev:second", state, 1)]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(count, 1);
  await assert.rejects(remove("dev:second", { revision, administratorCount: count }, 0), { status: 409 });
});

test("only Administrators may query audit or modify access", async () => {
  const api = load("app/api/administration/route.ts", {
    "@/dev-only/auth/users.mjs": {},
    "@/lib/app-session": { getAuthenticatedSession: async () => session },
    "@/lib/auth-mode": authMode, "@/lib/cube-permissions": permissions, "@/lib/json-mutation-request": {},
    "@/lib/dynamo": { ddb: { send: () => assert.fail("Denied request touched the database") } },
    "@/lib/cube-rbac": { resolveCubeAccess: async () => ({ staff: true, administrator: false }),
      AccessError: class extends Error { constructor(message, status = 400) { super(message); this.status = status; } },
    },
  });
  const request = new Request("http://localhost/api/administration?view=audit");
  assert.equal((await api.GET(request)).status, 403);
  assert.equal((await api.POST(request)).status, 403);
});

test("live session endpoint is Dev-only, Administrator-only and validates mutation requests", async () => {
  let local = true, signedIn = false, admin = false, rejected = false, reads = 0, writes = 0;
  const AccessError = class extends Error { constructor(message, status = 400) { super(message); this.status = status; } };
  const api = load("app/api/administration/sessions/route.ts", {
    "@/lib/auth-mode": { get isLocalAuth() { return local; } },
    "@/lib/app-session": { getAuthenticatedSession: async () => signedIn ? session : null },
    "@/lib/cube-rbac": { AccessError, resolveCubeAccess: async () => ({ administrator: admin }) },
    "@/lib/json-mutation-request": { readJsonMutation: async () => rejected ? { response: new Response(null, { status: 403 }) } : { body: { userId: "dev:other", actionRef: "selection", reason: "Review" } } },
    "@/dev-only/auth/admin-sessions": { listActiveDevSessions: async () => { reads++; return []; }, terminateActiveDevSession: async () => { writes++; } },
  });
  const post = () => api.POST(new Request("http://localhost/api/administration/sessions", { method: "POST" }));
  assert.equal((await api.GET()).status, 401);
  assert.equal((await post()).status, 401);
  signedIn = true;
  assert.equal((await api.GET()).status, 403);
  assert.equal((await post()).status, 403);
  admin = true; local = false;
  assert.equal((await api.GET()).status, 404);
  assert.equal((await post()).status, 404);
  assert.equal(reads + writes, 0);
  local = true;
  const response = await api.GET();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).sessions, []);
  rejected = true;
  assert.equal((await post()).status, 403);
  assert.equal(writes, 0);
  rejected = false;
  assert.equal((await post()).status, 200);
  assert.equal(writes, 1);
});

test("live sessions exclude expired, disabled and superseded credentials; revocation is fenced and audited", async () => {
  const now = Math.floor(Date.now() / 1000);
  const digest = value => createHash("sha256").update(value).digest("hex");
  const key = username => ({ PK: "DEV_AUTH", SK: digest(username) });
  const passwordHash = "fixture-hash";
  const users = new Map();
  const states = new Map();
  for (const [username, roleId, enabled, age, version] of [
    ["admin", permissions.ADMINISTRATOR, true, 10, digest(passwordHash)],
    ["staff", permissions.POWER_USER, true, 700, digest(passwordHash)],
    ["idleadmin", permissions.ADMINISTRATOR, true, 700, digest(passwordHash)],
    ["disabled", permissions.POWER_USER, false, 10, digest(passwordHash)],
    ["changed", permissions.POWER_USER, true, 10, "old-version"],
    ["legacy", permissions.POWER_USER, true, 10, undefined],
    ["absolute", permissions.POWER_USER, true, 10, digest(passwordHash)],
  ]) {
    const id = "dev:" + username;
    users.set(id, { SK: id, roleId, enabled, devLogin: { passwordHash } });
    states.set(key(username).SK, { ...key(username), revision: 1, failures: [], lastLogin: now - 800,
      active: { ref: digest(username + "-token"), expiresAt: username === "absolute" ? now - 1 : now + 3600, lastActivityAt: now - age, credentialVersion: version } });
  }
  const AccessError = class extends Error { constructor(message, status = 400) { super(message); this.status = status; } };
  const audits = [];
  let conflict = false;
  const store = load("dev-only/auth/admin-sessions.ts", {
    "server-only": {}, "@/lib/cube-permissions": permissions,
    "@/lib/session-policy": { ADMINISTRATOR_IDLE_SECONDS: 600, NONPRIVILEGED_IDLE_SECONDS: 900 },
    "./session-store": { devSessionKey: key },
    "@/lib/cube-rbac": { AccessError, RBAC_TABLE: "RBAC", userKey: SK => ({ PK: "USER", SK }),
      listRbac: async partition => [...(partition === "USER" ? users : states).values()],
      readRbac: async ({ PK, SK }) => structuredClone((PK === "USER" ? users : states).get(SK)),
      resolveCubeAccess: async id => users.get(id)?.enabled ? {} : null,
      accessAudit: (actor, event, target, details) => ({ TableName: "AUDIT", Item: { actor, event, target, ...details } }),
    },
    "@/lib/dynamo": { ddb: { send: async ({ input }) => {
      const [actor, update, audit] = input.TransactItems;
      assert.equal(actor.ConditionCheck.Key.SK, "dev:admin");
      const state = states.get(update.Update.Key.SK);
      assert.match(update.Update.ConditionExpression, /#active\.#ref = :ref/);
      if (conflict || update.Update.ExpressionAttributeValues[":ref"] !== state.active?.ref) throw Object.assign(new Error(), { name: "TransactionCanceledException" });
      delete state.active; state.revision++;
      audits.push(audit.Put.Item);
    } } },
  });
  const list = await store.listActiveDevSessions("dev:admin");
  assert.deepEqual(list.map(row => row.username), ["admin", "staff"]);
  assert.equal(list[0].current, true);
  assert.equal(list[1].expiresAt, (now + 200) * 1000);
  const ref = states.get(key("staff").SK).active.ref;
  assert.ok(!JSON.stringify(list).includes(ref));
  assert.ok(!JSON.stringify(list).includes(passwordHash));
  await assert.rejects(store.terminateActiveDevSession("dev:admin", "dev:admin", list[0].actionRef, "Test"), { status: 400 });
  await assert.rejects(store.terminateActiveDevSession("dev:admin", "dev:staff", list[1].actionRef, " "), { status: 400 });
  conflict = true;
  await assert.rejects(store.terminateActiveDevSession("dev:admin", "dev:staff", list[1].actionRef, "Review"), { status: 409 });
  assert.equal(audits.length, 0);
  assert.ok(states.get(key("staff").SK).active);
  conflict = false;
  await store.terminateActiveDevSession("dev:admin", "dev:staff", list[1].actionRef, "Review");
  assert.deepEqual(audits, [{ actor: "dev:admin", event: "terminate-session", target: "dev:staff", reason: "Review" }]);
  assert.equal((await store.listActiveDevSessions("dev:admin")).length, 1);
  states.get(key("staff").SK).active = { ref: digest("new-token"), expiresAt: now + 3600, lastActivityAt: now, credentialVersion: digest(passwordHash) };
  await assert.rejects(store.terminateActiveDevSession("dev:admin", "dev:staff", list[1].actionRef, "Stale"), { status: 409 });
  assert.equal(states.get(key("staff").SK).active.ref, digest("new-token"));
});

test("customer bill endpoint checks account scope and uses only the released version", async () => {
  let release = null;
  const seen = [];
  const api = load("app/api/my-bills/route.ts", {
    "@/lib/app-session": { getAuthenticatedSession: async () => session },
    "@/lib/auth-mode": authMode,
    "@/lib/cube-rbac": {
      resolveCubeAccess: async () => ({ customerIds: ["mine"], permissions: ["bill.view", "bill.details", "bill.history"] }),
      readRbac: async () => release,
    },
    "@/lib/cube-bill-release": { releaseKey: period => period, customerBillRows: async (ids, status) => { seen.push({ ids, status }); return []; } },
    "@/lib/rcbl-saved-customer-export": { savedCustomerExportData: () => ({ customers: [{}], period: {} }) },
    "@/lib/rcbl-customer-pdf": { buildCustomerBillPdfLines: () => ["Released bill"] },
    "@/lib/customer-bill-pdf-engine": {},
  });
  const request = (account, extra = "") => new Request(`http://localhost/api/my-bills?period=175&account=${account}${extra}`);
  assert.equal((await api.GET(request("someone-else"))).status, 404);
  assert.equal((await api.GET(request("mine"))).status, 404);
  assert.equal((await api.GET(request("mine", "&download=1"))).status, 403);
  assert.equal(seen.length, 0);
  release = { period: 175, versionId: "reviewed-version" };
  assert.deepEqual(await (await api.GET(request("mine", "&version=unreleased"))).json(), { lines: ["Released bill"] });
  assert.deepEqual(seen, [{ ids: ["mine"], status: release }]);
});

test("release rejects a stale reviewed version and transacts against the saved pointer", async () => {
  const current = { versionId: "new", versionNumber: 2 };
  let transactions = 0;
  const api = load("app/api/billing/release/route.ts", {
    "@/lib/app-session": { getAppSession: async () => session }, "@/lib/auth-mode": authMode,
    "@/lib/cube-permissions": permissions,
    "@/lib/json-mutation-request": { readJsonMutation: async request => ({ body: await request.json() }) },
    "@/lib/cube-rbac": { RBAC_TABLE: "RBAC", userKey: SK => ({ PK: "USER", SK }), accessAudit: () => ({ TableName: "AUDIT" }) },
    "@/lib/cube-bill-release": {
      SAVED_BILL_TABLE: "SAVED", billReleaseStatus: async () => ({ current, released: { versionId: "old" } }),
      currentBillKey: period => ({ id: period }), releaseKey: period => ({ PK: "BILL-RELEASE", SK: String(period) }),
    },
    "@/lib/dynamo": { ddb: { send: async ({ input }) => {
      transactions++;
      assert.equal(input.TransactItems[0].ConditionCheck.ExpressionAttributeValues[":id"], "new");
      assert.equal(input.TransactItems[1].ConditionCheck.Key.SK, "dev:test");
      assert.equal(input.TransactItems[2].Put.ExpressionAttributeValues[":previous"], "old");
      assert.equal(input.TransactItems[3].Put.TableName, "AUDIT");
    } } },
  });
  const request = versionId => new Request("http://localhost/api/billing/release", {
    method: "POST", body: JSON.stringify({ period: 175, versionId }),
  });
  assert.equal((await api.POST(request("old"))).status, 409);
  assert.equal(transactions, 0);
  assert.equal((await api.POST(request("new"))).status, 200);
  assert.equal(transactions, 1);
});



test("Administrators manage email accounts and customer permissions without exposing credentials", async () => {
  const hash = "scrypt$131072$8$1$" + "a".repeat(32) + "$" + "b".repeat(128);
  const rows = new Map([
    [session.user.id, { PK: "USER", SK: session.user.id, roleId: "administrator", enabled: true, customerIds: [], devLogin: { passwordHash: hash } }],
    ["dev:dormant", { PK: "USER", SK: "dev:dormant", roleId: "", enabled: false, customerIds: [], devLogin: { name: "Dormant" } }],
  ]);
  const audits = [];
  let revision = 1;
  const ddb = { send: async ({ input }) => {
    if (input.TransactItems) {
      const [state, assignment, audit] = input.TransactItems;
      assert.equal(state.Update.ExpressionAttributeValues[":revision"], revision++);
      if (assignment.Delete) rows.delete(assignment.Delete.Key.SK);
      else rows.set(assignment.Put.Item.SK, assignment.Put.Item);
      audits.push(audit.Put.Item);
      return {};
    }
    if (input.Item) { audits.push(input.Item); return {}; }
    if (input.Key?.PK === "STATE") return { Item: { revision, administratorCount: 1 } };
    if (input.Key?.PK === "USER") return { Item: rows.get(input.Key.SK) };
    if (input.Key?.CustomerID) return { Item: input.Key.CustomerID === "account-one" ? input.Key : undefined };
    if (input.ProjectionExpression) return { Items: [{ CustomerID: "account-one", CustomerName: "One" }] };
    return { Items: input.ExpressionAttributeValues[":partition"] === "USER" ? [...rows.values()] : [] };
  } };
  const rbac = load("lib/cube-rbac.ts", {
    "server-only": {}, "@/lib/cube-permissions": permissions, "@/lib/dynamo": { ddb },
  });
  const api = load("app/api/administration/route.ts", {
    "@/dev-only/auth/users.mjs": { hashDevPassword: async () => hash },
    "@/lib/app-session": { getAuthenticatedSession: async () => session },
    "@/lib/auth-mode": authMode, "@/lib/cube-permissions": permissions,
    "@/lib/json-mutation-request": { readJsonMutation: async request => ({ body: await request.json() }) },
    "@/lib/dynamo": { ddb }, "@/lib/cube-rbac": rbac,
  });
  const request = new Request("http://localhost/api/administration");
  const save = body => api.POST(new Request(request.url, {
    method: "POST", body: JSON.stringify({ action: "save-user", reason: "Access review", ...body }),
  }));
  const customer = { email: "TEST@example.com", password: "fixture-password", roleId: "customer",
    enabled: true, permissions: ["bill.view"], customerIds: ["account-one"] };
  const id = "dev:test@example.com";
  assert.equal((await save({ ...customer, customerIds: ["unknown"] })).status, 400);
  assert.equal((await save({ ...customer, permissions: [] })).status, 400);
  assert.equal((await save(customer)).status, 200);
  assert.equal((await save(customer)).status, 409);
  assert.equal((await save({ ...customer, email: " test@example.com " })).status, 409);
  assert.equal((await rbac.findDevLogin("TEST@example.com")).passwordHash, hash);
  assert.deepEqual((await rbac.resolveCubeAccess(id)).customerIds, ["account-one"]);
  assert.equal((await save({ ...customer, userId: id, email: "changed@example.com", permissions: ["bill.view", "bill.download"], password: "" })).status, 200);
  assert.deepEqual((await rbac.resolveCubeAccess(id)).permissions, ["bill.view", "bill.download"]);
  assert.equal((await save({ ...customer, userId: id, roleId: "read-only", password: "" })).status, 200);
  assert.deepEqual(await rbac.resolveCubeAccess(id), { administrator: false, staff: true, canWrite: false, permissions: [], customerIds: [] });
  assert.equal((await save({ ...customer, userId: id, password: "", permissions: ["bill.view", "bill.download"] })).status, 200);
  assert.equal((await rbac.findDevLogin("test@example.com")).email, "test@example.com");
  assert.equal(await rbac.findDevLogin("changed@example.com"), null);
  assert.equal((await save({ ...customer, userId: "dev:dormant", roleId: "administrator", password: "" })).status, 400);
  assert.equal((await save({ action: "remove-user", userId: session.user.id })).status, 409);
  assert.equal((await save({ ...customer, userId: id, enabled: false, password: "" })).status, 200);
  assert.equal(rows.get(id).enabled, false);
  assert.equal((await save(customer)).status, 409);
  assert.deepEqual(rows.get(id).customerIds, ["account-one"]);
  assert.equal(await rbac.resolveCubeAccess(id), null);
  assert.equal((await save({ action: "remove-user", userId: id })).status, 200);
  assert.equal(rows.has(id), false);
  assert.equal(await rbac.findDevLogin("test@example.com"), null);
  assert.equal(await rbac.resolveCubeAccess(id), null);
  assert.equal((await save({ action: "remove-user", userId: "dev:dormant" })).status, 200);
  assert.equal(rows.has("dev:dormant"), false);
  assert.equal(await rbac.findDevLogin("dormant"), null);
  const auditCount = audits.length;
  assert.equal((await save({ action: "remove-user", userId: "dev:dormant" })).status, 200);
  assert.equal((await save({ action: "remove-user", userId: id })).status, 200);
  assert.equal(audits.length, auditCount);
  const users = (await (await api.GET(request)).json()).users;
  assert.deepEqual(users.map(user => user.id), [session.user.id]);
  const output = await (await api.GET(request)).text();
  for (const secret of [hash, "fixture-password", "passwordHash"]) {
    assert.equal(output.includes(secret), false);
    assert.equal(JSON.stringify(audits).includes(secret), false);
  }
  assert.ok(audits.some(event => event.event === "remove-user" && event.outcome === "denied"));
  assert.ok(audits.some(event => event.event === "remove-user" && event.outcome === "success"));
});

test("a customer-scoped role cannot expose another linked account", async () => {
  const rbac = load("lib/cube-rbac.ts", {
    "server-only": {}, "@/lib/cube-permissions": permissions,
    "@/lib/dynamo": { ddb: { send: async ({ input }) => ({
      Item: input.Key.PK === "USER"
        ? { enabled: true, roleId: "customer-role", customerIds: ["own", "other"] }
        : { customerId: "own", permissions: ["bill.view"] },
    }) } },
  });
  assert.deepEqual((await rbac.resolveCubeAccess("dev:customer")).customerIds, ["own"]);
});

test("every business mutation route uses the staff write boundary", () => {
  const routes = readdirSync(new URL("../app/api/", import.meta.url), { recursive: true })
    .filter(file => file.endsWith("route.ts"))
    .map(file => String(file).replaceAll("\\", "/"));
  let guarded = 0;
  for (const route of routes) {
    // Administration has its own administrator guard. Session activity is not
    // a business mutation. Intensity suggestions calculate previews only.
    if (["administration/route.ts", "administration/sessions/route.ts", "dev/session/route.ts", "auth/[...nextauth]/route.ts",
      "yearly-data/intensity-suggestions/route.ts"].includes(route)) continue;
    const source = readFileSync(new URL("../app/api/" + route, import.meta.url), "utf8");
    const ast = ts.createSourceFile(route, source, ts.ScriptTarget.Latest, true);
    for (const node of ast.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.name ||
          !["POST", "PUT", "PATCH", "DELETE"].includes(node.name.text)) continue;
      assert.match(node.getText(ast), /getAppSession\("write"\)/, route + " " + node.name.text);
      guarded++;
    }
  }
  assert.ok(guarded >= 30, "Business mutation handlers were enumerated");
});

test("read-only user can read staff pages but cannot release bills or access Administration", async () => {
  const row = { roleId: "read-only", enabled: true, customerIds: [] };
  const doubles = { "server-only": {}, "@/lib/cube-permissions": permissions,
    "@/lib/dynamo": { ddb: { send: async () => ({ Item: row }) } } };
  const rbac = load("lib/cube-rbac.ts", doubles);
  const auth = load("lib/app-session.ts", {
    "server-only": {}, "@/lib/auth-mode": authMode, "@/lib/auth": {},
    "@/lib/cube-rbac": rbac, "@/dev-only/auth/session": { getDevSession: async () => session },
  });
  assert.equal(await auth.getAppSession(), session);
  assert.equal(await auth.getAppSession("write"), null);
  assert.equal((await rbac.resolveCubeAccess(session.user.id)).administrator, false);
  const release = load("app/api/billing/release/route.ts", {
    "@/lib/app-session": auth, "@/lib/auth-mode": authMode, "@/lib/cube-permissions": permissions,
    "@/lib/json-mutation-request": { readJsonMutation: () => assert.fail("Read-only user parsed a write") },
    "@/lib/dynamo": { ddb: { send: () => assert.fail("Read-only user wrote to DB") } },
    "@/lib/cube-rbac": rbac, "@/lib/cube-bill-release": { billReleaseStatus: async () => ({ current: null }) },
  });
  assert.equal((await release.GET(new Request("http://localhost/api/billing/release?period=175"))).status, 200);
  assert.equal((await release.POST(new Request("http://localhost/api/billing/release", { method: "POST" }))).status, 403);
  row.roleId = "power-user";
  assert.equal(await auth.getAppSession("write"), session);
  row.roleId = "administrator";
  assert.equal(await auth.getAppSession("write"), session);
  row.enabled = false;
  assert.equal(await auth.getAppSession(), null);
  assert.equal(await auth.getAppSession("write"), null);
});
