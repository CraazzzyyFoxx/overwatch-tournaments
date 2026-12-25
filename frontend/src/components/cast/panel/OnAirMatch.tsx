"use client";

import { useTranslations } from "next-intl";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { castSourceOf, useCastData, type CastNeed } from "@/hooks/cast/useCastData";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { useCastStyle } from "@/hooks/cast/useCastStyle";
import { castPalette } from "@/lib/cast/palette";
import { castFormat } from "@/lib/cast/placeholders";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastSide } from "@/types/cast.types";

import { CastButton } from "./CastButton";
import { LobbyCall } from "./LobbyCall";
import { lastMarked, markFor } from "./model";

const SIDES = ["a", "b"] as const satisfies readonly CastSide[];

const NEEDS: readonly CastNeed[] = ["series"];

/** The match on air, read through the very data the scenes draw, so the panel and the stream agree. */
export function OnAirMatch({
  state,
  finished
}: Readonly<{ state: ReceivedCastState; finished: boolean }>) {
  const t = useTranslations("cast.panel.onAir");
  const tRender = useTranslations("cast.render");
  const workspaceId = state.workspace_id;
  const { data } = useCastData(castSourceOf(state), NEEDS);
  const style = useCastStyle(state);

  const match = data?.match;
  // The last snapshot stays while the next match loads: its buttons would score the wrong one.
  if (!match || match.encounterId !== state.encounter_id) return <Skeleton className="h-52 w-full" />;

  const { teams, score } = match;
  const palette = castPalette((style?.document ?? TEMPLATE_DOCUMENT).colors, {
    a: teams.a.captainHeroColor,
    b: teams.b.captainHeroColor,
    event: data.workspace.color
  });
  const current = match.games.find((game) => game.state === "current");
  // Once the official result is in, no mark counts any more.
  const marked = finished ? null : lastMarked(match);
  const facts = [
    match.round,
    castFormat(match.bestOf, tRender),
    current ? t("map", { map: current.position }) : t("over"),
    current?.mapName
  ].filter(Boolean);

  return (
    <section aria-label={t("score", { a: teams.a.name, scoreA: score.a, b: teams.b.name, scoreB: score.b })}>
      <p className="mb-2 text-caption text-[color:var(--aqt-fg-muted)] wrap-anywhere">{facts.join(", ")}</p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 font-display font-black">
        <p className="text-ui wrap-anywhere min-[360px]:text-heading" style={{ color: palette.a.main }}>
          {teams.a.name}
        </p>
        <p className="aqt-tnum text-display leading-none">
          <span style={{ color: palette.a.main }}>{score.a}</span>
          <span className="px-1 text-[color:var(--aqt-fg-dim)]">:</span>
          <span style={{ color: palette.b.main }}>{score.b}</span>
        </p>
        <p className="text-right text-ui wrap-anywhere min-[360px]:text-heading" style={{ color: palette.b.main }}>
          {teams.b.name}
        </p>
      </div>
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
      {marked === null ? null : (
        <p role="status" className="mt-3 text-caption text-[color:var(--aqt-fg-muted)]">
          {t("marked", { map: marked })}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        {marked === null ? null : (
          <CastButton workspaceId={workspaceId} update={{ mark: { encounter_id: match.encounterId, position: marked, team_id: null } }}>
            {t("undo")}
          </CastButton>
        )}
        <CastButton
          workspaceId={workspaceId}
          update={{ swapped: !state.swapped }}
          className={marked === null ? "col-span-2" : undefined}
        >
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
