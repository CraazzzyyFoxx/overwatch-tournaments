"use client";

import { useTranslations } from "next-intl";

import { draftFormationNode } from "@/lib/tournament/flow-nodes";
import { visibleTournamentLinks } from "../_components/TournamentLinkChips";
import { TournamentPageState } from "../_components/TournamentPageState";
import { TournamentOverviewSkeleton } from "../_components/TournamentSkeletons";
import { UpdatingBadge } from "../_components/UpdatingBadge";
import { RegistrationNodeCards } from "../_components/RegistrationNodeCards";
import { OverviewCompletedView } from "./_components/OverviewCompletedView";
import { OverviewDraftView } from "./_components/OverviewDraftView";
import { OverviewLiveView } from "./_components/OverviewLiveView";
import { OverviewPreStartView } from "./_components/OverviewPreStartView";
import { OverviewPrizesCard } from "./_components/OverviewPrizesCard";
import {
  OverviewAboutCard,
  OverviewFormatCard,
  OverviewLinksCard,
  OverviewPhasesCard
} from "./_components/OverviewSideCards";
import {
  OverviewFfaTable,
  OverviewGroupTable,
  OverviewMiniBracket
} from "./_components/OverviewStageCards";
import { currentStageRound } from "./tournamentOverview.model";
import { useOverviewMatchPresenter } from "./useOverviewMatchPresenter";
import { useTournamentOverviewData } from "./useTournamentOverviewData";

type TournamentOverviewPageProps = {
  tournamentId: number;
  slug: string;
};

/**
 * The tournament's landing section — one component, one composition per phase:
 * before the start, during the draft, while matches are played, once it is
 * over. The phase timeline lives here (`#phases`); Maps is its own section.
 *
 * Everything below is assembly: the reads live in `useTournamentOverviewData`
 * and `useTournamentInsights`, the per-encounter copy in
 * `useOverviewMatchPresenter`, and each block in its own file under
 * `_components`. What stays here is which composition receives the shared
 * cards, because that IS the page.
 */
export default function TournamentOverviewPage({
  tournamentId,
  slug
}: Readonly<TournamentOverviewPageProps>) {
  const t = useTranslations();

  const data = useTournamentOverviewData(tournamentId, slug);
  const presenter = useOverviewMatchPresenter({
    slug,
    stage: data.stage,
    stageId: data.stageId,
    roundShapeByStage: data.roundShapeByStage,
    liveTeamChannels: data.liveTeamChannels
  });

  const { tournament, variant, stage, presentation, primary } = data;

  if (!tournament || variant === null) {
    if (data.tournamentQuery.isError) {
      return (
        <TournamentPageState
          state="initial-error"
          error={data.tournamentQuery.error}
          onRetry={() => void data.tournamentQuery.refetch()}
        />
      );
    }
    return <TournamentOverviewSkeleton />;
  }

  if (presentation.initialState === "error") {
    return <TournamentPageState state="initial-error" error={primary?.error} onRetry={() => void primary?.refetch()} />;
  }
  if (presentation.initialState === "skeleton" || presentation.contentState === null) {
    return <TournamentOverviewSkeleton />;
  }

  const overviewHref = `/tournaments/${slug}`;

  // ---- shared blocks -------------------------------------------------------
  const stageRound = currentStageRound(stage, data.roundGroups);
  const roundMatch = data.stageEncounters.find(
    (match) => match.round === stageRound?.round && !match.is_third_place
  );
  // A group stage counts its rounds; a bracket's have names of their own.
  const roundName =
    stageRound && stageRound.total !== null
      ? t("tournamentDetail.publicPages.schedule.roundOf", {
          round: stageRound.round,
          total: stageRound.total
        })
      : roundMatch
        ? presenter.encounterRound(roundMatch)
        : null;
  // No step, no timeline: and no heading over an empty block either.
  const phasesCard = (tournament.flow_nodes ?? []).some(
    (node) => node.kind === "stage" || node.schedule.length > 0
  ) ? (
    <OverviewPhasesCard
      tournament={tournament}
      stageRound={stage && roundName ? { nodeId: stage.node_id, name: roundName } : null}
    />
  ) : null;
  const formatCard = <OverviewFormatCard tournament={tournament} />;
  /* The description belongs to the WIDE column, not to the aside the format
     card sits in: it is prose, and prose in a 22rem column wraps every three
     words. `null` when the organizer wrote none. */
  const aboutCard = tournament.description?.trim() ? (
    <OverviewAboutCard description={tournament.description} />
  ) : null;
  /* `null` when nothing renders: `visibleTournamentLinks` owns that judgement,
     so a tournament whose only link is the official stream does not get a
     heading over an empty row. */
  const linksCard =
    visibleTournamentLinks(tournament.links).length > 0 ? (
      <OverviewLinksCard tournament={tournament} />
    ) : null;

  // A pool with only a total is the hero's fact and has no split to show.
  const prizesCard = tournament.prize_pool?.places.length ? (
    <OverviewPrizesCard pool={tournament.prize_pool} />
  ) : null;

  // ---- the mini bracket / group table / FFA lobbies (§3 ⑥) -----------------
  const miniBracket =
    data.hasMiniBracket && stage !== null ? (
      <OverviewMiniBracket
        stage={stage}
        roundGroups={data.roundGroups}
        stageEncounters={data.stageEncounters}
        roundShape={data.roundShape}
        overviewHref={overviewHref}
        presenter={presenter}
      />
    ) : null;

  // An FFA league's lobby tables take the group table's slot: both are the
  // stage's standings drawn in place of a bracket it does not have.
  const groupTable =
    stage === null ? null : data.hasGroupTable ? (
      <OverviewGroupTable
        stage={stage}
        stageStandings={data.stageStandings}
        overviewHref={overviewHref}
      />
    ) : data.hasFfaTable ? (
      <OverviewFfaTable stage={stage} lobbies={data.ffaLobbies} overviewHref={overviewHref} />
    ) : null;

  const branch =
    variant === "registration" ? (
      draftFormationNode(tournament)?.status === "forming" ? (
        <OverviewDraftView
          tournament={tournament}
          slug={slug}
          aboutCard={aboutCard}
          formatCard={formatCard}
          linksCard={linksCard}
          phasesCard={phasesCard}
          prizesCard={prizesCard}
        />
      ) : (
        <OverviewPreStartView
          tournament={tournament}
          slug={slug}
          registrationList={data.registrationList}
          aboutCard={aboutCard}
          formatCard={formatCard}
          linksCard={linksCard}
          phasesCard={phasesCard}
          prizesCard={prizesCard}
        />
      )
    ) : variant === "live" ? (
      <OverviewLiveView
        tournament={tournament}
        slug={slug}
        encounters={data.encounters}
        stage={stage}
        stageEncounters={data.stageEncounters}
        stageStandings={data.stageStandings}
        standings={data.standings}
        miniBracket={miniBracket}
        ffaTable={data.hasFfaTable ? groupTable : null}
        presenter={presenter}
        aboutCard={aboutCard}
        formatCard={formatCard}
        linksCard={linksCard}
        phasesCard={phasesCard}
        prizesCard={prizesCard}
      />
    ) : (
      <OverviewCompletedView
        tournament={tournament}
        slug={slug}
        encounters={data.encounters}
        standings={data.standings}
        teams={data.teams}
        topHeroes={data.topHeroes}
        stage={stage}
        stageId={data.stageId}
        roundShape={data.roundShape}
        podiumNeedsStandings={data.podiumNeedsStandings}
        miniBracket={miniBracket}
        groupTable={groupTable}
        aboutCard={aboutCard}
        formatCard={formatCard}
        linksCard={linksCard}
        prizesCard={prizesCard}
      />
    );

  const content = (
    <section
      className="grid w-full min-w-0 max-w-full gap-4 *:min-w-0"
      aria-label={t("common.overview")}
    >
      {presentation.showUpdating ? <UpdatingBadge /> : null}
      <RegistrationNodeCards tournament={tournament} />
      {branch}
    </section>
  );

  if (presentation.showRefreshError) {
    return (
      <TournamentPageState
        state="refresh-error"
        onRetry={() => void primary?.refetch()}
        isUpdating={primary?.isFetching ?? false}
      >
        {content}
      </TournamentPageState>
    );
  }
  return content;
}
