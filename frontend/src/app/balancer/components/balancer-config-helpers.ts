import type { BalancerConfig, BalancerConfigResponse } from "@/types/balancer.types";

export const CUSTOM_PRESET = "CUSTOM";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function sortJsonValue(value: unknown): JsonValue {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, nestedValue]) => nestedValue !== undefined && nestedValue !== null)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, sortJsonValue(nestedValue)])
    );
  }

  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }

  return null;
}

/** Drops empty values and turns a numeric input's raw string into a number.
 *
 * There is deliberately no key allowlist here: which knobs exist is the
 * backend's answer (`BalancerConfigResponse.fields`), and anything unknown that
 * slips through is dropped server-side by `normalize_config_payload`. The
 * allowlist this file used to carry was a third copy of that list and had
 * drifted from it in both directions. Every knob is numeric or boolean, so a
 * string here can only be a number input mid-edit.
 */
export function sanitizeBalancerConfig(config: BalancerConfig | null | undefined): BalancerConfig {
  if (!config) {
    return {};
  }

  const entries = Object.entries(config).flatMap(([key, value]) => {
    if (value === undefined || value === null) {
      return [];
    }

    if (typeof value === "string") {
      const trimmed = value.trim();
      const numeric = Number(trimmed);
      return trimmed !== "" && Number.isFinite(numeric) ? [[key, numeric]] : [];
    }

    return [[key, value]];
  });

  return Object.fromEntries(entries) as BalancerConfig;
}

function serializeBalancerConfig(config: BalancerConfig | null | undefined): string {
  return JSON.stringify(sortJsonValue(sanitizeBalancerConfig(config)));
}

export function areBalancerConfigsEqual(
  left: BalancerConfig | null | undefined,
  right: BalancerConfig | null | undefined
): boolean {
  return serializeBalancerConfig(left) === serializeBalancerConfig(right);
}

export function resolveInitialBalancerConfig(
  configData: BalancerConfigResponse,
  tournamentConfig: Record<string, unknown> | null | undefined
): BalancerConfig {
  return sanitizeBalancerConfig(
    (tournamentConfig as BalancerConfig | null | undefined) ?? configData.defaults
  );
}

/** The settings of one formation node: what the organizer is editing, over what the server holds. */
export type BalancerSettings = {
  draft: BalancerConfig;
  saved: BalancerConfig;
  preset: string;
  /** What "Cancel" in the settings goes back to: a preset picked in the header before opening them stays picked. */
  beforeEdit: { config: BalancerConfig; preset: string } | null;
};

export const EMPTY_SETTINGS: BalancerSettings = { draft: {}, saved: {}, preset: "DEFAULT", beforeEdit: null };

/** The server's config was read (again): it replaces the draft unless the draft holds unsaved edits. */
export function receiveSavedConfig(
  settings: BalancerSettings,
  config: BalancerConfig,
  preset: string
): BalancerSettings {
  const { draft, saved, beforeEdit } = settings;
  const isDirty = !areBalancerConfigsEqual(draft, saved);
  return {
    draft: isDirty ? draft : config,
    saved: config,
    preset: isDirty ? settings.preset : preset,
    // Cancelling an edit of the old saved config goes back to what is saved now.
    beforeEdit: beforeEdit && areBalancerConfigsEqual(beforeEdit.config, saved) ? { config, preset } : beforeEdit
  };
}

/** `config` over `defaults`, a role table cell by cell, as the server merges them. */
function overDefaults(defaults: BalancerConfig, config: BalancerConfig): BalancerConfig {
  const merged: Record<string, unknown> = { ...defaults };
  for (const [key, value] of Object.entries(config)) {
    const usual = merged[key];
    merged[key] =
      value && usual && typeof value === "object" && typeof usual === "object"
        ? overDefaults(usual as BalancerConfig, value as BalancerConfig)
        : value;
  }
  return merged as BalancerConfig;
}

/** The preset a config is, a knob either of them leaves out standing at its default. */
export function findMatchingPreset(
  config: BalancerConfig,
  presets: Record<string, BalancerConfig>,
  defaults: BalancerConfig = {}
): string | null {
  const full = overDefaults(defaults, sanitizeBalancerConfig(config));
  for (const [presetName, presetConfig] of Object.entries(presets)) {
    if (areBalancerConfigsEqual(full, overDefaults(defaults, presetConfig))) {
      return presetName;
    }
  }

  return null;
}

export function getRunConfig(
  draftConfig: BalancerConfig,
  configData: BalancerConfigResponse | undefined,
  selectedPreset: string
): BalancerConfig | undefined {
  const sanitizedDraft = sanitizeBalancerConfig(draftConfig);

  if (Object.keys(sanitizedDraft).length > 0) {
    return sanitizedDraft;
  }

  if (!configData) {
    return undefined;
  }

  if (selectedPreset !== CUSTOM_PRESET && configData.presets[selectedPreset]) {
    return sanitizeBalancerConfig(configData.presets[selectedPreset]);
  }

  return sanitizeBalancerConfig(configData.defaults);
}
