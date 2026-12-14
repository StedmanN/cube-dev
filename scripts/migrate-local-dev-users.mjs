import { readFile } from "node:fs/promises";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";

const TableName = "p72-CUBE-RBAC";
const stateKey = { PK: "STATE", SK: "ACCESS" };
const client = new DynamoDBClient({
  endpoint: "http://127.0.0.1:8000",
  region: "local",
  credentials: { accessKeyId: "DUMMYLOCALACCESSKEY", secretAccessKey: "DUMMYLOCALSECRETKEY" },
});
const db = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
const validHash = hash => typeof hash === "string" && /^scrypt\$131072\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(hash);

try {
  const { Item: state } = await db.send(new GetCommand({ TableName, Key: stateKey, ConsistentRead: true }));
  if (!Number.isSafeInteger(state?.revision)) throw new Error("Initialize Dev RBAC before migrating.");
  if (state.devLoginsMigrated) {
    console.log("Dev logins were already migrated.");
  } else {
    const { users } = JSON.parse(await readFile(".dev-auth/users.json", "utf8"));
    const expected = new Map();
    let cursor;
    do {
      const page = await db.send(new QueryCommand({
        TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": "USER" },
        ExclusiveStartKey: cursor, ConsistentRead: true,
      }));
      for (const row of page.Items ?? []) expected.set(row.SK, row);
      cursor = page.LastEvaluatedKey;
    } while (cursor);

    const changes = [];
    const seen = new Set();
    let migrated = 0;
    let removed = 0;
    for (const user of users) {
      const username = user.username.trim();
      const id = "dev:" + username.toLowerCase();
      const originalId = "dev:" + username;
      if (!username || seen.has(id) || (id !== originalId && expected.has(id))) {
        throw new Error("Duplicate or empty Dev username. Migration stopped.");
      }
      seen.add(id);
      const key = { PK: "USER", SK: originalId };
      const previous = expected.get(originalId);
      if (previous?.removed) {
        changes.push({ Delete: { TableName, Key: key } });
        expected.delete(originalId);
        removed++;
        continue;
      }
      const item = {
        roleId: "", customerIds: [], ...previous, PK: "USER", SK: id,
        enabled: user.enabled === true && previous?.enabled === true,
        devLogin: {
          name: user.name || username,
          email: user.email,
          groups: user.groups,
          passwordHash: validHash(user.passwordHash) ? user.passwordHash : undefined,
          ...previous?.devLogin,
        },
      };
      expected.delete(originalId);
      expected.set(id, item);
      if (id !== originalId && previous) changes.push({ Delete: { TableName, Key: key } });
      changes.push({ Put: { TableName, Item: item } });
      migrated++;
    }
    const count = [...expected.values()].filter(row => !row.removed && row.enabled &&
      row.roleId === "administrator" && validHash(row.devLogin?.passwordHash)).length;
    if (!count) throw new Error("Migration would leave no active Administrator with a valid password.");
    if (changes.length > 99) throw new Error("Too many changes for one atomic migration.");
    if (process.argv.includes("--apply")) {
      await db.send(new TransactWriteCommand({ TransactItems: [
        { Update: {
          TableName, Key: stateKey,
          UpdateExpression: "SET revision = revision + :one, administratorCount = :count, devLoginsMigrated = :done",
          ConditionExpression: "revision = :revision AND attribute_not_exists(devLoginsMigrated)",
          ExpressionAttributeValues: { ":one": 1, ":count": count, ":done": true, ":revision": state.revision },
        } },
        ...changes,
      ] }));
      for (const [id, expectedRow] of expected) {
        const { Item } = await db.send(new GetCommand({ TableName, Key: { PK: "USER", SK: id }, ConsistentRead: true }));
        if (Item?.devLogin?.passwordHash !== expectedRow.devLogin?.passwordHash || Item?.enabled !== expectedRow.enabled) {
          throw new Error("Account verification failed after migration.");
        }
      }
    }
    console.log({ applied: process.argv.includes("--apply"), migrated, previouslyDeleted: removed, activeAdministrators: count });
  }
} catch (error) {
  // Avoid printing AWS request objects containing credential hashes.
  console.error(error.name === "Error" ? error.message : error.name);
  process.exitCode = 1;
} finally {
  client.destroy();
}
