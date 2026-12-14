import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { hashDevPassword } from "../auth/users.mjs";

export async function promptDevPasswordHash() {
  if (!process.stdin.isTTY) throw new Error("Run this from an interactive terminal.");
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!hidden) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  terminal.on("SIGINT", () => {
    terminal.close();
    process.stdout.write("\n");
    process.exit(130);
  });
  async function ask(prompt) {
    process.stdout.write(prompt);
    hidden = true;
    try {
      return await terminal.question("");
    } finally {
      hidden = false;
      process.stdout.write("\n");
    }
  }
  try {
    const password = await ask("New Dev password: ");
    const confirmation = await ask("Confirm Dev password: ");
    if (password.length < 12 || password.length > 1024 || !password.trim()) {
      throw new Error("Use between 12 and 1,024 characters.");
    }
    if (password !== confirmation) throw new Error("Passwords do not match.");
    return await hashDevPassword(password);
  } finally {
    terminal.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log("\nPassword hash:\n" + await promptDevPasswordHash());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
