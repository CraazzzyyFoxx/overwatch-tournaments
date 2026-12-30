"use client";

import { Fragment, useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";

import { DndContext, DragOverlay, pointerWithin, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";

import { teamAccent } from "@/app/balancer/mix/pickup-chrome";
import { InlineEditText } from "@/components/kit/InlineEditText";
import { useDragSensors } from "@/hooks/useDragSensors";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { cn } from "@/lib/utils";

import type { MatchupGroup, MixOwner } from "../pickup-lineup";
import { EmptySeat, SeatDragPreview, SeatRow, type ActiveSeatDrag } from "./SeatRow";

/** Team, seam, team. The seam says "VS", or the lane both sides stand on; a phone keeps only the lane's number. */
const TABLE_CLASS =
  "grid grid-cols-[minmax(0,1fr)_var(--seam)_minmax(0,1fr)] @3xl/lobby:grid-cols-[minmax(0,1fr)_4rem_minmax(0,1fr)] @max-xl/lobby:grid-cols-[minmax(0,1fr)_1.25rem_minmax(0,1fr)] @max-xl/lobby:px-2";
const SEAM_CLASS =
  "flex items-center justify-center border-x border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] text-label font-semibold text-[color:var(--aqt-fg-faint)] @max-xl/lobby:border-0 @max-xl/lobby:bg-transparent";

type VariantViewTeam = { name: string; averageRank: number | null };

/**
 * A lobby's two teams side by side, a block per player: each row is a pair of opponents, by lane or by role, so "who
 * plays whom" is read across and not looked up in two lists. Before the lobby has teams the same table shows its free
 * seats as empty lines. The card around it (`PickupTeamsPanel`) is its frame and its container (`lobby`).
 */
export function VariantView({
  teams,
  groups,
  owner,
  canWrite,
  capturing,
  onRenameTeam,
  onSwapSeats,
  awayUuids,
  myUuid = null,
  onMakeCaptain,
  openableUuids,
  onOpenPlayer
}: Readonly<{
  teams: readonly [VariantViewTeam, VariantViewTeam];
  groups: readonly MatchupGroup[];
  /** The mix owner's game: names, glyphs and the grid of every seat. */
  owner: MixOwner;
  canWrite: boolean;
  /** A screenshot is being taken: every control drops out so the card exports as a plain matchup. */
  capturing: boolean;
  onRenameTeam?: (teamIndex: number, name: string) => void | Promise<unknown>;
  /** Omitted -- seats render without drag handles, matching a `canWrite=false` viewer. */
  onSwapSeats?: (firstUuid: string, secondUuid: string) => void | Promise<unknown>;
  /** Seats whose player stepped away, marked (spec §7.4). */
  awayUuids?: ReadonlySet<string>;
  /** The viewer's own seat. */
  myUuid?: string | null;
  /** Omitted -- no "Make captain" on any seat. */
  onMakeCaptain?: (uuid: string) => void;
  /** Whose names open a sheet: a seat outlives its player's place in the mix, and then there is none to open. */
  openableUuids?: ReadonlySet<string>;
  /** Omitted -- names are plain text. */
  onOpenPlayer?: (uuid: string) => void;
}>) {
  const t = useTranslations("mixes.teams");
  const slotLabel = useSlotLabel(owner.ontology);
  const canDrag = canWrite && !capturing && onSwapSeats != null;
  const [activeDrag, setActiveDrag] = useState<ActiveSeatDrag | null>(null);
  // A plain click on a seat must stay a click, so the drag waits for the house
  // 6px of intent -- see `useDragSensors`.
  const sensors = useDragSensors();

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as ActiveSeatDrag | undefined;
    if (data) setActiveDrag(data);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDrag(null);
    const firstUuid = String(event.active.id);
    const secondUuid = event.over ? String(event.over.id) : null;
    if (!secondUuid || secondUuid === firstUuid || !onSwapSeats) return;
    void onSwapSeats(firstUuid, secondUuid);
  };

  const side = (group: MatchupGroup, teamIndex: 0 | 1, label: string | null, last: boolean) => (
    <ul
      aria-label={[teams[teamIndex].name, label].filter(Boolean).join(", ")}
      className={cn(
        "min-w-0 space-y-1 px-3 @3xl/lobby:px-4 @max-xl/lobby:px-0",
        teamIndex === 0 ? "col-start-1" : "col-start-3",
        // Lanes stand apart, roles run on: their icons already part them.
        group.lane != null ? "pt-3" : group === groups[0] ? "pt-2.5" : "pt-1",
        last && "pb-3 @3xl/lobby:pb-4"
      )}
    >
      {Array.from({ length: group.size }, (_, row) => {
        const seat = group.sides[teamIndex][row];
        if (seat == null) return <EmptySeat key={`free-${row}`} />;
        return (
          <SeatRow
            key={`${seat.uuid}:${seat.role}`}
            seat={seat}
            owner={owner}
            teamIndex={teamIndex}
            lane={group.lane}
            canDrag={canDrag}
            activeDrag={activeDrag}
            away={awayUuids?.has(seat.uuid) ?? false}
            mine={seat.uuid === myUuid}
            onOpen={
              onOpenPlayer && !capturing && openableUuids?.has(seat.uuid) ? () => onOpenPlayer(seat.uuid) : undefined
            }
            onMakeCaptain={
              onMakeCaptain && !capturing && !seat.isCaptain ? () => onMakeCaptain(seat.uuid) : undefined
            }
          />
        );
      })}
    </ul>
  );

  return (
    <DndContext
      sensors={sensors}
      // The seat under the pointer, not the nearest one: a drop on a seat that cannot swap must not reach its neighbour.
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveDrag(null)}
    >
      <div
        className={TABLE_CLASS}
        style={{ "--seam": groups.some((group) => group.lane != null) ? "3.375rem" : "2.5rem" } as CSSProperties}
      >
        <TeamHead
          team={teams[0]}
          teamIndex={0}
          // Withheld during capture, so the image carries no pencil.
          onRename={canWrite && !capturing ? onRenameTeam : undefined}
        />
        <span aria-hidden="true" className={SEAM_CLASS} />
        <TeamHead team={teams[1]} teamIndex={1} onRename={canWrite && !capturing ? onRenameTeam : undefined} />
        {groups.map((group, index) => {
          const label =
            group.lane != null
              ? t("lane", { number: group.lane })
              : group.role != null
                ? slotLabel(group.role)
                : null;
          const last = index === groups.length - 1;
          return (
            <Fragment key={group.key}>
              {side(group, 0, label, last)}
              {group.lane != null ? (
                <span aria-hidden="true" className={cn(SEAM_CLASS, "whitespace-nowrap")}>
                  <span className="@max-xl/lobby:hidden">{label}</span>
                  <span className="@xl/lobby:hidden">{group.lane}</span>
                </span>
              ) : index === 0 ? (
                // One word for the whole matchup, whatever roles its rows fall into.
                <span
                  aria-hidden="true"
                  style={{ gridRow: `2 / span ${groups.length}` }}
                  className={cn(SEAM_CLASS, "col-start-2 font-display text-ui font-bold")}
                >
                  <span className="@max-xl/lobby:hidden">VS</span>
                </span>
              ) : null}
              {side(group, 1, label, last)}
            </Fragment>
          );
        })}
      </div>
      {/* Follows the pointer instead of the seat teleporting under it -- without this dnd-kit still swaps correctly,
          it just looks broken mid-drag (the dragged row snaps back until drop). */}
      <DragOverlay>{activeDrag ? <SeatDragPreview seat={activeDrag.seat} owner={owner} /> : null}</DragOverlay>
    </DndContext>
  );
}

function TeamHead({
  team,
  teamIndex,
  onRename
}: Readonly<{
  team: VariantViewTeam;
  teamIndex: 0 | 1;
  onRename?: (teamIndex: number, name: string) => void | Promise<unknown>;
}>) {
  const t = useTranslations("mixes.teams");
  return (
    <div className="mx-3 flex min-h-12 min-w-0 items-center gap-2.5 border-b border-[color:var(--aqt-border)] @3xl/lobby:mx-4 @max-xl/lobby:mx-0 @max-xl/lobby:min-h-10 @max-xl/lobby:gap-1.5">
      <span aria-hidden="true" className={cn("h-4 w-[3px] shrink-0 rounded-sm", teamAccent(teamIndex).bar)} />
      <h3 className="min-w-0">
        <InlineEditText
          quiet
          value={team.name}
          label={t("teamName")}
          canEdit={onRename != null}
          onSave={(next) => onRename?.(teamIndex, next)}
          textClassName="font-display text-heading font-bold text-[color:var(--aqt-fg)] @max-xl/lobby:text-ui"
        />
      </h3>
      {team.averageRank == null ? null : (
        <span
          title={t("average")}
          className={cn(
            "aqt-tnum ml-auto shrink-0 font-display text-heading font-bold text-[color:var(--aqt-fg)] @max-xl/lobby:text-caption",
            // A phone's width goes to the name and its pencil; the gap between the teams is said below them.
            onRename && "@max-xl/lobby:hidden"
          )}
        >
          <span className="mr-1.5 text-label font-normal text-[color:var(--aqt-fg-dim)] @max-xl/lobby:hidden">
            {t("average")}
          </span>
          {Math.round(team.averageRank)}
        </span>
      )}
    </div>
  );
}
