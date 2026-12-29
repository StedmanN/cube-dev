import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const loaded = new Map();
function load(file) {
  const full = path.resolve(root, "lib", file);
  if (loaded.has(full)) return loaded.get(full).exports;
  const module = { exports: {} };
  loaded.set(full, module);
  const { outputText } = ts.transpileModule(readFileSync(full, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  new Function("require", "module", "exports", outputText)(dep => dep.startsWith(".") ? load(`${path.basename(dep)}.ts`) : require(dep), module, module.exports);
  return module.exports;
}
const { compute3556EmbeddedElectricity } = load("3556-reporting.ts");
const { buildFinancialReport, CANDIDATE_CROSSWALK } = load("financial-reporting.ts");
const { buildFamiliarFinancialTable } = load("financial-report-export.ts");
const source = (utility = "PW") => ({
  id: `FINAL-${utility}`, effectiveDate: "2026-07-01", status: "FINAL", uom: "KGAL",
  otherUtilityWorksheet: { part1Quantities: { electricity: "1,000", water: "100" }, part2Rates: { electricity: "$0.08", water: "0.2" }, periodsPerYear: "2", part3Units: "2,000" },
  calculatedRates: { a3OtherUtilityCost: 0.1, b6OtherUtilityCost: 0.1, c5OtherUtilityCost: 0.1, d12OtherUtilityCost: 0.1, e7OtherUtilityCost: 0 },
});
const calc = (overrides = {}) => compute3556EmbeddedElectricity({ rate: source(), rateKey: "dod", utility: "PW", consumption: 1000, consumptionUM: "KGAL", originalCharge: 500, ...overrides });

test("direct electricity is annualized using FINAL Other Utility Cost; unrelated utilities, line losses and overhead are excluded", () => {
  for (const rateKey of ["mfh", "nonFederal", "nonDodFederal", "dod"]) {
    const result = calc({ rateKey });
    assert.equal(result.status, "READY");
    assert.equal(result.ratePerUnit, 0.08);
    assert.equal(result.amount, 80);
    assert.equal(result.electricityQuantity, 1000);
    assert.equal(result.periodsPerYear, 2);
  }
  assert.equal(calc({ rateKey: "categoryCMwr" }).amount, 0);
  assert.equal(calc({ originalCharge: 0 }).amount, 0);
  assert.equal(calc({ utility: "EL" }), undefined);
  assert.equal(calc({ utility: "NG" }), undefined);
  assert.equal(calc({ consumption: -1000, originalCharge: -500 }).amount, -80);
});

test("zero or missing, mismatched, unfinalized and invalid source inputs do not invent a transfer", () => {
  const noElectricity = source();
  noElectricity.otherUtilityWorksheet.part1Quantities.electricity = "";
  noElectricity.otherUtilityWorksheet.part2Rates.electricity = "";
  noElectricity.calculatedRates.d12OtherUtilityCost = 0.02;
  assert.equal(calc({ rate: noElectricity }).status, "NOT_APPLICABLE");
  const mismatch = source(); mismatch.calculatedRates.d12OtherUtilityCost = 0.11;
  for (const change of [{ rate: mismatch }, { rate: { ...source(), status: "DRAFT" } }, { rate: { ...source(), otherUtilityWorksheet: undefined } }, { consumptionUM: "GAL" }, { originalCharge: 20 }, { consumption: -100 }]) {
    assert.equal(calc(change).status, "REVIEW");
  }
  const incomplete = source(); incomplete.otherUtilityWorksheet.part2Rates.electricity = "";
  assert.equal(calc({ rate: incomplete }).status, "REVIEW");
});

const line = (utility, amount, components = {}, extra = {}) => {
  const rate = source(utility);
  return {
    utilityType: utility, utilityGroup: "WWYK", allocationSource: utility === "SS" ? "DERIVED_SS" : "METER", reconciliationId: `ROW-${utility}`, facilityNumber: "1",
    ready: true, amount, allocatedConsumption: 1000, consumptionUM: "KGAL", rate: amount / 1000, rateId: rate.id, rateEffectiveDate: rate.effectiveDate,
    reportingSplit: { status: "READY", rateClass: "D", utility, rateId: rate.id, effectiveDate: rate.effectiveDate, originalCharge: amount, sourceBasis: 1000, purchasedUtilityAmount: amount - Object.values(components).reduce((s, v) => s + v, 0), components, sourceRows: [], warnings: [], issues: [] },
    reportingCodes: structuredClone(CANDIDATE_CROSSWALK),
    embeddedElectricity: calc({ rate, utility, originalCharge: amount }), ...extra,
  };
};
const data = (lines, persisted = false) => ({ persisted, customers: [{ customerId: "C1", customerName: "Customer", customerType: "Reimbursable", rateClass: "D", lines }] });
const selection = { customerId: "C1", period: 183, fiscalYear: "2027", month: "October", source: "TEST" };
const sumCode = (report, code) => Math.round(report.rows.filter(r => r.eeic === code).reduce((s,r) => s + r.amount, 0) * 100) / 100;

test("EEIC short/detail move water and sewage residual only; pumping, SRM, REM, CUBE and RCBL remain intact", () => {
  const pw = line("PW", 500, { SRM_MATERIALS: 10 });
  const ss = line("SS", 700);
  const electricity = line("EL", 1000, { REM: 10, CUBE: 20, SRM_LABOR: 30 }, { allocationSource: "PW_PUMPING", consumptionUM: "KWH" });
  const bill = data([pw, ss, electricity, line("PW", 500, {}, { reimbursementDisposition: "CE_ABSORBED" })]);
  const before = structuredClone(bill);
  const original = buildFinancialReport(bill, "EEIC_DETAIL", { reclassifyEmbeddedElectricity: false });
  for (const kind of ["EEIC_DETAIL", "EEIC_SHORT"]) {
    const report = buildFinancialReport(bill, kind);
    assert.equal(report.outputTotal, 2200); assert.equal(report.billedTotal, 2200);
    assert.equal(sumCode(report, "48020"), sumCode(original, "48020") + 160);
    assert.equal(sumCode(report, "48010"), 410); assert.equal(sumCode(report, "48040"), 620);
    for (const code of ["480RE", "53317", "5703A", "61900"]) assert.equal(sumCode(report, code), sumCode(original, code));
  }
  const detail = buildFinancialReport(bill, "EEIC_DETAIL");
  assert.equal(detail.rows.filter(r=>r.embeddedElectricity).length, 2);
  assert.equal(detail.rows.find(r=>r.embeddedElectricity && r.utility === "PW").appliedRate, 0.08);
  const shortTable = buildFamiliarFinancialTable({ ...selection, report: detail, billing: bill, kind: "EEIC_SHORT" });
  assert.equal(shortTable.rows.find(r => r[4] === "48020").at(-1), 1100);
  const detailTable = buildFamiliarFinancialTable({ ...selection, report: detail, billing: bill, kind: "EEIC_DETAIL" });
  assert.ok(detailTable.rows.some(r => r[5] === "Electricity embedded in water 3556 rate" && r[11].includes("FINAL-PW") && r.at(-1) === 80));
  const rcbl = buildFinancialReport(bill, "RCBL");
  assert.equal(rcbl.rows.find(r=>r.component === "PW").amount, 490);
  assert.equal(rcbl.rows.find(r=>r.component === "SS").amount, 700);
  const rcblTable = buildFamiliarFinancialTable({ ...selection, report: original, billing: bill, kind: "RCBL" });
  assert.equal(rcblTable.rows.find(r=>r[5] === "PW")[11], 490);
  assert.ok(!rcblTable.notes.some(n=>n.includes("EEIC only:")));
  assert.deepEqual(bill, before);
});

test("historical reports use frozen evidence and code only; missing or excessive evidence retains original classification with review", () => {
  const pw = line("PW", 500);
  pw.reportingCodes.EL = {eeic: "12345", objectClass: "233.2110", status: "PENDING"};
  const issued = buildFinancialReport(data([pw], true), "EEIC_DETAIL");
  assert.equal(sumCode(issued, "12345"), 80);
  const missingCode = structuredClone(pw); delete missingCode.reportingCodes.EL;
  const missingSnapshot = structuredClone(pw); delete missingSnapshot.embeddedElectricity;
  const excessive = line("PW", 500, { SRM_MATERIALS: 490 });
  for (const item of [missingCode, missingSnapshot, excessive]) {
    const report = buildFinancialReport(data([item], true), "EEIC_DETAIL");
    assert.equal(report.outputTotal, 500);
    assert.ok(report.issues.some(s=>s.includes("original EEIC classification retained")));
    assert.ok(!report.rows.some(r=>r.embeddedElectricity));
  }
});

test("production-rate arithmetic is row-rounded, and is not the separate monthly pumping amount", () => {
  const electricityPrice = 0.079677047052324;
  const rate = (utility, kwh, units) => ({ ...source(utility), otherUtilityWorksheet: { part1Quantities: { electricity: kwh }, part2Rates: { electricity: electricityPrice }, periodsPerYear: 1, part3Units: units }, calculatedRates: { d12OtherUtilityCost: kwh * electricityPrice / units } });
  const pw = rate("PW", 1460945, 464916);
  const amounts = [821, 1182].map(consumption=>calc({rate:pw,consumption,originalCharge:1000}).amount);
  assert.deepEqual(amounts,[205.56,295.94]);
  const ss = rate("SS", 577092, 451496);
  ss.otherUtilityWorksheet.part2Rates.electricity = ".079677047052324";
  const sewer = [482.0713290570757,694.0416675428844].map(consumption=>calc({rate:ss,utility:"SS",consumption,originalCharge:7000}).amount);
  assert.deepEqual(sewer,[49.09,70.68]);
});
