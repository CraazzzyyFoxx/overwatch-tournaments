import { useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";

import { BracketCanvas } from "@/components/bracket/BracketCanvas";
import type { BracketLayout } from "@/components/bracket/layout";
import type { CastBracketData } from "@/hooks/cast/useCastData";
import { bracketNameSize, bracketWindow } from "@/lib/cast/bracket-window";
import { cn } from "@/lib/utils";
import type { CastBracketLayer, CastSide } from "@/types/cast.types";

import { bracketLook } from "./bracket-look";
import styles from "./BracketLayer.module.css";
import { LayerFrame } from "./LayerFrame";
import { StandingsTable } from "./StandingsTable";
import { fontFamily, LEAN_DEGREES, useCastRender } from "./render-context";

/** Below this share of its size a long name is cut instead of shrunk. */
const NAME_FLOOR = 0.7;

/** The stage being shown: the site's own bracket, or its table when it has none. */
export function BracketLayer({ layer }: Readonly<{ layer: CastBracketLayer }>) {
  const bracket = useCastRender().data?.bracket;
  if (!bracket || (bracket.layout ? bracket.layout.nodes : bracket.groups).length === 0) return null;
  return (
    <LayerFrame layer={layer}>
      {bracket.layout ? (
        <Bracket layer={layer} bracket={bracket} layout={bracket.layout} />
      ) : (
        <StandingsTable layer={layer} bracket={bracket} />
      )}
    </LayerFrame>
  );
}

function Bracket({
  layer,
  bracket: { air, teams },
  layout
}: Readonly<{ layer: CastBracketLayer; bracket: CastBracketData; layout: BracketLayout }>) {
  const { data, palette, assets } = useCastRender();
  const { style } = layer;
  const shownId = air.encounterId ?? air.nextEncounterId;
  const window = useMemo(
    () => bracketWindow(layout, { w: layer.w, h: layer.h }, shownId, style.size),
    [layout, layer.w, layer.h, shownId, style.size]
  );
  const look = useMemo(() => bracketLook(layer, palette, assets), [layer, palette, assets]);
  const score = data?.match?.encounterId === air.encounterId ? data?.match?.score : undefined;
  const drawn = useMemo(
    () => (score ? withScore(window.layout, air.encounterId, teams, score) : window.layout),
    [window.layout, air.encounterId, teams, score]
  );

  const root = useRef<HTMLDivElement>(null);
  // After every render: names, their size and the fonts all move the measure.
  useLayoutEffect(() => {
    if (style.fit === "shrink") shrinkNames(root.current!);
  });

  const variables = {
    "--cast-ink": look.ink,
    "--cast-size": `${bracketNameSize(style.size)}px`,
    "--cast-strong": Math.min(900, Math.max(700, style.weight + 200)),
    "--cast-spacing": `${style.spacing}px`,
    "--cast-shadow": style.shadow ? "0 1px 3px rgb(0 0 0 / 0.65)" : "none",
    "--cast-lean": style.lean ? `skewX(-${LEAN_DEGREES}deg)` : "none",
    "--cast-card": look.card,
    "--cast-card-image": look.cardImage,
    "--cast-live-image": look.liveImage ?? "none",
    "--cast-live-ink": look.liveInk,
    "--cast-strip": look.strip?.fill,
    "--cast-strip-ink": look.strip?.ink,
    "--cast-score": look.score.fill,
    "--cast-score-ink": look.score.ink,
    "--cast-winner": look.winner.fill,
    "--cast-winner-ink": look.winner.ink,
    "--cast-loser": layer.loser_opacity,
    "--cast-lines": look.lines,
    "--cast-rounds": look.rounds ?? "transparent",
    "--cast-rounds-ink": look.roundsInk,
    "--cast-a": look.sides.a.fill,
    "--cast-a-ink": look.sides.a.ink,
    "--cast-b": look.sides.b.fill,
    "--cast-b-ink": look.sides.b.ink
  } as CSSProperties;

  return (
    <div
      ref={root}
      className={cn(
        styles.tree,
        style.uppercase && styles.uppercase,
        !look.strip && styles.noStrip,
        !layer.footer && styles.noFooter,
        !look.rounds && styles.noRounds,
        look.rounds === "transparent" && styles.bareRounds,
        layer.paths && styles.paths,
        // Of the two marks only one is the match the teams' colours belong to.
        air.encounterId !== null ? styles.onAir : styles.upNext,
        look.liveImage && styles.livePicture
      )}
      style={{
        ...variables,
        position: "absolute",
        left: (layer.w - drawn.width * window.scale) / 2,
        top: 0,
        fontFamily: fontFamily(style.font),
        fontWeight: style.weight
      }}
    >
      <BracketCanvas still layout={drawn} scale={window.scale} air={air} sides={teams} />
    </div>
  );
}

/** The score of the broadcast may be a map ahead of the bracket's: one screen never says both. */
function withScore(
  layout: BracketLayout,
  encounterId: number | null,
  teams: Record<CastSide, number | null>,
  score: Record<CastSide, number>
): BracketLayout {
  const live = <T extends { teamId: number | null; score: number }>(seat: T): T =>
    seat.teamId === null
      ? seat
      : seat.teamId === teams.a
        ? { ...seat, score: score.a }
        : seat.teamId === teams.b
          ? { ...seat, score: score.b }
          : seat;
  return {
    ...layout,
    nodes: layout.nodes.map((node) =>
      node.encounter.id === encounterId
        ? {
            ...node,
            data: { ...node.data, seats: { one: live(node.data.seats.one), two: live(node.data.seats.two) } }
          }
        : node
    )
  };
}

/** Every name down to the size it fits its card at. The cards are the site's own, so this works on what they drew. */
function shrinkNames(root: HTMLElement) {
  const names = [...root.querySelectorAll<HTMLElement>('[data-part="name"] > :first-child > :last-child')];
  for (const name of names) name.style.fontSize = "";
  // Measured together, then written together: one layout for the whole tree.
  const shares = names.map((name) => (name.scrollWidth > 0 ? name.clientWidth / name.scrollWidth : 1));
  names.forEach((name, index) => {
    if (shares[index] < 1) name.style.fontSize = `${Math.max(NAME_FLOOR, shares[index]) * 100}%`;
    // Widths are whole pixels here and fractions in the text: a name half a pixel too long would lose two letters to "…".
    name.style.textOverflow = shares[index] < NAME_FLOOR ? "" : "clip";
  });
}
