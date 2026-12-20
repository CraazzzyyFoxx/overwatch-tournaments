import { describe, expect, it } from "vitest";

import type { RecapStory } from "@/types/recap.types";

import { buildStoryCards, isRecapCardToken, parseRecapCard, recapCardUrl } from "./RecapCardModel";

const STATS = {
  tournaments: 3,
  series: 9,
  maps: 21,
  rounds: 40,
  wins: 6,
  mix_wins: 2,
  gold: 1,
  mvp: 0
};

function story(over: Partial<RecapStory["player"]> = {}): RecapStory {
  return {
    year: 2026,
    asOf: "2026-12-13",
    phase: "open",
    scope: { id: "all", name: "Все турниры" },
    shares: {},
    player: {
      id: "7",
      name: "Тестовый",
      role: "support",
      title: { name: "Хранитель", detail: "подробности" },
      awards: [
        { name: "A1", detail: "d", recipients: 1, rarity: "Редкая" },
        { name: "A2", detail: "d", recipients: 2, rarity: "Обычная" },
        { name: "A3", detail: "d", recipients: 3, rarity: "Обычная" },
        { name: "A4", detail: "d", recipients: 4, rarity: "Обычная" }
      ],
      facts: [
        { name: "f", value: "v", detail: "d" },
        { name: "g", value: "v", detail: "d", map: "Suravasa" }
      ],
      heroes: [
        { name: "Alpha", seconds: 100, image: "/a.png" },
        { name: "Beta", seconds: 900, image: null },
        { name: "Gamma", seconds: 900 }
      ],
      arenas: [
        { name: "Nepal", count: 9, image: "https://img/nepal.jpg" },
        { name: "Suravasa", count: 2, image: "https://img/suravasa.jpg" }
      ],
      stats: {
        ...STATS,
        mix_draws: 0,
        seconds: 60,
        draws: 1,
        losses: 2,
        mixes: 1,
        teammates: 5,
        opponents: 5,
        heroes: 3,
        hero_damage_dealt: 1,
        final_blows: 1,
        eliminations: 1,
        healing_dealt: 1,
        damage_blocked: 1,
        defensive_assists: 1,
        podiums: 1,
        silver: 0,
        bronze: 0
      },
      partner: null,
      rival: { name: "secret rival", count: 1, wins: 0 },
      bestMatch: null,
      bestArena: null,
      comparison: null,
      ...over
    }
  };
}

describe("buildStoryCards", () => {
  it("holds exactly the contract fields of the personal card, with the longest-played hero", () => {
    const { personal } = buildStoryCards(story());
    expect(personal).toEqual({
      kind: "personal",
      year: 2026,
      scope: "Все турниры",
      name: "Тестовый",
      asOf: "2026-12-13",
      title: "Хранитель",
      titleDetail: "подробности",
      role: "support",
      hero: { name: "Beta", image: null },
      mapImage: "https://img/suravasa.jpg",
      nominations: [
        { name: "A1", rarity: "Редкая" },
        { name: "A2", rarity: "Обычная" },
        { name: "A3", rarity: "Обычная" }
      ],
      stats: { ...STATS, podiums: 1, mixes: 1 }
    });
  });

  it("falls back to the most played map with art when no fact names one", () => {
    const cards = buildStoryCards(
      story({
        facts: [],
        arenas: [
          { name: "Nepal", count: 9 },
          { name: "Ilios", count: 5, image: "https://img/ilios.jpg" },
          { name: "Oasis", count: 4, image: "https://img/oasis.jpg" }
        ]
      })
    );
    expect(cards.personal).toMatchObject({ mapImage: "https://img/ilios.jpg" });
    expect(buildStoryCards(story({ facts: [], arenas: [] })).personal).toMatchObject({
      mapImage: null
    });
  });

  it("puts the shared fields on awards and duo, and no sibling stats or ids", () => {
    const { awards, duo } = buildStoryCards(
      story({ partner: { id: "99", name: "Друг", count: 4, wins: 3 } })
    );
    for (const card of [awards, duo]) {
      expect(card).toMatchObject({
        asOf: "2026-12-13",
        role: "support",
        hero: { name: "Beta", image: null },
        mapImage: "https://img/suravasa.jpg"
      });
      expect(card).not.toHaveProperty("stats");
    }
    expect(duo?.kind === "duo" && duo.partner).toEqual({ name: "Друг", count: 4, wins: 3 });
  });

  it("offers awards and duo only when there is something on them", () => {
    expect(Object.keys(buildStoryCards(story({ awards: [] })))).toEqual(["personal"]);
    const full = buildStoryCards(
      story({
        awards: [{ name: "N", detail: "D", recipients: 2, rarity: "Редкая" }],
        partner: { id: "99", name: "Друг", count: 4, wins: 3 }
      })
    );
    expect(full.awards).toMatchObject({
      kind: "awards",
      awards: [{ name: "N", detail: "D", recipients: 2, rarity: "Редкая" }]
    });
    // The partner's id is not on the card.
    expect(full.duo).toMatchObject({
      kind: "duo",
      year: 2026,
      scope: "Все турниры",
      name: "Тестовый",
      partner: { name: "Друг", count: 4, wins: 3 }
    });
    expect(JSON.stringify(full.duo)).not.toContain("99");
  });

  it("has no hero for a player without heroes", () => {
    expect(buildStoryCards(story({ heroes: [] })).personal).toMatchObject({ hero: null });
  });
});

describe("parseRecapCard", () => {
  const personal = {
    kind: "personal",
    year: 2026,
    scope: "s",
    name: "n",
    title: "t",
    role: "tank",
    hero: null,
    stats: STATS
  };

  it("keeps a valid card and drops fields that are not in the contract", () => {
    const parsed = parseRecapCard({
      ...personal,
      discord_id: "123",
      stats: { ...STATS, extra: 1 }
    });
    expect(parsed).toEqual(personal);
  });

  it.each([
    ["not an object", "x"],
    ["array", []],
    ["unknown kind", { ...personal, kind: "profile" }],
    ["year as string", { ...personal, year: "2026" }],
    ["fractional year", { ...personal, year: 2026.5 }],
    ["role outside the set", { ...personal, role: "boss" }],
    ["missing stat", { ...personal, stats: { ...STATS, mvp: undefined } }],
    ["NaN stat", { ...personal, stats: { ...STATS, wins: Number.NaN } }],
    ["negative stat", { ...personal, stats: { ...STATS, wins: -1 } }],
    ["hero image of a wrong type", { ...personal, hero: { name: "h", image: 5 } }],
    ["malformed date", { ...personal, asOf: "13.12.2026" }],
    ["map image of a wrong type", { ...personal, mapImage: 5 }],
    ["podiums that are negative", { ...personal, stats: { ...STATS, podiums: -1 } }],
    ["nominations that are not a list", { ...personal, nominations: {} }],
    ["nomination without rarity", { ...personal, nominations: [{ name: "a" }] }],
    [
      "role outside the set on an awards card",
      { kind: "awards", year: 2026, scope: "s", name: "n", awards: [], role: "boss" }
    ],
    [
      "awards that are not a list",
      { kind: "awards", year: 2026, scope: "s", name: "n", awards: {} }
    ],
    [
      "award without rarity",
      {
        kind: "awards",
        year: 2026,
        scope: "s",
        name: "n",
        awards: [{ name: "a", detail: "d", recipients: 1 }]
      }
    ],
    [
      "duo without wins",
      { kind: "duo", year: 2026, scope: "s", name: "n", partner: { name: "p", count: 1 } }
    ]
  ])("rejects %s", (_label, raw) => {
    expect(parseRecapCard(raw)).toBeNull();
  });

  it("keeps the new optional fields, only three nominations, and drops everything else", () => {
    const nominations = [1, 2, 3, 4].map((n) => ({ name: `n${n}`, rarity: "r", secret: n }));
    const parsed = parseRecapCard({
      ...personal,
      asOf: "2026-12-13",
      mapImage: "https://img/m.jpg",
      hero: { name: "h", image: "https://img/h.png", id: 7 },
      titleDetail: "d",
      nominations,
      stats: { ...STATS, podiums: 2 },
      partner: { id: "99" }
    });
    expect(parsed).toEqual({
      ...personal,
      asOf: "2026-12-13",
      mapImage: "https://img/m.jpg",
      hero: { name: "h", image: "https://img/h.png" },
      titleDetail: "d",
      nominations: [1, 2, 3].map((n) => ({ name: `n${n}`, rarity: "r" })),
      stats: { ...STATS, podiums: 2 }
    });
  });

  it("parses awards and duo with the shared fields and without them (old snapshots)", () => {
    const awards = { kind: "awards", year: 2026, scope: "s", name: "n", awards: [] };
    const duo = {
      kind: "duo",
      year: 2026,
      scope: "s",
      name: "n",
      partner: { name: "p", count: 1, wins: 0, id: "9" }
    };
    expect(parseRecapCard(awards)).toEqual(awards);
    expect(parseRecapCard(duo)).toEqual({ ...duo, partner: { name: "p", count: 1, wins: 0 } });
    const shared = { asOf: "2026-12-13", role: "tank", hero: null, mapImage: null };
    expect(parseRecapCard({ ...duo, ...shared })).toMatchObject(shared);
    expect(parseRecapCard({ ...awards, ...shared })).toEqual({ ...awards, ...shared });
  });

  it("caps an absurdly long name instead of drawing it whole", () => {
    const parsed = parseRecapCard({ ...personal, name: "я".repeat(5000) });
    expect(Array.from(parsed?.name ?? "")).toHaveLength(300);
  });
});

describe("share links", () => {
  it("accepts only URL-safe tokens", () => {
    expect(isRecapCardToken("aZ09_-aZ09_-")).toBe(true);
    for (const bad of [
      "",
      "short",
      "a/b/c/d/e/f/g/h",
      "../../etc/passwd",
      "tok en tok en",
      "t".repeat(300),
      12345678,
      null
    ]) {
      expect(isRecapCardToken(bad)).toBe(false);
    }
  });

  it("builds the public URL without a doubled slash", () => {
    expect(recapCardUrl("https://example.org/", "abc_DEF-123")).toBe(
      "https://example.org/recap/card/abc_DEF-123"
    );
  });
});
