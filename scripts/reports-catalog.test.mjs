import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { billingMonthOffset, categories, filterReports, fiscalYearForPeriod, groupsForReport, periodCount, previousBillingMonth, reportGroups, reports } from "../app/reports/report-catalog.ts";

import { getReportView } from "../app/reports/report-views.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);

test("catalog retains all 23 requested reports, including separate invoice cost and consumption variants", () => {
  assert.equal(reports.length, 34);
  assert.deepEqual(categories.map(({ label }) => label), ["Utility Analysis", "Real Property", "Customer Billing", "Invoice Analysis"]);
  assert.deepEqual(categories.map(({ id }) => filterReports(id, "all", "").length), [9, 11, 5, 9]);
  assert.deepEqual(filterReports("utility", "all", "").map(report => report.id).sort(), ["afers", "csag-afers", "meter-background", "meter-graph", "meter-health", "meter-usage", "pumped-water", "utility-anomaly", "utility-loss"]);
  assert.deepEqual(filterReports("property", "all", "").map(report => report.id).sort(), ["allocation-detail", "building-consumption-cost", "building-graph", "building-usage", "catcode-rollup", "cost-per-sqft", "csag-building-usage", "energy-intensity", "estimated-metered", "metered-nonmetered", "rp-consumption-cost"]);
  assert.equal(new Set(reports.map(report => report.id)).size, 34);
  assert.deepEqual(reports.filter(report => report.priority === "Highest").map(report => report.id), ["afers", "building-usage", "csag-afers", "csag-building-usage"]);
  assert.deepEqual(reports.filter(report => report.scope === "CSAG").map(report => report.id), ["csag-afers", "csag-building-usage"]);
  assert.equal(filterReports("invoices", "all", "").length, 9);
  assert.equal(filterReports("all", "High", "").length, 16);
  assert.equal(filterReports("all", "Medium", "").length, 2);
  for (const report of reports) {
    assert.ok(categories.some(category => category.id === report.category));
    assert.ok(report.formats.length && report.fields.length);
    assert.ok(groupsForReport(report.id).length>0,report.id);
    assert.ok(groupsForReport(report.id).every(id=>reportGroups.some(g=>g.id===id)),report.id);
  }
  assert.deepEqual(reports.find(report => report.id === "afers").formats, ["CSV"]);
  assert.deepEqual(reports.find(report => report.id === "building-graph").formats, ["PDF"]);
});

test("report filters work together and match names case-insensitively", () => {
  assert.deepEqual(filterReports("utility", "Highest", " CSAG ").map(report => report.id), ["csag-afers"]);
  assert.deepEqual(filterReports("utility", "High", "meter").map(report => report.id), ["meter-usage", "utility-anomaly", "meter-health"]);
  assert.deepEqual(filterReports("customers", "Highest", ""), []);
  assert.deepEqual(filterReports("all","all","","official").map(r=>r.id),["afers","csag-afers"]);
  assert.ok(filterReports("customers","High","recovery","decision").some(r=>r.id==="cost-recovery"));
  assert.ok(filterReports("customers","High","recovery","quality").some(r=>r.id==="cost-recovery"));
  assert.equal(filterReports("customers","High","recovery","customer").length,0);
  assert.equal(new Set(filterReports("all","all","","decision").map(r=>r.id)).size,filterReports("all","all","","decision").length);
});

test("calendar billing periods use Central time and map correctly across fiscal-year boundaries", () => {
  assert.equal(previousBillingMonth(new Date("2026-12-17T16:00:00Z")), "2026-11");
  assert.equal(previousBillingMonth(new Date("2027-01-01T05:59:59Z")), "2026-11");
  assert.equal(previousBillingMonth(new Date("2027-01-01T06:00:00Z")), "2026-12");
  assert.equal(billingMonthOffset("2026-11", -12), "2025-11");
  assert.equal(periodCount("2025-11", "2026-11"), 13);
  assert.equal(periodCount(billingMonthOffset("2026-11", -59), "2026-11"), 60);
  assert.equal(periodCount("2026-11", "2026-10"), null);
  assert.equal(periodCount("2026-13", "2026-12"), null);
  assert.equal(fiscalYearForPeriod("2026-09"), 2026);
  assert.equal(fiscalYearForPeriod("2026-10"), 2027);
});

test("the Reports page uses the staff session boundary before rendering", async () => {
  const source = readFileSync(new URL("../app/reports/page.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
  const module = { exports: {} };
  const hooks = {
    "@/lib/app-session": { getAppSession: async () => null },
    "next/navigation": { redirect: path => { throw new Error(`Redirect: ${path}`); } },
    "next/link": {}, "@/dev-only/auth/user-menu": {}, "@/components/administration-sidebar-link": {},
    "./reports-client": {}, "./report-catalog": {}, "./reports.css": {},
  };
  new Function("require", "module", "exports", outputText)(id => Object.hasOwn(hooks, id) ? hooks[id] : require(id), module, module.exports);
  await assert.rejects(module.exports.default(), /Redirect: \//);
});

test("all 34 reports render an honest analytics workspace with their own schema and disabled exports", () => {
  const source = readFileSync(new URL("../app/reports/reports-client.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
  const module = { exports: {} };
  const hooks = {
    "./report-views": { getReportView }, "./report-download": {}, "@/lib/report-file-export": {},
    "./report-catalog": { billingMonthOffset, categories, filterReports, fiscalYearForPeriod, groupsForReport, periodCount, reportGroups, reports, priorities:["Highest","High","Medium","Low"] },
  };
  new Function("require", "module", "exports", outputText)(id => Object.hasOwn(hooks, id) ? hooks[id] : require(id), module, module.exports);
  const library=renderToStaticMarkup(createElement(module.exports.default,{defaultMonth:"2026-11"}));
  for(const group of reportGroups)assert.ok(library.includes(group.label.replace("&","&amp;")));
  assert.match(library,/All Categories/);
  for (const report of reports) {
    const view = getReportView(report);
    assert.ok(view.columns.length >= 2 && view.metrics.length >= 3, report.id);
    assert.equal(new Set(view.columns).size, view.columns.length, report.id);
    const html = renderToStaticMarkup(createElement(module.exports.ReportConfiguration, { report, defaultMonth: "2026-11" }));
    assert.match(html, /Select your filters and run the report/);
    assert.match(html, /disabled=""[^>]*class="reports-generate"/);
    assert.match(html, /Run report to view actual data/);
    assert.equal((html.match(/aria-label="Not available"/g) ?? []).length, view.metrics.length, report.id);
    for (const chart of view.charts) assert.ok(html.includes(chart.title), report.id);
    for (const column of view.columns) assert.ok(html.includes(column), report.id);
    for (const format of report.formats) assert.ok(html.includes(`value="${format}"`), report.id);
    if (report.period === "trend") assert.match(html, /Nov 25/);
    if (report.period === "none") assert.doesNotMatch(html, /type="month"/);
  }
  assert.deepEqual(getReportView(reports.find(report => report.id === "allocation-detail")).charts, []);
});



