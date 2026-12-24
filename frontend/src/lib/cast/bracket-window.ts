import {
  buildPath,
  CARD_HEIGHT,
  CARD_ROW_HEIGHT,
  CARD_WIDTH,
  HEADER_GAP_Y,
  HEADER_HEIGHT,
  PADDING_X,
  PADDING_Y,
  ROUND_GAP_X,
  SECTION_GAP_Y,
  type BracketLayout,
  type LayoutHeader,
  type LayoutNode
} from "@/components/bracket/layout";
import type { CastBracketData } from "@/hooks/cast/useCastData";
import { MIN_NAME, smallestTableBox } from "@/lib/cast/table";
import { isEncounterCompleted } from "@/lib/encounter/status";
import type { CastBracketLayer } from "@/types/cast.types";

/** A small bracket is not blown up beyond this. */
const MAX_SCALE = 1.6;
const PITCH_X = CARD_WIDTH + ROUND_GAP_X;
/** From the top of a section to its first card. */
const HEAD = HEADER_HEIGHT + HEADER_GAP_Y;
/** Rounding must not cost a bracket a round in the very box it was measured for. */
const EPSILON = 1e-6;

interface Box {
  w: number;
  h: number;
}

export interface BracketWindow {
  /** The tree to draw: the whole one, or a part of it laid out anew. */
  layout: BracketLayout;
  /** Canvas pixels per layout pixel. */
  scale: number;
}

type Section = "upper" | "lower" | "final";
interface Placed {
  node: LayoutNode;
  column: number;
  section: Section;
}

const columnOf = ({ x }: { x: number }) => Math.round((x - PADDING_X) / PITCH_X);
const isFinalHeader = (header: LayoutHeader) => header.id.startsWith("final-");
/** The rows of a card are as high as on the site: a name of more than this, with its line spacing, overflows its row. */
const MAX_NAME = CARD_ROW_HEIGHT / 1.3;
/** The size a layer's names are drawn at, before the tree is scaled. */
export const bracketNameSize = (size: number) => Math.min(size, MAX_NAME);
const minScale = (size: number) => Math.min(MAX_SCALE, MIN_NAME / bracketNameSize(size));
const widthOf = (columns: number) => 2 * PADDING_X + columns * PITCH_X - ROUND_GAP_X;

/** The tree again from some of its columns and halves, closed up over what is left out. */
function rebuild(layout: BracketLayout, kept: readonly Placed[], from: number, to: number): BracketLayout {
  const y = new Map<number, number>();
  const headerY: Partial<Record<Section, number>> = {};
  let bottom = PADDING_Y;
  for (const section of ["upper", "lower"] as const) {
    const nodes = kept.filter((entry) => entry.section === section).map((entry) => entry.node);
    if (nodes.length === 0) continue;
    const start = bottom === PADDING_Y ? PADDING_Y : bottom + SECTION_GAP_Y;
    headerY[section] = start;
    const top = Math.min(...nodes.map((node) => node.y));
    for (const node of nodes) y.set(node.encounter.id, start + HEAD + node.y - top);
    bottom = start + HEAD + Math.max(...nodes.map((node) => node.y)) - top + CARD_HEIGHT;
  }
  const finals = kept.filter((entry) => entry.section === "final").map((entry) => entry.node);
  if (finals.length > 0) {
    headerY.final = PADDING_Y;
    const top = Math.min(...finals.map((node) => node.y));
    const height = Math.max(...finals.map((node) => node.y)) - top + CARD_HEIGHT;
    const start = PADDING_Y + HEAD + Math.max(0, (bottom - PADDING_Y - HEAD - height) / 2);
    for (const node of finals) y.set(node.encounter.id, start + node.y - top);
    bottom = Math.max(bottom, start + height);
  }

  const shift = from * PITCH_X;
  const nodes = kept.map(({ node }) => ({ ...node, x: node.x - shift, y: y.get(node.encounter.id)! }));
  const byId = new Map(nodes.map((node) => [node.encounter.id, node]));
  return {
    nodes,
    edges: layout.edges.flatMap((edge) => {
      const [source, target] = [byId.get(edge.sourceId), byId.get(edge.targetId)];
      return source && target ? [{ ...edge, path: buildPath(source, target) }] : [];
    }),
    headers: layout.headers.flatMap((header) => {
      const top = headerY[isFinalHeader(header) ? "final" : header.section];
      const column = columnOf(header);
      return top === undefined || column < from || column > to ? [] : [{ ...header, x: header.x - shift, y: top }];
    }),
    width: widthOf(to - from + 1),
    height: bottom + PADDING_Y
  };
}

/**
 * The rows around one match, when a single half of a single part of the rounds is still too tall. Never less than
 * the match itself: in a box too low even for that, a small card says more than none.
 */
function crop(layout: BracketLayout, focusId: number, height: number): BracketLayout {
  const top = PADDING_Y + HEAD;
  const room = Math.max(CARD_HEIGHT, height - top - PADDING_Y);
  const focus = layout.nodes.find((node) => node.encounter.id === focusId)!.y - top;
  const content = layout.height - top - PADDING_Y;
  const wanted = Math.max(0, Math.min(content - room, focus + CARD_HEIGHT / 2 - room / 2));
  // The first row starts at a card of the match's own column, not in the middle of one.
  const column = layout.nodes.filter((node) => node.x === layout.nodes.find((one) => one.encounter.id === focusId)!.x);
  const offset = Math.min(focus, ...column.map((node) => node.y - top).filter((start) => start >= wanted));
  const kept = layout.nodes
    .map((node) => ({ ...node, y: node.y - offset }))
    .filter((node) => node.y >= top - 1 && node.y + CARD_HEIGHT <= top + room + 1);
  const columns = new Set(kept.map(columnOf));
  const from = Math.min(...columns);
  const shift = from * PITCH_X;
  const nodes = kept.map((node) => ({ ...node, x: node.x - shift }));
  const byId = new Map(nodes.map((node) => [node.encounter.id, node]));
  return {
    nodes,
    edges: layout.edges.flatMap((edge) => {
      const [source, target] = [byId.get(edge.sourceId), byId.get(edge.targetId)];
      return source && target ? [{ ...edge, path: buildPath(source, target) }] : [];
    }),
    // The rounds further on may have no card among these rows, and a name over nothing pushes the rest off centre.
    headers: layout.headers.flatMap((header) =>
      columns.has(columnOf(header)) ? [{ ...header, x: header.x - shift }] : []
    ),
    width: widthOf(Math.max(...columns) - from + 1),
    height: Math.max(...nodes.map((node) => node.y)) + CARD_HEIGHT + PADDING_Y
  };
}

/**
 * The part of a bracket that fits a box and can still be read off a stream: all
 * of it when possible, else the rounds around the match on air (or around the
 * round being played), else its half, else its neighbours.
 */
export function bracketWindow(
  layout: BracketLayout,
  box: Box,
  shownId: number | null,
  nameSize: number
): BracketWindow {
  const smallest = minScale(nameSize);
  const fit = ({ width, height }: BracketLayout) => Math.min(MAX_SCALE, box.w / width, box.h / height);
  if (layout.nodes.length === 0 || fit(layout) >= smallest - EPSILON) return { layout, scale: fit(layout) };

  const finalRounds = new Set(layout.headers.filter(isFinalHeader).map((header) => header.round));
  const all = layout.nodes
    .map(
      (node): Placed => ({
        node,
        column: columnOf(node),
        section: node.encounter.round < 0 ? "lower" : finalRounds.has(node.encounter.round) ? "final" : "upper"
      })
    )
    .sort((left, right) => left.column - right.column);
  const focus =
    all.find((entry) => entry.node.encounter.id === shownId) ??
    all.find((entry) => !isEncounterCompleted(entry.node.encounter)) ??
    all.at(-1)!;
  const last = all.at(-1)!.column;
  const room = Math.max(1, Math.floor((box.w / smallest - 2 * PADDING_X + ROUND_GAP_X) / PITCH_X + EPSILON));

  let chosen: BracketLayout = layout;
  for (const ownHalf of [false, true]) {
    // The round before the match on air stays as long as anything can: it says who came from where.
    for (let from = 0; from <= focus.column; from += 1) {
      const to = Math.min(last, from + room - 1);
      if (to < focus.column) continue;
      const kept = all.filter(
        ({ column, section }) => column >= from && column <= to && (!ownHalf || section === focus.section)
      );
      chosen = rebuild(layout, kept, from, to);
      if (box.h / chosen.height >= smallest - EPSILON) return { layout: chosen, scale: fit(chosen) };
    }
  }
  const cropped = crop(chosen, focus.node.encounter.id, box.h / smallest);
  return { layout: cropped, scale: fit(cropped) };
}

/** The smallest box in which the whole stage is still drawn at a readable size, for the page that scrolls it. */
export function smallestBracketBox({ layout, groups }: CastBracketData, { style }: CastBracketLayer): Box {
  if (!layout) return smallestTableBox(groups, style.size);
  const scale = minScale(style.size);
  return { w: Math.ceil(layout.width * scale), h: Math.ceil(layout.height * scale) };
}
