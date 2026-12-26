import test from "node:test";
import assert from "node:assert/strict";
import { createOwnerToken, createSessionToken, verifyOwnerToken, verifySessionToken } from "./session-security.js";

const secret = "test-secret-with-more-than-thirty-two-characters";
const now = 1_800_000_000_000;

test("session tokens are valid until expiry and reject tampering", () => {
  const token = createSessionToken(secret, now);
  assert.equal(verifySessionToken(token, secret, now), true);
  assert.equal(verifySessionToken(token, secret, now + 7 * 24 * 60 * 60_000 + 1), false);
  assert.equal(verifySessionToken(token + "x", secret, now), false);
  assert.equal(verifySessionToken(token + ".extra", secret, now), false);
  assert.equal(verifySessionToken(token, "different-secret", now), false);
});

test("owner tokens retain a stable browser identity independently of session tokens", () => {
  const ownerToken = createOwnerToken(secret, now);
  const firstSession = createSessionToken(secret, now);
  const secondSession = createSessionToken(secret, now + 8 * 24 * 60 * 60_000);
  assert.notEqual(firstSession, secondSession);
  const ownerId = verifyOwnerToken(ownerToken, secret, now);
  assert.ok(ownerId);
  assert.equal(verifyOwnerToken(ownerToken, secret, now + 8 * 24 * 60 * 60_000), ownerId);
  assert.equal(verifyOwnerToken(ownerToken, secret, now + 365 * 24 * 60 * 60_000 + 1), null);
  assert.equal(verifyOwnerToken(ownerToken, "different-secret", now), null);
  assert.equal(verifyOwnerToken(ownerToken.slice(0, -1) + "x", secret, now), null);
  assert.equal(verifyOwnerToken(ownerToken + ".extra", secret, now), null);
});

test("owner tokens are unique", () => {
  assert.notEqual(createOwnerToken(secret, now), createOwnerToken(secret, now));
});
