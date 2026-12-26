export type ConfiguredModel = { id: string; label: string; enabled: true };
export type ModelRegistry = { activeModel: ConfiguredModel; models: ConfiguredModel[] };

export const ASTRA_MODEL_ID = "gpt-6.3-astra";
export const ASTRA_MODEL_LABEL = "Astra 6.3";

/** DeepAi intentionally supports exactly one model. Environment overrides are ignored. */
export function loadModelRegistry(): ModelRegistry {
  const activeModel: ConfiguredModel = { id: ASTRA_MODEL_ID, label: ASTRA_MODEL_LABEL, enabled: true };
  return { activeModel, models: [activeModel] };
}

export function resolveRequestedModel(_registry: ModelRegistry, requested?: string): ConfiguredModel {
  if (requested !== undefined && requested.trim() !== "" && requested !== ASTRA_MODEL_ID) {
    throw new Error("DeepAi supports Astra 6.3 only");
  }
  return { id: ASTRA_MODEL_ID, label: ASTRA_MODEL_LABEL, enabled: true };
}
