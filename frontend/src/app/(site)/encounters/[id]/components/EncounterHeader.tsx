import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { StatBand } from "@/components/site/StatBand";
import { acceptedScore } from "@/components/pick-ban/pick-ban-model";
import { HEADER, HEADER_TOP } from "@/components/match/EncounterAtoms";
import { SeriesBoard } from "@/components/match/SeriesBoard";
import { buildSeriesSlots, getSeriesVerdict, looseSlots, type SeriesSlot } from "@/lib/encounter/detail";
import { duelSeats, type Duel } from "@/lib/encounter/seats";

export type EncounterHeaderFact = { label: string; value: string; sub?: string };

/**
 * The match, stated once: where it sits, who played, the result, and the few
 * facts about the series. The hero and the scoreboard under it used to say the
 * same thing three times — "A vs B" as a title, "A took the series 3–2" as a
 * lede, then the 3:2 board — before the page reached any content.
 */
export default function EncounterHeader({
  encounter,
  picture,
  crumbs,
  actions,
  pills,
  facts
}: Readonly<{
  encounter: Encounter;
  /** The map that decided the series, behind the board. */
  picture: string | null | undefined;
  crumbs: ReactNode;
  actions: ReactNode;
  /** Chips for states that want attention; nothing is rendered without one. */
  pills?: ReactNode;
  facts: EncounterHeaderFact[];
}>) {
  const t = useTranslations();
  const slots = buildSeriesSlots(encounter);
  const verdict = getSeriesVerdict(encounter);
  const [seatOne, seatTwo] = duelSeats(encounter.teams);
  const names = {
    one: seatOne?.name ?? t("common.tbd"),
    two: seatTwo?.name ?? t("common.tbd")
  };

  return (
    <>
      <ObjectBackdrop src={picture} kind="field" />
      <header data-over-art="" className={HEADER}>
        <div className={HEADER_TOP}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-[color:var(--aqt-fg-muted)]">
            {crumbs}
            {pills}
          </div>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </div>

        {/* The page's one h1: the matchup, read by the outline the way the old
            hero title was, while the board below draws it. */}
        <h1 className="sr-only">
          {t("encounters.detail.heroTitle", { first: names.one, second: names.two })}
        </h1>
        <SeriesBoard
          seats={[seatOne, seatTwo]}
          score={{ one: seatOne?.score ?? 0, two: seatTwo?.score ?? 0 }}
          lines={{ one: <TeamMeta seat={seatOne} />, two: <TeamMeta seat={seatTwo} /> }}
        >
          <p className="max-w-32 text-balance text-center text-caption text-[color:var(--aqt-fg-muted)] md:max-w-none md:text-body">
            {verdict.outcome === "win"
              ? t("encounters.detail.verdictWin", {
                  team: verdict.winner === 1 ? names.one : names.two
                })
              : verdict.outcome === "draw"
                ? t("encounters.detail.verdictDraw")
                : t("encounters.detail.verdictPending")}
          </p>
          {/* A pip is a position; with a log nobody could place, the empty ones may well have been played. */}
          {looseSlots(encounter).length === 0 ? (
            <MapPips slots={slots} teams={encounter.teams} names={names} />
          ) : null}
        </SeriesBoard>

        {facts.length > 1 ? (
          <StatBand
            label={t("encounters.detail.seriesStats")}
            stats={facts.map((fact) => ({
              key: fact.label,
              label: fact.label,
              value: fact.value,
              note: fact.sub
            }))}
          />
        ) : facts[0] ? (
          <p className="text-center text-body text-[color:var(--aqt-fg-muted)]">
            {facts[0].label}:{" "}
            <b className="font-semibold text-[color:var(--aqt-fg)]">{facts[0].value}</b>
          </p>
        ) : null}
      </header>
    </>
  );
}

/** Where the team finished and which group it came from. Plain text: the winner is already the verdict and the pips. */
function TeamMeta({ seat }: Readonly<{ seat: EncounterTeam | null }>) {
  const t = useTranslations();
  const group = seat?.team?.group?.name;
  return [
    seat?.team?.placement != null
      ? `${t("encounters.detail.placementShort")} #${seat.team.placement}`
      : null,
    // A group is named "A" in one tournament and "Группа А" in another.
    group ? (group.length > 2 ? group : `${t("common.group")} ${group}`) : null
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Played: a parsed log or an accepted result — the page's own rule. */
function isPlayed(slot: SeriesSlot, teams: Encounter["teams"]): boolean {
  return slot.match != null || acceptedScore(slot.game, teams) != null;
}

/**
 * Pip hue, in the same precedence the aria summary below reads out: in-progress
 * first, then never-played, then the winner's side, then a tie.
 */
function pipToneClass(slot: SeriesSlot, teams: Encounter["teams"]): string {
  if (slot.isLive)
    return "border-[color:var(--aqt-status-live)] ring-2 ring-[color:color-mix(in_srgb,var(--aqt-status-live)_18%,transparent)]";
  if (!isPlayed(slot, teams)) return "border-dashed border-[color:var(--aqt-border-2)]";
  if (slot.winner === 1) return "bg-[color:var(--aqt-teal)]";
  if (slot.winner === 2) return "bg-[color:var(--aqt-rose)]";
  return "bg-[color:var(--aqt-amber)]";
}

/**
 * One pip per slot of the format: filled in the winner's hue, hollow for a map
 * the series never needed, ringed for the map in progress. This is what makes a
 * 3–1 in a Bo5 legible as "four maps played, one spare".
 */
function MapPips({
  slots,
  teams,
  names
}: Readonly<{ slots: SeriesSlot[]; teams: Encounter["teams"]; names: Duel<string> }>) {
  const t = useTranslations();
  const summary = slots
    .map((slot) => {
      if (slot.isLive) return t("encounters.state.live");
      if (!isPlayed(slot, teams)) return t("encounters.detail.pipUnplayed");
      if (!slot.winner) return t("encounters.detail.tie");
      return slot.winner === 1 ? names.one : names.two;
    })
    .join(", ");

  return (
    <div
      className="flex items-center gap-1"
      role="img"
      aria-label={t("encounters.detail.pipsAria", { summary })}
    >
      {slots.map((slot) => (
        <span
          key={slot.index}
          aria-hidden
          className={cn(
            "h-4.5 w-2.75 rounded-xs border border-transparent",
            pipToneClass(slot, teams)
          )}
        />
      ))}
    </div>
  );
}
