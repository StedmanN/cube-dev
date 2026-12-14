import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt);

const scryptOptions = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

export async function hashDevPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64, scryptOptions);
  return ["scrypt", 131072, 8, 1, salt, key.toString("hex")].join("$");
}

export async function verifyDevCredentials(username, password, user) {
  if (
    typeof username !== "string" ||
    typeof password !== "string" ||
    username.length > 100 ||
    password.length > 1024
  ) {
    return null;
  }

  const parts =
    typeof user?.passwordHash === "string"
      ? user.passwordHash.match(
          /^scrypt\$131072\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{128})$/,
        )
      : null;

  // Perform the same expensive check for unknown or disabled accounts.
  const eligible = Boolean(user?.enabled === true && parts);
  const salt = eligible ? parts[1] : "0".repeat(32);
  const expected = Buffer.from(
    eligible ? parts[2] : "0".repeat(128),
    "hex",
  );

  const actual = await deriveKey(password, salt, 64, scryptOptions);

  if (!timingSafeEqual(actual, expected) || !eligible) {
    return null;
  }

  return {
    username: user.username.trim(),
    name: String(user.name || user.username),
  };
}