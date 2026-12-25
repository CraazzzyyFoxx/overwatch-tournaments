import { expect, it } from "vitest";

import { casterCall } from "./lobby";

/** This computer is an hour behind the server: only the time since the answer arrived may count. */
const receivedAt = Date.parse("2026-01-01T00:00:00Z");
const cast = {
  encounter_id: 1,
  next_encounter_id: 2,
  lobby: null,
  next_lobby: null,
  server_time: "2026-01-01T01:00:00Z",
  wait_until: "2026-01-01T01:10:00Z",
  receivedAt
} as const;
const MINUTE = 60_000;

it("asks the teams on air to wait for ten minutes, whatever their clocks say", () => {
  expect(casterCall(cast, 1, receivedAt + 4 * MINUTE)).toEqual({ told: "waiting", answered: false, left: 6 * MINUTE });
  expect(casterCall(cast, 1, receivedAt + 10 * MINUTE)).toEqual({ told: "released", answered: false, left: 0 });
});

it("keeps the next teams waiting while he is busy, and starts their time once nothing is on air", () => {
  expect(casterCall(cast, 2, receivedAt + 60 * MINUTE)).toEqual({ told: "waiting", answered: false, left: null });
  const idle = { ...cast, encounter_id: null };
  expect(casterCall(idle, 2, receivedAt + 11 * MINUTE)?.told).toBe("released");
});

it("tells each pair of teams its own answer", () => {
  const answered = { ...cast, lobby: "joined", next_lobby: "released" } as const;
  expect(casterCall(answered, 1, receivedAt)?.told).toBe("joined");
  expect(casterCall(answered, 2, receivedAt)?.told).toBe("released");
  expect(casterCall(answered, 3, receivedAt)).toBeNull();
});

it("holds nobody when a match was picked before deadlines existed", () => {
  expect(casterCall({ ...cast, wait_until: null }, 1, receivedAt)?.told).toBe("released");
});
