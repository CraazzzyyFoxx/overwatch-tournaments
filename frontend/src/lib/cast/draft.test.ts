import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import ru from "@/i18n/messages/ru.json";
import type { DraftBoard, DraftStatus } from "@/types/draft.types";

import { currentDraftBoard, draftFact, draftWords, listedPicks, toCastDraft } from "./draft";
import type { CastTranslator } from "./placeholders";

const t = createTranslator({ locale: "ru", messages: ru, namespace: "cast.render" }) as unknown as CastTranslator;
const NOW = Date.parse("2026-01-01T12:00:00Z");
const EXPIRES = "2026-01-01T12:01:28Z";

/** Two teams, two rounds; the first `made` picks are made and the next one has a clock. */
const board = (status: DraftStatus, made: number, id = 1) =>
  ({
    session: { id, status, discipline: "overwatch" },
    teams: [
      { id: 1, name: "Rasetsu#21128", captain_user_id: 101 },
      { id: 2, name: "remka#21905", captain_user_id: 102 }
    ],
    players: [1, 2, 3, 4].map((player) => ({
      id: player,
      user_id: player,
      display: { name: `Player ${player}` },
      effective_rank: 3000
    })),
    picks: [1, 2, 3, 4].map((number) => ({
      id: number * 10,
      overall_no: number,
      round_no: number < 3 ? 1 : 2,
      draft_team_id: number % 2 === 1 ? 1 : 2,
      status: number <= made ? "completed" : number === made + 1 ? "on_clock" : "upcoming",
      picked_player_id: number <= made ? number : null,
      target_role: null,
      target_rank_value: null,
      clock_expires_at: number === made + 1 ? EXPIRES : null
    })),
    current_pick: null,
    last_event_id: 5
  }) as unknown as DraftBoard;

const draftOf = (from: DraftBoard, clockOffset = 0) =>
  toCastDraft({ board: from, cards: {}, metadata: null, nameOfRole: (role) => role.name, clockOffset, t });
const words = (from: DraftBoard, clockOffset = 0) => draftWords(draftOf(from, clockOffset), t, NOW + clockOffset);

describe("which draft is shown", () => {
  it("is the running one, else the last, never one that was called off", () => {
    const chosen = (...boards: DraftBoard[]) => currentDraftBoard(boards)?.session.id ?? null;
    expect(chosen(board("live", 1, 1), board("ready", 0, 2))).toBe(1);
    expect(chosen(board("paused", 1, 1), board("completed", 4, 2))).toBe(1);
    expect(chosen(board("completed", 4, 1), board("completed", 4, 3), board("cancelled", 2, 4))).toBe(3);
    expect(chosen(board("cancelled", 2, 4))).toBeNull();
  });
});

describe("what the scene says", () => {
  it("before the start: who will pick first, and no clock", () => {
    expect(words(board("ready", 0))).toMatchObject({
      draft_title: "Круг 1, выбор 1 из 4",
      draft_by: "",
      draft_player: "",
      draft_first: "Первый выбор: Rasetsu",
      draft_turn: "Драфт скоро начнётся",
      draft_time: "",
      draft_list: ""
    });
  });

  it("while they pick: the last player, the next team and its time by this computer's clock", () => {
    expect(words(board("live", 3), -90_000)).toMatchObject({
      draft_title: "Круг 2, выбор 3 из 4",
      draft_by: "Rasetsu берёт в команду",
      draft_player: "Player 3",
      draft_role: "Ранг 3000",
      draft_first: "",
      draft_turn: "Теперь выбирает remka",
      draft_time: "1:28",
      draft_list: "Последние выборы"
    });
  });

  it("on pause: no time, though the pick still carries its old deadline", () => {
    expect(words(board("paused", 1))).toMatchObject({ draft_turn: "Драфт на паузе", draft_time: "" });
  });

  it("at the end: it is over, and nobody picks", () => {
    expect(draftOf(board("completed", 4))).toMatchObject({ status: "done", pick: 4, turn: null });
    expect(words(board("completed", 4))).toMatchObject({ draft_turn: "Драфт окончен", draft_time: "", draft_player: "Player 4" });
  });

  it("hides the number of a BattleTag in every team's name, and keeps the one that tells teams apart", () => {
    const from = board("live", 3);
    expect(draftOf(from)!.made.map((pick) => pick.team)).toEqual(["Rasetsu", "remka", "Rasetsu"]);
    from.teams[0].name = "Team #1";
    expect(draftOf(from)!.made[0].team).toBe("Team #1");
  });

  it("names the pick on the left, in its own round, while the next round's first one is on the clock", () => {
    expect(words(board("live", 2))).toMatchObject({
      draft_title: "Круг 1, выбор 2 из 4",
      draft_player: "Player 2",
      draft_turn: "Теперь выбирает Rasetsu"
    });
  });

  it("is nothing without a draft", () => {
    expect(new Set(Object.values(draftWords(null, t, NOW)))).toEqual(new Set([""]));
  });
});

it("lists the picks before the newest one, and all of them once the draft is over", () => {
  const listed = (from: DraftBoard, rows: number) => listedPicks(draftOf(from)!, rows).map((pick) => pick.number);
  expect(listed(board("live", 3), 5)).toEqual([2, 1]);
  expect(listed(board("live", 3), 1)).toEqual([2]);
  expect(listed(board("completed", 4), 3)).toEqual([4, 3, 2]);
});

it.each([
  [{ mvp_maps: 4, maps_won: 23, maps: 37 }, "4 раза MVP карты, 23 победы на 37 картах"],
  [{ mvp_maps: 1, maps_won: 21, maps: 21 }, "1 раз MVP карты, 21 победа на 21 карте"],
  [{ mvp_maps: 5, maps_won: 5, maps: 11 }, "5 раз MVP карты, 5 побед на 11 картах"],
  [{ tournaments_won: 2, mvp_maps: 12, maps_won: 40, maps: 70 }, "2 титула, 12 раз MVP карты"],
  [{ mvp_maps: null, maps_won: 1, maps: 2 }, "1 победа на 2 картах"],
  [{ mvp_maps: 0, maps_won: 0, maps: 3 }, null]
])("tells a player's record in good Russian: %o", (card, line) => {
  expect(draftFact({ tournaments_won: 0, ...card }, t)).toBe(line);
});
