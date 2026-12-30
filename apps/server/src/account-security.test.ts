import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, normalizeEmail, isValidEmail, verifyAdminUnlockCode, createOpaqueSessionToken, hashSessionToken, createAdminSessionToken, verifyAdminSessionToken, createAccountSessionToken, verifyAccountSessionToken, getAccountSessionVersion } from "./account-security.js";

test("password hashes are salted and verify only the original password", async () => {
  const first = await hashPassword("correct horse battery");
  const second = await hashPassword("correct horse battery");
  assert.notEqual(first, second);
  assert.equal(await verifyPassword("correct horse battery", first), true);
  assert.equal(await verifyPassword("incorrect password", first), false);
  assert.equal(await verifyPassword("correct horse battery", second), true);
  assert.equal(await verifyPassword("x".repeat(257), first), false);
});

test("password hashing rejects weak or oversized passwords", async () => {
  await assert.rejects(() => hashPassword("short"), /10 до 256/);
  await assert.rejects(() => hashPassword("x".repeat(257)), /10 до 256/);
});

test("email normalization and validation are deterministic", () => {
  assert.equal(normalizeEmail("  User@Example.COM "), "user@example.com");
  assert.equal(isValidEmail("User@example.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("a@b"), false);
  assert.equal(isValidEmail("x".repeat(250) + "@a.co"), false);
});

test("admin unlock is disabled unless a sufficiently long server secret is configured", () => {
  assert.equal(verifyAdminUnlockCode("anything", undefined), false);
  assert.equal(verifyAdminUnlockCode("short", "short"), false);
  assert.equal(verifyAdminUnlockCode("zeuz019332013", "a-secure-server-side-admin-code"), false);
  assert.equal(verifyAdminUnlockCode("a-secure-server-side-admin-code", "a-secure-server-side-admin-code"), true);
  assert.equal(verifyAdminUnlockCode("a-secure-server-side-admin-code ", "a-secure-server-side-admin-code"), false);
  assert.equal(verifyAdminUnlockCode("zeuz019332013", "zeuz019332013"), true);
});

test("opaque session tokens are random and stored as one-way digests", () => {
  const first = createOpaqueSessionToken();
  const second = createOpaqueSessionToken();
  assert.notEqual(first, second);
  assert.notEqual(hashSessionToken(first), first);
  assert.equal(hashSessionToken(first), hashSessionToken(first));
  assert.notEqual(hashSessionToken(first), hashSessionToken(second));
});

test("administrator sessions are signed, short-lived, and reject tampering", () => {
  const now = 1_800_000_000_000;
  const secret = "a-production-session-secret-long-enough";
  const token = createAdminSessionToken(secret, now);
  assert.equal(verifyAdminSessionToken(token, secret, now), true);
  assert.equal(verifyAdminSessionToken(token, secret, now + 30 * 60_000 + 1), false);
  assert.equal(verifyAdminSessionToken(token, "different-session-secret-long-enough", now), false);
  assert.equal(verifyAdminSessionToken(token + "x", secret, now), false);
  assert.equal(verifyAdminSessionToken(token + ".extra", secret, now), false);
});

test("account session tokens bind a user id to a signed seven-day expiry", () => {
  const now = 1_800_000_000_000;
  const secret = "a-production-session-secret-long-enough";
  const userId = "2e0e6f4a-0b2d-4c62-9e7b-8c76f4d0b101";
  const token = createAccountSessionToken(userId, secret, now);
  assert.equal(verifyAccountSessionToken(token, secret, now), userId);
  assert.equal(getAccountSessionVersion(token, secret, now), 0);
  const rotatedToken = createAccountSessionToken(userId, secret, now, 4);
  assert.equal(verifyAccountSessionToken(rotatedToken, secret, now), userId);
  assert.equal(getAccountSessionVersion(rotatedToken, secret, now), 4);
  assert.equal(getAccountSessionVersion(token, secret, now), 0);
  assert.equal(verifyAccountSessionToken(token, secret, now + 7 * 24 * 60 * 60_000 + 1), null);
  assert.equal(verifyAccountSessionToken(token, "different-session-secret-long-enough", now), null);
  assert.equal(verifyAccountSessionToken(token + "x", secret, now), null);
});

test("password verification rejects malformed, truncated, and tampered hashes", async () => {
  const valid = await hashPassword("correct horse battery");
  const parts = valid.split("$");
  const tampered = [...parts];
  tampered[5] = (tampered[5][0] === "A" ? "B" : "A") + tampered[5].slice(1);
  assert.equal(await verifyPassword("correct horse battery", ""), false);
  assert.equal(await verifyPassword("correct horse battery", "scrypt$16384$8$1$bad$bad"), false);
  assert.equal(await verifyPassword("correct horse battery", parts.slice(0, 5).join("$")), false);
  assert.equal(await verifyPassword("correct horse battery", tampered.join("$")), false);
  assert.equal(await verifyPassword("", valid), false);
});

test("account session parser rejects malformed fields, invalid versions, and altered signatures", () => {
  const now = 1_800_000_000_000;
  const secret = "a-production-session-secret-long-enough";
  const userId = "2e0e6f4a-0b2d-4c62-9e7b-8c76f4d0b101";
  const token = createAccountSessionToken(userId, secret, now, 3);
  const parts = token.split(".");
  assert.equal(getAccountSessionVersion("", secret, now), null);
  assert.equal(getAccountSessionVersion(parts.slice(0, 3).join("."), secret, now), null);
  assert.equal(getAccountSessionVersion([parts[0], parts[1], "-1", parts[3]].join("."), secret, now), null);
  assert.equal(getAccountSessionVersion([parts[0], parts[1], "1.5", parts[3]].join("."), secret, now), null);
  assert.equal(getAccountSessionVersion([parts[0], String(now + 8 * 24 * 60 * 60_000), parts[2], parts[3]].join("."), secret, now), null);
  assert.equal(getAccountSessionVersion([parts[0], parts[1], parts[2], "tampered"].join("."), secret, now), null);
  assert.equal(getAccountSessionVersion(token + ".extra", secret, now), null);
});

test("account session expiry boundary and version zero are handled consistently", () => {
  const now = 1_800_000_000_000;
  const secret = "a-production-session-secret-long-enough";
  const userId = "2e0e6f4a-0b2d-4c62-9e7b-8c76f4d0b101";
  const token = createAccountSessionToken(userId, secret, now, 0);
  assert.equal(getAccountSessionVersion(token, secret, now), 0);
  assert.equal(getAccountSessionVersion(token, secret, now + 7 * 24 * 60 * 60_000), 0);
  assert.equal(getAccountSessionVersion(token, secret, now + 7 * 24 * 60 * 60_000 + 1), null);
});

