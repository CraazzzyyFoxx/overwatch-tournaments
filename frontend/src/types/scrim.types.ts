import type { Narrow, Schema } from "@/types/api";
import type { PickBanRuleset } from "@/types/tournament.types";

/**
 * One `PickBanConfig` a room authors for itself.
 *
 * Every field of the admin upsert except its scope: a room's config is always
 * pinned to the room's own stage with no round, and the server owns both — the
 * stage does not exist yet when this payload is built.
 */
type ScrimPoolConfigInput = Narrow<Schema<"tournament.ScrimPoolConfigInput">, { ruleset: PickBanRuleset }>;

/**
 * Where a room's pick-ban rules come from, discriminated on `source`.
 *
 * `copy` names a level of an existing tournament and lets the server resolve it
 * through the usual round > stage > tournament cascade, so the caller does not
 * have to know which level actually carries the config.
 */
export type ScrimPoolInput =
  | {
      source: "copy";
      tournament_id: number;
      /** Null copies whatever the tournament level resolves to. */
      stage_id: number | null;
      /** Null copies the stage level. Ignored without a `stage_id`. */
      round: number | null;
    }
  | { source: "custom"; configs: ScrimPoolConfigInput[] };

export type ScrimCreateInput = Narrow<
  Schema<"tournament.ScrimCreateRequest">,
  { team_names: [string, string]; pool: ScrimPoolInput }
>;

/**
 * Which rooms a list call asks for: the viewer's own, or every room of the
 * workspace (staff only — the server 403s a member without `match.result`).
 */
export type ScrimListScope = "mine" | "workspace";

export type ScrimRoom = Schema<"tournament.ScrimRoomRead">;
