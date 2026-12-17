import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import * as snapshotCore from "../lib/real-property-snapshot-core.ts";
import * as effectiveCore from "../lib/real-property-effective-core.ts";

const require = createRequire(import.meta.url);

// Exercise the actual server loader without a Next server or any DB writes.
// The cache double deliberately uses JSON serialization, like Next's cache.
function fixture() {
  const source = readFileSync(new URL("../app/dashboard/page.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { loadDashboardData, getDashboardPeriod };", {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const cache = new Map();
  const counts = new Map();
  const stateReads = new Map();
  let now = 0;
  let pageSize = Infinity;
  let failedTable = "";
  let session = null;
  const states = new Map([[182, {
    ActiveDataVersion: "first", ActiveEstimateCount: 1, ActiveRecordCount: 1,
  }]]);
  const tables = {
    "p72-CUBE-METERS": [{ meterid: "M1", utility_type_cd: "NG", ZeroStreak: 3 }],
    "p72-CUBE-METER-READINGS": [
      { fy: 2026, billing_month_nm: "September", billing_period_id: 182, meterid: "M1", consumption: 200, adjusted_consumption: 100, used_in_calculation: 1 },
      { fy: 2026, billing_month_nm: "September", billing_period_id: 182, meterid: "M1", consumption: 999, used_in_calculation: 0 },
      { fy: 2026, billing_month_nm: "February", billing_period_id: 175, meterid: "M1", consumption: 100, used_in_calculation: 1 },
    ],
    "p72-CUBE-INVOICES": [
      { fy: 2026, billing_month_nm: "September", billing_period_id: 182, utility_type_cd: "NG", consumption: 3, consumption_um: "MCF", charge: 10 },
    ],
    "p72-CUBE-ESTIMATES": [
      { billing_period_id: 182, DataVersion: "first", SourceMonthlyRPID: "R1", UtilityType: "NG", EstimatedUsage: 3, FY: 2026, IntensityFY: 2025 },
      { billing_period_id: 182, DataVersion: "old", SourceMonthlyRPID: "R1", UtilityType: "NG", EstimatedUsage: 999, FY: 2026 },
      { billing_period_id: 175, SourceLegacyRPID: "L1", UtilityType: "EL", EstimatedUsage: 7, FY: 2026, IntensityFY: 2026 },
      { billing_period_id: 175, DataVersion: " ", SourceLegacyRPID: "L1", UtilityType: "PW", EstimatedUsage: 2, FY: 2026, IntensityFY: 2026 },
    ],
    "p72-CUBE-RP-MONTHLY": [
      { billing_period_id: 182, MonthlyRPID: "R1#V#first", LogicalMonthlyRPID: "R1", DataVersion: "first", CustomerID: "C1", FacilityID: "F1", NG: "Y" },
      { billing_period_id: 182, MonthlyRPID: "R1#V#old", DataVersion: "old", EL: "Y" },
    ],
    "p72-CUBE-RP-LEGACY": [
      { FY: "2026", LegacyRPID: "L1", ELUsage: 1, PWUsage: 1, CustomerID: "C2", CategoryCode: "CAT" },
      { FY: 2025, LegacyRPID: "L2", NGUsage: 1 },
    ],
  };
  const ddb = { send: async ({ input }) => {
    counts.set(input.TableName, (counts.get(input.TableName) ?? 0) + 1);
    if (input.TableName === failedTable) throw new Error("Fixture read failed");
    const values = input.ExpressionAttributeValues ?? {};
    let items = tables[input.TableName].filter(item =>
      (values[":fy"] === undefined || item.fy === values[":fy"]) &&
      (values[":bp"] === undefined || item.billing_period_id === values[":bp"]),
    );
    const offset = input.ExclusiveStartKey?.offset ?? 0;
    const end = offset + pageSize;
    const nextKey = end < items.length ? { offset: end } : undefined;
    items = items.slice(offset, end).filter(item =>
      values[":version"] === undefined || item.DataVersion === values[":version"]);
    if (input.ProjectionExpression) {
      const keys = input.ProjectionExpression.split(",").map(k =>
        input.ExpressionAttributeNames?.[k.trim()] ?? k.trim());
      items = items.map(item => Object.fromEntries(keys.filter(key => key in item).map(key => [key, item[key]])));
    }
    return { Items: items, LastEvaluatedKey: nextKey };
  }};
  const hooks = {
    "next/cache": { unstable_cache: (fn, keys, options) => async (...args) => {
      const key = JSON.stringify([keys, args]);
      if (!cache.has(key) || cache.get(key).expires <= now) {
        cache.set(key, { data: JSON.stringify(await fn(...args)), expires: now + options.revalidate * 1000 });
      }
      return JSON.parse(cache.get(key).data);
    }},
    "@/lib/dynamo": { ddb },
    "@/lib/real-property-effective-core": effectiveCore,
    "@/lib/real-property-snapshot-core": snapshotCore,
    "@/lib/real-property-snapshot": {
      getRealPropertyPeriodState: async id => {
        stateReads.set(id, (stateReads.get(id) ?? 0) + 1);
        return states.get(id) ?? null;
      },
      logicalMonthlyRpId: snapshotCore.snapshotLogicalMonthlyRpId,
    },
    "@/components/administration-sidebar-link": {},
    "@/dev-only/auth/user-menu": {},
    "@/lib/auth": {},
    "@/lib/auth-mode": {},
    "@/lib/app-session": { getAppSession: async () => session },
    "./dashboard-client": {},
    "./dashboard.css": {},
    "next/navigation": { redirect: path => { throw new Error("Redirect: " + path); } },
    "next/link": {},
  };
  const exports = {};
  new Function("require", "exports", outputText)(id => id in hooks ? hooks[id] : require(id), exports);
  return {
    load: (month, fy = "2026") => exports.loadDashboardData(fy, month),
    period: (date, year = "", month = "", legacyFY = "") => exports.getDashboardPeriod(year, month, new Date(date), legacyFY),
    page: () => exports.default({ searchParams: Promise.resolve({ fy: "2026", month: "September" }) }),
    counts, stateReads, states, tables,
    advance: ms => { now += ms; },
    paginate: size => { pageSize = size; },
    fail: table => { failedTable = table; },
    setSession: value => { session = value; },
  };
}

test("dashboard defaults to the previous calendar month and calendar year in Central time", () => {
  const f = fixture();
  const cases = [
    ["2026-12-17T12:00:00Z", "2026", "November"],
    ["2027-01-01T06:00:00Z", "2026", "December"],
    ["2026-10-01T05:00:00Z", "2026", "September"],
    ["2026-10-01T04:59:59Z", "2026", "August"],
    ["2026-11-01T12:00:00Z", "2026", "October"],
    ["2027-03-31T12:00:00Z", "2027", "February"],
  ];
  for (const [date, selectedYear, selectedMonth] of cases) {
    assert.deepEqual(f.period(date), { selectedYear, selectedMonth }, date);
  }
});

test("dashboard honors explicit calendar selections and legacy fiscal-year links", () => {
  const f = fixture();
  const date = "2026-10-15T12:00:00Z";
  assert.deepEqual(f.period(date, "2025", "February"), { selectedYear: "2025", selectedMonth: "February" });
  assert.deepEqual(f.period(date, "2024"), { selectedYear: "2024", selectedMonth: "September" });
  assert.deepEqual(f.period(date, "", "October"), { selectedYear: "2026", selectedMonth: "October" });
  assert.deepEqual(f.period(date, "invalid", "invalid"), { selectedYear: "2026", selectedMonth: "September" });
  assert.deepEqual(f.period(date, "", "November", "2027"), { selectedYear: "2026", selectedMonth: "November" });
  assert.deepEqual(f.period(date, "2025", "November", "2027"), { selectedYear: "2025", selectedMonth: "November" });
});

test("calendar reconciliation combines the correct months from both stored fiscal years", async () => {
  const f = fixture();
  f.tables["p72-CUBE-METER-READINGS"].push(
    { fy: 2026, billing_month_nm: "November", billing_period_id: 172, meterid: "M1", consumption: 999, used_in_calculation: 1 },
    { fy: 2027, billing_month_nm: "November", billing_period_id: 184, meterid: "M1", consumption: 400, used_in_calculation: 1 },
    { fy: 2027, billing_month_nm: "February", billing_period_id: 187, meterid: "M1", consumption: 888, used_in_calculation: 1 },
  );
  f.tables["p72-CUBE-INVOICES"].push(
    { fy: 2027, billing_month_nm: "November", billing_period_id: 184, utility_type_cd: "NG", consumption: 5, consumption_um: "MCF", charge: 25 },
  );
  const data = await f.load("November", "2026");
  assert.equal(data.selectedYear, "2026");
  assert.equal(data.billingPeriodId, 184);
  assert.equal(data.kpis.meteredConsumption, 400 * 0.001031);
  assert.equal(data.kpis.invoiceCharges, 25);
  assert.deepEqual(data.reconciliation.map(p => p.month), ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]);
  assert.equal(data.reconciliation.find(p => p.month === "February").billingPeriodId, 175);
  assert.equal(data.reconciliation.find(p => p.month === "November").billingPeriodId, 184);
  assert.equal(f.stateReads.has(172), false);
  assert.equal(f.stateReads.has(187), false);
});

test("dashboard caches compact totals, ignores historical generations, and keeps month-specific metrics", async () => {
  const f = fixture();
  const first = await f.load("September");
  assert.equal(first.kpis.meteredConsumption, 100 * 0.001031);
  assert.equal(first.kpis.invoicedConsumption, 3000 * 0.001031);
  assert.equal(first.kpis.estimatedConsumption, 3);
  assert.equal(first.kpis.zeroReadingMeters, 1);
  assert.equal(first.realProperty.records, 1);
  assert.equal(first.realProperty.priorFYIntensityFallbacks, 1);
  assert.equal(first.attention.missingCategoryMappings, 1);
  assert.equal(first.attention.missingIntensityMappings, 0);
  assert.equal(first.reconciliation.find(p => p.month === "February").estimated, 9);
  const reads = [...f.counts];
  assert.deepEqual(await f.load("September"), first);
  assert.deepEqual([...f.counts], reads);
  assert.equal(f.stateReads.get(182), 2);
  assert.equal(f.stateReads.get(175), 2);
  const legacy = await f.load("February");
  assert.equal(legacy.kpis.estimatedConsumption, 9);
  assert.equal(legacy.realProperty.records, 1);
  assert.equal(legacy.attention.missingIntensityMappings, 0);
  assert.equal(f.counts.get("p72-CUBE-RP-LEGACY"), 1);
  assert.deepEqual(await f.load("February"), legacy);
  assert.equal(f.counts.get("p72-CUBE-RP-LEGACY"), 1);
});

test("new active versions bypass old caches; incomplete GSI results are retried", async () => {
  const f = fixture();
  await f.load("September");
  f.states.set(182, { ActiveDataVersion: "second", ActiveEstimateCount: 1, ActiveRecordCount: 1 });
  const partial = await f.load("September");
  assert.equal(partial.realProperty.estimates, 0);
  assert.equal(partial.realProperty.records, 0);
  f.tables["p72-CUBE-ESTIMATES"].push({
    billing_period_id: 182, DataVersion: "second", SourceMonthlyRPID: "R1", UtilityType: "NG", EstimatedUsage: 15, FY: 2026,
  });
  f.tables["p72-CUBE-RP-MONTHLY"].push({
    billing_period_id: 182, DataVersion: "second", MonthlyRPID: "R1#V#second", NG: "YES", EL: "Y", CategoryCode: "CAT",
  });
  const complete = await f.load("September");
  assert.equal(complete.realProperty.estimates, 1);
  assert.equal(complete.kpis.estimatedConsumption, 15);
  assert.equal(complete.realProperty.records, 1);
  assert.equal(complete.attention.missingIntensityMappings, 1);
  const reads = [...f.counts];
  assert.deepEqual(await f.load("September"), complete);
  assert.deepEqual([...f.counts], reads);
});

test("dashboard follows empty filtered pages and never caches a failed read", async () => {
  const f = fixture();
  f.paginate(1);
  // A historical row occupies the first evaluated page and is filtered out.
  f.tables["p72-CUBE-ESTIMATES"].reverse();
  f.fail("p72-CUBE-ESTIMATES");
  await assert.rejects(f.load("September"), /Fixture read failed/);
  f.fail("");
  const data = await f.load("September");
  assert.equal(data.realProperty.estimates, 1);
  assert.equal(data.kpis.estimatedConsumption, 3);
  assert.equal(data.attention.missingIntensityMappings, 0);
});

test("mutable caches revalidate and fiscal years use separate totals", async () => {
  const f = fixture();
  const first = await f.load("February");
  f.tables["p72-CUBE-METER-READINGS"][2].consumption = 200;
  assert.deepEqual(await f.load("February"), first);
  const otherFY = await f.load("February", "2027");
  assert.equal(otherFY.kpis.meteredConsumption, 0);
  f.advance(30_001);
  assert.equal((await f.load("February")).kpis.meteredConsumption, 200 * 0.001031);
});

test("a warm Dashboard cache still requires an authorized page session", async () => {
  const f = fixture();
  await f.load("September");
  const reads = [...f.counts];
  const stateReads = [...f.stateReads];
  await assert.rejects(f.page(), /Redirect: \//);
  assert.deepEqual([...f.counts], reads);
  assert.deepEqual([...f.stateReads], stateReads);
});
