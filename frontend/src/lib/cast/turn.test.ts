import { describe, expect, it } from "vitest";

import type { PickBanState } from "@/types/tournament.types";

import { castStep, lastCastChoice } from "./turn";

const seats = { a: 501, b: 502 };
const room = (state: object) =>
  ({
    session: { status: "active", paused_at: null },
    is_complete: false,
    current_step: { action: "ban" },
    acting_team_ids: [],
    step_deadline: "2026-01-01T00:00:30Z",
    sequence: [],
    submissions: [],
    ...state
  }) as unknown as PickBanState;

describe("castStep", () => {
  it("names both sides of a blind step until one of them locks", () => {
    const both = castStep({ map: null, hero: room({ acting_team_ids: [502, 501] }) }, seats);
    expect(both).toMatchObject({ kind: "hero", action: "ban", sides: ["a", "b"] });
    expect(castStep({ map: null, hero: room({ acting_team_ids: [502] }) }, seats)?.sides).toEqual(["b"]);
  });

  it("keeps the turn but drops the clock while the organizer has paused the room", () => {
    const paused = room({ acting_team_ids: [501], session: { status: "active", paused_at: "2026-01-01T00:00:00Z" } });
    expect(castStep({ map: paused, hero: null }, seats)).toMatchObject({ kind: "map", deadlineMs: null });
  });

  it("is nobody's turn once the room is done or the engine is choosing", () => {
    expect(castStep({ map: room({ is_complete: true, acting_team_ids: [501] }), hero: null }, seats)).toBeNull();
    expect(castStep({ map: room({}), hero: null }, seats)).toBeNull();
  });
});

describe("lastCastChoice", () => {
  const hero = room({
    sequence: [
      { index: 0, round: 1, action: "ban", blind: false },
      { index: 1, round: 2, action: "ban", blind: true }
    ],
    submissions: [
      { step_index: 0, encounter_team_id: 501, attempt: 1, state: "revealed", items: [{ item_id: 7 }] },
      { step_index: 1, encounter_team_id: 501, attempt: 1, state: "locked", items: [{ item_id: 8 }] }
    ]
  });
  const map = room({
    sequence: [{ index: 0, round: 2, action: "pick", blind: false }],
    submissions: [{ step_index: 0, encounter_team_id: 501, attempt: 1, state: "revealed", items: [{ item_id: 3 }] }]
  });

  it("does not leak a blind ban, and does not repeat a ban from an earlier map", () => {
    expect(lastCastChoice({ map, hero }, 501, 2)).toEqual({ kind: "map", itemId: 3, action: "pick" });
    expect(lastCastChoice({ map, hero }, 501, 1)).toEqual({ kind: "hero", itemId: 7, action: "ban" });
    expect(lastCastChoice({ map, hero }, 502, 2)).toBeNull();
  });
});
