import test from "node:test";
import assert from "node:assert/strict";
import { withTransaction, type TransactionClient } from "./database-transaction.js";

function fakeClient(options: {
  failAt?: "begin" | "operation" | "commit" | "rollback";
  calls?: string[];
} = {}) {
  const calls = options.calls ?? [];
  let released = false;
  const client: TransactionClient = {
    async query(sql) {
      calls.push(sql);
      if ((options.failAt === "begin" && sql === "BEGIN") ||
          (options.failAt === "commit" && sql === "COMMIT") ||
          (options.failAt === "rollback" && sql === "ROLLBACK")) {
        throw new Error(`failed: ${sql}`);
      }
    },
    release() { released = true; calls.push("RELEASE"); }
  };
  return { client, calls, wasReleased: () => released };
}

test("commits successful work and releases the client", async () => {
  const fake = fakeClient();
  const result = await withTransaction(fake.client, async () => {
    fake.calls.push("WORK");
    return 42;
  });
  assert.equal(result, 42);
  assert.deepEqual(fake.calls, ["BEGIN", "WORK", "COMMIT", "RELEASE"]);
  assert.equal(fake.wasReleased(), true);
});

test("rolls back failed work and releases the client", async () => {
  const fake = fakeClient();
  await assert.rejects(withTransaction(fake.client, async () => {
    fake.calls.push("WORK");
    throw new Error("write failed");
  }), /write failed/);
  assert.deepEqual(fake.calls, ["BEGIN", "WORK", "ROLLBACK", "RELEASE"]);
  assert.equal(fake.wasReleased(), true);
});

test("releases the client when BEGIN fails", async () => {
  const fake = fakeClient({ failAt: "begin" });
  await assert.rejects(withTransaction(fake.client, async () => undefined), /failed: BEGIN/);
  assert.deepEqual(fake.calls, ["BEGIN", "ROLLBACK", "RELEASE"]);
  assert.equal(fake.wasReleased(), true);
});

test("preserves the original error when rollback also fails", async () => {
  const fake = fakeClient({ failAt: "rollback" });
  await assert.rejects(withTransaction(fake.client, async () => {
    throw new Error("original failure");
  }), /original failure/);
  assert.equal(fake.wasReleased(), true);
});

test("rolls back and releases when COMMIT fails", async () => {
  const fake = fakeClient({ failAt: "commit" });
  await assert.rejects(withTransaction(fake.client, async () => undefined), /failed: COMMIT/);
  assert.deepEqual(fake.calls, ["BEGIN", "COMMIT", "ROLLBACK", "RELEASE"]);
  assert.equal(fake.wasReleased(), true);
});
