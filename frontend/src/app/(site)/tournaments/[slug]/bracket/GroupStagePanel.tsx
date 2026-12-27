"use client";

import { useMemo, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import StandingsTable from "@/components/StandingsTable";
import type { BracketSlotRef } from "@/components/bracket/BracketView";
import type { OnAirMatches } from "@/hooks/cast/useTournamentCast";
import { byesByRound } from "@/lib/tournament/byes";
import type { Encounter } from "@/types/encounter.types";
import type { StreamEntry } from "@/types/stream.types";
import type { Stage, StageItem, Standings } from "@/types/tournament.types";
import type { StandingsCuts } from "@/lib/flow/standingsCuts";

import { isStagePreview } from "./bracketData";
import type { BracketTabs } from "./bracketStages.model";
import { BracketScroller } from "./BracketScroller";
import { ResponsiveBracket } from "./ResponsiveBracket";
import { StagePanelHeader, useStageFormatName, ViewTabs } from "./StagePanelChrome";

type GroupStagePanelProps = {
  stage: Stage;
  stageItem?: StageItem;
  encounters: Encounter[];
  standings: Standings[];
  stages: Stage[];
  /** Where the filters after this stage cut the table (`standingsCuts`). */
  cuts?: StandingsCuts;
  onEdit?: (encounter: Encounter) => void;
  onReport?: (encounter: Encounter) => void;
  canEdit?: (encounter: Encounter) => boolean;
  canReport?: (encounter: Encounter) => boolean;
  onSwapSlots?: (
    source: BracketSlotRef<Encounter>,
    target: BracketSlotRef<Encounter>
  ) => Promise<unknown>;
  bracketTabs?: BracketTabs;
  /** Off when the active stage tab already names this stage. */
  showStageName: boolean;
  /** Beside the view switch, on the page's first panel only. */
  action?: ReactNode;
  liveTeamStreams?: ReadonlyMap<number, StreamEntry>;
  air?: OnAirMatches;
  /** `?view=standings` opens the table first; anything else opens the matches, unless there are none yet. */
  defaultView?: "matches" | "standings";
  highlightMatchId?: number | null;
};

/** One group (or one whole group stage) as its standings table and its matches. */
export function GroupStagePanel({
  stage,
  stageItem,
  encounters,
  standings,
  stages,
  cuts,
  onEdit,
  onReport,
  canEdit,
  canReport,
  onSwapSlots,
  bracketTabs,
  showStageName,
  action,
  liveTeamStreams,
  air,
  defaultView = "matches",
  highlightMatchId = null
}: Readonly<GroupStagePanelProps>) {
  const t = useTranslations();
  const hasStandings = standings.length > 0;
  const byes = useMemo(() => byesByRound(standings), [standings]);
  const isPreview = isStagePreview(stage);
  const formatName = useStageFormatName();

  return (
    <Tabs
      defaultValue={
        hasStandings && (defaultView === "standings" || encounters.length === 0)
          ? "standings"
          : "matches"
      }
      className="grid min-w-0 gap-3.5 *:min-w-0"
    >
      <StagePanelHeader
        bracketTabs={bracketTabs}
        title={stageItem?.name ?? stage.name}
        subtitle={
          stageItem && showStageName
            ? `${stage.name}, ${formatName(stage.stage_type)}`
            : formatName(stage.stage_type)
        }
        isPreview={isPreview}
        railSuffix={
          <>
            {stageItem && <h3 className="text-heading font-semibold">{stageItem.name}</h3>}
            {isPreview && <Badge variant="outline">{t("common.bracketPreview")}</Badge>}
          </>
        }
        action={action}
        viewTabs={<ViewTabs hasStandings={hasStandings} bracketValue="matches" />}
      />

      {hasStandings && (
        <TabsContent value="standings" className="mt-0">
          <Card className="min-w-0 overflow-x-auto">
            <StandingsTable standings={standings} stages={stages} cuts={cuts} is_groups />
          </Card>
        </TabsContent>
      )}

      <TabsContent value="matches" className="mt-0">
        <BracketScroller>
          <ResponsiveBracket
            encounters={encounters}
            type={stage.stage_type}
            byes={byes}
            onEdit={onEdit}
            onReport={onReport}
            canEdit={canEdit}
            canReport={canReport}
            onSwapSlots={onSwapSlots}
            liveTeamStreams={liveTeamStreams}
            air={air}
            interactive={!isPreview}
            highlightMatchId={highlightMatchId}
          />
        </BracketScroller>
      </TabsContent>
    </Tabs>
  );
}
