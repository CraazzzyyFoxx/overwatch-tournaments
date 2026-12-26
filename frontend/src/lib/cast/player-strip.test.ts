import { describe, expect, it } from "vitest";

import type { Encounter } from "@/types/encounter.types";

import { pickPlayerMatch, stripName } from "./player-strip";

const NOW = Date.parse("2026-12-25T18:00:00Z");
const PLAYER = 7;
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const seat = (slot: number, userId: number) => ({
  id: slot,
  slot,
  name: `Seat ${slot}`,
  team: { name: `Team ${slot}`, players: [{ user_id: userId, display: { name: `Player ${userId}` } }] }
});
const series = (id: number, fields: object = {}, tournament = "live") =>
  ({
    id,
    status: "open",
    is_live: false,
    round: 1,
    started_at: null,
    scheduled_at: null,
    ended_at: null,
    confirmed_at: null,
    current_map_index: null,
    tournament: { status: tournament },
    teams: [seat(1, PLAYER), seat(2, 8)],
    ...fields
  }) as unknown as Encounter;
const live = { status: "pending", is_live: true };
const done = (minutes: number) => ({ status: "completed", confirmed_at: ago(minutes) });
const pick = (...all: Encounter[]) => {
  const match = pickPlayerMatch(all, PLAYER, NOW);
  return match && [match.phase, match.encounter.id];
};

describe("pickPlayerMatch", () => {
  it("takes the live series over the finished one, and that over the next", () => {
    expect(pick(series(1), series(2, done(1)), series(3, live))).toEqual(["live", 3]);
    expect(pick(series(1), series(2, done(4)), series(3, done(1)))).toEqual(["finished", 3]);
  });

  it("keeps a result for five minutes, also after the tournament has ended with it", () => {
    expect(pick(series(1), series(2, done(4.9), "completed"))).toEqual(["finished", 2]);
    expect(pick(series(1), series(2, done(5)))).toEqual(["next", 1]);
    // An end somebody set by hand counts before the moment they confirmed it.
    expect(pick(series(2, { ...done(1), ended_at: ago(60) }))).toBeNull();
  });

  it("ignores what a stopped tournament left open, even when it says it is live", () => {
    expect(pick(series(1, {}, "completed"), series(2, { ...live, started_at: ago(9000) }, "archived"))).toBeNull();
    expect(pick(series(1, {}, "announcement"), series(2))).toEqual(["next", 2]);
  });

  it("takes the series being played over one that only is late", () => {
    const late = series(1, { ...live, scheduled_at: ago(30) });
    expect(pick(late, series(2, { ...live, current_map_index: 1 }))).toEqual(["live", 2]);
    expect(pick(late, series(2, { ...live, games: [{ map_id: 5 }] as Encounter["games"] }))).toEqual(["live", 2]);
  });

  it("goes on with a known opponent first, then by time, then by round", () => {
    const alone = series(1, { scheduled_at: ago(-10), teams: [seat(1, PLAYER)] });
    const later = series(2, { scheduled_at: ago(-60) });
    const sooner = series(3, { scheduled_at: ago(-20) });
    expect(pick(alone, later, sooner)).toEqual(["next", 3]);
    expect(pick(series(4, { round: 3 }), series(5, { round: -2 }), alone)).toEqual(["next", 5]);
    expect(pick(alone)).toEqual(["next", 1]);
  });

  it("has nothing to show without series", () => expect(pick()).toBeNull());

  it("finds the player's own seat, and an opponent nobody knows yet", () => {
    const second = pickPlayerMatch([series(1, { teams: [seat(1, 8), seat(2, PLAYER)] })], PLAYER, NOW);
    expect([second?.own.slot, second?.rival?.slot]).toEqual([2, 1]);
    const alone = pickPlayerMatch([series(1, { teams: [seat(2, PLAYER)] })], PLAYER, NOW);
    expect([alone?.own.slot, alone?.rival]).toEqual([2, null]);
  });
});

it("calls a one-player team by its player", () => {
  const solo = series(1).teams[0];
  expect(stripName(solo)).toBe("Player 7");
  const { players } = solo.team!;
  expect(stripName({ ...solo, team: { ...solo.team!, players: [...players, ...players] } })).toBe("Team 1");
  expect(stripName({ ...solo, team: null })).toBe("Seat 1");
});
