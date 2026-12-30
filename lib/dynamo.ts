import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

import { createLocalDynamoClient, resolveLocalDynamoEndpoint } from "@/lib/dynamodb-local.mjs";
import { REAL_PROPERTY_INTEGRATION_TEST_NAMESPACE } from "@/lib/real-property-tables";

export const DYNAMODB_LOCAL_ENDPOINT = resolveLocalDynamoEndpoint({
  NODE_ENV: process.env.NODE_ENV,
  DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT,
});

const client = createLocalDynamoClient(DYNAMODB_LOCAL_ENDPOINT);

const isolatedRpTestNamespace = REAL_PROPERTY_INTEGRATION_TEST_NAMESPACE ?? "";

function commandTableNames(input: unknown): string[] {
  if (!input || typeof input !== "object") return [];
  const command = input as {
    TableName?: unknown;
    RequestItems?: Record<string, unknown>;
    TransactItems?: Array<Record<string, { TableName?: unknown }>>;
  };
  const names = new Set<string>();
  if (typeof command.TableName === "string") names.add(command.TableName);
  for (const name of Object.keys(command.RequestItems ?? {})) names.add(name);
  for (const transaction of command.TransactItems ?? []) {
    for (const operation of Object.values(transaction)) {
      if (typeof operation?.TableName === "string") names.add(operation.TableName);
    }
  }
  return [...names];
}

client.middlewareStack.add(
  (next) => async (args) => {
    if (isolatedRpTestNamespace) {
      const allowedPrefix = `${isolatedRpTestNamespace}-`;
      const unsafeTable = commandTableNames(args.input).find(
        (name) => !name.startsWith(allowedPrefix),
      );
      if (unsafeTable) {
        throw new Error(
          `Blocked integration-test access to non-disposable table ${unsafeTable}.`,
        );
      }
    }
    try {
      return await next(args);
    } catch (cause) {
      const details = cause && typeof cause === "object"
        ? (cause as { code?: unknown; name?: unknown })
        : {};
      const code = String(details.code ?? details.name ?? "").toUpperCase();
      if (
        code === "ECONNREFUSED" ||
        code === "ECONNRESET" ||
        code === "ETIMEDOUT" ||
        code === "TIMEOUTERROR" ||
        code === "NETWORKINGERROR"
      ) {
        throw new DynamoDbLocalUnavailableError(cause);
      }
      throw cause;
    }
  },
  { name: "testCopyLocalDynamoOnly", step: "initialize" },
);

export class DynamoDbLocalUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      `DynamoDB Local is unavailable at ${DYNAMODB_LOCAL_ENDPOINT}. Check that it is running and reachable, then try again. This TEST copy will not fall back to AWS.`,
      { cause },
    );
    this.name = "DynamoDBLocalUnavailableError";
  }
}

export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: true },
});

export const TABLE_PREFIX = "p72_";

/** Qualifies a bare name into the prefix this environment is allowed to touch. */
export function table(name: string): string {
  return name.startsWith(TABLE_PREFIX) ? name : `${TABLE_PREFIX}${name}`;
}
