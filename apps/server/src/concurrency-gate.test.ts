import test from "node:test";
import assert from "node:assert/strict";
import { ConcurrencyGate } from "./concurrency-gate.js";

test("enforces the per-key generation limit", () => {
  const gate = new ConcurrencyGate(2, 10);
  const first = gate.acquire("user-a");
  const second = gate.acquire("user-a");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(gate.acquire("user-a"), { ok: false, reason: "per-key" });
  assert.equal(gate.getActive("user-a"), 2);
  assert.equal(gate.totalActive, 2);
  if (first.ok) first.release();
  if (second.ok) second.release();
  assert.equal(gate.totalActive, 0);
});

test("enforces a global limit across different keys", () => {
  const gate = new ConcurrencyGate(3, 2);
  const first = gate.acquire("user-a");
  const second = gate.acquire("user-b");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(gate.acquire("user-c"), { ok: false, reason: "global" });
  assert.equal(gate.totalActive, 2);
  if (first.ok) first.release();
  if (second.ok) second.release();
  assert.equal(gate.totalActive, 0);
});

test("release is idempotent and removes empty key counters", () => {
  const gate = new ConcurrencyGate(1, 1);
  const reservation = gate.acquire("user-a");
  assert.equal(reservation.ok, true);
  if (reservation.ok) {
    reservation.release();
    reservation.release();
  }
  assert.equal(gate.getActive("user-a"), 0);
  assert.equal(gate.totalActive, 0);
  const next = gate.acquire("user-b");
  assert.equal(next.ok, true);
  if (next.ok) next.release();
  assert.equal(gate.totalActive, 0);
});

test("rejects invalid limits", () => {
  assert.throws(() => new ConcurrencyGate(0, 1), RangeError);
  assert.throws(() => new ConcurrencyGate(1, Number.POSITIVE_INFINITY), RangeError);
});
