import type { useTranslations } from "next-intl";

import type {
  MappingCatalog,
  MappingFieldError,
  MappingTargetDef,
  MappingTargetGroup,
  MappingTargetState,
  ValueMapRow,
  ValueMappingState,
} from "@/types/balancer-admin.types";

// ---------------------------------------------------------------------------
// Shared display / error helpers
// ---------------------------------------------------------------------------

/** Render a parsed-field value (string/number/bool/object) as display text. */
export function formatParsedValue(value: unknown): string {
  if (value == null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Resolve a catalog target key from the nested parsed-fields response. */
export function parsedTargetValue(parsedFields: Record<string, unknown>, targetKey: string): unknown {
  const path =
    targetKey.endsWith(".division_input")
      ? targetKey.replace(/\.division_input$/, ".rank_value")
      : targetKey;
  let value: unknown = parsedFields;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/**
 * Dedupe header names the same way the backend does: the first occurrence keeps
 * its name, later duplicates get a `__N` suffix.
 */
export function dedupeHeaders(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((header) => {
    const count = seen.get(header) ?? 0;
    seen.set(header, count + 1);
    return count === 0 ? header : `${header}__${count}`;
  });
}

/** The `sheetsFeed.issues` translator: what the validator refuses, by its code. */
type IssueTranslator = ReturnType<typeof useTranslations<"sheetsFeed.issues">>;

/** The first refusal per target key, in the reader's language; a code with no translation keeps the server's text. */
export function toFieldErrors(errors: MappingFieldError[], t: IssueTranslator): Record<string, string> {
  const result: Record<string, string> = {};
  for (const error of errors) {
    if (error.target && !result[error.target]) {
      const code = error.code as Parameters<IssueTranslator>[0];
      result[error.target] = t.has(code) ? t(code, { column: error.column ?? "" }) : error.message;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Group ordering / labels
// ---------------------------------------------------------------------------

export const GROUP_ORDER: MappingTargetGroup[] = ["identity", "profile", "roles", "custom_fields"];

export const GROUP_LABELS: Record<MappingTargetGroup, string> = {
  identity: "identity",
  profile: "profile",
  roles: "roles",
  custom_fields: "customFields",
};

export const GROUP_DESCRIPTIONS: Record<MappingTargetGroup, string> = {
  identity: "identity",
  profile: "profile",
  roles: "roles",
  custom_fields: "customFields",
};

// ---------------------------------------------------------------------------
// Roles sub-grouping (driven by target key prefixes)
// ---------------------------------------------------------------------------

/**
 * One card of the roles group. The two fixed groups carry a message key; a role group (`roles.<code>.*`, one per
 * role of the owner game) carries the role code and is named by the owner's role name.
 */
export interface RoleSubgroup {
  id: string;
  role: string | null;
  labelKey: "sourceRoles" | "other" | null;
}

/** The sub-group a roles-group target belongs to, from its key. */
export function roleSubgroupOf(targetKey: string): RoleSubgroup {
  if (targetKey.startsWith("source_roles")) {
    return { id: "source_roles", role: null, labelKey: "sourceRoles" };
  }
  const [prefix, role] = targetKey.split(".");
  if (prefix === "roles" && role) {
    return { id: `role:${role}`, role, labelKey: null };
  }
  return { id: "other", role: null, labelKey: "other" };
}

/**
 * The role sub-groups present in the targets: the declared-roles columns first, then one group per owner role in
 * the catalog's own order (the game's declared role order), the rest last.
 */
export function orderedRoleSubgroups(targets: MappingTargetDef[]): RoleSubgroup[] {
  const byId = new Map<string, RoleSubgroup>();
  for (const target of targets) {
    const subgroup = roleSubgroupOf(target.key);
    if (!byId.has(subgroup.id)) byId.set(subgroup.id, subgroup);
  }
  const position = (subgroup: RoleSubgroup) => (subgroup.role !== null ? 1 : subgroup.id === "other" ? 2 : 0);
  return [...byId.values()].sort((left, right) => position(left) - position(right));
}

/** Targets grouped by top-level group, preserving catalog order within a group. */
export function targetsByGroup(catalog: MappingCatalog): Record<MappingTargetGroup, MappingTargetDef[]> {
  const grouped: Record<MappingTargetGroup, MappingTargetDef[]> = {
    identity: [],
    profile: [],
    roles: [],
    custom_fields: [],
  };
  for (const target of catalog.targets) {
    grouped[target.group].push(target);
  }
  return grouped;
}

// ---------------------------------------------------------------------------
// JSON builders (state -> backend payload). Built only at save/preview time.
// ---------------------------------------------------------------------------

type MappingTargetEntry =
  | { mode: "columns"; columns: string[]; parser?: string; is_list?: boolean }
  | { mode: "constant"; value: string; parser?: string };

/**
 * `mapping_config_json` shape. Includes an index signature so it remains
 * assignable to the `Record<string, unknown>` payload field on the inputs.
 */
export type MappingConfigJson = {
  targets: Record<string, MappingTargetEntry>;
} & Record<string, unknown>;

/**
 * Serialize the per-target UI state into `mapping_config_json`.
 * Disabled targets are omitted entirely. Constant entries carry `{mode,value}`;
 * column entries carry `{mode,columns}`. The parser is included when set.
 */
export function buildMappingConfigJson(state: Record<string, MappingTargetState>): MappingConfigJson {
  const targets: Record<string, MappingTargetEntry> = {};

  for (const [key, target] of Object.entries(state)) {
    if (target.mode === "disabled" || target.mode === "auto") {
      continue;
    }

    const parser = target.parser?.trim() ? target.parser.trim() : undefined;

    if (target.mode === "constant") {
      targets[key] = {
        mode: "constant",
        value: target.value ?? "",
        ...(parser ? { parser } : {}),
      };
      continue;
    }

    const columns = target.columns.filter((column) => column.length > 0);
    if (columns.length === 0) {
      // No columns chosen yet — treat as not-configured rather than emitting an
      // empty mapping the backend would reject.
      continue;
    }
    targets[key] = {
      mode: "columns",
      columns,
      ...(parser ? { parser } : {}),
      ...(target.is_list !== undefined ? { is_list: target.is_list } : {}),
    };
  }

  return { targets };
}

interface RoleSubroleEntry {
  role: string;
  subrole: string | null;
}

/** A role_subroles value can be a single entry or a list (multi-role mapping). */
type RoleSubroleValue = RoleSubroleEntry | RoleSubroleEntry[];

/**
 * `value_mapping_json` shape. Includes an index signature so it remains
 * assignable to the `Record<string, unknown>` payload field on the inputs.
 */
export type ValueMappingJson = {
  booleans: Record<string, boolean>;
  roles: Record<string, string>;
  subroles: Record<string, string>;
  role_subroles: Record<string, RoleSubroleValue>;
  divisions: Record<string, number>;
} & Record<string, unknown>;

const TRUTHY = new Set(["true", "1", "yes", "y", "on"]);

function rowsToBooleans(rows: ValueMapRow[]): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) {
      continue;
    }
    result[key] = TRUTHY.has(row.value.trim().toLowerCase());
  }
  return result;
}

function rowsToStrings(rows: ValueMapRow[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) {
      continue;
    }
    result[key] = row.value.trim();
  }
  return result;
}

function parseRoleSubroleEntry(raw: unknown): RoleSubroleEntry | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.role === "string") {
      return { role: obj.role, subrole: typeof obj.subrole === "string" ? obj.subrole : null };
    }
  }
  return null;
}

function rowsToRoleSubroles(rows: ValueMapRow[]): Record<string, RoleSubroleValue> {
  const result: Record<string, RoleSubroleValue> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    try {
      const parsed: unknown = JSON.parse(row.value);
      if (Array.isArray(parsed)) {
        const entries = parsed.map(parseRoleSubroleEntry).filter((e): e is RoleSubroleEntry => e !== null);
        if (entries.length > 0) result[key] = entries.length === 1 ? entries[0] : entries;
      } else {
        const entry = parseRoleSubroleEntry(parsed);
        if (entry) result[key] = entry;
      }
    } catch {
      // skip malformed rows
    }
  }
  return result;
}

function rowsToNumbers(rows: ValueMapRow[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const row of rows) {
    const key = row.key.trim();
    const rawValue = row.value.trim();
    const value = Number(rawValue);
    if (!key || !rawValue || !Number.isFinite(value)) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

/** Serialize the value-mapping editors into `value_mapping_json`. */
export function buildValueMappingJson(state: ValueMappingState): ValueMappingJson {
  return {
    booleans: rowsToBooleans(state.booleans),
    roles: rowsToStrings(state.roles),
    subroles: rowsToStrings(state.subroles),
    role_subroles: rowsToRoleSubroles(state.role_subroles),
    divisions: rowsToNumbers(state.divisions),
  };
}
