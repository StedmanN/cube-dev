import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } = require("next/experimental/testing/server");

function load(path, doubles = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", "console", outputText)(
    (dependency) => Object.hasOwn(doubles, dependency) ? doubles[dependency] : require(dependency),
    module,
    module.exports,
    doubles.console ?? console,
  );
  return module.exports;
}

const nextConfig = load("next.config.ts").default;
const { config } = load("proxy.ts", { "@/lib/app-session": {}, "@/lib/auth-mode": {}, "@/lib/cube-rbac": {} });
const bodyReader = load("lib/bounded-request-body.ts");
const { readCsvUploadForm } = load("lib/csv-upload-request.ts", { "./bounded-request-body": bodyReader });
const jsonMutation = load("lib/json-mutation-request.ts", { "./bounded-request-body": bodyReader });
const origin = "http://localhost:3001";
const uploads = ["meter-reading", "invoices/upload", "real-property/upload"];
const maxBytes = 10 * 1024 * 1024;

test("Next applies CSP and prevents caching on protected pages and APIs", async () => {
  for (const path of ["/", "/dashboard", "/billing", "/api/billing/rcbl-short/export"]) {
    const response = await unstable_getResponseFromNextConfig({ url: origin + path, nextConfig });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.match(response.headers.get("content-security-policy"), /object-src 'none'; base-uri 'self'; frame-ancestors 'self'/);
  }
  for (const path of ["/_next/static/chunks/example.js"]) {
    const response = await unstable_getResponseFromNextConfig({ url: origin + path, nextConfig });
    assert.equal(response.headers.get("cache-control"), null);
  }
});

test("upload requests bypass Proxy buffering while protected pages still match", () => {
  const matches = (path) => unstable_doesMiddlewareMatch({ config, url: origin + path, nextConfig });
  for (const route of uploads) assert.equal(matches(`/api/monthly-data/${route}`), false);
  assert.equal(matches("/api"), false);
  assert.equal(matches("/billing"), true);
  assert.equal(matches("/apiary"), true);
});

test("bounded upload parsing preserves filenames, form fields, and CSV data", async () => {
  const form = new FormData();
  form.append("files", new Blob(["meter_id,reading\nTEST,2"]), "test.csv");
  form.set("upload_type", "manual");
  const request = new Request(origin, { method: "POST", body: form });
  const { formData, response } = await readCsvUploadForm(request);
  assert.equal(response, undefined);
  assert.equal(formData.get("upload_type"), "manual");
  const file = formData.getAll("files")[0];
  assert.equal(file.name, "test.csv");
  assert.equal(await file.text(), "meter_id,reading\nTEST,2");
});

test("upload limits apply to declared and streamed size, with clean errors for invalid forms", async () => {
  const multipart = "multipart/form-data; boundary=test";
  const oversized = new Request(origin, {
    method: "POST", headers: { "Content-Type": multipart, "Content-Length": String(maxBytes + 1) },
    body: "unused",
  });
  assert.equal((await readCsvUploadForm(oversized)).response.status, 413);
  assert.equal(oversized.bodyUsed, false);

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(maxBytes));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  const chunked = new Request(origin, {
    method: "POST", headers: { "Content-Type": multipart }, body: stream, duplex: "half",
  });
  assert.equal((await readCsvUploadForm(chunked)).response.status, 413);

  const malformed = new Request(origin, { method: "POST", headers: { "Content-Type": multipart }, body: "bad" });
  assert.equal((await readCsvUploadForm(malformed)).response.status, 400);
  const wrongType = new Request(origin, { method: "POST", body: "not a multipart form" });
  assert.equal((await readCsvUploadForm(wrongType)).response.status, 415);
});

test("all CSV upload handlers authenticate first and reject oversized bodies before database access", async () => {
  let session = null;
  const dependencies = {
    "@/lib/app-session": { getAppSession: async () => session },
    "@/lib/csv-upload-request": { readCsvUploadForm },
    "@/lib/bounded-request-body": bodyReader,
    "@/lib/json-mutation-request": jsonMutation,
    "@/lib/dynamo": { ddb: { send: () => assert.fail("Unexpected database access") } },
    "@/lib/real-property-import-customer": {},
    "@/lib/real-property-effective-core": {},
    "@/lib/real-property-category-code": {},
    "@/lib/real-property-snapshot": {},
    "@/lib/real-property-tables": { REAL_PROPERTY_TABLES: {} },
    "@/lib/utility-reimbursement": { UTILITY_CODES: [] },
  };
  for (const route of uploads) {
    const path = `/api/monthly-data/${route}`;
    const { POST } = load(`app${path}/route.ts`, dependencies);
    const oversized = () => new Request(origin + path, {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=test", "Content-Length": String(maxBytes + 1) },
      body: "unused",
    });
    session = null;
    const anonymous = oversized();
    assert.equal((await POST(anonymous)).status, 401, path);
    assert.equal(anonymous.bodyUsed, false, path);
    session = { user: { id: "dev:test" } };
    assert.equal((await POST(oversized())).status, 413, path);
    for (const site of ["cross-site", "same-site"]) {
      const request = new Request(origin + path, {
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=test", "Sec-Fetch-Site": site },
        body: "unused",
      });
      assert.equal((await POST(request)).status, 403, path);
      assert.equal(request.bodyUsed, false, path);
    }
    const malformed = new Request(origin + path, {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=test" },
      body: "invalid multipart data",
    });
    assert.equal((await POST(malformed)).status, 400, path);
    if (route === "meter-reading") {
      const invalidJson = new Request(origin + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{bad",
      });
      assert.equal((await POST(invalidJson)).status, 400, path);
      const unsupportedMode = new FormData();
      unsupportedMode.set("upload_type", "unknown");
      const response = await POST(new Request(origin + path, { method: "POST", body: unsupportedMode }));
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /Upload type must be manual or AMR/);
    }
  }
});

test("JSON mutation reader validates origin metadata, content type, format, and actual stream length", async () => {
  const { readJsonMutation } = jsonMutation;
  const makeRequest = (body, headers = {}) => new Request(origin, {
    method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8", ...headers }, body,
  });
  assert.deepEqual((await readJsonMutation(makeRequest('{"record":1}', { "Sec-Fetch-Site": "same-origin" }))).body, { record: 1 });
  for (const site of ["cross-site", "same-site"]) {
    const crossOrigin = makeRequest("{}", { "Sec-Fetch-Site": site });
    assert.equal((await readJsonMutation(crossOrigin)).response.status, 403);
    assert.equal(crossOrigin.bodyUsed, false);
  }
  assert.equal((await readJsonMutation(makeRequest("{}", { "Content-Type": "text/plain" }))).response.status, 415);
  for (const body of ["[1]", "null", "42", "{broken", Uint8Array.of(0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d)]) {
    assert.equal((await readJsonMutation(makeRequest(body))).response.status, 400);
  }

  const maxJsonBytes = 2 * 1024 * 1024;
  const declared = makeRequest("{}", { "Content-Length": String(maxJsonBytes + 1) });
  assert.equal((await readJsonMutation(declared)).response.status, 413);
  assert.equal(declared.bodyUsed, false);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(maxJsonBytes));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  const chunked = new Request(origin, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: stream, duplex: "half",
  });
  assert.equal((await readJsonMutation(chunked)).response.status, 413);
});

test("3556 writes authenticate before reading JSON and withhold unexpected storage error details", async () => {
  const internalDetail = "sentinel-internal-storage-detail";
  let signedIn = false;
  let storageAccessed = false;
  const loggedErrors = [];
  const route = load("app/api/billing/3556/route.ts", {
    console: { error: (...args) => loggedErrors.push(args) },
    "next/server": { NextResponse: Response },
    "@/lib/app-session": { getAppSession: async () => signedIn ? { user: { id: "dev:test" } } : null },
    "@/lib/json-mutation-request": jsonMutation,
    "@/lib/dynamo": { ddb: { send: async () => {
      storageAccessed = true;
      throw new Error(internalDetail);
    } } },
  });
  for (const method of ["POST", "PUT", "PATCH"]) {
    const makeRequest = (body) => new Request(`${origin}/api/billing/3556`, {
      method, headers: { "Content-Type": "application/json" }, body,
    });
    signedIn = false;
    const anonymous = makeRequest("{bad");
    assert.equal((await route[method](anonymous)).status, 401);
    assert.equal(anonymous.bodyUsed, false);
    signedIn = true;
    assert.equal((await route[method](makeRequest("{bad"))).status, 400);
  }
  assert.equal(storageAccessed, false);

  const result = await route.GET({ nextUrl: new URL(`${origin}/api/billing/3556`) });
  assert.equal(storageAccessed, true);
  assert.equal(result.status, 500);
  assert.doesNotMatch(await result.text(), /sentinel-internal-storage-detail/);
  assert.equal(loggedErrors[0][1].message, internalDetail);
});

test("Save Bill and Real Property reject cross-origin JSON before accessing storage", async () => {
  let accessedStorage = false;
  const dependencies = {
    "next/server": { NextResponse: Response },
    "@/lib/app-session": { getAppSession: async () => ({ user: { id: "dev:test" } }) },
    "@/lib/json-mutation-request": jsonMutation,
    "@/lib/dynamo": { ddb: { send: async () => { accessedStorage = true; } } },
    "@/lib/dynamo-error": {},
    "@/lib/rcbl-history": {},
    "@/lib/rcbl-manifest.mjs": await import("../lib/rcbl-manifest.mjs"),
    "@/lib/rcbl-reconciliation-readiness": {},
    "@/lib/rcbl-billing-integrity": {},
    "@/lib/3556-reporting": {},
    "@/lib/reporting-crosswalk": {},
    "@/lib/reporting-classification": {},
    "@/lib/real-property-tables": { REAL_PROPERTY_TABLES: {} },
    "@/lib/real-property-effective-core": {},
    "@/lib/real-property-snapshot": {},
    "@/lib/real-property-crud": {},
    "@/lib/real-property-category-code": {},
    "@/lib/utility-reimbursement": {},
  };
  for (const path of ["/api/billing/rcbl-short", "/api/monthly-data/real-property/manage"]) {
    const { POST } = load(`app${path}/route.ts`, dependencies);
    const request = new Request(origin + path, {
      method: "POST", body: "{}", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal((await POST(request)).status, 403, path);
    assert.equal(request.bodyUsed, false, path);
  }
  assert.equal(accessedStorage, false);
});


test("manual reading preview accepts a valid request and masks unexpected storage failures", async () => {
  const internalDetail = "sentinel-internal-meter-storage-detail";
  let storageFailure = false;
  let storageReads = 0;
  const logs = [];
  const { POST } = load("app/api/monthly-data/meter-reading/route.ts", {
    console: { error: (...args) => logs.push(args) },
    "@/lib/app-session": { getAppSession: async () => ({ user: { id: "dev:test" } }) },
    "@/lib/bounded-request-body": bodyReader,
    "@/lib/csv-upload-request": { readCsvUploadForm },
    "@/lib/json-mutation-request": jsonMutation,
    "@/lib/dynamo": { ddb: { send: async (command) => {
      assert.match(command.constructor.name, /^(Get|Scan|Query)Command$/);
      storageReads++;
      if (storageFailure) throw new Error(internalDetail);
      return { Items: [] };
    } } },
  });
  const preview = () => {
    const form = new FormData();
    form.append("files", new Blob(["METER_ID,CURRENT_READING\nTEST,2"]), "preview.csv");
    form.set("upload_type", "manual");
    form.set("action", "preview");
    form.set("fy", "2026");
    form.set("billing_month_nm", "February");
    form.set("billing_period_id", "175");
    return POST(new Request(origin + "/api/monthly-data/meter-reading", {
      method: "POST", body: form, headers: { "Sec-Fetch-Site": "same-origin" },
    }));
  };
  const accepted = await preview();
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal((await accepted.json()).success, true);
  assert.ok(storageReads > 0);

  storageFailure = true;
  const failed = await preview();
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: "Unable to import manual meter-reading CSV." });
  assert.ok(logs.some((entry) => entry[1]?.message === internalDetail));
});
