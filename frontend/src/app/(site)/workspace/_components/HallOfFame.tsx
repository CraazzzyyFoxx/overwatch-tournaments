import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";

import { CardSurface } from "@/components/profile/atoms";
import { PlayerBoard, PlayerBoardSkeleton } from "@/components/site/leaders";
import { OpenEmptyRow, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import { StatBand } from "@/components/site/StatBand";
import { getFormatter } from "@/lib/datetime/server";
import type { PageGame } from "@/lib/site/discipline-scope";
import statisticsService from "@/services/statistics.service";
import type { Workspace } from "@/types/workspace.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { TitlesPodium } from "./TitlesPodium";

const TITLE_ID = "hof-title";
/** Three on the podium and two rows under it. */
const TITLES_TOP = 5;
/** As many rows as stand beside the podium. */
const WINRATE_TOP = 12;
const FIGURES = ["tournaments", "players", "teams", "encounters", "maps", "hours"] as const;
const BOARDS_CLASS = "mt-4 grid gap-4 lg:grid-cols-2";

function Shell({ children }: Readonly<{ children: React.ReactNode }>) {
  const t = useTranslations("workspace");
  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead title={t("hof.totals")} titleId={TITLE_ID} />
      {children}
    </Section>
  );
}

export function HallOfFameSkeleton() {
  return (
    <Shell>
      <Skeleton className="h-24 w-full rounded-xl" />
      <div aria-hidden className={BOARDS_CLASS}>
        <PlayerBoardSkeleton />
        <PlayerBoardSkeleton />
      </div>
    </Shell>
  );
}

/**
 * The community's whole history in figures and its leaders: one cross-game top under "all games", the game's own under
 * one (spec §6.5); no leaders while the page's game is invalid, empty or unread. `profileGame` is the game the podium
 * reads the players' main characters in.
 */
export async function HallOfFame({
  workspace,
  game,
  profileGame
}: Readonly<{ workspace: Workspace; game: PageGame | null; profileGame: string | null }>) {
  const workspaceId = workspace.id;
  const boards = game?.kind === "all" || game?.kind === "game";
  const discipline = game?.kind === "game" ? game.code : null;
  const board = { workspaceId, asViewer: workspace.is_hidden };

  const [t, kpi, format, totals, champions, winrate] = await Promise.all([
    getTranslations("workspace"),
    getTranslations("site.kpi"),
    getFormatter(),
    statisticsService.getOverallStatistics({ workspaceId }).catch(() => null),
    boards ? statisticsService.getChampions(discipline, board).catch(() => null) : null,
    boards ? statisticsService.getTopWinratePlayers(discipline, board).catch(() => null) : null
  ]);
  const top = champions?.results.slice(0, TITLES_TOP) ?? null;

  return (
    <Shell>
      {totals === null ? (
        <OpenLoadError />
      ) : (
        <StatBand label={kpi("label")} stats={FIGURES.map((key) => ({ key, label: kpi(key), value: format.number(totals[key]) }))} />
      )}
      {boards ? (
        <div className={BOARDS_CLASS}>
          <CardSurface titleAs="h3" title={t("hof.mostWins")} className="flex flex-col" flush bodyClassName="flex flex-1 flex-col">
            {top === null ? (
              <div className="px-4.5"><OpenLoadError /></div>
            ) : top.length === 0 ? (
              <div className="px-4.5"><OpenEmptyRow /></div>
            ) : (
              <TitlesPodium players={top} profileGame={profileGame} />
            )}
          </CardSurface>
          <PlayerBoard
            format={format}
            board={{
              title: t("hof.bestWinrate"),
              sub: t("hof.winrateSub"),
              hint: t("hof.winrateHint"),
              rows: winrate?.results.slice(0, WINRATE_TOP) ?? null,
              value: "winrate",
              empty: t("hof.winrateEmpty")
            }}
          />
        </div>
      ) : null}
    </Shell>
  );
}
