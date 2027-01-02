"use client";

import { createElement, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, FileUp, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";

import { EmptyNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent } from "@craazzzyyfoxx/admin-kit/ui/card";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { EncounterRostersModal } from "@/components/EncounterRostersModal";
import { MatchImport } from "@/components/pick-ban/MatchImport";
import { LogUploadDialog, type LogUploadHandle } from "@/components/logs/LogUploadDialog";
import { useCastState } from "@/hooks/cast/useCastState";
import { lobbyCodeCard } from "@/disciplines/registry/lobby-code";
import { usePermissions } from "@/hooks/usePermissions";
import { useTurnAlert } from "@/hooks/useTurnAlert";
import { RETURN_TO_PARAM, safeReturnPath } from "@/lib/auth/return-to";
import encounterService from "@/services/encounter.service";
import type { Encounter } from "@/types/encounter.types";
import type { PickBanKind, PickBanState } from "@/types/tournament.types";

import { RoomChat } from "@/components/chat/RoomChat";
import { encounterChatRoom } from "@/lib/realtime/chat-rooms";
import {
  CHARACTER_PICK_BAN_KIND,
  PICK_BAN_UNAVAILABLE_COPY,
  gameAtPosition,
  pickBanSeats,
  turnKey
} from "@/components/pick-ban/pick-ban-model";
import { isLobby } from "@/lib/encounter/seats";
import { buildSeriesSlots } from "@/lib/encounter/detail";
import { modeBeyondMap } from "@/lib/catalog/mode";
import { PickBanUndoControl } from "@/components/pick-ban/PickBanUndoControl";
import { PickBanSideAssignment } from "@/components/pick-ban/PickBanSideChoice";
import { useSideLabel } from "@/components/pick-ban/useSideLabel";
import { AirNotice } from "./AirNotice";
import { FfaPregameRoom } from "./FfaPregameRoom";
import { PregameAdminPanel } from "./PregameAdminPanel";
import { PregameFinalReport } from "./PregameFinalReport";
import { PregameMapResult } from "./PregameMapResult";
import { PregameReadiness } from "./PregameReadiness";
import { PlayableHeroes } from "@/components/pick-ban/PlayableHeroes";
import { PregameStage } from "@/components/pick-ban/PregameStage";
import { RoomSkeleton } from "./RoomSkeleton";
import { EmptyRoomCard, UNAVAILABLE_ICON } from "./EmptyRoomCard";
import { PickBanPanel } from "@/components/pick-ban/PickBanPanel";
import type { PickBanAdminSlot } from "@/components/pick-ban/usePickBanController";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { usePregameRoomData } from "./usePregameRoomData";
import {
  buildHeroRounds,
  buildSeriesMaps,
  derivePregameLoop,
  heroBoardForRound,
  playableOn
} from "@/components/pick-ban/pregameRoom.model";

interface PregameRoomProps {
  encounterId: number;
  /**
   * Whether the loop ends in the SERIES report (match codes, closeness, the
   * organizer's custom fields). False for a scrim room: it has no result to
   * publish and no organizer to read one, and the report form is built from a
   * per-tournament config a scrim container does not have. The per-map score is
   * unaffected — that one drives the progression, not the bookkeeping
   * (docs/plans/2026-08-12-scrim-rooms.md).
   */
  seriesReport?: boolean;
}

/**
 * The room plus its private back channel. The chat is a `Dock` over the page
 * rather than a panel inside one of the phases: every branch below returns a
 * different screen (readiness, a pick-ban board, a map report, the closing
 * report), and the captains need to talk across all of them — "ready?" is
 * asked precisely when the readiness gate is up. Docked, it also costs the
 * room no width, and `RoomChat` renders nothing at all for a viewer the room
 * will not let read.
 *
 * An FFA lobby takes a different room entirely (`FfaPregameRoom`): it has no
 * two sides to veto, ban or declare ready, so the whole phase machine below is
 * meaningless there. The encounter read that decides this shares its key with
 * the body's own, so the branch costs no extra request.
 */
export function PregameRoom(props: Readonly<PregameRoomProps>) {
  const { encounterId } = props;
  const encounterQuery = useQuery({
    queryKey: encounterQueryKeys.detail(encounterId),
    queryFn: () => encounterService.getEncounter(encounterId),
    enabled: Number.isFinite(encounterId) && encounterId > 0
  });

  // Until the seat count is known, neither room is the right one to show: rendering
  // the duel room first would flash a readiness gate at a lobby.
  if (encounterQuery.isPending) {
    return <RoomSkeleton />;
  }

  if (encounterQuery.data != null && isLobby(encounterQuery.data)) {
    return <FfaPregameRoom encounter={encounterQuery.data} />;
  }

  return (
    <>
      <PregameRoomBody key={encounterId} {...props} />
      <RoomChat room={encounterChatRoom(encounterId)} />
    </>
  );
}

/**
 * Unified pre-game room: one screen for the whole pre-game loop, which runs
 * once per map of the series —
 *
 *   map veto (this round's map) -> hero bans (for that map) -> the map is
 *   played and both captains report it -> that result opens the next map
 *
 * — until the series is decided. `PregameStage` stands on every one of them:
 * the score, the maps, whose move it is. Both pick-ban kinds run on the same
 * generic `PickBanSession` engine, so one room renders either with the same
 * `PickBanPanel`, and the backend keeps the loop honest:
 * a map round is only appended once the previous map's result is confirmed
 * (`pick_ban_session.advance_to_next_round`), and a hero round only once its
 * map is picked (`pick_ban_session.sync_hero_rounds`).
 *
 * Gated by `EncounterReadiness`: neither kind's session is created (backend:
 * `pick_ban_session.ensure_pick_ban_session`) until both captains confirm
 * readiness, shown here as a waiting screen with an "I'm ready" button.
 *
 * Where the loop stands is derived in `pregameRoom.model`; this component is
 * the branch from that reading to the one screen it names.
 */
function PregameRoomBody({ encounterId, seriesReport = true }: Readonly<PregameRoomProps>) {
  const t = useTranslations("pickBan.room");
  const { isSuperuser, isWorkspaceAdmin, hasWorkspacePermission } = usePermissions();
  const searchParams = useSearchParams();
  const returnTo = safeReturnPath(searchParams?.get(RETURN_TO_PARAM), `/encounters/${encounterId}`);
  const room = usePregameRoomData(encounterId);
  const [adminOpen, setAdminOpen] = useState(false);
  const logDialog = useRef<LogUploadHandle>(null);
  const sideLabelOf = useSideLabel();

  if (room.isPending) {
    return <RoomSkeleton />;
  }

  const { encounter, mapState, heroState } = room;
  // Nothing to show at all. A poll that failed later keeps the board, and the turn on it is not announced twice.
  if (encounter === null || mapState === null || heroState === null) {
    return (
      <EmptyRoomCard
        icon={<ShieldAlert className="h-6 w-6 text-[color:var(--aqt-amber)]" aria-hidden />}
        title={t("loadError")}
        action={<Button onClick={room.refetchAll}>{t("retry")}</Button>}
        returnTo={returnTo}
      />
    );
  }

  const loop = derivePregameLoop(encounter, mapState, heroState);

  // The owner's workspace: an encounter carries it whoever owns it (spec §8.2).
  const workspaceId = encounter.workspace_id;
  const isAdmin =
    isSuperuser || isWorkspaceAdmin(workspaceId) || hasWorkspacePermission(workspaceId, "match.result");
  const viewerTeamId = mapState.viewer_team_id ?? room.viewerTeamId;
  const airNotice = <AirNotice encounter={encounter} captain={viewerTeamId != null} />;
  // A tournament game of a discipline that declares a match fetcher can be filed by its match id (a scrim room
  // publishes no result). Filing needs no pick-ban session: the positions are the encounter's own live games.
  const matchImport =
    seriesReport && room.metadata.status === "ready" && room.metadata.metadata.discipline.capabilities.match_fetch;
  const matchImportGames = matchImport
    ? (encounter.games ?? []).filter((game) => game.state !== "cancelled")
    : [];
  // The organizer import routes are gated on `match.result` (any other management grant is not enough); everyone
  // else files as a captain of the encounter.
  const importsAsOrganizer = hasWorkspacePermission(workspaceId, "match.result");

  if (loop.unconfigured) {
    // Without a pick-ban the room only exists to file the series' matches by id; until the game's metadata says
    // whether it can, neither screen is the right one.
    if (seriesReport && room.metadata.status === "pending") return <RoomSkeleton />;
    if (matchImportGames.length > 0 && (importsAsOrganizer || viewerTeamId != null)) {
      return (
        <div className="flex flex-col gap-5">
          {airNotice}
          <Card>
            <CardContent className="flex flex-col gap-4 p-6">
              <div className="flex flex-col gap-1">
                <Eyebrow>{t("matchImport.title")}</Eyebrow>
                <h1 className="font-display text-title font-semibold">{encounter.name}</h1>
              </div>
              {/* An organizer files through the organizer route, whose rows carry the warnings. */}
              <MatchImport scope={{ encounterId, games: matchImportGames, admin: importsAsOrganizer }} />
              <div>
                <Button variant="outline" asChild>
                  <Link href={returnTo}>
                    <ArrowLeft aria-hidden />
                    {t("back")}
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-5">
        {airNotice}
        <EmptyRoomCard
          icon={UNAVAILABLE_ICON.unconfigured}
          title={t("notConfiguredTitle")}
          hint={t("notConfiguredHint")}
          returnTo={returnTo}
        />
      </div>
    );
  }

  const series = buildSeriesMaps(loop, room.mapsById, (id) => t("map.itemNumber", { id }));
  const heroName = (id: number) => t("hero.itemNumber", { id });
  const seats = pickBanSeats(encounter.teams);
  const seatNameAt = (index: number) => seats[index]?.name ?? t("tbd");
  const seriesSummary = mapState.series ?? null;
  // Sides are the game's, not a kind's: a hero-only room has no map session, whose state then lists none.
  const roomSides = heroState.sides.length > 0 ? heroState.sides : mapState.sides;
  const sideLabel = (code: string) => sideLabelOf(encounter.discipline, code);
  const sideLabels = roomSides.map(sideLabel);
  const activeKind: PickBanKind =
    loop.phase === CHARACTER_PICK_BAN_KIND || !loop.mapApplies ? CHARACTER_PICK_BAN_KIND : "map";
  // The readiness gate already shows both rosters inline; every later screen
  // has its pool or report there, so the rosters sit one click away instead.
  const showRostersButton = !loop.waitingOnReadiness;
  // A captain files their own match's logs; organizers need `log.create`.
  const canUploadLog =
    encounter.tournament_id != null &&
    (viewerTeamId != null || hasWorkspacePermission(workspaceId, "log.create")) &&
    room.metadata.status === "ready" &&
    room.metadata.metadata.discipline.capabilities.log_upload;
  const bans = new Map(
    series.map((map) => [
      map.round,
      heroBoardForRound(
        heroState,
        map.round,
        room.heroesById,
        heroName,
        room.characterClasses
      ).banned.flatMap((group) => group.items)
    ])
  );
  const playableHeroes = (round: number | null, record = false) => {
    const limit = playableOn(heroState, round);
    return limit == null ? null : (
      <PlayableHeroes
        limit={limit}
        heroesById={room.heroesById}
        characterClasses={room.characterClasses}
        draft={loop.waitingOnReadiness}
        record={record}
      />
    );
  };
  // Without a round of bans on this map, the last ban belongs to a played one: nothing left to take back.
  const undoneRound = heroState.sequence.find((step) => step.index === heroState.undo.step_index)?.round;
  const playable = playableHeroes(loop.round);
  const playableCard =
    playable == null ? null : (
      <Card>
        <CardContent className="pt-6">{playable}</CardContent>
      </Card>
    );
  /** Every screen of the room stands under the same stage; it only says what the room waits for. */
  const screen = (
    children: ReactNode,
    {
      playing = null,
      notice = null,
      lobbyCode = null
    }: Partial<Pick<ComponentProps<typeof PregameStage>, "playing" | "notice"> & { lobbyCode: ReactNode }> = {}
  ) => (
    <div className="flex flex-col gap-5 pb-6">
      <PregameStage
        encounter={encounter}
        loop={loop}
        kind={activeKind}
        series={series}
        bans={bans}
        seriesScore={
          seriesSummary != null
            ? {
                one: seriesSummary.wins[String(seats[0]?.id)] ?? 0,
                two: seriesSummary.wins[String(seats[1]?.id)] ?? 0
              }
            : null
        }
        viewerTeamId={viewerTeamId}
        seats={seats}
        itemsById={room.itemsByKind[activeKind]}
        sideLabels={sideLabels}
        playing={playing}
        notice={notice}
        scrim={!seriesReport}
        returnTo={returnTo}
        actions={
          <>
            {showRostersButton ? (
              <EncounterRostersModal
                encounterId={encounterId}
                teamNames={[seatNameAt(0), seatNameAt(1)]}
                trigger={
                  <Button type="button" variant="outline">
                    <Users aria-hidden />
                    {t("rosters")}
                  </Button>
                }
              />
            ) : null}
            {canUploadLog ? (
              <RoomLogs
                ref={logDialog}
                encounter={encounter}
                tournamentId={encounter.tournament_id}
                onUploaded={room.invalidateRoom}
              />
            ) : null}
          </>
        }
      />
      {/* A finished series has nobody left to wait for a caster. */}
      {loop.phase === "done" ? null : (
        <AirNotice
          encounter={encounter}
          captain={viewerTeamId != null}
          onConnectLogs={canUploadLog ? () => logDialog.current?.open({ turnOnAuto: true }) : undefined}
        />
      )}
      {lobbyCode}
      {/* A cancelled kind leaves no phase behind, so without this line the
          room simply looks like one that never had a veto — and the captains
          naming their own map have no idea why. */}
      {loop.cancelledKinds.map((kind) => (
        <EmptyNote key={kind} size="sm" tone="warning">
          {t("cancelledNotice", { phase: t(`phase.${kind}`) })}
        </EmptyNote>
      ))}
      {children}
    </div>
  );

  // One organizer surface per screen, on every phase — the readiness gate, the
  // board, the map report and the closing screen all need overrides, and the
  // panel picks what to offer from the sessions that exist. `grid` is only
  // non-null where a pool is actually on screen to select from.
  const adminPanel = (grid: PickBanAdminSlot | null = null) =>
    isAdmin ? (
      <Collapsible open={adminOpen} onOpenChange={setAdminOpen}>
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="group/trigger h-auto min-h-11 max-w-full whitespace-normal text-left"
          >
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
            {t("admin.panel")}
            <ChevronDown className={triggerChevronClass} aria-hidden />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <PregameAdminPanel
            encounterId={encounterId}
            statesByKind={loop.statesByKind}
            activeKind={activeKind}
            seats={seats}
            itemsByKind={room.itemsByKind}
            sideLabels={sideLabels}
            bestOf={encounter.best_of ?? 0}
            seriesWins={seriesSummary?.wins ?? null}
            onMutated={room.invalidateRoom}
            grid={grid}
            // The panel opens for any management grant; its import section files through the organizer route.
            matchImportGames={importsAsOrganizer ? matchImportGames : []}
          />
        </CollapsibleContent>
      </Collapsible>
    ) : null;

  if (loop.waitingOnReadiness) {
    const viewerReady = viewerTeamId != null && mapState.readiness[String(viewerTeamId)] === true;
    return screen(
      <>
        {playableCard}
        <PregameReadiness encounter={encounter} />
        {adminPanel()}
      </>,
      {
        notice: {
          title: t("notReadyTitle"),
          hint: t("notReadyHint"),
          yours: viewerTeamId != null && !viewerReady,
          action:
            viewerTeamId == null ? null : viewerReady ? (
              <p className="flex items-center gap-2 text-body font-medium text-[color:var(--aqt-positive)]">
                <Check className="size-4 shrink-0" aria-hidden />
                {t("ready.confirmed")}
              </p>
            ) : (
              <Button size="lg" onClick={room.markReady} disabled={room.readyPending}>
                {room.readyPending ? <Spinner /> : null}
                {room.readyPending ? t("ready.sending") : t("ready.button")}
              </Button>
            )
        }
      }
    );
  }

  // The map the round is played on: the one waiting for its result, or -- with no veto -- the one its game names.
  const playingRound = loop.pendingRound ?? loop.reportRound;
  const playingGame = playingRound != null ? gameAtPosition(loop.games, playingRound) : null;
  const playingMapId = loop.pendingMap?.item_id ?? playingGame?.map_id ?? null;
  const playingItem = playingMapId != null ? room.mapsById[playingMapId] : undefined;
  // Once a log names the game's mode, a map several modes share (Midtown) says which one was played.
  const playingEncounterGame = encounter.games?.find((game) => game.position === playingRound);
  const playingMode = modeBeyondMap(playingEncounterGame?.map, playingEncounterGame?.mode);
  const playingName =
    playingMapId == null
      ? null
      : [playingItem?.name ?? t("map.itemNumber", { id: playingMapId }), playingMode?.name]
          .filter(Boolean)
          .join(" · ");
  const playing =
    loop.phase !== "map" && playingName != null
      ? { name: playingName, picture: playingItem?.image_path ?? null }
      : null;
  // A caster may make the lobby too, and files its log.
  const codeCard =
    playing != null && (canUploadLog || hasWorkspacePermission(workspaceId, "cast.control"))
      ? lobbyCodeCard(encounter.discipline)
      : null;
  const lobbyCode = codeCard && createElement(codeCard, { encounterId, mapName: playingItem?.name ?? null });

  if (loop.phase === "report" && loop.reportRound != null) {
    const reportSides = heroState.starting_sides ?? mapState.starting_sides;
    const reportMapName = playingName ?? t("mapResult.pickMap");
    return screen(
      <>
        <PregameMapResult
          encounterId={encounterId}
          mapName={reportMapName}
          viewerTeamId={viewerTeamId}
          teams={loop.teams}
          game={playingGame}
          metadata={room.metadata}
          heroBoard={heroBoardForRound(
            heroState,
            loop.reportRound,
            room.heroesById,
            heroName,
            room.characterClasses
          )}
          sides={
            reportSides?.some((entry) => entry.position === loop.reportRound) ? (
              <PickBanSideAssignment
                startingSides={reportSides}
                position={loop.reportRound}
                seats={seats}
                sideLabel={sideLabel}
              />
            ) : null
          }
          playable={playable}
          heroUndo={
            undoneRound === loop.reportRound ? (
              <PickBanUndoControl
                kind="hero"
                encounterId={encounterId}
                undo={heroState.undo}
                viewerTeamId={heroState.viewer_team_id}
                itemsById={room.heroesById}
                sideLabels={sideLabels}
                seats={seats}
                invalidateKeys={[room.mapKey, room.heroKey]}
              />
            ) : null
          }
          invalidateKeys={[room.mapKey, room.heroKey, ["encounter-detail", encounterId]]}
          mapChoices={
            loop.pendingMap == null
              ? room.mapChoices.map((map) => ({ id: map.id, name: map.name }))
              : undefined
          }
          matchImport={matchImport}
        />
        {/* A dispute parks the room on this screen until an organizer rules on
            it, and ruling means correcting the game's result — which is in
            this panel, with no pool on screen to select from. */}
        {adminPanel()}
      </>,
      {
        playing,
        lobbyCode,
        notice: {
          title: reportMapName,
          hint: t("mapResult.eyebrow"),
          yours:
            viewerTeamId != null &&
            playingGame?.claims.every((claim) => claim.claimant_team_id !== viewerTeamId)
        }
      }
    );
  }

  if (loop.phase === "done") {
    return screen(
      <>
        <PregameFinalReport
          encounter={encounter}
          viewerTeamId={viewerTeamId}
          reportable={seriesReport}
          series={series}
          heroRounds={buildHeroRounds(heroState, series, room.heroesById, heroName, room.characterClasses)}
          playableOf={(round) => playableHeroes(round, true)}
          metadata={room.metadata}
          returnTo={returnTo}
        />
        {adminPanel()}
      </>
    );
  }

  const activeState = loop.statesByKind[activeKind];

  if (activeState.session == null) {
    const copy = PICK_BAN_UNAVAILABLE_COPY[activeState.reason ?? "not_configured"];
    return screen(
      <>
        {playableCard}
        {adminPanel()}
      </>,
      { playing, lobbyCode, notice: { title: t(copy.titleKey), hint: t(copy.hintKey) } }
    );
  }

  // A per-player ban looks back at the previous map's parsed match; only the tournament room has one to read.
  const previousRound = (activeState.current_round ?? activeState.current_step?.round ?? 1) - 1;
  const previousMatchId = encounter.games?.length
    ? (buildSeriesSlots(encounter).find((slot) => slot.index === previousRound)?.match?.id ?? null)
    : ((encounter.matches ?? []).find((match) => match.map_index === previousRound)?.id ?? null);

  return screen(
    <>
      <TurnAlert state={activeState} />
      <PickBanPanel
        key={activeKind}
        kind={activeKind}
        encounterId={encounterId}
        encounter={encounter}
        state={activeState}
        session={activeState.session}
        queryKey={activeKind === "map" ? room.mapKey : room.heroKey}
        itemsById={room.itemsByKind[activeKind]}
        isAdmin={isAdmin && adminOpen}
        adminPanel={adminPanel}
        previousMatchId={previousMatchId}
      />
      {playableCard}
    </>,
    { playing, lobbyCode }
  );
}

/** A component of its own: the room's screens part before a hook could read the step on the clock. */
function TurnAlert({ state }: Readonly<{ state: PickBanState }>) {
  const t = useTranslations("pickBan.room");
  useTurnAlert(state.viewer_can_act, `● ${t("captain.yourTurn")}`, turnKey(state));
  return null;
}

/** The log dialog and, behind it, the watcher: it tells the match page and, on air, the broadcast how the map goes. */
function RoomLogs({
  ref,
  encounter,
  tournamentId,
  onUploaded
}: Readonly<{
  ref: Ref<LogUploadHandle>;
  encounter: Encounter;
  tournamentId: number;
  onUploaded: () => void;
}>) {
  const t = useTranslations("accountSettings.logDirectory");
  const { id: encounterId, workspace_id: workspaceId } = encounter;
  const { data: cast } = useCastState(workspaceId);
  return (
    <LogUploadDialog
      ref={ref}
      scope={{ tournamentId, encounterId }}
      encounters={[encounter]}
      autoUpload
      live={
        workspaceId != null
          ? { workspaceId, encounterId, discipline: encounter.discipline, onAir: cast?.encounter_id === encounterId }
          : null
      }
      onUploaded={onUploaded}
      trigger={
        <Button type="button" variant="outline">
          <FileUp aria-hidden />
          {/* A phone's row has no room for both words beside the tournament's name. */}
          <span className="max-sm:sr-only">{t("uploadAction")}</span>
        </Button>
      }
    />
  );
}
