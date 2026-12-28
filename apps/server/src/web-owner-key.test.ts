import test from "node:test";
import assert from "node:assert/strict";
import { createWebOwnerKey } from "./web-owner-key.js";

test("account data keys are stable for the same account", () => {
  assert.equal(createWebOwnerKey("account-a", null, "ip-a"), createWebOwnerKey("account-a", null, "ip-b"));
});

test("different accounts receive different data keys", () => {
  assert.notEqual(createWebOwnerKey("account-a", null, "ip-a"), createWebOwnerKey("account-b", null, "ip-a"));
});

test("account keys are separated from anonymous owner keys", () => {
  assert.notEqual(createWebOwnerKey("owner-1", null, "ip-a"), createWebOwnerKey(null, "owner-1", "ip-a"));
});

test("anonymous owner keys remain stable when the network fallback changes", () => {
  assert.equal(createWebOwnerKey(null, "owner-1", "ip-a"), createWebOwnerKey(null, "owner-1", "ip-b"));
});

test("fallback keys are used only when no account or owner exists", () => {
  assert.equal(createWebOwnerKey(null, null, "ip-a"), createWebOwnerKey(null, null, "ip-a"));
  assert.notEqual(createWebOwnerKey(null, null, "ip-a"), createWebOwnerKey(null, null, "ip-b"));
});
