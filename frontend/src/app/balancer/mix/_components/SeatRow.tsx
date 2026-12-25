"use client";

import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useTranslations } from "next-intl";
import { AlertCircle, Crown } from "lucide-react";

import { lineupSeatKey, playerTransitionName } from "@/app/balancer/mix/_room/room-model";
import { AWAY_TEXT_CLASS } from "@/app/balancer/mix/pickup-chrome";
import { PersonLabel } from "@/components/PlayerName";
import { RankCrest } from "@/components/RankCrest";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { cn } from "@/lib/utils";

import type { MixOwner, PickupSeat } from "../pickup-lineup";

export type ActiveSeatDrag = { uuid: string; role: string; teamIndex: number; seat: PickupSeat };

/** A free place at the table, before the lobby has teams. */
export function EmptySeat() {
  return (
    <li aria-hidden="true" className="flex h-8 items-center px-2">
      <span className="h-6 flex-1 rounded-md border border-dashed border-[color:var(--aqt-border-3)]" />
    </li>
  );
}

/**
 * One seat, its rank turned to the opponent across the table: the second team's rows are mirrored.
 *
 * Wired as both drag source and drop target under the same id (dnd-kit tracks the two registries independently, so
 * this is safe): drag it onto another team's seat of the same role to swap them. Cross-role or same-team drops are
 * still accepted here and left to the server's 422 -- this only dims a target that obviously cannot work, it does not
 * duplicate that validation.
 */
export function SeatRow({
  seat,
  owner,
  teamIndex,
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
  const dragData: ActiveSeatDrag = { uuid: seat.uuid, role: seat.role, teamIndex, seat };
  const draggable = useDraggable({ id: seat.uuid, data: dragData, disabled: !canDrag });
  const droppable = useDroppable({ id: seat.uuid, data: dragData, disabled: !canDrag });
  const mirrored = teamIndex === 1;
  const isDropReady =
    droppable.isOver &&
    activeDrag != null &&
    activeDrag.uuid !== seat.uuid &&
    activeDrag.role === seat.role &&
    activeDrag.teamIndex !== teamIndex;
  const name = (
    <PersonLabel
      display={seat.display}
      tag="hidden"
      className={cn(
        "text-body",
        mine ? "font-semibold text-[color:var(--aqt-teal)]" : "font-medium text-[color:var(--aqt-fg)]"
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
        "group/seat flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 transition-colors",
        mirrored && "flex-row-reverse",
        // The two teams face each other, so a swap is a sideways drag: up and down stays the page's scroll.
        canDrag && "touch-pan-y active:cursor-grabbing",
        draggable.isDragging
          ? "opacity-40"
          : isDropReady
            ? "bg-[color:color-mix(in_srgb,var(--aqt-teal)_14%,transparent)]"
            : onOpen && "hover:bg-[color:var(--aqt-overlay-2)]"
      )}
    >
      <span className={cn("flex min-w-0 flex-1", mirrored && "justify-end")}>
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
      {away ? <span className={AWAY_TEXT_CLASS}>{tRoom("away")}</span> : null}
      {seat.offRole ? (
        <IconTooltip
          label={tTeams("offRole")}
          hint={tTeams("offRoleHint")}
          className="size-4 shrink-0 items-center justify-center text-[color:var(--aqt-amber)]"
        >
          <AlertCircle className="size-3.5" aria-hidden="true" />
        </IconTooltip>
      ) : null}
      {seat.isCaptain ? (
        <IconTooltip label={tRoom("captain")} className="flex shrink-0 items-center">
          <Crown aria-hidden className="size-3.5 text-[color:var(--aqt-amber)]" />
        </IconTooltip>
      ) : onMakeCaptain ? (
        // Quiet until the row is under the pointer or its name has focus: twelve grey crowns say nothing. A finger
        // makes a captain from the player's sheet.
        <IconTooltip
          control
          label={tRoom("makeCaptain")}
          className="hidden shrink-0 group-focus-within/seat:inline-flex group-hover/seat:inline-flex"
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
      <SeatRank seat={seat} owner={owner} mirrored={mirrored} />
    </li>
  );
}

/** The dragged seat's own row, detached from the list, following the pointer. */
export function SeatDragPreview({ seat, owner }: Readonly<{ seat: PickupSeat; owner: MixOwner }>) {
  const tRoom = useTranslations("mixes.room");
  return (
    <Card className="flex h-8 cursor-grabbing items-center gap-2 rounded-lg border-[color:var(--aqt-teal)] px-2">
      <PersonLabel
        display={seat.display}
        tag="hidden"
        className="flex-1 text-body font-medium text-[color:var(--aqt-fg)]"
      />
      {/* No tooltip: the pointer sits on this ghost for the whole drag. */}
      {seat.isCaptain ? (
        <span role="img" aria-label={tRoom("captain")} className="flex shrink-0 items-center">
          <Crown aria-hidden className="size-3.5 text-[color:var(--aqt-amber)]" />
        </span>
      ) : null}
      <SeatRank seat={seat} owner={owner} mirrored={false} />
    </Card>
  );
}

/**
 * The number the solver balanced on, behind its crest. In ranker mode that is the effective rating, so the host's own
 * open rating is a hover away -- only when the correction actually moved it.
 */
function SeatRank({ seat, owner, mirrored }: Readonly<{ seat: PickupSeat; owner: MixOwner; mirrored: boolean }>) {
  const t = useTranslations("mixes.teams");
  const effective = seat.rating == null ? null : Math.round(seat.rating);
  const open = seat.openRating == null ? null : Math.round(seat.openRating);
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <RankCrest rank={seat.rating} grid={owner.grid} className="@max-md/lobby:hidden" />
      <span
        title={
          open != null && effective != null && open !== effective
            ? t("openRatingHint", { open: String(open), effective: String(effective) })
            : undefined
        }
        className={cn(
          "aqt-tnum min-w-9 text-body font-semibold text-[color:var(--aqt-fg)]",
          mirrored ? "text-left" : "text-right"
        )}
      >
        {effective ?? "\u2014"}
      </span>
    </span>
  );
}
