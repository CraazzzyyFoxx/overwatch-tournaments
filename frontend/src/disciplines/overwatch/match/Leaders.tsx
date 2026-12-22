"use client";

import { useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";
import { LEADER_STATS, STAT_META, findLeader, formatStat, type MatchStatsTeam } from "./stats";
import { CatalogEntityStrip } from "@/components/catalog/CatalogEntityImage";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import PlayerName from "@/components/PlayerName";
import { cn } from "@/lib/utils";

interface LeadersProps {
  home: MatchStatsTeam;
  away: MatchStatsTeam;
  round: number;
  /** Column overrides for a narrower host than the full-width match page. */
  gridClassName?: string;
}

const Leaders = ({ home, away, round, gridClassName }: LeadersProps) => {
  const t = useTranslations<never>();
  const format = useFormatter();

  const cards = LEADER_STATS.map((name) => ({
    name,
    leader: findLeader(home, away, round, name)
  })).filter((entry) => entry.leader !== null);

  if (cards.length === 0) return null;

  return (
    <Card className="flex flex-col overflow-hidden">
      <h3 className="border-b border-[color:var(--aqt-border)] px-4 py-3 font-display text-ui font-semibold">{t("matches.leaders.title")}</h3>
      {/* One ruled panel, a cell per stat; whose side the leader plays for is their name's hue. */}
      <dl className={cn("grid flex-1 grid-cols-2 gap-px bg-[color:var(--aqt-border)] sm:grid-cols-3 xl:grid-cols-6", gridClassName)}>
        {cards.map(({ name, leader }) => {
          if (!leader) return null;
          const heroes = leader.player.heroes[round] ?? [];
          return (
            <div key={name} className="flex flex-col justify-center gap-2 bg-[color:var(--aqt-card)] px-4 py-3.5">
              <dt className="text-caption text-[color:var(--aqt-fg-muted)]">
                {t((STAT_META[name]?.labelKey ?? name) as Parameters<typeof t>[0])}
              </dt>
              <dd className="aqt-tnum font-display text-title font-bold leading-none text-[color:var(--aqt-fg)]">
                {formatStat(name, leader.value, format)}
              </dd>
              <dd className="flex items-center gap-2">
                <CatalogEntityStrip entities={heroes} size="sm" limit={2} />
                <span
                  className={cn("min-w-0", leader.side === "home" ? "text-[color:var(--aqt-teal)]" : "text-[color:var(--aqt-rose)]")}
                >
                  <PlayerName display={leader.player.display} tag="hidden" className="text-caption" />
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
};

export default Leaders;
