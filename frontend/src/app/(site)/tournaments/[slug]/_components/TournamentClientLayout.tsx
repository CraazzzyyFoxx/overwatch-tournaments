"use client";

import React from "react";
import { AddToCalendarMenu } from "@/components/AddToCalendarMenu";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import Image from "@/components/ui/image";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { useTournamentPicture } from "@/hooks/useTournamentPicture";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ExternalLink, Radio } from "lucide-react";

import { TournamentStreamDocks } from "./TournamentStreamDocks";
import TournamentRegisterButton from "./TournamentRegisterButton";
import { HeroPhaseFact } from "./HeroPhaseFact";
import { SponsorStrip } from "./SponsorStrip";
import {
  areStreamsVisible,
  getTournamentStatusMeta,
  isTournamentStatusEnded,
  mayHavePastBroadcasts,
  displayStatus
} from "@/lib/tournament/status";
import { kindOf } from "@/lib/flow/kinds";
import { draftFormationNode } from "@/lib/tournament/flow-nodes";
import { formatDateRange } from "@/lib/datetime";
import { prizeAmount } from "@/lib/tournament/prizes";
import { onAirCount, watchLabel } from "@/lib/tournament/watch";
import { useFormatter } from "@/lib/datetime/client";
import { OnAirContext, useTournamentCast } from "@/hooks/cast/useTournamentCast";
import { useInvalidation } from "@/hooks/useInvalidation";
import { useTournamentQuery } from "@/hooks/useTournamentClientData";
import { useEntityWorkspace } from "@/hooks/useEntityWorkspace";
import { usePermissions } from "@/hooks/usePermissions";
import { castPanelPath } from "@/lib/cast/scenes";
import { useTournamentCommunity } from "../_hooks/useTournamentCommunity";
import { useTournamentStreamsQuery, useTournamentVodsQuery } from "../_hooks/useTournamentStreams";
import { useTournamentHasMapPool } from "../_hooks/useTournamentMapPool";
import { useTournamentPredictions } from "../_hooks/useTournamentPredictions";

import { useTranslations } from "next-intl";
import TournamentSectionNav from "./TournamentSectionNav";
import { hasStreamSection, isTournamentOverviewPath } from "./tournament-section-nav";
import { TournamentShellSkeleton } from "./TournamentSkeletons";
import TournamentShellError from "../TournamentShellError";
import { TournamentStatusPill } from "@/components/tournaments/StatusPill";
import { PageStateCard } from "@/components/ui/page-state-card";
import { hasTeamLineup } from "../_views/tournamentOverview.model";

type TournamentClientLayoutProps = {
  slug: string;
  children: React.ReactNode;
};

export default function TournamentClientLayout({
  slug,
  children
}: Readonly<TournamentClientLayoutProps>) {
  const t = useTranslations();
  const format = useFormatter();
  const pathname = usePathname();
  const inRoom = pathname?.includes("/pregame/") ?? false;
  const tournamentQuery = useTournamentQuery(slug);
  const tournament = tournamentQuery.data;
  // Known immediately once the overview resolves; `undefined` while pending —
  // every hook below already tolerates that (see their `| undefined` params),
  // so the realtime subscription and streams query start the instant the
  // numeric id is known instead of waiting for the render past the early
  // returns below.
  const tournamentId = tournament?.id;

  // The page's single invalidation subscription: every section under this shell
  // reads keys the tournament scope owns (overview, teams, standings, brackets,
  // streams), so one consumer keeps all of them fresh. That includes the section
  // rail: it is derived from the overview query (`stages`, `teams_count`), which
  // `tournament.structure` invalidates — no server re-render (`router.refresh()`)
  // is needed, and one per viewer per event is what saturated the frontend.
  //
  // `detailRef` is the URL segment, not the numeric id: the overview query stays
  // keyed by the ref it was fetched with for its whole lifecycle.
  useInvalidation({
    scopeKind: "tournament",
    scopeId: tournamentId,
    workspaceId: tournament?.workspace_id,
    detailRef: slug
  });

  // Object-local queries and actions must not change the saved viewing filter.
  useEntityWorkspace(tournament?.workspace_id, tournament?.discipline);

  // The shell owns the tournament's streams, for two consumers that outlive any
  // one section: the persistent broadcast block below the hero, and the Stream
  // tab's present-or-absent gate in the nav.
  //
  // Both are gated on the phase (`areStreamsVisible`) at the SOURCE rather than
  // at each render site: a registration-phase page then makes no stream read,
  // and the two consumers go quiet on their own — the dock renders nothing
  // without officials, the nav tab nothing without entries. Freshness needs no
  // subscription of its own: `tournament.streams` arrives on the invalidation
  // topic above, and an invalidation of a key nobody observes costs nothing.
  // The pre-game room reads them too: its captains wait for a caster the
  // broadcast names, and may already be inside when it does.
  const streamsTournamentId =
    tournament && areStreamsVisible(displayStatus(tournament)) ? tournamentId : undefined;
  const streams = useTournamentStreamsQuery(streamsTournamentId).data;
  const air = useTournamentCast({
    tournamentId: streamsTournamentId,
    workspaceId: tournament?.workspace_id,
    streams
  });
  // The past broadcasts are the Stream tab's other reason to exist, and the one
  // that outlives the event. Read from check-in on, when the poller starts
  // recording; no realtime resource carries them (see the query's staleTime).
  const vods = useTournamentVodsQuery(
    tournament && !inRoom && mayHavePastBroadcasts(displayStatus(tournament))
      ? tournamentId
      : undefined
  ).data;

  const hasMapPool = useTournamentHasMapPool(inRoom ? undefined : tournamentId);
  const predictions = useTournamentPredictions(inRoom ? undefined : tournamentId).data;
  const picture = useTournamentPicture(inRoom ? undefined : tournament);
  const community = useTournamentCommunity(tournament?.workspace_id);

  const { hasWorkspacePermission } = usePermissions();

  // The pre-game room is a place of its own: its stage names the match, and the captains need the height.
  if (inRoom) return <OnAirContext.Provider value={air}>{children}</OnAirContext.Provider>;

  // The chrome is still resolving, but the tab below it is NOT waiting on this
  // query: each tab page is a server component that prefetched its own reads
  // and hydrated them around its view, so `{children}` already has content to
  // render — into the streamed HTML on the first request, which is the whole
  // point of the prefetch. Gating it on the shell would keep every public
  // tournament page a skeleton for crawlers and for the first paint alike.
  if (tournamentQuery.isPending) {
    return (
      <div className="space-y-4 text-body">
        <TournamentShellSkeleton />
        <section className="min-w-0">{children}</section>
      </div>
    );
  }

  if (tournamentQuery.isError) {
    return <TournamentShellError error={tournamentQuery.error} />;
  }

  if (!tournament) {
    return (
      <div className="text-body">
        <PageStateCard state="not-found" headingLevel={1} title={t("common.tournamentNotFound")} />
      </div>
    );
  }

  const stages = tournament.stages;
  const teamsCount = tournament.teams_count ?? 0;
  // Admitted people (checked in and ready), not sign-ups: 0 is a real answer while the field forms.
  const players = tournament.participants_count ?? 0;

  const isEnded = isTournamentStatusEnded(tournament.status);
  const statusVariant = getTournamentStatusMeta(displayStatus(tournament)).variant;
  const overviewHref = `/tournaments/${tournament.slug}`;
  // The full hero belongs to the section it describes. Resolved exactly the way
  // the rail resolves its own active tab, so the two cannot disagree.
  const isOverviewSection = isTournamentOverviewPath(pathname);
  // The draft room is an external route, so it cannot be a rail tab. It appears
  // once the draft formation node leaves `draft` — a session is created only
  // while it is `forming`, so before that there is no room to open.
  const draftNode = draftFormationNode(tournament);
  const showDraftLink = draftNode !== null && draftNode.status !== "draft";

  // The draft room is an external route, so it cannot be a rail tab; it stands
  // in the action row as its own button (wireframes §2 ④). Team formation used
  // to carry this link as a pill, because the row then held nothing else for an
  // ended tournament — with the organizer's links moved into the overview that
  // trade is gone, and the formation itself reads in the Format card, beside the
  // roster shape a pill could not show.
  const draftButton = showDraftLink ? (
    <Button asChild variant="outline">
      <HoverPrefetchLink href={`/draft/${tournament.slug}`}>
        {t("common.draft")}
        <ExternalLink className="opacity-80" aria-hidden />
      </HoverPrefetchLink>
    </Button>
  ) : null;

  const registerButton = !isEnded ? <TournamentRegisterButton tournament={tournament} /> : null;

  // While the tournament is played, the overview's main action is the
  // broadcast. The hero only: every other section has the Stream tab under it.
  const watch = isOverviewSection && statusVariant === "live" ? watchLabel(streams, t) : null;
  const watchButton = watch ? (
    <Button asChild>
      <HoverPrefetchLink href={`${overviewHref}/stream`}>
        <Radio aria-hidden />
        {watch}
      </HoverPrefetchLink>
    </Button>
  ) : null;
  // A hidden tournament, or any tournament of a hidden community, has no public feed to subscribe to.
  const calendarButton =
    !isEnded && !tournament.is_hidden && community?.is_hidden === false ? (
      <AddToCalendarMenu pagePath={overviewHref} />
    ) : null;
  // The caster's way into the panel; a new tab, so the tournament stays open beside it.
  const castButton =
    community && hasWorkspacePermission(tournament.workspace_id, "cast.control") ? (
      <Button asChild variant="outline">
        <Link href={castPanelPath(community.slug)} target="_blank" prefetch={false}>
          {t("stream.broadcast.panel")}
          <ExternalLink className="opacity-80" aria-hidden />
        </Link>
      </Button>
    ) : null;
  const heroActions =
    watchButton || registerButton || draftButton || calendarButton || castButton ? (
      <>
        {watchButton}
        {registerButton}
        {draftButton}
        {calendarButton}
        {castButton}
      </>
    ) : null;
  // "14 teams · 70 players" once the field is set; before that the overview's
  // registration block owns the numbers.
  const counts = hasTeamLineup(tournament)
    ? t("tournamentDetail.header.teamsAndPlayers", { teams: teamsCount, players })
    : null;
  const prizePool = tournament.prize_pool;

  return (
    <div className="space-y-4 text-body">
      {tournament.is_hidden && (
        <div
          role="status"
          className="rounded-xl border px-4 py-3"
          style={{
            borderColor: "var(--aqt-border)",
            background: "var(--aqt-overlay-2)"
          }}
        >
          <p className="text-sm font-semibold">{t("tournamentDetail.previewBanner")}</p>
          <p className="text-xs opacity-70">{t("tournamentDetail.previewBannerDescription")}</p>
        </div>
      )}
      {/* One header on every section, over the tournament's own picture: the mark, the name, the state, the facts. It
          never changes height between tabs, so switching them moves nothing. The top bar takes the name over once this
          scrolls away. */}
      <ObjectBackdrop src={picture} />
      <header
        data-over-art=""
        className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-2 md:pt-5"
      >
        <div className="flex min-w-0 flex-1 basis-80 items-center gap-4 md:gap-5">
          {tournament.logo_url ? (
            <Image
              src={tournament.logo_url}
              alt=""
              width={88}
              height={88}
              decoding="async"
              className="size-16 shrink-0 rounded-2xl border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-bg-2)] object-cover max-sm:hidden md:size-[88px]"
            />
          ) : community ? (
            <WorkspaceAvatar
              workspace={community}
              size={88}
              className="max-md:!size-16 max-md:!rounded-2xl max-sm:hidden"
            />
          ) : null}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
              <h1 className={OBJECT_TITLE_CLASS}>
                {isOverviewSection ? (
                  tournament.name
                ) : (
                  <HoverPrefetchLink
                    href={overviewHref}
                    className="transition-colors hover:text-[color:var(--aqt-teal)]"
                  >
                    {tournament.name}
                  </HoverPrefetchLink>
                )}
              </h1>
              <TournamentStatusPill status={statusVariant} className="shrink-0">
                {t(`common.statusBadge.${displayStatus(tournament)}`)}
              </TournamentStatusPill>
            </div>
            <HeroPhaseFact
              tournament={tournament}
              dates={formatDateRange(format, tournament.start_date, tournament.end_date)}
              counts={counts}
              community={community}
              asOf={tournamentQuery.dataUpdatedAt}
            />
            {tournament.sponsors?.length ? <SponsorStrip sponsors={tournament.sponsors} /> : null}
          </div>
        </div>
        {prizePool?.amount != null || heroActions ? (
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
            {prizePool?.amount != null ? (
              <p className="flex flex-col">
                <span className="text-caption text-[color:var(--aqt-fg-muted)]">
                  {t("tournamentDetail.prizes.title")}
                </span>
                <b className="aqt-tnum font-display text-headline font-bold leading-tight">
                  {prizeAmount(format, prizePool.amount, prizePool.currency)}
                </b>
              </p>
            ) : null}
            {heroActions ? (
              <div className="flex flex-wrap items-center gap-2.5">{heroActions}</div>
            ) : null}
          </div>
        ) : null}
      </header>

      <TournamentSectionNav
        tournamentId={tournament.slug}
        status={displayStatus(tournament)}
        stages={stages}
        hasTeams={teamsCount > 0}
        hasStreams={hasStreamSection(streams, vods)}
        liveStreams={onAirCount(streams)}
        hasRules={Boolean(tournament.rules?.trim())}
        hasMapPool={hasMapPool}
        hasLeaderboard={(tournament.flow_nodes ?? []).some((n) => kindOf(n) === "leaderboard")}
        // The reader's own tab is there before the read that says whether there are predictions.
        hasPredictions={
          pathname?.split("/")[3] === "predictions" ||
          predictions?.state === "open" ||
          (predictions?.total ?? 0) > 0 ||
          Boolean(predictions?.second)
        }
      />

      {/* The docks are fixed to the bottom-trailing corner, so they take no
          room in this stack. Rendered AFTER the section on purpose: a
          complementary panel that a keyboard user reaches after the content,
          rather than two tab stops standing in front of every page. The owner
          wraps the section because the bracket's live markers open its POV dock. */}
      <OnAirContext.Provider value={air}>
        <TournamentStreamDocks tournament={tournament} streams={streams} air={air}>
          <section className="min-w-0">{children}</section>
        </TournamentStreamDocks>
      </OnAirContext.Provider>
    </div>
  );
}
