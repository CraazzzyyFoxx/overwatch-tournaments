"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { HandleLabel } from "@/components/HandleLabel";
import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { ConnectionIndicator } from "@/components/realtime/ConnectionIndicator";
import { StatBand } from "@/components/site/StatBand";
import { Badge } from "@/components/ui/badge";
import Image from "@/components/ui/image";
import { tint } from "@/lib/colors";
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
  turnsUntil,
  viewerCount,
  type TeamView
} from "@/lib/draft/room-model";
import { showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import { cn } from "@/lib/utils";
import type {
  DraftAutopickPreview,
  DraftBoard,
  DraftPick,
  DraftPresenceState
} from "@/types/draft.types";
import type { RealtimeConnectionState } from "@/types/realtime.types";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

import { ClockAnnouncements, useClockFace } from "./DraftClockRing";
import type { DraftOwner } from "./DraftBoard";
import { TeamSockets } from "./TeamSockets";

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
  /** The session owner's role dictionary: role glyphs and names. */
  ontology: RoleOntology | null;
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
        <>
          <PickTrain {...props} />
          <RoundTrack board={board} myTeamId={props.gating.myTeamId} followed={props.followed} />
        </>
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
  onlineCaptainIds
}: Readonly<DraftStageProps>) {
  const t = useTranslations("draftRedesign");
  const status = roomStatus(board);
  const over = status === "completed" || status === "cancelled";
  const seat = seatOf(gating);
  const myTeam = board.teams.find((team) => team.id === gating.myTeamId);
  const myIn = gating.myTeamId == null || over ? null : turnsUntil(board, gating.myTeamId);
  const captains = captainsOnline(board, onlineCaptainIds);

  return (
    <div data-over-art="" className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-0 items-center gap-3">
        {owner.logoUrl ? (
          <Image
            src={owner.logoUrl}
            alt=""
            width={44}
            height={44}
            className="size-11 shrink-0 rounded-lg object-cover max-md:size-9"
          />
        ) : null}
        <h1 className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 font-display text-title font-bold leading-tight md:text-headline">
          {/* The space is for whoever reads the heading as text: the top bar, a screen reader. */}
          {`${t("shell.title")} `}
          <Link
            href={owner.href}
            title={t("room.back")}
            className="min-w-0 truncate rounded-sm font-semibold text-[color:color-mix(in_srgb,var(--aqt-fg)_72%,transparent)] outline-hidden transition-colors hover:text-[color:var(--aqt-fg)] focus-visible:ring-2 focus-visible:ring-ring"
          >
            {owner.name}
          </Link>
        </h1>
        <Badge hue={STATUS_COLOR[status]} voice="label" shape="pill" className="shrink-0">
          <StatusDot pulse={status === "live"} />
          {t(`shell.status.${status}`)}
        </Badge>
      </div>

      {/* No live region on the counters: they tick on their own. Only the
          connection state announces itself. */}
      {over ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-caption tabular-nums text-[color:var(--aqt-fg-muted)] md:ms-auto">
          {myIn != null && myIn > 0 ? (
            <span className="font-semibold text-[color:var(--aqt-teal)]">
              {t("shell.strip.myTurnIn", { count: myIn })}
            </span>
          ) : null}
          <span className="min-w-0 truncate">
            {seat === "captain" || seat === "captain_admin"
              ? t(`shell.seat.${seat}`, { team: myTeam?.name ?? "" })
              : t(`shell.seat.${seat}`)}
          </span>
          {status === "notStarted" ? (
            <span>
              {t("shell.admin.captainsOnline", { online: captains.online, total: captains.total })}
            </span>
          ) : (
            <span>{t("shell.pickTime", { seconds: board.session.pick_time_seconds })}</span>
          )}
          <span>{t("shell.viewers", { count: viewerCount(presence) })}</span>
          <ConnectionIndicator connectionState={connectionState} />
        </div>
      )}
    </div>
  );
}

/** Picks shown on each side of the one on the clock, while there are as many. */
const SIDE = 4;
/** By closeness to the clock: what a narrower stage keeps. */
const SEEN = [
  "",
  "",
  "@max-4xl:hidden",
  "@max-4xl:hidden",
  "@max-6xl:hidden",
  "@max-6xl:hidden",
  "@max-7xl:hidden",
  "@max-7xl:hidden"
];
const CARD_CLASS =
  "flex min-w-0 flex-1 flex-col justify-between gap-1.5 rounded-xl border bg-[color:color-mix(in_srgb,var(--aqt-card)_84%,transparent)] px-2.5 py-2.5 backdrop-blur-sm";

/** What was, what is, what comes: the pick on the clock between the last picks and the next teams. */
function PickTrain({
  board,
  gating,
  teamViews,
  autopickPreview,
  ontology
}: Readonly<DraftStageProps>) {
  const t = useTranslations("draftRedesign");
  const history = useMemo(() => pickHistory(board), [board]);
  const remaining = useMemo(() => remainingPicks(board), [board]);
  const playerById = useMemo(
    () => new Map(board.players.map((player) => [player.id, player])),
    [board.players]
  );
  // Before the start nobody is on the clock yet; the stage still names who opens.
  const head = remaining[0] ?? null;
  const ahead = remaining.slice(1);
  const pastCount = Math.min(history.length, Math.max(SIDE, SIDE * 2 - ahead.length));
  const past = history.slice(0, pastCount);
  const next = ahead.slice(0, SIDE * 2 - past.length);
  const closeness = new Map(
    [
      ...past.map((pick, index) => ({ id: pick.id, rank: index * 2 + 1 })),
      ...next.map((pick, index) => ({ id: pick.id, rank: index * 2 }))
    ]
      .sort((a, b) => a.rank - b.rank)
      .map(({ id }, index) => [id, SEEN[index]])
  );
  const teamName = (pick: DraftPick) =>
    teamViews.get(pick.draft_team_id)?.team.name ?? t("unknownTeam");
  const mineClass = (pick: DraftPick) =>
    pick.draft_team_id === gating.myTeamId
      ? "border-[color:color-mix(in_srgb,var(--aqt-teal)_55%,transparent)]"
      : "border-[color:var(--aqt-border)]";

  return (
    <div className="@container">
      <ol className="grid grid-cols-2 gap-2 @2xl:flex">
        {[...past].reverse().map((pick) => {
          const player =
            pick.picked_player_id == null ? undefined : playerById.get(pick.picked_player_id);
          return (
            <li key={pick.id} className={cn(CARD_CLASS, mineClass(pick), closeness.get(pick.id))}>
              <span className="flex h-5 items-center justify-between gap-2 whitespace-nowrap text-label tabular-nums text-[color:var(--aqt-fg-dim)]">
                {t("stage.pick", { n: pick.overall_no })}
                {pick.target_role && showsRoles(ontology) ? (
                  <PlayerRoleIcon role={roleOf(pick.target_role)} ontology={ontology} size={18} />
                ) : null}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 text-body font-semibold">
                  {player ? <PersonLabel display={player.display} tag="hidden" /> : "\u2014"}
                </span>
                <HandleLabel
                  handle={teamName(pick)}
                  className="text-caption text-[color:var(--aqt-fg-dim)]"
                  tagClassName="hidden"
                />
              </span>
            </li>
          );
        })}
        {head ? (
          <NowCard
            key={head.id}
            board={board}
            pick={head}
            view={teamViews.get(head.draft_team_id) ?? null}
            mine={head.draft_team_id === gating.myTeamId}
            autopickPreview={autopickPreview}
            ontology={ontology}
          />
        ) : null}
        {next.map((pick) => {
          const view = teamViews.get(pick.draft_team_id);
          const mine = pick.draft_team_id === gating.myTeamId;
          return (
            <li key={pick.id} className={cn(CARD_CLASS, mineClass(pick), closeness.get(pick.id))}>
              <span className="flex h-5 items-center justify-between gap-2 whitespace-nowrap text-label tabular-nums text-[color:var(--aqt-fg-dim)]">
                {t("stage.pick", { n: pick.overall_no })}
                {mine ? (
                  <span className="font-semibold text-[color:var(--aqt-teal)]">
                    {t("stage.you")}
                  </span>
                ) : null}
              </span>
              <HandleLabel
                handle={teamName(pick)}
                className={cn("text-body font-semibold", mine && "text-[color:var(--aqt-teal)]")}
                tagClassName="hidden"
              />
              {view ? <TeamSockets view={view} ontology={ontology} size={17} /> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The pick on the clock: the time, the team, the seats it has left. As tall without its note as with it: the board below must not move under a hand about to pick. */
function NowCard({
  board,
  pick,
  view,
  mine,
  autopickPreview,
  ontology
}: Readonly<{
  board: DraftBoard;
  pick: DraftPick;
  view: TeamView | null;
  mine: boolean;
  autopickPreview: DraftAutopickPreview | null;
  ontology: RoleOntology | null;
}>) {
  const t = useTranslations("draftRedesign");
  const { session, current_pick: current } = board;
  const paused = session.status === "paused";
  const face = useClockFace({
    pick: current,
    paused,
    totalSeconds: session.pick_time_seconds,
    overtimeSeconds: session.overtime_seconds,
    announce: mine
  });
  const label = !current
    ? t("shell.strip.firstPick")
    : mine
      ? t("shell.strip.myTurn")
      : t("shell.strip.picking");
  const autopickName =
    mine && autopickPreview
      ? board.players.find((player) => player.id === autopickPreview.player_id)?.display.name
      : undefined;
  let note: string | null = null;
  if (!current) note = t("stage.notStarted", { seconds: session.pick_time_seconds });
  else if (!paused && face.overtime)
    note = autopickName
      ? t("stage.overtimeAutopick", { player: autopickName })
      : t("stage.overtime");
  else if (!paused && mine)
    note = autopickName ? t("stage.mineAutopick", { player: autopickName }) : t("stage.mine");

  return (
    <li
      aria-current="step"
      className="relative isolate order-first col-span-2 flex min-h-[9.125rem] min-w-0 flex-col justify-between gap-2.5 overflow-hidden rounded-xl border bg-[color:var(--aqt-card)] px-4 pb-4 pt-3 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300 @2xl:order-none @2xl:w-[25rem] @2xl:shrink-0"
      style={{
        borderColor: tint(face.tone, 55),
        backgroundImage: `linear-gradient(100deg, ${tint(face.tone, 18)}, transparent 72%)`
      }}
    >
      <div className="flex items-baseline justify-between gap-3 text-caption">
        <span className="font-semibold" style={{ color: face.tone }}>
          {label}
        </span>
        <span className="whitespace-nowrap tabular-nums text-[color:var(--aqt-fg-muted)]">
          {t("shell.strip.pick", { pick: pick.overall_no, total: board.picks.length })}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-4">
        <span
          role="timer"
          aria-label={face.label}
          className={cn(
            "shrink-0 font-display text-display font-bold leading-none tabular-nums tracking-tight",
            face.urgent && !paused && "animate-pulse motion-reduce:animate-none"
          )}
          style={{ color: current ? face.tone : "var(--aqt-fg-muted)" }}
        >
          {face.text}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <HandleLabel
            handle={view?.team.name ?? t("unknownTeam")}
            title={view?.team.name}
            className="font-display text-title font-bold leading-tight"
          />
          {view ? <TeamSockets view={view} ontology={ontology} /> : null}
        </span>
      </div>
      {note ? <p className="text-caption text-[color:var(--aqt-fg-muted)]">{note}</p> : null}
      <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-[color:var(--aqt-overlay-3)]">
        <span
          className="block h-full transition-[width] duration-200 ease-linear motion-reduce:transition-none"
          style={{ width: `${face.frac * 100}%`, background: face.tone }}
        />
      </span>
      <ClockAnnouncements announcement={face.announcement} phase={face.phase} />
    </li>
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
      className="flex gap-2.5 md:gap-4 [@media(max-height:760px)]:hidden"
    >
      {rounds.map((round) => {
        const picks = roundPicks(board, round);
        return (
          <div key={round} className="min-w-0" style={{ flex: `${picks.length} 1 0%` }}>
            <span
              className={cn(
                "block truncate text-label",
                round === live
                  ? "font-semibold text-[color:var(--aqt-fg)]"
                  : "text-[color:var(--aqt-fg-dim)]"
              )}
            >
              {t("stage.round", { n: round })}
            </span>
            <span className="mt-1.5 flex gap-px md:gap-0.5">
              {picks.map((pick) => (
                <span
                  key={pick.id}
                  title={title(pick)}
                  className="h-2 min-w-0 flex-1 rounded-[2px]"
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
