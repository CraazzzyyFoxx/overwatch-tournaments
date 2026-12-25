import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import ru from "@/i18n/messages/ru.json";
import { bracketRoundLabelEn } from "@/lib/bracket/round-name";
import type { Encounter } from "@/types/encounter.types";
import type { Player } from "@/types/team.types";
import type { UserDraftCard } from "@/types/user.types";

import { castFacts, type FactTranslator } from "./facts";

const t = createTranslator({ locale: "ru", messages: ru, namespace: "cast.panel.facts" }) as unknown as FactTranslator;
const RED = 71;
const BLUE = 72;
const GREEN = 73;
const NAMES: Record<number, string> = { [RED]: "Red", [BLUE]: "Blue", [GREEN]: "Green" };

let lastId = 0;
function duel(round: number, one: [number, number], two: [number, number], over: object = {}): Encounter {
  lastId += 1;
  const seat = (slot: number, [team, score]: [number, number]) => ({
    id: lastId * 10 + slot,
    slot,
    team_id: team,
    name: NAMES[team],
    score,
    placement: null
  });
  return {
    id: lastId,
    round,
    status: "completed",
    best_of: 3,
    scoring_preset: "wins",
    slot_count: 2,
    stage_id: 5,
    stage: { id: 5, name: "Плей-офф", order: 1, stage_type: "double_elimination" },
    is_final: false,
    teams: [seat(1, one), seat(2, two)],
    ...over
  } as unknown as Encounter;
}
const final = (over: object = {}) => duel(4, [RED, 0], [BLUE, 0], { status: "open", is_final: true, ...over });

const player = (userId: number, name = `P${userId}`, over: Partial<Player> = {}) =>
  ({ id: userId, user_id: userId, display: { name }, is_newcomer: false, ...over }) as Player;
const card = (over: Partial<UserDraftCard> = {}) =>
  ({ tournaments: 5, tournaments_won: 0, mvp_maps: 0, characters: [], ...over }) as UserDraftCard;
const hero = (name: string, maps: number, maps_won: number, id = 8) =>
  ({ character: { id, name }, maps, maps_won }) as NonNullable<UserDraftCard["characters"]>[number];

const match = final();
const tell = (source: Partial<Parameters<typeof castFacts>[0]> = {}) =>
  castFacts(
    { match, encounters: [match], marks: [], rosters: {}, cards: {}, community: "GNC", ...source },
    bracketRoundLabelEn,
    t
  );
const about = (over: Partial<UserDraftCard>, name?: string) =>
  tell({ rosters: { [RED]: [player(1, name)] }, cards: { 1: card(over) } });
const titles = (facts: { title: string }[]) => facts.map(({ title }) => title);

describe("the previous meeting", () => {
  it.each([
    ["left", duel(3, [RED, 2], [BLUE, 0])],
    ["right, with the seats the other way round", duel(3, [BLUE, 0], [RED, 2])]
  ])("puts the winner's score first when he sat on the %s", (_case, met) => {
    expect(tell({ encounters: [match, met] })[0]).toEqual({
      id: `meeting:${RED}`,
      title: "Red: победа в прошлой встрече 2:0",
      detail: "UB Final",
      teamId: RED,
      heroId: null
    });
  });

  it("is the last one before this match, whatever order the list came in", () => {
    const met = [duel(3, [BLUE, 2], [RED, 1]), duel(1, [RED, 2], [BLUE, 1])];
    expect(tell({ encounters: [met[0], match, met[1]] })[0].title).toBe("Blue: победа в прошлой встрече 2:1");
  });

  it("belongs to nobody when it was a draw", () => {
    const [fact] = tell({ encounters: [duel(1, [RED, 1], [BLUE, 1], { best_of: 2 }), match] });
    expect(fact).toMatchObject({ title: "Прошлая встреча закончилась вничью, 1:1", teamId: null });
  });

  it.each([
    ["has not ended", duel(1, [RED, 1], [BLUE, 0], { status: "open" })],
    ["was not played", duel(1, [RED, 0], [BLUE, 0])],
    ["came after the match on air", duel(5, [RED, 2], [BLUE, 1])]
  ])("is not told when it %s", (_case, met) => {
    expect(tell({ encounters: [match, met] })).toEqual([]);
  });
});

describe("the way to this match", () => {
  const clean = [duel(1, [RED, 2], [GREEN, 0]), duel(2, [GREEN, 0], [RED, 3], { best_of: 5 })];

  it("names a team without a lost map after two matches", () => {
    expect(tell({ encounters: [...clean, match] })[0]).toMatchObject({
      title: "Red: ни одной проигранной карты",
      detail: "Выиграно 5 карт в 2 матчах турнира"
    });
    expect(tell({ encounters: [clean[0], match] })).toEqual([]);
  });

  it("takes it back as soon as a map is lost in this match, by the result or by the caster's mark", () => {
    const losing = { ...match, teams: match.teams.map((seat) => ({ ...seat, score: seat.team_id === BLUE ? 1 : 0 })) };
    expect(tell({ encounters: [...clean, losing] })).toEqual([]);
    expect(tell({ encounters: [...clean, match], marks: [{ position: 1, team_id: BLUE }] })).toEqual([]);
    expect(tell({ encounters: [...clean, match], marks: [{ position: 1, team_id: RED }] })).toHaveLength(1);
  });

  it("tells who came to the final through the lower bracket, and no earlier", () => {
    const lower = [duel(-1, [BLUE, 2], [GREEN, 0]), duel(-2, [GREEN, 1], [BLUE, 3], { best_of: 5 })];
    expect(tell({ encounters: [...lower, match] })).toContainEqual({
      id: `lower:${BLUE}`,
      title: "Blue: путь в финал через нижнюю сетку",
      detail: "Побед в нижней сетке: 2",
      teamId: BLUE,
      heroId: null
    });
    const third = duel(-3, [RED, 0], [BLUE, 0], { status: "open" });
    expect(titles(tell({ match: third, encounters: [...lower, third] })).join()).not.toContain("нижнюю");
  });

  it("tells of a series that went the distance just before, from that team's side", () => {
    const hard = duel(2, [GREEN, 2], [RED, 1]);
    expect(tell({ encounters: [hard, match] })).toEqual([
      expect.objectContaining({
        title: "Red: прошлый матч решила последняя карта",
        detail: "Счёт 1:2, соперник Green"
      })
    ]);
    expect(tell({ encounters: [hard, duel(3, [GREEN, 0], [RED, 2]), match] })).toEqual([]);
    expect(tell({ encounters: [duel(2, [GREEN, 0], [RED, 1], { best_of: 1 }), match] })).toEqual([]);
  });
});

describe("players", () => {
  it.each([
    [2, undefined],
    [3, "TeYzee: 3 раза MVP карты"],
    [5, "TeYzee: 5 раз MVP карты"],
    [21, "TeYzee: 21 раз MVP карты"],
    [22, "TeYzee: 22 раза MVP карты"]
  ])("were MVP of %i maps", (mvp_maps, title) => {
    expect(about({ mvp_maps }, "TeYzee")[0]?.title).toBe(title);
  });

  it.each([
    [4, 4, undefined],
    [5, 5, "P1 на Domina: 5 побед на 5 картах"],
    [10, 7, "P1 на Domina: 7 побед на 10 картах"],
    [21, 21, "P1 на Domina: 21 победа на 21 карте"],
    [10, 6, undefined],
    [8, 2, "P1 на Domina: пока 2 победы на 8 картах"],
    [5, 0, "P1 на Domina: пока без побед на 5 картах"],
    [10, 3, undefined]
  ])("have a hero with %i maps and %i wins", (maps, wins, title) => {
    const [fact] = about({ characters: [hero("Domina", maps, wins)] });
    expect(fact?.title).toBe(title);
    if (title) expect(fact).toMatchObject({ detail: "За 5 турниров GNC", teamId: RED, heroId: 8 });
  });

  it("have won tournaments", () => {
    expect(about({ tournaments_won: 2, tournaments: 1 })[0]).toMatchObject({
      title: "P1: 2 победы в турнирах GNC",
      detail: "Всего турниров: 1"
    });
  });

  it("are new only where somebody is not, and only while no earlier tournament is known", () => {
    const newcomer = player(1, "CheRnU9h", { is_newcomer: true });
    const rosters = { [RED]: [newcomer], [BLUE]: [player(2)] };
    expect(tell({ rosters })).toEqual([
      expect.objectContaining({ title: "CheRnU9h: первый турнир GNC", detail: "И сразу финал" })
    ]);
    expect(tell({ rosters, cards: { 1: card({ tournaments: 3 }) } })).toEqual([]);
    expect(tell({ rosters: { [RED]: [newcomer] } })).toEqual([]);
  });

  it("are left out without a card or without the community their numbers are counted in", () => {
    const rosters = { [RED]: [player(1)] };
    expect(tell({ rosters })).toEqual([]);
    expect(tell({ rosters, cards: { 1: card({ mvp_maps: 9 }) }, community: null })).toEqual([]);
    expect(about({ mvp_maps: null, characters: undefined })).toEqual([]);
  });
});

describe("the list", () => {
  const strong = card({ tournaments_won: 1, mvp_maps: 9, characters: [hero("Ana", 10, 9), hero("Mei", 10, 1, 9)] });
  const reds = [1, 2, 3, 4].map((id) => player(id));

  it("holds six facts, two about a player, two of a kind, the most unusual first", () => {
    const facts = tell({
      encounters: [duel(3, [RED, 2], [BLUE, 0]), match],
      rosters: { [RED]: reds },
      cards: { 1: strong, 2: strong, 3: strong, 4: strong }
    });
    expect(facts.map(({ id }) => id)).toEqual([
      `meeting:${RED}`,
      "titles:1",
      "titles:2",
      "goodHero:1",
      "goodHero:2",
      "mvp:3"
    ]);
    expect(about(strong).map(({ id }) => id)).toEqual(["titles:1", "goodHero:1"]);
  });

  it("keeps a place for the other team when it has anything to tell", () => {
    const facts = tell({
      rosters: { [RED]: reds, [BLUE]: [player(9)] },
      cards: { 1: strong, 2: strong, 3: strong, 4: strong, 9: card({ mvp_maps: 3 }) }
    });
    expect(facts).toHaveLength(6);
    expect(facts.at(-1)).toMatchObject({ id: "mvp:9", teamId: BLUE });
  });

  it("fits the server's limits by shortening the name, not the numbers", () => {
    const long = "🐸".repeat(70);
    const [fact] = tell({
      rosters: { [RED]: [player(1, long)] },
      cards: { 1: card({ tournaments_won: 2 }) },
      community: "Очень длинное название сообщества ".repeat(5)
    });
    expect(fact.title.length).toBeLessThanOrEqual(80);
    expect(fact.title).toMatch(/^(🐸)+…: 2 победы в турнирах Очень/u);
    expect(fact.title.isWellFormed()).toBe(true);
  });
});
