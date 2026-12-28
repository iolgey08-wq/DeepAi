import test from "node:test";
import assert from "node:assert/strict";
import { preferenceSchema } from "./preferences-validation.js";

const validId = "d2719a31-9a9d-4c75-9b2b-6e9e9f8c1234";

test("preferences accept theme and pinned UUIDs", () => {
  const parsed = preferenceSchema.parse({ theme: "dark", pinnedConversationIds: [validId] });
  assert.deepEqual(parsed, { theme: "dark", pinnedConversationIds: [validId] });
});

test("preferences remain compatible with clients that omit pinned IDs", () => {
  assert.deepEqual(preferenceSchema.parse({ theme: "light" }), { theme: "light" });
});

test("preferences reject malformed IDs and more than 1000 pins", () => {
  assert.equal(preferenceSchema.safeParse({ theme: "dark", pinnedConversationIds: ["not-a-uuid"] }).success, false);
  assert.equal(preferenceSchema.safeParse({ theme: "dark", pinnedConversationIds: Array(1001).fill(validId) }).success, false);
});

test("preferences reject unsupported themes", () => {
  assert.equal(preferenceSchema.safeParse({ theme: "system", pinnedConversationIds: [] }).success, false);
});
