import { describe, expect, it } from "vitest";

import type { CastTableGroup } from "@/hooks/cast/useCastData";

import { smallestTableBox, TABLE_HEAD, TABLE_ROW, tableView } from "./table";

const BOX = { w: 1800, h: 810 };
const SIZE = 19;
/** Groups by their number of teams; team 203 is the third of the second group. */
const groupsOf = (...sizes: number[]): CastTableGroup[] =>
  sizes.map((size, group) => ({
    id: group + 1,
    name: `Group ${group + 1}`,
    rows: Array.from({ length: size }, (_, index) => ({
      teamId: (group + 1) * 100 + index + 1,
      position: index + 1,
      name: "Team",
      record: "0–0–0",
      points: 0,
      pictureUrl: null
    }))
  }));
const nobody = { a: null, b: null };
const names = (view: ReturnType<typeof tableView>) => view!.columns.map((column) => column.name);

describe("tableView", () => {
  it("puts two groups side by side, everything in the box", () => {
    const view = tableView(groupsOf(14, 14), nobody, BOX, SIZE)!;
    expect(names(view)).toEqual(["Group 1", "Group 2"]);
    expect(view.columns.map((column) => column.rows.length)).toEqual([14, 14]);
    expect(view.pitch * (14 + TABLE_HEAD)).toBeLessThanOrEqual(BOX.h + 1);
    expect(view.columns[1].x + view.columns[1].w).toBeCloseTo(BOX.w);
  });

  it("shows the group of the match and its neighbour when all of them are too many", () => {
    const groups = groupsOf(8, 8, 8, 8, 8);
    expect(names(tableView(groups, { a: 403, b: 401 }, BOX, SIZE))).toEqual(["Group 3", "Group 4"]);
    expect(names(tableView(groups, { a: 501, b: null }, BOX, SIZE))).toEqual(["Group 4", "Group 5"]);
    expect(names(tableView(groups, nobody, BOX, SIZE))).toEqual(["Group 1", "Group 2"]);
    // A narrow page has room for one: the match's own.
    expect(names(tableView(groups, { a: 403, b: 401 }, { w: 400, h: 800 }, SIZE))).toEqual(["Group 4"]);
  });

  it("shows four small groups at once", () => {
    expect(names(tableView(groupsOf(4, 4, 4, 4), nobody, BOX, SIZE))).toHaveLength(4);
  });

  it("splits a long group in two and leaves a short one whole", () => {
    const long = tableView(groupsOf(24), nobody, BOX, SIZE)!;
    expect(long.columns.map(({ name, rows }) => [name, rows[0].position, rows.length])).toEqual([
      ["Group 1", 1, 12],
      [null, 13, 12]
    ]);
    expect(tableView(groupsOf(6), nobody, BOX, SIZE)!.columns).toHaveLength(1);
  });

  it("keeps the places around the match when not every row fits, and the names readable", () => {
    const view = tableView(groupsOf(80), { a: 170, b: null }, BOX, SIZE)!;
    const shown = view.columns.flatMap((column) => column.rows);
    expect(shown.some((row) => row.teamId === 170)).toBe(true);
    expect(shown.length).toBeLessThan(80);
    expect(view.nameSize).toBeGreaterThanOrEqual(14 - 1e-6);
    expect(view.pitch * (view.columns[0].rows.length + TABLE_HEAD)).toBeLessThanOrEqual(BOX.h + 1);
  });

  it("keeps both teams on air when their places fit together, wherever they stand", () => {
    for (const box of [{ w: 500, h: 420 }, { w: 500, h: 380 }]) {
      const room = tableView(groupsOf(24), nobody, box, SIZE)!.columns[0].rows.length;
      for (let upper = 1; upper <= 24; upper += 1) {
        for (let lower = upper + 1; lower <= 24; lower += 1) {
          const { rows } = tableView(groupsOf(24), { a: 100 + lower, b: 100 + upper }, box, SIZE)!.columns[0];
          const places = rows.map((row) => row.position);
          expect(places).toHaveLength(room);
          expect(places).toContain(upper);
          if (lower - upper < room) expect(places, `${upper} and ${lower}`).toContain(lower);
        }
      }
    }
  });

  it("keeps names and points inside their rows, whatever size the style asks for", () => {
    const { nameSize, pitch } = tableView(groupsOf(14, 14), nobody, BOX, 600)!;
    expect(nameSize * 1.3).toBeLessThanOrEqual(TABLE_ROW * pitch + 1e-6);
  });

  it("has nothing to draw without a row", () => {
    expect(tableView(groupsOf(0, 0), nobody, BOX, SIZE)).toBeNull();
  });
});

describe("smallestTableBox", () => {
  it("is enough for every row of every group, in a wide window too", () => {
    for (const groups of [groupsOf(5), groupsOf(40), groupsOf(14, 12), groupsOf(8, 8, 8, 8, 8)]) {
      const smallest = smallestTableBox(groups, SIZE);
      for (const box of [smallest, { w: 1800, h: smallest.h }]) {
        const view = tableView(groups, nobody, box, SIZE)!;
        expect(view.columns.flatMap((column) => column.rows)).toHaveLength(groups.flatMap((group) => group.rows).length);
        const bottom = Math.max(...view.columns.map(({ y, rows }) => y + (rows.length + TABLE_HEAD) * view.pitch));
        expect(bottom).toBeLessThanOrEqual(box.h + 1);
      }
    }
  });
});
