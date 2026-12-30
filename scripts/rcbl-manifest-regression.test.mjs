import test from "node:test";
import assert from "node:assert/strict";
import { BatchGetCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { currentManifestRows, legacyStatus, publishManifest } from "../lib/rcbl-manifest.mjs";

const table = "fixture";
function fixture(size = 3, version = null) {
  const source = new Map(), parts = new Map();
  const pointer = { RCBLShortID: "1#BILL#CURRENT", RecordType: "BILL_VERSION_POINTER",
    billing_period_id: 1, CurrentVersionId: version, CurrentVersionNumber: 1 };
  if (version) source.set(pointer.RCBLShortID, pointer);
  const rows = Array.from({length: size}, (_, i) => ({
    RecordType: "CUSTOMER_BILL", billing_period_id: 1, RCBLShortID: "bill"+i,
    CustomerID: String(i), SavedAt: "saved", VersionId: version, LineCount: 0,
  }));
  if (version) rows.push({RecordType:"BILL_METADATA", billing_period_id:1, RCBLShortID:"meta",
    VersionId:version, PreviewSummary:{customerCount:size}});
  for (const row of rows) source.set(row.RCBLShortID, row);
  const db = { async send(command) {
    const x = command.input;
    if (command instanceof GetCommand) {
      assert.equal(x.ConsistentRead,true);
      return {Item: structuredClone(x.TableName === table ? source.get(x.Key.RCBLShortID) : parts.get(x.Key.id))};
    }
    if (command instanceof PutCommand) {
      assert.equal(x.TableName, table+"-MANIFEST");
      assert.equal(x.ConditionExpression,"attribute_not_exists(id)");
      if (parts.has(x.Item.id)) throw Object.assign(new Error(),{name:"ConditionalCheckFailedException"});
      parts.set(x.Item.id, structuredClone(x.Item));
      return {};
    }
    assert.ok(command instanceof BatchGetCommand);
    const request = x.RequestItems[table];
    assert.equal(request.ConsistentRead,true);
    assert.ok(request.Keys.length <= 100);
    const keys = [...request.Keys].reverse();
    if (db.interrupt) throw new Error("interrupted");
    if (db.replace) source.set(pointer.RCBLShortID,{...pointer,CurrentVersionId:"replacement"});
    const pending = db.retry ? { [table]: {Keys:[keys.pop()]} } : {};
    db.retry = false;
    return {Responses:{[table]:keys.map(k=>source.get(k.RCBLShortID)).filter(Boolean)},UnprocessedKeys:pending};
  }};
  return {db,parts,rows,source,write:()=>publishManifest(db,table,1,version,rows)};
}

test("interrupted publication exposes no header, resumes and is idempotent", async () => {
  const {db,write,parts,rows} = fixture(1001);
  db.interrupt = true;
  await assert.rejects(write(), /interrupted/);
  assert.equal(parts.size,2);
  assert.equal(await legacyStatus(db,table,1),null);
  db.interrupt = false;
  assert.equal(await write(),true);
  assert.equal(await write(),false);
  db.retry = true;
  assert.deepEqual(await currentManifestRows(db,table,1),rows);
  assert.equal((await legacyStatus(db,table,1)).customerCount,1001);
});

test("missing, duplicate or altered keys and modified source rows force fallback",async()=>{
  for (const failure of ["delete","duplicate","corrupt","missing","header","version"]) {
    const {db,write,parts,source} = fixture(3,"v1");
    await write();
    const segment = [...parts.values()].find(x=>x.keys);
    if(failure==="delete") parts.delete(segment.id);
    if(failure==="duplicate") segment.keys[0]=segment.keys[1];
    if(failure==="corrupt") source.get("bill0").amount=42;
    if(failure==="missing") source.delete("bill0");
    if(failure==="version") source.get("bill0").VersionId="other";
    if(failure==="header") [...parts.values()].find(x=>x.checksum).count++;
    assert.equal(await currentManifestRows(db,table,1),null);
  }
});

test("a concurrent pointer swap cannot return the previous version",async()=>{
  const {db,write} = fixture(2,"v1");
  await write();
  db.replace=true;
  assert.equal(await currentManifestRows(db,table,1),null);
});

test("missing manifest table permits reads to fall back but blocks publication",async()=>{
  const {db,write} = fixture();
  db.send=async()=>{throw Object.assign(new Error("no table"),{name:"ResourceNotFoundException"})};
  assert.equal(await currentManifestRows(db,table,1),null);
  assert.equal(await legacyStatus(db,table,1),null);
  await assert.rejects(write(),/no table/);
});
