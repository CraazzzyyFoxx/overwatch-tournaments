"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  filterSortTeams,
  remainingPicks,
  roundDirection,
  roundNumbers,
  type RoundDirection,
  type TeamFilter,
  type TeamSort,
  type TeamView
} from "@/lib/draft/room-model";
import { DRAFT_TEAMS_TABS, type DraftTeamsTab } from "@/lib/draft/workspace-model";
import type { DraftBoard, DraftRole } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";
import type { RoleOntology } from "@/lib/roster/ontology";

import { DraftOrderGrid } from "./DraftOrderGrid";
import { DraftQueue } from "./DraftQueue";
import { TeamFilters, TeamRosters } from "./TeamRosters";

interface TeamsPanelProps {
  board: DraftBoard;
  teamViews: ReadonlyMap<number, TeamView>;
  tab: DraftTeamsTab;
  onTabChange: (tab: DraftTeamsTab) => void;
  filter: TeamFilter;
  onFilterChange: (filter: TeamFilter) => void;
  sort: TeamSort;
  onSortChange: (sort: TeamSort) => void;
  followed: ReadonlySet<number>;
  onToggleFollow: (teamId: number) => void;
  myTeamId: number | null;
  onlineCaptainIds: ReadonlySet<number>;
  onOpenProfile: (playerId: number) => void;
  /** Captain only: an open ROLE slot of MY team filters the pool to that role. */
  onSlotFilter?: (role: DraftRole) => void;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary, handed to every tab that names a role. */
  ontology: RoleOntology | null;
  headingId: string;
}

/** How the whole order reads, from each round's actual direction — never from the format name. */
export type OrderKind = "linear" | "snake" | "custom";

function orderKind(directions: readonly RoundDirection[]): OrderKind {
  if (directions.every((direction) => direction === "forward")) return "linear";
  const alternates = directions.every(
    (direction, index) =>
      (direction === "forward" || direction === "reverse") && (index === 0 || direction !== directions[index - 1])
  );
  return alternates ? "snake" : "custom";
}

/** The on-clock accent every surface of the room shares: paused amber, overtime rose, else teal. */
function clockAccent(board: DraftBoard): string {
  if (board.session.status === "paused") return "var(--aqt-amber)";
  if (board.current_pick?.overtime_started_at != null) return "var(--aqt-rose)";
  return "var(--aqt-teal)";
}

function isTeamsTab(value: string): value is DraftTeamsTab {
  return (DRAFT_TEAMS_TABS as readonly string[]).includes(value);
}

export function TeamsPanel({
  board,
  teamViews,
  tab,
  onTabChange,
  filter,
  onFilterChange,
  sort,
  onSortChange,
  followed,
  onToggleFollow,
  myTeamId,
  onlineCaptainIds,
  onOpenProfile,
  onSlotFilter,
  divisionGrid,
  ontology,
  headingId
}: Readonly<TeamsPanelProps>) {
  const t = useTranslations("draftRedesign");
  const rounds = useMemo(() => roundNumbers(board), [board]);
  const directions = useMemo(() => rounds.map((round) => roundDirection(board, round)), [board, rounds]);
  const kind = orderKind(directions);
  const remaining = useMemo(() => remainingPicks(board), [board]);
  const teams = useMemo(
    () => filterSortTeams(board, teamViews, { filter, sort, followed, myTeamId }),
    [board, teamViews, filter, sort, followed, myTeamId]
  );
  const clockColor = clockAccent(board);
  const over = board.session.status === "completed" || board.session.status === "cancelled";
  const shownTab = over && tab === "queue" ? "rosters" : tab;
  const tabs: { value: DraftTeamsTab; label: string; count?: number }[] = [
    { value: "rosters", label: t("teams.tabs.rosters"), count: teamViews.size },
    // Nothing is queued once the draft is over: its picks are the panel beside this one.
    ...(over ? [] : [{ value: "queue" as const, label: t("teams.tabs.queue"), count: remaining.length }]),
    { value: "order", label: t("teams.tabs.order") }
  ];

  return (
    <Card asChild className="flex min-h-0 flex-col overflow-hidden xl:h-full">
      <section aria-labelledby={headingId}>
        <Tabs
          value={shownTab}
          onValueChange={(value) => {
            if (isTeamsTab(value)) onTabChange(value);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <h2 id={headingId} className="sr-only">
            {t("teams.title")}
          </h2>
          <div className="@container/teams border-b border-[color:var(--aqt-border)] px-4">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <TabsList aria-label={t("teams.tabsLabel")} className="-ms-3 w-auto">
                {tabs.map((entry) => (
                  <TabsTrigger key={entry.value} value={entry.value} badge={entry.count} className="h-12">
                    {entry.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {shownTab === "rosters" ? (
                <TeamFilters
                  board={board}
                  teamViews={teamViews}
                  filter={filter}
                  onFilterChange={onFilterChange}
                  followed={followed}
                  myTeamId={myTeamId}
                  ontology={ontology}
                />
              ) : null}
            </div>
          </div>

          <TabsContent
            value="rosters"
            className="@container/roster mt-0 flex min-h-0 flex-1 flex-col focus-visible:ring-inset"
          >
            <TeamRosters
              board={board}
              teamViews={teamViews}
              teams={teams}
              filter={filter}
              sort={sort}
              onSortChange={onSortChange}
              followed={followed}
              onToggleFollow={onToggleFollow}
              myTeamId={myTeamId}
              onlineCaptainIds={onlineCaptainIds}
              onOpenProfile={onOpenProfile}
              onSlotFilter={onSlotFilter}
              divisionGrid={divisionGrid}
              ontology={ontology}
              clockColor={clockColor}
            />
          </TabsContent>
          <TabsContent value="queue" className="mt-0 flex min-h-0 flex-1 flex-col focus-visible:ring-inset">
            <DraftQueue
              board={board}
              teamViews={teamViews}
              remaining={remaining}
              myTeamId={myTeamId}
              clockColor={clockColor}
              ontology={ontology}
            />
          </TabsContent>
          <TabsContent value="order" className="mt-0 flex min-h-0 flex-1 flex-col focus-visible:ring-inset">
            <DraftOrderGrid
              board={board}
              rounds={rounds}
              directions={directions}
              kind={kind}
              myTeamId={myTeamId}
              followed={followed}
              clockColor={clockColor}
              ontology={ontology}
            />
          </TabsContent>
        </Tabs>
      </section>
    </Card>
  );
}
