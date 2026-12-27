import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { TEAM_BADGE_ACCENTS, calculateTeamAverageFromPayload } from "@/components/balancer/balancer-page-helpers";
import type { InternalBalanceTeam } from "@/types/balancer-admin.types";

type TeamPoint = { id: number; average: number; accent: string };
type TeamGroup = { teams: TeamPoint[]; left: number; width: number; height: number };

/** Between two badges of a group; twice that between two neighbours on the track. */
const GAP_PX = 2;
const BADGE_HEIGHT_PX = 24;
/** A group's border and padding, both sides together. All of these are drawn in px too: rem would part from the sums. */
const FRAME_PX = 6;

/** One width for every badge of the chart, the longest number's: an imported balance numbers its teams as it likes. */
const badgeWidth = (teams: readonly TeamPoint[]) =>
  Math.max(24, 12 + 8 * Math.max(...teams.map(({ id }) => String(id).length)));

/**
 * Teams on one track `width` px long, each centred where its average puts it. Those that would cover one another at that
 * width share one group, centred on their mean; a group too long for its part of the track goes on in a next row.
 */
export function groupTeams(teams: readonly TeamPoint[], width: number): TeamGroup[] {
  const averages = teams.map(({ average }) => average);
  const min = Math.min(...averages);
  const max = Math.max(...averages);
  const slot = badgeWidth(teams) + GAP_PX;
  const perRow = Math.max(1, Math.floor((width * 0.42 - FRAME_PX + GAP_PX) / slot));
  const place = (members: TeamPoint[]): TeamGroup => {
    const mean = members.reduce((sum, { average }) => sum + average, 0) / members.length;
    const frame = members.length > 1 ? FRAME_PX : 0;
    const box = Math.min(members.length, perRow) * slot - GAP_PX + frame;
    const centre = max === min ? width / 2 : ((mean - min) / (max - min)) * width;
    return {
      teams: members,
      left: Math.max(0, Math.min(width - box, centre - box / 2)),
      width: box,
      height: Math.ceil(members.length / perRow) * (BADGE_HEIGHT_PX + GAP_PX) - GAP_PX + frame
    };
  };

  const groups: TeamGroup[] = [];
  for (const team of [...teams].sort((a, b) => a.average - b.average)) {
    let next = place([team]);
    // A merged group is wider and stands elsewhere, so it may now reach the one before it.
    for (let last = groups.at(-1); last && last.left + last.width + 2 * GAP_PX > next.left; last = groups.at(-1)) {
      groups.pop();
      next = place([...last.teams, ...next.teams]);
    }
    groups.push(next);
  }
  return groups;
}

/** Every team on one track, from the weakest to the strongest. */
export function TeamDistribution({ teams }: Readonly<{ teams: InternalBalanceTeam[] }>) {
  const t = useTranslations("balancerTool.page.distribution");
  const [width, setWidth] = useState(600);
  const track = useCallback((node: HTMLOListElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  if (teams.length === 0) return null;

  const points = teams.map((team, index) => ({
    id: team.id,
    average: calculateTeamAverageFromPayload(team),
    accent: TEAM_BADGE_ACCENTS[index % TEAM_BADGE_ACCENTS.length]!
  }));
  const averages = points.map(({ average }) => average);
  const groups = groupTeams(points, width);
  const badge = badgeWidth(points);

  return (
    <div>
      <ol
        ref={track}
        className="relative before:absolute before:inset-x-0 before:top-1/2 before:h-3 before:-translate-y-1/2 before:rounded-full before:bg-[color:var(--aqt-overlay-3)]"
        style={{ height: Math.max(...groups.map((group) => group.height)) }}
      >
        {groups.map((group) => {
          const isGroup = group.teams.length > 1;
          const members = [...group.teams].sort((a, b) => a.id - b.id);
          const label = isGroup
            ? t("teamsBucket", { teams: members.map(({ id, average }) => `${id} (${average})`).join(", ") })
            : t("teamBucket", { id: String(members[0]!.id), average: String(members[0]!.average) });
          return (
            <li
              key={members[0]!.id}
              title={label}
              className={cn(
                "absolute top-1/2 flex -translate-y-1/2 flex-wrap items-center justify-center",
                isGroup && "rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-bg-2)]"
              )}
              style={{
                left: group.left,
                width: group.width,
                gap: GAP_PX,
                padding: isGroup ? FRAME_PX / 2 - 1 : undefined
              }}
            >
              <span className="sr-only">{label}</span>
              {members.map(({ id, accent }) => (
                <span
                  key={id}
                  aria-hidden
                  className={cn(
                    "flex items-center justify-center rounded-md border text-label font-semibold tabular-nums",
                    accent
                  )}
                  style={{ width: badge, height: BADGE_HEIGHT_PX }}
                >
                  {id}
                </span>
              ))}
            </li>
          );
        })}
      </ol>
      <div className="mt-2 flex items-center justify-between text-label tabular-nums text-[color:var(--aqt-fg-dim)]">
        <span>{Math.min(...averages)}</span>
        <span>{Math.max(...averages)}</span>
      </div>
    </div>
  );
}
