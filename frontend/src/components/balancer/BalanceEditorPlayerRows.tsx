"use client";

import { Fragment, type CSSProperties, type HTMLAttributes, type Ref } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { Crown } from "lucide-react";
import { useTranslations } from "next-intl";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@craazzzyyfoxx/admin-kit/ui/table";
import { resolveDivisionFromRank } from "@/lib/divisions/grid";
import { cn } from "@/lib/utils";
import { formatSubRoleLabel } from "@/lib/player";
import type { DivisionGrid } from "@/types/workspace.types";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import type { RoleOntology } from "@/lib/roster/ontology";
import type {
  BalancerRosterKey,
  InternalBalancePlayer,
} from "@/types/balancer-admin.types";

import {
  parseInternalBalancePlayerId,
} from "./balance-editor-helpers";
import { isOffRole } from "./balancer-page-helpers";

/**
 * Widths of a team's columns: the name gets what is left, and the preferred roles go when that is too little. Their
 * column closes, it does not leave the table: the rows between players span all four, and a fourth column that no cell
 * sizes would share the name's width.
 */
export const TEAM_COLUMN = {
  role: "w-9",
  player: "",
  prefs: "w-0 @[17.5rem]/team:w-14",
  rank: "w-20",
};

type BalanceEditorPlayerPreviewRowProps = {
  player: InternalBalancePlayer;
  nameOf: (handle: string) => string;
  roleKey: BalancerRosterKey;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  selectedPlayerId?: number | null;
  dragging?: boolean;
  dragHandleProps?: HTMLAttributes<HTMLDivElement>;
  rowRef?: Ref<HTMLDivElement>;
  style?: CSSProperties;
  onSelectPlayer?: (playerId: number | null) => void;
};

type BalanceEditorPlayerTableRowProps = {
  player: InternalBalancePlayer;
  nameOf: (handle: string) => string;
  roleKey: BalancerRosterKey;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  selectedPlayerId?: number | null;
  dragging?: boolean;
  dropActive?: boolean;
  dragHandleProps?: HTMLAttributes<HTMLTableRowElement>;
  rowRef?: Ref<HTMLTableRowElement>;
  style?: CSSProperties;
  onSelectPlayer?: (playerId: number | null) => void;
};

type DroppableRoleSectionProps = {
  teamIndex: number;
  nameOf: (handle: string) => string;
  containerId: string;
  roleKey: BalancerRosterKey;
  players: InternalBalancePlayer[];
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  selectedPlayerId?: number | null;
  /** The active drag cannot legally drop into this role — block + dim it. */
  dropDisabled?: boolean;
  onSelectPlayer?: (playerId: number | null) => void;
};

export function BalanceEditorPlayerPreviewRow({
  player,
  nameOf,
  roleKey,
  divisionGrid,
  ontology,
  selectedPlayerId,
  dragging = false,
  dragHandleProps,
  rowRef,
  style,
  onSelectPlayer,
}: Readonly<BalanceEditorPlayerPreviewRowProps>) {
  return (
    <Card className="@container/team w-80 max-w-[calc(100vw-2rem)] overflow-hidden">
      <Table className="table-fixed">
        <TableBody>
          <BalanceEditorPlayerTableRow
            player={player}
            nameOf={nameOf}
            roleKey={roleKey}
            divisionGrid={divisionGrid}
            ontology={ontology}
            selectedPlayerId={selectedPlayerId}
            dragging={dragging}
            dragHandleProps={dragHandleProps as HTMLAttributes<HTMLTableRowElement> | undefined}
            rowRef={rowRef as Ref<HTMLTableRowElement> | undefined}
            style={style}
            onSelectPlayer={onSelectPlayer}
          />
        </TableBody>
      </Table>
    </Card>
  );
}

function BalanceEditorPlayerTableRow({
  player,
  nameOf,
  roleKey,
  divisionGrid,
  ontology,
  selectedPlayerId,
  dragging = false,
  dropActive = false,
  dragHandleProps,
  rowRef,
  style,
  onSelectPlayer,
}: Readonly<BalanceEditorPlayerTableRowProps>) {
  const t = useTranslations("balancerTool.editor");
  const slotLabel = useSlotLabel(ontology);
  const playerId = parseInternalBalancePlayerId(player);
  const division = resolveDivisionFromRank(divisionGrid, player.assigned_rating);
  const isSelected = playerId !== null && selectedPlayerId === playerId;
  const preferredRoles = player.role_preferences.slice(0, 3);
  const assignedOffRole = isOffRole(player, roleKey);
  const subRoleLabel = formatSubRoleLabel(player.sub_role);

  return (
    <TableRow
      ref={rowRef}
      style={style}
      data-player-id={playerId ?? undefined}
      aria-current={isSelected ? "true" : undefined}
      className={cn(
        "cursor-grab focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing",
        dragging && "opacity-40",
        dropActive && "bg-[color:var(--aqt-overlay-3)]",
      )}
      onClick={() => {
        if (playerId !== null) {
          onSelectPlayer?.(playerId);
        }
      }}
      {...dragHandleProps}
      onKeyDown={(event) => {
        // Space lifts the row, Enter opens its player; while the row is in the air Enter drops it.
        if (event.key === "Enter" && !dragging && playerId !== null) {
          event.preventDefault();
          onSelectPlayer?.(playerId);
          return;
        }
        dragHandleProps?.onKeyDown?.(event);
      }}
    >
      <TableCell className={cn("h-8 py-0 pl-3 pr-0", TEAM_COLUMN.role)}>
        <PlayerRoleIcon role={roleKey} ontology={ontology} size={16} />
      </TableCell>
      <TableCell className="px-2 py-0">
        <div className="flex min-w-0 items-center gap-1.5">
          {player.is_captain ? <Crown aria-hidden className="size-3.5 shrink-0 text-[color:var(--aqt-warm)]" /> : null}
          <span className="min-w-0 truncate font-medium text-[color:var(--aqt-fg)]" title={player.name}>
            {nameOf(player.name)}
          </span>
          {/* Only what the name leaves: sharing the shortage, even 999 to 1, cuts the name by a hair and costs it three letters. */}
          {subRoleLabel ? (
            <span className="min-w-0 flex-1 truncate text-label text-[color:var(--aqt-fg-dim)]" title={subRoleLabel}>
              {subRoleLabel}
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className={cn("p-0", TEAM_COLUMN.prefs)}>
        <div className="hidden items-center justify-end gap-1 @[17.5rem]/team:flex">
          {preferredRoles.map((preference, index) => {
            const highlightPreferredRole = assignedOffRole && index === 0;

            return (
              <span
                key={`${player.uuid}-${preference}-${index}`}
                className="flex items-center justify-center opacity-85"
                title={
                  highlightPreferredRole ? t("offRole", { role: slotLabel(roleKey) }) : undefined
                }
              >
                <PlayerRoleIcon
                  role={preference}
                  ontology={ontology}
                  size={14}
                  color={highlightPreferredRole ? "var(--aqt-amber)" : undefined}
                />
              </span>
            );
          })}
        </div>
      </TableCell>
      <TableCell className={cn("py-0 pl-2 pr-3", TEAM_COLUMN.rank)}>
        <div className="flex items-center justify-end gap-1.5">
          {division != null ? <RankCrest division={division} grid={divisionGrid} size={18} /> : null}
          <span className="min-w-8 text-right font-semibold tabular-nums text-[color:var(--aqt-fg)]">
            {Math.round(player.assigned_rating)}
          </span>
        </div>
      </TableCell>
    </TableRow>
  );
}

function BalanceEditorInsertSlotRow({
  teamIndex,
  roleKey,
  insertIndex,
  disabled = false,
}: Readonly<{
  teamIndex: number;
  roleKey: BalancerRosterKey;
  insertIndex: number;
  disabled?: boolean;
}>) {
  const { setNodeRef, isOver } = useDroppable({
    id: `player-slot:${teamIndex}:${roleKey}:${insertIndex}`,
    data: {
      kind: "insert-slot",
      teamIndex,
      roleKey,
      insertIndex,
    },
    disabled,
  });

  return (
    <TableRow className="h-0 border-0 hover:bg-transparent">
      <TableCell colSpan={4} className="relative h-0 p-0">
        <div ref={setNodeRef} className="absolute inset-x-0 -top-1.5 z-10 h-3">
          <div
            className={cn(
              "absolute inset-x-3 top-1/2 -translate-y-1/2 rounded-full transition-all",
              isOver
                ? "h-1 bg-[color:var(--aqt-teal)]"
                : "h-px bg-transparent",
            )}
          />
        </div>
      </TableCell>
    </TableRow>
  );
}

function DraggableBalanceEditorPlayerTableRow(
  props: BalanceEditorPlayerTableRowProps & {
    player: InternalBalancePlayer;
    teamIndex: number;
    playerIndex: number;
    dropDisabled?: boolean;
  },
) {
  const { attributes, listeners, setNodeRef: setDraggableNodeRef, transform, isDragging } = useDraggable({
    id: props.player.uuid,
  });
  const { setNodeRef: setDroppableNodeRef, isOver } = useDroppable({
    id: `player-row:${props.teamIndex}:${props.roleKey}:${props.player.uuid}`,
    data: {
      kind: "player-row",
      teamIndex: props.teamIndex,
      roleKey: props.roleKey,
      playerIndex: props.playerIndex,
      playerId: props.player.uuid,
    },
    disabled: props.dropDisabled,
  });
  const style = transform ? { transform: CSS.Translate.toString(transform) } : undefined;
  const setNodeRef = (node: HTMLTableRowElement | null) => {
    setDraggableNodeRef(node);
    setDroppableNodeRef(node);
  };

  return (
    <BalanceEditorPlayerTableRow
      {...props}
      dragging={isDragging}
      dropActive={isOver}
      rowRef={setNodeRef}
      style={style}
      dragHandleProps={{ ...listeners, ...attributes }}
    />
  );
}

export function DroppableRoleSection({
  teamIndex,
  nameOf,
  containerId,
  roleKey,
  players,
  divisionGrid,
  ontology,
  selectedPlayerId,
  dropDisabled = false,
  onSelectPlayer,
}: Readonly<DroppableRoleSectionProps>) {
  const t = useTranslations("balancerTool.editor");
  const slotLabel = useSlotLabel(ontology);
  const { setNodeRef, isOver } = useDroppable({
    id: containerId,
    data: {
      kind: "role-container",
      teamIndex,
      roleKey,
    },
    disabled: dropDisabled,
  });

  return (
    <TableBody
      ref={setNodeRef}
      className={cn(
        "transition-colors",
        isOver && "bg-[color:var(--aqt-overlay-2)]",
        dropDisabled && "cursor-not-allowed opacity-35",
      )}
    >
      {players.map((player, playerIndex) => (
        <Fragment key={player.uuid}>
          <DraggableBalanceEditorPlayerTableRow
            player={player}
            nameOf={nameOf}
            teamIndex={teamIndex}
            playerIndex={playerIndex}
            roleKey={roleKey}
            divisionGrid={divisionGrid}
            ontology={ontology}
            selectedPlayerId={selectedPlayerId}
            dropDisabled={dropDisabled}
            onSelectPlayer={onSelectPlayer}
          />
          {playerIndex < players.length - 1 ? (
            <BalanceEditorInsertSlotRow
              teamIndex={teamIndex}
              roleKey={roleKey}
              insertIndex={playerIndex + 1}
              disabled={dropDisabled}
            />
          ) : null}
        </Fragment>
      ))}

      {players.length === 0 ? (
        <TableRow className="hover:bg-transparent">
          <TableCell
            colSpan={4}
            className="h-8 px-3 py-0 text-center text-label text-[color:var(--aqt-fg-faint)]"
          >
            {t("dropHere", { role: slotLabel(roleKey).toLowerCase() })}
          </TableCell>
        </TableRow>
      ) : null}
    </TableBody>
  );
}
