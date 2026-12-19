import crypto from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(crypto.scrypt);

// scrypt cost parameters. N=2^14, r=8 uses ~16 MiB per hash, which stays
// under Node's default 32 MiB maxmem and takes tens of milliseconds.
const N = 16384;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

/**
 * Hash a password with scrypt and a random salt.
 * Format: scrypt$N$r$p$<salt base64>$<key base64>
 */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(String(password), salt, KEY_LENGTH, { N, r: R, p: P });
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

/**
 * Check a password against a stored hash in constant time.
 * Returns false (never throws) for malformed hashes.
 */
export async function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const n = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (![n, r, p].every((v) => Number.isSafeInteger(v) && v > 0)) return false;

  const salt = Buffer.from(parts[4], "base64");
  const expected = Buffer.from(parts[5], "base64");
  if (salt.length === 0 || expected.length === 0) return false;

  try {
    const actual = await scrypt(String(password), salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: 256 * n * r,
    });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

let dummyHash = null;

/**
 * Burn the same time as a real check when the account does not exist,
 * so response timing does not reveal which emails are registered.
 */
export async function verifyAgainstDummy(password) {
  dummyHash ??= await hashPassword("qalb-dummy-password");
  await verifyPassword(password, dummyHash);
  return false;
}
