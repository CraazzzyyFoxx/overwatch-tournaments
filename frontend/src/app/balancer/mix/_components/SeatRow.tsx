"use client";

import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useTranslations } from "next-intl";
import { Crown, GripVertical } from "lucide-react";

import { lineupSeatKey, playerTransitionName } from "@/app/balancer/mix/_room/room-model";
import { AWAY_TEXT_CLASS } from "@/app/balancer/mix/pickup-chrome";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { cn } from "@/lib/utils";

import type { MixOwner, PickupSeat } from "../pickup-lineup";

export type ActiveSeatDrag = {
  uuid: string;
  role: string;
  teamIndex: number;
  /** `null` outside any lane. */
  lane: number | null;
  seat: PickupSeat;
};

/** The server's rule for a swap: one role, and either two teams or two lanes of one team. */
function canSwap(first: ActiveSeatDrag, second: ActiveSeatDrag): boolean {
  if (first.role !== second.role) return false;
  if (first.teamIndex !== second.teamIndex) return true;
  return first.lane != null && second.lane != null && first.lane !== second.lane;
}

/** The block of a seat, tall enough to be read across a desk. A phone keeps both teams side by side: the rank goes under the name. */
const SEAT_CLASS = cn(
  "flex h-13 min-w-0 items-center gap-2 rounded-lg border px-2.5 @3xl/lobby:h-14 @3xl/lobby:gap-3 @3xl/lobby:px-3.5",
  "@max-xl/lobby:grid @max-xl/lobby:grid-cols-[auto_auto_auto_minmax(0,1fr)] @max-xl/lobby:content-center",
  "@max-xl/lobby:gap-x-2 @max-xl/lobby:gap-y-0 @max-xl/lobby:px-2"
);

/** A free place at the table, before the lobby has teams. */
export function EmptySeat() {
  return <li aria-hidden="true" className="h-9 rounded-lg border border-dashed border-[color:var(--aqt-border-3)]" />;
}

/**
 * One seat as a block of its own: the role, the crest, the name, the rank the solver balanced on.
 *
 * Wired as both drag source and drop target under the same id (dnd-kit tracks the two registries independently, so
 * this is safe): drag it onto a seat it can swap with (`canSwap`). No other seat is a target, so a drop there does
 * nothing.
 */
export function SeatRow({
  seat,
  owner,
  teamIndex,
  lane,
  canDrag,
  activeDrag,
  away = false,
  mine = false,
  onOpen,
  onMakeCaptain
}: Readonly<{
  seat: PickupSeat;
  owner: MixOwner;
  teamIndex: number;
  /** The lane the seat stands on; `null` in a table without lanes. */
  lane: number | null;
  canDrag: boolean;
  activeDrag: ActiveSeatDrag | null;
  /** Stepped away but still seated in this lineup (spec §7.4). */
  away?: boolean;
  /** The viewer's own seat. */
  mine?: boolean;
  /** Opens the player's sheet from their name. Omitted -- a viewer, or a screenshot. */
  onOpen?: () => void;
  /** Omitted -- no "Make captain" (a viewer, a live lineup, a screenshot, or this seat already wears the crown). */
  onMakeCaptain?: () => void;
}>) {
  const tRoom = useTranslations("mixes.room");
  const tTeams = useTranslations("mixes.teams");
  const tLineup = useTranslations("mixes.lineup");
  const dragData: ActiveSeatDrag = { uuid: seat.uuid, role: seat.role, teamIndex, lane, seat };
  const draggable = useDraggable({ id: seat.uuid, data: dragData, disabled: !canDrag });
  const droppable = useDroppable({
    id: seat.uuid,
    data: dragData,
    disabled: !canDrag || activeDrag == null || !canSwap(activeDrag, dragData)
  });
  const slotLabel = useSlotLabel(owner.ontology);
  const isDropReady = droppable.isOver;
  const name = (
    <PersonLabel
      display={seat.display}
      tagClassName="@max-3xl/lobby:hidden"
      className={cn(
        "text-ui font-semibold @3xl/lobby:text-base @max-xl/lobby:text-body",
        mine ? "text-[color:var(--aqt-teal)]" : "text-[color:var(--aqt-fg)]"
      )}
    />
  );

  return (
    <li
      ref={(node) => {
        draggable.setNodeRef(node);
        droppable.setNodeRef(node);
      }}
      // Pointer only (`useDragSensors`): without dnd-kit's `attributes` the row stays a list item, not a dead button.
      {...draggable.listeners}
      // The same name the player wears in the people list and in the room, so forming teams, paging the options and
      // entering the room all fly them from one place to the next.
      style={{ viewTransitionName: playerTransitionName(lineupSeatKey(seat.uuid)) }}
      className={cn(
        SEAT_CLASS,
        "group/seat transition-colors",
        // Up and down stays the page's scroll: between teams a swap is a sideways drag, between lanes it has the grip.
        canDrag && "touch-pan-y active:cursor-grabbing",
        draggable.isDragging
          ? "border-[color:var(--aqt-border)] opacity-40"
          : isDropReady
            ? "border-[color:var(--aqt-teal)] bg-[color:color-mix(in_srgb,var(--aqt-teal)_10%,transparent)]"
            : "border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)]",
        onOpen && !isDropReady && "hover:bg-[color:var(--aqt-overlay-3)]"
      )}
    >
      {owner.showsRoles ? (
        <IconTooltip
          label={`${slotLabel(seat.role)}${seat.subRole ? ` \u00B7 ${seat.subRole}` : ""}${seat.offRole ? ` \u00B7 ${tTeams("offRole")}` : ""}`}
          hint={seat.offRole ? tTeams("offRoleHint") : undefined}
          className="relative shrink-0 items-center justify-center @max-xl/lobby:col-start-2 @max-xl/lobby:row-start-2 @max-xl/lobby:[zoom:0.65]"
        >
          <PlayerRoleIcon role={seat.role} ontology={owner.ontology} size={22} decorative />
          {seat.offRole ? (
            // On the role it is about, not among the marks of the player.
            <span
              data-off-role=""
              aria-hidden="true"
              className="absolute -right-1 -top-1 size-2.5 rounded-full border-2 border-[color:var(--aqt-card)] bg-[color:var(--aqt-amber)]"
            />
          ) : null}
        </IconTooltip>
      ) : null}
      <RankCrest
        rank={seat.rating}
        grid={owner.grid}
        size={30}
        // The narrowest phones have room for the rank or its crest, not for both.
        className="@max-[18rem]/lobby:hidden @max-xl/lobby:col-start-1 @max-xl/lobby:row-span-2 @max-xl/lobby:row-start-1"
      />
      <span className="flex min-w-0 flex-1 @max-xl/lobby:col-span-3 @max-xl/lobby:col-start-2 @max-xl/lobby:row-start-1">
        {onOpen ? (
          <Button
            type="button"
            variant="link"
            size="inline"
            aria-label={tLineup("advancedFor", { name: seat.display.name })}
            onClick={onOpen}
            className="min-w-0 max-w-full shrink justify-start"
          >
            {name}
          </Button>
        ) : (
          name
        )}
      </span>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1.5 empty:hidden @max-xl/lobby:col-start-4 @max-xl/lobby:row-start-2 @max-xl/lobby:min-w-0",
          // The grip below stands in the same cell.
          canDrag && lane != null && "pointer-coarse:@max-xl/lobby:pr-5"
        )}
      >
        {away ? <span className={cn(AWAY_TEXT_CLASS, "min-w-0 shrink truncate")}>{tRoom("away")}</span> : null}
        {seat.isCaptain ? (
          <IconTooltip label={tRoom("captain")} className="flex shrink-0 items-center">
            <Crown aria-hidden className="size-4 text-[color:var(--aqt-amber)]" />
          </IconTooltip>
        ) : onMakeCaptain ? (
          // Quiet until the row is under the pointer or its name has focus: twelve grey crowns say nothing. A finger
          // makes a captain from the player's sheet.
          <IconTooltip
            control
            label={tRoom("makeCaptain")}
            className="hidden group-focus-within/seat:inline-flex group-hover/seat:inline-flex"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={tRoom("makeCaptain")}
              onClick={onMakeCaptain}
              className="text-[color:var(--aqt-fg-faint)] hover:text-[color:var(--aqt-amber)]"
            >
              <Crown aria-hidden />
            </Button>
          </IconTooltip>
        ) : null}
      </span>
      <SeatRating
        seat={seat}
        className={cn("@max-xl/lobby:row-start-2", owner.showsRoles ? "@max-xl/lobby:col-start-3" : "@max-xl/lobby:col-start-2")}
      />
      {canDrag && lane != null ? (
        // A finger's way to a teammate's lane, above or below: the rest of the row scrolls the page.
        <span
          aria-hidden="true"
          className="-m-2 hidden shrink-0 touch-none p-2 text-[color:var(--aqt-fg-faint)] pointer-coarse:block @max-xl/lobby:col-start-4 @max-xl/lobby:row-start-2 @max-xl/lobby:justify-self-end"
        >
          <GripVertical className="size-4" />
        </span>
      ) : null}
    </li>
  );
}

/** The dragged seat's own block, detached from the list, following the pointer. */
export function SeatDragPreview({ seat, owner }: Readonly<{ seat: PickupSeat; owner: MixOwner }>) {
  const tRoom = useTranslations("mixes.room");
  return (
    <Card className="flex h-13 cursor-grabbing items-center gap-2.5 rounded-lg border-[color:var(--aqt-teal)] px-3">
      <RankCrest rank={seat.rating} grid={owner.grid} size={30} tooltip={false} />
      <PersonLabel
        display={seat.display}
        tag="hidden"
        className="flex-1 text-ui font-semibold text-[color:var(--aqt-fg)]"
      />
      {/* No tooltip: the pointer sits on this ghost for the whole drag. */}
      {seat.isCaptain ? (
        <span role="img" aria-label={tRoom("captain")} className="flex shrink-0 items-center">
          <Crown aria-hidden className="size-4 text-[color:var(--aqt-amber)]" />
        </span>
      ) : null}
      <SeatRating seat={seat} />
    </Card>
  );
}

/**
 * The number the solver balanced on. In ranker mode that is the effective rating, so the host's own open rating is a
 * hover away -- only when the correction actually moved it.
 */
function SeatRating({ seat, className }: Readonly<{ seat: PickupSeat; className?: string }>) {
  const t = useTranslations("mixes.teams");
  const effective = seat.rating == null ? null : Math.round(seat.rating);
  const open = seat.openRating == null ? null : Math.round(seat.openRating);
  return (
    <span
      title={
        open != null && effective != null && open !== effective
          ? t("openRatingHint", { open: String(open), effective: String(effective) })
          : undefined
      }
      className={cn(
        "aqt-tnum shrink-0 text-base font-bold text-[color:var(--aqt-fg)] @3xl/lobby:text-lg @max-xl/lobby:text-caption",
        className
      )}
    >
      {effective ?? "\u2014"}
    </span>
  );
}
