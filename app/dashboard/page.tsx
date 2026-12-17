import AdministrationSidebarLink from "@/components/administration-sidebar-link";
import DevUserMenu from "@/dev-only/auth/user-menu";
import Link from "next/link";

import { redirect } from "next/navigation";

import { unstable_cache } from "next/cache";

import {

  QueryCommand,

  ScanCommand,

  type QueryCommandInput,

  type ScanCommandInput,

} from "@aws-sdk/lib-dynamodb";

import {

  BarChart3,

  CalendarDays,

  ChevronDown,

  Database,

  FileText,

  Home,

  ShieldCheck,

  Table2,

} from "lucide-react";

// ============================================================

// AUTHENTICATION (selected centrally through AUTH_MODE)

// Keep disabled for local development. Enable only when deploying with Auth.js.

// ============================================================

import { signOut } from "@/lib/auth";
import { getAppSession } from "@/lib/app-session";
import { isLocalAuth } from "@/lib/auth-mode";

import { ddb } from "@/lib/dynamo";

import { usesPeriodSnapshot } from "@/lib/real-property-effective-core";
import {
  getRealPropertyPeriodState,
  logicalMonthlyRpId,
} from "@/lib/real-property-snapshot";

import { selectSnapshotRecords } from "@/lib/real-property-snapshot-core";

import { DashboardClient, type DashboardData } from "./dashboard-client";

import "./dashboard.css";

export const dynamic = "force-dynamic";

// ============================================================

// TABLES

// ============================================================

const METER_READINGS_TABLE = "p72-CUBE-METER-READINGS";

const METERS_TABLE = "p72-CUBE-METERS";

const INVOICES_TABLE = "p72-CUBE-INVOICES";

const ESTIMATES_TABLE = "p72-CUBE-ESTIMATES";

const RP_MONTHLY_TABLE = "p72-CUBE-RP-MONTHLY";

const RP_LEGACY_TABLE = "p72-CUBE-RP-LEGACY";

// ============================================================

// INDEXES

// ============================================================

const FY_INDEX = "fy-index";

const BILLING_PERIOD_INDEX = "billing-period-index";

// ============================================================

// MONTHS

// ============================================================

const MONTHS = [

  "January",

  "February",

  "March",

  "April",

  "May",

  "June",

  "July",

  "August",

  "September",

  "October",

  "November",

  "December",

];

const UTILITY_NAMES: Record<string, string> = {

  EL: "Electric",

  NG: "Natural Gas",

  PW: "Purchase/Produced Water",

  SS: "Sewer",

};

const NATURAL_GAS_MMBTU_PER_CF = 0.001031;

function normalizeInvoiceConsumption(

  utility: string,

  consumption: number,

  unitValue: unknown,

): number {

  const unit = text(unitValue).toUpperCase().replace(/\s+/g, "");

  if (utility === "EL") {

    if (unit === "MWH") return consumption * 1000;

    return consumption;

  }

  if (utility === "NG") {

    if (unit === "CF") return consumption * NATURAL_GAS_MMBTU_PER_CF;

    if (unit === "MCF") return consumption * 1000 * NATURAL_GAS_MMBTU_PER_CF;

    if (unit === "THERM" || unit === "THERMS") return consumption * 0.1;

    return consumption;

  }

  if (utility === "PW" || utility === "SS") {

    if (unit === "GAL" || unit === "GALLON" || unit === "GALLONS") {

      return consumption / 1000;

    }

    return consumption;

  }

  return consumption;

}

// ============================================================

// NAVIGATION

// ============================================================

const navItems = [

  { label: "Dashboard", icon: Home, href: "/dashboard", active: true },

  { label: "Background Data", icon: Database, href: "/backgrounddata" },

  { label: "Billing", icon: FileText, href: "/billing" },

  { label: "Data Validation", icon: ShieldCheck, href: "/data-validation" },

  { label: "Monthly Data", icon: CalendarDays, href: "/monthly-data" },

  { label: "Yearly Data", icon: Table2, href: "/yearly-data" },

  { label: "Report & Analysis", icon: BarChart3, href: "/reports" },

];

// ============================================================

// BASIC HELPERS

// ============================================================

type Item = Record<string, unknown>;

function text(value: unknown): string {

  return value === undefined || value === null ? "" : String(value).trim();

}

function numberValue(value: unknown): number {

  const parsed = Number(text(value).replace(/[$,]/g, ""));

  return Number.isFinite(parsed) ? parsed : 0;

}

// Use the local billing calendar even when the server runs in UTC.
function getCalendarMonth(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  return {
    year: Number(parts.find((part) => part.type === "year")?.value),
    month: Number(parts.find((part) => part.type === "month")?.value),
  };
}

function fiscalYearForMonth(calendarYear: string, month: string): string {
  return String(Number(calendarYear) + (MONTHS.indexOf(month) >= 9 ? 1 : 0));
}

function getDashboardPeriod(requestedYear: string, requestedMonth: string, now = new Date(), legacyFY = "") {
  const { year, month } = getCalendarMonth(now);
  const previousMonth = month === 1 ? 12 : month - 1;
  const previousYear = month === 1 ? year - 1 : year;
  const hasRequestedMonth = MONTHS.includes(requestedMonth);
  const selectedMonth = hasRequestedMonth ? requestedMonth : MONTHS[previousMonth - 1];
  // Honor existing fiscal-year bookmarks while new links use calendar year.
  const selectedYear = /^\d{4}$/.test(requestedYear)
    ? requestedYear
    : /^\d{4}$/.test(legacyFY)
      ? String(Number(legacyFY) - (MONTHS.indexOf(selectedMonth) >= 9 ? 1 : 0))
      : String(hasRequestedMonth ? year : previousYear);

  return { selectedYear, selectedMonth };
}

function getCalendarYears(selectedYear: string): string[] {
  const { year } = getCalendarMonth(new Date());
  const requestedYear = Number(selectedYear);
  const highestYear = Math.max(year, Number.isFinite(requestedYear) ? requestedYear : year);
  return Array.from({ length: 12 }, (_, index) => String(highestYear - index));
}

function variancePercent(

  actual: number,

  comparison: number,

): number | null {

  if (comparison === 0) {

    return null;

  }

  return ((actual - comparison) / comparison) * 100;

}

function isEnabledFlag(value: unknown): boolean {

  const normalized = text(value).toUpperCase();

  return ["1", "Y", "YES", "TRUE", "X"].includes(normalized);

}

function getReadingConsumption(item: Item): number {

  const adjusted = text(item.adjusted_consumption);

  return adjusted !== ""

    ? numberValue(adjusted)

    : numberValue(item.consumption);

}

// ============================================================

// FULL TABLE SCAN

// Used only for relatively small reference/master tables.

// ============================================================

async function scanAll(tableName: string, projectionExpression?: string): Promise<Item[]> {
  const items: Item[] = [];
  let exclusiveStartKey: ScanCommandInput["ExclusiveStartKey"] | undefined;
  do {
    const result = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        ProjectionExpression: projectionExpression,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...((result.Items ?? []) as Item[]));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}
// ============================================================
// QUERY BY FY
// Meter readings and invoices already use fy-index.
// ============================================================
async function queryByFY(
  tableName: string,
  fy: string,
  projectionExpression: string,
): Promise<Item[]> {
  const items: Item[] = [];
  let exclusiveStartKey: QueryCommandInput["ExclusiveStartKey"] | undefined;
  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: FY_INDEX,
        KeyConditionExpression: "#fy = :fy",
        ExpressionAttributeNames: {
          "#fy": "fy",
        },
        ExpressionAttributeValues: {
          ":fy": Number(fy),
        },
        ProjectionExpression: projectionExpression,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...((result.Items ?? []) as Item[]));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

// Project only the fields required by the dashboard. Versioned writes use
// a canonical DataVersion; unversioned rows retain the original trim semantics.
function projection(fields: string[]) {
  const names = Object.fromEntries(fields.map((field, index) => [`#p${index}`, field]));
  return {
    ProjectionExpression: Object.keys(names).join(", "),
    ExpressionAttributeNames: names,
  };
}

async function queryByBillingPeriod(
  tableName: string,
  billingPeriodId: number,
  version: string | null,
  fields: string[],
): Promise<Item[]> {
  const items: Item[] = [];
  const projected = projection(fields);
  let exclusiveStartKey: QueryCommandInput["ExclusiveStartKey"];
  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: BILLING_PERIOD_INDEX,
        KeyConditionExpression: "#bp = :bp",
        ...projected,
        ExpressionAttributeNames: {
          ...projected.ExpressionAttributeNames,
          "#bp": "billing_period_id",
          ...(version !== null ? { "#version": "DataVersion" } : {}),
        },
        ExpressionAttributeValues: {
          ":bp": billingPeriodId,
          ...(version !== null ? { ":version": version } : {}),
        },
        ...(version !== null ? { FilterExpression: "#version = :version" } : {}),
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...((result.Items ?? []) as Item[]));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return selectSnapshotRecords(items, version === null ? null : { ActiveDataVersion: version });
}

const DASHBOARD_CACHE_SECONDS = 30;
const SNAPSHOT_CACHE_SECONDS = 300;

const loadMeters = () =>
  scanAll(
    METERS_TABLE,
    ["meterid", "utility_type_cd", "ZeroReadingStreak", "zerostreak", "ZeroStreak"].join(", "),
  );
const loadReadingsByFY = (fy: string) =>
  queryByFY(
    METER_READINGS_TABLE,
    fy,
    [
      "meterid",
      "fy",
      "billing_month_nm",
      "billing_period_id",
      "consumption",
      "adjusted_consumption",
      "used_in_calculation",
    ].join(", "),
  );
const loadInvoicesByFY = (fy: string) =>
  queryByFY(
    INVOICES_TABLE,
    fy,
    [
      "fy",
      "billing_month_nm",
      "billing_period_id",
      "utility_type_cd",
      "consumption",
      "consumption_um",
      "charge",
    ].join(", "),
  );

type WorkingPeriod = {
  billingPeriodId: number | null;
  metered: number;
  invoiced: number;
  estimated: number;
  invoiceCharges: number;
  readingCount: number;
  invoiceCount: number;
  meterByUtility: Map<string, number>;
  invoiceByUtility: Map<string, number>;
  estimateByUtility: Map<string, number>;
  invoiceChargeByUtility: Map<string, number>;
};

function ensurePeriod(workingPeriods: Map<string, WorkingPeriod>, month: string): WorkingPeriod {
  const existing = workingPeriods.get(month);
  if (existing) {
    return existing;
  }
  const created: WorkingPeriod = {
    billingPeriodId: null,
    metered: 0,
    invoiced: 0,
    estimated: 0,
    invoiceCharges: 0,
    readingCount: 0,
    invoiceCount: 0,
    meterByUtility: new Map(),
    invoiceByUtility: new Map(),
    estimateByUtility: new Map(),
    invoiceChargeByUtility: new Map(),
  };
  workingPeriods.set(month, created);
  return created;
}

const loadFYCoreCached = unstable_cache(
  async (fy: string) => {
    const [meterItems, readingItems, invoiceItems] = await Promise.all([
      loadMeters(),
      loadReadingsByFY(fy),
      loadInvoicesByFY(fy),
    ]);
    const meterUtility = new Map<string, string>();
    for (const item of meterItems) {
      const meterId = text(item.meterid);
      if (!meterId) {
        continue;
      }
      meterUtility.set(meterId, text(item.utility_type_cd).toUpperCase() || "UNKNOWN");
    }
    // ----------------------------------------------------------
    // Build billing period map from readings + invoices
    // ----------------------------------------------------------
    const workingPeriods = new Map<string, WorkingPeriod>();
    for (const item of readingItems) {
      const month = text(item.billing_month_nm);
      if (!month) {
        continue;
      }
      const period = ensurePeriod(workingPeriods, month);
      const billingPeriodId = numberValue(item.billing_period_id);
      // Keep billing-period discovery independent of whether
      // this particular reading is used in calculations.
      if (billingPeriodId > 0 && period.billingPeriodId === null) {
        period.billingPeriodId = billingPeriodId;
      }
      // Only approved/used readings contribute to dashboard totals.
      if (numberValue(item.used_in_calculation) !== 1) {
        continue;
      }
      const meterId = text(item.meterid);
      const utility = meterUtility.get(meterId) ?? "UNKNOWN";
      const rawConsumption = getReadingConsumption(item);
      // NG meter consumption is stored in CF.
      // Convert raw or adjusted NG consumption to MMBtu before totals.
      const consumption =
        utility === "NG" ? rawConsumption * NATURAL_GAS_MMBTU_PER_CF : rawConsumption;
      period.metered += consumption;
      period.readingCount += 1;
      period.meterByUtility.set(utility, (period.meterByUtility.get(utility) ?? 0) + consumption);
    }
    for (const item of invoiceItems) {
      const month = text(item.billing_month_nm);
      if (!month) {
        continue;
      }
      const period = ensurePeriod(workingPeriods, month);
      const billingPeriodId = numberValue(item.billing_period_id);
      if (billingPeriodId > 0 && period.billingPeriodId === null) {
        period.billingPeriodId = billingPeriodId;
      }
      const rawConsumption = numberValue(item.consumption);
      const charge = numberValue(item.charge);
      const utility = text(item.utility_type_cd).toUpperCase() || "UNKNOWN";
      // Canonical dashboard units:
      // EL = KWH, NG = MMBtu, PW/SS = KGAL.
      const consumption = normalizeInvoiceConsumption(utility, rawConsumption, item.consumption_um);
      period.invoiced += consumption;
      period.invoiceCharges += charge;
      period.invoiceCount += 1;
      period.invoiceByUtility.set(
        utility,
        (period.invoiceByUtility.get(utility) ?? 0) + consumption,
      );
      period.invoiceChargeByUtility.set(
        utility,
        (period.invoiceChargeByUtility.get(utility) ?? 0) + charge,
      );
    }
    const zeroReadingMeters = meterItems.filter((item) => {
      const streak = numberValue(item.ZeroReadingStreak ?? item.zerostreak ?? item.ZeroStreak);
      return streak > 0;
    }).length;

    // Next's data cache is JSON based. Cache totals, not whole FY datasets.
    return {
      zeroReadingMeters,
      periods: Array.from(workingPeriods, ([month, period]) => ({
        month,
        ...period,
        meterByUtility: Array.from(period.meterByUtility),
        invoiceByUtility: Array.from(period.invoiceByUtility),
        estimateByUtility: Array.from(period.estimateByUtility),
        invoiceChargeByUtility: Array.from(period.invoiceChargeByUtility),
      })),
    };
  },
  ["cube-dashboard-fy-totals-v2"],
  { revalidate: DASHBOARD_CACHE_SECONDS },
);

const ESTIMATE_FIELDS = [
  "DataVersion",
  "EstimatedUsage",
  "UtilityType",
  "FY",
  "fy",
  "IntensityFY",
  "SourceMonthlyRPID",
  "MonthlyRPID",
  "SourceLegacyRPID",
  "LegacyRPID",
];
const RP_FIELDS = [
  "DataVersion",
  "FY",
  "fy",
  "LogicalMonthlyRPID",
  "MonthlyRPID",
  "LegacyRPID",
  "CustomerID",
  "FacilityID",
  "CategoryCode",
  "EL",
  "ELUsage",
  "NG",
  "NGUsage",
  "PW",
  "PWUsage",
  "SS",
  "SSUsage",
];

function intensityKey(source: string, utility: string) {
  return JSON.stringify([source, utility]);
}

function summarizeEstimates(items: Item[]) {
  let total = 0;
  let priorFYIntensityFallbacks = 0;
  const byUtility = new Map<string, number>();
  const intensityKeys = new Set<string>();
  for (const item of items) {
    const usage = numberValue(item.EstimatedUsage);
    const utility = text(item.UtilityType).toUpperCase();
    total += usage;
    const bucket = utility || "UNKNOWN";
    byUtility.set(bucket, (byUtility.get(bucket) ?? 0) + usage);
    const estimateFY = numberValue(item.FY ?? item.fy);
    const intensityFY = numberValue(item.IntensityFY);
    if (intensityFY > 0 && estimateFY > 0 && intensityFY < estimateFY) {
      priorFYIntensityFallbacks += 1;
    }
    const source =
      text(item.SourceMonthlyRPID) ||
      text(item.MonthlyRPID) ||
      text(item.SourceLegacyRPID) ||
      text(item.LegacyRPID);
    if (source) intensityKeys.add(intensityKey(source, utility));
  }
  return {
    count: items.length,
    total,
    byUtility: Array.from(byUtility),
    priorFYIntensityFallbacks,
    intensityKeys: Array.from(intensityKeys),
  };
}

function summarizeRP(items: Item[], monthly: boolean) {
  let customerMapped = 0;
  let facilityMapped = 0;
  let categoryMapped = 0;
  let missingCategoryMappings = 0;
  const expectedIntensityKeys: string[] = [];
  for (const item of items) {
    if (text(item.CustomerID)) customerMapped++;
    if (text(item.FacilityID)) facilityMapped++;
    if (text(item.CategoryCode)) categoryMapped++;
    const utilities = [
      ["EL", item.EL ?? item.ELUsage],
      ["NG", item.NG ?? item.NGUsage],
      ["PW", item.PW ?? item.PWUsage],
      ["SS", item.SS ?? item.SSUsage],
    ] as const;
    const enabled = utilities.filter(([, flag]) => isEnabledFlag(flag));
    if (enabled.length && !text(item.CategoryCode)) missingCategoryMappings++;
    const source =
      (monthly ? logicalMonthlyRpId(item) : text(item.MonthlyRPID)) || text(item.LegacyRPID);
    if (source) {
      for (const [utility] of enabled) expectedIntensityKeys.push(intensityKey(source, utility));
    }
  }
  return {
    count: items.length,
    customerMapped,
    facilityMapped,
    categoryMapped,
    missingCategoryMappings,
    expectedIntensityKeys,
  };
}

type EstimateSummary = ReturnType<typeof summarizeEstimates>;
type RPSummary = ReturnType<typeof summarizeRP>;

// GSI reads are eventually consistent. Don't retain a partially visible
// active generation in the cache; return the current result and retry later.
class IncompleteSnapshot<T> extends Error {
  constructor(readonly summary: T) {
    super("Dashboard snapshot not fully visible yet");
  }
}

function snapshotSummaryCache<T extends { count: number }>(
  name: string,
  read: (id: number, version: string | null) => Promise<T>,
) {
  const unversioned = unstable_cache(
    async (id: number) => read(id, null),
    [name, "unversioned-v2"],
    { revalidate: DASHBOARD_CACHE_SECONDS },
  );
  const versioned = unstable_cache(
    async (id: number, version: string, expectedCount: number) => {
      const summary = await read(id, version);
      if (summary.count !== expectedCount) throw new IncompleteSnapshot(summary);
      return summary;
    },
    [name, "versioned-v2"],
    { revalidate: SNAPSHOT_CACHE_SECONDS },
  );
  return async (id: number, version: string | null, expectedCount?: number): Promise<T> => {
    if (version === null) return unversioned(id);
    if (
      typeof expectedCount !== "number" ||
      !Number.isInteger(expectedCount) ||
      expectedCount < 0
    ) {
      return read(id, version);
    }
    try {
      return await versioned(id, version, expectedCount);
    } catch (error) {
      if (error instanceof IncompleteSnapshot) return error.summary as T;
      throw error;
    }
  };
}

const loadEstimateSummary = snapshotSummaryCache<EstimateSummary>(
  "cube-dashboard-estimate-summary",
  async (id, version) =>
    summarizeEstimates(await queryByBillingPeriod(ESTIMATES_TABLE, id, version, ESTIMATE_FIELDS)),
);

const loadMonthlyRPSummary = snapshotSummaryCache<RPSummary>(
  "cube-dashboard-monthly-rp-summary",
  async (id, version) =>
    summarizeRP(await queryByBillingPeriod(RP_MONTHLY_TABLE, id, version, RP_FIELDS), true),
);

const loadLegacyRPSummary = unstable_cache(
  async (fy: number) => {
    const fields = projection(RP_FIELDS);
    const items: Item[] = [];
    let exclusiveStartKey: ScanCommandInput["ExclusiveStartKey"];
    do {
      const result = await ddb.send(
        new ScanCommand({
          TableName: RP_LEGACY_TABLE,
          ...fields,
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );
      items.push(
        ...((result.Items ?? []) as Item[]).filter(
          (item) => numberValue(item.FY ?? item.fy) === fy,
        ),
      );
      exclusiveStartKey = result.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return summarizeRP(items, false);
  },
  ["cube-dashboard-legacy-rp-summary-v2"],
  { revalidate: DASHBOARD_CACHE_SECONDS },
);

async function loadDashboardData(
  selectedYear: string,
  selectedMonth: string,
): Promise<DashboardData> {
  const selectedFY = fiscalYearForMonth(selectedYear, selectedMonth);
  // A calendar year spans two stored fiscal years. Reuse the existing FY
  // caches and include only Jan–Sep from the first, Oct–Dec from the second.
  const [firstCore, secondCore] = await Promise.all([
    loadFYCoreCached(selectedYear),
    loadFYCoreCached(String(Number(selectedYear) + 1)),
  ]);
  const zeroReadingMeters = (selectedFY === selectedYear ? firstCore : secondCore).zeroReadingMeters;
  const calendarPeriods = [
    ...firstCore.periods.filter(({ month }) => MONTHS.slice(0, 9).includes(month)),
    ...secondCore.periods.filter(({ month }) => MONTHS.slice(9).includes(month)),
  ];
  const workingPeriods = new Map<string, WorkingPeriod>(
    calendarPeriods.map(({ month, ...period }) => [
      month,
      {
        ...period,
        meterByUtility: new Map(period.meterByUtility),
        invoiceByUtility: new Map(period.invoiceByUtility),
        estimateByUtility: new Map(period.estimateByUtility),
        invoiceChargeByUtility: new Map(period.invoiceChargeByUtility),
      },
    ]),
  );
  const monthByBillingPeriod = new Map<number, string>();
  workingPeriods.forEach((period, month) => {
    const id = period.billingPeriodId;
    if (id !== null && Number.isInteger(id) && id > 0) monthByBillingPeriod.set(id, month);
  });
  const selectedPeriod = ensurePeriod(workingPeriods, selectedMonth);
  const selectedBillingPeriodId = selectedPeriod.billingPeriodId;
  // Read each authoritative pointer once, on every request. Reuse it across
  // estimates and RP, so a newly activated snapshot never uses old cache data.
  const states = new Map(
    await Promise.all(
      Array.from(
        monthByBillingPeriod.keys(),
        async (id) => [id, await getRealPropertyPeriodState(id)] as const,
      ),
    ),
  );
  const selectedRpState =
    selectedBillingPeriodId === null ? null : (states.get(selectedBillingPeriodId) ?? null);
  const [estimateGroups, rp] = await Promise.all([
    Promise.all(
      Array.from(monthByBillingPeriod, async ([id, month]) => {
        const state = states.get(id);
        const summary = await loadEstimateSummary(
          id,
          state?.ActiveDataVersion ?? null,
          state?.ActiveEstimateCount,
        );
        const period = ensurePeriod(workingPeriods, month);
        period.estimated = summary.total;
        period.estimateByUtility = new Map(summary.byUtility);
        return [id, summary] as const;
      }),
    ),
    selectedBillingPeriodId !== null &&
    usesPeriodSnapshot(selectedBillingPeriodId, selectedRpState !== null)
      ? loadMonthlyRPSummary(
          selectedBillingPeriodId,
          selectedRpState?.ActiveDataVersion ?? null,
          selectedRpState?.ActiveRecordCount,
        )
      : loadLegacyRPSummary(Number(selectedFY)),
  ]);
  const selectedEstimates =
    selectedBillingPeriodId === null
      ? undefined
      : new Map(estimateGroups).get(selectedBillingPeriodId);
  const estimateCount = selectedEstimates?.count ?? 0;
  const estimateKeys = new Set(selectedEstimates?.intensityKeys ?? []);
  const missingIntensityMappings = rp.expectedIntensityKeys.reduce(
    (count, key) => count + (estimateKeys.has(key) ? 0 : 1),
    0,
  );
  const {
    count: rpRecords,
    customerMapped,
    facilityMapped,
    categoryMapped,
    missingCategoryMappings,
  } = rp;
  const priorFYIntensityFallbacks = selectedEstimates?.priorFYIntensityFallbacks ?? 0;
  const realPropertyLoaded = rpRecords > 0;
  const estimatesGenerated = estimateCount > 0;
  const meterDataLoaded = selectedPeriod.readingCount > 0;
  const invoicesLoaded = selectedPeriod.invoiceCount > 0;
  const validationReviews = 0;

  // Calendar-year reconciliation trend
  // ----------------------------------------------------------
  const reconciliation = MONTHS.map((month) => {
    const period = workingPeriods.get(month);
    return {
      month,
      short: month.slice(0, 3),
      billingPeriodId: period?.billingPeriodId ?? null,
      metered: period?.metered ?? 0,
      invoiced: period?.invoiced ?? 0,
      estimated: period?.estimated ?? 0,
    };
  });
  // ----------------------------------------------------------
  // Utility reconciliation for selected month
  // ----------------------------------------------------------
  const utilities = ["EL", "NG", "PW", "SS"].map((utility) => {
    const metered = selectedPeriod.meterByUtility.get(utility) ?? 0;
    const invoiced = selectedPeriod.invoiceByUtility.get(utility) ?? 0;
    const estimated = selectedPeriod.estimateByUtility.get(utility) ?? 0;
    const invoiceCharges = selectedPeriod.invoiceChargeByUtility.get(utility) ?? 0;
    return {
      utility,
      name: UTILITY_NAMES[utility] ?? utility,
      metered,
      invoiced,
      estimated,
      invoiceCharges,
      meterInvoiceVariance: variancePercent(metered, invoiced),
      invoiceEstimateVariance: variancePercent(invoiced, estimated),
      meterEstimateVariance: variancePercent(metered, estimated),
    };
  });
  // ----------------------------------------------------------
  // Final dashboard contract
  // ----------------------------------------------------------
  return {
    selectedYear,
    selectedMonth,
    billingPeriodId: selectedBillingPeriodId,
    calendarYears: getCalendarYears(selectedYear),
    processing: {
      realPropertyLoaded,
      estimatesGenerated,
      meterDataLoaded,
      validationReviews,
      invoicesLoaded,
    },
    kpis: {
      meteredConsumption: selectedPeriod.metered,
      invoicedConsumption: selectedPeriod.invoiced,
      estimatedConsumption: selectedPeriod.estimated,
      invoiceCharges: selectedPeriod.invoiceCharges,
      validationReviews,
      zeroReadingMeters,
    },
    reconciliation,
    utilities,
    attention: {
      validationReviews,
      zeroReadingMeters,
      missingCategoryMappings,
      missingIntensityMappings,
    },
    realProperty: {
      records: rpRecords,
      estimates: estimateCount,
      customerMapped,
      facilityMapped,
      categoryMapped,
      currentFYIntensities: estimateCount - priorFYIntensityFallbacks,
      priorFYIntensityFallbacks,
    },
  };
}

// ============================================================

// PAGE PROPS

// ============================================================

type DashboardPageProps = {

  searchParams?: Promise<{

    year?: string;

    fy?: string;

    month?: string;

  }>;

};

// ============================================================

// PAGE

// ============================================================

export default async function Dashboard({

  searchParams,

}: DashboardPageProps) {

  // ==========================================================

  // AUTHENTICATION (selected centrally through AUTH_MODE)

  // Keep disabled for local development. Enable only when deploying with Auth.js.

  // ==========================================================

  const session = await getAppSession();

  

  if (!session?.user) {

    redirect("/");

  }

  // ==========================================================

  // LOCAL DEVELOPMENT SESSION (provided centrally when AUTH_MODE=local)

  // Before production: comment out this local session, uncomment auth import and guard above.

  // ==========================================================

  // Local development sessions are provided by lib/local-session.ts.

  const displayName =

    session.user.name?.trim() ||

    session.user.email?.trim() ||

    "CUBE User";

  const params = searchParams

    ? await searchParams

    : {};

  const requestedYear = text(params.year);

  const requestedMonth = text(params.month);

  const { selectedYear, selectedMonth } = getDashboardPeriod(requestedYear, requestedMonth, new Date(), text(params.fy));

  const dashboardData = await loadDashboardData(

    selectedYear,

    selectedMonth,

  );

  return (

    <div className="ce-app">

      <header className="ce-topbar">

        <div className="ce-topbar-left">

          <div className="ce-app-grid" aria-hidden="true">

            {Array.from({ length: 9 }).map((_, index) => (

              <span key={index} />

            ))}

          </div>

          <span className="ce-power-apps">

            Centralized Utility and Billing Environment

          </span>

        </div>

        <div className="ce-topbar-right">


          {isLocalAuth ? (
            <DevUserMenu name={displayName} previousLogin={session.devPreviousLogin} />
          ) : (
            <div className="ce-user">

              <div className="ce-avatar">

                {displayName

                  .split(" ")

                  .map((part) => part[0])

                  .join("")

                  .slice(0, 2)

                  .toUpperCase()}

              </div>

              <span className="ce-user-name">

                {displayName}

              </span>

              <ChevronDown size={17} />

            </div>
          )}

          {/*

          ======================================================

          PRODUCTION SIGN OUT

          ======================================================
          */}
          {!isLocalAuth && (
          <form

            action={async () => {

              "use server";

              await signOut({ redirectTo: "/" });

            }}

          >

            <button type="submit">

              Sign out

            </button>

          </form>
          )}

          

        </div>

      </header>

      <div className="ce-body">

        <aside className="ce-sidebar">

          <nav

            className="ce-nav"

            aria-label="Primary navigation"

          >

            {navItems.map((item) => {

              const Icon = item.icon;

              return (

                <Link

                  key={item.label}

                  href={item.href}

                  className={`ce-nav-item ${

                    item.active ? "ce-nav-active" : ""

                  }`}

                >

                  <Icon size={25} />

                  <span>{item.label}</span>

                </Link>

              );

            })}

          <AdministrationSidebarLink userId={session.user.id} />
          </nav>

        </aside>

        <main className="ce-main">

          <DashboardClient key={`${selectedYear}-${selectedMonth}`} data={dashboardData} />

        </main>

      </div>

    </div>

  );

}
