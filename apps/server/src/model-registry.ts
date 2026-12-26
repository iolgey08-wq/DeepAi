export type ConfiguredModel = {
  id: string;
  label: string;
  enabled: boolean;
};

export type ModelRegistry = {
  activeModel: ConfiguredModel;
  models: ConfiguredModel[];
};

const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;

export function loadModelRegistry(
  rawRegistry: string | undefined,
  fallbackModel: string,
  requestedDefault?: string
): ModelRegistry {
  if (!modelIdPattern.test(fallbackModel)) {
    throw new Error("OPENAI_MODEL must be a valid provider model identifier");
  }

  let entries: unknown;
  if (rawRegistry?.trim()) {
    try {
      entries = JSON.parse(rawRegistry);
    } catch {
      throw new Error("DEEPAI_MODEL_REGISTRY must contain valid JSON");
    }
  } else {
    entries = [{ id: fallbackModel, label: fallbackModel, enabled: true }];
  }

  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 20) {
    throw new Error("DEEPAI_MODEL_REGISTRY must be an array containing 1 to 20 models");
  }

  const seen = new Set<string>();
  const models = entries.map((entry, index): ConfiguredModel => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`DEEPAI_MODEL_REGISTRY entry ${index + 1} must be an object`);
    }
    const candidate = entry as Record<string, unknown>;
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    const label = typeof candidate.label === "string" ? candidate.label.trim() : id;
    const enabled = candidate.enabled === undefined ? true : candidate.enabled;
    if (!modelIdPattern.test(id)) throw new Error(`DEEPAI_MODEL_REGISTRY entry ${index + 1} has an invalid model id`);
    if (seen.has(id)) throw new Error(`DEEPAI_MODEL_REGISTRY contains duplicate model id: ${id}`);
    if (!label || label.length > 80) throw new Error(`DEEPAI_MODEL_REGISTRY entry ${index + 1} has an invalid label`);
    if (typeof enabled !== "boolean") throw new Error(`DEEPAI_MODEL_REGISTRY entry ${index + 1} enabled must be boolean`);
    seen.add(id);
    return { id, label, enabled };
  });

  const enabledModels = models.filter((item) => item.enabled);
  if (enabledModels.length === 0) throw new Error("DEEPAI_MODEL_REGISTRY must enable at least one model");
  const defaultId = requestedDefault?.trim() || enabledModels[0].id;
  const activeModel = enabledModels.find((item) => item.id === defaultId);
  if (!activeModel) throw new Error("DEEPAI_DEFAULT_MODEL must match an enabled model in DEEPAI_MODEL_REGISTRY");

  return { activeModel, models: enabledModels };
}

export function resolveRequestedModel(registry: ModelRegistry, requested?: string): ConfiguredModel {
  if (requested === undefined || requested.trim() === "") return registry.activeModel;
  const selected = registry.models.find((item) => item.id === requested);
  if (!selected) throw new Error("Requested model is not enabled in the server registry");
  return selected;
}
