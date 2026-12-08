import "server-only";

import { createHash } from "node:crypto";
import { access, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cwd } from "node:process";

const sessionDirectory = resolve(cwd(), ".dev-auth", "sessions");
const sessionFilePattern = /^(\d+)-[0-9a-f]{64}\.session$/;

function sessionFile(sessionId: string, expiresAt: number) {
  const digest = createHash("sha256").update(sessionId).digest("hex");
  return resolve(sessionDirectory, `${expiresAt}-${digest}.session`);
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

async function removeSessionFile(path: string) {
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if (!isMissing(error)) throw error;
    return false;
  }
}

export async function registerDevSession(sessionId: string, expiresAt: number) {
  await mkdir(sessionDirectory, { recursive: true, mode: 0o700 });
  const now = Math.floor(Date.now() / 1000);

  for (const name of await readdir(sessionDirectory)) {
    const match = sessionFilePattern.exec(name);
    if (match && Number(match[1]) <= now) {
      await removeSessionFile(resolve(sessionDirectory, name));
    }
  }

  await writeFile(sessionFile(sessionId, expiresAt), "", { flag: "wx", mode: 0o600 });
}

export async function isDevSessionActive(sessionId: string, expiresAt: number) {
  try {
    await access(sessionFile(sessionId, expiresAt));
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export function revokeDevSession(sessionId: string, expiresAt: number) {
  return removeSessionFile(sessionFile(sessionId, expiresAt));
}
