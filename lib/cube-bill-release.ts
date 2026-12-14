import "server-only";

import { GetCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@/lib/dynamo";
import { listRbac, readRbac } from "@/lib/cube-rbac";

export const SAVED_BILL_TABLE = process.env.CUBE_RCBL_SHORT_TABLE_NAME || "p72-CUBE-RCBL-SHORT";
export const releaseKey = (period: number) => ({ PK: "BILL-RELEASE", SK: String(period) });
export const currentBillKey = (period: number) => ({ RCBLShortID: `${period}#BILL#CURRENT` });

export type ReleasedBill = { period: number; versionId: string; versionNumber: number; releasedAt: string };
export type SavedBillRow = Record<string, unknown>;

export async function billReleaseStatus(period: number) {
  const [current, released] = await Promise.all([
    ddb.send(new GetCommand({ TableName: SAVED_BILL_TABLE, Key: currentBillKey(period), ConsistentRead: true })),
    readRbac<ReleasedBill>(releaseKey(period)),
  ]);
  const id = current.Item?.CurrentVersionId;
  const number = current.Item?.CurrentVersionNumber;
  return {
    current: typeof id === "string" && typeof number === "number" ? { versionId: id, versionNumber: number } : null,
    released,
  };
}

export async function customerBillRows(customerIds: string[], detail?: ReleasedBill) {
  const rows: SavedBillRow[] = [];
  // IDs are deduplicated and limited to 50 at assignment time.
  if (!customerIds.length) return rows;
  const names = customerIds.map((_, i) => `:customer${i}`);
  const values: Record<string, unknown> = Object.fromEntries(names.map((name, i) => [name, customerIds[i]]));
  let filter = `CustomerID IN (${names.join(",")}) AND RecordType = :bill`;
  values[":bill"] = "CUSTOMER_BILL";
  if (detail) {
    filter = `CustomerID IN (${names.join(",")}) AND (RecordType = :bill OR RecordType = :line) AND billing_period_id = :period AND VersionId = :version`;
    Object.assign(values, { ":line": "BILLING_LINE", ":period": detail.period, ":version": detail.versionId });
  }
  let cursor: Record<string, unknown> | undefined;
  do {
    const page = await ddb.send(new ScanCommand({
      TableName: SAVED_BILL_TABLE, FilterExpression: filter, ExpressionAttributeValues: values,
      ExclusiveStartKey: cursor, ConsistentRead: true,
    }));
    rows.push(...(page.Items ?? []));
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  return rows;
}


export async function customerReleasedBills(customerIds: string[]) {
  const [releases, rows] = await Promise.all([
    listRbac<ReleasedBill>("BILL-RELEASE"), customerBillRows(customerIds),
  ]);
  const released = new Map(releases.map(release => [release.period, release.versionId]));
  return rows.filter(row => typeof row.VersionId === "string" &&
    customerIds.includes(String(row.CustomerID)) &&
    released.get(Number(row.billing_period_id)) === row.VersionId)
    .map(row => ({
      period: Number(row.billing_period_id), account: String(row.CustomerID), name: String(row.CustomerName ?? row.CustomerID),
      label: String(row.BillingMonth ?? "") + " FY " + String(row.FY ?? ""),
      amount: typeof row.TotalAmount === "number" ? row.TotalAmount : null,
    })).sort((a, b) => b.period - a.period || a.name.localeCompare(b.name));
}

export function latestBillsByAccount<T extends { account: string }>(bills: T[]) {
  const seen = new Set<string>();
  return bills.filter(bill => {
    if (seen.has(bill.account)) return false;
    seen.add(bill.account);
    return true;
  });
}
