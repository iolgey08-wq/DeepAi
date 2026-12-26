import test from "node:test";
import assert from "node:assert/strict";
import { BoundedCache } from "./bounded-cache.js";

test("bounded cache evicts the least recently used entry at the entry limit", () => {
  const cache = new BoundedCache<string>(2, 100);
  cache.set("a", "one");
  cache.set("b", "two");
  assert.equal(cache.get("a"), "one");
  cache.set("c", "three");
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), "one");
  assert.equal(cache.get("c"), "three");
  assert.equal(cache.size, 2);
});

test("bounded cache evicts entries until serialized byte budget is respected", () => {
  const cache = new BoundedCache<string>(10, 10, (value) => value.length);
  cache.set("a", "123456");
  cache.set("b", "789012");
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("b"), "789012");
  assert.equal(cache.bytes, 6);
});

test("replacing and deleting entries keep byte accounting exact", () => {
  const cache = new BoundedCache<string>(5, 20, (value) => value.length);
  cache.set("a", "1234");
  cache.set("b", "567");
  cache.set("a", "123456");
  assert.equal(cache.bytes, 9);
  assert.equal(cache.size, 2);
  assert.equal(cache.delete("b"), true);
  assert.equal(cache.delete("b"), false);
  assert.equal(cache.bytes, 6);
  cache.clear();
  assert.equal(cache.bytes, 0);
  assert.equal(cache.size, 0);
});

test("oversized entries are rejected without retaining stale values", () => {
  const cache = new BoundedCache<string>(5, 5, (value) => value.length);
  cache.set("a", "123");
  assert.equal(cache.set("a", "123456"), false);
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.bytes, 0);
});

test("cache validates configured capacity", () => {
  assert.throws(() => new BoundedCache(0, 10), RangeError);
  assert.throws(() => new BoundedCache(1, 0), RangeError);
});
