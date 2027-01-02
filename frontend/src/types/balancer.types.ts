import type { Narrow, Schema } from "@/types/api";

export type PlayerData = Schema<"balancer.PlayerData">;

export type FeasibilityReport = Schema<"balancer.FeasibilityReport">;

export type Statistics = Schema<"balancer.Statistics">;

export type BalanceResponse = Narrow<
  Schema<"balancer.BalanceResponse">,
  { applied_config: BalancerConfig | null }
>;

/** A balancer config: knob values keyed by knob name.
 *
 * Deliberately not a closed list of fields. Knobs are declared in exactly one
 * place -- `AlgorithmConfig` on the backend -- and reach the client as
 * `BalancerConfigResponse.fields`, which is what the drawer renders. A second
 * hand-maintained copy here only ever drifted: it still listed two weights the
 * cost function stopped reading (`intra_team_variance_weight`,
 * `role_spread_weight`) and was missing `team_max_pain_weight` and
 * `time_limit_ms`, so the drawer offered those two and the client stripped them
 * back out before the request. */
export type BalancerConfig = Record<string, BalancerConfigValue>;

/** Per-role knob values of a `roles` field: role code -> column key -> number.
 * Always a PARTIAL override -- the server merges it field by field over its own
 * `role_settings` defaults, so a stored row never freezes today's numbers. */
export type BalancerRoleSettings = Record<string, Record<string, number>>;

/** A knob value on the wire, or the raw string a number input holds mid-edit;
 * `sanitizeBalancerConfig` coerces that back to a number. */
export type BalancerConfigValue =
  | number
  | boolean
  | string
  | Record<string, number>
  | BalancerRoleSettings
  | null
  | undefined;

/** Widget the drawer renders for a knob; mirrors the backend's `ConfigControl`. */
type BalancerConfigFieldType = "boolean" | "float" | "integer" | "slider" | "roles" | "open_slot";

/** One numeric column of a `roles` table; its limits are the cell's limits. */
interface BalancerConfigColumn {
  key: string;
  label: string;
  description: string;
  limits?: { min: number; max: number } | null;
}

export type BalancerConfigField = {
  key: string;
  label: string;
  description: string;
  type: BalancerConfigFieldType;
  group: "Algorithm" | "Quality weights" | "Strategy" | "Solver output";
  default: BalancerConfigValue;
  limits?: { min: number; max: number } | null;
  /** Only on a `roles` field: the columns each role row gets an input for. */
  columns?: BalancerConfigColumn[] | null;
};

export type BalanceJobResult = Narrow<
  Schema<"balancer.BalanceJobResult">,
  { variants: BalanceResponse[] }
>;

export type BalancerConfigResponse = Narrow<
  Schema<"balancer.BalancerConfigResponse">,
  {
    defaults: BalancerConfig;
    limits: Record<string, { min: number; max: number }>;
    presets: Record<string, BalancerConfig>;
    fields: BalancerConfigField[];
  }
>;

export type BalanceJobCreateResponse = Schema<"balancer.CreateJobResponse">;

export type BalanceJobStatusResponse = Schema<"balancer.JobStatusResponse">;
