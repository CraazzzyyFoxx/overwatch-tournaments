"use client";

import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { HandleLabel } from "@/components/HandleLabel";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { ConnectionIndicator } from "@/components/realtime/ConnectionIndicator";
import { StatBand } from "@/components/site/StatBand";
import { Badge } from "@/components/ui/badge";
import Image from "@/components/ui/image";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { tint } from "@/lib/colors";
import { resolveDivisionFromRank } from "@/lib/divisions/grid";
import type { DraftGating } from "@/lib/draft/logic";
import {
  captainsOnline,
  draftSummary,
  pickHistory,
  pickState,
  remainingPicks,
  roundNumbers,
  roundPicks,
  seatOf,
  viewerCount,
  type TeamView
} from "@/lib/draft/room-model";
import { slotRankForPlayer } from "@/lib/draft/workspace-model";
import { splitHandle } from "@/lib/player";
import { showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import { OPEN_SLOT_CODE } from "@/lib/roster/shape";
import { cn } from "@/lib/utils";
import type {
  DraftAutopickPreview,
  DraftBoard,
  DraftPick,
  DraftPresenceState
} from "@/types/draft.types";
import type { RealtimeConnectionState } from "@/types/realtime.types";
import type { DivisionGrid } from "@/types/workspace.types";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

import { ClockAnnouncements, useClockFace } from "./DraftClockRing";
import type { DraftOwner } from "./DraftBoard";
import { slotColor } from "./slot-color";

interface DraftStageProps {
  owner: DraftOwner;
  board: DraftBoard;
  gating: DraftGating;
  presence: DraftPresenceState;
  connectionState: RealtimeConnectionState;
  teamViews: ReadonlyMap<number, TeamView>;
  followed: ReadonlySet<number>;
  onlineCaptainIds: ReadonlySet<number>;
  /** My team's autopick preview (queue response); null when I am not on the clock. */
  autopickPreview: DraftAutopickPreview | null;
  divisionGrid: DivisionGrid;
  /** The session owner's role dictionary: role glyphs and names. */
  ontology: RoleOntology | null;
  /** The organizer's controls, at the title's far end. */
  actions: ReactNode;
}

type RoomStatus = "live" | "paused" | "completed" | "notStarted" | "cancelled" | "blocked";

const STATUS_COLOR: Record<RoomStatus, string> = {
  live: "var(--aqt-status-live)",
  paused: "var(--aqt-status-upcoming)",
  blocked: "var(--aqt-rose)",
  completed: "var(--aqt-status-finished)",
  notStarted: "var(--aqt-fg-muted)",
  cancelled: "var(--aqt-status-finished)"
};

function roomStatus(board: DraftBoard): RoomStatus {
  const { status, blocked_reason } = board.session;
  if (blocked_reason != null && (status === "paused" || status === "live")) return "blocked";
  if (status === "setup" || status === "ready") return "notStarted";
  return status;
}

/** Where the draft stands: whose turn it is and for how long, what was just picked, who comes next, how far it is. */
export function DraftStage(props: Readonly<DraftStageProps>) {
  const { board } = props;
  const status = board.session.status;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3.5">
      <StageTitle {...props} />
      {status === "completed" ? (
        <DraftResults board={board} teamViews={props.teamViews} />
      ) : status === "cancelled" ? null : (
        <TurnBand {...props} />
      )}
      <Announcer board={board} myTeamId={props.gating.myTeamId} />
    </div>
  );
}

function StageTitle({
  owner,
  board,
  gating,
  presence,
  connectionState,
  onlineCaptainIds,
  actions
}: Readonly<DraftStageProps>) {
  const t = useTranslations("draftRedesign");
  const status = roomStatus(board);
  const over = status === "completed" || status === "cancelled";
  const seat = seatOf(gating);
  const myTeam = board.teams.find((team) => team.id === gating.myTeamId);
  const captains = captainsOnline(board, onlineCaptainIds);

  const facts: { key: string; text: string }[] = [
    { key: "draft", text: t("shell.title") },
    ...(over
      ? []
      : [
          {
            key: "seat",
            text:
              seat === "captain" || seat === "captain_admin"
                ? t(`shell.seat.${seat}`, { team: splitHandle(myTeam?.name ?? "").name })
                : t(`shell.seat.${seat}`)
          },
          { key: "pickTime", text: t("shell.pickTime", { seconds: board.session.pick_time_seconds }) },
          ...(gating.isAdmin || status === "notStarted"
            ? [
                {
                  key: "captains",
                  text: t("shell.admin.captainsOnline", { online: captains.online, total: captains.total })
                }
              ]
            : []),
          { key: "viewers", text: t("shell.viewers", { count: viewerCount(presence) }) }
        ])
  ];

  return (
    <div data-over-art="" className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <div className="flex min-w-0 flex-1 items-center gap-3.5 max-xl:basis-full max-sm:items-start">
        {owner.logoUrl ? (
          <Image
            src={owner.logoUrl}
            alt=""
            width={52}
            height={52}
            className="size-13 shrink-0 rounded-xl object-cover max-sm:size-11"
          />
        ) : owner.community ? (
          <WorkspaceAvatar workspace={owner.community} size={52} className="max-sm:!size-11" />
        ) : null}
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 font-display text-title font-bold leading-tight max-sm:line-clamp-2 sm:truncate md:text-headline">
              {/* The word is for whoever reads the heading as text: the top bar, a screen reader. */}
              <span className="sr-only">{`${t("shell.title")} `}</span>
              <Link
                href={owner.href}
                title={t("room.back")}
                className="rounded-sm outline-hidden transition-colors hover:text-[color:var(--aqt-teal)] focus-visible:ring-2 focus-visible:ring-ring"
              >
                {owner.name}
              </Link>
            </h1>
            <Badge hue={STATUS_COLOR[status]} voice="label" className="shrink-0">
              <StatusDot pulse={status === "live"} />
              {t(`shell.status.${status}`)}
            </Badge>
          </div>
          {/* No live region on the counters: they tick on their own. Only the
              connection state announces itself. */}
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-y-0.5 text-body tabular-nums text-[color:color-mix(in_srgb,var(--aqt-fg)_74%,transparent)] max-sm:text-caption">
            {facts.map((fact, index) => (
              <span key={fact.key} className="inline-flex min-w-0 items-center">
                <span className="truncate">{fact.text}</span>
                {index < facts.length - 1 ? (
                  <span aria-hidden className="mx-2 text-[color:var(--aqt-fg-dim)]">
                    ·
                  </span>
                ) : null}
              </span>
            ))}
            {over ? null : <ConnectionIndicator connectionState={connectionState} className="ms-2.5" />}
          </div>
        </div>
      </div>
      {actions}
    </div>
  );
}

/** Picks named on each side of the one on the clock. A narrow band drops the farthest first. */
const SIDE = 3;
const FAR = ["", "@max-xl:hidden", "@max-xl:hidden"];
const FAR_NEXT = ["", "", "@max-xl:hidden"];

/** The pick on the clock in full, the picks just made and the next teams beside it, the whole draft as a line under them. */
function TurnBand({
  board,
  gating,
  teamViews,
  followed,
  autopickPreview,
  divisionGrid,
  ontology
}: Readonly<DraftStageProps>) {
  const t = useTranslations("draftRedesign");
  const history = useMemo(() => pickHistory(board), [board]);
  const remaining = useMemo(() => remainingPicks(board), [board]);
  const playerById = useMemo(() => new Map(board.players.map((player) => [player.id, player])), [board.players]);
  // Before the start nobody is on the clock yet; the band still names who opens.
  const head = remaining.at(0);
  if (!head) return null;
  const made = history.slice(0, SIDE);
  const ahead = remaining.slice(1, 1 + SIDE);
  const teamName = (pick: DraftPick) => teamViews.get(pick.draft_team_id)?.team.name ?? t("unknownTeam");
  // From the pick on the clock to mine after it: while it is my turn, how long until I pick again.
  const mineIn = remaining.findIndex((pick, index) => index > 0 && pick.draft_team_id === gating.myTeamId);

  return (
    <Turn
      board={board}
      pick={head}
      view={teamViews.get(head.draft_team_id) ?? null}
      mine={head.draft_team_id === gating.myTeamId}
      autopickPreview={autopickPreview}
      divisionGrid={divisionGrid}
      ontology={ontology}
      track={<RoundTrack board={board} myTeamId={gating.myTeamId} followed={followed} />}
    >
      <TurnList title={t("stage.made")} empty={made.length === 0 ? t("stage.madeEmpty") : null}>
        {made
          .map((pick, index) => {
            const player = pick.picked_player_id == null ? undefined : playerById.get(pick.picked_player_id);
            return (
              <li key={pick.id} className={cn("min-w-0", FAR[index])}>
                <span className="block text-label tabular-nums text-[color:var(--aqt-fg-dim)]">{pick.overall_no}</span>
                <span className="flex text-body font-semibold">
                  {player ? <PersonLabel display={player.display} tag="hidden" /> : "\u2014"}
                </span>
                <span className="flex min-w-0 items-center gap-1 text-caption text-[color:var(--aqt-fg-muted)]">
                  {pick.target_role && showsRoles(ontology) ? (
                    <PlayerRoleIcon role={roleOf(pick.target_role)} ontology={ontology} size={14} />
                  ) : null}
                  <HandleLabel handle={teamName(pick)} tagClassName="hidden" />
                </span>
              </li>
            );
          })
          .reverse()}
      </TurnList>
      <TurnList
        title={t("stage.next")}
        note={mineIn > 0 ? t("shell.strip.myTurnIn", { count: mineIn }) : null}
        empty={ahead.length === 0 ? t("stage.nextEmpty") : null}
      >
        {ahead.map((pick, index) => {
          const view = teamViews.get(pick.draft_team_id);
          const mine = pick.draft_team_id === gating.myTeamId;
          return (
            <li key={pick.id} className={cn("min-w-0", FAR_NEXT[index], mine && "text-[color:var(--aqt-teal)]")}>
              <span className={cn("block text-label tabular-nums", !mine && "text-[color:var(--aqt-fg-dim)]")}>
                {pick.overall_no}
                {mine ? ` ${t("stage.you")}` : null}
              </span>
              <HandleLabel handle={teamName(pick)} className="block text-body font-semibold" tagClassName="hidden" />
              <span className="flex h-[1.4em] items-center gap-1 text-caption">
                {view && showsRoles(ontology) ? <OpenSeats view={view} ontology={ontology} /> : null}
              </span>
            </li>
          );
        })}
      </TurnList>
    </Turn>
  );
}

function TurnList({
  title,
  note = null,
  empty,
  children
}: Readonly<{ title: string; note?: string | null; empty: string | null; children: ReactNode }>) {
  return (
    <div className="min-w-0 border-[color:var(--aqt-border)] @4xl:border-s @4xl:ps-4">
      <h2 className="mb-2 flex items-baseline justify-between gap-3 text-caption font-medium text-[color:var(--aqt-fg-dim)]">
        {title}
        {note ? <span className="truncate text-[color:var(--aqt-teal)]">{note}</span> : null}
      </h2>
      {empty ? (
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{empty}</p>
      ) : (
        <ol className="grid auto-cols-fr grid-flow-col gap-3">{children}</ol>
      )}
    </div>
  );
}

/** What a team still needs, a glyph per open seat. */
function OpenSeats({ view, ontology }: Readonly<{ view: TeamView; ontology: RoleOntology | null }>) {
  const slotLabel = useSlotLabel(ontology);
  return view.cells.map((cell, index) =>
    cell.player ? null : (
      <PlayerRoleIcon
        key={index}
        role={cell.code === OPEN_SLOT_CODE ? null : cell.code}
        ontology={ontology}
        size={15}
        color={slotColor(ontology, cell.code)}
        label={slotLabel(cell.code)}
      />
    )
  );
}

/** The band's frame and its first half: the clock, the team, its seats. Apart from what is passed in, it ticks. */
function Turn({
  board,
  pick,
  view,
  mine,
  autopickPreview,
  divisionGrid,
  ontology,
  track,
  children
}: Readonly<{
  board: DraftBoard;
  pick: DraftPick;
  view: TeamView | null;
  mine: boolean;
  autopickPreview: DraftAutopickPreview | null;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  track: ReactNode;
  children: ReactNode;
}>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  const named = showsRoles(ontology);
  const { session, current_pick: current } = board;
  const paused = session.status === "paused";
  const face = useClockFace({
    pick: current,
    paused,
    totalSeconds: session.pick_time_seconds,
    overtimeSeconds: session.overtime_seconds,
    announce: mine
  });
  const autopickName =
    mine && autopickPreview
      ? board.players.find((player) => player.id === autopickPreview.player_id)?.display.name
      : undefined;
  // One line, always there: the board below must not move under a hand about to pick.
  let last = { label: t("stage.fact.perPick"), value: t("stage.fact.seconds", { seconds: session.pick_time_seconds }) };
  if (paused) last = { label: t("stage.fact.clock"), value: t("stage.fact.stopped") };
  else if (autopickName) last = { label: t("stage.fact.autopick"), value: autopickName };
  else if (current && face.overtime) last = { label: t("stage.fact.mainTime"), value: t("stage.fact.over") };
  const facts = [
    { label: t("stage.fact.pick"), value: t("stage.fact.pickOf", { pick: pick.overall_no, total: board.picks.length }) },
    { label: t("stage.fact.average"), value: view?.avgRank == null ? "\u2014" : String(Math.round(view.avgRank)) },
    last
  ];

  return (
    <div className="@container">
      <section
        aria-label={t("shell.strip.pick", { pick: pick.overall_no, total: board.picks.length })}
        className="overflow-hidden rounded-xl border bg-[color:var(--aqt-card)]"
        style={{
          borderColor: tint(face.tone, 42),
          backgroundImage: `linear-gradient(100deg, ${tint(face.tone, 16)}, transparent 45%)`
        }}
      >
        <div className="grid gap-x-4 gap-y-3.5 px-4 pb-3 pt-3.5 @4xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-3.5 @xl:grid-cols-[auto_minmax(0,1fr)_auto] @7xl:gap-x-6">
            <div className="grid gap-2.5">
              <span
                role="timer"
                aria-label={face.label}
                className={cn(
                  "font-display text-display font-bold leading-none tabular-nums tracking-tight max-sm:text-5xl",
                  face.urgent && !paused && "animate-pulse motion-reduce:animate-none"
                )}
                style={{ color: current ? face.tone : "var(--aqt-fg-muted)" }}
              >
                {face.text}
              </span>
              <span aria-hidden className="h-1 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-4)]">
                <span
                  className="block h-full rounded-full transition-[width] duration-200 ease-linear motion-reduce:transition-none"
                  style={{ width: `${face.frac * 100}%`, background: current ? face.tone : "var(--aqt-fg-muted)" }}
                />
              </span>
            </div>
            <div className="min-w-0">
              <p className="text-body font-semibold" style={{ color: face.tone }}>
                {!current
                  ? t("shell.strip.firstPick")
                  : mine
                    ? t(paused ? "stage.pausedMine" : "shell.strip.myTurn")
                    : paused
                      ? t("stage.pausedPicking")
                      : t("shell.strip.picking")}
              </p>
              <HandleLabel
                handle={view?.team.name ?? t("unknownTeam")}
                title={view?.team.name}
                className="block font-display text-title font-bold"
              />
              {view ? (
                <ul className="mt-2 flex gap-1">
                  {view.cells.map((cell, index) => {
                    const color = slotColor(ontology, cell.code);
                    const title = cell.player
                      ? cell.player.display.name
                      : named
                        ? t("teams.cell.open", { role: slotLabel(cell.code) })
                        : t("teams.cell.openSeat");
                    const division = cell.player
                      ? resolveDivisionFromRank(
                          divisionGrid,
                          slotRankForPlayer(cell.player, cell.role, session.roster_shape)
                        )
                      : null;
                    return (
                      <li
                        key={cell.player?.id ?? `open-${index}`}
                        title={title}
                        className="grid h-7.5 w-8.5 min-w-0 place-items-center rounded-md"
                        style={
                          cell.player
                            ? { background: "var(--aqt-overlay-4)" }
                            : { background: tint(color, 12), boxShadow: `inset 0 0 0 1px ${tint(color, 70)}` }
                        }
                      >
                        {division != null ? (
                          <RankCrest division={division} grid={divisionGrid} size={20} tooltip={false} />
                        ) : named ? (
                          <PlayerRoleIcon
                            role={cell.code === OPEN_SLOT_CODE ? null : cell.code}
                            ontology={ontology}
                            size={16}
                            color={color}
                            decorative
                          />
                        ) : null}
                        <span className="sr-only">{title}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
            <dl className="col-span-full flex justify-between gap-3 text-body @xl:col-span-1 @xl:grid @xl:min-w-42 @xl:gap-1.5">
              {facts.map((fact) => (
                <div key={fact.label} className="min-w-0 @xl:flex @xl:justify-between @xl:gap-4">
                  <dt className="whitespace-nowrap text-[color:var(--aqt-fg-muted)] max-sm:text-caption">{fact.label}</dt>
                  <dd className="max-w-40 truncate font-semibold tabular-nums">{fact.value}</dd>
                </div>
              ))}
            </dl>
            {current ? null : (
              <p className="col-span-full text-caption text-[color:var(--aqt-fg-muted)]">{t("stage.notStarted")}</p>
            )}
          </div>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3.5 border-[color:var(--aqt-border)] @max-4xl:border-t @max-4xl:pt-3 @xl:grid-cols-2">
            {children}
          </div>
        </div>
        {track}
        <ClockAnnouncements announcement={face.announcement} phase={face.phase} />
      </section>
    </div>
  );
}

/** The whole draft as one line: a tick per pick, the viewer's own and the followed teams' marked. */
function RoundTrack({
  board,
  myTeamId,
  followed
}: Readonly<{ board: DraftBoard; myTeamId: number | null; followed: ReadonlySet<number> }>) {
  const t = useTranslations("draftRedesign");
  const rounds = useMemo(() => roundNumbers(board), [board]);
  const names = useMemo(
    () => new Map(board.teams.map((team) => [team.id, team.name])),
    [board.teams]
  );
  const players = useMemo(
    () => new Map(board.players.map((player) => [player.id, player.display.name])),
    [board.players]
  );
  const live = board.current_pick?.round_no ?? (rounds[0] as number | undefined);
  const done = board.picks.filter((pick) => pickState(pick) === "done").length;
  const paused = board.session.status === "paused";

  const fill = (pick: DraftPick): string => {
    const state = pickState(pick);
    if (state === "current") return paused ? "var(--aqt-amber)" : "var(--aqt-teal)";
    const own =
      pick.draft_team_id === myTeamId
        ? "var(--aqt-teal)"
        : followed.has(pick.draft_team_id)
          ? "var(--aqt-follow)"
          : null;
    if (own) return tint(own, state === "done" ? 60 : 75);
    return state === "done"
      ? "color-mix(in srgb, var(--aqt-fg-muted) 38%, transparent)"
      : "var(--aqt-overlay-4)";
  };
  const title = (pick: DraftPick) => {
    const team = names.get(pick.draft_team_id) ?? t("unknownTeam");
    const player = pick.picked_player_id == null ? undefined : players.get(pick.picked_player_id);
    return player
      ? t("shell.strip.tickPlayer", { pick: pick.overall_no, team, player })
      : t("shell.strip.tick", { pick: pick.overall_no, team });
  };

  return (
    <div
      role="img"
      aria-label={t("stage.track", { done, total: board.picks.length })}
      className="flex gap-2.5 px-4 pb-3 md:gap-3.5 [@media(max-height:680px)]:hidden"
    >
      {rounds.map((round) => {
        const picks = roundPicks(board, round);
        return (
          <div key={round} className="flex min-w-0 items-center gap-2" style={{ flex: `${picks.length} 1 0%` }}>
            <span
              className={cn(
                "whitespace-nowrap text-label",
                round === live ? "font-semibold text-[color:var(--aqt-fg)]" : "text-[color:var(--aqt-fg-dim)]"
              )}
            >
              <span className="max-md:hidden">{t("stage.round", { n: round })}</span>
              <span className="md:hidden">{round}</span>
            </span>
            <span className="flex min-w-0 flex-1 gap-px md:gap-0.5">
              {picks.map((pick) => (
                <span
                  key={pick.id}
                  title={title(pick)}
                  className="h-1.5 min-w-0 flex-1 rounded-[2px]"
                  style={{ background: fill(pick) }}
                />
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** A finished draft in figures: there is no clock left to run. */
function DraftResults({
  board,
  teamViews
}: Readonly<{ board: DraftBoard; teamViews: ReadonlyMap<number, TeamView> }>) {
  const t = useTranslations("draftRedesign");
  const summary = useMemo(() => draftSummary(board, teamViews), [board, teamViews]);
  return (
    <StatBand
      label={t("pool.summary.title")}
      stats={[
        {
          key: "teams",
          label: t("teams.title"),
          value: board.teams.length,
          note: t("stage.results.teamSize", { count: board.session.roster_shape.team_size })
        },
        {
          key: "picks",
          label: t("stage.results.picks"),
          value: summary.picks,
          note: t("teams.tabs.orderCount", { count: roundNumbers(board).length })
        },
        {
          key: "autopicks",
          label: t("pool.summary.autopicks"),
          value: summary.autopicks,
          note: t("stage.results.autopicks")
        },
        {
          key: "overrides",
          label: t("pool.summary.overrides"),
          value: summary.overrides,
          note: t("stage.results.overrides")
        },
        {
          key: "spread",
          label: t("pool.summary.spread"),
          value: summary.spread == null ? "\u2014" : Math.round(summary.spread),
          note: t("stage.results.spread")
        },
        ...(summary.offRole > 0
          ? [
              {
                key: "offRole",
                label: t("pool.summary.offRole"),
                value: summary.offRole,
                note: t("pool.summary.offRoleSub")
              }
            ]
          : [])
      ]}
    />
  );
}

/** One announcement per pick, not per tick: the text is derived from board state, so it only changes with the pick. */
function Announcer({ board, myTeamId }: Readonly<{ board: DraftBoard; myTeamId: number | null }>) {
  const t = useTranslations("draftRedesign");
  const team = (id: number) =>
    board.teams.find((entry) => entry.id === id)?.name ?? t("unknownTeam");
  const last = pickHistory(board)[0];
  const player = last && board.players.find((entry) => entry.id === last.picked_player_id);
  const current = board.current_pick;
  const parts = [
    player
      ? t("shell.strip.announceLast", {
          team: team(last.draft_team_id),
          player: player.display.name
        })
      : null,
    current
      ? current.draft_team_id === myTeamId
        ? t("shell.strip.announceMine", { pick: current.overall_no })
        : t("shell.strip.announce", { pick: current.overall_no, team: team(current.draft_team_id) })
      : null
  ];
  return (
    <p className="sr-only" role="status">
      {parts.filter(Boolean).join(" ")}
    </p>
  );
}
