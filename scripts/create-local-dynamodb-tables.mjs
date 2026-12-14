import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import { randomUUID } from "node:crypto";
import { promptDevPasswordHash } from "../dev-only/scripts/hash-password.mjs";
import { DynamoDBDocumentClient, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_AUDIT_TABLE_DEFINITION, LOCAL_RBAC_TABLE_DEFINITION, TABLE_DEFINITIONS } from "./dynamodb-local-table-definitions.mjs";

const LOCAL_ENDPOINT = "http://127.0.0.1:8000";
const LOCAL_HOST = "127.0.0.1";
const LOCAL_PORT = 8000;
const APPLY_FLAG = "--apply";

function schemaSummary(definition) {
  const types = new Map(
    definition.AttributeDefinitions.map(({ AttributeName, AttributeType }) => [
      AttributeName,
      AttributeType,
    ]),
  );
  const primary = definition.KeySchema.map(
    ({ AttributeName, KeyType }) => `${KeyType}:${AttributeName}(${types.get(AttributeName)})`,
  ).join(", ");
  const indexes = (definition.GlobalSecondaryIndexes ?? [])
    .map(
      (index) =>
        `${index.IndexName}[${index.KeySchema.map(
          ({ AttributeName, KeyType }) =>
            `${KeyType}:${AttributeName}(${types.get(AttributeName)})`,
        ).join(", ")}]`,
    )
    .join(", ");
  return `${definition.TableName}: ${primary}${indexes ? `; GSI ${indexes}` : ""}`;
}

function keySignature(schema = []) {
  return schema
    .map(({ AttributeName, KeyType }) => `${KeyType}:${AttributeName}`)
    .sort()
    .join("|");
}

function validateExistingTable(definition, actual) {
  const errors = [];
  const expectedTypes = new Map(
    definition.AttributeDefinitions.map(({ AttributeName, AttributeType }) => [
      AttributeName,
      AttributeType,
    ]),
  );
  const actualTypes = new Map(
    (actual.AttributeDefinitions ?? []).map(({ AttributeName, AttributeType }) => [
      AttributeName,
      AttributeType,
    ]),
  );

  if (keySignature(actual.KeySchema) !== keySignature(definition.KeySchema)) {
    errors.push(
      `primary key is ${keySignature(actual.KeySchema)}, expected ${keySignature(definition.KeySchema)}`,
    );
  }

  for (const [attributeName, expectedType] of expectedTypes) {
    if (actualTypes.get(attributeName) !== expectedType) {
      errors.push(
        `key attribute ${attributeName} is ${actualTypes.get(attributeName) ?? "missing"}, expected ${expectedType}`,
      );
    }
  }

  for (const expected of definition.GlobalSecondaryIndexes ?? []) {
    const found = (actual.GlobalSecondaryIndexes ?? []).find(
      ({ IndexName }) => IndexName === expected.IndexName,
    );
    if (!found) {
      errors.push(`missing GSI ${expected.IndexName}`);
      continue;
    }
    if (keySignature(found.KeySchema) !== keySignature(expected.KeySchema)) {
      errors.push(
        `GSI ${expected.IndexName} is ${keySignature(found.KeySchema)}, expected ${keySignature(expected.KeySchema)}`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Existing local table ${definition.TableName} has an incompatible schema: ${errors.join("; ")}`,
    );
  }
}

async function assertLocalPortAvailable() {
  await new Promise((resolve, reject) => {
    const socket = createConnection({ host: LOCAL_HOST, port: LOCAL_PORT });
    const fail = (cause) => {
      socket.destroy();
      reject(
        new Error(
          `DynamoDB Local is unavailable at ${LOCAL_ENDPOINT}. No tables were created.`,
          { cause },
        ),
      );
    };
    socket.setTimeout(750, () => fail(new Error("connection timed out")));
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.removeListener("error", fail);
      socket.end();
      resolve();
    });
  });
}

function localClient() {
  const client = new DynamoDBClient({
    endpoint: LOCAL_ENDPOINT,
    region: "local",
    credentials: {
      // DynamoDB Local accepts dummy credentials, but its access-key ID must
      // contain only ASCII letters and digits.
      accessKeyId: "DUMMYLOCALACCESSKEY",
      secretAccessKey: "DUMMYLOCALSECRETKEY",
    },
    maxAttempts: 1,
  });

  client.middlewareStack.add(
    (next) => async (args) => {
      const { protocol, hostname, port } = args.request;
      if (protocol !== "http:" || hostname !== LOCAL_HOST || port !== LOCAL_PORT) {
        throw new Error(
          `Blocked unsafe DynamoDB request to ${protocol}//${hostname}:${port}. ` +
            `Only ${LOCAL_ENDPOINT} is allowed.`,
        );
      }
      return next(args);
    },
    {
      name: "createTablesLocalHttpGuard",
      step: "finalizeRequest",
      priority: "high",
    },
  );

  return client;
}

async function describeIfPresent(client, TableName) {
  try {
    return (await client.send(new DescribeTableCommand({ TableName }))).Table ?? null;
  } catch (error) {
    if (error?.name === "ResourceNotFoundException") return null;
    throw error;
  }
}

async function waitForActive(client, TableName) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const tableDescription = await describeIfPresent(client, TableName);
    if (tableDescription?.TableStatus === "ACTIVE") return tableDescription;
    await delay(100);
  }
  throw new Error(`Local table ${TableName} did not become ACTIVE.`);
}

async function bootstrap(client, username) {
  const name = username.trim();
  if (!name || name.length > 100) throw new Error("Enter a Dev username of up to 100 characters.");
  const id = "dev:" + name.toLowerCase();
  const timestamp = new Date().toISOString();
  const db = DynamoDBDocumentClient.from(client);
  const passwordHash = await promptDevPasswordHash();
  await db.send(new TransactWriteCommand({ TransactItems: [
    { Put: { TableName: "p72-CUBE-RBAC", Item: { PK: "STATE", SK: "ACCESS", revision: 1, administratorCount: 1 },
      ConditionExpression: "attribute_not_exists(PK)" } },
    { Put: { TableName: "p72-CUBE-RBAC", Item: { PK: "USER", SK: id, roleId: "administrator", enabled: true, customerIds: [], devLogin: { name, passwordHash } },
      ConditionExpression: "attribute_not_exists(PK)" } },
    { Put: { TableName: "p72-CUBE-AUDIT", Item: {
      PK: "APP#cube#ENV#dev", SK: "EVENT#" + timestamp + "#" + randomUUID(), timestamp,
      event: "bootstrap-admin", actor: "local-bootstrap", target: id, outcome: "success",
    }, ConditionExpression: "attribute_not_exists(PK)" } },
  ] }));
  console.log("First Dev Administrator assigned.");
}

async function main() {
  const flag = process.argv.indexOf("--bootstrap-admin");
  const username = flag < 0 ? null : process.argv[flag + 1];
  if (flag >= 0 && (!username || username.startsWith("--") || !process.argv.includes("--rbac-only") || !process.argv.includes(APPLY_FLAG))) {
    throw new Error("Use --rbac-only --apply --bootstrap-admin <new Dev username>.");
  }
  const definitions = process.argv.includes("--audit-only")
    ? [LOCAL_AUDIT_TABLE_DEFINITION]
        : process.argv.includes("--rbac-only")
      ? [LOCAL_RBAC_TABLE_DEFINITION, LOCAL_AUDIT_TABLE_DEFINITION]
      : [...TABLE_DEFINITIONS, LOCAL_AUDIT_TABLE_DEFINITION, LOCAL_RBAC_TABLE_DEFINITION];
  console.log(`CUBE DynamoDB Local schema (${definitions.length} tables):`);
  for (const definition of definitions) {
    console.log(`- ${schemaSummary(definition)}`);
  }

  if (!process.argv.includes(APPLY_FLAG)) {
    console.log(
      `\nDry plan only. No network connection was made and no tables were created. ` +
        `After explicit approval, run this script with ${APPLY_FLAG}.`,
    );
    return;
  }

  await assertLocalPortAvailable();
  const client = localClient();
  let created = 0;
  let existing = 0;

  try {
    for (const definition of definitions) {
      const current = await describeIfPresent(client, definition.TableName);
      if (current) {
        validateExistingTable(definition, current);
        console.log(`EXISTS ${definition.TableName} (compatible)`);
        existing += 1;
        continue;
      }

      await client.send(new CreateTableCommand(definition));
      await waitForActive(client, definition.TableName);
      console.log(`CREATED ${definition.TableName}`);
      created += 1;
    }
    if (username) await bootstrap(client, username);
  } finally {
    client.destroy();
  }

  console.log(`Done: ${created} created, ${existing} already existed and were compatible.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
