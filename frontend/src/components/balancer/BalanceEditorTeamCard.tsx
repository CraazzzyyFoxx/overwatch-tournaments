"use client";

import { useTranslations } from "next-intl";

import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import {
  Table,
  TableHead,
  TableHeader,
  TableRow,
} from "@craazzzyyfoxx/admin-kit/ui/table";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import type { RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type {
  BalancerRosterKey,
  InternalBalancePayload,
} from "@/types/balancer-admin.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { calculateTeamAverageValueFromPayload, calculateTeamTotalFromPayload } from "./balancer-page-helpers";
import { DroppableRoleSection, TEAM_COLUMN } from "./BalanceEditorPlayerRows";
import { isRoleDropAllowed, type BalanceActiveDrag } from "./balance-editor-helpers";
import type { RemoteDrag } from "./useBalancerDragGhosts";

/** What the teams average to together, and how far apart they are: what one team's average is read against. */
export type TeamsAverage = { mean: number; deviation: number };

type BalanceEditorTeamCardProps = {
  team: InternalBalancePayload["teams"][number];
  teamIndex: number;
  /** What a handle reads as here: the name, with its tag where two players share it. */
  nameOf: (handle: string) => string;
  /** Roster buckets to draw, in order — the ones the tournament's shape fields. */
  bucketKeys: BalancerRosterKey[];
  teamsAverage: TeamsAverage;
  divisionGrid: DivisionGrid;
  /** The tournament owner's role dictionary: names the buckets and glyphs the rows. `null` while it loads. */
  ontology: RoleOntology | null;
  selectedPlayerId?: number | null;
  activeDrag?: BalanceActiveDrag | null;
  /** Other users' in-progress drags currently targeting this team. */
  remoteDrags?: RemoteDrag[];
  resolveActorName?: (userId: number) => string;
  onSelectPlayer?: (playerId: number | null) => void;
};

/**
 * One team, dense enough for a dozen to be compared on a laptop: a 36px head with the average and how far it is from
 * the other teams, then a 32px row per player. The columns are named for screen readers only; twelve cards repeating
 * "Role, Player, Rank" cost a row each.
 */
export function BalanceEditorTeamCard({
  team,
  teamIndex,
  nameOf,
  bucketKeys,
  teamsAverage,
  divisionGrid,
  ontology,
  selectedPlayerId,
  activeDrag = null,
  remoteDrags = [],
  resolveActorName,
  onSelectPlayer,
}: Readonly<BalanceEditorTeamCardProps>) {
  const t = useTranslations("balancerTool.editor");
  const slotLabel = useSlotLabel(ontology);
  const average = calculateTeamAverageValueFromPayload(team);
  // Rounded once, at the end: two equal teams of 1000.5 are not each one point above the other.
  const delta = Math.round(average - teamsAverage.mean);
  const distance = Math.abs(delta);

  return (
    <Card className="@container/team overflow-hidden">
      <div className="flex h-9 items-center gap-2 border-b border-[color:var(--aqt-border)] px-3 text-label tabular-nums">
        <span className="shrink-0 text-[color:var(--aqt-fg-faint)]">#{team.id}</span>
        <h3 className="min-w-0 flex-1 truncate text-caption font-semibold text-[color:var(--aqt-fg)]" title={team.name}>
          {nameOf(team.name)}
        </h3>
        <span className="hidden shrink-0 text-[color:var(--aqt-fg-dim)] @[21rem]/team:inline">
          {t("teamHeader.total")} {Math.round(calculateTeamTotalFromPayload(team))}
        </span>
        <span className="shrink-0 text-[color:var(--aqt-fg-dim)]">
          {t("teamHeader.average")} <span className="font-semibold text-[color:var(--aqt-fg)]">{Math.round(average)}</span>
        </span>
        {delta === 0 ? null : (
          <span
            className={cn(
              "min-w-8 shrink-0 text-right",
              // Further out than the teams usually are from each other: the one to look at first.
              distance > teamsAverage.deviation ? TONE_TEXT.warning : "text-[color:var(--aqt-fg-dim)]",
            )}
            title={t(delta > 0 ? "teamHeader.above" : "teamHeader.below", { delta: distance })}
          >
            {delta > 0 ? "+" : "−"}
            {distance}
          </span>
        )}
      </div>
      {remoteDrags.length > 0 ? (
        <div className="flex flex-col gap-1 border-b border-cyan-300/15 bg-cyan-500/5 px-3 py-1.5">
          {remoteDrags.map((drag) => (
            <div
              key={drag.userId}
              className="flex items-center gap-1.5 text-xs text-cyan-100/80"
            >
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400/70" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-cyan-300" />
              </span>
              <span className="font-medium text-cyan-50/90">
                {resolveActorName?.(drag.userId) ?? t("remoteDrag.unknownUser", { id: drag.userId })}
              </span>
              <span className="text-cyan-100/55">{t("remoteDrag.moving")}</span>
              <span className="truncate font-medium text-cyan-50/90" title={drag.playerName}>
                {drag.playerName || t("remoteDrag.player")}
              </span>
              {drag.overRoleKey ? (
                <span className="text-cyan-100/55">&rarr; {slotLabel(drag.overRoleKey)}</span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      <Table wrapperClassName="overflow-visible" className="table-fixed" aria-label={team.name}>
        {/* No height, but in the flow: the fixed layout takes its column widths from the first row, and an `sr-only`
            header is out of it, which left four equal columns. */}
        <TableHeader>
          <TableRow className="border-0">
            {(["role", "player", "prefs", "rank"] as const).map((column) => (
              <TableHead key={column} className={cn("h-0 p-0", TEAM_COLUMN[column])}>
                <span className="sr-only">{t(`columns.${column}`)}</span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        {bucketKeys.map((roleKey) => (
          <DroppableRoleSection
            key={`${team.id}-${roleKey}`}
            teamIndex={teamIndex}
            nameOf={nameOf}
            containerId={`${teamIndex}:${roleKey}`}
            roleKey={roleKey}
            players={team.roster[roleKey]}
            divisionGrid={divisionGrid}
            ontology={ontology}
            selectedPlayerId={selectedPlayerId}
            dropDisabled={activeDrag != null && !isRoleDropAllowed(activeDrag, roleKey)}
            onSelectPlayer={onSelectPlayer}
          />
        ))}
      </Table>
    </Card>
  );
}
