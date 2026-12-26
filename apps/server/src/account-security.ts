import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";

function deriveKey(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived as Buffer);
    });
  });
}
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
  const derived = await deriveKey(password, salt);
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
    const actual = await deriveKey(password, salt);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function verifyAdminUnlockCode(provided: string, configured: string | undefined) {
  if (!configured || configured.length < 12 || configured.length > 256) return false;
  if (typeof provided !== "string" || provided.length > 256) return false;
  const actual = Buffer.from(provided);
  const expected = Buffer.from(configured);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createOpaqueSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string) {
  return token.length === 0 ? "" : createHash("sha256").update(token).digest("hex");
}


const ADMIN_SESSION_LIFETIME_MS = 30 * 60_000;

export function createAdminSessionToken(secret: string, now = Date.now()) {
  const expiresAt = String(now + ADMIN_SESSION_LIFETIME_MS);
  const signature = createHmac("sha256", secret).update(`admin:${expiresAt}`).digest("base64url");
  return `${expiresAt}.${signature}`;
}

export function verifyAdminSessionToken(token: string, secret: string, now = Date.now()) {
  const [expiresAt, signature, extra] = token.split(".");
  if (!expiresAt || !signature || extra !== undefined || !/^\d+$/.test(expiresAt)) return false;
  const expiry = Number(expiresAt);
  if (!Number.isSafeInteger(expiry) || expiry < now || expiry > now + ADMIN_SESSION_LIFETIME_MS + 5_000) return false;
  const expected = createHmac("sha256", secret).update(`admin:${expiresAt}`).digest();
  const actual = Buffer.from(signature, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createAccountSessionToken(userId: string, secret: string, now = Date.now(), sessionVersion = 0) {
  const expiresAt = String(now + 7 * 24 * 60 * 60_000);
  const version = String(sessionVersion);
  const payload = `account:${userId}:${expiresAt}:${version}`;
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${userId}.${expiresAt}.${version}.${signature}`;
}

export function getAccountSessionVersion(token: string, secret: string, now = Date.now()) {
  const [userId, expiresAt, versionText, signature, extra] = token.split(".");
  if (!userId || !expiresAt || !versionText || !signature || extra !== undefined ||
      !/^[0-9a-f-]{36}$/i.test(userId) || !/^\\d+$/.test(expiresAt) || !/^\\d+$/.test(versionText)) return null;
  const expiry = Number(expiresAt);
  const version = Number(versionText);
  if (!Number.isSafeInteger(expiry) || expiry < now || expiry > now + 7 * 24 * 60 * 60_000 + 5_000 ||
      !Number.isSafeInteger(version) || version < 0) return null;
  const expected = createHmac("sha256", secret).update(`account:${userId}:${expiresAt}:${versionText}`).digest();
  const actual = Buffer.from(signature, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? version : null;
}

export function verifyAccountSessionToken(token: string, secret: string, now = Date.now()) {
  const [userId] = token.split(".");
  if (!userId || !/^[0-9a-f-]{36}$/i.test(userId)) return null;
  return getAccountSessionVersion(token, secret, now) === null ? null : userId;
}
