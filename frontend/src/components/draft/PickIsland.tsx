"use client";

import { useState, type RefObject } from "react";
import { Crown, Heart, WifiOff, X } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDraftPlayerCardQuery, type DraftMutations } from "@/hooks/useDraftData";
import { usePickCountdown } from "@/hooks/usePickCountdown";
import { describeApiError } from "@/lib/api/error";
import type { DraftGating } from "@/lib/draft/logic";
import {
  turnsUntil,
  type PickTarget,
  type QueueControls,
  type RoomSelection,
  type TeamView
} from "@/lib/draft/room-model";
import { playerRoles, rosterRoleForPlayer } from "@/lib/draft/workspace-model";
import { notify } from "@/lib/notify";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { showsRoles, type LadderedOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { DraftAutopickPreview, DraftBoard, DraftPlayer, DraftRole } from "@/types/draft.types";
import type { RealtimeConnectionState } from "@/types/realtime.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { formatSubRoleLabel, getPlayerSlug } from "@/lib/player";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

import { CareerStats, CareerTables } from "./island/PlayerCareer";
import { RegistrationSection } from "./island/RegistrationSection";
import { RoleTiles } from "./island/RoleTiles";
import { actionBorder, clockColor, isMyTurnFor } from "./PickPill";

interface PickIslandProps {
  board: DraftBoard;
  /** The card element: the room focuses it when a user opens the card. */
  cardRef: RefObject<HTMLDivElement | null>;
  gating: DraftGating;
  /** Card subject; null → the island is closed and PickPill renders instead (when the seat can act). */
  player: DraftPlayer | null;
  selection: RoomSelection | null;
  onSelectRole: (role: DraftRole) => void;
  onClose: () => void;
  actingTeam: TeamView | null;
  overrideMode: boolean;
  /** captain_admin while another team is on the clock. */
  showTargets: boolean;
  target: PickTarget;
  onTargetChange: (target: PickTarget) => void;
  canConfirm: boolean;
  connectionState: RealtimeConnectionState;
  mutations: DraftMutations;
  autopickPreview: DraftAutopickPreview | null;
  queue: QueueControls | null;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary and native ladder: names and glyphs of every role on the card, crests on its answers. */
  ontology: LadderedOntology | null;
  /** After a successful pick/override: clear selection and card. */
  onPicked: () => void;
}

const VIEW_PANEL =
  "mt-0 ring-offset-0 focus-visible:ring-inset focus-visible:ring-[color:var(--aqt-teal)] focus-visible:ring-offset-0";

type CardView = "info" | "stats";

/**
 * The floating player card and, for a seat that can act on this player, the
 * pick action. Stays mounted with `player = null` so the result announcement
 * outlives the card closing on a successful pick.
 */
export function PickIsland(props: Readonly<PickIslandProps>) {
  const { board, cardRef, gating, player, selection, onSelectRole, onClose, actingTeam, overrideMode } = props;
  const { showTargets, target, onTargetChange, queue, divisionGrid, ontology } = props;
  const t = useTranslations("draftRedesign");
  const [announcement, setAnnouncement] = useState("");
  const cardQuery = useDraftPlayerCardQuery(player?.user_id ?? null, board.session.discipline);
  // Held here, not per player: the island outlives every card, so a captain
  // comparing players keeps the view they chose.
  const [view, setView] = useState<CardView>("info");
  const slotLabel = useSlotLabel(ontology);

  const liveRegion = (
    <p className="sr-only" aria-live="polite">
      {announcement}
    </p>
  );
  if (!player) return liveRegion;

  const available = player.status === "available";
  const profileSlug = player.display.canonical ? getPlayerSlug(player.display.canonical) : null;
  const myTurn = isMyTurnFor(gating, actingTeam);
  const hasAccount = player.user_id != null;
  const cardPending = hasAccount && cardQuery.isPending;

  const draftedTeam = board.teams.find((team) => team.id === player.drafted_by_team_id) ?? null;
  const draftedRole = draftedTeam && !player.is_captain ? rosterRoleForPlayer(player, board.picks) : null;
  const statusText = available
    ? t("island.status.available")
    : player.status === "removed" || !draftedTeam
      ? t("profile.removed")
      : player.is_captain
        ? t("island.status.captain", { team: draftedTeam.name })
        : t("island.status.picked", { team: draftedTeam.name });

  // The header marks roles with their icons; the words stay in the hover title
  // and in each icon's accessible name.
  const priority = playerRoles(player).map((role) => ({
    role,
    subRole: formatSubRoleLabel(player.role_sub_roles?.[role])
  }));
  const priorityLine = priority
    .map(({ role, subRole }, index) =>
      subRole
        ? t("island.rolePriorityItemSub", { n: index + 1, role: slotLabel(role), subRole })
        : t("island.rolePriorityItem", { n: index + 1, role: slotLabel(role) })
    )
    .join(" · ");
  const tiles = (
    <RoleTiles
      player={player}
      selection={selection}
      onSelectRole={onSelectRole}
      actingTeam={actingTeam}
      card={cardQuery.data ?? null}
      cardPending={cardPending}
      isAdmin={gating.isAdmin}
      divisionGrid={divisionGrid}
      ontology={ontology}
    />
  );

  const myTeamName = board.teams.find((team) => team.id === gating.myTeamId)?.name ?? t("myTeam");
  const clockTeamName =
    board.teams.find((team) => team.id === board.current_pick?.draft_team_id)?.name ?? "—";
  const queued = queue?.ids.includes(player.id) ?? false;

  return (
    <>
      {liveRegion}
      <div
        ref={cardRef}
        role="dialog"
        tabIndex={-1}
        aria-labelledby="pick-island-title"
        className="flex max-h-[85svh] w-full flex-col overflow-hidden rounded-t-2xl border bg-[color:var(--aqt-card-2)] shadow-[0_18px_50px_rgb(0_0_0/0.45)] sm:max-h-[calc(100svh-40px)] sm:rounded-2xl"
        style={{ borderColor: actionBorder(board, myTurn, overrideMode) }}
      >
        <div className="flex flex-wrap items-center gap-3 px-3.5 pb-2.5 pt-3">
          <RankCrest rank={player.effective_rank} grid={divisionGrid} size={52} />
          <div className="min-w-0 flex-1">
            <p
              className="flex min-w-0 items-center gap-1.5 text-label font-semibold"
              style={{ color: available ? "var(--aqt-teal)" : "var(--aqt-fg-muted)" }}
            >
              <span className="truncate">{statusText}</span>
              {draftedRole && showsRoles(ontology) && (
                <>
                  <span aria-hidden>·</span>
                  <PlayerRoleIcon role={draftedRole} ontology={ontology} size={14} />
                </>
              )}
            </p>
            <div className="mt-0.5 flex min-w-0 items-center gap-2">
              <h2 id="pick-island-title" className="min-w-0 truncate font-onest text-title font-semibold">
                {profileSlug ? (
                  <Link
                    href={`/users/${profileSlug}`}
                    className="rounded hover:text-[color:var(--aqt-teal)] hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[color:var(--aqt-teal)]"
                  >
                    <PersonLabel display={player.display} tag="hidden" />
                  </Link>
                ) : (
                  <PersonLabel display={player.display} tag="hidden" />
                )}
              </h2>
              {player.is_captain && (
                <Crown
                  className="h-[18px] w-[18px] shrink-0 text-[color:var(--aqt-warm)]"
                  role="img"
                  aria-label={t("captain")}
                />
              )}
              {player.is_flex && (
                <span className="shrink-0 rounded border border-[color:var(--aqt-border-2)] px-1.5 text-label font-medium text-[color:var(--aqt-fg-muted)]">
                  {t("flex")}
                </span>
              )}
              {player.primary_role == null && (
                <span className="shrink-0 rounded border border-[color:var(--aqt-border-2)] px-1.5 text-label font-medium text-[color:var(--aqt-fg-muted)]">
                  {t("noRole")}
                </span>
              )}
            </div>
            {priority.length > 0 && showsRoles(ontology) && (
              <p
                className="mt-0.5 flex min-w-0 items-center gap-1.5 text-body text-[color:var(--aqt-fg-muted)]"
                title={priorityLine}
              >
                <span className="shrink-0">{t("island.rolePriority")}</span>
                {priority.map(({ role, subRole }, index) => (
                  <span key={role} className="flex min-w-0 items-center gap-1">
                    {index > 0 && (
                      <span aria-hidden className="me-0.5 text-[color:var(--aqt-fg-faint)]">
                        ·
                      </span>
                    )}
                    <span className="tabular-nums">{index + 1}.</span>
                    <PlayerRoleIcon role={role} ontology={ontology} size={16} />
                    {subRole && <span className="truncate">{subRole}</span>}
                  </span>
                ))}
              </p>
            )}
          </div>
          {showTargets && (
            <ToggleGroup
              variant="pill"
              value={target}
              onValueChange={(value) => onTargetChange(value as PickTarget)}
              aria-label={t("island.targets.label")}
              className="order-last w-full sm:order-none sm:w-auto"
            >
              <ToggleGroupItem value="mine">{t("island.targets.mine", { team: myTeamName })}</ToggleGroupItem>
              <ToggleGroupItem value="clock">{t("island.targets.clock", { team: clockTeamName })}</ToggleGroupItem>
            </ToggleGroup>
          )}
          {queue && available && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-pressed={queued}
              aria-label={queued ? t("island.queue.remove") : t("island.queue.add")}
              title={queued ? t("island.queue.remove") : t("island.queue.add")}
              onClick={() => queue.toggle(player.id)}
              className="shrink-0"
              style={{ color: queued ? "var(--aqt-teal)" : "var(--aqt-fg-muted)" }}
            >
              <Heart fill={queued ? "currentColor" : "none"} aria-hidden />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t("island.close")}
            className="shrink-0 text-[color:var(--aqt-fg-muted)]"
          >
            <X aria-hidden />
          </Button>
        </div>

        <Tabs
          value={view}
          onValueChange={(value) => setView(value as CardView)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="px-3.5">
            <TabsList aria-label={t("island.view.label")}>
              <TabsTrigger
                value="info"
                badge={(player.custom_fields?.length ?? 0) + (player.notes?.trim() ? 1 : 0)}
                className="max-sm:h-11"
              >
                {t("island.view.info")}
              </TabsTrigger>
              <TabsTrigger value="stats" className="max-sm:h-11">
                {t("island.view.stats")}
              </TabsTrigger>
            </TabsList>
          </div>
          {/* Pinned above the scroll: the switch never scrolls away. Both views
              open on the role tiles, the pick surface. */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <TabsContent value="info" className={VIEW_PANEL}>
              {tiles}
              <div className="border-t border-[color:var(--aqt-border)]">
                <RegistrationSection player={player} ontology={ontology} />
              </div>
            </TabsContent>
            <TabsContent value="stats" className={VIEW_PANEL}>
              {tiles}
              <div className="border-t border-[color:var(--aqt-border)]">
                {hasAccount ? (
                  <>
                    <CareerStats query={cardQuery} />
                    <CareerTables card={cardQuery.data} pending={cardPending} divisionGrid={divisionGrid} ontology={ontology} />
                  </>
                ) : (
                  <p className="px-3.5 py-3 text-body text-[color:var(--aqt-fg-muted)]">{t("island.noAccount")}</p>
                )}
              </div>
            </TabsContent>
          </div>
        </Tabs>

        {actingTeam != null && available && (
          <IslandFooter
            {...props}
            player={player}
            actingTeam={actingTeam}
            myTurn={myTurn}
            onAnnounce={setAnnouncement}
          />
        )}
      </div>
    </>
  );
}

interface IslandFooterProps extends PickIslandProps {
  player: DraftPlayer;
  actingTeam: TeamView;
  myTurn: boolean;
  onAnnounce: (message: string) => void;
}

function IslandFooter({
  board,
  gating,
  player,
  selection,
  actingTeam,
  overrideMode,
  canConfirm,
  connectionState,
  mutations,
  autopickPreview,
  queue,
  onPicked,
  myTurn,
  onAnnounce,
  ontology
}: Readonly<IslandFooterProps>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  const [note, setNote] = useState("");
  const current = board.current_pick;
  const countdown = usePickCountdown(current, board.session.status === "paused");
  const isConnected = connectionState === "connected";
  const displayName = player.display.name;
  // The action is about the card's player: a selection of somebody else is not confirmable from here.
  const chosen = selection?.playerId === player.id ? selection : null;
  // A one-role game's pick names the player only (its role message would read "flex" for `agent`).
  const withRole = board.session.roster_shape.has_role_slots && showsRoles(ontology);
  const dimension = board.session.roster_shape.dimension;
  const pickPending = mutations.makePick.isPending;
  const overridePending = mutations.override.isPending;

  const actionLabel = (kind: "pick" | "override") =>
    !chosen
      ? t(`island.action.${kind}Empty`)
      : withRole
        ? t(`island.action.${kind}Role`, { player: displayName, role: chosen.role, label: slotLabel(chosen.role) })
        : t(`island.action.${kind}Player`, { player: displayName });

  const announceError = (error: unknown) => {
    // Both: the toast is what a sighted captain notices, the live region is what a screen reader gets.
    const described = describeApiError(error);
    onAnnounce([described.title, described.description].filter(Boolean).join(". "));
    notify.apiError(error);
  };

  const confirm = () => {
    if (!canConfirm || pickPending || !current || !chosen) return;
    mutations.makePick.mutate(
      { pickId: current.id, playerId: player.id, version: current.version, role: chosen.role, dimension },
      {
        onSuccess: () => {
          const message = t("pickSuccess", { player: displayName });
          onAnnounce(message);
          notify.success(message);
          onPicked();
        },
        onError: announceError
      }
    );
  };

  const applyOverride = () => {
    const reason = note.trim();
    if (!current || !chosen || reason.length === 0 || overridePending) return;
    mutations.override.mutate(
      { pickId: current.id, playerId: player.id, version: current.version, role: chosen.role, dimension, note: reason },
      {
        onSuccess: () => {
          const message = t("overrideSuccess", { player: displayName });
          onAnnounce(message);
          notify.success(message);
          setNote("");
          onPicked();
        },
        onError: announceError
      }
    );
  };

  let hint: string | null = null;
  if (!overrideMode && gating.myTeamId != null) {
    const previewName = autopickPreview
      ? (board.players.find((entry) => entry.id === autopickPreview.player_id)?.display.name ?? null)
      : null;
    if (current != null && turnsUntil(board, gating.myTeamId) == null) hint = t("island.hint.noPicksLeft");
    else if (myTurn && chosen)
      hint = previewName ? t("island.hint.confirmAutopick", { player: previewName }) : t("island.hint.confirm");
    else if (myTurn)
      hint = previewName
        ? autopickPreview?.source === "queue"
          ? t("island.hint.autopickQueue", { player: previewName })
          : t("island.hint.autopickFit", { player: previewName })
        : t("island.hint.chooseRole");
    else hint = queue && queue.ids.length > 0 ? t("island.hint.prepareQueue") : t("island.hint.prepare");
  }
  const captainTag = actingTeam.roster.find((entry) => entry.is_captain)?.display.name ?? actingTeam.team.name;

  return (
    <div className="border-t border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-3.5 pb-3 pt-2.5">
      {overrideMode && (
        <p className="mb-2 text-label text-[color:var(--aqt-amber)]">{t("island.hint.override", { captain: captainTag })}</p>
      )}
      <div className="flex flex-wrap items-center gap-3.5 sm:flex-nowrap">
        <span
          className="min-w-12 font-onest text-ui font-bold tabular-nums"
          style={{ color: clockColor(board, countdown.overtime) }}
        >
          {countdown.text ?? "—"}
        </span>

        {overrideMode && board.session.allow_admin_override && (
          // The reason is the audit trail for taking a pick from a captain: required.
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t("island.overrideNotePlaceholder")}
            aria-label={t("island.overrideNoteLabel")}
            required
            size="lg"
            className="min-w-0 flex-1"
          />
        )}

        {/* Only the seat whose confirm the connection blocks hears about it:
            a spectator's pick is nobody's to make. */}
        {!isConnected && !overrideMode && myTurn ? (
          <p className="flex min-w-0 flex-1 items-center gap-2 text-caption text-[color:var(--aqt-warm)]">
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
            <span className="line-clamp-2">{t("waitingFreshData")}</span>
          </p>
        ) : overrideMode && !board.session.allow_admin_override ? (
          <p className="min-w-0 flex-1 text-caption text-[color:var(--aqt-fg-muted)]">{t("overrideDisabled")}</p>
        ) : hint ? (
          <p className="line-clamp-2 min-w-0 flex-1 text-caption leading-snug text-[color:var(--aqt-fg-muted)]" title={hint}>
            {hint}
          </p>
        ) : null}

        {overrideMode ? (
          board.session.allow_admin_override && (
            <Button
              variant="outline"
              className="min-h-11 w-full shrink-0 sm:w-auto"
              disabled={!chosen || note.trim().length === 0 || overridePending}
              onClick={applyOverride}
            >
              {overridePending && (
                <Spinner className="mr-2" />
              )}
              {actionLabel("override")}
            </Button>
          )
        ) : myTurn ? (
          <Button
            data-draft-confirm=""
            className={cn(
              "min-h-11 w-full shrink-0 sm:w-auto",
              !isConnected &&
                "bg-[color:var(--aqt-warm)] text-[color:var(--aqt-bg)] hover:bg-[color:var(--aqt-warm)]/90"
            )}
            disabled={!canConfirm || pickPending || !chosen}
            onClick={confirm}
          >
            {pickPending && <Spinner className="mr-2" />}
            {actionLabel("pick")}
          </Button>
        ) : (
          <Button className="min-h-11 w-full shrink-0 sm:w-auto" disabled>
            {t("island.action.wait")}
          </Button>
        )}
      </div>
    </div>
  );
}
