import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cwd } from "node:process";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@/lib/dynamo";
import { REAL_PROPERTY_INTEGRATION_TEST_NAMESPACE } from "@/lib/real-property-tables";

type Event =
  | { event: "sign_in"; actor: string; sessionId: string }
  | { event: "sign_in_failed"; reason: "invalid_request" | "credentials_rejected" | "rate_limited" | "notice_required" | "session_unavailable" | "no_cube_access" | "account_locked" }
  | { event: "idle_timeout" | "absolute_timeout"; actor: string; sessionId: string; deadline: number }
  | { event: "logout"; actor: string; sessionId: string };

function auditRecord(input: Event) {
  const sessionRef = "sessionId" in input
    ? createHash("sha256").update(input.sessionId).digest("hex")
    : undefined;
  const id = sessionRef
    ? createHash("sha256").update(`${input.event}:${sessionRef}:${"deadline" in input ? input.deadline : ""}`).digest("hex")
    : randomUUID().replaceAll("-", "");
  return {
    PK: "APP#cube#ENV#dev",
    SK: `EVENT#${id}`,
    event: input.event,
    outcome: input.event === "sign_in_failed" ? "denied" : "success",
    timestamp: new Date().toISOString(),
    ...("actor" in input ? { actor: `dev:${input.actor}` } : {}),
    ...("reason" in input ? { reason: input.reason } : {}),
    ...("deadline" in input ? { idleDeadline: new Date(input.deadline).toISOString() } : {}),
    ...(sessionRef ? { sessionRef } : {}),
  };
}

type AuditRecord = ReturnType<typeof auditRecord>;
const pendingDirectory = resolve(cwd(), ".dev-auth", "audit-pending");

function hasErrorCode(error: unknown, code: string) {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

async function persist(record: AuditRecord) {
  try {
    await ddb.send(new PutCommand({
      TableName: "p72-CUBE-AUDIT",
      Item: record,
      ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
    }));
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "ConditionalCheckFailedException") throw error;
  }
}

async function queue(record: AuditRecord) {
  await mkdir(pendingDirectory, { recursive: true, mode: 0o700 });
  const temporary = resolve(pendingDirectory, `${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
    await rename(temporary, resolve(pendingDirectory, `${record.SK.slice(6)}.json`));
  } finally {
    await unlink(temporary).catch((error) => { if (!hasErrorCode(error, "ENOENT")) throw error; });
  }
}

async function flushPending() {
  const files = await readdir(pendingDirectory).catch((error) => {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  });
  for (const name of files.filter((file) => /^(?:[0-9a-f]{32}|[0-9a-f]{64})\.json$/.test(file)).slice(0, 20)) {
    const path = resolve(pendingDirectory, name);
    try {
      const record: AuditRecord = JSON.parse(await readFile(path, "utf8"));
      await persist(record);
      await unlink(path);
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
  }
}

export async function auditDevAuthEvent(input: Event) {
  // Isolated billing fixtures must never write to the regular local audit table.
  if (REAL_PROPERTY_INTEGRATION_TEST_NAMESPACE) return;

  const record = auditRecord(input);
  try {
    await persist(record);
  } catch {
    await queue(record);
    return;
  }
  await flushPending().catch(() => console.error("CUBE Dev could not replay queued security audit events."));
}
