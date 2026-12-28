import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import type { CastData } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";

import { castClock } from "./clock";
import { CAST_PLACEHOLDERS, castFormat, castTextValues, fillCastText, type CastTranslator } from "./placeholders";

const t = createTranslator({ locale: "ru", messages: ru, namespace: "cast.render" }) as unknown as CastTranslator;
const NOW = Date.parse("2026-01-01T12:00:00Z");

const empty: CastData = {
  workspace: { id: 1, name: "GNC", logoUrl: null, color: null },
  tournament: null,
  stage: "",
  match: null,
  next: null,
  bracket: null,
  casters: [],
  teams: [],
  pauseUntil: null
};
const team = (id: number, name: string) => ({
  id,
  teamId: id,
  name,
  logoUrl: null,
  captainHeroUrl: null,
  captainHeroColor: null,
  players: []
});
const live: CastData = {
  ...empty,
  match: {
    encounterId: 1,
    upNext: false,
    round: "Финал",
    bestOf: 5,
    teams: { a: team(1, "Comet"), b: team(2, "Falcon") },
    score: { a: 0, b: 2 },
    games: [],
    turn: { side: "a", sides: ["a"], kind: "hero", text: "Comet банит героя", deadline: "2026-01-01T12:00:17.200Z" },
    actions: { a: "Comet банит героя", b: "Falcon: бан Mercy" }
  },
  pauseUntil: NOW + 272_000
};
const fill = (text: string, data: CastData | null) => fillCastText(text, data && castTextValues(data, t, NOW));

describe("fillCastText", () => {
  it("draws nothing when every value in the text is empty", () => {
    expect(fill("{team_a} — {team_b}", empty)).toBeNull();
    expect(fill("{team_a}", null)).toBeNull();
    expect(fill("Финал, {tournament}{map}", empty)).toBeNull();
  });

  it("keeps plain text, and text with at least one value; a zero is a value", () => {
    expect(fill("Приз 5000", empty)).toBe("Приз 5000");
    expect(fill("{team_a}{map}", live)).toBe("Comet");
    expect(fill("{score_a}:{score_b}", live)).toBe("0:2");
  });

  it("leaves out a name nobody knows instead of printing it", () => {
    expect(fill("{team_a} {ultimate}", live)).toBe("Comet");
    expect(fill("{ultimate}", live)).toBeNull();
  });
});

describe("castTextValues", () => {
  it("says a match is still to come, and gives it no score", () => {
    const soon = { ...live, match: { ...live.match!, upNext: true } };
    expect(fill("{round}", soon)).toBe("Дальше: Финал");
    expect(fill("{score_a}{score_b}", soon)).toBeNull();
  });

  it("puts the turn on the side that has it and the last choice on the other", () => {
    const values = castTextValues(live, t, NOW);
    expect(values).toMatchObject({
      turn_a: "Comet банит героя",
      turn_time_a: "0:18",
      last_a: "",
      turn_b: "",
      turn_time_b: "",
      last_b: "Falcon: бан Mercy"
    });
  });

  it("promises a time only while the break has one", () => {
    expect(castTextValues(live, t, NOW)).toMatchObject({ back_in: "Вернёмся через", timer: "4:32" });
    expect(castTextValues(live, t, NOW + 272_000)).toMatchObject({ back_in: "Скоро вернёмся", timer: "" });
  });

  it("counts down to the start and stays at zero, but shows no clock where none was set", () => {
    expect(castTextValues(live, t, NOW).countdown).toBe("4:32");
    expect(castTextValues(live, t, NOW + 300_000).countdown).toBe("0:00");
    expect(castTextValues(empty, t, NOW).countdown).toBe("");
  });

  it("promises the next match only when the caster has named it", () => {
    expect(fill("{next_label}: {next_pair}", empty)).toBeNull();
    const next = { round: "Полуфинал", bestOf: 3, teams: live.match!.teams, now: false };
    expect(fill("{next_label}: {next_pair}", { ...empty, next })).toBe("Следующий матч: Comet — Falcon");
  });

  it("has a name for the editor for every placeholder", () => {
    expect(Object.keys(ru.cast.render.placeholders).sort()).toEqual([...CAST_PLACEHOLDERS].sort());
  });
});

it("says how long a series is", () => {
  expect([1, 3, 5].map((bestOf) => castFormat(bestOf, t))).toEqual(["до 1 победы", "до 2 побед", "до 3 побед"]);
  expect(castFormat(2, t)).toBe("2 карты");
});

it("counts down to zero and stays there", () => {
  expect([61_000, 59_001, 1, 0, -5000].map(castClock)).toEqual(["1:01", "1:00", "0:01", "0:00", "0:00"]);
});
