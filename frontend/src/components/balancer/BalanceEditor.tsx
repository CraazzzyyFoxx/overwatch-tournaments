"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useQuery } from "@tanstack/react-query";
import { Armchair } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { TONE_CLASS } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { cn } from "@/lib/utils";
import workspaceService from "@/services/workspace.service";
import { memberDisplayName } from "@/lib/workspace/member";
import type { DivisionGrid, WorkspaceMember } from "@/types/workspace.types";
import type {
  BalancerRosterKey,
  InternalBalancePayload,
  InternalBalancePlayer,
} from "@/types/balancer-admin.types";
import type { RoleOntology } from "@/lib/roster/ontology";
import { splitHandle } from "@/lib/player";

import { calculateTeamAverageValueFromPayload, sampleStdDev } from "./balancer-page-helpers";
import { BalanceEditorPlayerPreviewRow } from "./BalanceEditorPlayerRows";
import { BalanceEditorTeamCard, type TeamsAverage } from "./BalanceEditorTeamCard";
import {
  balanceBucketKeys,
  canPlayerPlayRole,
  findBalancePlayerLocation,
  moveBalancePlayer,
  parseInternalBalancePlayerId,
  resolveBalanceDropTarget,
  type BalanceActiveDrag,
} from "./balance-editor-helpers";
import { useBalancerDragGhosts } from "./useBalancerDragGhosts";
import { workspaceQueryKeys } from "@/lib/workspace/query-keys";

type BalanceEditorProps = {
  value: InternalBalancePayload | null;
  onChange: (payload: InternalBalancePayload) => void;
  divisionGrid: DivisionGrid;
  /** The tournament owner's role dictionary: role names, glyphs and the order of the buckets. `null` while it loads. */
  ontology: RoleOntology | null;
  /** The player whose card is open: their row is marked and brought into view, wherever they were picked from. */
  selectedPlayerId?: number | null;
  onSelectPlayer?: (playerId: number | null) => void;
  /** Realtime topic for broadcasting live-drag ghosts to other viewers. */
  realtimeTopic?: string | null;
  /** Current user's auth id — used to ignore our own broadcast echoes. */
  currentUserId?: number | null;
  /** Workspace whose members resolve ghost actor names. */
  workspaceId?: number | null;
};

/** Enter is left to the row, which opens its player with it; dnd-kit would lift on both. */
const DRAG_KEYS = { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter", "Tab"] };

export function BalanceEditor({
  value,
  onChange,
  divisionGrid,
  ontology,
  selectedPlayerId = null,
  onSelectPlayer,
  realtimeTopic = null,
  currentUserId = null,
  workspaceId = null,
}: Readonly<BalanceEditorProps>) {
  const t = useTranslations("balancerTool.editor");
  const rootRef = useRef<HTMLDivElement>(null);
  const [activePlayer, setActivePlayer] = useState<{
    player: InternalBalancePlayer;
    roleKey: BalancerRosterKey;
  } | null>(null);
  // Keyboard as well as pointer: the rows already carry dnd-kit's `attributes`
  // (focusable, `role="button"`), so Space lifts a player, the arrows move the
  // drag between role sections and Space drops. Without this sensor the only
  // way to move anybody was a mouse drag.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { keyboardCodes: DRAG_KEYS }),
  );
  const teamCards = useMemo(() => value?.teams ?? [], [value]);
  const teamsAverage = useMemo<TeamsAverage>(() => {
    const averages = teamCards.map(calculateTeamAverageValueFromPayload);
    return {
      mean: averages.reduce((sum, average) => sum + average, 0) / Math.max(averages.length, 1),
      deviation: sampleStdDev(averages),
    };
  }, [teamCards]);
  // A handle's tag costs the row half its name, so it is shown where it tells something: two players of one name.
  const nameOf = useMemo(() => {
    const seen = new Set<string>();
    const shared = new Set<string>();
    const players = [...teamCards.flatMap((team) => Object.values(team.roster).flat()), ...(value?.benched_players ?? [])];
    for (const player of players) {
      const { name } = splitHandle(player.name);
      if (seen.has(name)) shared.add(name);
      seen.add(name);
    }
    return (handle: string) => {
      const { name } = splitHandle(handle);
      return shared.has(name) ? handle : name;
    };
  }, [teamCards, value?.benched_players]);
  // The buckets this tournament's roster shape actually fields (a 1-2-2 shape
  // has no open row, an all-open shape only that one), in the owner game's role
  // order: the same capacity read the move rules gate on, so the card never
  // shows a seat nobody can fill.
  const bucketKeys = useMemo(
    () => (value ? balanceBucketKeys(value, ontology) : []),
    [value, ontology],
  );

  const { remoteDrags, broadcastDragStart, broadcastDragOver, broadcastDragEnd } =
    useBalancerDragGhosts({ topic: realtimeTopic, currentUserId });

  const membersQuery = useQuery({
    queryKey: workspaceQueryKeys.members(workspaceId),
    queryFn: () => workspaceService.getMembersAll(workspaceId as number),
    enabled: workspaceId !== null,
    staleTime: 5 * 60 * 1000,
  });

  const membersById = useMemo(
    () =>
      new Map<number, WorkspaceMember>(
        (membersQuery.data ?? []).map((member) => [member.auth_user_id, member]),
      ),
    [membersQuery.data],
  );

  const resolveActorName = useCallback(
    (userId: number) => memberDisplayName(membersById.get(userId), userId),
    [membersById],
  );

  const activeDrag = useMemo<BalanceActiveDrag | null>(() => {
    if (!activePlayer) {
      return null;
    }
    return {
      currentRole: activePlayer.roleKey,
      playableRoles: bucketKeys.filter((role) => canPlayerPlayRole(activePlayer.player, role)),
    };
  }, [activePlayer, bucketKeys]);

  // Picked in the pool, the player may sit in a team below the fold; and their card, opening beside the teams, sets
  // the teams in fewer columns. So the row is brought into view on both; one already on screen does not move. Only a
  // new width counts: a team growing a line (somebody's live drag) must not pull the reader back.
  useEffect(() => {
    const root = rootRef.current;
    if (selectedPlayerId === null || !root) return;
    let width = 0;
    const observer = new ResizeObserver(() => {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      root.querySelector(`[data-player-id="${selectedPlayerId}"]`)?.scrollIntoView({ block: "nearest" });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [selectedPlayerId]);

  if (!value || teamCards.length === 0) {
    return (
      <div className="rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] px-4 py-6 text-sm text-[color:var(--aqt-fg-dim)]">
        {t("empty")}
      </div>
    );
  }

  const handleDragStart = (event: DragStartEvent) => {
    const playerId = String(event.active.id);
    const location = findBalancePlayerLocation(value, playerId);
    if (!location) {
      setActivePlayer(null);
      return;
    }

    const player = value.teams[location.teamIndex].roster[location.roleKey][location.playerIndex];
    setActivePlayer({ player, roleKey: location.roleKey });
    broadcastDragStart({
      playerId,
      playerName: player.name,
      fromTeamIndex: location.teamIndex,
      fromRoleKey: location.roleKey,
    });
  };

  const handleDragOver = (event: DragOverEvent) => {
    const target = resolveBalanceDropTarget(
      event.over ? String(event.over.id) : null,
      event.over?.data.current,
    );
    broadcastDragOver({
      overTeamIndex: target?.teamIndex ?? null,
      overRoleKey: target?.roleKey ?? null,
      overInsertIndex: target?.kind === "insert-slot" ? target.insertIndex : null,
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActivePlayer(null);
    broadcastDragEnd();
    const nextPayload = moveBalancePlayer(
      value,
      String(event.active.id),
      resolveBalanceDropTarget(
        event.over ? String(event.over.id) : null,
        event.over?.data.current,
      ),
    );

    if (nextPayload) {
      onChange(nextPayload);
    }
  };

  const handleDragCancel = () => {
    setActivePlayer(null);
    broadcastDragEnd();
  };

  const benchedPlayers = value.benched_players ?? [];

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div ref={rootRef} className="@container/teams space-y-3">
        {benchedPlayers.length > 0 ? (
          // Spare, not excluded: the pool is short of one more full team. Amber says "notice", not "error".
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 text-caption",
              TONE_CLASS.warning
            )}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Armchair className="size-4 shrink-0" aria-hidden />
              {t("unassigned")}
            </span>
            {benchedPlayers.map((player) => {
              const playerId = parseInternalBalancePlayerId(player);
              return (
                <Button
                  key={player.uuid}
                  type="button"
                  variant="link"
                  size="inline"
                  data-player-id={playerId ?? undefined}
                  disabled={playerId === null || !onSelectPlayer}
                  title={player.name}
                  onClick={() => onSelectPlayer?.(playerId)}
                  className="text-[color:var(--aqt-fg)]"
                >
                  {nameOf(player.name)}
                </Button>
              );
            })}
          </div>
        ) : null}

        {/* 264px is a card that still shows a whole name beside its rank: three across on a laptop, two with the
            player's card open. Where there is room to spare the card takes 320px and no name is cut. `auto-fill`,
            so two teams on a wide screen stay cards instead of stretching. */}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16.5rem),1fr))] items-start gap-3 @[88rem]/teams:grid-cols-[repeat(auto-fill,minmax(20rem,1fr))]">
          {teamCards.map((team, teamIndex) => (
            <BalanceEditorTeamCard
              key={`${team.id}-${teamIndex}`}
              team={team}
              teamIndex={teamIndex}
              nameOf={nameOf}
              bucketKeys={bucketKeys}
              teamsAverage={teamsAverage}
              divisionGrid={divisionGrid}
              selectedPlayerId={selectedPlayerId}
              activeDrag={activeDrag}
              ontology={ontology}
              remoteDrags={remoteDrags.filter((drag) => drag.overTeamIndex === teamIndex)}
              resolveActorName={resolveActorName}
              onSelectPlayer={onSelectPlayer}
            />
          ))}
        </div>
      </div>

      <DragOverlay>
        {activePlayer ? (
          <BalanceEditorPlayerPreviewRow
            player={activePlayer.player}
            nameOf={nameOf}
            roleKey={activePlayer.roleKey}
            divisionGrid={divisionGrid}
            ontology={ontology}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
