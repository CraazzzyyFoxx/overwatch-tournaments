"use client";

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { isSlotRearrangeable, type BracketMatch } from "@/lib/bracket/view";
import { airStateOf, type OnAirMatches } from "@/hooks/cast/useTournamentCast";
import { tint } from "@/lib/colors";
import { cn } from "@/lib/utils";
import type { CastSide } from "@/types/cast.types";
import type { StreamEntry } from "@/types/stream.types";

import { MatchCard } from "./MatchCard";
import {
  BYE_HEIGHT,
  CARD_HEIGHT,
  CARD_WIDTH,
  PADDING_Y,
  type BracketLayout,
  type LayoutHeader
} from "./layout";
import type { BracketViewport } from "./useBracketViewport";

/** What a person looking at the tree can do with it. */
interface Interaction extends Pick<BracketViewport, "isGrabbing" | "attachScroller" | "scrollerHandlers"> {
  fullscreen: boolean;
  hoveredTeamId: number | null;
  onHoverTeam: (teamId: number | null) => void;
  liveTeamStreams?: ReadonlyMap<number, StreamEntry>;
  highlightMatchId: number | null;
  rearranging: boolean;
  /** Links of one card; absent on a projected bracket. */
  renderLinks?: (encounter: BracketMatch) => ReactNode;
  /** Footer controls for one card (edit, report); `null` for none. */
  renderActions: (encounter: BracketMatch) => ReactNode;
  /** A control beside a round's chip (the admin bracket's best-of menu); absent everywhere else. */
  renderHeaderAction?: (header: LayoutHeader) => ReactNode;
}

type BracketCanvasProps = {
  layout: BracketLayout;
  scale: number;
  air?: OnAirMatches;
  /** Tournament team ids by side of the broadcast: their rows and lines carry `data-side`. */
  sides?: Readonly<Record<CastSide, number | null>>;
} & (
  | (Interaction & { still?: false })
  /** A picture of the tree, as large as the tree is: nothing scrolls, nothing takes the focus. */
  | ({ still: true } & { [K in keyof Interaction]?: undefined })
);

const noTeam = () => undefined;
const noActions = () => null;

const CANVAS_DOTS = {
  backgroundImage: "radial-gradient(circle at 1px 1px, hsl(0 0% 100% / 0.05) 1px, transparent 0)",
  backgroundSize: "22px 22px"
};

/** A round header's chip; a Swiss pool's record wears the same one. */
export const HEADER_CHIP =
  "inline-flex items-center rounded-full border border-[color:var(--aqt-border-2)] bg-[hsl(0_0%_0%/0.55)] px-2.5 py-0.5 text-label font-semibold uppercase tabular-nums tracking-label text-[color:var(--aqt-fg-muted)] backdrop-blur-sm";

function RoundHeader({
  header,
  scale,
  sticky,
  action
}: Readonly<{ header: LayoutHeader; scale: number; sticky: boolean; action?: ReactNode }>) {
  return (
    <div
      data-round-header={header.id}
      className="absolute flex items-center gap-1.5"
      style={
        sticky
          ? { left: header.x * scale, top: header.y * scale, width: CARD_WIDTH * scale }
          : { left: header.x, top: header.y, width: CARD_WIDTH }
      }
    >
      <div data-part="round" className={HEADER_CHIP}>{header.label}</div>
      {/* The sticky row is click-through so the canvas under it still pans. */}
      {action ? <div className="pointer-events-auto">{action}</div> : null}
    </div>
  );
}

/**
 * The scrolling, zooming surface: connectors, round headers and one `MatchCard`
 * per node at the coordinates `buildLayout` gave them.
 *
 * One instance at a time — inline or in the fullscreen dialog — so the deep-link
 * scroll and the opening-round focus each fire once, and a 63-card tree is not
 * mounted twice while a viewer looks at one copy.
 *
 * `data-part` names what a broadcast may restyle, from a style's settings and
 * from an organizer's own CSS in OBS: `card` (with `data-air`), `strip`, `row`
 * (with `data-result` and `data-side`), `name`, `score`, `footer`, `round` and
 * `line` (with `data-side`). They are a public contract: add, never rename.
 */
export function BracketCanvas({
  layout,
  scale,
  still = false,
  sides,
  isGrabbing = false,
  attachScroller,
  scrollerHandlers,
  fullscreen = false,
  hoveredTeamId = null,
  onHoverTeam = noTeam,
  liveTeamStreams,
  air,
  highlightMatchId = null,
  rearranging = false,
  renderLinks,
  renderActions = noActions,
  renderHeaderAction
}: Readonly<BracketCanvasProps>) {
  const t = useTranslations();
  // Deep link: bring the node into view once per mount, not on every re-render
  // (a hover or a poll landing must not re-centre a viewer who panned away).
  const scrolledTo = useRef<number | null>(null);
  const highlightedRef = (el: HTMLDivElement | null) => {
    if (!el || scrolledTo.current === highlightMatchId) return;
    scrolledTo.current = highlightMatchId;
    el.scrollIntoView({ block: "center", inline: "center" });
  };
  const rootRef = useRef<HTMLDivElement>(null);

  // Roving tabindex over the cards: one stop for the whole tree, arrows walk
  // it along the connectors (←/→) and down a column (↑/↓).
  const [focusedId, setFocusedId] = useState<number | null>(
    () => highlightMatchId ?? layout.nodes[0]?.encounter.id ?? null
  );
  const neighbours = useMemo(() => {
    const next = new Map<number, number>();
    const prev = new Map<number, number>();
    for (const edge of layout.edges) {
      if (!next.has(edge.sourceId)) next.set(edge.sourceId, edge.targetId);
      if (!prev.has(edge.targetId)) prev.set(edge.targetId, edge.sourceId);
    }
    const byColumn = new Map<number, number[]>();
    for (const node of [...layout.nodes].sort((a, b) => a.y - b.y)) {
      const column = byColumn.get(node.x) ?? [];
      column.push(node.encounter.id);
      byColumn.set(node.x, column);
    }
    const up = new Map<number, number>();
    const down = new Map<number, number>();
    for (const column of byColumn.values()) {
      column.forEach((id, index) => {
        if (index > 0) up.set(id, column[index - 1]);
        if (index < column.length - 1) down.set(id, column[index + 1]);
      });
    }
    return { next, prev, up, down };
  }, [layout.edges, layout.nodes]);

  const focusCard = (id: number | undefined) => {
    if (id === undefined) return;
    rootRef.current?.querySelector<HTMLElement>(`[data-match-id="${id}"]`)?.focus();
  };
  const onCardKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: number) => {
    if (event.target !== event.currentTarget) return;
    const step = {
      ArrowRight: neighbours.next,
      ArrowLeft: neighbours.prev,
      ArrowUp: neighbours.up,
      ArrowDown: neighbours.down
    }[event.key];
    if (!step) return;
    event.preventDefault();
    focusCard(step.get(id));
  };

  // The upper row of headers pins to the top while the tree scrolls under it;
  // the lower bracket's headers label a section mid-canvas and stay put.
  // A still tree does not scroll: every header is part of the drawing.
  const isSticky = (header: LayoutHeader) => !still && header.y === PADDING_Y;
  const stickyHeaders = layout.headers.filter(isSticky);
  const canvasHeaders = layout.headers.filter((header) => !isSticky(header));

  const sideOf = (teamId: number | null): CastSide | undefined =>
    teamId === null || !sides ? undefined : teamId === sides.a ? "a" : teamId === sides.b ? "b" : undefined;
  // The two teams' way lies over everybody else's lines.
  const edges = sides
    ? [...layout.edges].sort((left, right) => Number(!!sideOf(left.teamId)) - Number(!!sideOf(right.teamId)))
    : layout.edges;

  const tree = (
    <div
      className={cn("relative", !still && "min-w-full")}
      style={{ width: layout.width * scale, height: layout.height * scale }}
    >
      <div
        ref={rootRef}
        className="relative origin-top-left"
        style={{
          width: layout.width,
          height: layout.height,
          transform: scale === 1 ? undefined : `scale(${scale})`,
          ...(still ? null : CANVAS_DOTS)
        }}
      >
        <svg
          className="pointer-events-none absolute inset-0"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          fill="none"
          aria-hidden
        >
          {edges.map((edge) => {
            const onPath = hoveredTeamId !== null && edge.teamId === hoveredTeamId;
            return (
              <path
                key={edge.id}
                data-part="line"
                data-side={sideOf(edge.teamId)}
                data-edge={edge.id}
                data-edge-team={edge.teamId ?? undefined}
                d={edge.path}
                stroke={
                  onPath
                    ? "var(--aqt-teal)"
                    : edge.isCompleted
                      ? tint("var(--aqt-teal)", 55)
                      : "hsl(0 0% 100% / 0.12)"
                }
                strokeWidth={onPath ? 3 : 2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
        </svg>

        {canvasHeaders.map((header) => (
          <RoundHeader
            key={header.id}
            header={header}
            scale={scale}
            sticky={false}
            action={renderHeaderAction?.(header)}
          />
        ))}

        {layout.byes?.map((bye) => (
          <p
            key={bye.id}
            data-bye
            className="absolute line-clamp-2 px-1 text-caption text-[color:var(--aqt-fg-dim)]"
            style={{ left: bye.x, top: bye.y, width: CARD_WIDTH, maxHeight: BYE_HEIGHT }}
          >
            {t("bracket.bye", { team: bye.team })}
          </p>
        ))}

        {layout.nodes.map((node) => {
          const match = node.encounter;
          const highlighted = highlightMatchId !== null && match.id === highlightMatchId;
          const airState = airStateOf(air, match.id);
          const name = t("bracket.matchAria", {
            label: node.data.matchLabel,
            first: node.data.seats.one.name === "TBD" ? t("common.tbd") : node.data.seats.one.name,
            second: node.data.seats.two.name === "TBD" ? t("common.tbd") : node.data.seats.two.name
          });
          return (
            <div
              key={node.id}
              ref={highlighted ? highlightedRef : undefined}
              data-match-id={match.id}
              role="group"
              aria-label={airState ? `${name}, ${t(`bracket.${airState}`)}` : name}
              tabIndex={still ? undefined : match.id === focusedId ? 0 : -1}
              onFocus={() => setFocusedId(match.id)}
              onKeyDown={(event) => onCardKeyDown(event, match.id)}
              className={cn(
                "absolute rounded-[10px] outline-hidden focus-visible:ring-2 focus-visible:ring-[color:var(--aqt-blue)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--aqt-bg-2)]",
                highlighted &&
                  "ring-2 ring-[color:var(--aqt-teal)] ring-offset-2 ring-offset-[color:var(--aqt-card)]"
              )}
              style={{ left: node.x, top: node.y, width: CARD_WIDTH, height: CARD_HEIGHT }}
            >
              <MatchCard
                node={node}
                highlighted={{
                  one: node.data.seats.one.teamId !== null && node.data.seats.one.teamId === hoveredTeamId,
                  two: node.data.seats.two.teamId !== null && node.data.seats.two.teamId === hoveredTeamId
                }}
                sideOne={sideOf(node.data.seats.one.teamId)}
                sideTwo={sideOf(node.data.seats.two.teamId)}
                onHoverTeam={onHoverTeam}
                liveTeamStreams={liveTeamStreams}
                air={airState}
                rearranging={rearranging}
                draggable={rearranging && isSlotRearrangeable(match)}
                renderLinks={renderLinks}
                renderActions={renderActions}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
  if (still) return tree;

  return (
    <div
      ref={attachScroller}
      className={cn(
        // Bottom padding is the floating toolbar's lane: the last row of cards
        // can always scroll clear of it.
        "select-none overflow-auto pb-14",
        fullscreen ? "h-full w-full flex-1" : "max-h-[78vh]",
        isGrabbing ? "cursor-grabbing" : "cursor-grab"
      )}
      {...scrollerHandlers}
    >
      <div
        className="pointer-events-none sticky top-0 z-[2] h-0"
        style={{ width: layout.width * scale }}
      >
        {stickyHeaders.map((header) => (
          <RoundHeader key={header.id} header={header} scale={scale} sticky action={renderHeaderAction?.(header)} />
        ))}
      </div>
      {tree}
    </div>
  );
}
