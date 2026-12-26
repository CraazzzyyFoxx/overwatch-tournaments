import type { InternalBalancePayload } from "@/types/balancer-admin.types";

import { calculateTeamAverageFromPayload } from "./balancer-page-helpers";

/**
 * What one balance is weighed against another by. Less is better in every figure, and every figure still holds after a
 * player is moved by hand. The solver's own score is not here: it is measured against the other solutions of its run,
 * so it says nothing across runs, and nothing about a balance edited since.
 */
export type BalanceFigures = {
  deviation: number | null;
  spread: number | null;
  offRole: number | null;
  collisions: number | null;
  benched: number;
};

export function balanceFigures({ teams, statistics, benched_players }: InternalBalancePayload): BalanceFigures {
  const averages = teams.map(calculateTeamAverageFromPayload);
  return {
    deviation: statistics?.mmr_std_dev ?? null,
    spread: averages.length > 0 ? Math.max(...averages) - Math.min(...averages) : null,
    offRole: statistics?.off_role_count ?? null,
    collisions: statistics?.sub_role_collision_count ?? null,
    benched: benched_players?.length ?? statistics?.unbalanced_count ?? 0
  };
}
