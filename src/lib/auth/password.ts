import crypto from "node:crypto";

const KEY_LENGTH = 64;

export function hashPasswordScrypt(plainPassword: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(plainPassword, salt, KEY_LENGTH)
    .toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordScrypt(
  plainPassword: string,
  storedHash: string | null | undefined
): boolean {
  if (!storedHash || !storedHash.startsWith("scrypt$")) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const derived = crypto.scryptSync(plainPassword, salt, KEY_LENGTH);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashTokenSha256(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}
