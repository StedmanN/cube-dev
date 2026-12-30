import { DynamoDBClient } from "@aws-sdk/client-dynamodb";

const LOOPBACK_ENDPOINT = "http://127.0.0.1:8000";
const ZEUS_ENDPOINT = "http://192.168.1.250:8000";

/** @param {{ NODE_ENV?: string, DYNAMODB_ENDPOINT?: string }} environment */
export function resolveLocalDynamoEndpoint(environment) {
  const endpoint =
    environment.NODE_ENV === "development"
      ? environment.DYNAMODB_ENDPOINT ?? LOOPBACK_ENDPOINT
      : LOOPBACK_ENDPOINT;

  assertLocalEndpoint(endpoint);
  return endpoint;
}

/** @param {string} endpoint */
function assertLocalEndpoint(endpoint) {
  // Compare literal values before URL parsing can normalize the input.
  if (endpoint !== LOOPBACK_ENDPOINT && endpoint !== ZEUS_ENDPOINT) {
    throw new Error(
      `Invalid DYNAMODB_ENDPOINT. Use ${LOOPBACK_ENDPOINT} or ${ZEUS_ENDPOINT}.`,
    );
  }
}

/** @param {string} endpoint */
export function createLocalDynamoClient(endpoint) {
  assertLocalEndpoint(endpoint);
  const { protocol, hostname, port } = new URL(endpoint);
  const client = new DynamoDBClient({
    endpoint,
    region: "local",
    credentials: {
      accessKeyId: "DUMMYLOCALACCESSKEY",
      secretAccessKey: "DUMMYLOCALSECRETKEY",
    },
    maxAttempts: 1,
  });

  /** @param {{ protocol?: string, hostname?: string, port?: number } | undefined} destination */
  function assertDestination(destination) {
    if (
      destination?.protocol !== protocol ||
      destination.hostname !== hostname ||
      destination.port !== Number(port)
    ) {
      throw new Error(`Blocked unsafe DynamoDB request. Expected ${endpoint}.`);
    }
  }

  client.middlewareStack.add(
    (next) => async (args) => {
      assertDestination(await client.config.endpoint?.());
      return next(args);
    },
    { name: "localDynamoEndpointGuard", step: "initialize" },
  );

  client.middlewareStack.add(
    (next) => async (args) => {
      assertDestination(args.request);
      return next(args);
    },
    { name: "localDynamoHttpGuard", step: "finalizeRequest", priority: "high" },
  );

  return client;
}
