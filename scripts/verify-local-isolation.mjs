import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { ListTablesCommand } from "@aws-sdk/client-dynamodb";
import { createLocalDynamoClient, resolveLocalDynamoEndpoint } from "../lib/dynamodb-local.mjs";

const root = new URL("../", import.meta.url);
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".sh"]);
const ignoredDirectories = new Set([".git", ".next", "node_modules"]);

function read(path) {
  return readFileSync(new URL(path, root), "utf8");
}

function sourceFiles(directory = new URL("./", root)) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const entryUrl = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) files.push(...sourceFiles(entryUrl));
    else if (sourceExtensions.has(extname(entry.name))) files.push(entryUrl);
  }
  return files;
}

const dynamo = read("lib/dynamo.ts");
assert.match(dynamo, /resolveLocalDynamoEndpoint\(\{\s*NODE_ENV:\s*process\.env\.NODE_ENV,\s*DYNAMODB_ENDPOINT:\s*process\.env\.DYNAMODB_ENDPOINT/);
assert.match(dynamo, /createLocalDynamoClient\(DYNAMODB_LOCAL_ENDPOINT\)/);
assert.match(dynamo, /Blocked integration-test access to non-disposable table/);
assert.match(dynamo, /DynamoDBLocalUnavailableError/);
assert.match(dynamo, /will not fall back to AWS/);

const loopback = "http://127.0.0.1:8000";
const zeus = "http://192.168.1.250:8000";
const development = { NODE_ENV: "development" };
assert.equal(resolveLocalDynamoEndpoint(development), loopback);
for (const endpoint of [loopback, zeus]) {
  assert.equal(
    resolveLocalDynamoEndpoint({ ...development, DYNAMODB_ENDPOINT: endpoint }),
    endpoint,
  );
}
for (const mode of [undefined, "production", "test"]) {
  assert.equal(
    resolveLocalDynamoEndpoint({ NODE_ENV: mode, AUTH_MODE: "local", DYNAMODB_ENDPOINT: zeus }),
    loopback,
  );
}
for (const endpoint of [
  "", "not a URL", "https://dynamodb.us-gov-west-1.amazonaws.com",
  "https://192.168.1.250:8000", "http://192.168.1.251:8000",
  "http://192.168.1.250:8001", "http://localhost:8000", "http://127.1:8000",
  "http://user@127.0.0.1:8000", `${zeus}/`, `${zeus}/admin`,
  `${zeus}?x=1`, `${zeus}#fragment`, ` ${zeus}`,
]) {
  assert.throws(
    () => resolveLocalDynamoEndpoint({ ...development, DYNAMODB_ENDPOINT: endpoint }),
    /Invalid DYNAMODB_ENDPOINT/,
  );
  assert.throws(() => createLocalDynamoClient(endpoint), /Invalid DYNAMODB_ENDPOINT/);
}

for (const endpoint of [loopback, zeus]) {
  const client = createLocalDynamoClient(endpoint);
  const originalEndpoint = client.config.endpoint;
  const { hostname } = new URL(endpoint);
  const alternateHost = new URL(endpoint === loopback ? zeus : loopback).hostname;
  const requests = [];
  // Exercise the SDK and middleware without opening a network connection.
  client.config.requestHandler.handle = async (request) => {
    requests.push(request);
    return { response: { statusCode: 200, headers: {}, body: Buffer.from("{}") } };
  };
  try {
    assert.equal(await client.config.region(), "local");
    assert.equal(await client.config.maxAttempts(), 1);
    await client.send(new ListTablesCommand({}));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].protocol, "http:");
    assert.equal(requests[0].hostname, hostname);
    assert.equal(requests[0].port, 8000);
    assert.match(requests[0].headers.authorization, /Credential=DUMMYLOCALACCESSKEY\//);
    assert.equal((await client.config.credentials()).secretAccessKey, "DUMMYLOCALSECRETKEY");

    client.config.endpoint = undefined;
    await assert.rejects(client.send(new ListTablesCommand({})), /Blocked unsafe DynamoDB request/);
    client.config.endpoint = async () => ({ ...await originalEndpoint(), hostname: alternateHost });
    await assert.rejects(client.send(new ListTablesCommand({})), /Blocked unsafe DynamoDB request/);
    client.config.endpoint = originalEndpoint;
    client.middlewareStack.add(
      (next) => (args) => {
        args.request.hostname = alternateHost;
        return next(args);
      },
      { name: "changeDynamoDestination", step: "build" },
    );
    await assert.rejects(client.send(new ListTablesCommand({})), /Blocked unsafe DynamoDB request/);
    assert.equal(requests.length, 1);
  } finally {
    client.destroy();
  }
}

const fixture = mkdtempSync(join(tmpdir(), "cube-dynamo-env-"));
try {
  const env = { ...process.env };
  for (const name of ["NODE_ENV", "DYNAMODB_ENDPOINT", "__NEXT_PROCESSED_ENV", "NODE_OPTIONS"]) {
    delete env[name];
  }
  const loadEndpoint = (overrides = {}) => spawnSync(
    process.execPath,
    [
      "--input-type=module", "-e",
      'import { loadLocalDynamoEndpoint } from "./scripts/local-dynamodb-config.mjs"; console.log(loadLocalDynamoEndpoint(process.argv[1]));',
      fixture,
    ],
    { cwd: root, env: { ...env, ...overrides }, encoding: "utf8" },
  );
  writeFileSync(join(fixture, ".env.local"), `DYNAMODB_ENDPOINT=${zeus}\n`);
  for (const [overrides, expected] of [
    [{}, zeus],
    [{ NODE_ENV: "production", AUTH_MODE: "local" }, loopback],
    [{ DYNAMODB_ENDPOINT: loopback }, loopback],
  ]) {
    const result = loadEndpoint(overrides);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
  writeFileSync(join(fixture, ".env.local"), "DYNAMODB_ENDPOINT=http://localhost:8000\n");
  const invalid = loadEndpoint();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid DYNAMODB_ENDPOINT/);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}

const dynamoError = read("lib/dynamo-error.ts");
assert.match(dynamoError, /DYNAMODB_LOCAL_UNAVAILABLE/);

const authMode = read("lib/auth-mode.ts");
assert.match(authMode, /AUTH_MODE:\s*AuthMode\s*=\s*"local"/);
assert.match(authMode, /isLocalAuth\s*=\s*true/);
assert.doesNotMatch(authMode, /process\.env/);

const auth = read("lib/auth.ts");
assert.doesNotMatch(auth, /process\.env\.COGNITO/);
assert.doesNotMatch(auth, /amazonaws\.com|us-gov-/i);

const loader = read("scripts/load-env.sh");
assert.doesNotMatch(loader, /^\s*aws\s+/m);
assert.match(loader, /exit 1/);

// The standalone export utility is the sole intentional AWS-capable file. It
// is not imported by the application and is restricted to DescribeTable/Scan.
const govCloudExport = read("scripts/export-govcloud-dynamodb.mjs");
assert.match(
  govCloudExport,
  /GOVCLOUD_ENDPOINT\s*=\s*"https:\/\/dynamodb\.us-gov-west-1\.amazonaws\.com"/,
);
assert.match(govCloudExport, /credentials:\s*fromIni\(\{ profile \}\)/);
assert.match(govCloudExport, /DescribeTableCommand/);
assert.match(govCloudExport, /ScanCommand/);
assert.match(govCloudExport, /PREFLIGHT_PROFILE\s*=\s*"govcloud"/);
assert.match(govCloudExport, /govCloudDescribeTableOnlyGuard/);
assert.match(govCloudExport, /context\.commandName\s*!==\s*"DescribeTableCommand"/);
assert.match(govCloudExport, /LOCAL_ENDPOINT\s*=\s*"http:\/\/127\.0\.0\.1:8000"/);
assert.match(govCloudExport, /accessKeyId:\s*"DUMMYLOCALACCESSKEY"/);
assert.match(govCloudExport, /secretAccessKey:\s*"DUMMYLOCALSECRETKEY"/);
assert.match(govCloudExport, /localDescribeTableOnlyGuard/);
assert.match(govCloudExport, /localPreflightLoopbackGuard/);
assert.doesNotMatch(
  govCloudExport,
  /PutItemCommand|UpdateItemCommand|DeleteItemCommand|BatchWriteItemCommand|TransactWriteItemsCommand|CreateTableCommand|UpdateTableCommand|DeleteTableCommand/,
);
assert.match(govCloudExport, /govCloudReadOnlyExportGuard/);

for (const name of [
  "create-local-dynamodb-tables",
  "import-local-dynamodb",
  "migrate-local-dev-users",
  "phase5-read-path-profile",
  "real-property-retention",
  "recreate-local-meter-mappings-table",
]) {
  const script = read(`scripts/${name}.mjs`);
  assert.match(script, /createLocalDynamoClient\((?:LOCAL_ENDPOINT|loadLocalDynamoEndpoint\(\))\)/);
  assert.match(script, /loadLocalDynamoEndpoint\(\)/);
  assert.doesNotMatch(script, /new\s+DynamoDBClient|fromIni|AWS_PROFILE|process\.env\.AWS/);
}

const meterMappingsRepair = read("scripts/recreate-local-meter-mappings-table.mjs");
assert.match(
  meterMappingsRepair,
  /TARGET_TABLE\s*=\s*"p72-CUBE-METER-MAPPINGS"/,
);
assert.match(meterMappingsRepair, /meterMappingsSingleTableGuard/);
assert.match(meterMappingsRepair, /ConsistentRead:\s*true/);
assert.match(meterMappingsRepair, /Select:\s*"COUNT"/);
assert.doesNotMatch(
  meterMappingsRepair,
  /fromIni|AWS_PROFILE|process\.env\.AWS|amazonaws\.com|us-gov-/i,
);

const unsafe = [];
for (const fileUrl of sourceFiles()) {
  const path = relative(new URL("./", root).pathname, fileUrl.pathname).replaceAll("\\", "/");
  if (path === "scripts/verify-local-isolation.mjs") continue;
  const contents = readFileSync(fileUrl, "utf8");

  if (
    path === "scripts/export-govcloud-dynamodb.mjs" ||
    path === "scripts/import-local-dynamodb.mjs"
  ) continue;

  if (/@aws-sdk\/client-(?!dynamodb\b)/.test(contents)) {
    unsafe.push(`${path}: imports a non-DynamoDB AWS service client`);
  }
  if (/amazonaws\.com|us-gov-/i.test(contents)) {
    unsafe.push(`${path}: contains a production AWS/GovCloud endpoint`);
  }
  if (/^\s*aws\s+/m.test(contents)) {
    unsafe.push(`${path}: invokes the AWS CLI`);
  }
  if (/new\s+DynamoDBClient\s*\(/.test(contents)) {
    if (!/http:\/\/127\.0\.0\.1:8000/.test(contents)) {
      unsafe.push(`${path}: constructs a DynamoDB client without the local endpoint`);
    }
    if (!/DUMMYLOCALACCESSKEY/.test(contents)) {
      unsafe.push(`${path}: constructs a DynamoDB client without dummy credentials`);
    }
  }
}

assert.deepEqual(unsafe, [], unsafe.join("\n"));
console.log("Isolation verification passed: AWS/GovCloud access paths are disabled.");
