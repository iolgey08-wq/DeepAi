import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAXMEM = 64 * 1024 * 1024;

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string) {
  const email = normalizeEmail(value);
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function hashPassword(password: string) {
  if (password.length < 10 || password.length > 256) {
    throw new Error("Пароль должен содержать от 10 до 256 символов");
  }
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM
  }) as Buffer;
  return ["scrypt", SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("base64url"), derived.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, encoded: string) {
  if (password.length > 256) return false;
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [algorithm, nText, rText, pText, saltText, hashText] = parts;
  const n = Number(nText), r = Number(rText), p = Number(pText);
  if (algorithm !== "scrypt" || n !== SCRYPT_N || r !== SCRYPT_R || p !== SCRYPT_P) return false;
  if (!/^[A-Za-z0-9_-]{20,24}$/.test(saltText) || !/^[A-Za-z0-9_-]{80,90}$/.test(hashText)) return false;
  try {
    const salt = Buffer.from(saltText, "base64url");
    const expected = Buffer.from(hashText, "base64url");
    if (salt.length !== 16 || expected.length !== KEY_LENGTH) return false;
    const actual = await scrypt(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM }) as Buffer;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function verifyAdminUnlockCode(provided: string, configured: string | undefined) {
  if (!configured || configured.length < 16 || configured.length > 256) return false;
  if (typeof provided !== "string" || provided.length > 256) return false;
  const actual = Buffer.from(provided);
  const expected = Buffer.from(configured);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createOpaqueSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string) {
  return Buffer.from(token, "utf8").length === 0 ? "" : randomBytes(0).toString("hex") || createHashHex(token);
}

function createHashHex(value: string) {
  // A fixed-length digest is suitable for indexing opaque session tokens in the database.
  return createHash("sha256").update(value).digest("hex");
}

import { createHash } from "node:crypto";
