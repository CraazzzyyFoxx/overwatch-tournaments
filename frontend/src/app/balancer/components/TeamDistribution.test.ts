import { describe, expect, it } from "vitest";

import { groupTeams } from "./TeamDistribution";

const teams = (averages: number[], first = 1) =>
  averages.map((average, index) => ({ id: first + index, average, accent: "" }));

describe("groupTeams", () => {
  it.each([250, 600, 1400])("keeps every team on the track and none over another at %ipx", (width) => {
    for (const averages of [
      [1000, 1000, 1008, 1080, 1100, 2000],
      Array.from({ length: 40 }, (_, index) => 1500 + ((index * 37) % 100)),
      [1700, 1700, 1700]
    ]) {
      for (const first of [1, 100]) {
        const groups = groupTeams(teams(averages, first), width);

        expect(groups.flatMap((group) => group.teams)).toHaveLength(averages.length);
        for (const [index, group] of groups.entries()) {
          expect(group.left).toBeGreaterThanOrEqual(0);
          expect(group.left + group.width).toBeLessThanOrEqual(width);
          const next = groups[index + 1];
          if (next) expect(next.left).toBeGreaterThan(group.left + group.width);
        }
      }
    }
  });

  it("groups by the room there is, not by the averages alone", () => {
    const pair = teams([1000, 1010, 1400]);

    expect(groupTeams(pair, 300)).toHaveLength(2);
    expect(groupTeams(pair, 3000)).toHaveLength(3);
  });
});
