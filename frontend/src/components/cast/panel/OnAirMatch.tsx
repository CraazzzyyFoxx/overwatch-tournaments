"use client";

import { useTranslations } from "next-intl";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import type { CastData } from "@/hooks/cast/useCastData";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { useCastStyle } from "@/hooks/cast/useCastStyle";
import { castPalette } from "@/lib/cast/palette";
import { castFormat } from "@/lib/cast/placeholders";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastSide } from "@/types/cast.types";

import { CastButton } from "./CastButton";
import { LobbyCall } from "./LobbyCall";
import { isOver, lastMarked, markFor, type AirMatch } from "./model";
import { NextStep } from "./NextStep";
import type { Step } from "./steps";
import type { AutopilotChoice } from "./useAutopilot";

const SIDES = ["a", "b"] as const satisfies readonly CastSide[];

/** The two teams in the colours the scenes give them; a match that is not on air yet has no score. */
export function MatchTeams({
  state,
  match,
  brand
}: Readonly<{ state: ReceivedCastState; match: AirMatch; brand: CastData["workspace"]["color"] }>) {
  const t = useTranslations("cast.panel");
  const tRender = useTranslations("cast.render");
  const style = useCastStyle(state);
  const { teams, score } = match;
  const { colors, theme } = style?.document ?? TEMPLATE_DOCUMENT;
  const palette = castPalette(
    colors,
    { a: teams.a.captainHeroColor, b: teams.b.captainHeroColor, event: brand },
    null,
    theme
  );
  const current = match.games.find((game) => game.state === "current");
  const facts = [match.round, castFormat(match.bestOf, tRender)];
  if (!match.upNext) facts.push(current ? t("onAir.map", { map: current.position }) : t("onAir.over"), current?.mapName ?? "");
  const line = facts.filter(Boolean).join(", ");

  return (
    <div>
      <p className="mb-2 text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere">
        {match.upNext ? t("step.next", { facts: line }) : line}
      </p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 font-display font-black">
        <p className="text-ui wrap-anywhere min-[360px]:text-heading" style={{ color: palette.a.main }}>
          {teams.a.name}
        </p>
        <p className="aqt-tnum text-display leading-none">
          {match.upNext ? null : (
            <>
              <span style={{ color: palette.a.main }}>{score.a}</span>
              <span className="px-1 text-[color:var(--aqt-fg-dim)]">:</span>
              <span style={{ color: palette.b.main }}>{score.b}</span>
            </>
          )}
        </p>
        <p className="text-right text-ui wrap-anywhere min-[360px]:text-heading" style={{ color: palette.b.main }}>
          {teams.b.name}
        </p>
      </div>
    </div>
  );
}

/** The match on air, read through the very data the scenes draw, so the panel and the stream agree. */
export function OnAirMatch({
  state,
  match,
  brand,
  finished,
  step,
  autopilot
}: Readonly<{
  state: ReceivedCastState;
  /** `null` until it is read. */
  match: AirMatch | null;
  brand: CastData["workspace"]["color"];
  finished: boolean;
  step: Step;
  autopilot: AutopilotChoice;
}>) {
  const t = useTranslations("cast.panel.onAir");
  const workspaceId = state.workspace_id;
  if (!match) return <Skeleton className="h-52 w-full" />;

  const { teams, score } = match;
  const over = isOver(match);
  // Once the official result is in, no mark counts any more.
  const marked = finished ? null : lastMarked(match);

  return (
    <section aria-label={t("score", { a: teams.a.name, scoreA: score.a, b: teams.b.name, scoreB: score.b })}>
      <MatchTeams state={state} match={match} brand={brand} />
      <NextStep state={state} onAirId={match.encounterId} step={step} autopilot={autopilot} className="mt-4" />
      {over ? null : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {SIDES.map((side) => {
            const mark = finished ? null : markFor(match, side);
            return (
              <CastButton
                key={side}
                workspaceId={workspaceId}
                update={{ mark: mark ?? undefined }}
                disabled={mark === null}
                aria-label={t("markFor", { team: teams[side].name })}
              >
                {t("mark")}
              </CastButton>
            );
          })}
        </div>
      )}
      {marked === null ? null : (
        <p role="status" className="mt-3 text-caption text-[color:var(--aqt-fg-muted)]">
          {t("marked", { map: marked })}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2 [&>:last-child:nth-child(odd)]:col-span-2">
        {marked === null ? null : (
          <CastButton workspaceId={workspaceId} update={{ mark: { encounter_id: match.encounterId, position: marked, team_id: null } }}>
            {t("undo")}
          </CastButton>
        )}
        {over ? <EndMatch workspaceId={workspaceId} encounterId={match.encounterId} /> : null}
        <CastButton workspaceId={workspaceId} update={{ swapped: !state.swapped }}>
          {t("swap")}
        </CastButton>
      </div>
      {finished ? null : (
        <LobbyCall
          state={state}
          encounterId={match.encounterId}
          started={match.games.some((game) => game.state === "done")}
          className="mt-4"
        />
      )}
    </section>
  );
}

/** Beside the score once the series is over; before that away from it, where nobody presses it by accident. */
export function EndMatch({
  workspaceId,
  encounterId,
  className
}: Readonly<{ workspaceId: number; encounterId: number; className?: string }>) {
  const t = useTranslations("cast.panel.onAir");
  return (
    <CastButton workspaceId={workspaceId} update={{ encounter_id: null, seen_encounter_id: encounterId }} className={className}>
      {t("end")}
    </CastButton>
  );
}
