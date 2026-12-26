import test from "node:test";
import assert from "node:assert/strict";
import { loadModelRegistry, resolveRequestedModel } from "./model-registry.js";

test("uses the legacy configured model when no registry is supplied", () => {
  const result = loadModelRegistry(undefined, "provider/model-a");
  assert.deepEqual(result.activeModel, { id: "provider/model-a", label: "provider/model-a", enabled: true });
  assert.equal(result.models.length, 1);
});

test("loads enabled models and selects the configured default", () => {
  const result = loadModelRegistry(JSON.stringify([
    { id: "provider/model-a", label: "Model A" },
    { id: "provider/model-b", label: "Model B", enabled: true },
    { id: "provider/model-c", label: "Hidden", enabled: false }
  ]), "provider/model-a", "provider/model-b");
  assert.equal(result.activeModel.id, "provider/model-b");
  assert.deepEqual(result.models.map((item) => item.id), ["provider/model-a", "provider/model-b"]);
});

test("rejects malformed JSON and invalid registry shapes", () => {
  assert.throws(() => loadModelRegistry("{", "provider/model-a"), /valid JSON/);
  assert.throws(() => loadModelRegistry("{}", "provider/model-a"), /array/);
  assert.throws(() => loadModelRegistry("[]", "provider/model-a"), /1 to 20/);
});

test("rejects duplicate identifiers, invalid labels and disabled defaults", () => {
  assert.throws(() => loadModelRegistry(JSON.stringify([
    { id: "provider/model-a" }, { id: "provider/model-a" }
  ]), "provider/model-a"), /duplicate/);
  assert.throws(() => loadModelRegistry(JSON.stringify([
    { id: "provider/model-a", label: "" }
  ]), "provider/model-a"), /invalid label/);
  assert.throws(() => loadModelRegistry(JSON.stringify([
    { id: "provider/model-a", enabled: false }
  ]), "provider/model-a"), /at least one/);
  assert.throws(() => loadModelRegistry(JSON.stringify([
    { id: "provider/model-a" }
  ]), "provider/model-a", "provider/not-listed"), /must match an enabled model/);
});

test("rejects client-like or malformed model identifiers", () => {
  assert.throws(() => loadModelRegistry(JSON.stringify([
    { id: "provider/model-a?override=true" }
  ]), "provider/model-a"), /invalid model id/);
  assert.throws(() => loadModelRegistry(undefined, ""), /OPENAI_MODEL/);
});

test("resolves only enabled models and falls back to the configured default", () => {
  const registry = loadModelRegistry(JSON.stringify([
    { id: "provider/model-a", label: "Model A" },
    { id: "provider/model-b", label: "Model B" },
    { id: "provider/model-c", label: "Hidden", enabled: false }
  ]), "provider/model-a");
  assert.equal(resolveRequestedModel(registry).id, "provider/model-a");
  assert.equal(resolveRequestedModel(registry, "provider/model-b").id, "provider/model-b");
  assert.throws(() => resolveRequestedModel(registry, "provider/model-c"), /not enabled/);
  assert.throws(() => resolveRequestedModel(registry, "attacker/model"), /not enabled/);
});
