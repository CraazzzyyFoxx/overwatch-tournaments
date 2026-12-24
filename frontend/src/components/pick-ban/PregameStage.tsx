"use client";

import type { ReactNode } from "react";
import { Ban, Check, ChevronRight, Hourglass, Lock, Shield, Shuffle } from "lucide-react";
import { useTranslations } from "next-intl";

import { EncounterCrumbs } from "@/components/match/EncounterCrumbs";
import { HEADER_TOP, SIDE_TEXT } from "@/components/match/EncounterAtoms";
import { MapArt } from "@/components/match/MapArt";
import { SeriesBoard } from "@/components/match/SeriesBoard";
import { PickBanCountdown } from "@/components/pick-ban/PickBanCountdown";
import type { PickBanItemLike } from "@/components/pick-ban/PickBanGrid";
import { PickBanItemThumb } from "@/components/pick-ban/PickBanItemThumb";
import {
  CHARACTER_PICK_BAN_KIND,
  isSessionActive,
  seatName,
  stepDeadlineMs,
  stepSubmissions,
  stepSummary,
  type PickBanSeat
} from "@/components/pick-ban/pick-ban-model";
import { BackLink } from "@/components/site/BackLink";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { tint } from "@/lib/colors";
import { duelSeats, type Duel } from "@/lib/encounter/seats";
import { cn } from "@/lib/utils";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";
import type { PickBanKind, PickBanResolvedStep, PickBanState } from "@/types/tournament.types";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

import type { PregameLoopState, PregamePhase, PregameSeriesMap } from "./pregameRoom.model";

interface PregameStageProps {
  encounter: Encounter | Pick<Encounter, "teams" | "best_of" | "name" | "result_status">;
  loop: PregameLoopState;
  /** The kind in play: its state carries the step on the clock. */
  kind: PickBanKind;
  /** The maps the series has named, in play order. */
  series: PregameSeriesMap[];
  /** The heroes each map was played without, by its position. */
  bans: ReadonlyMap<number, readonly PregameStageItem[]>;
  /** Wins over the confirmed games; null for a payload that carries none, where the encounter's own standing serves. */
  seriesScore: Duel<number> | null;
  viewerTeamId: number | null;
  seats: PickBanSeat[];
  itemsById: Record<number, PickBanItemLike | undefined>;
  /** Side labels in `state.sides` order: a side step's item is an index into them. */
  sideLabels: string[];
  /** The map being played, as the room names it; null until the round has one. */
  playing: { name: string; picture: string | null } | null;
  /** What the room waits for when no step is on the clock; `action` is the viewer's own way to move it on. */
  notice: {
    title: string;
    hint?: string;
    action?: ReactNode;
    /** It waits for the viewer. */ yours?: boolean;
  } | null;
  /** The room's own buttons: line-ups, the log. */
  actions: ReactNode;
  /** A scrim belongs to no tournament a reader could open. */
  scrim: boolean;
  /** The page the room was opened from. */
  returnTo?: string;
  backdrop?: boolean;
}

interface PregameStageItem {
  itemId: number;
  name: string;
  item: PickBanItemLike | undefined;
}

/** Where the series stands: the score, every map of it, and what the room is waiting for right now. */
export function PregameStage(props: Readonly<PregameStageProps>) {
  const { encounter, loop, series, seriesScore, playing, actions, scrim, returnTo } = props;
  const t = useTranslations("pickBan.room");
  const tMatch = useTranslations("encounters");
  const [one, two] = duelSeats(encounter.teams);
  // The room's own count of the maps, until the result is official: that one may have been filed or corrected past it.
  const official = encounter.result_status === "confirmed";
  const standing: Duel<number> = { one: one?.score ?? 0, two: two?.score ?? 0 };
  const score = official ? standing : (seriesScore ?? standing);
  const picture =
    playing?.picture ??
    [...series].reverse().find((map) => map.item?.image_path)?.item?.image_path ??
    ("tournament" in encounter ? encounter.tournament?.cover_image_url : null);

  return (
    <>
      {props.backdrop !== false && <ObjectBackdrop src={picture} kind="field" />}
      <header
        data-over-art={props.backdrop !== false ? "" : undefined}
        className="grid grid-cols-[minmax(0,1fr)] gap-4"
      >
        {(returnTo || actions || scrim || "tournament" in encounter) && (
          <div className={cn(HEADER_TOP, "flex-nowrap")}>
            <div className="flex min-w-0 items-center gap-x-2 gap-y-1 text-ui md:flex-wrap text-[color:var(--aqt-fg-muted)]">
              {returnTo && (
                <BackLink href={returnTo} className="me-2">
                  {t("back")}
                </BackLink>
              )}
              {scrim ? (
                <>
                  <span className="min-w-0 truncate font-semibold text-[color:var(--aqt-fg)]">
                    {encounter.name}
                  </span>
                  <span aria-hidden className="opacity-45">
                    ·
                  </span>
                  {tMatch("bestOfShort", { count: encounter.best_of })}
                </>
              ) : (
                "tournament" in encounter && <EncounterCrumbs encounter={encounter} compact />
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">{actions}</div>
          </div>
        )}
        <h1 className="sr-only">
          {`${t("title")}: ${tMatch("detail.heroTitle", { first: one?.name ?? t("tbd"), second: two?.name ?? t("tbd") })}`}
        </h1>
        <SeriesBoard
          seats={[one, two]}
          score={score}
          lines={{
            one: <SeatLine seat={one} slot={1} {...props} />,
            two: <SeatLine seat={two} slot={2} {...props} />
          }}
        >
          {official || loop.phase === "done" ? (
            <p className="text-center text-caption text-[color:var(--aqt-fg-muted)] md:text-body">
              {(loop.phase === "done" ? props.notice?.title : null) ?? t("stage.over")}
            </p>
          ) : null}
        </SeriesBoard>
        {/* A finished series is its maps, each with its score and bans: the page below shows them once. */}
        {loop.phase === "done" ? null : <SeriesTrain {...props} />}
      </header>
    </>
  );
}

/** A side's seed and what it owes the room now: its captain's word, or the choice on the clock. */
function SeatLine({
  seat,
  slot,
  loop,
  kind
}: Readonly<{ seat: EncounterTeam | null; slot: 1 | 2 } & PregameStageProps>) {
  const t = useTranslations("pickBan.room");
  if (seat == null) return null;
  const state = loop.statesByKind[kind];
  const mark = (icon: ReactNode, text: string, tone?: string) => (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", tone)}>
      {icon}
      {text}
    </span>
  );

  let status: ReactNode = null;
  if (loop.waitingOnReadiness) {
    status =
      state.readiness[String(seat.id)] === true
        ? mark(
            <Check className="size-3.5" aria-hidden />,
            t("ready.stateReady"),
            "text-[color:var(--aqt-positive)]"
          )
        : mark(<Hourglass className="size-3.5" aria-hidden />, t("ready.statePending"));
  } else if (
    loop.phase !== "report" &&
    isSessionActive(state.session) &&
    !state.is_complete &&
    state.session?.paused_at == null
  ) {
    if (state.acting_team_ids.includes(seat.id)) {
      status = mark(<StatusDot pulse />, t("stage.acting"), cn("font-semibold", SIDE_TEXT[slot]));
    } else if (state.step_progress?.[String(seat.id)]?.locked) {
      status = mark(
        <Lock className="size-3.5" aria-hidden />,
        t("stage.locked"),
        "text-[color:var(--aqt-positive)]"
      );
    }
  }
  if (seat.seed == null && status == null) return null;
  return (
    <span
      data-seat-state={slot}
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5", slot === 2 && "justify-end")}
    >
      {seat.seed != null ? (
        <span className="whitespace-nowrap">{`${t("board.seed")} ${seat.seed}`}</span>
      ) : null}
      {status}
    </span>
  );
}

const TRAIN_CARD =
  "relative isolate flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-xl border px-3.5 py-3";

/** Every map of the series as one row: what was played, what is being decided now, what is left. */
function SeriesTrain(props: Readonly<PregameStageProps>) {
  const { encounter, loop, series, bans } = props;
  const t = useTranslations("pickBan.room");
  const bestOf = encounter.best_of ?? 0;
  const now = loop.round ?? 1;
  const length = Math.max(bestOf, series.length, now);
  // An odd series ends as soon as it is won; an even one plays every map.
  const sure = bestOf % 2 === 1 ? Math.floor(bestOf / 2) + 1 : bestOf;
  return (
    <ol aria-label={t("series.label")} className="grid grid-cols-2 gap-2 md:flex">
      {Array.from({ length }, (_, index) => {
        const position = index + 1;
        if (position === now) return <NowCard key="now" {...props} position={position} />;
        const map = series.find((entry) => entry.round === position);
        const off = bans.get(position) ?? [];
        return (
          <li
            key={position}
            data-series-map={map?.state ?? "unnamed"}
            className={cn(
              TRAIN_CARD,
              "max-md:gap-1 max-md:py-2 md:w-48 md:min-w-28 md:shrink",
              map
                ? "border-[color:var(--aqt-border)]"
                : "border-dashed border-[color:var(--aqt-border-2)]"
            )}
          >
            {map?.item?.image_path ? (
              <MapArt src={map.item.image_path} dim={map.state !== "played"} />
            ) : null}
            <span className="flex h-6 items-center justify-between gap-2">
              <span className="whitespace-nowrap text-label text-[color:var(--aqt-fg-muted)]">
                {t("stage.map", { n: position })}
                {map?.state === "upcoming" ? (
                  <span className="sr-only">{`, ${t("series.upcoming")}`}</span>
                ) : null}
              </span>
              {map?.score != null ? (
                <span className="font-display text-title font-bold leading-none tabular-nums">
                  <span className={SIDE_TEXT[1]}>{map.score.one}</span>
                  <span className="text-[color:var(--aqt-fg-dim)]">:</span>
                  <span className={SIDE_TEXT[2]}>{map.score.two}</span>
                </span>
              ) : null}
            </span>
            <span className="flex min-w-0 flex-col gap-1.5">
              <span
                title={map?.name}
                className={cn(
                  "truncate",
                  map ? "text-body font-semibold" : "text-caption text-[color:var(--aqt-fg-dim)]"
                )}
              >
                {map?.name ?? t(position > sure ? "stage.ifNeeded" : "stage.notPicked")}
              </span>
              {off.length > 0 ? (
                <span className="flex min-w-0 items-center gap-1.5 max-md:hidden">
                  <Ban className="size-3.5 shrink-0 text-[color:var(--aqt-rose)]" aria-hidden />
                  <span className="sr-only">{t("phase.hero")}</span>
                  <Faces items={off} kind={CHARACTER_PICK_BAN_KIND} />
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Items at a glance, each named in its title. */
function Faces({
  items,
  kind
}: Readonly<{ items: readonly PregameStageItem[]; kind: PickBanKind }>) {
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {items.map((entry, index) => (
        <PickBanItemThumb
          key={`${entry.itemId}-${index}`}
          kind={kind}
          item={entry.item}
          name={entry.name}
          size={22}
        />
      ))}
    </span>
  );
}

/** The map the room is on: which of the round's phases it is in, whose choice it is and for how long. */
function NowCard({ position, ...props }: Readonly<{ position: number } & PregameStageProps>) {
  const { loop, kind, playing, notice, viewerTeamId } = props;
  const t = useTranslations("pickBan.room");
  const state = loop.statesByKind[kind];
  const paused = state.session?.paused_at != null;
  const mine =
    notice != null
      ? notice.yours === true
      : !paused && viewerTeamId != null && state.acting_team_ids.includes(viewerTeamId);
  const tone = paused ? "var(--aqt-amber)" : mine ? "var(--aqt-teal)" : "var(--aqt-fg-muted)";

  return (
    <li
      aria-current="step"
      data-series-map="now"
      className={cn(
        TRAIN_CARD,
        "order-first col-span-2 bg-[color:var(--aqt-card)] px-4 pb-4 md:order-none md:min-w-[26rem] md:flex-1"
      )}
      style={{
        borderColor: tint(tone, 50),
        backgroundImage: playing?.picture
          ? undefined
          : `linear-gradient(100deg, ${tint(tone, 14)}, transparent 60%)`
      }}
    >
      {playing?.picture ? <MapArt src={playing.picture} dim={loop.phase !== "report"} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-caption">
        <span className="min-w-0 truncate font-semibold">
          {t("stage.map", { n: position })}
          {playing != null && notice?.title !== playing.name ? ` · ${playing.name}` : null}
        </span>
        <PhaseTrail phases={loop.phases} active={loop.phase} />
      </div>
      {notice != null ? (
        <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="font-display text-title font-bold leading-tight md:text-headline">
              {notice.title}
            </p>
            {notice.hint ? (
              <p className="mt-1 max-w-prose text-body text-[color:var(--aqt-fg-muted)]">
                {notice.hint}
              </p>
            ) : null}
          </div>
          {notice.action}
        </div>
      ) : (
        <StepNow {...props} state={state} mine={mine} paused={paused} />
      )}
    </li>
  );
}

/** The round's phases in order, the live one named in full strength. */
function PhaseTrail({
  phases,
  active
}: Readonly<{ phases: PregameLoopState["phases"]; active: PregamePhase }>) {
  const t = useTranslations("pickBan.room");
  const reached = phases.indexOf(active as (typeof phases)[number]);
  if (phases.length < 2) return null;
  return (
    <ol aria-label={t("phase.rail")} className="flex flex-wrap items-center gap-x-1.5">
      {phases.map((phase, index) => {
        const current = phase === active;
        const done = index < reached;
        return (
          <li
            key={phase}
            aria-current={current ? "step" : undefined}
            className={cn(
              "flex items-center gap-1.5 whitespace-nowrap",
              current
                ? "font-semibold"
                : cn(
                    "max-md:hidden",
                    done ? "text-[color:var(--aqt-fg-muted)]" : "text-[color:var(--aqt-fg-dim)]"
                  )
            )}
          >
            {index > 0 ? (
              <ChevronRight
                className="size-3.5 shrink-0 text-[color:var(--aqt-fg-faint)] max-md:hidden"
                aria-hidden
              />
            ) : null}
            {done ? (
              <Check className="size-3.5 shrink-0 text-[color:var(--aqt-positive)]" aria-hidden />
            ) : null}
            {t(`phase.${phase}`)}
            <span className="sr-only">
              {`, ${current ? t("phase.current") : done ? t("phase.done") : t("phase.next")}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The step on the clock: the time, the choice, who makes it, and the round's other steps around it. */
function StepNow({
  loop,
  kind,
  seats,
  itemsById,
  sideLabels,
  state,
  mine,
  paused
}: Readonly<PregameStageProps & { state: PickBanState; mine: boolean; paused: boolean }>) {
  const t = useTranslations("pickBan.room");
  const step = state.current_step;
  const deadline = stepDeadlineMs(state);
  const chooser = state.session?.awaiting_choice ? state.session.pending_chooser_team_id : null;
  const acting = state.acting_team_ids;
  const solo = chooser ?? (acting.length === 1 ? acting[0] : null);
  const slot = seats.find((seat) => seat.id === solo)?.slot;

  const what =
    chooser != null
      ? t("stage.opener")
      : step != null
        ? t(`stage.what.${kind}.${step.action}`)
        : null;
  const who = paused
    ? t("pausedBanner")
    : mine
      ? t("captain.yourTurn")
      : solo != null
        ? seatName(seats, solo)
        : step != null && stepSummary(step).system
          ? t("deciderResolving")
          : acting.length > 1
            ? t("stage.both")
            : step != null
              ? t("turnRevealing")
              : t("completedBanner");

  return (
    <>
      <div className="flex min-w-0 items-center gap-4">
        {deadline != null && step?.timer_seconds != null ? (
          <PickBanCountdown deadline={deadline} totalSeconds={step.timer_seconds} size="stage" />
        ) : null}
        <div className="min-w-0">
          {what != null ? (
            <p className="text-caption text-[color:var(--aqt-fg-muted)]">
              {what}
              {step != null && chooser == null ? <StepTerms step={step} /> : null}
            </p>
          ) : null}
          <p
            className={cn(
              "font-display text-title font-bold leading-tight wrap-anywhere md:text-headline",
              paused
                ? "text-[color:var(--aqt-amber)]"
                : mine
                  ? "text-[color:var(--aqt-teal)]"
                  : slot != null && SIDE_TEXT[slot === 1 ? 1 : 2]
            )}
          >
            {who}
          </p>
        </div>
      </div>
      <RoundSteps
        kind={kind}
        state={state}
        round={loop.round}
        seats={seats}
        itemsById={itemsById}
        sideLabels={sideLabels}
      />
    </>
  );
}

/** What makes the step unlike a plain one: how many items, blind or open, per opponent player, for how long. */
function StepTerms({ step }: Readonly<{ step: PickBanResolvedStep }>) {
  const t = useTranslations("pickBan.room");
  const summary = stepSummary(step);
  const terms = [
    summary.count != null ? t("step.count", { n: summary.count }) : null,
    summary.blind ? t("step.blind") : null,
    summary.targeted ? t("step.targeted") : null,
    summary.lifetime === "series"
      ? t("step.lifetimeSeries")
      : summary.lifetime != null
        ? t("step.lifetime", { n: summary.lifetime })
        : null
  ].filter(Boolean);
  return terms.length > 0 ? <span>{`, ${terms.join(", ")}`}</span> : null;
}

const ACTION_ICON = { ban: Ban, protect: Shield, pick: Check, decider: Shuffle } as const;
const ACTION_TONE: Partial<Record<PickBanResolvedStep["action"], string>> = {
  ban: "text-[color:var(--aqt-rose)]",
  protect: "text-[color:var(--aqt-amber)]",
  pick: "text-[color:var(--aqt-positive)]"
};

/** The steps of the round as one line: what each side took, who is choosing, who comes next. */
function RoundSteps({
  kind,
  state,
  round,
  seats,
  itemsById,
  sideLabels
}: Readonly<{
  kind: PickBanKind;
  state: PickBanState;
  round: number | null;
  seats: PickBanSeat[];
  itemsById: Record<number, PickBanItemLike | undefined>;
  sideLabels: string[];
}>) {
  const t = useTranslations("pickBan.room");
  const live = state.current_round ?? round;
  const steps = state.sequence.filter((step) => step.round == null || step.round === live);
  // One step is already said by the line above it.
  if (steps.length < 2) return null;

  return (
    <ol
      aria-label={t("steps.title")}
      className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-caption"
    >
      {steps.map((step, index) => {
        const summary = stepSummary(step);
        const current = !state.is_complete && state.current_step_index === step.index;
        const done =
          state.is_complete ||
          (state.current_step_index != null && step.index < state.current_step_index);
        // A blind step says nothing until it reveals; an open one is public as it goes.
        const taken = stepSubmissions(state.submissions, step.index).filter(
          (submission) =>
            submission.items.length > 0 && (submission.state === "revealed" || !step.blind)
        );
        const Icon = ACTION_ICON[step.action as keyof typeof ACTION_ICON];
        const shape = summary.system ? "system" : summary.actors.length > 1 ? "both" : "side";
        const headline =
          step.action === "decider"
            ? t(`stage.what.${kind}.decider`)
            : t(`step.${shape}.${step.action}`, {
                team: summary.actors.length === 1 ? seatName(seats, summary.actors[0]) : ""
              });
        return (
          <li
            key={step.index}
            data-pick-ban-step={step.index}
            aria-current={current ? "step" : undefined}
            className="flex min-w-0 items-center gap-1"
          >
            {index > 0 ? (
              <ChevronRight
                className="size-3.5 shrink-0 text-[color:var(--aqt-fg-faint)] max-md:hidden"
                aria-hidden
              />
            ) : null}
            <span
              className={cn(
                "flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1",
                current
                  ? "bg-[color:var(--aqt-overlay-3)] font-semibold"
                  : done
                    ? "text-[color:var(--aqt-fg-muted)]"
                    : "text-[color:var(--aqt-fg-dim)]"
              )}
            >
              <span className="sr-only">
                {`${done ? t("steps.done") : current ? t("steps.current") : t("steps.pending")}: `}
              </span>
              {done && taken.length > 0 ? (
                taken.map((submission) => {
                  const slot = seats.find((seat) => seat.id === submission.encounter_team_id)?.slot;
                  const only = submission.items.length === 1 ? submission.items[0] : null;
                  const name = (itemId: number) =>
                    step.action === "side_pick"
                      ? (sideLabels[itemId] ?? `#${itemId}`)
                      : (itemsById[itemId]?.name ?? t(`${kind}.itemNumber`, { id: itemId }));
                  return (
                    <span
                      key={submission.encounter_team_id}
                      className="flex min-w-0 items-center gap-1.5"
                    >
                      <span
                        className={cn(
                          "max-w-40 truncate",
                          slot != null && SIDE_TEXT[slot === 1 ? 1 : 2]
                        )}
                      >
                        {summary.system || slot == null
                          ? headline
                          : seatName(seats, submission.encounter_team_id)}
                      </span>
                      {Icon ? (
                        <Icon
                          className={cn("size-3.5 shrink-0", ACTION_TONE[step.action])}
                          aria-hidden
                        />
                      ) : null}
                      {step.action === "side_pick" ? null : (
                        <Faces
                          kind={kind}
                          items={submission.items.map((item) => ({
                            itemId: item.item_id,
                            name: name(item.item_id),
                            item: itemsById[item.item_id]
                          }))}
                        />
                      )}
                      {only != null ? (
                        <span className="truncate text-[color:var(--aqt-fg)]">
                          {name(only.item_id)}
                        </span>
                      ) : null}
                    </span>
                  );
                })
              ) : (
                <>
                  {current ? <StatusDot pulse /> : null}
                  <span title={step.action === "decider" ? t("steps.deciderHint") : undefined}>
                    {headline}
                  </span>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
