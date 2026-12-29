import type { ReportDefinition } from "./report-catalog";

// Presentation definitions describe the intended output, not populated results.
// Keep quantities in their own units; never add consumption across utilities.
export type Metric = { label: string; kind: "cost" | "usage" | "count" | "area" | "change" };
export type Chart = { title: string; kind: "trend" | "breakdown"; axis: string; groups?: readonly string[] };
export type ReportView = { metrics: readonly Metric[]; charts: readonly Chart[]; columns: readonly string[] };
const cost = (label = "Total cost"): Metric => ({ label, kind: "cost" });
const usage = (label = "Total consumption"): Metric => ({ label, kind: "usage" });
const count = (label: string): Metric => ({ label, kind: "count" });
const area = (label = "Total square footage"): Metric => ({ label, kind: "area" });
const change = (label = "Month-over-month change"): Metric => ({ label, kind: "change" });
const trend = (title: string, axis: string): Chart => ({ title, axis, kind: "trend" });
const breakdown = (title: string, axis: string, groups?: readonly string[]): Chart => ({ title, axis, kind: "breakdown", groups });
const utilityGroups = ["Electric", "Natural gas", "Water", "Sanitary sewer"];
const afers: ReportView = {
  metrics: [cost("Reported utility cost"), count("Customers"), count("Accounting codes"), count("Report records")],
  charts: [breakdown("Utility cost breakdown", "Cost ($)", utilityGroups), breakdown("Cost by customer classification", "Cost ($)")],
  columns: ["Fiscal year", "Billing month", "Customer type", "Reportability", "Customer code", "Utility", "Unit", "Consumption", "Rate", "Cost", "Plant electricity", "Accounting code"],
};
const buildingTrend: ReportView = {
  metrics: [usage(), count("Buildings"), change(), change("Year-over-year change")],
  charts: [trend("Building consumption trend", "Consumption"), breakdown("Consumption by building", "Consumption")],
  columns: ["Facility number", "Facility name", "Billing month", "Usage", "Metered / estimated", "Previous month variance", "3-month variance", "12-month variance", "Prior-year variance"],
};
const customerTrend: ReportView = {
  metrics: [cost(), count("Billing customers"), change(), change("Year-over-year change")],
  charts: [trend("Customer cost trend", "Cost ($)"), breakdown("Cost by customer", "Cost ($)")],
  columns: ["Billing customer", "Billing month", "Cost", "Previous month variance", "3-month variance", "12-month variance", "Prior-year variance"],
};
const meterTrend: ReportView = {
  metrics: [usage(), count("Meters"), count("Corrected readings"), change()],
  charts: [trend("Meter consumption trend", "Consumption"), breakdown("Consumption by meter", "Consumption")],
  columns: ["Facility", "Meter ID", "Billing month", "Usable status", "Consumption", "Correction indicator", "Variance"],
};
function invoiceView(isCost: boolean, account: boolean): ReportView {
  const measure = isCost ? "Cost ($)" : "Consumption";
  return {
    metrics: [isCost ? cost("Invoiced cost") : usage("Invoiced consumption"), change(), change("Year-over-year change"), count("Invoice records")],
    charts: [trend(`Invoice ${isCost ? "cost" : "consumption"} trend`, measure), ...(account ? [breakdown(`Invoice ${isCost ? "cost" : "consumption"} by account`, measure)] : [])],
    columns: [...(account ? ["Invoice account"] : []), "Utility", "Billing period", ...(!isCost ? ["Unit", "Consumption"] : ["Invoice cost"])],
  };
}
const reportViews: Record<string, ReportView> = {
  "utility-loss": { metrics: [usage("Recorded supply"), usage("Accounted consumption"), usage("Absolute accounting gap"), usage("Absolute allocation gap")], charts: [trend("Absolute accounting difference by month", "Consumption"), breakdown("Absolute allocation gap by utility group", "Consumption")], columns: ["Billing period", "Utility group", "Utility", "Unit", "Invoice consumption", "Plant production", "Recorded supply", "Metered consumption", "Allocated consumption", "Accounted consumption", "Accounting difference", "Allocation gap", "Accounting gap (%)", "Reconciliation status"] },
  "billing-variance": { metrics: [cost("Current saved charges"), cost("Prior saved charges"), count("Customers flagged"), count("Customers without comparison")], charts: [breakdown("Largest absolute customer charge changes", "Cost ($)"), breakdown("Customer comparison status", "Customers")], columns: ["Customer ID", "Customer", "Billing period", "Prior month", "Current charge", "Prior charge", "Difference ($)", "Change (%)", "Saved billing status", "Review status"] },
  "estimated-metered": { metrics: [usage("Metered consumption"), usage("Estimated consumption"), usage("Derived consumption"), change("Metered share (%)")], charts: [breakdown("Allocated consumption by method", "Consumption"), breakdown("Largest estimated allocations by facility", "Consumption")], columns: ["Billing period", "Facility", "Utility", "Unit", "Metered", "Estimated / non-metered", "Derived", "Total allocated", "Metered share (%)", "Status"] },
  "cost-per-sqft": { metrics: [cost("Saved calculated cost"), area("Scored represented area (sq ft)"), cost("Weighted monthly cost per sq ft"), count("Buildings scored")], charts: [breakdown("Highest monthly cost per sq ft", "Cost ($/sq ft)"), breakdown("Largest saved facility costs", "Cost ($)")], columns: ["Billing period", "Facility", "Calculated cost", "Customer charge", "Represented area (sq ft)", "Cost per sq ft ($)", "Status"] },
  "utility-rate-trend": { metrics: [cost("Recorded invoice cost"), usage("Normalized consumption"), cost("Weighted effective unit cost"), change("Latest month rate change")], charts: [trend("Effective invoice unit cost", "Cost ($/unit)"), trend("Recorded invoice charges", "Cost ($)")], columns: ["Billing period", "Utility", "Unit", "Invoice cost", "Normalized consumption", "Effective rate ($/unit)", "Prior month change (%)", "Invoice rows", "Status"] },
  "invoice-completeness": { metrics: [count("Accounts reviewed"), count("Recurring accounts"), count("Recurring accounts missing"), count("Accounts recorded this month")], charts: [breakdown("Invoice account review status", "Accounts"), trend("Recorded account count by month", "Accounts")], columns: ["Utility group", "Utility", "Account", "Primary account", "Months present in prior 6", "Selected month invoice rows", "Latest prior month", "Review status"] },
  "cost-recovery": { metrics: [cost("Saved invoice cost"), cost("Customer charges"), cost("CE-absorbed cost"), change("Calculated recovery %")], charts: [trend("Saved calculated recovery by month", "Recovery (%)"), breakdown("Invoice cost by utility system", "Cost ($)")], columns: ["Billing period", "Utility group", "Utility system", "Invoice cost", "Customer charge", "CE-absorbed cost", "Calculated cost", "Difference ($)", "Calculated recovery (%)", "Customer recovery (%)", "Status"] },
  "utility-anomaly": { metrics: [count("Entities evaluated"), count("Spikes"), count("Drops"), count("Insufficient data")], charts: [breakdown("Flags by entity type", "Flags"), breakdown("Largest changes (%)", "Absolute change (%)")], columns: ["Entity type", "Entity ID", "Facility", "Billing period", "Utility", "Unit", "Current consumption", "Prior 3-month average", "Change (%)", "Flag"] },
  "meter-health": { metrics: [count("Meters reviewed"), count("Meters missing latest row"), count("Meters with excluded readings"), count("Meters with 3+ zero months")], charts: [trend("Recorded usable readings by month", "Meters"), breakdown("Meter review status", "Meters")], columns: ["Meter ID", "Facility", "In current registry", "Recorded months", "Usable months", "Missing rows", "Excluded months", "Corrected months", "Unit", "Latest usable consumption", "Consecutive zero months", "Review status"] },
  "energy-intensity": { metrics: [usage("Allocated energy (kBtu)"), area("Scored RP area (sq ft)"), usage("Weighted monthly kBtu/sq ft"), count("Buildings scored")], charts: [breakdown("Highest monthly energy intensity", "kBtu/sq ft"), breakdown("Allocated energy by source", "kBtu")], columns: ["Billing period", "Facility", "Electricity (kWh)", "Natural gas (MMBtu)", "Allocated energy (kBtu)", "Represented RP area (sq ft)", "Monthly EUI (kBtu/sq ft)", "Energy coverage", "Status"] },
  "budget-forecast": { metrics: [cost("Trailing 12-month actual cost"), cost("Next 12-month estimate"), cost("Estimated monthly average"), count("Forecast months available")], charts: [trend("Recorded historical invoice cost", "Actual cost ($)"), trend("Estimated future invoice cost", "Estimated cost ($)")], columns: ["Forecast month", "Baseline month", "Baseline invoice count", "Actual baseline cost", "Estimated cost", "Status"] },
  afers, "csag-afers": afers,
  "building-usage": buildingTrend, "csag-building-usage": buildingTrend,
  "building-graph": { ...buildingTrend, charts: [trend("Selected building consumption", "Consumption")], columns: ["Facility", "Billing month", "Consumption", "Variance"] },
  "customer-cost-trend": customerTrend,
  "rp-consumption-cost": { metrics: [cost(), count("Real Property records"), count("Facilities"), area()], charts: [breakdown("Cost by utility", "Cost ($)", utilityGroups), breakdown("Cost by facility", "Cost ($)")], columns: ["Billing period", "Facility", "CATCODE", "Square footage", "OAC", "Customer", "Utility", "Unit", "Consumption", "Rate", "Cost"] },
  "building-consumption-cost": { metrics: [cost(), count("Buildings"), count("Utility records")], charts: [breakdown("Cost by utility", "Cost ($)", utilityGroups), breakdown("Cost by building", "Cost ($)")], columns: ["Billing period", "Facility", "Utility", "Unit", "Allocated consumption", "Cost"] },
  "customer-consumption-cost": { metrics: [cost(), count("Billing customers"), count("Utility records")], charts: [breakdown("Cost by utility", "Cost ($)", utilityGroups), breakdown("Cost by customer", "Cost ($)")], columns: ["Fiscal year", "Billing month", "Billing customer", "Utility", "Consumption", "Cost"] },
  "meter-background": { metrics: [count("Meters"), count("Facilities"), count("Utility types")], charts: [breakdown("Meter inventory by utility", "Meters", utilityGroups)], columns: ["Meter ID", "Utility", "Facility assignment", "Meter reference data"] },
  "meter-usage": meterTrend,
  "meter-graph": { ...meterTrend, charts: [trend("Selected meter consumption", "Consumption")], columns: ["Meter ID", "Billing month", "Consumption", "Correction rule", "Variance"] },
  "allocation-detail": { metrics: [count("Facilities"), count("Customers"), count("Allocation records")], charts: [], columns: ["Utility", "Facility", "Utility group", "Customer", "CATCODE", "OAC", "Square footage", "Intensity", "Projected usage", "Metering status", "Allocation detail"] },
  "invoice-consumption-trend": invoiceView(false, false), "invoice-consumption-graph": invoiceView(false, false), "invoice-account-consumption": invoiceView(false, true),
  "invoice-cost-trend": invoiceView(true, false), "invoice-cost-graph": invoiceView(true, false), "invoice-account-cost": invoiceView(true, true),
  "qc-rcbl": { metrics: [cost(), count("Billing customers"), count("Facilities"), area()], charts: [breakdown("Billing cost by utility", "Cost ($)", utilityGroups), breakdown("Billing cost by facility", "Cost ($)")], columns: ["Customer", "Facility", "RP record", "Utility", "Consumption", "Cost", "Square footage"] },
  "catcode-rollup": { metrics: [usage(), cost(), count("Category codes")], charts: [trend("Cost trend by billing month", "Cost ($)"), breakdown("Consumption by category code", "Consumption")], columns: ["CATCODE", "Utility", "Billing period", "Consumption", "Cost"] },
  "pumped-water": { metrics: [usage("Pumped water"), change(), change("Year-over-year change")], charts: [trend("Pumped water consumption trend", "Water consumption")], columns: ["Billing period", "Pumped water consumption"] },
  "metered-nonmetered": { metrics: [count("Metered buildings"), count("Non-metered buildings"), area()], charts: [breakdown("Building metering coverage", "Buildings", ["Metered", "Non-metered"]), breakdown("Square footage by metering status", "Square footage", ["Metered", "Non-metered"])], columns: ["Facility", "Utility", "Metering status", "Square footage"] },
};

export function getReportView(report: ReportDefinition): ReportView {
  const view = reportViews[report.id];
  if (!view) throw new Error(`Missing presentation for report ${report.id}`);
  return view;
}
