import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { TEAM_BADGE_ACCENTS, calculateTeamAverageFromPayload } from "@/components/balancer/balancer-page-helpers";
import type { InternalBalanceTeam } from "@/types/balancer-admin.types";

/** Every team where its average puts it, from the weakest to the strongest. No badge covers another. */
export function TeamDistribution({ teams }: Readonly<{ teams: InternalBalanceTeam[] }>) {
  const t = useTranslations("balancerTool.page.distribution");
  const ranked = teams
    .map((team, index) => ({
      id: team.id,
      average: calculateTeamAverageFromPayload(team),
      accent: TEAM_BADGE_ACCENTS[index % TEAM_BADGE_ACCENTS.length]
    }))
    .sort((a, b) => a.average - b.average);
  const min = ranked[0]?.average ?? 0;
  const max = ranked.at(-1)?.average ?? 0;
  // Share of the scale one badge takes, in %: a team closer to the last one than that goes a line lower. The longest
  // number has to fit it on a phone too, where the scale is 250px: an imported balance numbers its teams as it likes.
  const share = 1 + 3 * Math.max(2, ...ranked.map(({ id }) => String(id).length));

  /** Where the last badge of each line ends. */
  const lines: number[] = [];
  const badges = ranked.map((team) => {
    const left = max === min ? 0 : ((team.average - min) / (max - min)) * (100 - share);
    const free = lines.findIndex((end) => end <= left);
    const line = free === -1 ? lines.length : free;
    lines[line] = left + share;
    return { ...team, left, line };
  });

  return (
    <div>
      <ol className="relative" style={{ height: `${lines.length * 1.75}rem` }}>
        {badges.map(({ id, average, accent, left, line }) => {
          const label = t("teamBucket", { id: String(id), average: String(average) });
          return (
            <li
              key={id}
              title={label}
              className={cn(
                "absolute flex h-6 items-center justify-center rounded-md border text-label font-semibold tabular-nums",
                accent
              )}
              style={{ left: `${left}%`, top: `${line * 1.75}rem`, width: `${share}%` }}
            >
              <span aria-hidden>{id}</span>
              <span className="sr-only">{label}</span>
            </li>
          );
        })}
      </ol>
      <div className="mt-1 flex items-center justify-between border-t border-[color:var(--aqt-border-2)] pt-1.5 text-label tabular-nums text-[color:var(--aqt-fg-dim)]">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </div>
  );
}
