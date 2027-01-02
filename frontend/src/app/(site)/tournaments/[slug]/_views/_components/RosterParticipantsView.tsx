"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Crown } from "lucide-react";
import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import PlayerName from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { CardSurface } from "@/components/profile/atoms";
import { StatBand } from "@/components/site/StatBand";
import TeamName from "@/components/TeamName";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { FilterChip, FilterChipGroup } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { PlaceBadge } from "@/components/ui/place-badge";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useFormatter } from "@/lib/datetime/client";
import {
  tournamentDraftQueryOptions,
  tournamentPlayerStatsQueryOptions,
  type DraftEntry,
  type PlayerStat,
  type TournamentDraft
} from "@/lib/tournament/insights-query";
import { cn } from "@/lib/utils";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";

import { SectionToolbar } from "../../_components/SectionToolbar";
import { overviewVariant } from "../tournamentOverview.model";
import { useTournamentRoster, type RosterEntry } from "../useTournamentRoster";
import { playerMatches } from "../tournamentTeams.model";
import { wideOnly } from "./OverviewCards";
import { SortableTable, type SortableColumn } from "./SortableTable";

type DraftSlot =
  { kind: "captain"; position: number } | { kind: "pick"; pick: DraftEntry } | { kind: "sub" };

/** A team's strength rank by average SR against its final place; positive `delta` beat the draft's odds. */
type TeamDelta = { team: Team; srRank: number; delta: number };

type ParticipantRow = {
  entry: RosterEntry;
  /** `null` where nobody was drafted: the roster alone does not make its players substitutes. */
  slot: DraftSlot | null;
  impactRank: PlayerStat | undefined;
  /** Positive: played better than the pick slot promised (pick percentile minus MVP-place percentile). */
  value: number | null;
};

/**
 * The participants once they are in teams: who plays where and, after a draft, who went when. Places, and how the draft
 * paid off, are said only when the tournament is over: until then they move with every result.
 */
export function RosterParticipantsView({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations("tournamentDetail");
  const tRoot = useTranslations();
  const roster = useTournamentRoster(tournament);
  const finished = overviewVariant(tournament) === "completed";
  const statsQuery = useQuery({
    ...tournamentPlayerStatsQueryOptions(tournament),
    enabled: finished
  });
  // The statistics tab may have left a live tournament's numbers in the cache.
  const stats = finished ? statsQuery.data : undefined;
  const draft = useQuery(tournamentDraftQueryOptions(tournament)).data ?? null;
  const ontology =
    useDisciplineMetadata(tournament.workspace_id, tournament.discipline).data ?? null;
  const format = useFormatter();
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  const rows = useMemo<ParticipantRow[]>(() => {
    const pickOf = new Map((draft?.picks ?? []).map((pick) => [pick.userId, pick]));
    const captainOf = new Map((draft?.captains ?? []).map((captain) => [captain.userId, captain]));
    const picked = draft?.picks.length ?? 0;
    return [...roster.byUser.values()].map((entry) => {
      const userId = entry.player.user_id;
      const captain = captainOf.get(userId);
      const pick = pickOf.get(userId);
      const slot: DraftSlot | null = captain
        ? { kind: "captain", position: captain.position }
        : pick
          ? { kind: "pick", pick }
          : draft || entry.player.is_substitution
            ? { kind: "sub" }
            : null;
      const impactRank = stats?.players[userId]?.impact_rank;
      const value =
        pick && stats && impactRank && picked > 0 && stats.playersTotal > 0
          ? pick.overall / picked - impactRank.rank / stats.playersTotal
          : null;
      return { entry, slot, impactRank, value };
    });
  }, [roster.byUser, draft, stats]);

  const needle = query.trim().toLowerCase();
  const visible = rows.filter((row) => {
    const matches =
      filter === "all" ||
      (filter === "captains" && row.slot?.kind === "captain") ||
      (filter === "subs" && row.slot?.kind === "sub") ||
      (row.slot?.kind === "pick" && filter === `r${row.slot.pick.round}`);
    return (
      matches &&
      (needle === "" ||
        playerMatches(row.entry.player, needle) ||
        row.entry.team.name.toLowerCase().includes(needle))
    );
  });

  const two = (value: number) =>
    format.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // A column with nothing to say is not drawn: without a draft, no picks; without logs, no places by impact.
  const shown: Record<string, boolean> = {
    pick: draft !== null,
    impact_rank: rows.some((row) => row.impactRank),
    value: rows.some((row) => row.value != null)
  };
  const allColumns: SortableColumn<ParticipantRow>[] = [
    {
      key: "pick",
      label: t("participants.results.draft"),
      ascendingFirst: true,
      sortValue: (row) =>
        row.slot?.kind === "captain" ? 0 : row.slot?.kind === "pick" ? row.slot.pick.overall : 9999,
      cell: (row) =>
        row.slot?.kind === "captain" ? (
          <span className="inline-flex items-center gap-1.5">
            <Crown aria-hidden className="size-3.5 text-[color:var(--aqt-amber)]" />
            {t("participants.results.captain")}
          </span>
        ) : row.slot?.kind === "pick" ? (
          <span>
            {t("common.round", { round: row.slot.pick.round })}
            <span className="block text-label text-[color:var(--aqt-fg-dim)]">
              {row.slot.pick.autopick
                ? t("participants.results.pickAuto", { overall: row.slot.pick.overall })
                : t("participants.results.pick", { overall: row.slot.pick.overall })}
            </span>
          </span>
        ) : (
          <span className="text-[color:var(--aqt-fg-dim)]">{t("participants.results.sub")}</span>
        )
    },
    {
      key: "player",
      label: t("stats.players.player"),
      ascendingFirst: true,
      sortValue: (row) => row.entry.player.display.name.toLowerCase(),
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2.5">
          <PlayerRoleIcon role={row.entry.player.role} ontology={ontology} size={16} />
          <PlayerName display={row.entry.player.display} className="max-w-[14rem] text-caption" />
        </span>
      )
    },
    {
      key: "rank",
      label: t("participants.results.rank"),
      numeric: true,
      sortValue: (row) => row.entry.player.rank ?? null,
      cell: (row) => (
        <span className="inline-flex items-center justify-end gap-2">
          {row.entry.player.rank != null ? format.number(row.entry.player.rank) : "—"}
          <DivisionIcon
            division={row.entry.player.division}
            tournamentGrid={tournament.division_grid_version}
            discipline={tournament.discipline}
            width={22}
            height={22}
            tooltip
          />
        </span>
      )
    },
    {
      key: "team",
      label: t("participants.results.team"),
      ascendingFirst: true,
      sortValue: (row) =>
        finished ? (row.entry.team.placement ?? null) : row.entry.team.name.toLowerCase(),
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          {finished ? <PlaceBadge place={row.entry.team.placement} /> : null}
          <TeamName team={row.entry.team} size="xs" className="max-w-[12rem]" />
        </span>
      )
    },
    {
      key: "impact_rank",
      label: t("stats.metrics.impact_rank.short"),
      title: t("stats.performanceHint"),
      numeric: true,
      ascendingFirst: true,
      sortValue: (row) => row.impactRank?.value ?? null,
      cell: (row) =>
        row.impactRank ? (
          <span>
            {two(row.impactRank.value)}
            <span className="block text-label text-[color:var(--aqt-fg-dim)]">
              #{row.impactRank.rank}
            </span>
          </span>
        ) : (
          <span className="text-[color:var(--aqt-fg-faint)]">—</span>
        )
    },
    {
      key: "value",
      label: t("participants.results.vsPick"),
      title: t("participants.results.vsPickTitle"),
      sortValue: (row) => row.value,
      cell: (row) =>
        row.value == null ? (
          <span className="text-[color:var(--aqt-fg-faint)]">—</span>
        ) : row.value >= 0.25 ? (
          <span className="font-semibold text-[color:var(--aqt-emerald)]">
            {t("participants.results.better")}
          </span>
        ) : row.value <= -0.25 ? (
          <span className="text-[color:var(--aqt-rose)]">{t("participants.results.worse")}</span>
        ) : (
          <span className="text-[color:var(--aqt-fg-muted)]">{t("participants.results.even")}</span>
        )
    }
  ];
  const columns = allColumns.filter((column) => shown[column.key] ?? true);

  const count = (kind: "captain" | "sub") => rows.filter((row) => row.slot?.kind === kind).length;
  const rounds = Array.from({ length: draft?.rounds ?? 0 }, (_, index) => index + 1);

  return (
    <section
      className="grid w-full min-w-0 max-w-full gap-4 *:min-w-0"
      aria-label={t("participants.results.section")}
    >
      {draft ? (
        <DraftSummary
          rows={rows}
          teams={roster.teams}
          rounds={rounds}
          draft={draft}
          finished={finished}
          two={two}
        />
      ) : null}
      <CardSurface flush>
        <SectionToolbar
          variant="inset"
          label={tRoot("common.filters")}
          end={
            <SearchField
              label={t("participants.results.search")}
              placeholder={t("stats.players.searchPlaceholder")}
              value={query}
              onValueChange={setQuery}
              containerClassName="w-full sm:w-64"
            />
          }
        >
          <FilterChipGroup label={t("participants.results.filter")} className="flex-nowrap">
            <FilterChip
              active={filter === "all"}
              onClick={() => setFilter("all")}
              count={rows.length}
            >
              {t("participants.results.everyone")}
            </FilterChip>
            {draft ? (
              <FilterChip
                active={filter === "captains"}
                onClick={() => setFilter("captains")}
                count={count("captain")}
              >
                {t("participants.results.captains")}
              </FilterChip>
            ) : null}
            {rounds.map((round) => (
              <FilterChip
                key={round}
                active={filter === `r${round}`}
                onClick={() => setFilter(`r${round}`)}
              >
                {t("common.round", { round })}
              </FilterChip>
            ))}
            {count("sub") > 0 ? (
              <FilterChip
                active={filter === "subs"}
                onClick={() => setFilter("subs")}
                count={count("sub")}
              >
                {t("participants.results.subs")}
              </FilterChip>
            ) : null}
          </FilterChipGroup>
        </SectionToolbar>
        <SortableTable
          // The draft answers after the rosters: the order it brings starts the table over.
          key={draft ? "draft" : "teams"}
          rows={visible}
          columns={columns}
          // Row numbers beside teams would read as places while the places are still open.
          numbered={finished}
          rowKey={(row) => row.entry.player.id}
          defaultSort={{ key: draft ? "pick" : "team", ascending: true }}
          label={t("participants.results.table")}
          empty={t("participants.results.empty")}
        />
        {draft && finished ? (
          <p className="border-t border-[color:var(--aqt-border)] px-4.5 py-3 text-label text-[color:var(--aqt-fg-dim)]">
            {t("participants.results.footnote")}
          </p>
        ) : null}
      </CardSurface>
    </section>
  );
}

function DraftSummary({
  rows,
  teams,
  rounds,
  draft,
  finished,
  two
}: Readonly<{
  rows: readonly ParticipantRow[];
  teams: readonly Team[];
  rounds: readonly number[];
  draft: TournamentDraft;
  finished: boolean;
  two: (value: number) => string;
}>) {
  const t = useTranslations("tournamentDetail");
  const format = useFormatter();
  const autopicks = draft.picks.filter((pick) => pick.autopick).length;
  // A captain who dropped out before the event is in the draft but not in the rosters.
  const playedCaptains = rows.filter((row) => row.slot?.kind === "captain").length;
  // Strength rank by average SR against the final place: who the draft favoured, and who beat it.
  const bySr = [...teams].sort((a, b) => b.avg_sr - a.avg_sr);
  const deltas: TeamDelta[] = teams
    .filter((team) => team.placement != null)
    .map((team) => ({
      team,
      srRank: bySr.indexOf(team) + 1,
      delta: bySr.indexOf(team) + 1 - (team.placement as number)
    }));
  const over = [...deltas].sort((a, b) => b.delta - a.delta).slice(0, 3);
  const under = [...deltas].sort((a, b) => a.delta - b.delta).slice(0, 3);
  // How even the draft left the field: the average team and the gap between the strongest and the weakest.
  const srs = teams.map((team) => team.avg_sr).filter((sr) => sr > 0);
  const srOf = (value: number) => format.number(Math.round(value));
  const bestOf = (predicate: (row: ParticipantRow) => boolean) =>
    rows
      .filter((row) => predicate(row) && row.impactRank)
      .sort((a, b) => (a.impactRank?.value ?? 99) - (b.impactRank?.value ?? 99))[0];
  const steals = [
    {
      label: t("participants.results.captains"),
      row: bestOf((row) => row.slot?.kind === "captain")
    },
    ...rounds.map((round) => ({
      label: t("common.round", { round }),
      row: bestOf((row) => row.slot?.kind === "pick" && row.slot.pick.round === round)
    }))
  ].filter((item) => item.row);

  const teamLine = ({ team, srRank, delta }: TeamDelta) => (
    <li key={team.id} className="flex items-center justify-between gap-3">
      <TeamName team={team} size="xs" className="min-w-0 text-caption" />
      <span className="aqt-tnum shrink-0 text-label text-[color:var(--aqt-fg-dim)]">
        SR #{srRank} →{" "}
        <span className="font-semibold text-[color:var(--aqt-fg)]">{team.placement}</span>
        <span
          className={cn(
            "ms-1.5",
            delta > 0 ? "text-[color:var(--aqt-emerald)]" : "text-[color:var(--aqt-rose)]"
          )}
        >
          {delta > 0 ? `+${delta}` : delta}
        </span>
      </span>
    </li>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <StatBand
        className="lg:col-span-full"
        label={t("overview.draftCard.title")}
        stats={[
          {
            key: "captains",
            label: t("participants.results.captainsCount"),
            value: draft.captains.length,
            note:
              !finished || playedCaptains === draft.captains.length
                ? null
                : t("participants.results.played", { count: playedCaptains })
          },
          {
            key: "picks",
            label: t("participants.results.picks"),
            value: draft.picks.length,
            note: t("participants.results.picksNote", { rounds: draft.rounds, auto: autopicks })
          },
          ...(srs.length > 0
            ? [
                {
                  key: "sr",
                  label: t("participants.results.avgTeamSr"),
                  value: srOf(srs.reduce((sum, sr) => sum + sr, 0) / srs.length)
                },
                {
                  key: "spread",
                  label: t("participants.results.srSpread"),
                  value: srOf(Math.max(...srs) - Math.min(...srs)),
                  note: t("participants.results.srSpreadSub")
                }
              ]
            : [])
        ]}
      />
      {finished ? (
        <>
          <CardSurface
            title={t("participants.results.strength")}
            subtitle={wideOnly(t("participants.results.strengthSub"))}
          >
            <Eyebrow className="block">{t("participants.results.over")}</Eyebrow>
            <ul className="mt-2 grid gap-2">{over.map(teamLine)}</ul>
            <Eyebrow className="mt-4 block">{t("participants.results.under")}</Eyebrow>
            <ul className="mt-2 grid gap-2">{under.map(teamLine)}</ul>
          </CardSurface>
          <CardSurface
            title={t("participants.results.bestByRound")}
            subtitle={wideOnly(t("participants.results.bestByRoundSub"))}
          >
            <ol className="grid gap-2.5">
              {steals.map(({ label, row }) =>
                row ? (
                  <li
                    key={label}
                    className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-2"
                  >
                    <span className="text-label text-[color:var(--aqt-fg-muted)]">{label}</span>
                    <span className="min-w-0">
                      <PlayerName display={row.entry.player.display} className="text-caption" />
                      <span className="block truncate text-label text-[color:var(--aqt-fg-dim)]">
                        {row.entry.team.name}
                      </span>
                    </span>
                    <span className="aqt-tnum text-caption font-semibold">
                      {row.impactRank ? two(row.impactRank.value) : "—"}
                    </span>
                  </li>
                ) : null
              )}
            </ol>
          </CardSurface>
        </>
      ) : null}
    </div>
  );
}
