import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { pathToFileURL } from "node:url";
import { createLocalDynamoClient } from "../lib/dynamodb-local.mjs";
import { publishManifest } from "../lib/rcbl-manifest.mjs";
import { loadLocalDynamoEndpoint } from "./local-dynamodb-config.mjs";

const table = "p72-CUBE-RCBL-SHORT";

// Run with billing writers paused. Preserve the scan order used by the old
// response. Each immutable header is a checkpoint, not a pointer activation.
export async function backfill(ddb, apply = false) {
  const groups = new Map(), active = new Set();
  let cursor;
  do {
    const result = await ddb.send(new ScanCommand({
      TableName: table, ConsistentRead: true, ExclusiveStartKey: cursor,
    }));
    for (const row of result.Items ?? []) {
      const period = row.billing_period_id;
      if (row.RecordType === "BILL_VERSION_POINTER") {
        active.add(JSON.stringify([period, row.CurrentVersionId]));
        continue;
      }
      if (!["BILL_METADATA", "CUSTOMER_BILL", "BILLING_LINE"].includes(row.RecordType)) continue;
      const id = JSON.stringify([period, row.VersionId || null]);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  for (const key of active) if (!groups.has(key)) throw new Error("Pointer has no source rows");
  let created = 0, verified = 0, records = 0;
  for (const [id, rows] of groups) {
    const [period, version] = JSON.parse(id);
    records += rows.length;
    if (apply) {
      if (await publishManifest(ddb, table, period, version, rows)) created++;
      verified++;
    }
    console.log("BP", period, version ? "versioned" : "legacy", rows.length, apply ? "verified" : "planned");
  }
  return { groups: groups.size, records, created, verified };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const endpoint = loadLocalDynamoEndpoint();
  if (endpoint !== "http://127.0.0.1:8000") throw new Error("Run on the database host with loopback selected.");
  const client = createLocalDynamoClient(endpoint);
  try {
    console.log(await backfill(DynamoDBDocumentClient.from(client), process.argv.includes("--apply")));
  } catch (error) {
    console.error("Manifest backfill stopped. Check source completeness and provisioning before retrying.", error.name);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
}
