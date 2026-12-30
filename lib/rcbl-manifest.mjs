import { createHash } from "node:crypto";
import { BatchGetCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { setTimeout as delay } from "node:timers/promises";

const types = new Set(["BILL_METADATA", "CUSTOMER_BILL", "BILLING_LINE"]);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const headerKey = (period, version) => "v1#" + digest([period, version]);
const segmentKey = (id, index) => id + "#" + index;
const validCount = n => Number.isSafeInteger(n) && n > 0;

class InvalidManifest extends Error {}
function check(condition) {
  if (!condition) throw new InvalidManifest("Incomplete or inconsistent RCBL manifest");
}

// Attribute order can change between writes, scans and BatchGetItem.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  const result = Object.create(null);
  for (const k of Object.keys(value).sort()) result[k] = canonical(value[k]);
  return result;
}

function describe(period, version, rows) {
  check(validCount(period) && rows.length && (version === null || (typeof version === "string" && version.trim())));
  const keys = [], customers = [], metadata = [];
  const contents = createHash("sha256");
  for (const row of rows) {
    check(row.billing_period_id === period && (row.VersionId || null) === version &&
      types.has(row.RecordType) && typeof row.RCBLShortID === "string" && row.RCBLShortID.length);
    keys.push(row.RCBLShortID);
    contents.update(JSON.stringify(canonical(row))).update("\n");
    if (row.RecordType === "CUSTOMER_BILL") customers.push(row);
    if (row.RecordType === "BILL_METADATA") metadata.push(row);
  }
  check(new Set(keys).size === keys.length && customers.length);
  if (version !== null) {
    check(metadata.length === 1 && metadata[0].PreviewSummary?.customerCount === customers.length);
  }
  if (version !== null || customers.every(bill => Number.isSafeInteger(bill.LineCount))) {
    const lines = new Map();
    for (const row of rows) if (row.RecordType === "BILLING_LINE") {
      lines.set(row.CustomerID, (lines.get(row.CustomerID) ?? 0) + 1);
    }
    for (const bill of customers) {
      check(bill.LineCount === (lines.get(bill.CustomerID) ?? 0));
      lines.delete(bill.CustomerID);
    }
    check(!lines.size);
  }
  const parts = [];
  let size = 0;
  for (const key of keys) {
    const bytes = Buffer.byteLength(key) + 8;
    if (!parts.length || size + bytes > 300000 || parts.at(-1).length === 1000) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1).push(key);
    size += bytes;
  }
  const fields = {
    id: headerKey(period, version), period, version, count: keys.length,
    customers: customers.length, savedAt: customers[0].SavedAt || "",
    pages: parts.length, keyHash: digest(keys), contentHash: contents.digest("hex"),
  };
  return { parts, header: { ...fields, checksum: digest(canonical(fields)) } };
}

async function get(ddb, TableName, Key) {
  return (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;
}

async function headerFor(ddb, table, period, version) {
  const id = headerKey(period, version);
  const item = await get(ddb, table + "-MANIFEST", { id });
  if (!item) return null;
  const { checksum, ...fields } = item;
  check(fields.id === id && fields.period === period && fields.version === version &&
    validCount(fields.count) && validCount(fields.pages) && fields.pages <= fields.count &&
    validCount(fields.customers) && fields.customers <= fields.count &&
    digest(canonical(fields)) === checksum);
  return item;
}

async function batch(ddb, table, keys) {
  let pending = { [table]: { ConsistentRead: true, Keys: keys.map(RCBLShortID => ({ RCBLShortID })) } };
  const found = new Map();
  for (let attempt = 0; pending[table]; attempt++) {
    check(attempt < 7);
    if (attempt) await delay(20 * 2 ** (attempt - 1) + Math.random() * 20);
    const response = await ddb.send(new BatchGetCommand({ RequestItems: pending }));
    for (const row of response.Responses?.[table] ?? []) {
      check(!found.has(row.RCBLShortID));
      found.set(row.RCBLShortID, row);
    }
    const remaining = response.UnprocessedKeys?.[table]?.Keys;
    pending = remaining?.length ? { [table]: { Keys: remaining, ConsistentRead: true } } : {};
  }
  check(found.size === keys.length && keys.every(key => found.has(key)));
  return keys.map(key => found.get(key));
}

async function readRecords(ddb, table, header) {
  const keys = [];
  for (let i = 0; i < header.pages; i++) {
    const item = await get(ddb, table + "-MANIFEST", { id: segmentKey(header.id, i) });
    check(Array.isArray(item?.keys) && item.keys.length > 0 && item.keys.length <= 1000);
    keys.push(...item.keys);
  }
  check(keys.length === header.count && digest(keys) === header.keyHash && new Set(keys).size === keys.length);
  const rows = [];
  // Bound parallelism and restore the original order regardless of response order.
  for (let start = 0; start < keys.length; start += 400) {
    const group = [];
    for (let i = start; i < Math.min(start + 400, keys.length); i += 100) {
      group.push(batch(ddb, table, keys.slice(i, i + 100)));
    }
    for (const records of await Promise.all(group)) rows.push(...records);
  }
  check(describe(header.period, header.version, rows).header.checksum === header.checksum);
  return rows;
}

// Immutable, resumable publication. Never overwrite a differing segment or
// expose a header before reading back the complete, persisted candidate.
async function putOnce(ddb, TableName, Item) {
  try {
    await ddb.send(new PutCommand({ TableName, Item, ConditionExpression: "attribute_not_exists(id)" }));
  } catch (error) {
    if (error?.name !== "ConditionalCheckFailedException") throw error;
    const existing = await get(ddb, TableName, { id: Item.id });
    check(existing && digest(canonical(existing)) === digest(canonical(Item)));
  }
}

export async function publishManifest(ddb, table, period, version, records) {
  const existing = await headerFor(ddb, table, period, version);
  if (existing) {
    const persisted = await readRecords(ddb, table, existing);
    const byKey = new Map(records.map(r => [r.RCBLShortID, r]));
    check(records.length === persisted.length && byKey.size === records.length);
    const ordered = persisted.map(r => byKey.get(r.RCBLShortID));
    check(ordered.every(Boolean) && describe(period, version, ordered).header.checksum === existing.checksum);
    return false;
  }
  const { parts, header } = describe(period, version, records);
  for (const [i, keys] of parts.entries()) {
    await putOnce(ddb, table + "-MANIFEST", { id: segmentKey(header.id, i), keys });
  }
  await readRecords(ddb, table, header);
  await putOnce(ddb, table + "-MANIFEST", header);
  check((await headerFor(ddb, table, period, version))?.checksum === header.checksum);
  return true;
}

function unavailable(error) {
  return error instanceof InvalidManifest || error?.name === "ResourceNotFoundException";
}

export async function legacyStatus(ddb, table, period) {
  try {
    const header = await headerFor(ddb, table, period, null);
    if (!header || await get(ddb, table, { RCBLShortID: period + "#BILL#CURRENT" })) return null;
    return { saved: true, customerCount: header.customers, savedAt: header.savedAt };
  } catch (error) {
    if (!unavailable(error)) throw error;
    return null;
  }
}

export async function currentManifestRows(ddb, table, period) {
  const pointer = () => get(ddb, table, { RCBLShortID: period + "#BILL#CURRENT" });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const start = await pointer();
      if (start && (start.RecordType !== "BILL_VERSION_POINTER" ||
        start.billing_period_id !== period || !start.CurrentVersionId)) return null;
      const header = await headerFor(ddb, table, period, start?.CurrentVersionId ?? null);
      if (!header) return null;
      const rows = await readRecords(ddb, table, header);
      const end = await pointer();
      if (digest(start ?? null) === digest(end ?? null)) {
        return start ? [start, ...rows] : rows;
      }
    }
  } catch (error) {
    if (!unavailable(error)) throw error;
  }
  return null;
}

// History remains authorized by the archive records, never by a manifest
// alone. Supply the original completeness checks with the actual source rows.
export async function historyManifestRows(ddb, table, period, archives, requested) {
  if (!archives.length) return [];
  const pointer = () => get(ddb, table, { RCBLShortID: period + "#BILL#CURRENT" });
  try {
    const current = await pointer();
    // Legacy archives still go through the original full-copy checks. A
    // verified legacy source has no active version or published successors.
    if (!current) {
      const legacy = await headerFor(ddb, table, period, null);
      if (!legacy) return null;
      const rows = await readRecords(ddb, table, legacy);
      return await pointer() ? null : rows;
    }
    if (current.RecordType !== "BILL_VERSION_POINTER" ||
        current.billing_period_id !== period || !current.CurrentVersionId) return null;
    const rows = [current];
    const sources = new Set(), successors = new Set();
    for (const archive of archives) {
      const metadata = archive.RecordType === "BILL_VERSION_HISTORY";
      const source = metadata ? archive.SourceVersionId || archive.VersionId : archive.VersionId;
      if (requested && source !== requested) continue;
      if (!source) return null;
      sources.add(source);
      if (metadata) successors.add(archive.NewVersionId);
    }
    for (const source of sources) {
      const version = source === "LEGACY-" + period ? null : source;
      const header = await headerFor(ddb, table, period, version);
      if (!header) return null;
      for (const item of await readRecords(ddb, table, header)) rows.push(item);
    }
    // historyMetadataIsComplete also checks that the successor exists.
    for (const version of successors) {
      if (sources.has(version)) continue;
      if (typeof version !== "string" || !version) return null;
      const id = period + "#VERSION#" + version.replace(/[^A-Za-z0-9_.-]/g, "_") + "#META";
      const meta = await get(ddb, table, { RCBLShortID: id });
      if (meta?.RecordType !== "BILL_METADATA" || meta.billing_period_id !== period ||
          meta.VersionId !== version) return null;
      rows.push(meta);
    }
    if (digest(current) === digest((await pointer()) ?? null)) return rows;
  } catch (error) {
    if (!unavailable(error)) throw error;
  }
  return null;
}
