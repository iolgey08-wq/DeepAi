import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60_000;
const OWNER_LIFETIME_MS = 365 * 24 * 60 * 60_000;

function sign(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function safeSignatureMatch(actual: string, expected: string) {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

export function createSessionToken(secret: string, now = Date.now()) {
  const expiresAt = String(now + SESSION_LIFETIME_MS);
  return `${expiresAt}.${sign(expiresAt, secret)}`;
}

export function verifySessionToken(token: string, secret: string, now = Date.now()) {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [expiresAt, signature] = parts;
  const expiry = Number(expiresAt);
  if (!/^\d+$/.test(expiresAt) || !Number.isSafeInteger(expiry) || expiry < now || !signature) return false;
  return safeSignatureMatch(signature, sign(expiresAt, secret));
}

export function createOwnerToken(secret: string, now = Date.now()) {
  const ownerId = randomBytes(16).toString("hex");
  const expiresAt = String(now + OWNER_LIFETIME_MS);
  const signature = sign(`owner:${ownerId}:${expiresAt}`, secret);
  return `${ownerId}.${expiresAt}.${signature}`;
}

export function verifyOwnerToken(token: string, secret: string, now = Date.now()) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [ownerId, expiresAt, signature] = parts;
  const expiry = Number(expiresAt);
  if (!/^[a-f0-9]{32}$/.test(ownerId) || !/^\d+$/.test(expiresAt) || !Number.isSafeInteger(expiry) || expiry < now || !signature) return null;
  const expected = sign(`owner:${ownerId}:${expiresAt}`, secret);
  return safeSignatureMatch(signature, expected) ? ownerId : null;
}
