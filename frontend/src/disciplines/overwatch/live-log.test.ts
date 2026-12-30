import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import WorkshopLogReader from "./live-log";

const SAMPLE = readFileSync(
  resolve(process.cwd(), "../backend/stats-service/tests/fixtures/ow_decoder_reference/workshop.csv"),
  "utf8"
);
const HOME = ["IngestH0", "IngestH1", "IngestH2", "IngestEventOnly"];
const AWAY = ["IngestA0", "IngestA1", "IngestA2", "A1"];

const row = (...fields: (string | number)[]) => `[00:00:00],${fields.join(",")}\n`;
const kill = (time: number, player: string, team = "Home", victimTeam = "Away", victim = "A1") =>
  row("kill", time, team, player, "Tracer", victimTeam, victim, "Ana", "Primary Fire", 10, "False", "False");
const START =
  row("match_start", 0, "Ilios", "Control", "Home", "Away") +
  row("player_joined", 0, "H1", "Home") +
  row("player_joined", 0, "H2", "Home") +
  row("player_joined", 0, "A1", "Away");

const read = (text: string) => {
  const reader = new WorkshopLogReader();
  return { reader, events: reader.push(text) };
};
const counts = (text: string) => read(START + text).events.map(({ report }) => report.kills?.count);

describe("a sample log", () => {
  // The sample itself has no streak: three quick kills go in before its end.
  const lines = SAMPLE.split(/(?<=\n)/);
  const end = lines.findIndex((line) => line.includes(",match_end,"));
  const played = [...lines.slice(0, end), kill(90, "IngestH0"), kill(93.5, "IngestH0"), kill(99, "IngestH0"), ...lines.slice(end)].join("");

  it("names the map, the streak with its team, and the winners", () => {
    const { reader, events } = read(played);
    expect(reader).toMatchObject({ map: "Ingest Ilios", finished: true, time: 120 });
    expect(events).toEqual([
      {
        time: 99,
        report: {
          map: "Ingest Ilios",
          team: HOME,
          opponents: AWAY,
          kills: { player: "IngestH0", hero: "Tracer", count: 3, at: 90, seconds: 9 }
        }
      },
      { time: 120, report: { map: "Ingest Ilios", team: HOME, opponents: AWAY, won: true } }
    ]);
  });

  it.each([1, 7, 64, 1000])("tells the same in pieces of %i characters", (size) => {
    const reader = new WorkshopLogReader();
    const pieces = played.match(new RegExp(`[^]{1,${size}}`, "g"))!;
    expect(pieces.flatMap((piece) => reader.push(piece))).toEqual(read(played).events);
  });

  it("does not believe a line the game has not finished", () => {
    const { reader, events } = read(`${START}${row("match_end", 60, "Home", 1, 13).slice(0, -2)}`);
    expect(events).toEqual([]);
    expect(reader.finished).toBe(false);
    expect(reader.push("3\n")[0].report.team).toEqual(["A1"]);
  });

  it("believes a match_end without a line break once the file is quiet, and no other row", () => {
    const { reader } = read(START + row("match_end", 60, 2, 1, 3).trimEnd());
    expect(reader.settle()).toEqual([{ time: 60, report: { map: "Ilios", team: ["A1"], opponents: ["H1", "H2"], won: true } }]);
    expect(reader).toMatchObject({ finished: true, standing: { state: { score: [1, 3] } } });
    expect(reader.settle()).toEqual([]);

    for (const rest of ["", "[00:00:00],match_e", "[00:00:00],match_end,60,2,1", "[00:00:00],match_end,60,2,1,"]) {
      const cut = read(START + rest).reader;
      expect(cut.settle()).toEqual([]);
      expect(cut.finished).toBe(false);
    }
    // A kill cut in the middle is read when the game writes the rest.
    const line = kill(10, "H1");
    const { reader: midway } = read(START + line.slice(0, 40));
    midway.settle();
    midway.push(line.slice(40));
    expect(midway.standing?.state.feed).toEqual([{ at: 10, player: "H1", victim: "A1" }]);
  });
});

describe("a kill streak", () => {
  it("is told at the third kill and whenever it grows", () => {
    expect(counts(kill(10, "H1") + kill(12, "H1") + kill(14, "H1") + kill(20, "H1"))).toEqual([3, 4]);
  });

  it.each([
    ["goes on after 6 seconds", 26.3, [3]],
    ["is over after 6.1", 26.4, []]
  ])("%s", (_case, third, told) => {
    expect(counts(kill(14.3, "H1") + kill(20.3, "H1") + kill(third, "H1"))).toEqual(told);
  });

  it("belongs to one player", () => {
    expect(counts(kill(10, "H1") + kill(11, "H2") + kill(12, "H1") + kill(13, "H2"))).toEqual([]);
  });

  it("neither counts a kill of one's own nor ends with it", () => {
    const own = kill(11, "H1", "Home", "Home", "H2") + kill(12, "H1", "Home", "Home", "H1");
    expect(counts(kill(10, "H1") + own + kill(13, "H1"))).toEqual([]);
    expect(counts(kill(10, "H1") + own + kill(13, "H1") + kill(14, "H1"))).toEqual([3]);
  });
});

it("names nobody after a draw", () => {
  const { reader, events } = read(START + row("match_end", 60, "Home", 2, 2));
  expect(events).toEqual([]);
  expect(reader.finished).toBe(true);
});

it("keeps names with commas, quotes and a number whole", () => {
  const names = ["Smith, John", 'The "Fox"', "Аня#2130"];
  const quoted = ['"Smith, John"', '"The ""Fox"""', "Аня#2130"];
  const joined = quoted.map((name) => row("player_joined", 1, name, "Home")).join("");
  const streak = [10, 11, 12].map((time) => kill(time, quoted[0])).join("");
  const { report } = read(START + joined + streak).events[0];
  expect(report.team).toEqual(["H1", "H2", ...names]);
  expect(report.kills?.player).toBe("Smith, John");
});

it("moves a player who has changed sides", () => {
  const { events } = read(START + row("player_joined", 5, "H2", "Away") + row("match_end", 60, "Away", 0, 1));
  expect(events[0].report.team).toEqual(["H2", "A1"]);
});

describe("where the map stands", () => {
  const standing = (text: string) => read(START + text).reader.standing;
  const ult = (type: string, time: number, player: string, team = "Home") => row(type, time, team, player, "Ana", "", 1);

  it("is the final score of the sample log", () => {
    expect(read(SAMPLE).reader.standing).toMatchObject({
      team: HOME,
      opponents: ["IngestA0", "IngestA1", "IngestA2"],
      state: { time: 120, round: 2, finished: true, score: [3, 2], ready: [] }
    });
  });

  it("is unknown until each side has a player", () => {
    const { reader } = read(row("match_start", 0, "Ilios", "Control", "Home", "Away"));
    expect(reader.standing).toBeNull();
    reader.push(row("player_joined", 0, "H1", "Home"));
    expect(reader.standing).toBeNull();
    reader.push(row("hero_spawn", 0, "Away", "A1", "Ana", "", 0));
    expect(reader.standing).toEqual({
      team: ["H1"],
      opponents: ["A1"],
      state: { time: 0, round: 0, finished: false, score: [0, 0], kills: [0, 0], ready: [], feed: [] }
    });
  });

  it("takes the score from whichever row told it last", () => {
    let text = "";
    const after = (line: string) => {
      text += line;
      const { round, score } = standing(text)!.state;
      return [round, ...score];
    };
    expect(after(row("round_start", 1, 1, "Home", 0, 0, 0))).toEqual([1, 0, 0]);
    expect(after(row("owt_score", 90, 1, 1, 0))).toEqual([1, 1, 0]);
    expect(after(row("round_end", 200, 1, "Home", 2, 0, 1, 0, 0, 0))).toEqual([1, 2, 0]);
    expect(after(row("round_start", 201, 2, "Away", 2, 0, 0))).toEqual([2, 2, 0]);
    // A code that writes only the round says nothing about the score.
    expect(after(row("round_start", 300, 3))).toEqual([3, 2, 0]);
    expect(after(row("match_end", 400, 3, 2, 3))).toEqual([3, 2, 3]);
  });

  it("counts the kills of each side, not those of one's own team", () => {
    const text =
      kill(10, "H1") + kill(11, "A1", "Away", "Home", "H1") + kill(12, "H1", "Home", "Home", "H2") + kill(13, "H2");
    expect(standing(text)?.state).toMatchObject({
      kills: [2, 1],
      feed: [
        { at: 10, player: "H1", victim: "A1" },
        { at: 11, player: "A1", victim: "H1" },
        { at: 13, player: "H2", victim: "A1" }
      ]
    });
  });

  it("remembers the last eight kills", () => {
    const { feed, kills } = standing(Array.from({ length: 10 }, (_, i) => kill(i * 10, "H1")).join(""))!.state;
    expect(kills).toEqual([10, 0]);
    expect(feed.map(({ at }) => at)).toEqual([20, 30, 40, 50, 60, 70, 80, 90]);
  });

  it("holds an ultimate until it is used or its hero is swapped", () => {
    const charged = ult("ultimate_charged", 10, "H1") + ult("ultimate_charged", 11, "A1", "Away");
    expect(standing(charged)?.state.ready).toEqual(["H1", "A1"]);
    expect(standing(charged + ult("ultimate_start", 12, "H1"))?.state.ready).toEqual(["A1"]);
    expect(standing(charged + row("hero_swap", 12, "Away", "A1", "Mercy", "Ana", 5))?.state.ready).toEqual(["H1"]);
  });

  it("does not go back in time with a row the lobby wrote late", () => {
    expect(standing(kill(200, "H1") + row("owt_state", 80, 1, 60, 90))?.state.time).toBe(200);
  });
});
