import test from "node:test";
import assert from "node:assert/strict";
import { ASTRA_MODEL_ID, loadModelRegistry, resolveRequestedModel } from "./model-registry.js";

test("DeepAi exposes Astra 6.3 as its only model", () => {
  const registry = loadModelRegistry();
  assert.equal(registry.activeModel.id, ASTRA_MODEL_ID);
  assert.deepEqual(registry.models.map((item) => item.id), [ASTRA_MODEL_ID]);
});

test("environment overrides cannot add or switch models", () => {
  const registry = loadModelRegistry();
  assert.deepEqual(registry.models.map((item) => item.id), ["gpt-6.3-astra"]);
});

test("chat model resolution always selects Astra 6.3 and rejects other identifiers", () => {
  const registry = loadModelRegistry();
  assert.equal(resolveRequestedModel(registry).id, ASTRA_MODEL_ID);
  assert.equal(resolveRequestedModel(registry, ASTRA_MODEL_ID).id, ASTRA_MODEL_ID);
  assert.throws(() => resolveRequestedModel(registry, "provider/another-model"), /Astra 6.3 only/);
});
