export const categories = [
  { id: "utility", label: "Utility Analysis" },
  { id: "property", label: "Real Property" },
  { id: "customers", label: "Customer Billing" },
  { id: "invoices", label: "Invoice Analysis" },
] as const;

export type Category = (typeof categories)[number]["id"];
export const reportGroups = [
  { id: "customer", label: "Customer Reporting" },
  { id: "decision", label: "CE Decision Support" },
  { id: "operations", label: "Utility Operations" },
  { id: "quality", label: "Billing & Quality Control" },
  { id: "official", label: "Official Reporting" },
] as const;
export type ReportGroup = (typeof reportGroups)[number]["id"];
export type Priority = "Highest" | "High" | "Medium" | "Low";
export type ReportFormat = "CSV" | "PDF";
export type ReportPeriod = "range" | "trend" | "month" | "none";
export type ReportDefinition = {
  id: string;
  title: string;
  category: Category;
  description: string;
  priority: Priority;
  period: ReportPeriod;
  formats: readonly ReportFormat[];
  commodity?: boolean;
  scope?: "CSAG";
  comparison?: "facilities" | "meters";
  extendedTrend?: boolean;
  fields: string;
};

// Original requested reports and additional CUBE operational analytics.
export const reports: readonly ReportDefinition[] = [
  { id: "afers", title: "AFERS", category: "utility", priority: "Highest", period: "range", formats: ["CSV"], description: "Air Force Energy Report System usage and cost reporting by customer and utility.", fields: "Fiscal year, billing month, customer type, reportability, customer code, utility, unit, consumption, rate, cost, plant electricity and accounting-code breakdown." },
  { id: "building-usage", title: "All Building Usage Trend", category: "property", priority: "Highest", period: "trend", formats: ["CSV", "PDF"], commodity: true, description: "Compare monthly utility consumption across buildings.", fields: "Facility number and name, monthly usage, metered or estimated indicator, and previous-month, three-month, twelve-month and prior-year variances." },
  { id: "building-graph", title: "Building Usage Line Graph", category: "property", priority: "Low", period: "trend", formats: ["PDF"], commodity: true, comparison: "facilities", description: "Compare the consumption trends of selected buildings.", fields: "Multi-building line chart, monthly consumption and variance detail." },
  { id: "customer-cost-trend", title: "RCBL Customer Cost Trend", category: "customers", priority: "High", period: "trend", formats: ["CSV", "PDF"], commodity: true, description: "Compare historical utility costs by billing customer.", fields: "Billing customer, monthly costs and previous-month, three-month, twelve-month and prior-year variances." },
  { id: "rp-consumption-cost", title: "Consumption and Cost by RP", category: "property", priority: "High", period: "range", formats: ["CSV", "PDF"], description: "Itemized consumption and cost for individual Real Property records.", fields: "Billing period, facility, category code, square footage, OAC, customer, utility, unit, consumption, rate and cost." },
  { id: "building-consumption-cost", title: "Consumption and Cost by Building", category: "property", priority: "High", period: "range", formats: ["CSV", "PDF"], description: "Aggregate Real Property consumption and cost by building.", fields: "Billing period, facility, utility, unit, allocated consumption and cost." },
  { id: "customer-consumption-cost", title: "RCBL Customer Cost and Consumption", category: "customers", priority: "High", period: "range", formats: ["CSV", "PDF"], description: "Report monthly consumption and cost for all commodities by billing customer.", fields: "Fiscal year, billing month, billing customer, utility, consumption and cost." },
  { id: "meter-background", title: "Meter Background Data", category: "utility", priority: "Medium", period: "none", formats: ["CSV"], description: "Export the current meter inventory and its reference data.", fields: "Meter identifiers, utility types, facility assignments and other meter background fields." },
  { id: "meter-usage", title: "All Meter Usage Trend", category: "utility", priority: "High", period: "trend", formats: ["CSV", "PDF"], commodity: true, description: "Compare monthly consumption across meters for a selected utility.", fields: "Facility, meter ID, usable status, monthly consumption, correction indicators and variances." },
  { id: "meter-graph", title: "Meter Usage Line Graph", category: "utility", priority: "Low", period: "trend", formats: ["PDF"], commodity: true, comparison: "meters", extendedTrend: true, description: "Compare selected meters over time and identify corrected readings.", fields: "Multi-meter line chart, monthly values and correction-rule descriptions." },
  { id: "allocation-detail", title: "Consumption Allocation Detail", category: "property", priority: "Low", period: "range", formats: ["CSV", "PDF"], description: "Explain how usage is allocated to facilities and customers.", fields: "Utility, facility, utility group, customer, category code, OAC, square footage, intensity, projected usage, metering and allocation detail." },
  { id: "invoice-consumption-trend", title: "Commodity Invoice Trend — Consumption", category: "invoices", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, extendedTrend: true, description: "Compare total invoiced utility consumption across billing periods.", fields: "Utility, billing period, measurement unit and invoiced consumption." },
  { id: "invoice-consumption-graph", title: "Commodity Invoice Trend Graph — Consumption", category: "invoices", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, extendedTrend: true, description: "Visualize changes in invoiced utility consumption.", fields: "Consumption trend chart and underlying monthly invoice totals." },
  { id: "invoice-account-consumption", title: "Invoice Account Trend — Consumption", category: "invoices", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, extendedTrend: true, description: "Compare consumption by individual utility invoice account.", fields: "Invoice account, utility, billing period, measurement unit and consumption." },
  { id: "invoice-cost-trend", title: "Commodity Invoice Trend — Cost", category: "invoices", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, extendedTrend: true, description: "Compare total invoiced utility costs across billing periods.", fields: "Utility, billing period and invoice cost." },
  { id: "invoice-cost-graph", title: "Commodity Invoice Trend Graph — Cost", category: "invoices", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, extendedTrend: true, description: "Visualize changes in total commodity invoice costs.", fields: "Cost trend chart and underlying monthly invoice totals." },
  { id: "invoice-account-cost", title: "Invoice Account Trend — Cost", category: "invoices", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, extendedTrend: true, description: "Compare costs by individual utility invoice account.", fields: "Invoice account, utility, billing period and cost." },
  { id: "qc-rcbl", title: "QC RCBL", category: "customers", priority: "Medium", period: "month", formats: ["PDF"], description: "Review customer billing, usage trends and Real Property allocation details for quality control.", fields: "Customer billing summary, utility charts, facility and RP details, including square footage." },
  { id: "catcode-rollup", title: "Facility Category Code (CATCODE) Rollup", category: "property", priority: "Low", period: "trend", formats: ["CSV", "PDF"], commodity: true, description: "Compare consumption and cost for facilities with similar category codes.", fields: "Category code, utility, billing period, consumption and cost." },
  { id: "pumped-water", title: "Pumped Water Trend", category: "utility", priority: "Low", period: "trend", formats: ["CSV", "PDF"], description: "Review pumped-water consumption trends within WWYK.", fields: "Billing periods and pumped-water consumption." },
  { id: "metered-nonmetered", title: "Metered vs Non-Metered Buildings", category: "property", priority: "Low", period: "month", formats: ["CSV", "PDF"], commodity: true, description: "Identify facility metering coverage and associated square footage.", fields: "Facility, utility, metering status and square footage." },
  { id: "csag-afers", title: "CSAG AFERS", category: "utility", priority: "Highest", period: "range", formats: ["CSV"], scope: "CSAG", description: "AFERS energy and cost reporting restricted to CSAG customers.", fields: "AFERS financial and consumption fields, filtered to the configured CSAG customer group." },
  { id: "csag-building-usage", title: "CSAG All Building Usage Trend", category: "property", priority: "Highest", period: "trend", formats: ["CSV", "PDF"], commodity: true, scope: "CSAG", description: "Compare monthly utility consumption for buildings allocated to CSAG customers.", fields: "Facility, monthly consumption, metering indicators and variances for the configured CSAG customer group." },
  { id: "cost-recovery", title: "Cost Recovery Analysis", category: "customers", priority: "High", period: "range", formats: ["CSV", "PDF"], description: "Compare saved invoice costs, customer charges, CE-absorbed costs and recovery by utility group.", fields: "Saved billing period, utility group and system, invoice cost, customer charge, CE-absorbed cost, calculated cost, recovery percentage and coverage status." },
  { id: "utility-anomaly", title: "Utility Anomaly Detection", category: "utility", priority: "High", period: "month", commodity: true, formats: ["CSV", "PDF"], description: "Identify unusual meter or building consumption against the preceding three months.", fields: "Meter or building, facility, utility, current usable consumption, three-month baseline, percentage change and spike/drop flag." },
  { id: "meter-health", title: "Meter Health Report", category: "utility", priority: "High", period: "trend", commodity: true, formats: ["CSV", "PDF"], description: "Review missing, excluded, corrected and repeated zero-usage readings by meter.", fields: "Meter ID, facility, registry presence, usable months, missing months, excluded readings, corrections, zero-usage streak and review status." },
  { id: "energy-intensity", title: "Energy Usage Intensity (EUI)", category: "property", priority: "High", period: "month", formats: ["CSV", "PDF"], description: "Compare allocated electric and natural gas energy per square foot of represented building area.", fields: "Facility, electricity (kWh), natural gas (MMBtu), allocated energy (kBtu), unique represented RP square footage, monthly site energy intensity and coverage status." },
  { id: "budget-forecast", title: "Utility Budget Forecast", category: "invoices", priority: "High", period: "trend", formats: ["CSV", "PDF"], description: "Estimate the next twelve months of utility invoice costs using the same calendar months in the prior year.", fields: "Forecast month, historical baseline month, recorded invoice cost, estimated cost, invoice record count and availability status." },
  { id: "utility-loss", title: "Utility Loss Analysis", category: "utility", priority: "High", period: "trend", commodity: true, formats: ["CSV", "PDF"], description: "Identify unexplained supply and allocation differences by utility group, without treating estimated usage as physical loss.", fields: "Month, group, utility, supply, meter usage, allocated and accounted consumption, accounting difference, allocation gap and reconciliation status." },
  { id: "billing-variance", title: "Billing Variance Analysis", category: "customers", priority: "High", period: "month", formats: ["CSV", "PDF"], description: "Compare active saved customer bill totals with the previous month and flag significant changes.", fields: "Customer, current and prior saved charges, dollar and percentage variance, saved billing status and review flag." },
  { id: "estimated-metered", title: "Estimated vs. Metered Consumption", category: "property", priority: "High", period: "month", commodity: true, formats: ["CSV", "PDF"], description: "Compare actual metered, estimated and derived allocated consumption by facility.", fields: "Facility, unit, allocated metered, non-metered and derived usage, total, metered share and coverage status." },
  { id: "cost-per-sqft", title: "Utility Cost per Square Foot", category: "property", priority: "High", period: "month", formats: ["CSV", "PDF"], description: "Compare saved calculated utility costs per square foot of matched Real Property area.", fields: "Facility, calculated cost, customer charge, represented RP area, monthly cost per square foot and matching status." },
  { id: "utility-rate-trend", title: "Utility Rate Trend", category: "invoices", priority: "High", period: "trend", commodity: true, extendedTrend: true, formats: ["CSV", "PDF"], description: "Track effective invoiced cost per standardized unit, including recorded service charges.", fields: "Month, utility, unit, invoiced cost, standardized consumption, effective rate, change and data status." },
  { id: "invoice-completeness", title: "Invoice Completeness", category: "invoices", priority: "High", period: "month", commodity: true, formats: ["CSV", "PDF"], description: "Flag historically recurring invoice accounts without a recorded invoice in the selected month.", fields: "Group, account, historical months observed, selected-month rows, most recent prior invoice month and review status." },
];

// Purpose is independent of category and authorization. Each report appears
// once in the library but may match several purpose filters.
const memberships: Record<string, readonly ReportGroup[]> = {
  afers:["official","quality"], "csag-afers":["official","quality","customer"],
  "building-usage":["decision","operations"], "building-graph":["decision","operations","customer"],
  "customer-cost-trend":["customer","decision","quality"], "rp-consumption-cost":["customer","decision","quality"],
  "building-consumption-cost":["customer","decision","operations"], "customer-consumption-cost":["customer","quality"],
  "meter-background":["operations"], "meter-usage":["operations","quality"], "meter-graph":["operations","quality"],
  "allocation-detail":["quality","operations"], "invoice-consumption-trend":["decision","operations","quality"],
  "invoice-consumption-graph":["decision","operations"], "invoice-account-consumption":["operations","quality"],
  "invoice-cost-trend":["decision","quality"], "invoice-cost-graph":["decision"], "invoice-account-cost":["decision","quality"],
  "qc-rcbl":["quality"], "catcode-rollup":["decision","operations"], "pumped-water":["operations","decision"],
  "metered-nonmetered":["operations","decision","quality"], "csag-building-usage":["customer","decision","operations"],
  "cost-recovery":["decision","quality"], "utility-anomaly":["operations","quality","decision"], "meter-health":["operations","quality"],
  "energy-intensity":["decision","operations"], "budget-forecast":["decision"],
  "utility-loss":["operations","decision","quality"], "billing-variance":["quality","customer","decision"],
  "estimated-metered":["operations","decision","quality"], "cost-per-sqft":["decision","customer"],
  "utility-rate-trend":["decision","quality"], "invoice-completeness":["quality","operations"],
};
export function groupsForReport(id: string): readonly ReportGroup[] {
  return memberships[id] ?? [];
}

export const priorities: readonly Priority[] = ["Highest", "High", "Medium", "Low"];

export function previousBillingMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "numeric" }).formatToParts(now);
  const year = Number(parts.find(part => part.type === "year")?.value);
  const month = Number(parts.find(part => part.type === "month")?.value);
  return `${month === 1 ? year - 1 : year}-${String(month === 1 ? 12 : month - 1).padStart(2, "0")}`;
}

export function billingMonthOffset(period: string, offset: number): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return "";
  const [year, month] = period.split("-").map(Number);
  const index = year * 12 + month - 1 + offset;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12 + 12) % 12 + 1).padStart(2, "0")}`;
}

export function periodCount(start: string, end: string): number | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(start) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(end) || start > end) return null;
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em] = end.split("-").map(Number);
  return (ey - sy) * 12 + em - sm + 1;
}

export function fiscalYearForPeriod(period: string): number | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return null;
  const [year, month] = period.split("-").map(Number);
  return year + Number(month >= 10);
}

export function filterReports(category: Category | "all", priority: Priority | "all", search: string, group: ReportGroup | "all" = "all") {
  const query = search.trim().toLowerCase();
  return reports.filter(report => (category === "all" || category === report.category) &&
    (priority === "all" || priority === report.priority) &&
    (group === "all" || groupsForReport(report.id).includes(group)) &&
    `${report.title} ${report.description}`.toLowerCase().includes(query));
}

