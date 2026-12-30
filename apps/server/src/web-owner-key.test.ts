import test from "node:test";
import assert from "node:assert/strict";
import { createWebOwnerKey } from "./web-owner-key.js";
import { preferenceSchema } from "./preferences-validation.js";

test("account data keys are stable across browser sessions and network changes", () => {
  const accountKeyA = createWebOwnerKey("account-a", "browser-owner-a", "192.0.2.1");
  const accountKeyB = createWebOwnerKey("account-a", "browser-owner-b", "198.51.100.8");
  assert.equal(accountKeyA, accountKeyB);
  assert.equal(accountKeyA.length, 24);
  assert.match(accountKeyA, /^[a-f0-9]{24}$/);
  assert.equal(accountKeyA.includes("account-a"), false);
});

test("different accounts receive separate data keys", () => {
  assert.notEqual(createWebOwnerKey("account-a", null, "ip-a"), createWebOwnerKey("account-b", null, "ip-a"));
});

test("account keys are separated from anonymous browser owner keys", () => {
  assert.notEqual(createWebOwnerKey("owner-1", null, "ip-a"), createWebOwnerKey(null, "owner-1", "ip-a"));
});

test("anonymous owner keys remain stable when the network fallback changes", () => {
  assert.equal(createWebOwnerKey(null, "owner-1", "ip-a"), createWebOwnerKey(null, "owner-1", "ip-b"));
  assert.notEqual(createWebOwnerKey(null, "owner-1", "ip-a"), createWebOwnerKey(null, "owner-2", "ip-a"));
});

test("fallback keys are used only when no account or owner exists", () => {
  assert.equal(createWebOwnerKey(null, null, "ip-a"), createWebOwnerKey(null, null, "ip-a"));
  assert.notEqual(createWebOwnerKey(null, null, "ip-a"), createWebOwnerKey(null, null, "ip-b"));
});

test("preferences accept only supported themes and bounded UUID pin lists", () => {
  const id = "2e0e6f4a-0b2d-4c62-9e7b-8c76f4d0b101";
  assert.equal(preferenceSchema.safeParse({ theme: "dark" }).success, true);
  assert.equal(preferenceSchema.safeParse({ theme: "light", pinnedConversationIds: [id] }).success, true);
  assert.equal(preferenceSchema.safeParse({ theme: "system" }).success, false);
  assert.equal(preferenceSchema.safeParse({ theme: "dark", pinnedConversationIds: ["not-a-uuid"] }).success, false);
  assert.equal(preferenceSchema.safeParse({ theme: "dark", pinnedConversationIds: Array.from({ length: 1001 }, () => id) }).success, false);
});
