import { describe, expect, it } from "vitest";

import type { TournamentFormState } from "./tournamentWorkspace.helpers";
import { getTournamentUpdatePayload } from "./tournamentWorkspace.helpers";

function form(partial: Partial<TournamentFormState> = {}): TournamentFormState {
  return {
    name: "OWT 64",
    description: "",
    rules: "",
    challonge_slug: "owt-64",
    slug: "owt-64",
    is_finished: false,
    is_hidden: false,
    start_date: "2026-04-18",
    end_date: "2026-04-19",
    auto_transitions_enabled: true,
    division_grid_version_id: null,
    prize_pool: { currency: "RUB", amount: null, places: [] },
    ...partial
  };
}

describe("getTournamentUpdatePayload", () => {
  it("sends nothing when the form was never touched", () => {
    const initial = form();
    expect(getTournamentUpdatePayload(initial, initial)).toEqual({});
  });

  it("sends only the field the admin actually changed", () => {
    const initial = form();
    const current = form({ is_finished: true });

    expect(getTournamentUpdatePayload(current, initial)).toEqual({ is_finished: true });
  });

  it("does not flag re-typing the same value, after transforms, as a change", () => {
    const initial = form({ name: "OWT 64", description: "", challonge_slug: "owt-64" });
    // Trailing whitespace and a full Challonge URL normalize back to the
    // stored values -- these must not appear in the diff, or every save would
    // still "change" fields the admin never meant to touch.
    const current = form({
      name: "OWT 64  ",
      description: "   ",
      challonge_slug: "https://challonge.com/owt-64"
    });

    expect(getTournamentUpdatePayload(current, initial)).toEqual({});
  });

  it("diffs slug by trimmed value; re-sending the same slug is not a change", () => {
    const initial = form({ slug: "owt-64" });
    const renamed = form({ slug: "owt-64-finals" });
    const retyped = form({ slug: "  owt-64  " });

    expect(getTournamentUpdatePayload(renamed, initial)).toEqual({ slug: "owt-64-finals" });
    expect(getTournamentUpdatePayload(retyped, initial)).toEqual({});
  });

  it("combines every changed field, leaving untouched ones out entirely", () => {
    const initial = form();
    const current = form({ is_finished: true, is_hidden: true });

    expect(getTournamentUpdatePayload(current, initial)).toEqual({
      is_finished: true,
      is_hidden: true
    });
  });

  it("saves the prize pool whole, without the rows that hold no prize yet", () => {
    const empty = { place_from: 2, place_to: 2, amount: null, text: "  " };
    const current = form({
      prize_pool: {
        currency: "RUB",
        amount: 1000,
        places: [{ place_from: 1, place_to: 1, amount: null, text: " Skin " }, empty]
      }
    });

    expect(getTournamentUpdatePayload(current, form())).toEqual({
      prize_pool: {
        currency: "RUB",
        amount: 1000,
        places: [{ place_from: 1, place_to: 1, amount: null, text: "Skin" }]
      }
    });
    // An added row that is still blank is nothing to save, and an emptied pool is removed.
    expect(
      getTournamentUpdatePayload(
        form({ prize_pool: { currency: "RUB", amount: null, places: [empty] } }),
        form()
      )
    ).toEqual({});
    expect(getTournamentUpdatePayload(form(), current)).toEqual({ prize_pool: null });
  });

  it("has nothing left to save once prizes entered out of order come back sorted", () => {
    const first = { place_from: 1, place_to: 1, amount: 700, text: "" };
    const second = { place_from: 2, place_to: 2, amount: 300, text: "" };
    const pool = (places: (typeof first)[]) =>
      form({ prize_pool: { currency: "RUB", amount: null, places } });

    expect(getTournamentUpdatePayload(pool([second, first]), pool([first, second]))).toEqual({});
  });

  it("treats a blanked rules document as an explicit unpublish", () => {
    const initial = form({ rules: "## Format\n\nBest of 3." });

    // `null`, not `""`: the column is nullable and the public Rules tab keys
    // its own existence off that, so an empty string would publish a document
    // with nothing in it.
    expect(getTournamentUpdatePayload(form({ rules: "   " }), initial)).toEqual({ rules: null });
    expect(getTournamentUpdatePayload(form({ rules: "## Format\n\nBest of 3." }), initial)).toEqual(
      {}
    );
  });
});
