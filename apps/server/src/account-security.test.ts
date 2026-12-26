import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, normalizeEmail, isValidEmail, verifyAdminUnlockCode, createOpaqueSessionToken, hashSessionToken, createAdminSessionToken, verifyAdminSessionToken } from "./account-security.js";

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
