import { describe, expect, it } from "vitest";

import {
  buildLayout,
  CARD_HEIGHT,
  CARD_WIDTH,
  HEADER_HEIGHT,
  PADDING_Y,
  type BracketLayout
} from "@/components/bracket/layout";
import type { BracketMatch } from "@/lib/bracket/view";
import { createLayer } from "@/lib/cast/layer-factory";
import type { CastBracketLayer } from "@/types/cast.types";

import { bracketWindow, smallestBracketBox } from "./bracket-window";

const BOX = { w: 1800, h: 810 };
const SIZE = 19;
/** Names of 14 px. */
const READABLE = 14 / SIZE - 1e-6;

/** A double elimination by its matches per round: upper, lower, then one grand final. */
function doubleElimination(upper: number[], lower: number[]) {
  let id = 0;
  const round = (number: number, count: number): BracketMatch[] =>
    Array.from({ length: count }, () => ({ id: (id += 1), round: number, status: "open", teams: [] }));
  const matches = [
    ...upper.flatMap((count, index) => round(index + 1, count)),
    ...lower.flatMap((count, index) => round(-index - 1, count)),
    ...round(upper.length + 1, 1)
  ];
  return { matches, layout: buildLayout(matches, "double_elimination", String) };
}
const eight = doubleElimination([4, 2, 1], [2, 2, 1, 1]);
const sixteen = doubleElimination([8, 4, 2, 1], [4, 4, 2, 2, 1, 1]);
const huge = doubleElimination([32, 16, 8, 4, 2, 1], [16, 16, 8, 8, 4, 4, 2, 2, 1, 1]);

const ids = (layout: BracketLayout) => layout.nodes.map((node) => node.encounter.id);

describe("bracketWindow", () => {
  it("shows a bracket whole while its names can be read, as the site lays it out", () => {
    for (const { layout } of [eight, doubleElimination([4, 4, 2, 1], [4, 2, 2, 1, 1])]) {
      const window = bracketWindow(layout, BOX, null, SIZE);
      expect(window.layout).toBe(layout);
      expect(window.scale * SIZE).toBeGreaterThanOrEqual(14);
    }
  });

  it("always keeps the match on air, inside the box and at a readable size, no card cut or covered", () => {
    for (const box of [BOX, { w: 900, h: 420 }, { w: 500, h: 260 }]) {
      for (const { matches, layout } of [eight, sixteen, huge]) {
        for (const { id } of matches) {
          const { layout: shown, scale } = bracketWindow(layout, box, id, SIZE);
          expect(scale).toBeGreaterThanOrEqual(READABLE);
          expect(ids(shown), `match ${id}`).toContain(id);
          expect(shown.width * scale).toBeLessThanOrEqual(box.w + 1);
          expect(shown.height * scale).toBeLessThanOrEqual(box.h + 1);
          const top = Math.min(...shown.nodes.map((node) => node.y));
          expect(top).toBeGreaterThanOrEqual(PADDING_Y + HEADER_HEIGHT);
          expect(Math.max(...shown.nodes.map((node) => node.y)) + CARD_HEIGHT).toBeLessThanOrEqual(shown.height);
          for (const [index, one] of shown.nodes.entries()) {
            for (const other of shown.nodes.slice(index + 1)) {
              expect(one.x === other.x && Math.abs(one.y - other.y) < CARD_HEIGHT).toBe(false);
            }
            for (const header of shown.headers) {
              expect(header.x === one.x && header.y < one.y + CARD_HEIGHT && header.y + HEADER_HEIGHT > one.y).toBe(false);
            }
          }
        }
      }
    }
  });

  it("drops the early rounds, not the late ones, when the final is on air", () => {
    const { layout } = bracketWindow(sixteen.layout, BOX, sixteen.matches.at(-1)!.id, SIZE);
    const rounds = new Set(layout.nodes.map((node) => node.encounter.round));
    expect(rounds.has(5) && rounds.has(4) && rounds.has(-6)).toBe(true);
    expect(rounds.has(1)).toBe(false);
    // A line to a round that is not drawn would end in nothing.
    const drawn = new Set(ids(layout));
    expect(layout.edges.length).toBeGreaterThan(0);
    expect(layout.edges.every((edge) => drawn.has(edge.sourceId) && drawn.has(edge.targetId))).toBe(true);
  });

  it("stands at the round being played when no match is chosen", () => {
    const { matches, layout } = sixteen;
    const played = {
      ...layout,
      nodes: layout.nodes.map((node) =>
        node.encounter.round === 1 || node.encounter.round === -1
          ? { ...node, encounter: { ...node.encounter, status: "completed" } }
          : node
      )
    };
    const open = matches.find((match) => match.round === 2)!.id;
    expect(ids(bracketWindow(played, { w: 700, h: 500 }, null, SIZE).layout)).toContain(open);
  });
});

describe("bracketWindow in a box too low for every row", () => {
  /** Sixty-four teams, one loss and out. */
  let id = 0;
  const single = [32, 16, 8, 4, 2, 1].flatMap((count, index) =>
    Array.from({ length: count }, (): BracketMatch => ({ id: (id += 1), round: index + 1, status: "open", teams: [] }))
  );
  const layout = buildLayout(single, "single_elimination", String);

  it("still shows the match on air, smaller than readable", () => {
    for (const match of [1, 20, 40, 63]) {
      const { layout: shown, scale } = bracketWindow(layout, { w: 1000, h: 60 }, match, SIZE);
      expect(ids(shown)).toContain(match);
      expect(shown.height * scale).toBeLessThanOrEqual(61);
      expect(shown.width * scale).toBeLessThanOrEqual(1001);
    }
  });

  it("names no round without a match, and is only as wide as the rounds it shows", () => {
    for (const match of [1, 32, 40, 63]) {
      const { layout: shown } = bracketWindow(layout, BOX, match, SIZE);
      const columns = [...new Set(shown.nodes.map((node) => node.x))].sort((left, right) => left - right);
      expect(shown.headers.map((header) => header.x).sort((left, right) => left - right)).toEqual(columns);
      // The same margin on both sides, or it would not stand in the middle.
      expect(shown.width - (columns.at(-1)! + CARD_WIDTH)).toBe(columns[0]);
    }
  });
});

describe("smallestBracketBox", () => {
  const layer = createLayer("bracket", { id: "bracket" }) as CastBracketLayer;
  const stage = { air: { encounterId: null, nextEncounterId: null }, teams: { a: null, b: null }, groups: [] };

  it("does not shrink with letters larger than a card can hold", () => {
    const box = smallestBracketBox({ ...stage, layout: eight.layout }, { ...layer, style: { ...layer.style, size: 600 } });
    expect(box.w).toBeGreaterThan(eight.layout.width / 2);
  });

  it("is just enough for the whole tree", () => {
    for (const { layout } of [eight, sixteen, huge]) {
      const box = smallestBracketBox({ ...stage, layout }, layer);
      expect(bracketWindow(layout, box, null, layer.style.size).layout).toBe(layout);
      expect(bracketWindow(layout, { ...box, h: box.h - 4 }, null, layer.style.size).layout).not.toBe(layout);
    }
  });
});
