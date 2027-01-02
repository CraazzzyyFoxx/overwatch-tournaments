"use client";

import dynamic from "next/dynamic";
import { useParams, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { PickupLobbyPanel, type MixForming } from "@/app/balancer/mix/PickupLobbyPanel";
import { PickupMixHeader } from "@/app/balancer/mix/PickupMixHeader";
import { PickupMySeatPanel } from "@/app/balancer/mix/PickupMySeatPanel";
import { PickupTeamsPanel, type LobbyBusy } from "@/app/balancer/mix/PickupTeamsPanel";
import { EveningSummary } from "@/app/balancer/mix/_components/EveningSummary";
import { LobbyVoiceMenu } from "@/app/balancer/mix/_components/LobbyVoiceMenu";
import { MatchHistoryList } from "@/app/balancer/mix/_components/MatchHistoryList";
import { useMixIngest } from "@/app/balancer/mix/_hooks/useMixIngest";
import { useRoomAutoOpen } from "@/app/balancer/mix/_hooks/useRoomAutoOpen";
import { useScoreboardPollMs } from "@/app/balancer/mix/_hooks/useScoreboardPollMs";
import { useSeatTransition } from "@/app/balancer/mix/_hooks/useSeatTransition";
import { navigateRoom } from "@/app/balancer/mix/_room/room-navigation";
import { mixPicture } from "@/app/balancer/mix/mix-activity";
import { botLobbyOptions } from "@/app/balancer/mix/pickup-bot-lobby";
import { lobbyLetter, mixRoomHref, playsInRoom } from "@/app/balancer/mix/pickup-chrome";
import {
  PICKUP_TERMINAL_STATUSES,
  buildMixOwner,
  canWriteMix,
  isMixHost,
  myLobbyTeam,
  seatedUuids,
} from "@/app/balancer/mix/pickup-lineup";
import { soleMap } from "@/app/balancer/mix/pickup-map-roll";
import { postModeOf, summaryPostOf } from "@/app/balancer/mix/pickup-signup";
import { useMixLogUpload } from "@/app/balancer/mix/useMixLogUpload";
import { usePickupMix } from "@/app/balancer/mix/usePickupMix";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { useSignIn } from "@/components/site/SiteSidebar";
import { PageStateCard } from "@/components/ui/page-state-card";
import { useCatalogEntities } from "@/hooks/useCatalogEntities";
import { useDivisionGrid } from "@/hooks/useCurrentWorkspace";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useEntityWorkspace } from "@/hooks/useEntityWorkspace";
import { useGameDescriptors } from "@/hooks/useGameDescriptors";
import { usePermissions } from "@/hooks/usePermissions";
import { slotCodeOrder } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import { customGameKeys, customGameService, type CustomGame } from "@/services/custom-game.service";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Dialog } from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

// Closed until the host or a row opens them: lazy chunks, not first-load JS.
const PickupAddPlayersDialog = dynamic(
  () => import("@/app/balancer/mix/PickupAddPlayersDialog").then((m) => m.PickupAddPlayersDialog),
  { ssr: false }
);
const PickupAccessDialog = dynamic(
  () => import("@/app/balancer/mix/PickupAccessDialog").then((m) => m.PickupAccessDialog),
  { ssr: false }
);
const PickupCreateMixDialog = dynamic(
  () => import("@/app/balancer/mix/PickupCreateMixDialog").then((m) => m.PickupCreateMixDialog),
  { ssr: false }
);
const PickupPlayerSheet = dynamic(
  () => import("@/app/balancer/mix/PickupPlayerSheet").then((m) => m.PickupPlayerSheet),
  { ssr: false }
);
const PickupMixSettings = dynamic(
  () => import("@/app/balancer/mix/PickupMixSettings").then((m) => m.PickupMixSettings),
  { ssr: false }
);
const PickupVoiceSettings = dynamic(
  () => import("@/app/balancer/mix/PickupVoiceSettings").then((m) => m.PickupVoiceSettings),
  { ssr: false }
);

/** Two lobbies side by side once each has the 36rem its blocks need; the page's own width decides, not the window's. */
const TABLES_CLASS = "grid gap-4 @min-[73rem]/mix:grid-cols-2";
/**
 * One lobby keeps the right column to itself, the people and the history share the left one: whoever signs up late or
 * a recorded match lengthens the left, and the buttons of the lobby stay under the pointer.
 */
const ONE_LOBBY = {
  grid: "grid gap-4 @min-[64rem]/mix:grid-cols-[minmax(0,27rem)_minmax(0,1fr)] @min-[64rem]/mix:grid-rows-[auto_1fr]",
  left: "@min-[64rem]/mix:col-start-1 @min-[64rem]/mix:self-start",
  right:
    "@min-[64rem]/mix:col-start-2 @min-[64rem]/mix:row-span-2 @min-[64rem]/mix:row-start-1 @min-[64rem]/mix:self-start",
  alone: "@min-[64rem]/mix:col-span-2"
};

/**
 * One mix at `/balancer/mix/[gameId]`: an evening on one screen. Who the mix is, the viewer's own place in it, the
 * people no lobby seats, one card per lobby with its teams and its next action, and what was played. Everything a host
 * sets once an evening is behind the header's Settings.
 *
 * With one lobby the people stand beside it; with several they take the row above, so every lobby's teams are on
 * screen at once. On a phone the viewer's own lobby comes first while there are teams, and the people after the
 * lobbies.
 *
 * What plays out in a lobby's room (spec §7.5) -- the draft, the hero bans and picks, the match chat -- lives on that
 * room's own page (`mixRoomHref`): a seated player is taken there once per phase, a host once their Draft goes through.
 *
 * Which balance option is on screen is the lobby's own `selected_variant_index`, not page state, and the mix itself
 * carries no solver or format settings: those belong to the host's account (`components/account-settings/
 * MixBalancerSection`).
 */
export function PickupMixScreen() {
  const params = useParams<{ gameId: string }>();
  const routeGameId = Number(params.gameId);
  const pickedGameId = Number.isSafeInteger(routeGameId) && routeGameId > 0 ? routeGameId : null;
  const hostWorkspaceId = useWorkspaceStore((state) => state.hostLockedWorkspaceId);
  const t = useTranslations("mixes");
  const entityQuery = useQuery({
    queryKey: customGameKeys.byId(pickedGameId ?? 0, hostWorkspaceId),
    queryFn: () => customGameService.getById(pickedGameId as number, hostWorkspaceId),
    enabled: pickedGameId != null,
  });
  if (entityQuery.isError || pickedGameId == null) {
    return (
      <PageStateCard
        state="error"
        headingLevel={1}
        title={t("list.errorTitle")}
        error={entityQuery.error}
        actionLabel={t("retry")}
        onAction={() => void entityQuery.refetch()}
      />
    );
  }
  if (!entityQuery.data) {
    // Shaped like the page of the usual one-lobby mix: the head, then the people beside the lobby.
    return (
      <div role="status" className="@container/mix flex flex-col gap-4 md:pt-2">
        <span className="sr-only">{t("loading")}</span>
        <div aria-hidden className="flex items-center gap-4">
          <Skeleton className="size-11 rounded-xl md:size-15" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-8 w-72 max-w-full" />
            <Skeleton className="h-4 w-52 max-w-full" />
          </div>
        </div>
        <div aria-hidden className={TABLES_CLASS}>
          <Skeleton className="h-80 w-full rounded-xl" />
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      </div>
    );
  }
  return <PickupMixDetail key={entityQuery.data.id} initialGame={entityQuery.data} />;
}

/** Whether this lobby's own write is in flight: the lobby is the write's input, bare or by name. */
function runsOn(mutation: { isPending: boolean; variables?: unknown }, lobbyIndex: number): boolean {
  if (!mutation.isPending) return false;
  const input = mutation.variables;
  return input === lobbyIndex || (input as { lobbyIndex?: number } | undefined)?.lobbyIndex === lobbyIndex;
}

function PickupMixDetail({ initialGame }: Readonly<{ initialGame: CustomGame }>) {
  const tVoice = useTranslations("mixes.voice");
  const tSelf = useTranslations("mixes.self");
  const workspaceId = initialGame.workspace_id;
  const pickedGameId = initialGame.id;
  useEntityWorkspace(workspaceId, initialGame.discipline);
  const community = useWorkspaceStore((state) => state.workspaces.find((row) => row.id === workspaceId)) ?? null;
  const currentUserId = useAuthProfileStore((state) => state.user?.id ?? null);
  // The board is public (`config/auth.ts`), so the seat read is the one thing here that needs a session.
  const authStatus = useAuthProfileStore((state) => state.status);
  const isSignedIn = authStatus === "authenticated";
  const signIn = useSignIn();
  const { canAccessPermission, isSuperuser, isWorkspaceAdmin } = usePermissions();
  const router = useRouter();
  // The mix-hosting grant: a workspace member can run a pickup game without admin rights over teams.
  const canEdit = canAccessPermission("custom_game.create", workspaceId);
  // Workspace admin, the gate for hard-deleting a mix (`_hard_delete` in balancer-service's `rpc/custom.py`).
  const isAdminHere = isSuperuser || isWorkspaceAdmin(workspaceId);

  const [openPlayerId, setOpenPlayerId] = useState<number | null>(null);
  const [isPoolOpen, setIsPoolOpen] = useState(false);
  const [isAccessOpen, setIsAccessOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isRepeatOpen, setIsRepeatOpen] = useState(false);
  // Whether this viewer may write the mix, which decides the voice read below (see `canWrite`).
  const [voiceEnabled, setVoiceEnabled] = useState(false);

  const mix = usePickupMix(workspaceId, pickedGameId, { seatEnabled: isSignedIn, voiceEnabled, initialGame });
  const freshGame = mix.gameQuery.data ?? initialGame;
  const queryClient = useQueryClient();
  const descriptors = useGameDescriptors();
  const repeatMix = useMutation({
    mutationFn: ({ name, startsAt }: { name: string; startsAt: string | null }) =>
      customGameService.create(workspaceId, initialGame.discipline, name, pickedGameId, startsAt),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: customGameKeys.lists(workspaceId) });
      router.push(`/balancer/mix/${created.id}`);
    },
    // The dialog keeps the entries and says why.
    meta: { suppressErrorToast: true },
  });
  // The page as it is on screen: a change of who sits where flies people to their seats, anything else lands at once.
  const game = useSeatTransition(freshGame);
  // The owner game's roles, names, tints and grid; empty until its metadata loads, never another game's vocabulary.
  const { discipline } = game;
  const metadataQuery = useDisciplineMetadata(workspaceId, discipline);
  const workspaceGrid = useDivisionGrid(discipline);
  const owner = useMemo(
    () => buildMixOwner(metadataQuery.data, game.roster_shape, workspaceGrid),
    [metadataQuery.data, game.roster_shape, workspaceGrid],
  );
  // The mix's own game's maps: the roll pool and the picker. The chosen map is the lobby's own `next_map_id`.
  const mapsQuery = useCatalogEntities(discipline, "map");
  const maps = mapsQuery.data ?? [];
  const statsQuery = useQuery({
    queryKey: customGameKeys.stats(workspaceId, null, discipline),
    queryFn: ({ signal }) => customGameService.stats(workspaceId, null, discipline, { signal }),
    staleTime: 60_000,
    refetchInterval: useScoreboardPollMs(workspaceId),
  });
  const rows = game.players ?? [];
  const { lobbies, lobby_count: lobbyCount } = game;
  const rosterIds = rows.map((row) => row.workspace_member_id);
  const isHost = currentUserId != null && game.host_user_id === currentUserId;
  const canWrite = canWriteMix(game, currentUserId, isSuperuser);
  const onSetPoints = isHost ? (points: number) => mix.setPointsPerWin.mutateAsync(points) : null;
  const logUpload = useMixLogUpload(game);
  // State reset during render: the voice read is a writer's, and that is only knowable once the mix has loaded.
  if (voiceEnabled !== canWrite) {
    setVoiceEnabled(canWrite);
  }
  // The rotation hints speak about the next lobby a host can form: the first with no match on. Read off the fresh mix:
  // the hook drops a lobby the mix no longer has, and the held one would pick it again, forever.
  const nextLobby = freshGame.lobbies.find((lobby) => lobby.live_encounter_id == null)?.lobby_index ?? 0;
  if (mix.activeLobby !== nextLobby) {
    mix.setActiveLobby(nextLobby);
  }
  // Ranks are the host's book (`author_user_id = game.host_user_id`); a closed mix's host can still correct one.
  const canEditRanks = canEdit && isHost;
  const openRow = rows.find((row) => row.workspace_member_id === openPlayerId) ?? null;
  // The sheet's Save can fire both mutations at once, so its saving state watches both.
  const sheetSaving =
    openRow != null &&
    ((mix.patchPlayer.isPending &&
      mix.patchPlayer.variables?.workspaceMemberId === openRow.workspace_member_id) ||
      (mix.setAuthorRanks.isPending &&
        mix.setAuthorRanks.variables?.workspaceMemberId === openRow.workspace_member_id));
  const matches = mix.matchesQuery.data ?? [];
  const mySeat = mix.mySeatQuery.data;
  const myMemberId = mySeat?.seat?.workspace_member_id ?? null;
  const ingest = useMixIngest(game, isSignedIn && metadataQuery.data?.discipline.capabilities.ingest_status === true);
  // The lobby the viewer's seat names: its seats or, while it drafts, its draft pool (balancer-service
  // `current_lobbies`).
  const myLobby = lobbies.find((row) => row.lobby_index === mySeat?.seat?.current_lobby);
  useRoomAutoOpen(pickedGameId, myLobby, canWrite);
  const teamOf = (memberId: number | null) =>
    myLobbyTeam(game, memberId, slotCodeOrder(owner.ontology), (team) => tVoice("team", { n: team + 1 }));
  const myTeam = teamOf(myMemberId);
  // The seat's own crown needs a pointer to appear; from the sheet a finger gives it too, while teams can still change.
  const openTeam = canWrite ? teamOf(openPlayerId) : null;
  const canCrownOpen =
    openTeam != null &&
    lobbies.some((lobby) => lobby.lobby_index === openTeam.lobbyIndex && lobby.state === "ready") &&
    openTeam.members.some((member) => member.isMe && !member.isCaptain);

  // Who a lobby seats: at its table, or in its draft's pool.
  const seated = new Set([
    ...rows.filter((row) => row.current_lobby != null).map((row) => row.workspace_member_id),
    ...lobbies.flatMap(seatedUuids).map(Number),
  ]);
  const formed = lobbies.some((lobby) => (lobby.state ?? "idle") !== "idle");
  const byDraft = game.team_formation === "draft";
  // A host's Draft opens the lobby's room, where the captains pick.
  const draft = (lobbyIndex: number) =>
    mix.seedDraft.mutate(lobbyIndex, {
      onSuccess: () => navigateRoom("enter", lobbyIndex, () => router.push(mixRoomHref(pickedGameId, lobbyIndex))),
    });
  const balance = (lobbyIndex: number) => mix.balance.mutate({ scope: "lobby", lobbyIndex });
  const shared = {
    formed,
    atRisk: lobbies.some((lobby) => lobby.lineup_recorded === false),
    liveLetters: lobbies.filter((lobby) => lobby.live_encounter_id != null).map((lobby) => lobbyLetter(lobby.lobby_index)),
    drafting: lobbyCount < 2 && lobbies.some((lobby) => lobby.draft_session_id != null),
  };
  const forming: MixForming =
    lobbyCount > 1
      ? byDraft
        ? { ...shared, kind: "split", pending: mix.splitPool.isPending, onForm: () => mix.splitPool.mutate() }
        : {
            ...shared,
            kind: "shuffle",
            pending: mix.balance.isPending && mix.balance.variables?.scope === "all",
            onForm: () => mix.balance.mutate({ scope: "all" }),
          }
      : byDraft
        ? {
            ...shared,
            kind: "draft",
            pending: mix.seedDraft.isPending || mix.balance.isPending,
            onForm: () => draft(0),
            onBalance: () => balance(0),
          }
        : { ...shared, kind: "balance", pending: mix.balance.isPending, onForm: () => balance(0) };

  const togglePoolMember = (memberId: number) =>
    mix.setRoster.mutate(
      rosterIds.includes(memberId) ? rosterIds.filter((id) => id !== memberId) : [...rosterIds, memberId],
    );

  // Signing up is the header's button: at once for whoever the policy lets in, through the sign-in for a guest.
  const isGuest = authStatus === "anonymous" || authStatus === "error";
  const over = PICKUP_TERMINAL_STATUSES[game.status] === true;
  const join =
    mySeat?.policy.can_join === true && mySeat.seat == null
      ? { onJoin: () => mix.joinMix.mutate(), pending: mix.joinMix.isPending }
      : isGuest && game.self_signup !== "closed" && !over
        ? { onJoin: signIn, pending: false }
        : null;

  const currentMapId =
    lobbies.find((lobby) => lobby.state === "live" || lobby.state === "pregame")?.next_map_id ?? null;
  const picture = mixPicture(
    game.id,
    currentMapId,
    matches.find((match) => match.map_image_path)?.map_image_path ?? null,
    mapsQuery.data ?? (mapsQuery.isPending ? undefined : []),
  );
  const oneMap = soleMap(maps) != null;
  const oneLobby = lobbyCount === 1;

  const history =
    matches.length > 0 ? (
      <Card className={cn("px-4 pb-1.5 pt-3 max-sm:order-3", oneLobby && ONE_LOBBY.left)}>
        <MatchHistoryList
          standalone
          matches={matches}
          lobbyCount={lobbyCount}
          showMap={!oneMap}
          canWrite={canWrite}
          undoingMatchId={mix.undoMatch.isPending ? (mix.undoMatch.variables ?? null) : null}
          onUndoMatch={(matchId) => mix.undoMatch.mutate(matchId)}
          discipline={discipline}
          logUpload={logUpload}
        />
      </Card>
    ) : null;

  // A closed mix has nobody to bring in: with everybody in the last teams there is nothing to say about the rest.
  const everybodyPlayed = over && rows.every((row) => seated.has(row.workspace_member_id));
  const people = everybodyPlayed ? null : (
    <PickupLobbyPanel
      canWrite={canWrite}
      over={over}
      rows={rows}
      seated={seated}
      lobbyCount={lobbyCount}
      owner={owner}
      myMemberId={myMemberId}
      rotation={mix.rotationQuery.data ?? []}
      forming={forming}
      onPatchPlayer={(workspaceMemberId, patch) => mix.patchPlayer.mutate({ workspaceMemberId, patch })}
      onOpenPlayer={setOpenPlayerId}
      onTickAll={() => mix.tickAll.mutate()}
      tickingAll={mix.tickAll.isPending}
      onOpenPool={() => setIsPoolOpen(true)}
      onApplyRotationHints={() => mix.applyRotationHints.mutate()}
      applyingHints={mix.applyRotationHints.isPending}
      onClear={() => mix.setRoster.mutate([])}
      clearing={mix.setRoster.isPending}
      openSignup={
        game.settings.workspace_discord_channel_id != null
          ? {
              label: tSelf(game.self_signup === "closed" ? "discord.openAndPost" : "discord.post"),
              pending: mix.postSignup.isPending,
              onOpen: () => mix.postSignup.mutate(postModeOf(game.self_signup)),
            }
          : game.self_signup === "closed"
            ? {
                label: tSelf("openSignup"),
                pending: mix.setSelfService.isPending,
                onOpen: () => mix.setSelfService.mutate({ self_signup: "pool" }),
              }
            : undefined
      }
      className={cn(formed && "max-sm:order-2", oneLobby && ONE_LOBBY.left)}
    />
  );

  const tables = lobbies.map((lobby) => {
    const index = lobby.lobby_index;
    const busy: LobbyBusy = {
      balancing: runsOn(mix.balance, index),
      drafting: runsOn(mix.seedDraft, index),
      starting: runsOn(mix.startMatch, index),
      recording: runsOn(mix.recordOutcome, index),
      cancelling: runsOn(mix.cancelMatch, index),
      settingNextMap: runsOn(mix.setNextMap, index),
      posting: runsOn(mix.postToDiscord, index),
    };
    return (
      <PickupTeamsPanel
        key={index}
        canWrite={canWrite}
        game={game}
        lobby={lobby}
        owner={owner}
        myMemberId={myMemberId}
        busy={busy}
        onBalance={() => balance(index)}
        onDraft={() => draft(index)}
        onVariantIndexChange={(variantIndex) => mix.setVariantIndex.mutate({ lobbyIndex: index, variantIndex })}
        onRecordOutcome={(input) => mix.recordOutcome.mutate(input)}
        onSetPoints={onSetPoints}
        onStartMatch={(flipOpener) => mix.startMatch.mutate({ lobbyIndex: index, flipOpener })}
        onCancelMatch={() => mix.cancelMatch.mutate(index)}
        onMakeCaptain={(workspaceMemberId) => mix.setCaptain.mutate({ lobbyIndex: index, workspaceMemberId })}
        onOpenPlayer={setOpenPlayerId}
        mixMatches={matches}
        maps={maps}
        onNextMapChange={(mapId) => mix.setNextMap.mutate({ lobbyIndex: index, mapId })}
        onLobbyCodeChange={(lobbyCode) => mix.setLobbyCode.mutateAsync({ lobbyIndex: index, lobbyCode })}
        botLobby={botLobbyOptions(metadataQuery.data, game, canWrite, runsOn(mix.createBotLobby, index), (region) =>
          mix.createBotLobby.mutate({ lobbyIndex: index, region }),
        )}
        onRenameTeam={(teamIndex, name) => mix.setTeamNames.mutateAsync({ teamIndex, name })}
        onSwapSeats={(variantIndex, firstUuid, secondUuid) =>
          mix.swapSeats.mutateAsync({ lobbyIndex: index, variantIndex, firstUuid, secondUuid })
        }
        onPostToDiscord={(variantIndex) => mix.postToDiscord.mutate({ lobbyIndex: index, variantIndex })}
        voiceMenu={
          canWrite ? (
            <LobbyVoiceMenu
              game={game}
              lobby={lobby}
              options={mix.voiceOptionsQuery.data}
              running={mix.voiceMove.isPending || mix.voiceReturn.isPending}
              onMove={(lobbyIndex) => mix.voiceMove.mutate(lobbyIndex)}
              onReturn={(lobbyIndex) => mix.voiceReturn.mutate(lobbyIndex)}
              onConfigure={() => setIsSettingsOpen(true)}
            />
          ) : null
        }
        className={cn(
          formed && myTeam?.lobbyIndex === index && "max-sm:-order-1",
          oneLobby && (people || history ? ONE_LOBBY.right : ONE_LOBBY.alone),
        )}
      />
    );
  });

  return (
    <>
      <ObjectBackdrop src={picture} />
      <div data-mix-page className="@container/mix flex w-full min-w-0 flex-col gap-4 md:pt-2">
        <PickupMixHeader
          canWrite={canWrite}
          game={game}
          community={community}
          onRename={(name) => mix.renameMix.mutateAsync(name)}
          onOpenSettings={() => setIsSettingsOpen(true)}
          join={join}
          onDeleteMix={
            isAdminHere
              ? () => mix.hardDeleteMix.mutate(undefined, { onSuccess: () => router.push("/balancer/mix") })
              : undefined
          }
          deleting={mix.hardDeleteMix.isPending}
        />
        {game.evening ? (
          <EveningSummary
            evening={game.evening}
            discipline={discipline}
            // A query keeps the answer it had: after signing out it is still about the account that left.
            viewer={
              isSignedIn && mySeat?.seat
                ? { memberId: mySeat.seat.workspace_member_id, rankChange: mySeat.seat.evening_rank_change ?? null }
                : null
            }
            onRepeat={canEdit && community ? () => setIsRepeatOpen(true) : null}
            discord={
              isMixHost(game, currentUserId, isSuperuser) && game.settings.workspace_discord_channel_id != null
                ? {
                    post: summaryPostOf(game),
                    pending: mix.postSummary.isPending,
                    onPost: () => mix.postSummary.mutate(),
                  }
                : null
            }
          />
        ) : null}
        {/* Shown when the mix invites signups or this viewer is already in it; the board stays as public as it was. */}
        {mySeat != null && (mySeat.self_signup !== "closed" || mySeat.seat != null) ? (
          <PickupMySeatPanel
            state={mySeat}
            owner={owner}
            saving={
              mix.joinMix.isPending ||
              mix.leaveMix.isPending ||
              mix.updateMySeat.isPending ||
              mix.setMyAway.isPending
            }
            onLeave={() => mix.leaveMix.mutate()}
            onSave={(patch) => mix.updateMySeat.mutate(patch)}
            myTeam={myTeam}
            queuePosition={mix.myQueuePosition}
            onSetAway={(away) => mix.setMyAway.mutate(away)}
            roomHref={
              myLobby != null && playsInRoom(myLobby.state) ? mixRoomHref(pickedGameId, myLobby.lobby_index) : null
            }
            ingestClient={
              ingest.of(myMemberId) === "inactive" ? (metadataQuery.data?.discipline.ingest_client ?? null) : null
            }
          />
        ) : null}

        {oneLobby ? (
          <div className={ONE_LOBBY.grid}>
            {people}
            {tables}
            {history}
          </div>
        ) : (
          <>
            {people}
            <div className={TABLES_CLASS}>{tables}</div>
            {history}
          </>
        )}
      </div>

      <Dialog open={isRepeatOpen} onOpenChange={(open) => setIsRepeatOpen(open || repeatMix.isPending)}>
        {isRepeatOpen && community ? (
          <PickupCreateMixDialog
            repeat={game}
            games={[game]}
            workspaces={[community]}
            disciplines={[...descriptors.values()]}
            fixedDiscipline={discipline}
            scopedWorkspaceId={workspaceId}
            creating={repeatMix.isPending}
            onCreate={(name, _source, _workspace, _discipline, startsAt) => repeatMix.mutateAsync({ name, startsAt })}
            onClose={() => setIsRepeatOpen(false)}
          />
        ) : null}
      </Dialog>

      <PickupAddPlayersDialog
        open={isPoolOpen}
        onOpenChange={setIsPoolOpen}
        workspaceId={workspaceId}
        discipline={discipline}
        owner={owner}
        canEdit={canEdit}
        canEditRanks={canEditRanks}
        canWrite={canWrite}
        hostUserId={game.host_user_id}
        rows={rows}
        onTogglePlayer={togglePoolMember}
      />

      {canWrite ? (
        <>
          <PickupMixSettings
            open={isSettingsOpen}
            onOpenChange={setIsSettingsOpen}
            game={game}
            showsRoles={owner.showsRoles}
            onSetSelfService={(patch) => mix.setSelfService.mutate(patch)}
            savingSelfService={mix.setSelfService.isPending}
            onSetStart={(startsAt) => mix.setStart.mutate(startsAt)}
            savingStart={mix.setStart.isPending}
            onPostSignup={(selfSignup) => mix.postSignup.mutate(selfSignup)}
            postingSignup={mix.postSignup.isPending}
            onDeleteDiscordPost={(postId) => mix.deleteDiscordPost.mutate(postId)}
            deletingDiscordPost={mix.deleteDiscordPost.isPending}
            onSetBanPreset={(preset) => mix.setBanPreset.mutate({ hero_ban_preset: preset })}
            onSetFearless={(fearless) =>
              mix.setBanPreset.mutate({ hero_ban_preset: game.hero_ban_preset, hero_fearless: fearless })
            }
            onSetHeroClocks={(clocks) =>
              mix.setBanPreset.mutate({ hero_ban_preset: game.hero_ban_preset, ...clocks })
            }
            onSetHeroPickers={(pickers) =>
              mix.setBanPreset.mutate({ hero_ban_preset: game.hero_ban_preset, ...pickers })
            }
            savingBanPreset={mix.setBanPreset.isPending}
            onSetDraftSettings={(settings) => mix.setDraftSettings.mutate(settings)}
            savingDraftSettings={mix.setDraftSettings.isPending}
            onSetPoints={onSetPoints}
            onLobbyCountChange={(count) => mix.setLobbyCount.mutate(count)}
            settingLobbyCount={mix.setLobbyCount.isPending}
            voice={
              <PickupVoiceSettings
                game={game}
                games={mix.gamesQuery.data ?? []}
                options={mix.voiceOptionsQuery.data}
                optionsLoading={mix.voiceOptionsQuery.isLoading}
                saving={mix.setVoiceChannels.isPending}
                onSave={(patch) => mix.setVoiceChannels.mutate(patch)}
              />
            }
            onOpenAccess={() => {
              // One modal at a time: the access dialog takes the panel's place.
              setIsSettingsOpen(false);
              setIsAccessOpen(true);
            }}
            onCloseMix={() => mix.closeMix.mutate()}
            closingMix={mix.closeMix.isPending}
            onDeleteMix={
              isAdminHere
                ? () => mix.hardDeleteMix.mutate(undefined, { onSuccess: () => router.push("/balancer/mix") })
                : undefined
            }
            deleting={mix.hardDeleteMix.isPending}
          />
          <PickupAccessDialog
            open={isAccessOpen}
            onOpenChange={setIsAccessOpen}
            workspaceId={workspaceId}
            game={game}
            addingCoHost={mix.addCoHost.isPending}
            removingCoHostId={mix.removeCoHost.isPending ? (mix.removeCoHost.variables ?? null) : null}
            transferring={mix.transferHost.isPending}
            onAddCoHost={(userId) => mix.addCoHost.mutate(userId)}
            onRemoveCoHost={(userId) => mix.removeCoHost.mutate(userId)}
            onTransfer={(newHostUserId) => mix.transferHost.mutate(newHostUserId)}
          />
        </>
      ) : null}

      <PickupPlayerSheet
        row={openRow}
        discipline={discipline}
        owner={owner}
        lobbyCount={lobbyCount}
        mixStats={
          statsQuery.data?.members.find((member) => member.workspace_member_id === openRow?.workspace_member_id) ?? null
        }
        canEdit={canWrite}
        saving={sheetSaving}
        onOpenChange={(open) => {
          if (!open) setOpenPlayerId(null);
        }}
        onSave={(patch, rankChange) => {
          if (!openRow) return;
          mix.patchPlayer.mutate({ workspaceMemberId: openRow.workspace_member_id, patch });
          if (rankChange) {
            mix.setAuthorRanks.mutate({ workspaceMemberId: openRow.workspace_member_id, discipline, ...rankChange });
          }
        }}
        onRemove={() => {
          if (openRow) {
            togglePoolMember(openRow.workspace_member_id);
            setOpenPlayerId(null);
          }
        }}
        onMakeCaptain={
          canCrownOpen && openRow
            ? () => {
                mix.setCaptain.mutate({
                  lobbyIndex: openTeam.lobbyIndex,
                  workspaceMemberId: openRow.workspace_member_id,
                });
                setOpenPlayerId(null);
              }
            : undefined
        }
      />
    </>
  );
}
