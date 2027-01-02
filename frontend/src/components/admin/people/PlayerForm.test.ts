import { describe, expect, it } from "vitest";

import { emptyPlayerForm, playerCreatePayload, playerUpdatePayload } from "./PlayerForm";

const state = { ...emptyPlayerForm(1, 3), name: "Ana#1234", team_id: 2, role: "support" };

/** What reaches the server: JSON drops the keys a payload leaves undefined. */
const sent = (payload: object) => JSON.parse(JSON.stringify(payload));

describe("newcomer flag", () => {
  it("is left to the server when a new player's box is unticked", () => {
    expect(sent(playerCreatePayload(state, "player_role"))).not.toHaveProperty("is_newcomer");
    expect(sent(playerCreatePayload({ ...state, is_newcomer: true }, "player_role")).is_newcomer).toBe(true);
  });

  it("is an explicit answer when a player is edited", () => {
    expect(sent(playerUpdatePayload(state, "player_role")).is_newcomer).toBe(false);
  });
});
