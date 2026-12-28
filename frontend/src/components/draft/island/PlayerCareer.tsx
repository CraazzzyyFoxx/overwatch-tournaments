"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { RankCrest } from "@/components/RankCrest";
import { roleOf } from "@/lib/roster/role-ref";
import type { RoleOntology } from "@/lib/roster/ontology";
import type { UserDraftCard } from "@/types/user.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { getHeroIconUrl } from "@/lib/player";

/** Below this many maps a winrate is noise: it is hidden, not shown as a verdict. */
export const MIN_WINRATE_MAPS = 10;

export function winrateColor(wonShare: number, maps: number): string {
  if (maps < MIN_WINRATE_MAPS) return "var(--aqt-fg-muted)";
  if (wonShare >= 0.6) return "var(--aqt-positive)";
  if (wonShare >= 0.5) return "var(--aqt-amber)";
  return "var(--aqt-rose-text)";
}

function placeColor(place: number | null): string {
  if (place === 1) return "var(--aqt-medal-gold)";
  if (place === 2) return "var(--aqt-medal-silver)";
  if (place === 3) return "var(--aqt-medal-bronze)";
  return "var(--aqt-fg)";
}

const EYEBROW = eyebrowClass("muted");
/** The figures there are, side by side; in a narrow card two to a row, an odd last one across. */
const STATS_GRID =
  "grid grid-cols-2 gap-px bg-[color:var(--aqt-border)] *:last:odd:col-span-2 @lg/card:auto-cols-fr @lg/card:grid-flow-col @lg/card:grid-cols-none @lg/card:*:last:odd:col-span-1";
const STAT_CELL = "flex min-w-0 flex-col gap-0.5 bg-[color:var(--stat-ground,var(--aqt-card-2))] px-4 py-3";
const STAT_VALUE = "whitespace-nowrap font-display text-heading font-bold leading-tight tabular-nums";

interface Stat {
  key: string;
  label: string;
  value: string;
  sub: string;
  color: string;
  title: string;
}

/**
 * The career row at the top of the Statistics view. Owns the card query's
 * loading and error states; the tables below only render once there is history.
 */
export function CareerStats({ query }: Readonly<{ query: UseQueryResult<UserDraftCard> }>) {
  const t = useTranslations("draftRedesign");
  const format = useFormatter();

  if (query.isPending) {
    return (
      <div className={STATS_GRID} aria-busy>
        {[0, 1, 2, 3].map((cell) => (
          <div key={cell} className={STAT_CELL}>
            <div className={EYEBROW}>
              <Skeleton variant="text" aria-hidden className="w-16" />
            </div>
            <div className={STAT_VALUE}>
              <Skeleton variant="text" aria-hidden className="w-10" />
            </div>
            <div className="text-xs">
              <Skeleton variant="text" aria-hidden className="w-20" />
            </div>
          </div>
        ))}
        {/* After the cells: before them it would make the fourth an odd last one, stretched across. */}
        <span className="sr-only">{t("profile.stats.loading")}</span>
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="px-4 py-3">
        <LoadErrorNote title={t("profile.stats.error")} error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const card = query.data;
  if (card.tournaments === 0) {
    return (
      <p className="px-4 py-3 text-body text-[color:var(--aqt-fg-muted)]">
        {t("island.firstTournament")}
      </p>
    );
  }

  const lowMaps = card.maps < MIN_WINRATE_MAPS;
  const share = card.maps > 0 ? card.maps_won / card.maps : 0;
  // Newest first: the trend is the latest ranked tournament against the oldest shown.
  const ranks = card.recent_tournaments.flatMap((entry) => (entry.rank == null ? [] : [entry.rank]));
  const trend = ranks.length > 1 ? ranks[0] - ranks[ranks.length - 1] : null;

  const stats: Stat[] = [
    {
      key: "tournaments",
      label: t("island.stats.tournaments"),
      value: String(card.tournaments),
      sub: t("island.stats.wins", { n: card.tournaments_won }),
      color: "var(--aqt-fg)",
      title: t("island.stats.tournamentsTitle")
    },
    {
      key: "maps",
      label: t("island.stats.maps"),
      value: String(card.maps),
      sub: card.mvp_maps == null ? "" : t("island.stats.mvp", { n: card.mvp_maps }),
      color: "var(--aqt-fg)",
      title: t("island.stats.mapsTitle")
    },
    // A figure nobody can tell yet is left out, not shown as a dash.
    ...(lowMaps
      ? []
      : [
          {
            key: "winrate",
            label: t("island.stats.winrate"),
            value: formatPercent(format, share),
            sub: `${card.maps_won}–${card.maps_lost}`,
            color: winrateColor(share, card.maps),
            title: t("island.stats.winrateTitle")
          }
        ]),
    ...(card.best_placement == null
      ? []
      : [
          {
            key: "place",
            label: t("island.stats.best"),
            value: `#${card.best_placement}`,
            sub: card.avg_placement == null ? "" : t("island.stats.avg", { place: Math.round(card.avg_placement) }),
            color: placeColor(card.best_placement),
            title: t("island.stats.bestTitle")
          }
        ]),
    ...(trend == null
      ? []
      : [
          {
            key: "trend",
            label: t("island.stats.trend"),
            value: `${trend > 0 ? "+" : trend < 0 ? "−" : ""}${Math.abs(trend)}`,
            sub: t("island.stats.trendOver", { n: ranks.length }),
            color:
              trend > 0 ? "var(--aqt-positive)" : trend < 0 ? "var(--aqt-rose-text)" : "var(--aqt-fg)",
            title: t("island.stats.trendTitle")
          }
        ])
  ];

  return (
    <dl className={STATS_GRID}>
      {stats.map((stat) => (
        <div key={stat.key} title={stat.title} className={STAT_CELL}>
          <dt className={`truncate ${EYEBROW}`}>{stat.label}</dt>
          <dd className={STAT_VALUE} style={{ color: stat.color }}>
            {stat.value}
          </dd>
          <dd className="truncate text-xs tabular-nums text-[color:var(--aqt-fg-muted)]">{stat.sub}</dd>
        </div>
      ))}
    </dl>
  );
}

const HERO_GRID = "grid grid-cols-[28px_minmax(0,1fr)_auto_92px_24px] items-center gap-2.5 px-4";
const HISTORY_GRID = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4";
const TABLES_GRID = "grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] border-t border-[color:var(--aqt-border)]";
const TABLE_SECTION = "min-w-0 pb-2 pt-3";
const HISTORY_SECTION = TABLE_SECTION;
const HISTORY_ROW = `${HISTORY_GRID} min-h-10 py-1`;
/** Both lists are cut at five, and five is what a returning player has. */
const SKELETON_ROWS = [0, 1, 2, 3, 4];

/**
 * Top characters and recent tournaments; nothing until the card has history. While
 * the card loads, a stand-in with the rows' own geometry holds their space.
 */
export function CareerTables({
  card,
  pending,
  divisionGrid,
  ontology
}: Readonly<{ card: UserDraftCard | undefined; pending: boolean; divisionGrid: DivisionGrid; ontology: RoleOntology | null }>) {
  const t = useTranslations("draftRedesign");
  const format = useFormatter();

  if (pending) {
    return (
      <div className={TABLES_GRID} aria-hidden>
        <div className={TABLE_SECTION}>
          <div className={`${HERO_GRID} pb-1.5 ${EYEBROW}`}>
            <span />
            <span>
              <Skeleton variant="text" aria-hidden className="w-14" />
            </span>
          </div>
          {SKELETON_ROWS.map((row) => (
            <div key={row} className={`${HERO_GRID} py-1`}>
              <Skeleton className="h-7 w-7 rounded-full" />
              <span className="text-caption">
                <Skeleton variant="text" className="w-20" />
              </span>
            </div>
          ))}
        </div>
        <div className={HISTORY_SECTION}>
          <div className={`${HISTORY_GRID} pb-1.5 ${EYEBROW}`}>
            <span>
              <Skeleton variant="text" className="w-28" />
            </span>
          </div>
          {SKELETON_ROWS.map((row) => (
            <div key={row} className={HISTORY_ROW}>
              <span className="min-w-0">
                <span className="block text-body">
                  <Skeleton variant="text" className="w-32" />
                </span>
                <span className="block text-xs">
                  <Skeleton variant="text" className="w-16" />
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!card || card.tournaments === 0) return null;
  const characters = card.characters ?? [];
  if (characters.length === 0 && card.recent_tournaments.length === 0) return null;
  // Played most first: every bar is measured against the first.
  const most = Math.max(1, ...characters.map((entry) => entry.maps));

  return (
    <div className={TABLES_GRID}>
      {characters.length > 0 && (
        <section className={TABLE_SECTION} aria-label={t("island.heroes.heading")}>
          <div className={`${HERO_GRID} pb-1.5 ${EYEBROW}`} aria-hidden>
            <span className="col-span-3">{t("island.heroes.heading")}</span>
            <span className="col-span-2 text-right font-normal">{t("island.heroes.maps")}</span>
          </div>
          <ul>
            {characters.slice(0, 5).map((entry) => {
              const share = entry.maps > 0 ? entry.maps_won / entry.maps : 0;
              return (
                <li key={entry.character.id} className={`${HERO_GRID} py-1`}>
                  <CatalogEntityImage
                    entity={{
                      name: entry.character.name,
                      image_path: getHeroIconUrl(entry.character.slug, entry.character.image_path)
                    }}
                    size={28}
                    decorative
                  />
                  <span className="truncate text-body font-medium">{entry.character.name}</span>
                  <span
                    className="text-caption font-semibold tabular-nums"
                    style={{ color: winrateColor(share, entry.maps) }}
                    title={t("island.heroes.winrateTitle")}
                  >
                    {entry.maps < MIN_WINRATE_MAPS ? null : formatPercent(format, share)}
                  </span>
                  <span className="h-1 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)]" aria-hidden>
                    <span
                      className="block h-full rounded-full bg-[color:var(--aqt-fg-muted)]"
                      style={{ width: `${(entry.maps / most) * 100}%` }}
                    />
                  </span>
                  <span className="text-right text-body font-semibold tabular-nums">{entry.maps}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {card.recent_tournaments.length > 0 && (
        <section className={HISTORY_SECTION} aria-label={t("island.recent.heading")}>
          <div className={`${HISTORY_GRID} pb-1.5 ${EYEBROW}`} aria-hidden>
            <span>{t("island.recent.heading")}</span>
            <span className="text-right font-normal">{t("island.recent.place")}</span>
          </div>
          <ul>
            {card.recent_tournaments.map((entry) => (
                <li key={entry.id} className={HISTORY_ROW}>
                  <span className="min-w-0">
                    <span className="block truncate text-body font-medium" title={entry.name}>
                      {entry.name}
                    </span>
                    <span className="flex items-center gap-1.5 whitespace-nowrap text-caption text-[color:var(--aqt-fg-dim)]">
                      {/* A tournament's start day, stored as a UTC midnight. */}
                      {entry.date
                        ? format.dateTime(new Date(entry.date), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
                        : null}
                      {entry.role && <PlayerRoleIcon role={roleOf(entry.role)} ontology={ontology} size={14} />}
                      {entry.rank == null ? null : (
                        <RankCrest rank={entry.rank} grid={divisionGrid} size={16} showValue className="gap-1" />
                      )}
                    </span>
                  </span>
                  <span
                    className="whitespace-nowrap text-right text-body font-semibold tabular-nums"
                    style={{ color: placeColor(entry.placement) }}
                  >
                    {entry.placement == null ? "—" : `#${entry.placement}`}
                    {entry.teams_count != null && (
                      <span className="font-normal text-[color:var(--aqt-fg-faint)]">{`/${entry.teams_count}`}</span>
                    )}
                  </span>
                </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
