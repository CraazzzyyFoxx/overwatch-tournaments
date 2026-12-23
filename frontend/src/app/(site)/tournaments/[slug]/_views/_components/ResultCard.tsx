"use client";

import { Crown, Trophy } from "lucide-react";
import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import PlayerName from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { TeamLogo, type TeamNameInput } from "@/components/TeamName";
import { PlaceBadge } from "@/components/ui/place-badge";
import { useFormatter } from "@/lib/datetime/client";
import { sortTeamPlayers } from "@/lib/player";
import type { RoleOntology } from "@/lib/roster/ontology";
import type { Encounter } from "@/types/encounter.types";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";
import type { PersonDisplay } from "@/types/user.types";

import type { RosterEntry } from "../useTournamentRoster";

export type PodiumTeam = TeamNameInput & {
  id: number;
  /** One line beside the name: the champion's roster, a finalist's result. */
  note?: string | null;
};

/** The tournament's best player by average place on a map (`TournamentInsights.ranked`). */
export type TournamentMvp = {
  display: PersonDisplay;
  /** Absent for a stand-in no roster lists. */
  seat: RosterEntry | undefined;
  place: number;
  maps: number;
  kda: number | undefined;
};

/**
 * The finished tournament's answer: the champion and the roster that won it, the final they won, who stood beside
 * them, and the MVP. The one gold surface of the page.
 */
export function ResultCard({
  first,
  second,
  third,
  champion,
  final,
  tournament,
  ontology,
  prizes,
  rest,
  mvp
}: Readonly<{
  first: PodiumTeam;
  second: PodiumTeam;
  /** Absent for a single-elimination bracket, which crowns no third place. */
  third: PodiumTeam | null;
  /** The champion's own team read; without it the roster line of `first` stands in. */
  champion: Team | undefined;
  final: Encounter | null;
  tournament: Tournament;
  ontology: RoleOntology | null;
  /** What places 1–3 won, already worded; an empty string for a place with no prize. */
  prizes: readonly string[];
  /** The prizes of the places below the podium. */
  rest: readonly { place: string; prize: string }[];
  /** `null` without match logs to rank players by. */
  mvp: TournamentMvp | null;
}>) {
  const t = useTranslations("tournamentDetail");
  const format = useFormatter();
  const roster = sortTeamPlayers(
    (champion?.players ?? []).filter((player) => !player.is_substitution),
    ontology
  );
  const mine = final?.teams.find((seat) => (seat.team_id ?? seat.id) === first.id);
  const theirs = final?.teams.find((seat) => seat !== mine);
  const decimal = (value: number) =>
    format.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <section
      aria-label={t("podium.label")}
      className="min-w-0 overflow-hidden rounded-2xl border border-[color:color-mix(in_srgb,var(--aqt-medal-gold)_30%,var(--aqt-border))] bg-[color:var(--aqt-card)]"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 bg-[radial-gradient(75%_180%_at_0%_0%,color-mix(in_srgb,var(--aqt-medal-gold)_20%,transparent),transparent)] p-5 md:p-6">
        <div className="flex min-w-0 items-center gap-4">
          <TeamLogo team={first} size="xl" />
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-caption font-semibold text-[color:var(--aqt-medal-gold)]">
              <Trophy aria-hidden className="size-4" />
              {t("podium.place1")}
            </p>
            <h2
              className="mt-1 truncate font-display text-headline font-extrabold leading-tight md:text-[length:2.5rem]"
              title={first.name}
            >
              {first.name}
            </h2>
            {roster.length <= 1 && first.note ? (
              <p className="mt-1 text-caption text-[color:var(--aqt-fg-muted)]">{first.note}</p>
            ) : null}
          </div>
        </div>
        {prizes[0] ? (
          <p className="ms-auto flex shrink-0 flex-col max-sm:ms-0">
            <span className="text-caption text-[color:var(--aqt-fg-muted)]">{t("prizes.won")}</span>
            <b className="aqt-tnum mt-0.5 font-display text-title font-bold">{prizes[0]}</b>
          </p>
        ) : null}
        {final && mine && theirs ? (
          <HoverPrefetchLink
            href={`/encounters/${final.id}`}
            className="group/final shrink-0 rounded-lg text-right outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-sm:text-left"
          >
            <span className="block text-caption text-[color:var(--aqt-fg-muted)] transition-colors group-hover/final:text-[color:var(--aqt-teal)]">
              {t("overview.result.grandFinal")}
            </span>
            <span className="aqt-tnum mt-0.5 block font-display text-title font-bold">
              {mine.score}
              <span className="px-1.5 text-[color:var(--aqt-fg-dim)]">:</span>
              <span className="text-[color:var(--aqt-fg-muted)]">{theirs.score}</span>
              <span className="ml-3 text-ui font-semibold text-[color:var(--aqt-fg-muted)]">
                {theirs.name}
              </span>
            </span>
          </HoverPrefetchLink>
        ) : null}
      </div>

      {roster.length > 1 ? (
        <ul
          className="grid grid-cols-2 gap-px border-t border-[color:var(--aqt-border)] bg-[color:var(--aqt-border)] sm:grid-cols-3 lg:grid-cols-[repeat(var(--roster),minmax(0,1fr))] max-sm:[&>:last-child:nth-child(odd)]:col-span-2"
          style={{ "--roster": roster.length } as React.CSSProperties}
        >
          {roster.map((player) => (
            <li
              key={player.id}
              className="flex min-w-0 items-center gap-2.5 bg-[color:var(--aqt-card)] px-3.5 py-3"
            >
              <DivisionIcon
                division={player.division}
                tournamentGrid={tournament.division_grid_version}
                discipline={tournament.discipline}
                width={34}
                height={34}
                className="size-[34px] shrink-0"
              />
              <span className="min-w-0">
                <span className="flex min-w-0 items-center gap-1.5">
                  <PlayerName display={player.display} tag="hidden" className="text-body" />
                  {player.user_id === champion?.captain_id ? (
                    <Crown
                      role="img"
                      aria-label={t("participants.results.captain")}
                      className="size-3.5 shrink-0 text-[color:var(--aqt-amber)]"
                    />
                  ) : null}
                </span>
                <span className="aqt-tnum mt-0.5 flex items-center gap-1.5 text-label text-[color:var(--aqt-fg-dim)]">
                  <PlayerRoleIcon role={player.role} ontology={ontology} size={12} decorative />
                  {player.rank === null ? "—" : format.number(player.rank)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <ol
        start={2}
        className="grid gap-px border-t border-[color:var(--aqt-border)] bg-[color:var(--aqt-border)] sm:auto-cols-fr sm:grid-flow-col"
      >
        {[second, third].map((team, index) =>
          team ? (
            <li
              key={team.id}
              className="flex min-w-0 items-center gap-3 bg-[color:var(--aqt-card)] px-3.5 py-3"
            >
              <PlaceBadge place={index + 2} size="sm" />
              <TeamLogo team={team} size="sm" />
              <span className="min-w-0 truncate text-ui font-semibold" title={team.name}>
                {team.name}
              </span>
              {team.note || prizes[index + 1] ? (
                <span className="ml-auto flex shrink-0 flex-col items-end text-caption text-[color:var(--aqt-fg-muted)]">
                  {prizes[index + 1] ? (
                    <b className="aqt-tnum text-body font-semibold text-[color:var(--aqt-fg)]">
                      {prizes[index + 1]}
                    </b>
                  ) : null}
                  {team.note}
                </span>
              ) : null}
            </li>
          ) : null
        )}
      </ol>
      {rest.length > 0 ? (
        <dl className="flex flex-wrap gap-x-8 gap-y-1.5 border-t border-[color:var(--aqt-border)] px-5 py-3.5 text-caption">
          {rest.map(({ place, prize }) => (
            <div key={place} className="flex gap-2">
              <dt className="text-[color:var(--aqt-fg-muted)]">{place}</dt>
              <dd className="aqt-tnum font-semibold">{prize}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {mvp ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[color:var(--aqt-border)] px-5 py-3.5">
          <h3 className="text-ui font-bold text-[color:var(--aqt-teal)]">{t("overview.result.mvp")}</h3>
          <div className="min-w-0 flex-1 basis-40">
            <PlayerName display={mvp.display} className="text-ui" />
            {mvp.seat ? (
              <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
                <PlayerRoleIcon role={mvp.seat.player.role} ontology={ontology} size={12} decorative />
                <span className="truncate" title={mvp.seat.team.name}>
                  {mvp.seat.team.name}
                </span>
              </p>
            ) : null}
          </div>
          <dl className="flex shrink-0 gap-x-6">
            {[
              { label: t("overview.result.mvpPlace"), value: decimal(mvp.place) },
              {
                label: t("overview.result.mvpMaps", { maps: mvp.maps }),
                value: format.number(mvp.maps)
              },
              ...(mvp.kda === undefined
                ? []
                : [{ label: t("overview.result.mvpKda"), value: decimal(mvp.kda) }])
            ].map(({ label, value }) => (
              <div key={label} className="flex flex-col-reverse">
                <dt className="text-label text-[color:var(--aqt-fg-muted)]">{label}</dt>
                <dd className="aqt-tnum text-ui font-bold">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </section>
  );
}
