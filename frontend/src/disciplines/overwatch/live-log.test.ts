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
