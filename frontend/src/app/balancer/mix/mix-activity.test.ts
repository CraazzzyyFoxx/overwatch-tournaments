import { describe, expect, it } from "vitest";

import { byUrgency, isAbandoned } from "@/lib/balancer/open-mixes";
import { formatterFor } from "@/lib/datetime/formatter";
import type { CustomGame, CustomGameListItem, CustomGameLobby, CustomGamePlayer } from "@/services/custom-game.service";
import type { CatalogEntityRead } from "@/types/catalog.types";

import { lobbyViews, mixDay, mixPicture, playDays, startState } from "./mix-activity";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function lobby(index: number, overrides: Partial<CustomGameLobby> = {}): CustomGameLobby {
  return {
    lobby_index: index,
    selected_variant_index: 0,
    next_map_id: null,
    lobby_code: null,
    balanced_at: null,
    team1_voice_channel_id: null,
    team2_voice_channel_id: null,
    matches_count: 0,
    live_encounter_id: null,
    ...overrides
  };
}

function mix(overrides: Partial<CustomGameListItem> = {}): CustomGameListItem {
  return {
    id: 1,
    self_signup: "closed",
    created_at: ago(1),
    last_match_at: null,
    matches_count: 0,
    lobbies: [lobby(0)],
    ...overrides
  } as CustomGameListItem;
}

describe("a mix's picture", () => {
  const map = (id: number, image_path: string | null) => ({ id, image_path, parent: null }) as CatalogEntityRead;
  const catalog = [map(1, "busan.webp"), map(2, "ilios.webp"), map(3, null)];

  it("is the map it is on, else the last one it played", () => {
    expect(mixPicture(7, 2, "nepal.webp", catalog)).toBe("ilios.webp");
    expect(mixPicture(7, null, "nepal.webp", catalog)).toBe("nepal.webp");
    // The map it is on has no still of its own.
    expect(mixPicture(7, 3, "nepal.webp", catalog)).toBe("nepal.webp");
  });

  it("is a still that stays the same for the mix before anything is played", () => {
    const still = mixPicture(7, null, null, catalog);
    expect(["busan.webp", "ilios.webp"]).toContain(still);
    expect(mixPicture(7, null, null, [...catalog].reverse())).toBe(still);
    expect(mixPicture(7, null, null, [])).toBeNull();
  });

  it("waits for the catalogue only when it needs it", () => {
    expect(mixPicture(7, 2, "nepal.webp", undefined)).toBeUndefined();
    expect(mixPicture(7, null, null, undefined)).toBeUndefined();
    expect(mixPicture(7, null, "nepal.webp", undefined)).toBe("nepal.webp");
  });
});

describe("a mix its host never closed", () => {
  it("is one nothing has happened in for two days, by its last result, balance or creation", () => {
    expect(isAbandoned(mix({ created_at: ago(49) }), NOW)).toBe(true);
    expect(isAbandoned(mix({ created_at: ago(300), last_match_at: ago(47), matches_count: 4 }), NOW)).toBe(false);
    expect(isAbandoned(mix({ created_at: ago(300), lobbies: [lobby(0), lobby(1, { balanced_at: ago(47) })] }), NOW)).toBe(false);
    // A match nobody recorded does not keep it alive.
    expect(isAbandoned(mix({ lobbies: [lobby(0, { balanced_at: ago(49), live_encounter_id: 5 })], created_at: ago(49) }), NOW)).toBe(true);
  });

  it("is not one still taking signups for a later evening", () => {
    expect(isAbandoned(mix({ self_signup: "pool", created_at: ago(6 * 24) }), NOW)).toBe(false);
    expect(isAbandoned(mix({ self_signup: "pool", created_at: ago(8 * 24) }), NOW)).toBe(true);
    // Its evening has begun: the usual two days apply.
    expect(
      isAbandoned(mix({ self_signup: "pool", created_at: ago(72), lobbies: [lobby(0, { balanced_at: ago(49) })] }), NOW)
    ).toBe(true);
  });
});

it("keeps a scheduled mix current until two days after its start, however long ago it was created", () => {
  const starts = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
  expect(isAbandoned(mix({ created_at: ago(300), starts_at: starts(72) }), NOW)).toBe(false);
  expect(isAbandoned(mix({ created_at: ago(300), starts_at: starts(-47) }), NOW)).toBe(false);
  // An open signup's week of grace is for a mix with no date.
  expect(isAbandoned(mix({ created_at: ago(60), self_signup: "pool", starts_at: starts(-49) }), NOW)).toBe(true);
});

it("puts the sooner start first among equally urgent mixes, and a start before none", () => {
  const starts = (id: number, starts_at: string | null) => mix({ id, self_signup: "pool", starts_at });
  const later = starts(1, "2026-12-25T16:00:00Z");
  const sooner = starts(2, "2026-12-24T16:00:00Z");
  const undated = starts(9, null);
  const closed = mix({ id: 3, starts_at: "2026-12-23T16:00:00Z" });
  expect([closed, undated, later, sooner].sort(byUrgency).map((game) => game.id)).toEqual([2, 1, 9, 3]);
});

it("tells whether a start leaves room for the reminder", () => {
  const ahead = (minutes: number) => startState(new Date(NOW + minutes * 60_000).toISOString(), NOW);
  expect([startState("", NOW), ahead(0), ahead(29), ahead(30)]).toEqual(["none", "past", "soon", "ok"]);
});

it("puts the mix anybody can still join first, then one with a match on, then the newest", () => {
  const joinable = mix({ id: 1, self_signup: "pool" });
  const live = mix({ id: 2, lobbies: [lobby(0, { live_encounter_id: 9 })] });
  const newer = mix({ id: 4 });
  const older = mix({ id: 3 });
  expect([older, live, newer, joinable].sort(byUrgency).map((game) => game.id)).toEqual([1, 2, 4, 3]);
});

describe("lobbies", () => {
  const player = (id: number, overrides: Partial<CustomGamePlayer> = {}) =>
    ({ id, participation: "pool", away: false, current_lobby: null, ...overrides }) as CustomGamePlayer;
  const detail = (lobbies: CustomGameLobby[], players: CustomGamePlayer[]) =>
    ({ lobbies, players, roster_shape: { team_size: 5 } }) as CustomGame;
  const seated = Array.from({ length: 10 }, (_, index) => player(index, { current_lobby: 0 }));

  it("counts who is seated, and fills the idle ones with whoever waits", () => {
    const lobbies = [lobby(0, { state: "live", live_encounter_id: 7, matches_count: 2 }), lobby(1, { state: "idle" })];
    const waiting = [
      player(20),
      player(21, { participation: "must_play" }),
      player(22, { participation: "benched" }),
      player(23, { away: true })
    ];
    expect(lobbyViews(mix({ lobbies }), detail(lobbies, [...seated, ...waiting]))).toEqual({
      lobbies: [
        { index: 0, state: "live", match: 3, mapId: null, seats: { taken: 10, all: 10 } },
        { index: 1, state: "idle", match: 1, mapId: null, seats: { taken: 2, all: 10 } }
      ],
      waiting: 0
    });
  });

  it("keeps a player pinned to a lobby for that lobby", () => {
    const lobbies = [lobby(0, { state: "idle" }), lobby(1, { state: "idle" })];
    const players = [
      ...Array.from({ length: 11 }, (_, index) => player(index, { lobby_pin: 1 })),
      player(20),
      player(21)
    ];
    const view = lobbyViews(mix({ lobbies }), detail(lobbies, players));
    expect(view.lobbies.map(({ seats }) => seats?.taken)).toEqual([2, 10]);
    // The eleventh pinned to a full lobby waits for it.
    expect(view.waiting).toBe(1);
  });

  it("says who is left without a seat, and reads the bench as the queue when signing up lands there", () => {
    const lobbies = [lobby(0, { state: "ready", balanced_at: ago(1) })];
    const players = [...seated, player(20), player(21, { participation: "benched" })];
    expect(lobbyViews(mix({ lobbies }), detail(lobbies, players)).waiting).toBe(1);
    expect(lobbyViews(mix({ lobbies, self_signup: "benched" }), detail(lobbies, players)).waiting).toBe(2);
  });

  it("still tells a match and a lineup apart from the row alone, without inventing seats", () => {
    const lobbies = [
      lobby(0, { live_encounter_id: 7, balanced_at: ago(1) }),
      lobby(1, { balanced_at: ago(1) }),
      lobby(2)
    ];
    const view = lobbyViews(mix({ lobbies }), undefined);
    expect(view.lobbies.map(({ state, seats }) => [state, seats])).toEqual([
      ["live", null],
      ["ready", null],
      ["idle", null]
    ]);
    expect(view.waiting).toBe(0);
  });
});

describe("the day mixes usually fall on", () => {
  const moscow = formatterFor("en", "Europe/Moscow");
  const played = (...ends: string[]) => ends.map((last_match_at) => mix({ last_match_at }));

  it("counts a night that ran past midnight with the evening it started on, in the reader's zone", () => {
    // Fridays: 22:30, 23:00 and, already Saturday, 00:30 and 02:00 in Moscow; then a Sunday afternoon.
    const days = playDays(
      played(
        "2026-12-04T19:30:00Z",
        "2026-12-11T20:00:00Z",
        "2026-12-18T21:30:00Z",
        "2026-11-27T23:00:00Z",
        "2026-12-06T12:00:00Z"
      ),
      moscow
    );
    expect(days).toEqual({ counts: [0, 0, 0, 0, 4, 0, 1], usual: 4, evening: true });
  });

  it("counts by the clock on the wall the night it changes", () => {
    const newYork = formatterFor("en", "America/New_York");
    const day = (last_match_at: string) => {
      const played = mixDay({ last_match_at, created_at: null }, newYork);
      return played && newYork.dateTime(played, { day: "numeric" });
    };
    // 05:30 on the 8th, though only four and a half hours after its midnight; then 04:30, still the 7th's evening.
    expect(day("2026-03-08T09:30:00Z")).toBe("8");
    expect(day("2026-03-08T08:30:00Z")).toBe("7");
    // 00:30 the night after belongs to the short day itself.
    expect(day("2026-03-09T04:30:00Z")).toBe("8");
  });

  it("names no day when two are level, when there are too few mixes, or when none was played", () => {
    const fridays = ["2026-12-04T19:30:00Z", "2026-12-11T20:00:00Z", "2026-12-18T20:00:00Z"];
    const sundays = ["2026-12-06T18:00:00Z", "2026-12-13T18:00:00Z", "2026-12-20T18:00:00Z"];
    expect(playDays(played(...fridays, ...sundays), moscow).usual).toBeNull();
    expect(playDays(played(...fridays), moscow).usual).toBeNull();
    expect(playDays([mix()], moscow)).toEqual({ counts: [0, 0, 0, 0, 0, 0, 0], usual: null, evening: false });
  });
});
