import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { getTranslations } from "next-intl/server";
import { getFormatter } from "@/lib/datetime/server";
import { MessageSquare } from "lucide-react";

import { tournamentStreamsQueryOptions } from "@/app/(site)/tournaments/[slug]/_queries/tournamentStreams";
import { LinkTabs } from "@/components/kit/LinkTabs";
import { MissingPage } from "@/components/site/MissingPage";
import { HeroStamp, PageHero } from "@/components/site/PageHero";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";
import MatchLogIndicator from "@/components/match/MatchLogIndicator";
import { EntityWorkspace } from "@/components/workspace/EntityWorkspace";
import { SITE_NAME, SITE_URL } from "@/config/site";
import { isNotFoundError } from "@/lib/api/error";
import { getLiveStreams } from "@/lib/site/public-data";
import { cn } from "@/lib/utils";
import encounterService from "@/services/encounter.service";
import ffaService from "@/services/ffa.service";
import flowService from "@/services/flow.service";
import tournamentService from "@/services/tournament.service";
import { standingsCuts } from "@/lib/flow/standingsCuts";
import pickBanService from "@/services/pickBan.service";
import streamService from "@/services/stream.service";
import captainService from "@/services/captain.service";
import FfaLobbyTable from "@/components/ffa/FfaLobbyTable";
import type { Encounter } from "@/types/encounter.types";
import { duelSeats, isLobby } from "@/lib/encounter/seats";
import type { PickBanState } from "@/types/tournament.types";
import { getEncounterState } from "@/lib/encounter/status";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import EncounterHeader, { type EncounterHeaderFact } from "./components/EncounterHeader";
import EncounterMapRow from "./components/EncounterMapRow";
import LobbyMaps from "./components/LobbyMaps";
import EncounterLiveMatch from "./components/EncounterLiveMatch";
import EncounterLiveStreams from "./components/EncounterLiveStreams";
import EncounterWatch from "./components/EncounterWatch";
import { showsLiveStreams } from "./components/encounter-streams";
import EncounterRosterPanel from "@/components/match/EncounterRosterPanel";
import EncounterSeriesStats from "./components/EncounterSeriesStats";
import EncounterCaptainReports from "./components/EncounterCaptainReports";
import EncounterPregamePanel from "./components/EncounterPregamePanel";
import { PregameRoomLink } from "./components/PregameRoomLink";
import Loading from "./loading";
import { Badge } from "@/components/ui/badge";
import { buildSeriesSlots, getSeriesSeconds, isPlayed, looseSlots } from "@/lib/encounter/detail";
import { formatLength, formatPercent } from "@/lib/format";
import { mapWithModeName } from "@/lib/catalog/mode";
import { EncounterCrumbs } from "@/components/match/EncounterCrumbs";
import { SURFACE, SectionHead } from "@/components/match/EncounterAtoms";

/** A crumb that links: the crumb row's own colour, teal under the pointer. */
const CRUMB_LINK = "transition-colors hover:text-[color:var(--aqt-teal)]";
const CRUMB_SEP = "opacity-45";

// One read for the metadata and the page: `null` for no such match, or one hidden from this visitor. Any other
// failure stays an error, so an outage never tells a crawler that the match is gone.
const loadEncounter = cache(async (id: string) => {
  if (!/^\d+$/.test(id)) return null;
  try {
    return await encounterService.getEncounter(Number(id));
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
});

export async function generateMetadata(props: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const params = await props.params;
  const [encounter, t] = await Promise.all([loadEncounter(params.id), getTranslations()]);
  if (!encounter) return {};

  // Both seats are empty until the bracket resolves them, so never reach
  // straight into `.name` here — this route is crawled. A lobby has no two
  // seats to name at all: its own name is the title.
  const [seatOne, seatTwo] = duelSeats(encounter.teams);
  const first = seatOne?.name ?? t("common.tbd");
  const second = seatTwo?.name ?? t("common.tbd");
  const lobby = isLobby(encounter);
  const metaTitle = lobby ? encounter.name : t("encounters.detail.metaTitle", { first, second });
  const title = `${metaTitle} | ${SITE_NAME}`;
  const description = lobby
    ? t("ffa.metaDescription", { lobby: encounter.name, siteName: SITE_NAME })
    : t("encounters.detail.metaDescription", { first, second, siteName: SITE_NAME });

  return {
    title,
    description,
    alternates: { canonical: `${SITE_URL}/encounters/${encounter.id}` },
    openGraph: {
      title,
      description,
      url: `${SITE_URL}/encounters/${encounter.id}`,
      siteName: SITE_NAME,
      type: "website"
    },
    twitter: { card: "summary_large_image", title, description }
  };
}

/** The tabs, in order. The first one a match has content for is the default. */
const TABS = ["overview", "players", "pregame"] as const;
type EncounterTab = (typeof TABS)[number];

/**
 * Whether this encounter has pre-game data or captain reports — what decides
 * the Pre-game tab. Read on the server under the client panels' own keys, so
 * the panels hydrate from this instead of fetching again. A failed read hides
 * the tab rather than the page.
 */
async function prefetchPregame(queryClient: QueryClient, encounterId: number) {
  const applies = (state: PickBanState | null | undefined) =>
    state != null && (state.reason !== "not_configured" || state.session != null);
  const [map, hero, reports] = await Promise.all([
    queryClient
      .fetchQuery({
        queryKey: encounterQueryKeys.pregameState(encounterId, "map"),
        queryFn: () => pickBanService.getPickBanState("map", encounterId)
      })
      .catch(() => null),
    queryClient
      .fetchQuery({
        queryKey: encounterQueryKeys.pregameState(encounterId, "hero"),
        queryFn: () => pickBanService.getPickBanState("hero", encounterId)
      })
      .catch(() => null),
    queryClient
      .fetchQuery({
        queryKey: encounterQueryKeys.reports(encounterId),
        queryFn: () => captainService.getReports(encounterId)
      })
      .catch(() => null)
  ]);
  return applies(map) || applies(hero) || (reports?.reports.length ?? 0) > 0;
}

const EncounterPage = async (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) => {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  const queryClient = new QueryClient();
  // The pre-game prefetch needs only the id, so it runs alongside the
  // encounter read rather than after it; a missing encounter does not wait for
  // it, and a lobby page discards it.
  const pregame = prefetchPregame(queryClient, Number(params.id));
  const encounter = await loadEncounter(params.id);
  if (!encounter) return <MissingPage skeleton={<Loading />} />;
  const [t, format, hasPregame] = await Promise.all([
    getTranslations(),
    getFormatter(),
    pregame,
    // Read here so what is live, which stands above the tab's content, does not push it down when it arrives.
    !isLobby(encounter) && showsLiveStreams(encounter)
      ? Promise.all([
          queryClient.prefetchQuery({
            ...tournamentStreamsQueryOptions(encounter.tournament_id),
            queryFn: () => getLiveStreams(encounter.tournament_id)
          }),
          queryClient.prefetchQuery({
            queryKey: encounterQueryKeys.live(encounter.id),
            queryFn: () => streamService.getEncounterLive(encounter.id, { timeout: 2_000 })
          })
        ])
      : null
  ]);

  // A lobby is not a duel with more teams: it has no per-map scoreboard, no
  // rosters to compare side by side and no captain reports. Its whole result
  // is the lobby table, so the FFA format gets its own page rather than a
  // duel page with most of its sections rendering nothing.
  if (isLobby(encounter)) {
    return <FfaLobbyPage encounter={encounter} />;
  }

  const [seatOne, seatTwo] = duelSeats(encounter.teams);
  const names = {
    one: seatOne?.name ?? t("common.tbd"),
    two: seatTwo?.name ?? t("common.tbd")
  };
  const tournamentGrid = encounter.tournament?.division_grid_version ?? null;

  const observations = encounter.matches ?? [];
  const slots = buildSeriesSlots(encounter);
  const loose = looseSlots(encounter);
  // A position counts as played once it has a RESULT or a parsed log: a scrim
  // writes no `Match` rows at all, and a log can land before the captains
  // confirm.
  const playedSlots = [...slots.filter((slot) => isPlayed(slot, encounter.teams)), ...loose];
  // The map on air gets its row even before anything is recorded on it; every
  // other empty position is one line under the list, not a ghost row each.
  const listedSlots = [...slots, ...loose].filter((slot) => playedSlots.includes(slot) || slot.isLive);
  const unplayedCount = slots.length - listedSlots.length;
  // Every parsed map in order: each row's scoreboard dialog switches between them.
  const series = listedSlots.flatMap((slot) =>
    slot.match == null
      ? []
      : [{ index: slot.index, matchId: slot.match.id, summary: slot.match, game: slot.game, score: slot.parsedScore }]
  );
  const state = getEncounterState(encounter);
  const seriesSeconds = getSeriesSeconds(encounter);
  const seriesClock = formatLength(format, seriesSeconds);
  const averageClock =
    seriesSeconds != null && observations.length > 0
      ? formatLength(format, seriesSeconds / observations.length)
      : null;
  const closeness = encounter.closeness == null ? null : formatPercent(format, encounter.closeness);
  const logs = observations.map((match) => ({
    matchId: match.id,
    label: `${mapWithModeName(match.map, match.mode) ?? t("encounters.match.mapAlt")} · #${match.id}`,
    rawAvailable: match.raw_available
  }));
  const withStats = observations.length > 0;

  const visible: Record<EncounterTab, boolean> = {
    overview: listedSlots.length > 0,
    players: withStats || seatOne?.team != null || seatTwo?.team != null,
    pregame: hasPregame
  };
  const tabs = TABS.filter((tab) => visible[tab]);
  const requested = Array.isArray(searchParams.tab) ? searchParams.tab[0] : searchParams.tab;
  const active: EncounterTab | undefined = tabs.find((tab) => tab === requested) ?? tabs[0];
  const tabHref = (tab: EncounterTab) =>
    tab === tabs[0] ? `/encounters/${encounter.id}` : `/encounters/${encounter.id}?tab=${tab}`;

  // One moment: when it ended, else started, else is planned for.
  const moment = (
    [
      ["endedAt", encounter.ended_at],
      ["startedAt", encounter.started_at],
      ["scheduledAt", encounter.scheduled_at]
    ] as const
  ).find(([, value]) => value);
  // A stat with nothing to say is left out rather than printed as a dash.
  const facts: EncounterHeaderFact[] = [
    ...(seriesClock
      ? [
          {
            label: t("encounters.detail.statDuration"),
            value: seriesClock,
            sub: averageClock
              ? t("encounters.detail.statDurationSub", { value: averageClock })
              : undefined
          }
        ]
      : []),
    ...(closeness ? [{ label: t("encounters.col.closeness"), value: closeness }] : []),
    ...(moment
      ? [
          {
            label: t(`encounters.detail.${moment[0]}`),
            value: format.dateTime(new Date(moment[1] as string), { day: "numeric", month: "long" }),
            sub: format.dateTime(new Date(moment[1] as string), { year: "numeric", hour: "2-digit", minute: "2-digit" })
          }
        ]
      : [])
  ];
  // Stage, format, "final" and "confirmed" are already said by the crumbs, the
  // pips and the facts; a chip is left only for a state that wants attention.
  const openResult = encounter.result_status !== "none" && encounter.result_status !== "confirmed";

  return (
    <div className={SURFACE}>
      <EntityWorkspace workspaceId={encounter.tournament?.workspace_id} discipline={encounter.discipline} />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <EncounterHeader
          encounter={encounter}
          picture={series.at(-1)?.summary.map?.image_path ?? slots.find((slot) => slot.game?.map)?.game?.map?.image_path}
          crumbs={<EncounterCrumbs encounter={encounter} />}
          actions={
            <>
              <PregameRoomLink
                encounterId={encounter.id}
                tournamentId={encounter.tournament_id}
                workspaceId={encounter.workspace_id}
                discipline={encounter.discipline}
                liveGames={(encounter.games ?? []).filter((game) => game.state !== "cancelled").length}
              />
              {logs.length > 0 ? (
                <MatchLogIndicator hasLogs logs={logs} className="size-8 rounded-lg" />
              ) : null}
            </>
          }
          pills={
            state === "Live" || openResult ? (
              <>
                {state === "Live" ? (
                  <Badge shape="pill" tone="danger">
                    <StatusDot pulse />
                    {t(`encounters.state.${STATE_KEY[state]}` as never)}
                  </Badge>
                ) : null}
                {openResult ? (
                  <Badge shape="pill" tone={encounter.result_status === "disputed" ? "danger" : "warning"}>
                    {t(`encounters.result.${RESULT_KEY[encounter.result_status]}` as never)}
                  </Badge>
                ) : null}
              </>
            ) : null
          }
          facts={facts}
        />

        {/* `LinkTabs` draws nothing for one tab: its content simply follows. */}
        <LinkTabs
          ariaLabel={t("encounters.detail.tabsLabel")}
          activeKey={active ?? ""}
          scroll={false}
          items={tabs.map((tab) => ({
            key: tab,
            label: t(`encounters.detail.tabs.${tab}`),
            href: tabHref(tab)
          }))}
        />

        {/* On every tab: a series with no map on record yet has no overview tab. */}
        <EncounterLiveMatch encounter={encounter} />
        <EncounterLiveStreams encounter={encounter} />

        {active === "overview" ? (
          <>
            <section aria-label={t("common.maps")}>
              <SectionHead title={t("common.maps")} />
              <Card className="flex flex-col divide-y divide-[color:var(--aqt-overlay-border)] overflow-hidden">
                {listedSlots.map((slot) => (
                  <EncounterMapRow
                    key={slot.index ?? `log-${slot.match?.id}`}
                    slot={slot}
                    names={names}
                    teams={encounter.teams}
                    series={series}
                  />
                ))}
                {/* With a log nobody could place, an empty position may well have been played: it is not called unplayed. */}
                {loose.length > 0 || unplayedCount > 0 ? (
                  <p className="px-4.5 py-3 font-[family-name:var(--aqt-data)] text-label text-[color:var(--aqt-fg-faint)]">
                    {loose.length > 0
                      ? t("encounters.detail.mapsUnnumbered")
                      : t("encounters.detail.mapsUnplayed", { count: unplayedCount })}
                  </p>
                ) : null}
              </Card>
            </section>

            <EncounterWatch encounterId={encounter.id} />

            {playedSlots.length > 0 || withStats ? (
              <section aria-label={t("encounters.detail.seriesStats")}>
                <SectionHead title={t("encounters.detail.seriesStats")} />
                {withStats ? (
                  <EncounterSeriesStats
                    view="overview"
                    matchIds={observations.map((match) => match.id)}
                  />
                ) : (
                  <Card>
                    <p className="p-4.5 text-label leading-normal text-[color:var(--aqt-fg-dim)]">
                      {t("encounters.detail.seriesStatsNoLogs")}
                    </p>
                  </Card>
                )}
              </section>
            ) : null}
          </>
        ) : null}

        {active === "players" ? (
          withStats ? (
            <section aria-label={t("encounters.detail.tabs.players")}>
              <EncounterSeriesStats
                view="players"
                matchIds={observations.map((match) => match.id)}
              />
            </section>
          ) : (
            <section aria-label={t("encounters.detail.rosters")}>
              <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-2">
                <EncounterRosterPanel
                  team={seatOne?.team ?? null}
                  slot={1}
                  workspaceId={encounter.workspace_id}
                  discipline={encounter.tournament.discipline}
                  tournamentGrid={tournamentGrid}
                />
                <EncounterRosterPanel
                  team={seatTwo?.team ?? null}
                  slot={2}
                  workspaceId={encounter.workspace_id}
                  discipline={encounter.tournament.discipline}
                  tournamentGrid={tournamentGrid}
                />
              </div>
            </section>
          )
        ) : null}

        {active === "pregame" ? (
          <>
            <EncounterPregamePanel encounterId={encounter.id} teams={encounter.teams} />
            <EncounterCaptainReports encounterId={encounter.id} teams={encounter.teams} />
          </>
        ) : null}
      </HydrationBoundary>
    </div>
  );
};

/**
 * The public page of one FFA lobby.
 *
 * Reads `GET /api/v1/encounters/{id}/ffa`, which answers the same `FfaLobby`
 * the stage read answers, so this page and the bracket panel render the very
 * same table. Nothing duel-shaped is offered: no veto, no readiness, no
 * captain reports — an organizer enters the games, and the room next door is
 * only the chat.
 */
const FfaLobbyPage = async ({ encounter }: Readonly<{ encounter: Encounter }>) => {
  // The cut lines are the only use of the flow and stages: a failed read drops the lines, not the lobby page.
  const [lobby, flow, stages] = await Promise.all([
    ffaService.getLobby(encounter.id),
    flowService.get(encounter.tournament_id).catch(() => undefined),
    tournamentService.getStages(encounter.tournament_id).catch(() => [])
  ]);
  const lobbyStage = stages.find((stage) => stage.id === lobby.stage_id);
  const cuts = lobbyStage ? standingsCuts(flow, lobbyStage, lobby.stage_item_id) : undefined;
  const t = await getTranslations();
  const format = await getFormatter();

  const stageLabel =
    encounter.stage_item?.name ?? encounter.stage?.name ?? t("common.unassignedStage");
  const state = getEncounterState(encounter);

  return (
    <div className={SURFACE}>
      <EntityWorkspace workspaceId={encounter.tournament?.workspace_id} discipline={encounter.discipline} />
      <PageHero
        eyebrow={
          <span className="inline-flex flex-wrap items-center gap-2 text-ui text-[color:var(--aqt-fg-muted)]">
            <Link href={`/tournaments/${encounter.tournament_id}`} className={cn(CRUMB_LINK, "font-semibold text-[color:var(--aqt-fg)]")}>
              {encounter.tournament?.name ?? t("common.tournament")}
            </Link>
            <span aria-hidden className={CRUMB_SEP}>·</span>
            <span>{stageLabel}</span>
          </span>
        }
        title={lobby.name}
        meta={
          <>
            <Badge
              shape="pill"
              tone={
                state === "Live"
                  ? "danger"
                  : state === "Final"
                    ? "success"
                    : state === "Upcoming"
                      ? "warning"
                      : "neutral"
              }
            >
              {state === "Live" ? <StatusDot pulse /> : null}
              {/* "Final" is a duel's word and reads as the bracket's final here. */}
              {state === "Final"
                ? t("ffa.lobbyCompleted")
                : t(`encounters.state.${STATE_KEY[state]}` as never)}
            </Badge>
            <Badge shape="pill" tone="neutral">
              <Eyebrow>{t("ffa.gamesPerLobby")}</Eyebrow>
              <span className="aqt-tnum">{lobby.best_of}</span>
            </Badge>
            {encounter.result_status !== "none" ? (
              <Badge shape="pill" tone={encounter.result_status === "confirmed" ? "success" : "warning"}>
                {t(`encounters.result.${RESULT_KEY[encounter.result_status]}` as never)}
              </Badge>
            ) : null}
          </>
        }
        lede={t("ffa.lobbyLede", {
          teams: t("ffa.participants", { count: lobby.rows.length }),
          games: lobby.best_of
        })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href={`/tournaments/${encounter.tournament_id}/pregame/${encounter.id}`}>
                <MessageSquare aria-hidden />
                {t("ffa.openRoom")}
              </Link>
            </Button>
          </div>
        }
        stamp={
          encounter.scheduled_at ? (
            <HeroStamp
              label={t("encounters.detail.scheduledAt")}
              value={format.dateTime(new Date(encounter.scheduled_at), DATE_TIME)}
            />
          ) : null
        }
      />

      <section aria-label={t("ffa.tableLabel", { lobby: lobby.name })}>
        <SectionHead
          title={t("common.standings")}
          meta={t("ffa.participants", { count: lobby.rows.length })}
        />
        <Card className="overflow-hidden">
          {lobby.rows.length === 0 ? (
            <p className="p-4.5">{t("ffa.lobbyEmpty")}</p>
          ) : (
            <FfaLobbyTable lobby={lobby} cuts={cuts} />
          )}
        </Card>
      </section>

      <LobbyMaps encounter={encounter} />
    </div>
  );
};

const DATE_TIME = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit"
} as const;

/** `EncounterState` sentinels are English words; the catalog keys are camelCase. */
const STATE_KEY: Record<string, string> = {
  Live: "live",
  Upcoming: "upcoming",
  Final: "final",
  Pending: "pending",
  Open: "open"
};

/** `result_status` is snake_case on the wire; the catalog group is camelCase. */
const RESULT_KEY: Record<string, string> = {
  none: "none",
  pending_confirmation: "pendingConfirmation",
  confirmed: "confirmed",
  disputed: "disputed"
};

export default EncounterPage;
