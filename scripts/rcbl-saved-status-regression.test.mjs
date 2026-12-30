import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { GetCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";

const source = readFileSync(new URL("../app/api/billing/rcbl-short/export/route.ts", import.meta.url), "utf8");
const js = ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS });
const pointer = {
  RCBLShortID: "182#BILL#CURRENT", billing_period_id: 182, RecordType: "BILL_VERSION_POINTER",
  CurrentVersionId: "v/1", CurrentVersionNumber: 1, SavedAt: "2026-09-30T00:00:00Z",
};
const summary = { customerCount: 2, readyCustomerCount: 1, reviewCustomerCount: 1,
  reimbursableCustomerCount: 2, nonReimbursableCustomerCount: 0 };
const meta = {
  RCBLShortID: "182#VERSION#v_1#META", billing_period_id: 182, RecordType: "BILL_METADATA",
  VersionId: "v/1", VersionNumber: 1, ActionAt: pointer.SavedAt, PreviewSummary: summary,
};
const customer = { RecordType: "CUSTOMER_BILL", VersionId: "v/1" };
const expected = { saved: true, customerCount: 2, versionId: "v/1", versionNumber: 1, savedAt: pointer.SavedAt };

function handler(replies, signedIn = true) {
  const calls = [];
  const deps = {
    "@/lib/rcbl-manifest.mjs": { currentManifestRows: async () => null, legacyStatus: async () => null },
    "@aws-sdk/lib-dynamodb": { GetCommand, ScanCommand },
    "@/lib/app-session": { getAppSession: async () => signedIn ? { user: {} } : null },
    "@/lib/dynamo": { ddb: { send: async cmd => {
      calls.push(cmd);
      assert.ok(replies.length, "unexpected database request");
      return replies.shift();
    } } },
  };
  const mod = {};
  new Function("exports", "require", js)(mod, name => deps[name] ?? {});
  return { calls, run: (p = "182", format = "status") => mod.GET({
    nextUrl: new URL(`http://localhost/?format=${format}&billing_period_id=${p}`),
  }) };
}

test("valid saved status uses only strongly consistent keys and preserves the response", async () => {
  const h = handler([{ Item: pointer }, { Item: meta }, { Item: pointer }]);
  assert.deepEqual(await (await h.run()).json(), expected);
  assert.deepEqual(h.calls.map(c => c.input.Key.RCBLShortID), [pointer.RCBLShortID, meta.RCBLShortID, pointer.RCBLShortID]);
  assert.ok(h.calls.every(c => c instanceof GetCommand && c.input.ConsistentRead));
});

test("authorization and period checks run before any read", async () => {
  for (const [auth, period, status] of [[false,"182",401],[true,"invalid",400]]) {
    const h = handler([],auth);
    assert.equal((await h.run(period)).status,status);
    assert.equal(h.calls.length,0);
  }
});

test("legacy status paginates, ignores unactivated candidates and uses the original saved date", async () => {
  const key = { RCBLShortID: "legacy" };
  const h = handler([{}, { Items: [customer], LastEvaluatedKey: key },
    { Items: [{RecordType:"CUSTOMER_BILL", SavedAt:"old"}] }]);
  assert.deepEqual(await (await h.run()).json(), { saved:true, customerCount:1, versionId:"", versionNumber:0, savedAt:"old" });
  assert.deepEqual(h.calls[2].input.ExclusiveStartKey,key);
});

test("an absent bill retains the empty status response", async () => {
  const h = handler([{}, {Items:[customer]}]);
  assert.deepEqual(await (await h.run()).json(), { saved:false, customerCount:0, versionId:"", versionNumber:0, savedAt:"" });
});

test("invalid pointer fields cannot activate the metadata shortcut", async () => {
  for (const change of [{CurrentVersionId:" "}, {CurrentVersionNumber:0}, {SavedAt:null},
    {RecordType:"CUSTOMER_BILL"}, {billing_period_id:179}]) {
    const h = handler([{Item:{...pointer,...change}}, {Items:[]}]);
    assert.equal((await (await h.run()).json()).saved, false);
    assert.ok(h.calls[1] instanceof ScanCommand);
  }
});

test("downloading a summary still reads actual saved customers, never status metadata", async () => {
  const h = handler([{Items:[pointer, customer]}]);
  const response = await h.run("182", "summary-csv");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/csv/);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0] instanceof ScanCommand);
});

test("missing or inconsistent metadata falls back to actual active customers", async () => {
  for (const item of [undefined, {...meta, VersionId:"other"}, {...meta, VersionNumber:2},
    {...meta,billing_period_id:179}, {...meta,RecordType:"CUSTOMER_BILL"}, {...meta,ActionAt:"old"},
    {...meta,PreviewSummary:null}, {...meta,PreviewSummary:{...summary, customerCount:3}},
    {...meta,PreviewSummary:{...summary, readyCustomerCount:-1,reviewCustomerCount:3}}]) {
    const h = handler([{ Item:pointer }, { Item:item }, { Items:[pointer,customer,{...customer,VersionId:"other"}] }]);
    assert.deepEqual(await (await h.run()).json(), {...expected,customerCount:1});
    assert.ok(h.calls.at(-1) instanceof ScanCommand);
  }
});

test("a replacement between reads cannot return stale metadata", async () => {
  const next = {...pointer, CurrentVersionId:"new",CurrentVersionNumber:2};
  const h = handler([{Item:pointer},{Item:meta},{Item:next},{Items:[next,customer,{...customer,VersionId:"new"}]}]);
  assert.deepEqual(await (await h.run()).json(), {...expected,versionId:"new",versionNumber:2,customerCount:1});
});
