"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { DndContext, DragOverlay, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";

import { teamAccent } from "@/app/balancer/mix/pickup-chrome";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { InlineEditText } from "@/components/kit/InlineEditText";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { useDragSensors } from "@/hooks/useDragSensors";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { cn } from "@/lib/utils";

import type { MatchupGroup, MixOwner } from "../pickup-lineup";
import { EmptySeat, SeatDragPreview, SeatRow, type ActiveSeatDrag } from "./SeatRow";

/** Team, seam, team. The seam names the lane or the role both sides fill; on a narrow card it keeps only the mark. */
const TABLE_CLASS =
  "grid grid-cols-[minmax(0,1fr)_3.5rem_minmax(0,1fr)] @max-md/lobby:grid-cols-[minmax(0,1fr)_1.75rem_minmax(0,1fr)]";
/** On a card as wide as the page a name keeps its rank in sight. */
const WIDTH_CLASS = "mx-auto w-full max-w-4xl";

type VariantViewTeam = { name: string; averageRank: number | null };

/**
 * A lobby's two teams face to face: each row is a pair of opponents, by lane or by role, so "who plays whom" is read
 * off the table and not looked up in two lists. Before the lobby has teams the same table shows its free seats, and
 * forming them moves nothing. The card around it (`PickupTeamsPanel`) is its frame and its container (`lobby`).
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
  const canDrag = canWrite && onSwapSeats != null;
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

  const side = (group: MatchupGroup, teamIndex: 0 | 1, label: string | null) => (
    <ul aria-label={[teams[teamIndex].name, label].filter(Boolean).join(", ")} className="min-w-0">
      {Array.from({ length: group.size }, (_, row) => {
        const seat = group.sides[teamIndex][row];
        if (seat == null) return <EmptySeat key={`free-${row}`} />;
        return (
          <SeatRow
            key={`${seat.uuid}:${seat.role}`}
            seat={seat}
            owner={owner}
            teamIndex={teamIndex}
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
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveDrag(null)}
    >
      <div className={cn(TABLE_CLASS, WIDTH_CLASS, "px-4 pb-1.5 pt-2.5")}>
        <TeamHead
          team={teams[0]}
          teamIndex={0}
          // Withheld during capture, so the image carries no pencil.
          onRename={canWrite && !capturing ? onRenameTeam : undefined}
        />
        <span aria-hidden="true" />
        <TeamHead team={teams[1]} teamIndex={1} onRename={canWrite && !capturing ? onRenameTeam : undefined} />
      </div>
      <div className={cn(WIDTH_CLASS, "px-2 pb-2")}>
        {groups.map((group, index) => {
          const label =
            group.lane != null
              ? t("lane", { number: group.lane })
              : group.role != null
                ? slotLabel(group.role)
                : null;
          return (
            <div
              key={group.key}
              // The rule takes back the pixel it adds: however the seats are grouped, the table keeps its height.
              className={cn(TABLE_CLASS, index > 0 && "-mt-px border-t border-[color:var(--aqt-overlay-border)]")}
            >
              {side(group, 0, label)}
              <span className="flex items-center justify-center text-label text-[color:var(--aqt-fg-faint)]">
                {group.role != null ? (
                  <IconTooltip label={label ?? group.role}>
                    <PlayerRoleIcon role={group.role} ontology={owner.ontology} size={18} decorative />
                  </IconTooltip>
                ) : label != null ? (
                  <>
                    <span aria-hidden="true" className="whitespace-nowrap @max-md/lobby:hidden">
                      {label}
                    </span>
                    <span aria-hidden="true" className="hidden @max-md/lobby:inline">
                      {group.lane}
                    </span>
                  </>
                ) : null}
              </span>
              {side(group, 1, label)}
            </div>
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
  const mirrored = teamIndex === 1;
  return (
    <div className={cn("flex min-h-7 min-w-0 items-center gap-2", mirrored && "flex-row-reverse")}>
      <span
        aria-hidden="true"
        className={cn("h-3.5 w-[3px] shrink-0 rounded-sm", teamAccent(teamIndex).bar)}
      />
      <h3 className="min-w-0">
        <InlineEditText
          quiet
          value={team.name}
          label={t("teamName")}
          canEdit={onRename != null}
          onSave={(next) => onRename?.(teamIndex, next)}
          className={mirrored ? "flex-row-reverse" : undefined}
          textClassName="font-display text-ui font-bold text-[color:var(--aqt-fg)]"
        />
      </h3>
      {team.averageRank == null ? null : (
        <span
          title={t("average")}
          className={cn(
            "aqt-tnum shrink-0 text-caption text-[color:var(--aqt-fg-muted)]",
            mirrored ? "mr-auto" : "ml-auto",
            // A phone's width goes to the name and its pencil; the gap between the teams is said below them.
            onRename && "@max-md/lobby:hidden"
          )}
        >
          {Math.round(team.averageRank)}
        </span>
      )}
    </div>
  );
}
