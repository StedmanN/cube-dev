import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { resolveLocalDynamoEndpoint } from "../lib/dynamodb-local.mjs";

export function loadLocalDynamoEndpoint(
  projectDirectory = fileURLToPath(new URL("../", import.meta.url)),
) {
  // Standalone maintenance scripts default to development when run via Node.
  const mode = process.env.NODE_ENV ?? "development";
  if (mode === "development") {
    nextEnv.loadEnvConfig(projectDirectory, true);
  }

  return resolveLocalDynamoEndpoint({
    NODE_ENV: mode,
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT,
  });
}
