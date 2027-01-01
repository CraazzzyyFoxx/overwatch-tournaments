"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import {
  ChevronLeft,
  ChevronRight,
  CircleX,
  ClipboardCopy,
  DoorOpen,
  Image as ImageIcon,
  MoreHorizontal,
  Send,
  Shuffle,
  Users
} from "lucide-react";

import { RoomLink } from "@/app/balancer/mix/_room/room-navigation";
import {
  CAPTION_CLASS,
  CARD_TITLE_CLASS,
  lobbyLetter,
  mixRoomHref,
  playsInRoom
} from "@/app/balancer/mix/pickup-chrome";
import { PickupResultControls } from "@/app/balancer/mix/PickupResultControls";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { useNodeCapture } from "@/hooks/useNodeCapture";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { slotCodeOrder } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { CustomGame, CustomGameLobby, CustomGameMatch } from "@/services/custom-game.service";
import type { CatalogEntityRead } from "@/types/catalog.types";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

import { BotLobbyControl } from "./_components/BotLobbyControl";
import { LineupList, LineupRow } from "./_components/LineupRow";
import { LobbyCodeInline } from "./_components/LobbyCodeStrip";
import { LobbyStage } from "./_components/LobbyStage";
import { LobbyMap } from "./_components/NextMap";
import { StartMatchButton } from "./_components/StartMatchButton";
import { useFormTeams } from "./_components/useFormTeams";
import { VariantView } from "./_components/VariantView";
import type { BotLobbyOptions } from "./pickup-bot-lobby";
import {
  PICKUP_TERMINAL_STATUSES,
  byArrival,
  emptyMatchupGroups,
  lobbyCandidates,
  matchupGroups,
  parseVariants,
  summarizeLineup,
  teamNamesByIndex,
  type MixOwner,
  type PickupRecordOutcomeInput,
  type PickupVariant
} from "./pickup-lineup";

/** The lobby's next step is read from across the desk. */
const ACTION_CLASS = "h-10 text-ui";

/** Which of this lobby's writes are in flight, so only its own buttons spin. */
export type LobbyBusy = {
  balancing: boolean;
  drafting: boolean;
  starting: boolean;
  recording: boolean;
  cancelling: boolean;
  settingNextMap: boolean;
  posting: boolean;
};

type PickupTeamsPanelProps = {
  canWrite: boolean;
  game: CustomGame;
  lobby: CustomGameLobby;
  /** The mix owner's game: seat names and glyphs, the full-lobby size and the grid the seats' ranks are on. */
  owner: MixOwner;
  /** The viewer's own row, so they find themselves at the table. */
  myMemberId: number | null;
  busy: LobbyBusy;
  /** Re-runs the solver for THIS lobby; the confirm for an unrecorded lineup is this card's. */
  onBalance: () => void;
  /** Re-forms THIS lobby as a captain draft (draft mode); the confirm for an unrecorded lineup is this card's. */
  onDraft: () => void;
  /**
   * Which of the solver's options is on screen is the lobby's own `selected_variant_index`, so the host's pager moves
   * every viewer with it. Viewers get no pager at all: the matchup is read out to a lobby, and a player quietly paging
   * their own copy is looking at teams nobody is playing.
   */
  onVariantIndexChange: (index: number) => void;
  onRecordOutcome: (input: PickupRecordOutcomeInput) => void;
  /** Writes what a win is worth; `null` for anyone but the host. */
  onSetPoints: ((points: number) => Promise<unknown>) | null;
  /**
   * Opens the lobby's match on the lineup on screen (the voices follow server-side); `flipOpener` swaps who bans
   * first.
   */
  onStartMatch: (flipOpener: boolean) => void;
  /** Throws the live match away; nothing is recorded. */
  onCancelMatch: () => void;
  onMakeCaptain: (workspaceMemberId: number) => void;
  /** Opens a player's sheet from their name at the table. */
  onOpenPlayer: (workspaceMemberId: number) => void;
  /** Every match this mix has played, every lobby: the map roll skips their maps, whichever lobby played them. */
  mixMatches: CustomGameMatch[];
  /** The mix game's map catalogue, each map with its mode as `parent` -- the roll pool and the manual picker. */
  maps: CatalogEntityRead[];
  /** Rolled or hand-picked; `null` clears. Persisted per lobby server-side. */
  onNextMapChange: (mapId: number | null) => void;
  /** Trimmed; `null` clears. Persisted per lobby server-side, writable while the match is live. */
  onLobbyCodeChange: (lobbyCode: string | null) => Promise<unknown>;
  /** The host's bot-lobby control, for a game whose bot opens lobbies. `null` -- none. */
  botLobby: BotLobbyOptions | null;
  /** Takes the GLOBAL team index (`lobbyIndex * 2 + team`). */
  onRenameTeam: (teamIndex: number, name: string) => void | Promise<unknown>;
  onSwapSeats: (variantIndex: number, firstUuid: string, secondUuid: string) => void | Promise<unknown>;
  onPostToDiscord: (variantIndex: number) => void;
  /** The host's voice menu for this lobby. */
  voiceMenu?: ReactNode;
  className?: string;
};

/**
 * One lobby of the mix as a card: its stage, what it plays and how to get in, its two teams as blocks side by side, and
 * the next thing to do -- form the teams, start the match, record who won. Every lobby shows its teams at once; what is
 * done to them once an evening waits in the card's `⋯`.
 *
 * What plays out in the lobby's room (spec §7.5) -- the captains' draft, the hero bans and picks -- is a link to that
 * room, loud while something happens there. The lineup is frozen from Start to the result, bans included (spec §5.1),
 * so every write that re-forms, re-seats or re-maps it is gone meanwhile (the server answers 409 `match_live`).
 *
 * Teams are read from the lobby's stored `balance_result` document, because only it knows which *seat* each player got
 * and at what rating. The people card forms the first ones, each lobby re-forms its own.
 */
export function PickupTeamsPanel({
  canWrite,
  game,
  lobby,
  owner,
  myMemberId,
  busy,
  onBalance,
  onDraft,
  onVariantIndexChange,
  onRecordOutcome,
  onSetPoints,
  onStartMatch,
  onCancelMatch,
  onMakeCaptain,
  onOpenPlayer,
  mixMatches,
  maps,
  onNextMapChange,
  onLobbyCodeChange,
  botLobby,
  onRenameTeam,
  onSwapSeats,
  onPostToDiscord,
  voiceMenu,
  className
}: Readonly<PickupTeamsPanelProps>) {
  const t = useTranslations("mixes.lobbies");
  const tTeams = useTranslations("mixes.teams");
  const tRoom = useTranslations("mixes.room");
  const tLineup = useTranslations("mixes.lineup");
  const tVoice = useTranslations("mixes.voice");
  const tDraft = useTranslations("mixes.arena.draft");
  const titleId = useId();
  // The matchup card is a self-contained graphic, so "share the teams" here needs no detour through another page.
  const { ref: captureRef, capturing, capture } = useNodeCapture();
  const [cancelOpen, setCancelOpen] = useState(false);
  const { form, dialog } = useFormTeams(lobby.lineup_recorded === false);

  const lobbyIndex = lobby.lobby_index;
  const several = game.lobby_count > 1;
  const defaultNames = [tVoice("team", { n: 1 }), tVoice("team", { n: 2 })] as const;
  const [first, second] = defaultNames;
  // The document holds every option the solver returned: read once per document, not once per tick in the people card.
  const variants = useMemo(
    () =>
      parseVariants(
        lobby.balance_result,
        teamNamesByIndex(game.settings, lobbyIndex),
        slotCodeOrder(owner.ontology),
        (team) => (team === 0 ? first : second)
      ),
    [lobby.balance_result, game.settings, lobbyIndex, owner.ontology, first, second]
  );
  // Clamped rather than reset in an effect: a shorter result must not leave the
  // pager pointing past the end.
  const index = Math.min(lobby.selected_variant_index, Math.max(0, variants.length - 1));
  const variant = variants.at(index);

  const state = lobby.state ?? "idle";
  const live = state === "live";
  // A closed mix keeps its last teams to read, with nothing left to wait for.
  const over = PICKUP_TERMINAL_STATUSES[game.status] === true;
  const onFloor = live || state === "pregame";
  // While the lobby drafts, its room is where the teams form; the card only points there.
  const drafts = state === "draft_setup" || state === "draft_live";
  const reshape = canWrite && !onFloor && !drafts;
  const names = teamNamesByIndex(game.settings, lobbyIndex);
  const teamNames: [string, string] = [names[0] ?? first, names[1] ?? second];
  const teams = [
    { name: teamNames[0], averageRank: variant?.teams[0]?.averageRank ?? null },
    { name: teamNames[1], averageRank: variant?.teams[1]?.averageRank ?? null }
  ] as const;
  const players = new Map((game.players ?? []).map((row) => [String(row.workspace_member_id), row]));
  const awayUuids = new Set([...players].filter(([, row]) => row.away).map(([uuid]) => uuid));
  const seats = (variant?.teams ?? []).flatMap((team) => team.seats);
  const awayNames = seats.filter((seat) => awayUuids.has(seat.uuid)).map((seat) => seat.display.name);
  const copyHandles = () => {
    const handles = seats.map((seat) => players.get(seat.uuid)?.identity?.handle ?? seat.display.name);
    void navigator.clipboard
      .writeText(handles.join("\n"))
      .then(() => notify.success(tTeams("copied", { count: handles.length })))
      .catch(() => notify.error(tTeams("clipboardError")));
  };
  const candidates = lobbyCandidates(game.players ?? [], lobbyIndex);
  const need = owner.lobbySize;
  const short = candidates.length < (need ?? 1);
  // One player without a ranked role fails the whole run on the server; the people card names how many there are.
  const { blocking } = summarizeLineup(candidates, owner.roles);
  const byDraft = game.team_formation === "draft";
  // The first teams of one lobby are formed from the people card beside it. An empty lobby among several offers its own
  // once it can fill its seats: until then the people card already counts who is missing.
  const reform =
    reshape && (variant != null || (several && !short)) ? (
      <Button
        type="button"
        variant={variant == null ? "accent" : "outline"}
        size="sm"
        className={cn(ACTION_CLASS, "@max-[19rem]/lobby:w-full")}
        disabled={short || blocking > 0 || busy.balancing || busy.drafting}
        title={
          short && need != null
            ? tRoom("shortSeats", { count: candidates.length, need })
            : blocking > 0
              ? tLineup("unranked", { count: blocking })
              : undefined
        }
        onClick={() => (byDraft ? form("draft", onDraft) : form("balance", onBalance))}
      >
        {(byDraft ? busy.drafting : busy.balancing) ? (
          <Spinner />
        ) : byDraft ? (
          <Users aria-hidden="true" />
        ) : (
          <Shuffle aria-hidden="true" />
        )}
        {variant == null
          ? t(byDraft ? "draftLobby" : "formLobby", { letter: lobbyLetter(lobbyIndex) })
          : tLineup(byDraft ? "form.draftAgain" : "form.balanceAgain")}
      </Button>
    ) : null;

  const menu = [
    variant != null && canWrite && game.settings.workspace_discord_channel_id ? (
      <DropdownMenuItem key="post" disabled={busy.posting} onSelect={() => onPostToDiscord(index)}>
        <Send aria-hidden="true" />
        {tTeams("post")}
      </DropdownMenuItem>
    ) : null,
    variant != null ? (
      <DropdownMenuItem key="image" disabled={capturing} onSelect={() => void capture()}>
        <ImageIcon aria-hidden="true" />
        {tTeams("copyImage")}
      </DropdownMenuItem>
    ) : null,
    variant != null ? (
      <DropdownMenuItem key="handles" onSelect={copyHandles}>
        <ClipboardCopy aria-hidden="true" />
        {tTeams("copyHandles")}
      </DropdownMenuItem>
    ) : null,
    reshape && several && byDraft ? (
      <DropdownMenuItem
        key="balance"
        disabled={short || blocking > 0 || busy.balancing}
        onSelect={() => form("balance", onBalance)}
      >
        <Shuffle aria-hidden="true" />
        {tRoom("buildWithBalancer")}
      </DropdownMenuItem>
    ) : null
  ].filter((item) => item != null);

  const footer =
    onFloor ? (
      <>
        {live && canWrite && variant != null ? (
          <>
            {botLobby != null ? <BotLobbyControl options={botLobby} botLobby={lobby.bot_lobby} /> : null}
            <PickupResultControls
              game={game}
              teamCount={variant.teams.length}
              teamNames={teamNames}
              saving={busy.recording}
              onSetPoints={onSetPoints}
              onRecord={(outcome) => onRecordOutcome({ outcome, lobbyIndex })}
            />
          </>
        ) : null}
        <div className="flex min-h-8 items-center justify-between gap-3">
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">{tRoom(live ? "frozen" : "bansInRoom")}</p>
          {canWrite ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy.cancelling}
              onClick={() => setCancelOpen(true)}
              className="shrink-0 text-[color:var(--aqt-fg-muted)]"
            >
              {busy.cancelling ? <Spinner /> : <CircleX aria-hidden="true" />}
              {tRoom("cancelMatch")}
            </Button>
          ) : null}
        </div>
      </>
    ) : state === "ready" && variant != null ? (
      <>
        {canWrite ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <StartMatchButton
              awayNames={awayNames}
              opener={lobby.opener_index != null ? { names: teamNames, index: lobby.opener_index } : null}
              starting={busy.starting}
              onStart={onStartMatch}
              className={cn(ACTION_CLASS, "flex-1")}
            />
            {reform}
          </div>
        ) : null}
        <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
          {canWrite || over ? null : (
            <p className="text-caption text-[color:var(--aqt-fg-muted)]">{tRoom("readyViewer")}</p>
          )}
          {reshape && variants.length > 1 ? (
            <VariantPager index={index} count={variants.length} onChange={onVariantIndexChange} />
          ) : null}
          <VariantNote stats={variant.stats} className="ml-auto text-caption @max-xl/lobby:ml-0" />
        </div>
      </>
    ) : (
      reform
    );

  return (
    <Card asChild className={cn("@container/lobby flex min-w-0 flex-col overflow-hidden", className)}>
      <section aria-labelledby={titleId} data-mix-lobby={lobbyIndex}>
        {/* The header sits inside the captured block on purpose: the shared picture answers "who is on my team", "what
            are we playing" and "how do I get in" together, which is what a lobby asks in one breath. Its controls drop
            out of the picture, and the fill keeps it opaque. */}
        <div ref={captureRef} data-testid="teams-capture" className="bg-[color:var(--aqt-card)]">
          <div className="flex min-h-14 items-center gap-x-3 gap-y-1.5 py-2 pl-4 pr-3 @max-xl/lobby:flex-wrap">
            <h2 id={titleId} className={cn(CARD_TITLE_CLASS, "shrink-0")}>
              {several ? t("tab", { letter: lobbyLetter(lobbyIndex) }) : t("only")}
            </h2>
            {state === "idle" || over ? null : <LobbyStage state={state} startedAt={lobby.live_started_at} />}
            <div className={cn("ml-auto flex shrink-0 items-center gap-1.5", capturing && "hidden")}>
              {voiceMenu}
              <Button asChild variant={playsInRoom(state) ? "accent" : "outline"} size="sm">
                <RoomLink href={mixRoomHref(game.id, lobbyIndex)}>
                  <DoorOpen aria-hidden="true" />
                  {tRoom("room")}
                </RoomLink>
              </Button>
              {menu.length > 0 ? (
                <DropdownMenu>
                  <IconTooltip control label={tRoom("moreActions")}>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="ghost" size="icon-toolbar" aria-label={tRoom("moreActions")}>
                        {busy.posting ? <Spinner /> : <MoreHorizontal aria-hidden="true" />}
                      </Button>
                    </DropdownMenuTrigger>
                  </IconTooltip>
                  <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          </div>

          {/* What is played and how to get in, one line of blocks under the title; gone when it has nothing to say. */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[color:var(--aqt-border)] px-4 py-3 empty:hidden">
            {drafts ? null : (
              <LobbyMap
                nextMapId={lobby.next_map_id}
                maps={maps}
                matches={mixMatches}
                canWrite={reshape}
                saving={busy.settingNextMap}
                capturing={capturing}
                onNextMapChange={onNextMapChange}
              />
            )}
            <LobbyCodeInline
              lobbyCode={lobby.lobby_code}
              canWrite={canWrite}
              capturing={capturing}
              onLobbyCodeChange={onLobbyCodeChange}
            />
          </div>

          <div className="@container/people border-t border-[color:var(--aqt-border)]">
            {drafts ? (
              <>
                <div className="px-4 pb-2 pt-3">
                  <p className="text-ui font-semibold text-[color:var(--aqt-fg)]">{tRoom("draftInRoom")}</p>
                  <p className="text-caption text-[color:var(--aqt-fg-dim)]">{tRoom("draftInRoomHint")}</p>
                </div>
                {/* Who the draft holds: they stand nowhere else on the page until it seats them. */}
                <LineupList owner={owner} label={tDraft("poolTitle")}>
                  {byArrival([...players.values()].filter((row) => row.current_lobby === lobbyIndex)).map((row) => (
                    <LineupRow
                      key={row.workspace_member_id}
                      row={row}
                      owner={owner}
                      canWrite={canWrite}
                      mine={row.workspace_member_id === myMemberId}
                      onOpen={() => onOpenPlayer(row.workspace_member_id)}
                    />
                  ))}
                </LineupList>
              </>
            ) : (
              <VariantView
                teams={teams}
                groups={variant ? matchupGroups(variant, owner) : emptyMatchupGroups(game.roster_shape, owner)}
                owner={owner}
                canWrite={canWrite}
                capturing={capturing}
                onRenameTeam={(teamIndex, name) => onRenameTeam(lobbyIndex * 2 + teamIndex, name)}
                onSwapSeats={
                  reshape ? (firstUuid, secondUuid) => onSwapSeats(index, firstUuid, secondUuid) : undefined
                }
                onMakeCaptain={reshape ? (uuid) => onMakeCaptain(Number(uuid)) : undefined}
                openableUuids={new Set(players.keys())}
                onOpenPlayer={canWrite ? (uuid) => onOpenPlayer(Number(uuid)) : undefined}
                awayUuids={awayUuids}
                myUuid={myMemberId == null ? null : String(myMemberId)}
              />
            )}
          </div>
        </div>

        {footer ? (
          <div className="mt-auto flex flex-col gap-3 border-t border-[color:var(--aqt-border)] p-4 @max-xl/lobby:p-3">
            {footer}
          </div>
        ) : null}

        {dialog}
        <ConfirmDialog
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          intent={{
            title: tRoom("cancelTitle"),
            description: tRoom("cancelDescription"),
            confirmLabel: tRoom("cancelConfirm"),
            tone: "danger"
          }}
          pending={busy.cancelling}
          onConfirm={() => {
            setCancelOpen(false);
            onCancelMatch();
          }}
        />
      </section>
    </Card>
  );
}

/** The solver returns many near-equal options, best first: the pager walks them without re-running the balance. */
function VariantPager({
  index,
  count,
  onChange
}: Readonly<{ index: number; count: number; onChange: (index: number) => void }>) {
  const t = useTranslations("mixes.teams");
  return (
    <div className="-ml-1.5 flex items-center">
      <IconTooltip control label={t("previousOption")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={index === 0}
          aria-label={t("previousOption")}
          onClick={() => onChange(index - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
      </IconTooltip>
      <span
        role="status"
        aria-live="polite"
        className="aqt-tnum min-w-32 px-1 text-center text-caption text-[color:var(--aqt-fg-muted)]"
      >
        {t("option", { index: index + 1, count })}
      </span>
      <IconTooltip control label={t("nextOption")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={index >= count - 1}
          aria-label={t("nextOption")}
          onClick={() => onChange(index + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </IconTooltip>
    </div>
  );
}

/**
 * What a host weighs an option by: how far apart the teams are, and who plays off their role -- in amber when another
 * option could have avoided it. The options already come best first, so the solver's other scores say nothing the
 * order does not.
 */
function VariantNote({ stats, className }: Readonly<{ stats: PickupVariant["stats"]; className?: string }>) {
  const t = useTranslations("mixes.teams.note");
  const tRoom = useTranslations("mixes.room");
  const offRole = stats.offRoleCount ?? 0;
  const floor = stats.offRoleFloor ?? 0;
  const avoidable = stats.offRoleAboveMinimum !== 0;
  if (stats.ratingGap == null && offRole === 0) return null;
  return (
    <p className={cn(CAPTION_CLASS, className)}>
      {stats.ratingGap == null ? null : (
        <span title={t("gapHint")}>{tRoom("gap", { gap: Math.round(stats.ratingGap) })}</span>
      )}
      {stats.ratingGap != null && offRole > 0 ? ", " : null}
      {offRole > 0 ? (
        <span
          title={[
            t("offRoleHint"),
            floor > 0 ? t("offRoleForced", { count: floor }) : null,
            avoidable ? null : t("offRoleFloorHint")
          ]
            .filter(Boolean)
            .join(" ")}
          className={avoidable ? "text-[color:var(--aqt-amber)]" : undefined}
        >
          {t("offRole", { count: offRole })}
        </span>
      ) : null}
    </p>
  );
}
