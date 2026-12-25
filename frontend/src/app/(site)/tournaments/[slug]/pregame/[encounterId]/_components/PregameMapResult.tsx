"use client";

import { useState } from "react";
import { AlertTriangle, Check, Equal, Hourglass, Lock, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { TeamLogo, type TeamNameInput } from "@/components/TeamName";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { SIDE_TEXT } from "@/components/match/EncounterAtoms";
import { MapReportDialog } from "@/components/pick-ban/MapReportDialog";
import { acceptedScore, pickBanSeats } from "@/components/pick-ban/pick-ban-model";
import type { PregameCharacterBoard } from "@/disciplines/types";
import { duelSeats, seatTeam, type Duel } from "@/lib/encounter/seats";
import { cn } from "@/lib/utils";
import type { EncounterTeam } from "@/types/encounter.types";
import type { PickBanGame, PickBanGameClaim } from "@/types/tournament.types";

import { PregameCharacterBans } from "./PregameCharacterBans";
import type { RoomMetadata } from "./usePregameRoomData";

interface PregameMapResultProps {
  encounterId: number;
  /** The map's name, already resolved against the catalog by the room. */
  mapName: string;
  /** The participation the viewer captains; null for a spectator: they watch the step, they never file a report. */
  viewerTeamId: number | null;
  /** The encounter's live seats: names, logos and the slot order of the two claim tiles. */
  teams: EncounterTeam[];
  /**
   * This position's game — the result authority for it. Null only while the
   * server has not opened one (an older payload); the screen then shows the
   * map and no claims.
   */
  game: PickBanGame | null;
  /**
   * This map's hero board — who banned or protected what, what is unavailable
   * here and what is left. Its `actions` are empty when the encounter runs no
   * hero phase, and the section then renders nothing at all.
   */
  heroBoard: PregameCharacterBoard;
  /**
   * The room's game's metadata, as the bans' module slot needs it: loading, failed (with a retry) or ready.
   */
  metadata: RoomMetadata;
  /**
   * Who starts on which side of this map, when the room picked sides — read
   * before the lobby is set up, like the bans.
   */
  sides?: React.ReactNode;
  /** The only heroes this map is played with, when the rules name them: the lobby is set up by them, like the bans. */
  playable?: React.ReactNode;
  /**
   * The hero session's undo affordance, rendered under the bans (or the sides)
   * it would take back. Supplied as a node because the consent flow needs the
   * room's query keys and catalog, neither of which this screen otherwise knows about.
   */
  heroUndo?: React.ReactNode;
  /** Query keys to invalidate once a report lands. */
  invalidateKeys: unknown[][];
  /** Catalog for naming the played map when there was no veto pick. */
  mapChoices?: ReadonlyArray<{ id: number; name: string }>;
  /** The report dialog also files the game's match by its id (a tournament game of a game with a match fetcher). */
  matchImport?: boolean;
}

/** What a side's claim tile may show, in the order the phase moves through. */
type ClaimState = "waiting" | "sealed" | "filed";

/**
 * The loop's third phase: the map is picked, its heroes are banned, so the map
 * is played — and BOTH captains confirming its score is what opens the next
 * map's bans (backend: `map_report.submit_map_report` ->
 * `pick_ban_session.advance_to_next_round`).
 *
 * Two things stand here, in the order the captains need them: what to switch off in the lobby, then the two claims
 * with a verdict between them: equals once they agree, a cross once they do not. The stage above names the map.
 *
 * The opponent's numbers stay hidden until both reports are in: the two are
 * meant to be independent claims that reconcile, and showing one first would
 * turn the second into a copy of it — hence `sealed`, a filed-but-withheld
 * tile rather than a blank one. The viewer's OWN numbers are never withheld
 * from them (they typed them). Once both are in and they disagree, both are
 * shown — there is nothing left to bias, and an admin resolves it.
 */
export function PregameMapResult({
  encounterId,
  mapName,
  viewerTeamId,
  teams,
  game,
  heroBoard,
  metadata,
  sides,
  playable,
  heroUndo,
  invalidateKeys,
  mapChoices,
  matchImport
}: Readonly<PregameMapResultProps>) {
  const t = useTranslations("pickBan.room");
  const [dialogOpen, setDialogOpen] = useState(false);

  const [seatOne, seatTwo] = duelSeats(teams);
  const seats = pickBanSeats(teams);
  const claims = game?.claims ?? [];
  const claimOf = (seat: EncounterTeam | null) =>
    claims.find((claim) => claim.claimant_team_id === seat?.id) ?? null;
  const claimOne = claimOf(seatOne);
  const claimTwo = claimOf(seatTwo);
  const ownClaim =
    viewerTeamId != null && viewerTeamId === seatOne?.id
      ? claimOne
      : viewerTeamId != null && viewerTeamId === seatTwo?.id
        ? claimTwo
        : null;
  const bothFiled = claimOne != null && claimTwo != null;
  const disputed = game?.state === "disputed";
  const accepted = acceptedScore(game, teams);
  const hasBoard = heroBoard.actions.length > 0 || heroBoard.banned.length > 0;

  /** A seat's tile shows its numbers when both claims are in, or when they are the viewer's own. */
  const visibleTo = (seat: EncounterTeam | null) =>
    bothFiled || (viewerTeamId != null && viewerTeamId === seat?.id);
  /** One claim as a scoreline in slot order, whoever filed it. */
  const claimScore = (claim: PickBanGameClaim | null): Duel<number> | null =>
    claim == null
      ? null
      : {
          one: claim.results.find((line) => line.encounter_team_id === seatOne?.id)?.score ?? 0,
          two: claim.results.find((line) => line.encounter_team_id === seatTwo?.id)?.score ?? 0
        };

  const setup = hasBoard || sides != null || playable != null;

  return (
    <>
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] items-start gap-4",
          setup && "lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]"
        )}
      >
        {setup ? (
          <Card>
            <CardContent className="flex flex-col gap-6 pt-6">
              {sides}
              {playable}
              {hasBoard ? (
                <PregameCharacterBans
                  encounterId={encounterId}
                  metadata={metadata}
                  board={heroBoard}
                  teams={teams}
                />
              ) : null}
              {/* Directly under the list it corrects: a wrong ban is noticed
                  HERE, reading the lobby setup, not back in the closed grid. */}
              {heroUndo}
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle asChild className="font-display text-title font-bold">
              <h2>{t("mapResult.title")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {/* `minmax(0,…)`, never plain `1fr`: a grid item would not shrink under a long team name. */}
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-3 sm:gap-5">
              <ClaimTile
                name={seatOne?.name ?? t("tbd")}
                team={seatTeam(seatOne)}
                report={claimScore(claimOne)}
                revealed={visibleTo(seatOne)}
                slot={1}
              />
              <Verdict bothFiled={bothFiled} disputed={disputed} />
              <ClaimTile
                name={seatTwo?.name ?? t("tbd")}
                team={seatTeam(seatTwo)}
                report={claimScore(claimTwo)}
                revealed={visibleTo(seatTwo)}
                slot={2}
              />
            </div>

            {viewerTeamId != null && game != null ? (
              <Button
                size="lg"
                className="w-full"
                onClick={() => setDialogOpen(true)}
                variant={ownClaim == null && accepted == null ? "default" : "outline"}
              >
                {accepted != null
                  ? t("mapResult.view")
                  : ownClaim == null
                    ? t("mapResult.report")
                    : t("mapResult.amend")}
              </Button>
            ) : null}

            {accepted != null ? (
              <p
                data-game-state="confirmed"
                className="flex items-start gap-2 text-body text-[color:var(--aqt-positive)]"
              >
                <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
                {t("mapResult.accepted", { first: accepted.one, second: accepted.two })}
              </p>
            ) : disputed ? (
              <p
                data-game-state="disputed"
                className="flex items-start gap-2 text-body text-[color:var(--aqt-amber)]"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                {t("mapReport.disputedHint")}
              </p>
            ) : (
              <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("mapResult.hint")}</p>
            )}
          </CardContent>
        </Card>
      </div>

      {viewerTeamId != null && dialogOpen && game != null ? (
        <MapReportDialog
          encounterId={encounterId}
          game={game}
          mapName={mapName}
          seats={seats}
          viewerTeamId={viewerTeamId}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          mapChoices={mapChoices}
          invalidateKeys={invalidateKeys}
          matchImport={matchImport}
        />
      ) : null}
    </>
  );
}

/**
 * One seat's claim: the team, and either its two digits or the reason they are not on screen. The digits keep their
 * size in every state, so nothing moves under the reader as reports land.
 */
function ClaimTile({
  name,
  team,
  report,
  revealed,
  slot
}: Readonly<{
  name: string;
  team: TeamNameInput | null | undefined;
  /** The claim as a scoreline in slot order, or null while it is unfiled. */
  report: Duel<number> | null;
  revealed: boolean;
  slot: 1 | 2;
}>) {
  const t = useTranslations("pickBan.room");
  const state: ClaimState = report == null ? "waiting" : revealed ? "filed" : "sealed";
  const StateIcon = state === "waiting" ? Hourglass : state === "sealed" ? Lock : Check;
  const announced =
    report == null
      ? t("mapResult.pending", { team: name })
      : revealed
        ? t("mapResult.filedScore", { team: name, first: report.one, second: report.two })
        : t("mapResult.filed", { team: name });

  return (
    <div data-claim={state} className="flex min-w-0 flex-col items-center gap-2.5 text-center">
      <span className="sr-only">{announced}</span>
      <span className="flex w-full min-w-0 items-center justify-center gap-2" aria-hidden>
        <TeamLogo team={team} size="sm" />
        <span
          title={name}
          className={cn("min-w-0 truncate text-body font-semibold", SIDE_TEXT[slot])}
        >
          {name}
        </span>
      </span>

      <span aria-hidden className="font-display text-display font-bold leading-none tabular-nums">
        {state === "filed" && report != null ? (
          <>
            {report.one}
            <span className="text-[color:var(--aqt-fg-faint)]">:</span>
            {report.two}
          </>
        ) : (
          <span className="text-[color:var(--aqt-fg-faint)]">?:?</span>
        )}
      </span>

      <span
        aria-hidden
        className={cn(
          "inline-flex items-center gap-1.5 text-caption",
          state === "waiting"
            ? "text-[color:var(--aqt-fg-muted)]"
            : "text-[color:var(--aqt-positive)]"
        )}
      >
        <StateIcon className="size-3.5 shrink-0" />
        {t(`mapResult.claim.${state}`)}
      </span>
    </div>
  );
}

/** The operator between the two claims: `=` once they agree, `≠` once they clash. */
function Verdict({ bothFiled, disputed }: Readonly<{ bothFiled: boolean; disputed: boolean }>) {
  const t = useTranslations("pickBan.room");
  const tone = !bothFiled ? "pending" : disputed ? "bad" : "good";
  const Icon = tone === "pending" ? Hourglass : tone === "bad" ? X : Equal;
  const label = t(
    `mapResult.verdict.${tone === "pending" ? "waiting" : tone === "bad" ? "disagree" : "agree"}`
  );

  return (
    <output className="flex items-center self-center" title={label}>
      <span className="sr-only">{label}</span>
      <Icon
        aria-hidden
        className={cn(
          "size-6",
          tone === "good"
            ? "text-[color:var(--aqt-positive)]"
            : tone === "bad"
              ? "text-[color:var(--aqt-amber)]"
              : "text-[color:var(--aqt-fg-faint)]"
        )}
        strokeWidth={2.5}
      />
    </output>
  );
}
