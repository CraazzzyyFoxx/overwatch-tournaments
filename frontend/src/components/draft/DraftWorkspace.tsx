"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useDraftPlayerCardPrefetch,
  useDraftTeamFitQuery,
  useDraftTeamQueue,
  type DraftMutations
} from "@/hooks/useDraftData";
import { DRAFT_WIDE_QUERY } from "@/hooks/useDraftLayerPad";
import { useLocalStorageState } from "@/hooks/useLocalStorageState";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { usePlayerSubRoles } from "@/hooks/usePlayerSubRoles";
import { useSubRoleLabel } from "@/hooks/useSubRoleLabel";
import { useTurnAlert } from "@/hooks/useTurnAlert";
import { canConfirmPick, type DraftGating } from "@/lib/draft/logic";
import {
  actingTeamId,
  buildTeamViews,
  fitByPlayer,
  isOverrideAct,
  needRoles,
  poolRoleColumns,
  onClockTeamId,
  seatOf,
  type PickTarget,
  type QueueControls,
  type RoomSelection,
  type TeamFilter,
  type TeamSort
} from "@/lib/draft/room-model";
import {
  draftPoolView,
  DRAFT_MOBILE_VIEWS,
  withPlayedSubRoles,
  type DraftMobileView,
  type DraftViewParams
} from "@/lib/draft/workspace-model";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { cn } from "@/lib/utils";
import type { DraftBoard, DraftPickOptionsResponse, DraftPresenceState, DraftRole } from "@/types/draft.types";
import type { RealtimeConnectionState } from "@/types/realtime.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { slotCodeOrder, type LadderedOntology } from "@/lib/roster/ontology";

import { AdminActions } from "./AdminActions";
import type { DraftOwner } from "./DraftBoard";
import { DraftStage } from "./DraftStage";
import { DRAFT_PANEL_HEIGHT_CLASS } from "./DraftRoomSkeleton";
import { FinishedDraft } from "./FinishedDraft";
import { PickIsland } from "./PickIsland";
import { PickPill } from "./PickPill";
import { PlayerPool } from "./PlayerPool";
import { RoomBanner } from "./RoomBanner";
import { TeamsPanel } from "./TeamsPanel";

interface DraftWorkspaceProps {
  owner: DraftOwner;
  board: DraftBoard;
  gating: DraftGating;
  presence: DraftPresenceState;
  options: DraftPickOptionsResponse | null;
  optionsLoading: boolean;
  onRetryOptions: () => void;
  connectionState: RealtimeConnectionState;
  viewParams: DraftViewParams;
  onViewParamsChange: (patch: Partial<DraftViewParams>) => void;
  mutations: DraftMutations;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary and native ladder (`null` while it loads): names, glyphs, colours and order of every role. */
  ontology: LadderedOntology | null;
  onlineCaptainIds: ReadonlySet<number>;
}

/** Enter already activates these; the confirm shortcut must not fire on top. */
const INTERACTIVE =
  "a,button,input,textarea,select,summary,[role=button],[role=tab],[role=radio],[role=option],[role=checkbox],[contenteditable=true]";
/** Esc belongs to these first: a modal, popover or menu closes itself, not the card behind it. */
const OWNS_ESCAPE = "[role=dialog][data-state],[role=alertdialog],[role=listbox],[role=menu],#dock-stack";

const NO_FOLLOWED: number[] = [];

/**
 * ONE live draft room for every seat, and the owner of all the state its
 * panels share. Spectator, captain and admin read the same board with
 * different rights, so the same tree renders for all of them and `gating`
 * decides which affordances exist. An admin who is also a captain gets both.
 */
export function DraftWorkspace({
  owner,
  board: source,
  gating,
  presence,
  options,
  optionsLoading,
  onRetryOptions,
  connectionState,
  viewParams,
  onViewParamsChange,
  mutations,
  divisionGrid,
  ontology,
  onlineCaptainIds
}: Readonly<DraftWorkspaceProps>) {
  const t = useTranslations("draftRedesign");
  // The sub-roles players play are laid over the server's board here, once for every panel; the query cache and its
  // realtime patches keep the board as the server sent it.
  const userIds = useMemo(() => source.players.flatMap((player) => player.user_id ?? []), [source.players]);
  const played = usePlayerSubRoles(userIds, source.session.discipline);
  const players = useMemo(() => withPlayedSubRoles(source.players, played), [source.players, played]);
  const board = useMemo(() => (players === source.players ? source : { ...source, players }), [source, players]);
  const sessionId = board.session.id;
  const seat = seatOf(gating);
  useTurnAlert(gating.isMyPick, `● ${t("yourTurn")}`, String(board.current_pick?.id ?? ""));
  // One tree at a time: the pool is the heaviest list in the app, and mounting it
  // twice (desktop + tabs) doubled every re-render.
  const wide = useMediaQuery(DRAFT_WIDE_QUERY);
  const phone = useMediaQuery("(max-width: 639px)");

  const [pendingSelection, setSelection] = useState<RoomSelection | null>(null);
  const [profileId, setProfileId] = useState<number | null>(null);
  const [target, setTarget] = useState<PickTarget>("mine");
  const [teamFilter, setTeamFilter] = useState<TeamFilter>("all");
  const [teamSort, setTeamSort] = useState<TeamSort>("order");
  const [followedIds, setFollowedIds] = useLocalStorageState<number[]>(`aqt.draft.follow.${sessionId}`, NO_FOLLOWED);
  const followed = useMemo(() => new Set(followedIds), [followedIds]);

  const teamViews = useMemo(() => buildTeamViews(board), [board]);
  const actingId = actingTeamId(board, gating, target);
  const actingTeam = actingId == null ? null : (teamViews.get(actingId) ?? null);
  const overrideMode = isOverrideAct(board, gating, actingId);
  const clockId = onClockTeamId(board);
  const showTargets =
    seat === "captain_admin" && clockId != null && clockId !== gating.myTeamId && actingTeam != null;

  // Only a captain has a list. The server narrows it to available players, but
  // re-reads it only when this team's own turn moves (`draftDerivedScope`), so a
  // player another team took is narrowed out here, against the board: a save
  // that still carried him would be refused.
  const queueTeamId = gating.isCaptain ? gating.myTeamId : null;
  const { query: queueQuery, playerIds: storedQueueIds, setQueue } = useDraftTeamQueue(sessionId, queueTeamId);
  const queueIds = useMemo(() => {
    const available = new Set(board.players.filter((player) => player.status === "available").map((player) => player.id));
    const live = storedQueueIds.filter((id) => available.has(id));
    return live.length === storedQueueIds.length ? storedQueueIds : live;
  }, [storedQueueIds, board.players]);
  const mutateQueue = setQueue.mutate;
  const queueLoaded = queueQuery.data !== undefined;
  const queue = useMemo<QueueControls | null>(() => {
    // No controls over a list that has not loaded: the first save would replace
    // the stored one with a list of one.
    if (queueTeamId == null || !queueLoaded) return null;
    return {
      ids: queueIds,
      toggle: (playerId) =>
        mutateQueue(queueIds.includes(playerId) ? queueIds.filter((id) => id !== playerId) : [...queueIds, playerId]),
      move: (playerId, direction) => {
        const from = queueIds.indexOf(playerId);
        const to = from + direction;
        if (from < 0 || to < 0 || to >= queueIds.length) return;
        const next = [...queueIds];
        [next[from], next[to]] = [next[to], next[from]];
        mutateQueue(next);
      }
    };
  }, [queueTeamId, queueLoaded, queueIds, mutateQueue]);
  const autopickPreview = queueQuery.data?.autopick_preview ?? null;
  const autopickName = board.players.find((player) => player.id === autopickPreview?.player_id)?.display.name ?? null;

  const fitQuery = useDraftTeamFitQuery(sessionId, actingId, actingId != null);
  const fitScores = fitQuery.data?.scores;
  const fit = useMemo(
    () => (fitScores ? fitByPlayer(fitScores, viewParams.role) : null),
    [fitScores, viewParams.role]
  );
  const prefetchCard = useDraftPlayerCardPrefetch(board.session.discipline);

  // "My list" is a captain's; a shared link carrying `pool=shortlist` shows
  // everyone else the available players instead of an empty, tab-less list.
  const finished = board.session.status === "completed";
  const poolParams = useMemo<DraftViewParams>(() => {
    if (!gating.isCaptain && viewParams.pool === "shortlist") return { ...viewParams, pool: "available" };
    return viewParams;
  }, [gating.isCaptain, viewParams]);
  const slotLabel = useSlotLabel(ontology);
  const subRoleLabel = useSubRoleLabel();
  // The roles a seat can be asked for: every role the shape slots, plus the ones flex slots seat.
  const roleColumns = useMemo(
    () => poolRoleColumns(board.session.roster_shape, board.players, slotCodeOrder(ontology)),
    [board.session.roster_shape, board.players, ontology]
  );
  const pool = useMemo(
    () =>
      draftPoolView(
        board.players,
        poolParams,
        queueIds,
        actingTeam ? needRoles(actingTeam, roleColumns) : null,
        slotLabel,
        subRoleLabel
      ),
    [board.players, poolParams, queueIds, actingTeam, roleColumns, slotLabel, subRoleLabel]
  );

  // A captain may line a pick up BEFORE their turn; the board can take that
  // player away in the meantime. The stored pair is only LIVE while its player
  // is still available — derived here rather than cleared in an effect, which
  // would render one frame with the stale pick enabled. Read from the server's own board: its player stays the same
  // object from pick to pick, and the toast below must not repeat.
  const storedPlayer =
    pendingSelection == null ? null : (source.players.find((player) => player.id === pendingSelection.playerId) ?? null);
  const takenPlayer = storedPlayer != null && storedPlayer.status !== "available" ? storedPlayer : null;
  const selection = takenPlayer == null ? pendingSelection : null;
  const subjectId = profileId ?? selection?.playerId ?? null;
  const subject = subjectId == null ? null : (board.players.find((player) => player.id === subjectId) ?? null);

  const currentPick = board.current_pick;
  // Only claim a player is safe or blocked when the server's option list is
  // actually here. Without it every row would read as "no role keeps every
  // remaining roster feasible" — a verdict nobody computed.
  const safetyRequired = gating.isMyPick && options != null;
  const optionsUnavailable = gating.isMyPick && options == null && !optionsLoading;
  const canConfirm =
    gating.isMyPick &&
    currentPick != null &&
    actingId === gating.myTeamId &&
    canConfirmPick(connectionState, currentPick.version, options, selection);

  useEffect(() => {
    // Not when I am the one who just drafted them: that is a success, and it
    // already said so.
    if (takenPlayer && takenPlayer.drafted_by_team_id !== gating.myTeamId) {
      notify.info(t("selectionTaken", { player: takenPlayer.display.name }));
    }
  }, [takenPlayer, gating.myTeamId, t]);

  // Non-modal card, hundreds of Tab stops from its trigger: a user who opened
  // it gets the focus moved in, and gets it back where they left it on close.
  const cardRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const focusCard = useRef(false);
  const lastSubjectRef = useRef<number | null>(null);
  const rememberTrigger = () => {
    const active = document.activeElement;
    triggerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    focusCard.current = true;
  };

  const clearAll = () => {
    setSelection(null);
    setProfileId(null);
  };
  // A card showing someone other than the selection closes first (back to the
  // selection's card); the next dismissal drops the selection too.
  const dismiss = () => {
    if (profileId != null && profileId !== selection?.playerId) setProfileId(null);
    else clearAll();
  };
  const openProfile = (playerId: number) => {
    rememberTrigger();
    setProfileId(playerId);
  };
  const onSelect = (playerId: number, role: DraftRole) => {
    if (selection?.playerId === playerId && selection.role === role) {
      clearAll();
      return;
    }
    rememberTrigger();
    setSelection({ playerId, role });
    setProfileId(playerId);
  };
  const onSelectRole = (role: DraftRole) => {
    if (!subject) return;
    setSelection(
      selection?.playerId === subject.id && selection.role === role ? null : { playerId: subject.id, role }
    );
  };

  useEffect(() => {
    if (subjectId != null) {
      lastSubjectRef.current = subjectId;
      // Only a user's own action pulls the focus across the room; a card that
      // opened because the board moved leaves the caret where it was.
      if (!focusCard.current) return;
      focusCard.current = false;
      cardRef.current?.focus();
      return;
    }
    focusCard.current = false;
    const saved = triggerRef.current;
    triggerRef.current = null;
    // Restore only what the closing card dropped: if the focus already moved
    // on (a click elsewhere), leave it alone.
    const active = document.activeElement;
    if (active != null && active !== document.body) return;
    const fallback =
      lastSubjectRef.current == null
        ? null
        : document.querySelector<HTMLElement>(`[data-player-name="${lastSubjectRef.current}"]`);
    // No scroll: the card only floated over the list, so the row is where the
    // user left it. Scrolling here would read the page's scroll padding while it
    // still reserves the card's height (the layer observer shrinks it a frame
    // later) and jump a row that sat under the card to the top of the list.
    (saved?.isConnected ? saved : fallback)?.focus({ preventScroll: true });
  }, [subjectId]);

  // On a wide screen the finished room holds the card in another place: the move drops the focus it had.
  const finishedBefore = useRef(finished);
  useEffect(() => {
    if (finishedBefore.current === finished) return;
    finishedBefore.current = finished;
    if (subjectId != null && document.activeElement === document.body) cardRef.current?.focus({ preventScroll: true });
  }, [finished, subjectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const el = event.target instanceof Element ? event.target : null;
      if (event.key === "Escape") {
        if (subjectId == null || el?.closest(OWNS_ESCAPE)) return;
        dismiss();
        return;
      }
      if (event.key !== "Enter" || !canConfirm || el?.closest(INTERACTIVE)) return;
      // The island's confirm button owns the pick, its toasts and its live
      // region; the shortcut only presses it.
      const confirm = document.querySelector<HTMLButtonElement>("[data-draft-confirm]:not(:disabled)");
      if (!confirm) return;
      event.preventDefault();
      confirm.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // The panels fill the viewport under the header, whatever the header holds
  // right now (admin strip, open journal, banner). Written as a CSS variable
  // so a header resize never re-renders the room.
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const header = headerRef.current;
    if (!root || !header) return;
    const sync = () => {
      // From the page's top: the app's own bar stands above the stage.
      const top = header.getBoundingClientRect().top + window.scrollY;
      root.style.setProperty("--draft-header-h", `${top + header.offsetHeight}px`);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  // Below `xl` the panel switch is sticky; the pool's own sticky column header
  // sits under it and reads its height from here. At `xl` there is no bar.
  const tabsBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const bar = tabsBarRef.current;
    if (!bar) {
      root.style.setProperty("--draft-tabs-h", "0px");
      return;
    }
    // The bar itself stands under the app's top bar.
    const sync = () => root.style.setProperty("--draft-tabs-h", `calc(var(--aqt-header-h) + ${bar.offsetHeight}px)`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(bar);
    return () => observer.disconnect();
    // A finished draft has no such bar, and a rollback brings it back.
  }, [wide, finished]);

  // The pool reserves the floating layer's height so its last rows stay reachable,
  // and every scroller (the page below xl, the panels at xl) treats it as scroll
  // padding: a row focused by Tab scrolls clear of the card, not under it.
  // A panel ends the body's `pb-5` (20px) above the viewport, so the card covers
  // that much less of it than of the page. The Teams lists measure their own
  // share at xl (`useDraftLayerPad`).
  const layerRef = useRef<HTMLDivElement>(null);
  const [floating, setFloating] = useState(96);
  // At xl the lists end above the chat's button in the corner.
  const bottomInset = wide ? 56 : floating;
  useEffect(() => {
    const layer = layerRef.current;
    const root = rootRef.current;
    if (!layer || !root) return;
    const html = document.documentElement;
    const observer = new ResizeObserver(() => {
      const inset = Math.ceil(layer.offsetHeight) + 16;
      setFloating(inset);
      root.style.setProperty("--draft-layer-h", `${Math.max(0, inset - 20)}px`);
      html.style.scrollPaddingBottom = `${inset}px`;
      // Toasts stand above the card (`--admin-toast-lift`).
      html.style.setProperty("--draft-card-h", `${inset}px`);
    });
    observer.observe(layer);
    return () => {
      observer.disconnect();
      html.style.scrollPaddingBottom = "";
      html.style.removeProperty("--draft-card-h");
      root.style.removeProperty("--draft-layer-h");
    };
  }, [wide]);

  // The foot repeats whose turn it is only once the stage that says so is off the screen.
  const [stageGone, setStageGone] = useState(false);
  useEffect(() => {
    const header = headerRef.current;
    if (!header || wide) return;
    const observer = new IntersectionObserver(([entry]) => setStageGone(!entry.isIntersecting), { rootMargin: "-56px 0px 0px" });
    observer.observe(header);
    return () => observer.disconnect();
  }, [wide]);
  const pillShown = !wide && stageGone && subject == null && actingTeam != null && currentPick != null;

  // Beside the pool the card's own action row reaches the corner the chat's button stands in: the button steps above it.
  const actionInCorner = wide && subject?.status === "available" && actingTeam != null;
  // On a phone the turn's bar is as wide as the screen, that corner included.
  const dockLift = actionInCorner ? "76px" : pillShown && phone ? "58px" : null;
  useEffect(() => {
    if (dockLift == null) return;
    const root = document.documentElement;
    root.style.setProperty("--dock-lift", dockLift);
    return () => {
      root.style.removeProperty("--dock-lift");
    };
  }, [dockLift]);

  const toggleFollow = (teamId: number) =>
    setFollowedIds((current) =>
      current.includes(teamId) ? current.filter((id) => id !== teamId) : [...current, teamId]
    );

  const renderPool = (headingId: string) => (
    <PlayerPool
      board={board}
      pool={pool}
      viewParams={poolParams}
      onViewParamsChange={onViewParamsChange}
      teamViews={teamViews}
      actingTeam={actingTeam}
      actingIsMine={actingTeam != null && actingTeam.team.id === gating.myTeamId}
      selection={selection}
      profileId={profileId}
      onSelect={onSelect}
      onOpenProfile={openProfile}
      onPrefetchCard={prefetchCard}
      queue={queue}
      fit={fit}
      options={options}
      safetyRequired={safetyRequired}
      divisionGrid={divisionGrid}
      ontology={ontology}
      headingId={headingId}
      bottomInset={bottomInset}
    />
  );
  const renderTeams = (headingId: string) => (
    <TeamsPanel
      board={board}
      teamViews={teamViews}
      tab={viewParams.teams}
      onTabChange={(teams) => onViewParamsChange({ teams })}
      filter={teamFilter}
      onFilterChange={setTeamFilter}
      sort={teamSort}
      onSortChange={setTeamSort}
      followed={followed}
      onToggleFollow={toggleFollow}
      myTeamId={gating.myTeamId}
      onlineCaptainIds={onlineCaptainIds}
      onOpenProfile={openProfile}
      onSlotFilter={gating.isCaptain ? (role) => onViewParamsChange({ role, view: "pool" }) : undefined}
      divisionGrid={divisionGrid}
      ontology={ontology}
      headingId={headingId}
    />
  );

  const card = (
    /* Always mounted: with `player = null` it keeps only its live region, so a
       pick's announcement outlives the card closing. */
    <PickIsland
      board={board}
      docked={wide}
      cardRef={cardRef}
      gating={gating}
      player={subject}
      selection={selection}
      onSelectRole={onSelectRole}
      onClose={dismiss}
      actingTeam={actingTeam}
      fitScore={subject ? fit?.get(subject.id)?.score : undefined}
      overrideMode={overrideMode}
      showTargets={showTargets}
      target={target}
      onTargetChange={setTarget}
      canConfirm={canConfirm}
      connectionState={connectionState}
      mutations={mutations}
      // Beside the pool the stage above says whom the autopick would take.
      autopickPreview={wide ? null : autopickPreview}
      queue={queue}
      divisionGrid={divisionGrid}
      ontology={ontology}
      onPicked={clearAll}
    />
  );

  return (
    <div ref={rootRef} className="grid grid-cols-[minmax(0,1fr)] gap-3.5 tabular-nums">
      <header ref={headerRef} className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <DraftStage
          owner={owner}
          board={board}
          gating={gating}
          presence={presence}
          connectionState={connectionState}
          teamViews={teamViews}
          followed={followed}
          onlineCaptainIds={onlineCaptainIds}
          autopickPreview={autopickPreview}
          divisionGrid={divisionGrid}
          ontology={ontology}
          actions={
            gating.isAdmin ? (
              <AdminActions
                board={board}
                mutations={mutations}
                ontology={ontology}
                divisionGrid={divisionGrid}
                onOpenProfile={openProfile}
              />
            ) : null
          }
        />
        <RoomBanner board={board} gating={gating} />
        {optionsLoading && gating.isMyPick && (
          // Heard, not shown: a line that comes and goes with every read moved the board under the captain's hand.
          <output className="sr-only">{t("checkingSafeOptions")}</output>
        )}
        {optionsUnavailable && (
          <output className="flex flex-wrap items-center gap-2 text-caption text-[color:var(--aqt-fg-muted)]">
            {t("safeOptionsUnavailable")}
            <Button
              type="button"
              variant="link"
              size="inline"
              onClick={onRetryOptions}
              className="min-h-11 text-[color:var(--aqt-teal)] underline"
            >
              {t("retry")}
            </Button>
          </output>
        )}
      </header>

      {finished ? (
        // Room under the last row for whatever floats over the page's foot: the chat's button, the card on a phone.
        <div className="relative" style={{ paddingBottom: bottomInset }}>
          <FinishedDraft
            board={board}
            teamViews={teamViews}
            wide={wide}
            viewParams={viewParams}
            onViewParamsChange={onViewParamsChange}
            followed={followed}
            onToggleFollow={toggleFollow}
            myTeamId={gating.myTeamId}
            profileId={profileId}
            onOpenProfile={openProfile}
            divisionGrid={divisionGrid}
            ontology={ontology}
          />
          {wide ? (
            // Over the table's end, not beside it: five players a team leave no room to give away. It follows the page,
            // and ends above the chat's button.
            <div className="pointer-events-none absolute inset-y-0 end-0 z-20 w-[452px]">
              <div
                className={cn(
                  "pointer-events-auto sticky top-[calc(var(--aqt-header-h)+12px)] flex max-h-[max(440px,calc(100svh_-_var(--draft-header-h,280px)_-_74px))] flex-col rounded-xl",
                  subject && "shadow-[-24px_0_60px_10px_rgb(0_0_0/0.5)]"
                )}
              >
                {card}
              </div>
            </div>
          ) : null}
        </div>
      ) : wide ? (
        // The players take the wider half: they are what a captain decides on.
        // The player card stands in for the teams, which stay mounted under it and keep their place.
        <div className="flex items-start gap-3.5 pb-5">
          <div className={cn("min-w-0 grow-[1.1] basis-0", DRAFT_PANEL_HEIGHT_CLASS)}>
            {renderPool("player-pool-heading")}
          </div>
          <div className={cn("min-w-0 grow basis-0", DRAFT_PANEL_HEIGHT_CLASS)}>
            <div className={cn("h-full", subject && "hidden")}>{renderTeams("teams-panel-heading")}</div>
            {card}
          </div>
        </div>
      ) : (
        // Radix Tabs, not hand-rolled roles: it wires aria-controls, roving tabindex and arrow-key traversal that a
        // plain button row lacks.
        <Tabs value={viewParams.view} onValueChange={(view) => onViewParamsChange({ view: view as DraftMobileView })}>
          {/* The switch between the two panels stays reachable: 80 rows down
              the pool, going back to Teams is a tap, not a scroll. */}
          <div
            ref={tabsBarRef}
            data-pinned=""
            className="sticky top-[var(--aqt-header-h)] z-20 -mx-4 bg-[color:var(--aqt-bg)] px-4 pb-2 md:-mx-6 md:px-6"
          >
            <TabsList aria-label={t("mobileViews")}>
              {DRAFT_MOBILE_VIEWS.map((view) => (
                <TabsTrigger key={view} value={view} className="min-h-11 flex-1 justify-center">
                  {t(`shell.tabs.${view}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value="pool" className="mt-1.5">
            {renderPool("player-pool-heading")}
          </TabsContent>
          <TabsContent value="teams" className="mt-1.5">
            {renderTeams("teams-panel-heading")}
          </TabsContent>
        </Tabs>
      )}
      {/* Over the page's foot, above everything but modals; below `sm` a full-width sheet. In <body>: the shell
          isolates the page, and the chat's button there would stand over the card's own action. */}
      {wide ? null : createPortal(
        <div className="pointer-events-none fixed bottom-0 end-0 start-[var(--aqt-page-start)] z-[60] flex justify-center sm:px-4 sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div ref={layerRef} data-draft-layer className="pointer-events-auto w-full sm:w-[min(780px,100%)]">
            {card}
            {pillShown && (
              <div className="pointer-events-none">
                <PickPill
                  board={board}
                  gating={gating}
                  actingTeam={actingTeam}
                  overrideMode={overrideMode}
                  autopickName={gating.isMyPick ? autopickName : null}
                />
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
