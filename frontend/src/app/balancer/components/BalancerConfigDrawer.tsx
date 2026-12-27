"use client";

import { Fragment, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { RankCrest } from "@/components/RankCrest";
import { NumberInput } from "@/components/ui/number-input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { getDivisionLabel, resolveDivisionFromRank, sortTiersAscending } from "@/lib/divisions/grid";
import type { RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type {
  BalancerConfig,
  BalancerConfigField,
  BalancerConfigValue,
  BalancerRoleSettings,
} from "@/types/balancer.types";
import type { DivisionGrid } from "@/types/workspace.types";

type TabId = "main" | "even" | "comfort" | "search";

/** Which knob stands where: a tab holds sections, a section without a name has no heading. */
const TABS = [
  {
    id: "main",
    sections: [
      [
        null,
        [
          "rank_comfort_tilt",
          "max_result_variants",
          "use_captains",
          "low_rank_threshold",
          "low_rank_collision_weight",
        ],
      ],
    ],
  },
  {
    id: "even",
    sections: [
      [
        "betweenTeams",
        [
          "average_mmr_balance_weight",
          "team_total_balance_weight",
          "max_team_gap_weight",
          "role_line_balance_weight",
          "effective_total_std_weight",
        ],
      ],
      ["insideTeam", ["intra_team_std_weight", "internal_role_spread_weight"]],
      ["roles", ["role_settings", "open_slot_settings"]],
    ],
  },
  {
    id: "comfort",
    sections: [
      [
        null,
        [
          "role_discomfort_weight",
          "max_role_discomfort_weight",
          "team_max_pain_weight",
          "sub_role_collision_weight",
        ],
      ],
    ],
  },
  {
    id: "search",
    sections: [
      [
        "volume",
        ["time_limit_ms", "generation_count", "population_size", "island_count", "polish_max_passes"],
      ],
      ["stop", ["convergence_patience", "convergence_epsilon", "stagnation_kick_patience"]],
      [
        "change",
        [
          "mutation_rate",
          "mutation_rate_min",
          "mutation_rate_max",
          "mutation_strength",
          "crossover_rate",
          "greedy_seed_count",
        ],
      ],
    ],
  },
] as const satisfies ReadonlyArray<{
  id: TabId;
  sections: ReadonlyArray<readonly [string | null, readonly string[]]>;
}>;
const PLACED = new Set<string>(TABS.flatMap((tab) => tab.sections.flatMap(([, keys]) => [...keys])));

/** Where a knob this page does not know yet goes, by the group the server puts it in. */
const GROUP_TAB: Record<BalancerConfigField["group"], TabId> = {
  Algorithm: "search",
  "Quality weights": "even",
  Strategy: "search",
  "Solver output": "main",
};

/** What "how thorough" sets together. `COMBINED` is the standard weights with the thorough search. */
const SEARCH_KEYS = [
  "population_size",
  "generation_count",
  "mutation_rate",
  "mutation_strength",
  "convergence_patience",
  "mutation_rate_min",
  "mutation_rate_max",
  "island_count",
  "polish_max_passes",
  "stagnation_kick_patience",
];
const THOROUGH_PRESET = "COMBINED";

/** The solver scales the pool so that its best rank is this (`rating_scale_ceiling`), and reads the threshold after. */
const RANK_CEILING = 3500;

/** A weight means nothing by itself, only against its default: each level is a share of it. */
const WEIGHT_LEVELS = [
  ["off", 0],
  ["weak", 0.5],
  ["normal", 1],
  ["strong", 2],
  ["max", 4],
] as const;

/** The level an exact weight reads as: the nearest one, by ratio. */
export function weightLevel(value: number, defaultValue: number): (typeof WEIGHT_LEVELS)[number][0] {
  const ratio = value / defaultValue;
  if (ratio <= 0) return "off";
  if (ratio < Math.SQRT1_2) return "weak";
  if (ratio < Math.SQRT2) return "normal";
  return ratio < 2 * Math.SQRT2 ? "strong" : "max";
}

type BalancerConfigDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fields: BalancerConfigField[];
  config: BalancerConfig;
  /** The server's ready-made sets, and those of them the organizer may pick. */
  presets: Record<string, BalancerConfig>;
  presetOptions: string[];
  selectedPreset: string;
  selectedPresetLabel: string;
  onSelectPreset: (preset: string) => void;
  dirty: boolean;
  saving: boolean;
  onChange: (patch: BalancerConfig) => void;
  onSave: () => void;
  onReset: () => void;
  /** Closes the drawer and takes back what was changed since it opened. */
  onCancel: () => void;
  /** Slot codes of the tournament's roster shape: the roles a `roles` table
   *  offers a row for. `null` until the shape is known -- then every role the
   *  backend declares gets a row, which is also what a shapeless run uses. */
  roleCodes?: string[] | null;
  /** The tournament owner's role dictionary: the names the role rows are labelled with. */
  ontology?: RoleOntology | null;
  /** The tournament's grid: the low-rank threshold is shown as the division it falls in. */
  divisionGrid: DivisionGrid;
  /** The best rank in the pool, or 0: what the low-rank threshold is counted from. */
  topRank: number;
};

/** A knob's or a role column's catalog copy, keyed like the server row; one the
 * catalog does not know yet keeps the server's own English. */
function useKnobCopy() {
  const t = useTranslations("balancerTool.playerEdit.config");
  return (kind: "fields" | "columns", key: string, part: "label" | "description", fallback: string) => {
    const id = `${kind}.${key}.${part}` as "fields.population_size.label";
    return t.has(id) ? t(id) : fallback;
  };
}

/** Role rows in the roster vocabulary's order, anything newer appended as it
 * came. The roster shape decides WHICH roles get a row; without one, every
 * role the backend declares in its `role_settings` default does. A role left
 * out still keeps whatever this tournament stored for it -- the table only
 * stops showing it, it never rewrites it. */
function roleRowOrder(defaults: BalancerRoleSettings, roleCodes?: string[] | null): string[] {
  return Object.keys(defaults).filter((code) => roleCodes == null || roleCodes.includes(code));
}

/** Only the cells moved off their default travel. The server merges a stored
 * row field by field over its own defaults, so sending back a full copy would
 * pin today's numbers to this tournament forever. */
function minimalRoleOverrides(
  value: BalancerRoleSettings,
  defaults: BalancerRoleSettings
): BalancerRoleSettings | undefined {
  const overrides: BalancerRoleSettings = {};

  for (const [role, row] of Object.entries(value)) {
    const changed = Object.fromEntries(
      Object.entries(row ?? {}).filter(
        ([column, cell]) => typeof cell === "number" && cell !== defaults[role]?.[column]
      )
    );
    if (Object.keys(changed).length > 0) {
      overrides[role] = changed;
    }
  }

  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

/** One row per role, one numeric input per declared column. An empty cell is
 * not an empty value: it falls back to the role's default, which is also what
 * clearing one means. */
function ConfigRolesTable({
  field,
  value,
  roleCodes,
  ontology,
  onChange,
}: Readonly<{
  field: BalancerConfigField;
  value: BalancerConfigValue;
  roleCodes?: string[] | null;
  ontology?: RoleOntology | null;
  onChange: (value: BalancerConfigValue) => void;
}>) {
  const slotLabel = useSlotLabel(ontology);
  const knobCopy = useKnobCopy();
  const defaults = (field.default ?? {}) as BalancerRoleSettings;
  const overrides = (value ?? {}) as BalancerRoleSettings;
  const columns = field.columns ?? [];
  const roles = roleRowOrder(defaults, roleCodes);

  const setCell = (role: string, column: string, next: number | null) => {
    const merged = {
      ...overrides,
      [role]: { ...overrides[role], [column]: next ?? defaults[role]?.[column] },
    };
    onChange(minimalRoleOverrides(merged, defaults));
  };

  return (
    <div
      className="grid gap-2"
      style={{ gridTemplateColumns: `minmax(0,1fr) repeat(${columns.length}, minmax(4.5rem,9rem))` }}
    >
      <div />
      {columns.map((column) => (
        <div
          key={column.key}
          title={knobCopy("columns", column.key, "description", column.description)}
          className="text-caption font-medium text-[color:var(--aqt-fg-muted)]"
        >
          {knobCopy("columns", column.key, "label", column.label)}
          <p className="hidden text-label font-normal text-[color:var(--aqt-fg-dim)] sm:block">
            {knobCopy("columns", column.key, "description", column.description)}
          </p>
        </div>
      ))}
      {roles.map((role) => (
        <Fragment key={role}>
          <div className="self-center text-sm text-[color:var(--aqt-fg)]">
            {slotLabel(role)}
          </div>
          {columns.map((column) => (
            <NumberInput
              key={column.key}
              id={`config-${field.key}-${role}-${column.key}`}
              aria-label={`${slotLabel(role)} ${knobCopy("columns", column.key, "label", column.label)}`}
              value={overrides[role]?.[column.key] ?? defaults[role]?.[column.key] ?? null}
              onValueChange={(next) => setCell(role, column.key, next)}
              min={column.limits?.min}
              max={column.limits?.max}
              size="sm"
              className={cn(
                "text-right",
                (overrides[role]?.[column.key] ?? defaults[role]?.[column.key]) !== defaults[role]?.[column.key] &&
                  "border-[color:var(--aqt-teal)]"
              )}
            />
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** How many numbers of a knob differ from their defaults: a role table has many. */
function changedCount(field: BalancerConfigField, value: BalancerConfigValue): number {
  if (value === null || value === undefined) return 0;
  if (field.type !== "roles" && field.type !== "open_slot") return value === field.default ? 0 : 1;
  const rows = (field.type === "roles" ? value : { row: value }) as BalancerRoleSettings;
  const defaults = (field.type === "roles" ? field.default : { row: field.default }) as BalancerRoleSettings;
  return Object.values(minimalRoleOverrides(rows, defaults) ?? {}).reduce(
    (sum, row) => sum + Object.keys(row).length,
    0
  );
}

function ConfigFieldControl({
  field,
  value,
  label,
  invalid,
  roleCodes,
  ontology,
  divisionGrid,
  topRank,
  onChange,
}: Readonly<{
  field: BalancerConfigField;
  value: BalancerConfigValue;
  label: string;
  invalid: boolean;
  roleCodes?: string[] | null;
  ontology?: RoleOntology | null;
  divisionGrid: DivisionGrid;
  topRank: number;
  onChange: (value: BalancerConfigValue) => void;
}>) {
  const t = useTranslations("balancerTool.playerEdit.config");
  if (field.type === "boolean") {
    return (
      <Switch id={`config-${field.key}`} aria-label={label} checked={Boolean(value)} onCheckedChange={onChange} />
    );
  }

  if (field.type === "roles") {
    return (
      <ConfigRolesTable field={field} value={value} roleCodes={roleCodes} ontology={ontology} onChange={onChange} />
    );
  }

  if (field.type === "open_slot") {
    return (
      <ConfigRolesTable
        field={{ ...field, default: { flex: field.default as Record<string, number> } }}
        value={value == null ? null : ({ flex: value } as BalancerConfigValue)}
        roleCodes={null}
        ontology={ontology}
        onChange={(next) => onChange((next as BalancerRoleSettings | undefined)?.flex ?? null)}
      />
    );
  }

  const numeric = typeof value === "number" ? value : null;

  if (field.type === "slider") {
    const shown = numeric ?? Number(field.default ?? 0);
    return (
      <div className="flex w-full flex-col gap-2 sm:w-80">
        <Slider
          aria-label={label}
          min={field.limits?.min ?? 0}
          max={field.limits?.max ?? 1}
          step={0.05}
          value={[shown]}
          onValueChange={(next) => onChange(next[0])}
        />
        <div className="flex justify-between text-label text-[color:var(--aqt-fg-dim)]">
          <span>{t("balance")}</span>
          <span className="tabular-nums text-[color:var(--aqt-fg-muted)]">{shown.toFixed(2)}</span>
          <span>{t("comfort")}</span>
        </div>
      </div>
    );
  }

  const isLowRank = field.key === "low_rank_threshold";
  // Milliseconds are set in seconds, and the solver's scale of ranks in the ranks of this pool.
  const scale = field.key === "time_limit_ms" ? 1000 : isLowRank && topRank > 0 ? RANK_CEILING / topRank : 1;
  // Stored whole, a rank comes back a point off: fives hide that.
  const shown =
    numeric === null ? null : isLowRank && scale !== 1 ? Math.round(numeric / scale / 5) * 5 : numeric / scale;
  const number = (
    <NumberInput
      id={`config-${field.key}`}
      aria-label={label}
      aria-invalid={invalid || undefined}
      title={
        field.limits
          ? t("limit", { min: String(field.limits.min / scale), max: String(Math.round(field.limits.max / scale)) })
          : undefined
      }
      value={shown}
      onValueChange={(next) => {
        // Emptied to type another: the switch turns it off, not the field.
        if (isLowRank && !next) return;
        onChange(next === null ? null : scale === 1 ? next : Math.round(next * scale));
      }}
      min={field.limits ? field.limits.min / scale : undefined}
      max={field.limits ? field.limits.max / scale : undefined}
      integer={field.type === "integer" && (scale === 1 || isLowRank)}
      size="sm"
      className="w-20 text-right"
    />
  );

  if (isLowRank) {
    const threshold = shown ?? 0;
    const tiers = sortTiersAscending(divisionGrid);
    return (
      <div className="flex items-center gap-3">
        {threshold > 0 ? (
          <span className="flex items-center gap-2 text-caption text-[color:var(--aqt-fg-muted)]">
            <RankCrest rank={threshold} grid={divisionGrid} size={20} tooltip={false} />
            {getDivisionLabel(divisionGrid, resolveDivisionFromRank(divisionGrid, threshold))}
            {number}
          </span>
        ) : null}
        <Switch
          aria-label={label}
          checked={threshold > 0}
          // The bottom quarter of the ladder to begin with.
          onCheckedChange={(on) =>
            onChange(on ? Math.max(1, Math.round((tiers[Math.floor(tiers.length / 4)]?.rank_min ?? 0) * scale)) : 0)
          }
        />
      </div>
    );
  }

  const usual = field.default;
  if (field.key.endsWith("_weight") && typeof usual === "number" && usual > 0) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          size="sm"
          aria-label={label}
          value={weightLevel(numeric ?? usual, usual)}
          onValueChange={(level) => {
            const factor = WEIGHT_LEVELS.find(([id]) => id === level)?.[1] ?? 1;
            onChange(Number((usual * factor).toFixed(4)));
          }}
        >
          {WEIGHT_LEVELS.map(([id]) => (
            <ToggleGroupItem key={id} value={id} className="px-2.5 max-sm:px-1.5">
              {t(`levels.${id}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {number}
      </div>
    );
  }

  return number;
}

/** One setting: what it does in plain words on the left, its control on the right or, for a table, below. */
function SettingRow({
  title,
  description,
  note,
  stacked = false,
  children,
}: Readonly<{ title: string; description: string; note?: ReactNode; stacked?: boolean; children: ReactNode }>) {
  return (
    <div
      className={cn(
        "grid items-center gap-x-5 gap-y-3 border-b border-[color:var(--aqt-border)] py-3",
        !stacked && "sm:grid-cols-[minmax(0,1fr)_auto]"
      )}
    >
      <div>
        <div className="text-sm font-medium text-[color:var(--aqt-fg)]">{title}</div>
        <p className="mt-0.5 max-w-prose text-caption text-[color:var(--aqt-fg-dim)]">{description}</p>
        {note}
      </div>
      {children}
    </div>
  );
}

export function BalancerConfigDrawer({
  open,
  onOpenChange,
  fields,
  config,
  presets,
  presetOptions,
  selectedPreset,
  selectedPresetLabel,
  onSelectPreset,
  dirty,
  saving,
  onChange,
  onSave,
  onReset,
  onCancel,
  roleCodes,
  ontology,
  divisionGrid,
  topRank,
}: Readonly<BalancerConfigDrawerProps>) {
  const t = useTranslations("balancerTool.playerEdit.config");
  const tPage = useTranslations("balancerTool.page");
  const tCommon = useTranslations("common");
  const knobCopy = useKnobCopy();
  const [tab, setTab] = useState<TabId>("main");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();

  const byKey = new Map(fields.map((field) => [field.key, field]));
  const valueOf = (key: string, from = config) => from[key] ?? byKey.get(key)?.default;
  const rateMin = valueOf("mutation_rate_min");
  const rateMax = valueOf("mutation_rate_max");
  // Each number is held within its own limits by its field; this is the one rule between two of them.
  const isRateWrong = typeof rateMin === "number" && typeof rateMax === "number" && rateMin > rateMax;

  const tabs = TABS.map(({ id, sections }) => {
    const known = sections.map(([heading, keys]) => ({
      heading: heading as "roles" | null,
      fields: keys.flatMap((key) => byKey.get(key) ?? []),
    }));
    const fresh = fields.filter((field) => !PLACED.has(field.key) && GROUP_TAB[field.group] === id);
    const all = [...known, { heading: null, fields: fresh }].filter((section) => section.fields.length > 0);
    return {
      id,
      sections: all,
      changed: all
        .flatMap((section) => section.fields)
        .reduce((sum, field) => sum + changedCount(field, config[field.key]), 0),
    };
  }).filter((item) => item.id === "main" || item.sections.length > 0);

  const setting = (field: BalancerConfigField) => {
    // How hard to keep apart the players a threshold of zero does not pick.
    if (field.key === "low_rank_collision_weight" && !valueOf("low_rank_threshold")) return null;
    const label = knobCopy("fields", field.key, "label", field.label);
    const isTable = field.type === "roles" || field.type === "open_slot";
    const changed = changedCount(field, config[field.key]);
    const invalid = isRateWrong && (field.key === "mutation_rate_min" || field.key === "mutation_rate_max");
    const usual = field.key === "time_limit_ms" ? Number(field.default) / 1000 : field.default;
    const usualText =
      typeof usual === "boolean" || (field.key === "low_rank_threshold" && usual === 0)
        ? t(usual ? "on" : "off")
        : String(usual);
    return (
      <SettingRow
        key={field.key}
        title={label}
        description={knobCopy("fields", field.key, "description", field.description)}
        stacked={isTable}
        note={
          <>
            {invalid ? <p className="mt-1 text-label text-[color:var(--aqt-live)]">{t("rateOrder")}</p> : null}
            {changed > 0 ? (
              <p className="mt-1 flex flex-wrap gap-x-2 text-label text-[color:var(--aqt-teal)]">
                {isTable ? t("changedCount", { count: changed }) : t("changed", { value: usualText })}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  className="text-label underline"
                  aria-label={t("restoreNamed", { name: label })}
                  onClick={() => onChange({ [field.key]: isTable ? null : field.default })}
                >
                  {t("restore")}
                </Button>
              </p>
            ) : null}
          </>
        }
      >
        <ConfigFieldControl
          field={field}
          value={config[field.key] ?? field.default}
          label={label}
          invalid={invalid}
          roleCodes={roleCodes}
          ontology={ontology}
          divisionGrid={divisionGrid}
          topRank={topRank}
          onChange={(next) => onChange({ [field.key]: next })}
        />
      </SettingRow>
    );
  };

  const searchFields = SEARCH_KEYS.flatMap((key) => byKey.get(key) ?? []);
  const thorough = presets[THOROUGH_PRESET];
  const matches = (from: BalancerConfig) =>
    searchFields.every(({ key }) => valueOf(key) === valueOf(key, from));
  const effort = matches({}) ? "usual" : thorough && matches(thorough) ? "thorough" : "own";
  const setEffort = (next: string) => {
    if (next === "own") {
      setTab("search");
      return;
    }
    const from = next === "thorough" ? thorough! : {};
    onChange(Object.fromEntries(searchFields.map(({ key }) => [key, valueOf(key, from)])));
  };

  const main = (
    <>
      {presetOptions.length > 0 ? (
        <section className="mb-2">
          <h3 className="text-caption font-semibold text-[color:var(--aqt-fg-muted)]">{t("presets")}</h3>
          <ToggleGroup
            variant="card"
            aria-label={t("presets")}
            // None of them is on: the group then keeps its first one reachable by Tab.
            value={selectedPreset in presets ? selectedPreset : ""}
            onValueChange={onSelectPreset}
            className="mt-2 sm:grid-cols-2"
          >
            {presetOptions
              .filter((preset) => preset in presets)
              .map((preset) => {
                // A server preset the catalog does not name reads as its key.
                const name = `presets.${preset}` as "presets.DEFAULT";
                const hint = `presetHints.${preset}` as "presetHints.DEFAULT";
                return (
                  <ToggleGroupItem key={preset} value={preset}>
                    <span className="font-semibold text-[color:var(--aqt-fg)]">
                      {tPage.has(name) ? tPage(name) : preset}
                    </span>
                    {tPage.has(hint) ? <span className="text-caption">{tPage(hint)}</span> : null}
                  </ToggleGroupItem>
                );
              })}
          </ToggleGroup>
          {selectedPreset in presets ? null : (
            <p className="mt-2 text-caption text-[color:var(--aqt-amber)]">{t("ownPreset")}</p>
          )}
        </section>
      ) : null}
      {thorough && searchFields.length > 0 ? (
        <SettingRow title={t("effort.label")} description={t("effort.description")}>
          <ToggleGroup size="sm" aria-label={t("effort.label")} value={effort} onValueChange={setEffort}>
            {(["usual", "thorough", "own"] as const).map((id) => (
              <ToggleGroupItem key={id} value={id}>
                {t(`effort.${id}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingRow>
      ) : null}
    </>
  );

  const found = tabs
    .map((item) => ({
      ...item,
      rows: item.sections
        .flatMap((section) => section.fields)
        .filter((field) =>
          `${knobCopy("fields", field.key, "label", field.label)} ${knobCopy("fields", field.key, "description", field.description)}`
            .toLowerCase()
            .includes(query)
        ),
    }))
    .filter(({ rows }) => rows.length > 0);
  const close = (next: boolean) => {
    // The answer to a save replaces the draft, and a run saves whatever the draft holds, contradictions included.
    if (saving) return;
    if (!next && isRateWrong) onCancel();
    else onOpenChange(next);
  };
  const active = tabs.find((item) => item.id === tab) ?? tabs[0]!;
  const heading = "mt-5 text-caption font-semibold text-[color:var(--aqt-fg-muted)] first:mt-0";

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent variant="panel" className="w-full sm:max-w-[800px]">
        <SheetHeader variant="panel">
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{t("description", { preset: selectedPresetLabel })}</SheetDescription>
        </SheetHeader>

        <Tabs
          value={query ? "" : active.id}
          onValueChange={(next) => {
            setSearch("");
            setTab(next as TabId);
          }}
          inert={saving}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex items-center gap-x-4 gap-y-2 px-5 pt-3 max-sm:flex-col max-sm:items-stretch">
            <TabsList className="min-w-0 sm:flex-1">
              {tabs.map(({ id, changed }) => (
                <TabsTrigger key={id} value={id} badge={changed > 0 ? changed : undefined}>
                  {t(`tabs.${id}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            <SearchField
              containerClassName="w-full sm:w-44"
              value={search}
              onValueChange={setSearch}
              label={t("searchLabel")}
              placeholder={t("searchLabel")}
              autoComplete="off"
            />
          </div>

          {/* Keyed: another tab opens at its top. */}
          <TabsContent
            key={query ? "" : active.id}
            value={query ? "" : active.id}
            className="mt-0 min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {query ? (
              found.length > 0 ? (
                found.map(({ id, rows }) => (
                  <Fragment key={id}>
                    <h3 className={heading}>{t(`tabs.${id}`)}</h3>
                    {rows.map(setting)}
                  </Fragment>
                ))
              ) : (
                <p className="py-8 text-center text-sm text-[color:var(--aqt-fg-dim)]">{t("noMatch")}</p>
              )
            ) : (
              <>
                {active.id === "main" ? (
                  main
                ) : (
                  <p className="mb-3 max-w-prose text-caption text-[color:var(--aqt-fg-muted)]">
                    {t(`leads.${active.id}`)}
                  </p>
                )}
                {active.sections.map((section) => (
                  <Fragment key={section.fields[0]!.key}>
                    {section.heading ? <h3 className={heading}>{t(`sections.${section.heading}`)}</h3> : null}
                    {section.fields.map(setting)}
                  </Fragment>
                ))}
              </>
            )}
          </TabsContent>
        </Tabs>

        <SheetFooter variant="panel">
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div role="status" className="text-label text-[color:var(--aqt-fg-dim)]">
              {isRateWrong ? t("invalid") : dirty ? t("unsaved") : t("saved")}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="ghost" onClick={onReset} disabled={saving}>
                {t("resetAll")}
              </Button>
              <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
                {tCommon("cancel")}
              </Button>
              <Button type="button" onClick={onSave} disabled={!dirty || saving || isRateWrong}>
                {t("save")}
              </Button>
            </div>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
